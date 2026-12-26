#!/usr/bin/env node
/**
 * Comprehensive Dream Playbooks statistical & trace-diagnostics analyzer:
 * Covers Track H1 (DeepSeek coding), Track H2 (Inkling coding), Track I (DreamArchitect v1-architect),
 * and Track J (RQ2 DreamDeveloper-Opt + DreamArchitect-Opt), paired against Track A/B baselines on heldout-6.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { BatchLedgerRow } from './batch.ts';
import { holmBonferroni, pairedComparison, passAt1, passPowM } from './graders/stats.ts';

interface ArchitectLedgerRow {
  key: string;
  task_id: string;
  arm_id: string;
  arm: string;
  trial_index: number;
  termination_reason: string;
  resolved: boolean;
  arch_q: number;
  evidence_coverage: number;
  codebase_binding: number;
  constraint_compliance: number;
  multi_option_coverage: number;
  unread_honesty: number;
  rubric_and_diagrams: number;
  build_brief_actionability: number;
  clear_favor: number;
  usd_cost: number;
  total_tokens: number;
  duration_ms: number;
  execution_count: number;
}

const RESULTS_DIR = resolve('eval-harness/results');
const HELDOUT_6 = new Set([
  'kv-03-secondary-indexes-and-consistency',
  'kv-04-range-scan-cursor-pagination',
  'tpl-01-expression-parser-and-filters',
  'tpl-02-control-flow-loops-and-scoping',
  'tpl-03-inheritance-blocks-super-include',
  'tpl-04-autoescape-safe-and-sandbox',
]);

function loadJsonl<T>(dir: string): T[] {
  const p = join(RESULTS_DIR, dir, 'batch-state.jsonl');
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8')
    .split('\n')
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l) as T);
}

function summarizeCodingSet(title: string, rows: BatchLedgerRow[]) {
  const byArm = new Map<string, BatchLedgerRow[]>();
  for (const r of rows) {
    const list = byArm.get(r.arm_id) ?? [];
    list.push(r);
    byArm.set(r.arm_id, list);
  }
  console.log(`\n## ${title}`);
  console.log('| Arm | N | pass@1 | pass^k | Mean F2P | CFR | Mean USD | Mean Tok | Mean s | Reasons |');
  console.log('| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |');
  const armP = new Map<string, Map<string, number>>();
  for (const [armId, armRows] of [...byArm.entries()].sort()) {
    const repeats = Math.max(1, ...armRows.map((r) => r.trial_index + 1));
    const byTask = new Map<string, { passes: number; trials: number }>();
    const reasons: Record<string, number> = {};
    for (const r of armRows) {
      const e = byTask.get(r.task_id) ?? { passes: 0, trials: 0 };
      e.trials += 1;
      if (r.resolved) e.passes += 1;
      byTask.set(r.task_id, e);
      reasons[r.termination_reason] = (reasons[r.termination_reason] ?? 0) + 1;
    }
    const p1 = passAt1([...byTask.values()]);
    const pk = passPowM([...byTask.values()], repeats);
    const meanF2p = armRows.reduce((s, r) => s + r.f2p_fraction, 0) / armRows.length;
    const cfr = armRows.filter((r) => r.cfr_code !== null).length / armRows.length;
    const meanUsd = armRows.reduce((s, r) => s + r.usd_cost, 0) / armRows.length;
    const meanTok = Math.round(armRows.reduce((s, r) => s + r.total_tokens, 0) / armRows.length);
    const meanSec = armRows.reduce((s, r) => s + r.duration_ms, 0) / armRows.length / 1000;
    const rStr = Object.entries(reasons)
      .map(([k, v]) => `${k}:${v}`)
      .join(', ');
    console.log(
      `| \`${armId}\` | ${armRows.length} | ${(p1 * 100).toFixed(1)}% | ${(pk * 100).toFixed(1)}% | ${(meanF2p * 100).toFixed(1)}% | ${(cfr * 100).toFixed(1)}% | $${meanUsd.toFixed(4)} | ${meanTok} | ${meanSec.toFixed(1)}s | ${rStr} |`,
    );
    const pm = new Map<string, number>();
    for (const [tid, v] of byTask) pm.set(tid, v.passes / v.trials);
    armP.set(armId, pm);
  }
  return armP;
}

function summarizeArchSet(title: string, rows: ArchitectLedgerRow[]) {
  const byArm = new Map<string, ArchitectLedgerRow[]>();
  for (const r of rows) {
    const list = byArm.get(r.arm_id) ?? [];
    list.push(r);
    byArm.set(r.arm_id, list);
  }
  console.log(`\n## ${title}`);
  console.log('| Arm | N | Mean ArchQ | pass@1 | pass^2 | Evid | Sym | Constr | Opts | Unread | Rub+Mmd | Brief | Favor | Mean USD | Mean s | Reasons |');
  console.log('| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | :--- |');
  const armQ = new Map<string, Map<string, number>>();
  const armP = new Map<string, Map<string, number>>();
  for (const [armId, armRows] of [...byArm.entries()].sort()) {
    const byTask = new Map<string, { passes: number; trials: number; qSum: number }>();
    const reasons: Record<string, number> = {};
    for (const r of armRows) {
      const e = byTask.get(r.task_id) ?? { passes: 0, trials: 0, qSum: 0 };
      e.trials += 1;
      if (r.resolved) e.passes += 1;
      e.qSum += r.arch_q;
      byTask.set(r.task_id, e);
      reasons[r.termination_reason] = (reasons[r.termination_reason] ?? 0) + 1;
    }
    const avg = (fn: (r: ArchitectLedgerRow) => number) => armRows.reduce((s, r) => s + fn(r), 0) / armRows.length;
    const pct = (fn: (r: ArchitectLedgerRow) => number) => `${(avg(fn) * 100).toFixed(0)}%`;
    const p1 = passAt1([...byTask.values()]);
    const pk = passPowM([...byTask.values()], 2);
    const rStr = Object.entries(reasons)
      .map(([k, v]) => `${k}:${v}`)
      .join(', ');
    console.log(
      `| \`${armId}\` | ${armRows.length} | ${avg((r) => r.arch_q).toFixed(3)} | ${(p1 * 100).toFixed(1)}% | ${(pk * 100).toFixed(1)}% | ${pct((r) => r.evidence_coverage)} | ${pct((r) => r.codebase_binding)} | ${pct((r) => r.constraint_compliance)} | ${pct((r) => r.multi_option_coverage)} | ${pct((r) => r.unread_honesty)} | ${pct((r) => r.rubric_and_diagrams)} | ${pct((r) => r.build_brief_actionability)} | ${pct((r) => r.clear_favor)} | $${avg((r) => r.usd_cost).toFixed(4)} | ${(avg((r) => r.duration_ms) / 1000).toFixed(1)}s | ${rStr} |`,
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
  return { armQ, armP };
}

function printPaired(title: string, pairs: { label: string; t: Map<string, number>; b: Map<string, number>; pct?: boolean }[]) {
  const res = pairs
    .map((p) => {
      if (!p.t || !p.b) return null;
      const shared = [...p.t.keys()].filter((k) => p.b.has(k)).sort();
      if (shared.length === 0) return null;
      return { ...p, n: shared.length, cmp: pairedComparison(shared.map((k) => p.t.get(k)!), shared.map((k) => p.b.get(k)!)) };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
  const holm = holmBonferroni(res.map((r) => r.cmp.pValue));
  console.log(`\n### ${title}`);
  console.log('| Contrast | n | Delta | 95% CI | Perm p | Holm p |');
  console.log('| :--- | ---: | ---: | :--- | ---: | ---: |');
  res.forEach((r, i) => {
    const sc = r.pct ? 100 : 1;
    const suf = r.pct ? ' pp' : '';
    const d = (r.cmp.delta * sc >= 0 ? '+' : '') + (r.cmp.delta * sc).toFixed(r.pct ? 1 : 3) + suf;
    const ci = `[${(r.cmp.ciLow * sc).toFixed(r.pct ? 1 : 3)}, ${(r.cmp.ciHigh * sc).toFixed(r.pct ? 1 : 3)}]${suf}`;
    console.log(`| ${r.label} | ${r.n} | ${d} | ${ci} | ${r.cmp.pValue.toFixed(4)} | ${holm[i].toFixed(4)} |`);
  });
}

function traceTable(runDirs: string[]) {
  console.log('\n## Inner FAM Trace Diagnostics — Dream Runs');
  console.log('| Run / Arm | N | Avg Execs | 1st-Try Acc | Max Rep | Fanout | Terminations |');
  console.log('| :--- | ---: | ---: | ---: | ---: | ---: | :--- |');
  for (const dir of runDirs) {
    const tdRoot = join(RESULTS_DIR, dir, 'trials');
    if (!existsSync(tdRoot)) continue;
    const byArm = new Map<string, { n: number; execs: number; acc: number; rep: number; fan: number; reasons: Record<string, number> }>();
    for (const entry of readdirSync(tdRoot)) {
      const p = join(tdRoot, entry, 'trace-diagnostics.json');
      if (!existsSync(p)) continue;
      const armId = entry.split('__')[1] ?? '?';
      const td = JSON.parse(readFileSync(p, 'utf8'));
      const out = JSON.parse(readFileSync(join(tdRoot, entry, 'outcome.json'), 'utf8'));
      const a = byArm.get(armId) ?? { n: 0, execs: 0, acc: 0, rep: 0, fan: 0, reasons: {} };
      a.n += 1;
      a.execs += td.execution_count ?? 0;
      a.acc += td.first_try_acceptance_rate ?? 0;
      const counts = td.iterations_by_step ? Object.values(td.iterations_by_step as Record<string, number>) : [];
      a.rep += counts.length ? Math.max(...counts) : 0;
      a.fan += Array.isArray(td.fanout_families) ? td.fanout_families.length : 0;
      a.reasons[out.termination_reason] = (a.reasons[out.termination_reason] ?? 0) + 1;
      byArm.set(armId, a);
    }
    for (const [armId, a] of [...byArm.entries()].sort()) {
      const rStr = Object.entries(a.reasons)
        .map(([k, v]) => `${k}:${v}`)
        .join(', ');
      console.log(
        `| ${dir}: \`${armId}\` | ${a.n} | ${(a.execs / a.n).toFixed(1)} | ${((a.acc / a.n) * 100).toFixed(1)}% | ${(a.rep / a.n).toFixed(2)} | ${(a.fan / a.n).toFixed(2)} | ${rStr} |`,
      );
    }
  }
}

// Compute Dream spend + Grand total spend across ALL 15 result dirs
const dreamDirs = [
  'rq1-dream-coding-deepseek',
  'rq1-dream-coding-inkling',
  'rq2-dream-dev-opt-deepseek',
  'rq2-dream-dev-opt-inkling',
  'rq1-dream-architect-deepseek',
  'rq2-dream-arch-opt-deepseek',
];
let dreamTrials = 0;
let dreamUsd = 0;
for (const d of dreamDirs) {
  const rows = loadJsonl<{ usd_cost?: number }>(d);
  dreamTrials += rows.length;
  dreamUsd += rows.reduce((s, r) => s + (r.usd_cost ?? 0), 0);
}
let allTrials = 0;
let allUsd = 0;
for (const d of readdirSync(RESULTS_DIR)) {
  const rows = loadJsonl<{ usd_cost?: number }>(d);
  allTrials += rows.length;
  allUsd += rows.reduce((s, r) => s + (r.usd_cost ?? 0), 0);
}
console.log(`# DREAM PLAYBOOKS SUMMARY — ${dreamTrials} DREAM TRIALS ($${dreamUsd.toFixed(4)}) | GRAND TOTAL ALL RUNS: ${allTrials} TRIALS ($${allUsd.toFixed(4)} / $100.00)`);

// DeepSeek heldout-6 combined coding table (Track A baselines + Track E spec_opt_joint + Dream)
const trackA = loadJsonl<BatchLedgerRow>('rq1-v2hard-deepseek-v41flash').filter((r) => HELDOUT_6.has(r.task_id));
const dreamDs = loadJsonl<BatchLedgerRow>('rq1-dream-coding-deepseek');
const dreamDevOptDs = loadJsonl<BatchLedgerRow>('rq2-dream-dev-opt-deepseek');
const pDs = summarizeCodingSet('DeepSeek-V4.1-Flash Coding on heldout-6 (Track A Baselines vs Dream Playbooks)', [
  ...trackA,
  ...dreamDs,
  ...dreamDevOptDs,
]);

// Inkling-2-Mini heldout-6 combined coding table (Track B baselines + Dream)
const trackB = loadJsonl<BatchLedgerRow>('rq1-v2hard-inkling-2-mini').filter((r) => HELDOUT_6.has(r.task_id));
const dreamInk = loadJsonl<BatchLedgerRow>('rq1-dream-coding-inkling');
const dreamDevOptInk = loadJsonl<BatchLedgerRow>('rq2-dream-dev-opt-inkling');
const pInk = summarizeCodingSet('Inkling-2-Mini Coding on heldout-6 (Track B Baselines vs Dream Playbooks)', [
  ...trackB,
  ...dreamInk,
  ...dreamDevOptInk,
]);

printPaired('Inkling-2-Mini Coding Contrasts (heldout-6, pass@1)', [
  { label: '`fam_dream_dev_opt` vs Baseline `fam_dream_developer`', t: pInk.get('fam_dream_dev_opt')!, b: pInk.get('fam_dream_developer')!, pct: true },
  { label: '`fam_dream_dev_opt` vs `fam_dream_implementor`', t: pInk.get('fam_dream_dev_opt')!, b: pInk.get('fam_dream_implementor')!, pct: true },
  { label: '`fam_dream_dev_opt` vs `single_agent`', t: pInk.get('fam_dream_dev_opt')!, b: pInk.get('single_agent')!, pct: true },
  { label: '`fam_dream_dev_opt` vs `fam_min2`', t: pInk.get('fam_dream_dev_opt')!, b: pInk.get('fam_min2')!, pct: true },
  { label: '`fam_dream_implementor` vs `fam_dream_developer`', t: pInk.get('fam_dream_implementor')!, b: pInk.get('fam_dream_developer')!, pct: true },
]);

// DreamArchitect v1-architect combined table
const archBase = loadJsonl<ArchitectLedgerRow>('rq1-dream-architect-deepseek');
const archOpt = loadJsonl<ArchitectLedgerRow>('rq2-dream-arch-opt-deepseek');
const archRes = summarizeArchSet('DreamArchitect on v1-architect (4 Grounded Architecture Surveys, DeepSeek-V4.1-Flash)', [
  ...archBase,
  ...archOpt,
]);

printPaired('DreamArchitect Contrasts on v1-architect (Mean ArchQ)', [
  { label: '`fam_dream_architect` vs `single_agent`', t: archRes.armQ.get('fam_dream_architect')!, b: archRes.armQ.get('single_agent')! },
  { label: '`fam_dream_architect` vs `freeform_subagents`', t: archRes.armQ.get('fam_dream_architect')!, b: archRes.armQ.get('freeform_subagents')! },
  { label: '`fam_dream_arch_opt` vs `single_agent`', t: archRes.armQ.get('fam_dream_arch_opt')!, b: archRes.armQ.get('single_agent')! },
  { label: '`fam_dream_arch_opt` vs `freeform_subagents`', t: archRes.armQ.get('fam_dream_arch_opt')!, b: archRes.armQ.get('freeform_subagents')! },
  { label: '`fam_dream_arch_opt` vs Baseline `fam_dream_architect`', t: archRes.armQ.get('fam_dream_arch_opt')!, b: archRes.armQ.get('fam_dream_architect')! },
]);

printPaired('DreamArchitect Contrasts on v1-architect (Binary pass@1)', [
  { label: '`fam_dream_architect` vs `single_agent`', t: archRes.armP.get('fam_dream_architect')!, b: archRes.armP.get('single_agent')!, pct: true },
  { label: '`fam_dream_arch_opt` vs `single_agent`', t: archRes.armP.get('fam_dream_arch_opt')!, b: archRes.armP.get('single_agent')!, pct: true },
  { label: '`fam_dream_arch_opt` vs `freeform_subagents`', t: archRes.armP.get('fam_dream_arch_opt')!, b: archRes.armP.get('freeform_subagents')!, pct: true },
]);

traceTable(dreamDirs);
