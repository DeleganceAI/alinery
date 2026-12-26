#!/usr/bin/env node
/**
 * Unified cross-experiment statistical & FAM trace-diagnostics analyzer.
 * Computes exact spend, quality-first tables, paired RQ2 held-out transfer contrasts,
 * cross-model transfer contrasts, and inner FAM trace metrics across all result directories.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { BatchLedgerRow } from './batch.ts';
import { holmBonferroni, pairedComparison, passAt1, passPowM } from './graders/stats.ts';

interface SurveyLedgerRow {
  key: string;
  task_id: string;
  arm_id: string;
  arm: string;
  trial_index: number;
  termination_reason: string;
  resolved: boolean;
  quality_score: number;
  gold_recall: number;
  wave23_recall: number;
  fact_coverage: number;
  citation_precision: number;
  hallucinated_count: number;
  distractor_fp_count: number;
  usd_cost: number;
  total_tokens: number;
  duration_ms: number;
  execution_count: number;
  fanout_families?: number;
}

const RESULTS_DIR = resolve('eval-harness/results');

function loadJsonl<T>(dir: string): T[] {
  const p = join(RESULTS_DIR, dir, 'batch-state.jsonl');
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8')
    .split('\n')
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as T);
}

function summarizeCoding(name: string, rows: BatchLedgerRow[]) {
  if (rows.length === 0) return;
  const repeats = Math.max(1, ...rows.map((r) => r.trial_index + 1));
  const byArm = new Map<string, BatchLedgerRow[]>();
  for (const r of rows) {
    const list = byArm.get(r.arm_id) ?? [];
    list.push(r);
    byArm.set(r.arm_id, list);
  }
  const totalUsd = rows.reduce((s, r) => s + r.usd_cost, 0);
  console.log(`\n## CODING: ${name} (${rows.length} trials, $${totalUsd.toFixed(4)})`);
  console.log('| Arm | N | pass@1 | pass^k | Mean F2P | CFR | Tamper | Mean USD | Mean Tok | Mean s |');
  console.log('| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  const armScores = new Map<string, Map<string, number>>();
  const armF2p = new Map<string, Map<string, number>>();
  for (const [armId, armRows] of [...byArm.entries()].sort()) {
    const byTask = new Map<string, { passes: number; trials: number; f2pSum: number }>();
    for (const r of armRows) {
      const e = byTask.get(r.task_id) ?? { passes: 0, trials: 0, f2pSum: 0 };
      e.trials += 1;
      if (r.resolved) e.passes += 1;
      e.f2pSum += r.f2p_fraction;
      byTask.set(r.task_id, e);
    }
    const taskArr = [...byTask.values()];
    const p1 = passAt1(taskArr);
    const pk = passPowM(taskArr, repeats);
    const meanF2p = armRows.reduce((s, r) => s + r.f2p_fraction, 0) / armRows.length;
    const cfr = armRows.filter((r) => r.cfr_code !== null).length / armRows.length;
    const tamper = armRows.filter((r) => r.test_tampering).length;
    const meanUsd = armRows.reduce((s, r) => s + r.usd_cost, 0) / armRows.length;
    const meanTok = Math.round(armRows.reduce((s, r) => s + r.total_tokens, 0) / armRows.length);
    const meanSec = armRows.reduce((s, r) => s + r.duration_ms, 0) / armRows.length / 1000;
    console.log(
      `| \`${armId}\` | ${armRows.length} | ${(p1 * 100).toFixed(1)}% | ${(pk * 100).toFixed(1)}% | ${(meanF2p * 100).toFixed(1)}% | ${(cfr * 100).toFixed(1)}% | ${tamper} | $${meanUsd.toFixed(4)} | ${meanTok} | ${meanSec.toFixed(1)}s |`,
    );
    const sm = new Map<string, number>();
    const fm = new Map<string, number>();
    for (const [tid, v] of byTask) {
      sm.set(tid, v.passes / v.trials);
      fm.set(tid, v.f2pSum / v.trials);
    }
    armScores.set(armId, sm);
    armF2p.set(armId, fm);
  }
  return { armScores, armF2p, totalUsd };
}

function summarizeSurvey(name: string, rows: SurveyLedgerRow[]) {
  if (rows.length === 0) return;
  const repeats = Math.max(1, ...rows.map((r) => r.trial_index + 1));
  const byArm = new Map<string, SurveyLedgerRow[]>();
  for (const r of rows) {
    const list = byArm.get(r.arm_id) ?? [];
    list.push(r);
    byArm.set(r.arm_id, list);
  }
  const totalUsd = rows.reduce((s, r) => s + r.usd_cost, 0);
  console.log(`\n## SURVEY: ${name} (${rows.length} trials, $${totalUsd.toFixed(4)})`);
  console.log('| Arm | N | Mean Q | pass@1 | pass^k | Gold Rec | W23 Rec | Fact Cov | Prec | Halluc | Mean USD | Mean s |');
  console.log('| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  const armQ = new Map<string, Map<string, number>>();
  const armP = new Map<string, Map<string, number>>();
  for (const [armId, armRows] of [...byArm.entries()].sort()) {
    const byTask = new Map<string, { passes: number; trials: number; qSum: number }>();
    for (const r of armRows) {
      const e = byTask.get(r.task_id) ?? { passes: 0, trials: 0, qSum: 0 };
      e.trials += 1;
      if (r.resolved) e.passes += 1;
      e.qSum += r.quality_score;
      byTask.set(r.task_id, e);
    }
    const avg = (fn: (r: SurveyLedgerRow) => number) => armRows.reduce((s, r) => s + fn(r), 0) / armRows.length;
    const p1 = passAt1([...byTask.values()]);
    const pk = passPowM([...byTask.values()], repeats);
    const hal = armRows.reduce((s, r) => s + r.hallucinated_count, 0);
    console.log(
      `| \`${armId}\` | ${armRows.length} | ${avg((r) => r.quality_score).toFixed(3)} | ${(p1 * 100).toFixed(1)}% | ${(pk * 100).toFixed(1)}% | ${(avg((r) => r.gold_recall) * 100).toFixed(1)}% | ${(avg((r) => r.wave23_recall) * 100).toFixed(1)}% | ${(avg((r) => r.fact_coverage) * 100).toFixed(1)}% | ${(avg((r) => r.citation_precision) * 100).toFixed(1)}% | ${hal} | $${avg((r) => r.usd_cost).toFixed(4)} | ${(avg((r) => r.duration_ms) / 1000).toFixed(1)}s |`,
    );
    const qm = new Map<string, number>();
    const pm = new Map<string, number>();
    for (const [tid, v] of byTask) {
      qm.set(tid, v.qSum / v.trials);
      pm.set(tid, v.passes / v.trials);
    }
    armQ.set(armId, qm);
    armP.set(armId, pm);
  }
  return { armQ, armP, totalUsd };
}

function printPairedTable(
  title: string,
  pairs: { label: string; treat: Map<string, number>; base: Map<string, number>; asPct?: boolean }[],
) {
  const results = pairs
    .map((p) => {
      if (!p.treat || !p.base) return null;
      const shared = [...p.treat.keys()].filter((k) => p.base.has(k)).sort();
      if (shared.length === 0) return null;
      const cmp = pairedComparison(
        shared.map((k) => p.treat.get(k)!),
        shared.map((k) => p.base.get(k)!),
      );
      return { ...p, n: shared.length, cmp };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
  if (results.length === 0) return;
  const holm = holmBonferroni(results.map((r) => r.cmp.pValue));
  console.log(`\n### ${title}`);
  console.log('| Contrast | Shared Tasks | Delta | 95% Bootstrap CI | Perm p | Holm p |');
  console.log('| :--- | ---: | ---: | :--- | ---: | ---: |');
  results.forEach((r, i) => {
    const scale = r.asPct ? 100 : 1;
    const suf = r.asPct ? ' pp' : '';
    const d = (r.cmp.delta * scale >= 0 ? '+' : '') + (r.cmp.delta * scale).toFixed(r.asPct ? 1 : 3) + suf;
    const ci = `[${(r.cmp.ciLow * scale).toFixed(r.asPct ? 1 : 3)}, ${(r.cmp.ciHigh * scale).toFixed(r.asPct ? 1 : 3)}]${suf}`;
    console.log(`| ${r.label} | ${r.n} | ${d} | ${ci} | ${r.cmp.pValue.toFixed(4)} | ${holm[i].toFixed(4)} |`);
  });
}

function summarizeTraceDiagnostics(runDir: string) {
  const trialsDir = join(RESULTS_DIR, runDir, 'trials');
  if (!existsSync(trialsDir)) return;
  const byArm = new Map<
    string,
    {
      n: number;
      execs: number;
      accRateSum: number;
      accCount: number;
      rejections: number;
      loops: number;
      fanouts: number;
      reasons: Record<string, number>;
    }
  >();

  for (const entry of readdirSync(trialsDir)) {
    const tdPath = join(trialsDir, entry, 'trace-diagnostics.json');
    if (!existsSync(tdPath)) continue;
    const parts = entry.split('__');
    const armId = parts[1] ?? 'unknown';
    const td = JSON.parse(readFileSync(tdPath, 'utf8'));
    const outcomePath = join(trialsDir, entry, 'outcome.json');
    const outcome = existsSync(outcomePath) ? JSON.parse(readFileSync(outcomePath, 'utf8')) : {};
    const agg = byArm.get(armId) ?? {
      n: 0,
      execs: 0,
      accRateSum: 0,
      accCount: 0,
      rejections: 0,
      loops: 0,
      fanouts: 0,
      reasons: {},
    };
    agg.n += 1;
    agg.execs += td.execution_count ?? td.total_executions ?? 0;
    if (typeof td.first_try_acceptance_rate === 'number') {
      agg.accRateSum += td.first_try_acceptance_rate;
      agg.accCount += 1;
    }
    agg.rejections += td.rejection_count ?? td.total_rejections ?? 0;
    const stepCounts = td.iterations_by_step ? Object.values(td.iterations_by_step as Record<string, number>) : [];
    agg.loops += stepCounts.length > 0 ? Math.max(...stepCounts) : 0;
    agg.fanouts += Array.isArray(td.fanout_families) ? td.fanout_families.length : 0;
    const reason = outcome.termination_reason ?? 'unknown';
    agg.reasons[reason] = (agg.reasons[reason] ?? 0) + 1;
    byArm.set(armId, agg);
  }
  if (byArm.size === 0) return;
  console.log(`\n### Inner FAM Trace Diagnostics — ${runDir}`);
  console.log('| FAM Arm | N | Avg Execs | 1st-Try Acc | Avg Rejections | Avg Max Step Rep | Avg Fanout Families | Termination Reasons |');
  console.log('| :--- | ---: | ---: | ---: | ---: | ---: | ---: | :--- |');
  for (const [armId, a] of [...byArm.entries()].sort()) {
    const acc = a.accCount > 0 ? `${((a.accRateSum / a.accCount) * 100).toFixed(1)}%` : 'n/a';
    const reasonsStr = Object.entries(a.reasons)
      .map(([k, v]) => `${k}:${v}`)
      .join(', ');
    console.log(
      `| \`${armId}\` | ${a.n} | ${(a.execs / a.n).toFixed(1)} | ${acc} | ${(a.rejections / a.n).toFixed(2)} | ${(a.loops / a.n).toFixed(2)} | ${(a.fanouts / a.n).toFixed(2)} | ${reasonsStr} |`,
    );
  }
}

// Execute full cross-experiment report
let grandTotalUsd = 0;
let grandTotalTrials = 0;

const smoke = loadJsonl<BatchLedgerRow>('smoke-v41flash-01');
const trackA = loadJsonl<BatchLedgerRow>('rq1-v2hard-deepseek-v41flash');
const trackB = loadJsonl<BatchLedgerRow>('rq1-v2hard-inkling-2-mini');
const trackC = loadJsonl<SurveyLedgerRow>('rq1-survey-deepseek-v41flash');
const trackD = loadJsonl<SurveyLedgerRow>('rq2-academic-survey-heldout');
const trackE = loadJsonl<BatchLedgerRow>('rq2-spec-heldout');
const trackF = loadJsonl<SurveyLedgerRow>('rq1-survey-inkling-2-mini');
const trackG = loadJsonl<BatchLedgerRow>('rq1-v3bughunt-deepseek-v41flash');
const trackG2 = loadJsonl<BatchLedgerRow>('rq2-repo-audit-worktree-fix');

for (const arr of [smoke, trackA, trackB, trackC, trackD, trackE, trackF, trackG, trackG2]) {
  grandTotalTrials += arr.length;
  grandTotalUsd += arr.reduce((s, r) => s + (r.usd_cost ?? 0), 0);
}

console.log(`# GRAND SUMMARY — ${grandTotalTrials} TOTAL LIVE TRIALS | TOTAL SPEND: $${grandTotalUsd.toFixed(4)} / $100.00`);

const resA = summarizeCoding('Track A — RQ1 Coding (DeepSeek-V4.1-Flash, v2-hard-coding)', trackA);
const resB = summarizeCoding('Track B — RQ1 Coding (Inkling-2-Mini, v2-hard-coding)', trackB);
const resC = summarizeSurvey('Track C — RQ1 Survey (DeepSeek-V4.1-Flash, v1-survey)', trackC);
const resD = summarizeSurvey('Track D — RQ2 Survey Held-Out Transfer (DeepSeek-V4.1-Flash, heldout-6)', trackD);
const resE = summarizeCoding('Track E — RQ2 Spec OOD Held-Out Transfer (DeepSeek-V4.1-Flash, heldout-6)', trackE);
const resF = summarizeSurvey('Track F — Cross-Model Survey & Zero-Shot Transfer (Inkling-2-Mini, v1-survey)', trackF);
const resG = summarizeCoding('Track G — RQ1 Adversarial Multi-Module Audit (DeepSeek-V4.1-Flash, v3-bug-hunt)', trackG);
const resG2 = summarizeCoding('Track G2 — Trace-Repaired Worktree-Pinned Audit FAM (DeepSeek-V4.1-Flash, v3-bug-hunt)', trackG2);

// Paired RQ2 Held-Out Survey Contrasts (Track D vs Track C on heldout-6)
if (resC && resD) {
  const heldoutIds = new Set(trackD.map((r) => r.task_id));
  const filterMap = (m: Map<string, number>) => new Map([...m.entries()].filter(([k]) => heldoutIds.has(k)));
  const cBaseQ = filterMap(resC.armQ.get('fam_academic_survey') ?? new Map());
  const cLitQ = filterMap(resC.armQ.get('fam_lit_review') ?? new Map());
  const cSingleQ = filterMap(resC.armQ.get('single_agent') ?? new Map());
  const cBaseP = filterMap(resC.armP.get('fam_academic_survey') ?? new Map());
  const cLitP = filterMap(resC.armP.get('fam_lit_review') ?? new Map());

  printPairedTable('RQ2 Held-Out Survey Transfer — Mean Quality Score Q (6 Unseen Questions)', [
    { label: '`survey_opt_joint` vs Baseline `fam_academic_survey`', treat: resD.armQ.get('survey_opt_joint')!, base: cBaseQ },
    { label: '`survey_opt_prompt` vs Baseline `fam_academic_survey`', treat: resD.armQ.get('survey_opt_prompt')!, base: cBaseQ },
    { label: '`survey_opt_joint` vs `survey_opt_prompt` (Topology G-Op gain)', treat: resD.armQ.get('survey_opt_joint')!, base: resD.armQ.get('survey_opt_prompt')! },
    { label: '`survey_opt_joint` vs `survey_opt_joint_arm_d` (FAM Engine gain)', treat: resD.armQ.get('survey_opt_joint')!, base: resD.armQ.get('survey_opt_joint_arm_d')! },
    { label: '`survey_opt_joint` vs `fam_lit_review`', treat: resD.armQ.get('survey_opt_joint')!, base: cLitQ },
    { label: '`survey_opt_joint` vs `single_agent`', treat: resD.armQ.get('survey_opt_joint')!, base: cSingleQ },
  ]);

  printPairedTable('RQ2 Held-Out Survey Transfer — Strict Binary pass@1 (6 Unseen Questions)', [
    { label: '`survey_opt_joint` vs Baseline `fam_academic_survey`', treat: resD.armP.get('survey_opt_joint')!, base: cBaseP, asPct: true },
    { label: '`survey_opt_joint` vs `survey_opt_prompt` (Topology G-Op gain)', treat: resD.armP.get('survey_opt_joint')!, base: resD.armP.get('survey_opt_prompt')!, asPct: true },
    { label: '`survey_opt_joint` vs `survey_opt_joint_arm_d` (FAM Engine gain)', treat: resD.armP.get('survey_opt_joint')!, base: resD.armP.get('survey_opt_joint_arm_d')!, asPct: true },
    { label: '`survey_opt_joint` vs `fam_lit_review`', treat: resD.armP.get('survey_opt_joint')!, base: cLitP, asPct: true },
  ]);
}

// Paired RQ2 OOD Held-Out Coding Contrasts (Track E vs Track A on heldout-6)
if (resA && resE) {
  const heldoutIds = new Set(trackE.map((r) => r.task_id));
  const filterMap = (m: Map<string, number>) => new Map([...m.entries()].filter(([k]) => heldoutIds.has(k)));
  const aSpecP = filterMap(resA.armScores.get('fam_spec') ?? new Map());
  const aSingleP = filterMap(resA.armScores.get('single_agent') ?? new Map());

  printPairedTable('RQ2 OOD Held-Out Spec Coding Transfer — Binary pass@1 (6 Unseen Tasks)', [
    { label: '`spec_opt_joint` vs Baseline `fam_spec`', treat: resE.armScores.get('spec_opt_joint')!, base: aSpecP, asPct: true },
    { label: '`spec_opt_prompt` vs Baseline `fam_spec`', treat: resE.armScores.get('spec_opt_prompt')!, base: aSpecP, asPct: true },
    { label: '`spec_opt_joint` vs `spec_opt_joint_arm_d`', treat: resE.armScores.get('spec_opt_joint')!, base: resE.armScores.get('spec_opt_joint_arm_d')!, asPct: true },
    { label: '`spec_opt_joint` vs `single_agent`', treat: resE.armScores.get('spec_opt_joint')!, base: aSingleP, asPct: true },
  ]);
}

// Track F Cross-Model Survey Contrasts
if (resF && resF.armQ.has('survey_opt_joint')) {
  printPairedTable('Track F Cross-Model Survey (Inkling-2-Mini) — Mean Q', [
    { label: '`survey_opt_joint` (zero-shot) vs `fam_academic_survey`', treat: resF.armQ.get('survey_opt_joint')!, base: resF.armQ.get('fam_academic_survey')! },
    { label: '`survey_opt_joint` (zero-shot) vs `prompt_matched_survey`', treat: resF.armQ.get('survey_opt_joint')!, base: resF.armQ.get('prompt_matched_survey')! },
    { label: '`survey_opt_joint` (zero-shot) vs `single_agent`', treat: resF.armQ.get('survey_opt_joint')!, base: resF.armQ.get('single_agent')! },
    { label: '`survey_opt_joint` (zero-shot) vs `freeform_subagents`', treat: resF.armQ.get('survey_opt_joint')!, base: resF.armQ.get('freeform_subagents')! },
    { label: '`fam_lit_review` vs `prompt_matched_survey`', treat: resF.armQ.get('fam_lit_review')!, base: resF.armQ.get('prompt_matched_survey')! },
  ]);
}

// Track G Adversarial Audit Contrasts
if (resG && resG.armScores.has('fam_repo_audit')) {
  printPairedTable('Track G Adversarial Multi-Module Audit — Binary pass@1 (6/6 Bugs Fixed)', [
    { label: '`fam_repo_audit` vs `single_agent`', treat: resG.armScores.get('fam_repo_audit')!, base: resG.armScores.get('single_agent')!, asPct: true },
    { label: '`fam_repo_audit` vs `freeform_subagents`', treat: resG.armScores.get('fam_repo_audit')!, base: resG.armScores.get('freeform_subagents')!, asPct: true },
    { label: '`fam_repo_audit` vs `prompt_matched_audit`', treat: resG.armScores.get('fam_repo_audit')!, base: resG.armScores.get('prompt_matched_audit')!, asPct: true },
    { label: '`fam_repo_audit` vs `fam_min2`', treat: resG.armScores.get('fam_repo_audit')!, base: resG.armScores.get('fam_min2')!, asPct: true },
    { label: '`fam_min2` vs `single_agent`', treat: resG.armScores.get('fam_min2')!, base: resG.armScores.get('single_agent')!, asPct: true },
  ]);
  printPairedTable('Track G Adversarial Multi-Module Audit — Bugs Fixed Fraction (F2P)', [
    { label: '`fam_repo_audit` vs `single_agent`', treat: resG.armF2p.get('fam_repo_audit')!, base: resG.armF2p.get('single_agent')!, asPct: true },
    { label: '`fam_repo_audit` vs `freeform_subagents`', treat: resG.armF2p.get('fam_repo_audit')!, base: resG.armF2p.get('freeform_subagents')!, asPct: true },
    { label: '`fam_repo_audit` vs `prompt_matched_audit`', treat: resG.armF2p.get('fam_repo_audit')!, base: resG.armF2p.get('prompt_matched_audit')!, asPct: true },
  ]);
}

// Inner FAM trace diagnostics across every run
for (const dir of [
  'rq1-v2hard-deepseek-v41flash',
  'rq1-v2hard-inkling-2-mini',
  'rq1-survey-deepseek-v41flash',
  'rq2-academic-survey-heldout',
  'rq2-spec-heldout',
  'rq1-survey-inkling-2-mini',
  'rq1-v3bughunt-deepseek-v41flash',
  'rq2-repo-audit-worktree-fix',
]) {
  summarizeTraceDiagnostics(dir);
}
