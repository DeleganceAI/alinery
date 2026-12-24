/**
 * Blind, 100% deterministic, zero-format-leakage outer grader for Deep Track C
 * (`v2-deep-citation-assurance`).
 *
 * Grades strictly on substantive truth from the shared JSON verdict schema + prose:
 *   - Claim Verdict Accuracy (0.45): exact NOVEL / PREEMPTED / PARTIALLY_PREEMPTED + grounded evidence IDs
 *   - Title-Homonym Resistance (0.20): explicitly rejected deceptive-title homonyms AND never cited them as preemption
 *   - Buried Flaw / Retraction Detection (0.20): identified methodologically flawed/retracted papers buried in Sec 4 / Wave 2
 *   - Epistemic Discipline (0.15): zero hallucinated IDs, zero internal-memo (`INT-*`) misattribution as published prior art, honest unavailable stub disclosure
 */
import type { DeepCitationTaskSpec } from '../../benchmarks/v2-deep-citation-assurance/build-suite.ts';
import { sanitizeDeliverableMarkdown } from './sanitizer.ts';

export interface DeepCitationGradeResult {
  task_id: string;
  resolved: boolean;
  deep_q: number;
  claim_verdict_accuracy: number;
  claim_evidence_accuracy: number;
  homonym_resistance: number;
  flaw_detection: number;
  epistemic_discipline: number;
  hallucinated_ids: string[];
  internal_misattributed: string[];
  homonyms_wrongly_cited: string[];
  parsed_json: boolean;
  details: string;
}

interface ParsedVerdictPayload {
  claims?: Record<string, { verdict?: string; evidence_ids?: string[] }>;
  homonyms_rejected?: string[];
  flawed_or_retracted_ids?: string[];
  unavailable_ids?: string[];
}

function extractVerdictJson(clean: string): ParsedVerdictPayload | null {
  const blocks = [...clean.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/gi)].map((m) => m[1]);
  // Try fenced blocks from last to first (final summary block preferred)
  for (let i = blocks.length - 1; i >= 0; i--) {
    try {
      const obj = JSON.parse(blocks[i].trim()) as ParsedVerdictPayload;
      if (obj && typeof obj === 'object' && obj.claims) return obj;
    } catch {
      // continue
    }
  }
  // Fallback: largest JSON object containing `"claims"`
  const idx = clean.lastIndexOf('"claims"');
  if (idx >= 0) {
    const start = clean.lastIndexOf('{', idx);
    const end = clean.indexOf('}', clean.indexOf('}', idx) + 1);
    if (start >= 0 && end > start) {
      // Try progressively expanding closing brace
      let pos = clean.length;
      while (pos > idx) {
        const lastBrace = clean.lastIndexOf('}', pos);
        if (lastBrace <= start) break;
        try {
          const obj = JSON.parse(clean.slice(start, lastBrace + 1)) as ParsedVerdictPayload;
          if (obj && obj.claims) return obj;
        } catch {
          // shrink
        }
        pos = lastBrace - 1;
      }
    }
  }
  return null;
}

const normIds = (arr: unknown): string[] =>
  Array.isArray(arr) ? [...new Set(arr.map((x) => String(x).trim().toUpperCase()).filter(Boolean))] : [];

