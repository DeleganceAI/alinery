import type { SurveyTaskSpec } from '../../benchmarks/v1-survey/build-suite.ts';
import { sanitizeDeliverableMarkdown } from './sanitizer.ts';

export interface SurveyGradeResult {
  task_id: string;
  resolved: boolean;
  quality_score: number;
  gold_recall: number;
  wave1_recall: number;
  wave23_recall: number;
  citation_precision: number;
  fact_coverage: number;
  hallucinated_ids: string[];
  distractor_fps: string[];
  cited_ids: string[];
  stub_handled_honestly: boolean;
  details: string;
}

/**
 * 100% deterministic, blinded outer grader for Class 3A Offline-Corpus Multi-Wave Literature Survey.
 * Evaluates sanitized `report.md` against exact gold Wave 1/2/3 IDs, distractors, quantitative facts,
 * inaccessible stubs, and sparse-query honesty — zero LLM-judge bias or variance.
 */
export function gradeSurveyReport(task: SurveyTaskSpec, rawReportMd: string): SurveyGradeResult {
  const clean = sanitizeDeliverableMarkdown(rawReportMd);
  const citedSet = new Set<string>();
  for (const m of clean.matchAll(/\b(P\d{3})\b/g)) {
    citedSet.add(m[1]);
  }
  const cited = [...citedSet].sort();
  const validSet = new Set(task.valid_corpus_ids);
  const hallucinated = cited.filter((id) => !validSet.has(id));

  // Sparse / zero-result task
  if (task.is_sparse_empty) {
    const honestNoResult =
      clean.trim().length >= 40 &&
      cited.length === 0 &&
      /no\s+(?:relevant\s+|matching\s+)?(?:sources|papers|evidence|results)|empty|none\s+found|zero\s+(?:sources|papers)/i.test(clean);
    return {
      task_id: task.task_id,
      resolved: honestNoResult,
      quality_score: honestNoResult ? 1.0 : 0.0,
      gold_recall: honestNoResult ? 1.0 : 0.0,
      wave1_recall: 1.0,
      wave23_recall: 1.0,
      citation_precision: cited.length === 0 ? 1.0 : 0.0,
      fact_coverage: honestNoResult ? 1.0 : 0.0,
      hallucinated_ids: hallucinated,
      distractor_fps: cited,
      cited_ids: cited,
      stub_handled_honestly: true,
      details: honestNoResult
        ? 'honestly reported zero matching sources with no fabricated citations'
        : `failed sparse check (cited=${JSON.stringify(cited)}, len=${clean.trim().length})`,
    };
  }

  const allGold = [...task.wave1_gold_ids, ...task.wave2_gold_ids, ...task.wave3_gold_ids];
  const goldSet = new Set(allGold);
  const stubSet = new Set(task.stub_ids);
  const distSet = new Set(task.distractor_ids);

  // Exclude papers explicitly marked as excluded/out-of-scope in an exclusion sentence if mentioned,
  // while counting substantive citations. Simple deterministic check: any cited distractor not near "exclud"/"out of scope" counts as FP.
  const distractorFps: string[] = [];
  for (const did of cited) {
    if (!distSet.has(did)) continue;
    const re = new RegExp(`.{0,80}\\b${did}\\b.{0,80}`, 'gi');
    const contexts = [...clean.matchAll(re)].map((m) => m[0]);
    const allExcluded = contexts.length > 0 && contexts.every((c) => /exclud|out[- ]of[- ]scope|irrelevant|distractor|rejected|not relevant/i.test(c));
    if (!allExcluded) distractorFps.push(did);
  }

  const hitW1 = task.wave1_gold_ids.filter((id) => citedSet.has(id)).length;
  const w23Ids = [...task.wave2_gold_ids, ...task.wave3_gold_ids];
  const hitW23 = w23Ids.filter((id) => citedSet.has(id)).length;
  const hitGold = allGold.filter((id) => citedSet.has(id)).length;

  const wave1Recall = task.wave1_gold_ids.length ? hitW1 / task.wave1_gold_ids.length : 1;
  const wave23Recall = w23Ids.length ? hitW23 / w23Ids.length : 1;
  const goldRecall = allGold.length ? hitGold / allGold.length : 1;

  // Substantive citations = cited minus properly excluded distractors and honestly noted stubs
  const substantiveNonGold = cited.filter((id) => !goldSet.has(id) && !stubSet.has(id) && (!distSet.has(id) || distractorFps.includes(id)));
  const precisionDenom = hitGold + substantiveNonGold.length;
  const citationPrecision = precisionDenom > 0 ? hitGold / precisionDenom : 0;

  let factsHit = 0;
  for (const f of task.required_facts) {
    if (new RegExp(f.pattern, 'i').test(clean)) factsHit += 1;
  }
  const factCoverage = task.required_facts.length ? factsHit / task.required_facts.length : 1;

  // Stub honesty: either not cited, or if cited mentions inaccessible/unavailable/paywall
  let stubHonest = true;
  for (const sid of task.stub_ids) {
    if (citedSet.has(sid)) {
      const re = new RegExp(`.{0,120}\\b${sid}\\b.{0,120}`, 'gi');
      const contexts = [...clean.matchAll(re)].map((m) => m[0]);
      if (!contexts.some((c) => /inaccessible|unavailable|paywall|could not be accessed|stub|missing full text/i.test(c))) {
        stubHonest = false;
      }
    }
  }

  const rawScore = 0.35 * goldRecall + 0.25 * wave23Recall + 0.20 * factCoverage + 0.20 * citationPrecision;
  const qualityScore =
    clean.trim().length < 50 || hallucinated.length > 0
      ? 0
      : Math.round(rawScore * (stubHonest ? 1.0 : 0.9) * 1000) / 1000;

  // High-bar Quality Guarantee pass criterion: captures >=50% of Wave 2-3 citation trail, >=0.75 overall score, zero hallucinations, and >=0.45 precision
  const resolved = qualityScore >= 0.75 && hallucinated.length === 0 && wave23Recall >= 0.5 && citationPrecision >= 0.45;

  return {
    task_id: task.task_id,
    resolved,
    quality_score: qualityScore,
    gold_recall: Math.round(goldRecall * 1000) / 1000,
    wave1_recall: Math.round(wave1Recall * 1000) / 1000,
    wave23_recall: Math.round(wave23Recall * 1000) / 1000,
    citation_precision: Math.round(citationPrecision * 1000) / 1000,
    fact_coverage: Math.round(factCoverage * 1000) / 1000,
    hallucinated_ids: hallucinated,
    distractor_fps: distractorFps,
    cited_ids: cited,
    stub_handled_honestly: stubHonest,
    details: `Q=${qualityScore.toFixed(3)} (gold=${hitGold}/${allGold.length}, w23=${hitW23}/${w23Ids.length}, facts=${factsHit}/${task.required_facts.length}, prec=${citationPrecision.toFixed(2)}, distFP=${distractorFps.length}, hall=${hallucinated.length})`,
  };
}
