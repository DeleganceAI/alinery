#!/usr/bin/env node
/**
 * Phase 0 Living Research Ledger Generator (`npm --prefix eval-harness run ledger`).
 * Automatically scans every completed run in `eval-harness/results/`, computes standardized
 * quality, cost, reliability, and micro-action omission metrics, ingests Phase 2 Ceiling-Quality
 * results (Downstream Transfer + Tier-2 Blind Pairwise Judgments) if present, and writes:
 *   - `eval-harness/research/ledger.jsonl` (compact git-committable append/sorted run ledger)
 *   - `eval-harness/research/summary.json` (structured aggregates consumed by `buildMonograph.ts`)
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { passAt1, passPowM } from '../graders/stats.ts';

const ROOT = resolve(import.meta.dirname, '..', '..');
const RESULTS_DIR = join(ROOT, 'results');
const RESEARCH_DIR = join(ROOT, 'research');

export type DomainKind = 'coding' | 'hard_systems' | 'bug_hunt' | 'survey' | 'architect' | 'arch_to_code' | 'deep_citation' | 'deep_arch_to_code' | 'context_cliff' | 'sec_diligence';

export interface MicroActionRates {
  // Coding / Bug-Hunt
  f2p_miss_rate?: number;
  cfr_rate?: number;
  timeout_rate?: number;
  token_cap_rate?: number;
  nudge_stall_rate?: number;
  tampering_rate?: number;
  // Survey
  missed_gold_rate?: number;
  missed_wave23_rate?: number;
  missed_facts_rate?: number;
  low_precision_rate?: number;
  hallucination_trial_rate?: number;
  distractor_fp_trial_rate?: number;
  // Architect
  missed_evidence_rate?: number;
  missed_symbols_rate?: number;
  constraint_fail_rate?: number;
  missed_options_rate?: number;
  missed_unread_honesty_rate?: number;
  missed_diagrams_rate?: number;
  missed_briefs_rate?: number;
  bad_favor_rate?: number;
  // Phase 2 Arch-to-Code
  missed_hidden_traps_rate?: number;
  downstream_fail_rate?: number;
  // Deep Track C (v2-deep-citation-assurance)
  verdict_err_rate?: number;
  homonym_miss_rate?: number;
  flaw_miss_rate?: number;
  epistemic_miss_rate?: number;
  unparsed_json_rate?: number;
  // Deep Track B (v3-deep-arch-to-code)
  mean_spec_chars?: number;
  // Real-World SEC Due Diligence (v5-real-sec-diligence)
  layer1_recall?: number;
  layer2_provenance?: number;
  layer3_blind_qa?: number;
  verdict_accuracy?: number;
  cross_filing_coverage?: number;
  numeric_grounding_rate?: number;
}

export interface ArmLedgerStats {
  arm_id: string;
  arm: string;
  n: number;
  num_tasks: number;
  repeats: number;
  pass_at_1: number;
  pass_pow_k: number;
  primary_score: number;
  cfr_rate: number;
  mean_usd: number;
  total_usd: number;
  mean_tokens: number;
  mean_sec: number;
  termination_counts: Record<string, number>;
  micro_actions: MicroActionRates;
  by_task: Record<string, { passes: number; trials: number; score_sum: number; usd_sum: number }>;
}

export interface RunLedgerRecord {
  run_id: string;
  domain: DomainKind;
  suite: string;
  model_id: string;
  model_short: string;
  total_trials: number;
  total_usd: number;
  task_ids: string[];
  arms: ArmLedgerStats[];
}

export interface ModelDomainPoint {
  model_id: string;
  model_short: string;
  domain: DomainKind;
  suite_scope: string;
  arm_a_pass1: number | null;
  arm_a_score: number | null;
  arm_a_usd: number | null;
  arm_b_pass1: number | null;
  arm_b_score: number | null;
  arm_b_usd: number | null;
  arm_d_pass1: number | null;
  arm_d_score: number | null;
  arm_d_usd: number | null;
  best_fam_arm_id: string | null;
  best_fam_pass1: number | null;
  best_fam_passk: number | null;
  best_fam_score: number | null;
  best_fam_usd: number | null;
  delta_pass1_vs_a: number | null;
  delta_score_vs_a: number | null;
}

export interface CeilingSummary {
  has_data: boolean;
  transfer_trials: number;
  transfer_usd: number;
  judge_pairs: number;
  judge_usd: number;
  by_model_arm: Array<{
    model_short: string;
    arm_id: string;
    n: number;
    tier1_pass_rate: number;
    arch_q: number;
    hidden_trap_survival: number;
    downstream_pass_rate: number;
    downstream_f2p: number;
    mean_usd: number;
  }>;
  pairwise_summary: Array<{
    model_short: string;
    contrast: string;
    total_judgments: number;
    arm_e_wins: number;
    arm_a_wins: number;
    ties: number;
    arm_e_win_rate: number;
    mistake_free_pairs: number;
    mistake_free_e_win_rate: number;
  }>;
}

export interface ContextCliffPoint {
  run_id: string;
  model_id: string;
  model_short: string;
  scale: 'S1' | 'S2' | 'S3' | 'S4';
  pure_reading?: boolean;
  num_claims: number;
  est_corpus_tokens: number;
  est_active_tokens: number;
  arm_id: string;
  arm: string;
  resolved: boolean;
  quality_score: number;
  claim_verdict_accuracy: number;
  total_tokens: number;
  usd_cost: number;
  duration_ms: number;
  execution_count: number;
  termination_reason: string;
}

const MODEL_SHORT_NAMES: Record<string, string> = {
  'thinkingmachines/Inkling-2-Mini': 'Inkling-2-Mini',
  'Qwen/Qwen4-35B-A3B': 'Qwen4-35B-A3B',
  'deepseek-ai/DeepSeek-V4.1-Flash': 'DeepSeek-V4.1-Flash',
  'zai-org/GLM-5.3-Flash': 'GLM-5.3-Flash',
  'openai/gpt-oss-120b-Ultra': 'gpt-oss-120b-Ultra',
  'google/gemma-4-31B-it': 'Gemma-4-31B',
  'Qwen/Qwen3-Coder-480B-A35B-Instruct-Turbo': 'Qwen3-Coder-480B',
  'google/gemini-3.7-flash': 'Gemini-3.7-Flash',
  'deepseek-ai/DeepSeek-V4-Pro': 'DeepSeek-V4-Pro',
  'Qwen/Qwen4-Max': 'Qwen4-Max',
  'anthropic/claude-sonnet-5-5': 'Claude-Sonnet-5.5',
  'anthropic/claude-opus-5-5': 'Claude-Opus-5.5',
  'agy/gemini-4-neon-medium': 'Gemini-4-Neon (agy)',
  'agy/gemini-4-hydrogen-medium': 'Gemini-4-Hydrogen (agy)',
  'agy/claude-opus-5-5-medium': 'Claude-Opus-5.5 (agy)',
  'agy/claude-sonnet-5-5-medium': 'Claude-Sonnet-5.5 (agy)',
  'local/inkling-2-mini': 'Inkling-2-Mini (local)',
  'qwen4-35b-a3b': 'Qwen4-35B-A3B (local)',
  'local/qwen4-35b-a3b': 'Qwen4-35B-A3B (local)',
  'mixed/inkling+qwen4': 'Mixed Inkling+Qwen4 (local)',
};

export function shortModelName(modelId: string): string {
  return MODEL_SHORT_NAMES[modelId] ?? modelId.split('/').pop() ?? modelId;
}

function inferModelId(row: Record<string, unknown>, runId: string): string {
  if (/^local-mixed-/i.test(runId)) return 'mixed/inkling+qwen4';
  if (/^local-qwen4-/i.test(runId)) return 'qwen4-35b-a3b';
  if (/^local-inkling-/i.test(runId)) return 'local/inkling-2-mini';
  if (typeof row.model_id === 'string' && row.model_id.length > 0) return row.model_id;
  if (typeof row.key === 'string') {
    const parts = row.key.split('::');
    for (const p of parts) {
      if (p.includes('/') && !p.startsWith('http')) return p;
    }
  }
  if (/inkling/i.test(runId)) return 'thinkingmachines/Inkling-2-Mini';
  if (/qwen4-35b/i.test(runId)) return 'Qwen/Qwen4-35B-A3B';
  if (/qwen4-max/i.test(runId)) return 'Qwen/Qwen4-Max';
  if (/gemini-3\.?7/i.test(runId)) return 'google/gemini-3.7-flash';
  if (/sonnet-5-5/i.test(runId)) return 'anthropic/claude-sonnet-5-5';
  if (/opus-5-5/i.test(runId)) return 'anthropic/claude-opus-5-5';
  if (/v4-pro/i.test(runId)) return 'deepseek-ai/DeepSeek-V4-Pro';
  return 'deepseek-ai/DeepSeek-V4.1-Flash';
}

function inferDomain(rows: Record<string, unknown>[], runId: string): DomainKind {
  const first = rows[0] ?? {};
  if ('diligence_q' in first || /^dd-\d+-/.test(String(first.task_id ?? '')) || /sec-diligence/i.test(runId)) return 'sec_diligence';
  if ('scale' in first || /^cliff-s[1234]-/.test(String(first.task_id ?? ''))) return 'context_cliff';
  if ('claim_verdict_accuracy' in first || /^deep-ca-/.test(String(first.task_id ?? ''))) return 'deep_citation';
  if ('impl_runs' in first || /^deep-a2c-/.test(String(first.task_id ?? ''))) return 'deep_arch_to_code';
  if ('downstream_f2p' in first || /arch-to-code|ceiling/i.test(runId)) return 'arch_to_code';
  if ('arch_q' in first || /^arch-/.test(String(first.task_id ?? ''))) return 'architect';
  if ('gold_recall' in first || /^survey-/.test(String(first.task_id ?? ''))) return 'survey';
  if (/^sys-/.test(String(first.task_id ?? '')) || /v4sys|sys-train|sys-type/i.test(runId)) return 'hard_systems';
  if (/^audit-/.test(String(first.task_id ?? '')) || /bughunt|repo-audit/i.test(runId)) return 'bug_hunt';
  return 'coding';
}

function inferSuite(domain: DomainKind, taskIds: string[], runId: string): string {
  if (domain === 'sec_diligence') return 'v5-real-sec-diligence';
  if (domain === 'context_cliff') return 'v3-context-cliff';
  if (domain === 'deep_citation') return 'v2-deep-citation-assurance';
  if (domain === 'deep_arch_to_code') return 'v3-deep-arch-to-code';
  if (domain === 'arch_to_code') return 'v2-architect-to-code';
  if (domain === 'architect') return 'v1-architect';
  if (domain === 'hard_systems') {
    if (runId.includes('type4')) return 'v4-hard-systems/heldout-4-unseen';
    if (runId.includes('train4')) return 'v4-hard-systems/train-4-hard';
    if (runId.includes('train6')) return 'v4-hard-systems/train-6';
    return 'v4-hard-systems';
  }
  if (domain === 'survey') {
    if (runId.includes('heldout4')) return 'v1-survey/heldout-4-disjoint';
    if (runId.includes('train4')) return 'v1-survey/train-4-disjoint';
    return taskIds.length === 6 ? 'v1-survey/heldout-6' : taskIds.length === 4 ? 'v1-survey/diag-4' : 'v1-survey';
  }
  if (domain === 'bug_hunt') {
    if (runId.includes('train3')) return 'v3-bug-hunt/train-3';
    if (runId.includes('heldout3')) return 'v3-bug-hunt/heldout-3';
    return 'v3-bug-hunt';
  }
  if (/smoke/i.test(runId) || taskIds.some((t) => /^(dag|ttl|led)-/.test(t))) return 'v1-coding';
  if (taskIds.length === 4) return 'v2-hard-coding/diag-4';
  if (taskIds.length === 6) return 'v2-hard-coding/heldout-6';
  return 'v2-hard-coding';
}

const r4 = (x: number) => Math.round(x * 10000) / 10000;
const avg = (arr: number[]) => (arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);

function summarizeArm(domain: DomainKind, armId: string, rows: Record<string, unknown>[]): ArmLedgerStats {
  const arm = String(rows[0]?.arm ?? 'unknown');
  const byTaskMap = new Map<string, { passes: number; trials: number; score_sum: number; usd_sum: number }>();
  const termCounts: Record<string, number> = {};

  for (const row of rows) {
    const tid = String(row.task_id);
    const e = byTaskMap.get(tid) ?? { passes: 0, trials: 0, score_sum: 0, usd_sum: 0 };
    e.trials += 1;
    if (Boolean(row.resolved)) e.passes += 1;
    const score =
      domain === 'sec_diligence'
        ? Number(row.diligence_q ?? row.quality_score ?? 0)
        : domain === 'architect' || domain === 'arch_to_code'
          ? Number(row.arch_q ?? 0)
          : domain === 'survey' || domain === 'deep_citation' || domain === 'context_cliff'
            ? Number(row.quality_score ?? 0)
            : domain === 'deep_arch_to_code'
              ? Number(row.downstream_f2p ?? 0)
              : Number(row.f2p_fraction ?? 0);
    e.score_sum += score;
    e.usd_sum += Number(row.usd_cost ?? 0);
    byTaskMap.set(tid, e);

    const tr = String(row.termination_reason ?? 'unknown');
    termCounts[tr] = (termCounts[tr] ?? 0) + 1;
  }

  const taskArr = [...byTaskMap.values()];
  const repeats = Math.max(1, ...taskArr.map((t) => t.trials));
  const p1 = passAt1(taskArr);
  const pk = passPowM(taskArr, repeats);

  const primaryScores = rows.map((row) =>
    domain === 'sec_diligence'
      ? Number(row.diligence_q ?? row.quality_score ?? 0)
      : domain === 'architect' || domain === 'arch_to_code'
        ? Number(row.arch_q ?? 0)
        : domain === 'survey' || domain === 'deep_citation' || domain === 'context_cliff'
          ? Number(row.quality_score ?? 0)
          : domain === 'deep_arch_to_code'
            ? Number(row.downstream_f2p ?? 0)
            : Number(row.f2p_fraction ?? 0),
  );
  const totalUsd = rows.reduce((s, r) => s + Number(r.usd_cost ?? 0), 0);
  const meanUsd = totalUsd / rows.length;
  const meanTokens = Math.round(avg(rows.map((r) => Number(r.total_tokens ?? 0))));
  const meanSec = avg(rows.map((r) => Number(r.duration_ms ?? 0))) / 1000;

  const isCfr = (r: Record<string, unknown>) => {
    if ('cfr_code' in r) return r.cfr_code !== null && r.cfr_code !== undefined;
    const tr = String(r.termination_reason ?? '');
    return tr !== 'completed' && tr !== 'max_steps';
  };
  const cfrRate = rows.filter(isCfr).length / rows.length;

  const micro: MicroActionRates = {
    cfr_rate: r4(cfrRate),
    timeout_rate: r4(rows.filter((r) => String(r.termination_reason) === 'budget_time').length / rows.length),
    token_cap_rate: r4(rows.filter((r) => String(r.termination_reason) === 'budget_tokens').length / rows.length),
    nudge_stall_rate: r4(rows.filter((r) => String(r.termination_reason) === 'stalled_nudges_exhausted').length / rows.length),
  };

  if (domain === 'coding' || domain === 'bug_hunt') {
    micro.f2p_miss_rate = r4(1 - avg(rows.map((r) => Number(r.f2p_fraction ?? 0))));
    micro.tampering_rate = r4(rows.filter((r) => Boolean(r.test_tampering)).length / rows.length);
  } else if (domain === 'survey') {
    micro.missed_gold_rate = r4(1 - avg(rows.map((r) => Number(r.gold_recall ?? 0))));
    micro.missed_wave23_rate = r4(1 - avg(rows.map((r) => Number(r.wave23_recall ?? 0))));
    micro.missed_facts_rate = r4(1 - avg(rows.map((r) => Number(r.fact_coverage ?? 0))));
    micro.low_precision_rate = r4(1 - avg(rows.map((r) => Number(r.citation_precision ?? 0))));
    micro.hallucination_trial_rate = r4(rows.filter((r) => Number(r.hallucinated_count ?? 0) > 0).length / rows.length);
    micro.distractor_fp_trial_rate = r4(rows.filter((r) => Number(r.distractor_fp_count ?? 0) > 0).length / rows.length);
  } else if (domain === 'architect' || domain === 'arch_to_code') {
    micro.missed_evidence_rate = r4(1 - avg(rows.map((r) => Number(r.evidence_coverage ?? 0))));
    micro.missed_symbols_rate = r4(1 - avg(rows.map((r) => Number(r.codebase_binding ?? 0))));
    micro.constraint_fail_rate = r4(1 - avg(rows.map((r) => Number(r.constraint_compliance ?? 0))));
    micro.missed_options_rate = r4(1 - avg(rows.map((r) => Number(r.multi_option_coverage ?? 0))));
    micro.missed_unread_honesty_rate = r4(1 - avg(rows.map((r) => Number(r.unread_honesty ?? 0))));
    micro.missed_diagrams_rate = r4(1 - avg(rows.map((r) => Number(r.rubric_and_diagrams ?? 0))));
    micro.missed_briefs_rate = r4(1 - avg(rows.map((r) => Number(r.build_brief_actionability ?? 0))));
    micro.bad_favor_rate = r4(1 - avg(rows.map((r) => Number(r.clear_favor ?? 0))));
    if (domain === 'arch_to_code') {
      micro.missed_hidden_traps_rate = r4(1 - avg(rows.map((r) => Number(r.hidden_trap_survival ?? 0))));
      micro.downstream_fail_rate = r4(1 - avg(rows.map((r) => (Boolean(r.downstream_resolved) ? 1 : 0))));
    }
  } else if (domain === 'deep_citation' || domain === 'context_cliff') {
    micro.verdict_err_rate = r4(1 - avg(rows.map((r) => Number(r.claim_verdict_accuracy ?? 0))));
    micro.homonym_miss_rate = r4(1 - avg(rows.map((r) => Number(r.homonym_resistance ?? 0))));
    micro.flaw_miss_rate = r4(1 - avg(rows.map((r) => Number(r.flaw_detection ?? 0))));
    micro.epistemic_miss_rate = r4(1 - avg(rows.map((r) => Number(r.epistemic_discipline ?? 0))));
    micro.unparsed_json_rate = r4(rows.filter((r) => !Boolean(r.parsed_json)).length / rows.length);
    micro.hallucination_trial_rate = r4(rows.filter((r) => Number(r.hallucinated_count ?? 0) > 0).length / rows.length);
  } else if (domain === 'deep_arch_to_code') {
    micro.downstream_fail_rate = r4(1 - avg(rows.map((r) => Number(r.downstream_pass_rate ?? 0))));
    micro.mean_spec_chars = Math.round(avg(rows.map((r) => Number(r.spec_chars ?? 0))));
  } else if (domain === 'sec_diligence') {
    micro.layer1_recall = r4(avg(rows.map((r) => Number(r.layer1_recall ?? 0))));
    micro.layer2_provenance = r4(avg(rows.map((r) => Number(r.layer2_provenance ?? 0))));
    micro.layer3_blind_qa = r4(avg(rows.map((r) => Number(r.layer3_blind_qa ?? 0))));
    micro.verdict_accuracy = r4(avg(rows.map((r) => (Boolean(r.verdict_ok) ? 1 : 0))));
    micro.cross_filing_coverage = r4(avg(rows.map((r) => Number(r.cross_filing_coverage ?? 0))));
    micro.numeric_grounding_rate = r4(avg(rows.map((r) => Number(r.numeric_grounding_rate ?? 0))));
  }

  return {
    arm_id: armId,
    arm,
    n: rows.length,
    num_tasks: byTaskMap.size,
    repeats,
    pass_at_1: r4(p1),
    pass_pow_k: r4(pk),
    primary_score: r4(avg(primaryScores)),
    cfr_rate: r4(cfrRate),
    mean_usd: r4(meanUsd),
    total_usd: r4(totalUsd),
    mean_tokens: meanTokens,
    mean_sec: Math.round(meanSec * 10) / 10,
    termination_counts: termCounts,
    micro_actions: micro,
    by_task: Object.fromEntries(byTaskMap),
  };
}

function loadCeilingSummary(): CeilingSummary {
  const dir = join(RESULTS_DIR, 'phase2-ceiling-v2');
  const transferPath = join(dir, 'transfer-results.jsonl');
  const judgePath = join(dir, 'pairwise-judgments.jsonl');
  if (!existsSync(transferPath)) {
    return {
      has_data: false,
      transfer_trials: 0,
      transfer_usd: 0,
      judge_pairs: 0,
      judge_usd: 0,
      by_model_arm: [],
      pairwise_summary: [],
    };
  }
  const tRows = readFileSync(transferPath, 'utf8')
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => JSON.parse(l) as Record<string, unknown>);
  const jRows = existsSync(judgePath)
    ? readFileSync(judgePath, 'utf8')
        .split('\n')
        .filter((l) => l.trim())
        .map((l) => JSON.parse(l) as Record<string, unknown>)
    : [];

  const groups = new Map<string, Record<string, unknown>[]>();
  for (const r of tRows) {
    const k = `${shortModelName(String(r.model_id))}::${String(r.arm_id)}`;
    const list = groups.get(k) ?? [];
    list.push(r);
    groups.set(k, list);
  }
  const byModelArm = [...groups.entries()].map(([k, list]) => {
    const [model_short, arm_id] = k.split('::');
    return {
      model_short,
      arm_id,
      n: list.length,
      tier1_pass_rate: r4(avg(list.map((r) => (Boolean(r.tier1_resolved) ? 1 : 0)))),
      arch_q: r4(avg(list.map((r) => Number(r.arch_q ?? 0)))),
      hidden_trap_survival: r4(avg(list.map((r) => Number(r.hidden_trap_survival ?? 0)))),
      downstream_pass_rate: r4(avg(list.map((r) => (Boolean(r.downstream_resolved) ? 1 : 0)))),
      downstream_f2p: r4(avg(list.map((r) => Number(r.downstream_f2p ?? 0)))),
      mean_usd: r4(avg(list.map((r) => Number(r.total_usd ?? 0)))),
    };
  });

  const jGroups = new Map<string, Record<string, unknown>[]>();
  for (const r of jRows) {
    const k = `${shortModelName(String(r.subject_model_id))}::${String(r.contrast)}`;
    const list = jGroups.get(k) ?? [];
    list.push(r);
    jGroups.set(k, list);
  }
  const pairwiseSummary = [...jGroups.entries()].map(([k, list]) => {
    const [model_short, contrast] = k.split('::');
    const eWins = list.filter((r) => r.winner_arm === 'E').length;
    const aWins = list.filter((r) => r.winner_arm === 'A').length;
    const ties = list.filter((r) => r.winner_arm === 'TIE').length;
    const mf = list.filter((r) => Boolean(r.both_tier1_passed));
    const mfEWins = mf.filter((r) => r.winner_arm === 'E').length;
    const mfTies = mf.filter((r) => r.winner_arm === 'TIE').length;
    return {
      model_short,
      contrast,
      total_judgments: list.length,
      arm_e_wins: eWins,
      arm_a_wins: aWins,
      ties,
      arm_e_win_rate: r4(list.length > 0 ? (eWins + 0.5 * ties) / list.length : 0),
      mistake_free_pairs: mf.length,
      mistake_free_e_win_rate: r4(mf.length > 0 ? (mfEWins + 0.5 * mfTies) / mf.length : 0),
    };
  });

  return {
    has_data: tRows.length > 0,
    transfer_trials: tRows.length,
    transfer_usd: r4(tRows.reduce((s, r) => s + Number(r.total_usd ?? 0), 0)),
    judge_pairs: jRows.length,
    judge_usd: r4(jRows.reduce((s, r) => s + Number(r.judge_usd ?? 0), 0)),
    by_model_arm: byModelArm,
    pairwise_summary: pairwiseSummary,
  };
}

function main() {
  mkdirSync(RESEARCH_DIR, { recursive: true });
  const dirs = readdirSync(RESULTS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  const records: RunLedgerRecord[] = [];
  const contextCliffPoints: ContextCliffPoint[] = [];
  for (const runId of dirs) {
    const p = join(RESULTS_DIR, runId, 'batch-state.jsonl');
    if (!existsSync(p)) continue;
    const rawRows = readFileSync(p, 'utf8')
      .split('\n')
      .filter((l) => l.trim().length > 0)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    if (rawRows.length === 0) continue;

    // Group by model_id in case a multi-model run shares one directory
    const byModel = new Map<string, Record<string, unknown>[]>();
    for (const r of rawRows) {
      const mid = inferModelId(r, runId);
      const list = byModel.get(mid) ?? [];
      list.push(r);
      byModel.set(mid, list);
    }

    for (const [modelId, mRows] of byModel.entries()) {
      const domain = inferDomain(mRows, runId);
      if (domain === 'context_cliff') {
        for (const r of mRows) {
          contextCliffPoints.push({
            run_id: runId,
            model_id: modelId,
            model_short: shortModelName(modelId),
            scale: String(r.scale ?? 'S1') as 'S1' | 'S2' | 'S3' | 'S4',
            pure_reading: Boolean(r.pure_reading),
            num_claims: Number(r.num_claims ?? 0),
            est_corpus_tokens: Number(r.est_corpus_tokens ?? 0),
            est_active_tokens: Number(r.est_active_tokens ?? 0),
            arm_id: String(r.arm_id ?? 'unknown'),
            arm: String(r.arm ?? 'unknown'),
            resolved: Boolean(r.resolved),
            quality_score: r4(Number(r.quality_score ?? 0)),
            claim_verdict_accuracy: r4(Number(r.claim_verdict_accuracy ?? 0)),
            total_tokens: Number(r.total_tokens ?? 0),
            usd_cost: r4(Number(r.usd_cost ?? 0)),
            duration_ms: Number(r.duration_ms ?? 0),
            execution_count: Number(r.execution_count ?? 1),
            termination_reason: String(r.termination_reason ?? 'unknown'),
          });
        }
      }
      const taskIds = [...new Set(mRows.map((r) => String(r.task_id)))].sort();
      const suite = inferSuite(domain, taskIds, runId);
      const byArm = new Map<string, Record<string, unknown>[]>();
      for (const r of mRows) {
        const aid = String(r.arm_id);
        const list = byArm.get(aid) ?? [];
        list.push(r);
        byArm.set(aid, list);
      }
      const arms = [...byArm.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([aid, aRows]) => summarizeArm(domain, aid, aRows));

      const totalUsd = r4(arms.reduce((s, a) => s + a.total_usd, 0));
      const recId = byModel.size > 1 ? `${runId}::${shortModelName(modelId)}` : runId;
      records.push({
        run_id: recId,
        domain,
        suite,
        model_id: modelId,
        model_short: shortModelName(modelId),
        total_trials: mRows.length,
        total_usd: totalUsd,
        task_ids: taskIds,
        arms,
      });
    }
  }

  // Build Before/After Model Ladder across the 3 core domains (coding, survey, architect)
  // For each (model_id, domain), collect all arm results from non-smoke runs and pick Arm A, B, D, and Best FAM Arm E.
  const ladderMap = new Map<string, { model_id: string; domain: DomainKind; arms: Map<string, ArmLedgerStats & { suite: string; run_id: string }> }>();
  for (const rec of records) {
    if (rec.suite === 'v1-coding') continue; // smoke calibration
    if (rec.model_id.startsWith('agy/')) continue; // agy quota runs are summarized in dedicated agy_deep_summary
    if (rec.run_id.startsWith('local-')) continue; // local Strix Halo runs are summarized in dedicated RQ9-RQ11 section
    if (rec.domain !== 'coding' && rec.domain !== 'survey' && rec.domain !== 'architect') continue;
    const key = `${rec.model_id}::${rec.domain}`;
    const entry = ladderMap.get(key) ?? { model_id: rec.model_id, domain: rec.domain, arms: new Map() };
    for (const a of rec.arms) {
      // Prefer larger task coverage if same arm_id ran twice (e.g., full 12 vs subset), otherwise keep latest
      const prev = entry.arms.get(a.arm_id);
      if (!prev || a.num_tasks > prev.num_tasks || (a.num_tasks === prev.num_tasks && a.n >= prev.n)) {
        entry.arms.set(a.arm_id, { ...a, suite: rec.suite, run_id: rec.run_id });
      }
    }
    ladderMap.set(key, entry);
  }

  // Also compute matched-task Diagnostic Core (4 hardest coding, 4 survey, 4 architect) comparisons across all models!
  const DIAG_CODING_4 = new Set([
    'kv-03-secondary-indexes-and-consistency',
    'kv-04-range-scan-cursor-pagination',
    'tpl-03-inheritance-blocks-super-include',
    'tpl-04-autoescape-safe-and-sandbox',
  ]);
  const DIAG_SURVEY_4 = new Set([
    'survey-03-fanout-coordination',
    'survey-04-worktree-exclusivity',
    'survey-05-playbook-optimization',
    'survey-08-sparse-marine-biology',
  ]);
  const DIAG_ARCH_4 = new Set([
    'arch-01-wal-compaction-strategy',
    'arch-02-realtime-event-fanout',
    'arch-03-sandbox-execution-isolation',
    'arch-04-playbook-cache-invalidation',
  ]);

  function subsetMetrics(a: ArmLedgerStats, allowed: Set<string>): { pass1: number; passk: number; score: number; usd: number; covered: number } | null {
    const entries = Object.entries(a.by_task).filter(([tid]) => allowed.has(tid));
    if (entries.length < allowed.size) return null;
    const taskArr = entries.map(([, v]) => ({ passes: v.passes, trials: v.trials }));
    const reps = Math.max(1, ...entries.map(([, v]) => v.trials));
    const totalTrials = entries.reduce((s, [, v]) => s + v.trials, 0);
    const totalScore = entries.reduce((s, [, v]) => s + v.score_sum, 0);
    const totalUsd = entries.reduce((s, [, v]) => s + v.usd_sum, 0);
    return {
      pass1: r4(passAt1(taskArr)),
      passk: r4(passPowM(taskArr, reps)),
      score: r4(totalScore / totalTrials),
      usd: r4(totalUsd / totalTrials),
      covered: entries.length,
    };
  }

  const modelLadder: ModelDomainPoint[] = [];
  for (const [, entry] of ladderMap.entries()) {
    const diagSet = entry.domain === 'coding' ? DIAG_CODING_4 : entry.domain === 'survey' ? DIAG_SURVEY_4 : DIAG_ARCH_4;
    const armList = [...entry.arms.values()];

    // Evaluate all arms on the exact same 4-task Diagnostic Core whenever covered so models are 100% apples-to-apples!
    const evalArm = (a: ArmLedgerStats | undefined) => {
      if (!a) return null;
      const sub = subsetMetrics(a, diagSet);
      if (sub) return { pass1: sub.pass1, passk: sub.passk, score: sub.score, usd: sub.usd, scope: 'diag-4' };
      return { pass1: a.pass_at_1, passk: a.pass_pow_k, score: a.primary_score, usd: a.mean_usd, scope: `full-${a.num_tasks}` };
    };

    const armA = evalArm(armList.find((a) => a.arm === 'single_agent'));
    const armB = evalArm(armList.find((a) => a.arm === 'freeform_subagents'));
    const armDCands = armList.filter((a) => a.arm === 'prompt_matched').map((a) => ({ a, m: evalArm(a)! }));
    armDCands.sort((x, y) => y.m.pass1 - x.m.pass1 || y.m.score - x.m.score || x.m.usd - y.m.usd);
    const armD = armDCands[0]?.m ?? null;

    const famCands = armList
      .filter((a) => a.arm === 'fam_playbook')
      .map((a) => ({ a, m: evalArm(a)! }));
    famCands.sort((x, y) => y.m.pass1 - x.m.pass1 || y.m.passk - x.m.passk || y.m.score - x.m.score || x.m.usd - y.m.usd);
    const bestFam = famCands[0] ?? null;

    modelLadder.push({
      model_id: entry.model_id,
      model_short: shortModelName(entry.model_id),
      domain: entry.domain,
      suite_scope: bestFam?.m.scope ?? armA?.scope ?? 'diag-4',
      arm_a_pass1: armA?.pass1 ?? null,
      arm_a_score: armA?.score ?? null,
      arm_a_usd: armA?.usd ?? null,
      arm_b_pass1: armB?.pass1 ?? null,
      arm_b_score: armB?.score ?? null,
      arm_b_usd: armB?.usd ?? null,
      arm_d_pass1: armD?.pass1 ?? null,
      arm_d_score: armD?.score ?? null,
      arm_d_usd: armD?.usd ?? null,
      best_fam_arm_id: bestFam?.a.arm_id ?? null,
      best_fam_pass1: bestFam?.m.pass1 ?? null,
      best_fam_passk: bestFam?.m.passk ?? null,
      best_fam_score: bestFam?.m.score ?? null,
      best_fam_usd: bestFam?.m.usd ?? null,
      delta_pass1_vs_a: bestFam && armA ? r4(bestFam.m.pass1 - armA.pass1) : null,
      delta_score_vs_a: bestFam && armA ? r4(bestFam.m.score - armA.score) : null,
    });
  }

  const ceiling = loadCeilingSummary();
  const batchTrials = records.reduce((s, r) => s + r.total_trials, 0);
  const batchUsd = r4(records.reduce((s, r) => s + r.total_usd, 0));
  const grandTotalTrials = batchTrials + ceiling.transfer_trials;
  const grandTotalUsd = r4(batchUsd + ceiling.transfer_usd + ceiling.judge_usd);

  // Write ledger.jsonl (compact, without bloated per-task maps)
  const ledgerLines = records.map((rec) =>
    JSON.stringify({
      run_id: rec.run_id,
      domain: rec.domain,
      suite: rec.suite,
      model_id: rec.model_id,
      model_short: rec.model_short,
      total_trials: rec.total_trials,
      total_usd: rec.total_usd,
      num_tasks: rec.task_ids.length,
      arms: rec.arms.map(({ by_task: _bt, ...rest }) => rest),
    }),
  );
  writeFileSync(join(RESEARCH_DIR, 'ledger.jsonl'), ledgerLines.join('\n') + '\n', 'utf8');

  // Write summary.json
  const summary = {
    generated_at: new Date().toISOString(),
    total_runs: records.length,
    total_trials: grandTotalTrials,
    total_usd: grandTotalUsd,
    batch_usd: batchUsd,
    ceiling_usd: r4(ceiling.transfer_usd + ceiling.judge_usd),
    models_tested: [...new Set([...records.map((r) => r.model_short), ...ceiling.by_model_arm.map((c) => c.model_short)])],
    model_ladder: modelLadder,
    ceiling,
    context_cliff: contextCliffPoints,
    runs: records.map((rec) => ({
      run_id: rec.run_id,
      domain: rec.domain,
      suite: rec.suite,
      model_id: rec.model_id,
      model_short: rec.model_short,
      total_trials: rec.total_trials,
      total_usd: rec.total_usd,
      num_tasks: rec.task_ids.length,
      arms: rec.arms.map(({ by_task: _bt, ...rest }) => rest),
    })),
  };
  writeFileSync(join(RESEARCH_DIR, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');

  console.log(
    `[ledger] Indexed ${records.length} runs (${grandTotalTrials} total trials, $${grandTotalUsd.toFixed(4)} total spend) across ${summary.models_tested.length} models: ${summary.models_tested.join(', ')}`,
  );
}

main();