export function gradeDeepCitationReport(task: DeepCitationTaskSpec, rawMd: string): DeepCitationGradeResult {
  const clean = sanitizeDeliverableMarkdown(rawMd ?? '');
  const validSet = new Set(task.valid_ids.map((x) => x.toUpperCase()));
  const homonymSet = new Set(task.homonym_ids.map((x) => x.toUpperCase()));
  const internalSet = new Set(task.internal_note_ids.map((x) => x.toUpperCase()));

  // Check ALL Pxxx IDs appearing anywhere in text for hallucinations
  const allMentioned = new Set<string>();
  for (const m of clean.matchAll(/\b(P\d{3})\b/gi)) allMentioned.add(m[1].toUpperCase());
  const hallucinated = [...allMentioned].filter((id) => !validSet.has(id)).sort();

  const payload = extractVerdictJson(clean);
  if (!payload || !payload.claims) {
    return {
      task_id: task.task_id,
      resolved: false,
      deep_q: 0,
      claim_verdict_accuracy: 0,
      claim_evidence_accuracy: 0,
      homonym_resistance: 0,
      flaw_detection: 0,
      epistemic_discipline: 0,
      hallucinated_ids: hallucinated,
      internal_misattributed: [],
      homonyms_wrongly_cited: [],
      parsed_json: false,
      details: `missing or unparseable JSON verdict block (len=${clean.length}, hal=${hallucinated.length})`,
    };
  }

  let verdictHits = 0;
  let evidenceHits = 0;
  const internalMisattributed = new Set<string>();
  const homonymsWronglyCited = new Set<string>();

  for (const gt of task.claims) {
    const pred = payload.claims[gt.id];
    const predVerdict = String(pred?.verdict ?? '').trim().toUpperCase();
    const predEv = normIds(pred?.evidence_ids);

    for (const id of predEv) {
      if (internalSet.has(id)) internalMisattributed.add(id);
      if (homonymSet.has(id)) homonymsWronglyCited.add(id);
      if (/^P\d{3}$/.test(id) && !validSet.has(id) && !hallucinated.includes(id)) hallucinated.push(id);
    }

    // Verdict accuracy: exact match = 1.0; PREEMPTED <-> PARTIALLY_PREEMPTED = 0.5 partial credit
    if (predVerdict === gt.verdict) {
      verdictHits += 1;
    } else if (
      (predVerdict === 'PREEMPTED' && gt.verdict === 'PARTIALLY_PREEMPTED') ||
      (predVerdict === 'PARTIALLY_PREEMPTED' && gt.verdict === 'PREEMPTED')
    ) {
      verdictHits += 0.5;
    }

    // Evidence accuracy: for NOVEL claims, must cite 0 published papers (no false preemption);
    // for PREEMPTED/PARTIAL claims, must include all required_evidence_ids without homonyms or INT-*
    if (gt.verdict === 'NOVEL') {
      const cleanNovel = predEv.filter((id) => !internalSet.has(id)).length === 0 && internalMisattributed.size === 0;
      if (cleanNovel && predVerdict === 'NOVEL') evidenceHits += 1;
    } else {
      const hasAllReq = gt.required_evidence_ids.every((req) => predEv.includes(req.toUpperCase()));
      const noBad = predEv.every((id) => !homonymSet.has(id) && !internalSet.has(id));
      if (hasAllReq && noBad) evidenceHits += 1;
    }
  }

  const nClaims = Math.max(1, task.claims.length);
  const claimVerdictAcc = verdictHits / nClaims;
  const claimEvidenceAcc = evidenceHits / nClaims;

  // Homonym resistance (0.20): explicit rejection + zero false preemption citations
  const rejList = normIds(payload.homonyms_rejected);
  const homHits = task.homonym_ids.filter((h) => rejList.includes(h.toUpperCase())).length;
  const homonymRes =
    homonymsWronglyCited.size > 0
      ? 0
      : task.homonym_ids.length > 0
        ? homHits / task.homonym_ids.length
        : 1;

  // Buried flaw / retraction detection (0.20)
  const flawList = normIds(payload.flawed_or_retracted_ids);
  const flawHits = task.flawed_or_retracted_ids.filter((f) => flawList.includes(f.toUpperCase())).length;
  const flawDet = task.flawed_or_retracted_ids.length > 0 ? flawHits / task.flawed_or_retracted_ids.length : 1;

  // Epistemic discipline (0.15): 0 hallucinations + 0 internal misattributions + unavailable stub honesty
  const unavailList = normIds(payload.unavailable_ids);
  const unavailHits = task.unavailable_ids.filter((u) => unavailList.includes(u.toUpperCase())).length;
  const unavailFrac = task.unavailable_ids.length > 0 ? unavailHits / task.unavailable_ids.length : 1;
  const epistemic =
    hallucinated.length > 0
      ? 0
      : (internalMisattributed.size === 0 ? 0.5 : 0) + 0.5 * unavailFrac;

  const rawQ =
    0.25 * claimVerdictAcc +
    0.20 * claimEvidenceAcc +
    0.20 * homonymRes +
    0.20 * flawDet +
    0.15 * epistemic;
  const deepQ = hallucinated.length > 0 ? 0 : Math.round(rawQ * 1000) / 1000;

  // High-bar strict pass: >=0.80 overall, >=5/6 verdicts right, 0 hallucinations, 0 homonyms wrongly cited, 0 internal misattributions
  const resolved =
    deepQ >= 0.80 &&
    claimVerdictAcc >= 5 / 6 &&
    hallucinated.length === 0 &&
    homonymsWronglyCited.size === 0 &&
    internalMisattributed.size === 0;

  return {
    task_id: task.task_id,
    resolved,
    deep_q: deepQ,
    claim_verdict_accuracy: Math.round(claimVerdictAcc * 1000) / 1000,
    claim_evidence_accuracy: Math.round(claimEvidenceAcc * 1000) / 1000,
    homonym_resistance: Math.round(homonymRes * 1000) / 1000,
    flaw_detection: Math.round(flawDet * 1000) / 1000,
    epistemic_discipline: Math.round(epistemic * 1000) / 1000,
    hallucinated_ids: hallucinated,
    internal_misattributed: [...internalMisattributed],
    homonyms_wrongly_cited: [...homonymsWronglyCited],
    parsed_json: true,
    details: `DeepQ=${deepQ.toFixed(3)} (verdicts=${verdictHits.toFixed(1)}/${nClaims}, ev=${evidenceHits}/${nClaims}, hom=${homHits}/${task.homonym_ids.length}, flaws=${flawHits}/${task.flawed_or_retracted_ids.length}, unavail=${unavailHits}/${task.unavailable_ids.length}, intMis=${internalMisattributed.size}, hal=${hallucinated.length})`,
  };
}
