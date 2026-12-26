#!/usr/bin/env node
/**
 * RQ9 & RQ10 Portfolio Coverage, Core FAM Basis Set-Cover, and Failure Diagnostics Analyzer.
 *
 * Usage:
 *   node eval-harness/src/research/analyzePortfolio.ts <run-dir-1> [run-dir-2 ...] [--json out.json] [--include-diagnostics]
 *
 * Computes:
 *   1. Per-arm summary (pass@1, pass^k, mean f2p_fraction, p2p_ok, CFR, mean tokens, mean wall-sec, termination reasons).
 *   2. Task x Arm score matrix (pass/fail + f2p_fraction).
 *   3. RQ9 FAM Portfolio Coverage:
 *      - Best baseline (non-FAM: single_agent / freeform_subagents / prompt_matched)
 *      - Best single FAM
 *      - Oracle FAM Portfolio Ceiling (mean_t max_F pass_rate(M,F,t) and max_F f2p(M,F,t))
 *      - Oracle Gap (Oracle Portfolio - Best Single FAM)
 *      - Exact Minimum Set-Cover Core FAM Basis (smallest subset of FAMs achieving Oracle pass coverage)
 *      - Greedy marginal coverage curve for k = 1, 2, 3, ...
 *   4. Optional trace failure diagnostics (reading trial directories for failing trials).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { passAt1, passPowM } from '../graders/stats.ts';

export interface BatchTrialRow {
  key?: string;
  task_id: string;
  arm_id: string;
  arm: string;
  trial_index?: number;
  repeat?: number;
  resolved: boolean;
  f2p_fraction?: number;
  quality_score?: number;
  arch_q?: number;
  p2p_passed?: boolean;
  p2p_ok?: boolean;
  cfr?: boolean;
  cfr_code?: string | null;
  termination_reason?: string;
  total_tokens?: number;
  duration_ms?: number;
  wall_clock_ms?: number;
  usd_cost?: number;
  bundle_dir?: string;
  trial_dir?: string;
  error?: string;
}

export interface ArmSummary {
  arm_id: string;
  arm: string;
  is_fam: boolean;
  n: number;
  num_tasks: number;
  pass_at_1: number;
  pass_pow_k: number;
  mean_score: number;
  cfr_rate: number;
  mean_tokens: number;
  mean_sec: number;
  termination_counts: Record<string, number>;
  cfr_codes: Record<string, number>;
  by_task: Record<string, { passes: number; trials: number; pass_rate: number; mean_score: number; term: string[]; cfr: string[] }>;
}

export interface SetCoverResult {
  oracle_pass_rate: number;
  oracle_mean_score: number;
  best_baseline_arm: string | null;
  best_baseline_pass_rate: number;
  best_baseline_score: number;
  best_single_fam: string | null;
  best_single_fam_pass_rate: number;
  best_single_fam_score: number;
  oracle_gap_pass: number;
  oracle_gap_score: number;
  min_basis_fams: string[];
  min_basis_pass_rate: number;
  marginal_curve: Array<{ k: number; added_fam: string; cumulative_pass_rate: number; cumulative_score: number; newly_solved: string[] }>;
  task_winners: Record<string, { best_baseline_pass: number; best_fam_pass: number; winning_fams: string[]; fam_only_win: boolean; baseline_only_win: boolean }>;
}

const r4 = (x: number) => Math.round(x * 10000) / 10000;
const avg = (arr: number[]) => (arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);

function primaryScore(row: BatchTrialRow): number {
  if (typeof row.f2p_fraction === 'number') return row.f2p_fraction;
  if (typeof row.quality_score === 'number') return row.quality_score;
  if (typeof row.arch_q === 'number') return row.arch_q;
  return row.resolved ? 1 : 0;
}

function isFamArm(arm: string, armId: string): boolean {
  return arm === 'fam_playbook' || arm === 'agy_fam' || armId.startsWith('fam_');
}

export function loadBatchRows(dirs: string[]): BatchTrialRow[] {
  const dedup = new Map<string, BatchTrialRow>();
  for (const dir of dirs) {
    const p = existsSync(join(dir, 'batch-state.jsonl')) ? join(dir, 'batch-state.jsonl') : dir;
    if (!existsSync(p)) {
      console.error(`[warn] missing batch file: ${p}`);
      continue;
    }
    const lines = readFileSync(p, 'utf8').split('\n').filter((l) => l.trim().length > 0);
    for (const line of lines) {
      try {
        const row = JSON.parse(line) as BatchTrialRow;
        const k = row.key ?? `${row.task_id}__${row.arm_id}__r${row.repeat ?? 0}`;
        dedup.set(k, row);
      } catch {
        // skip partial line
      }
    }
  }
  return [...dedup.values()];
}

export function analyzeRows(rows: BatchTrialRow[]): {
  task_ids: string[];
  arms: ArmSummary[];
  portfolio: SetCoverResult;
} {
  const taskSet = new Set<string>();
  const byArm = new Map<string, BatchTrialRow[]>();
  for (const row of rows) {
    taskSet.add(row.task_id);
    const list = byArm.get(row.arm_id) ?? [];
    list.push(row);
    byArm.set(row.arm_id, list);
  }
  const taskIds = [...taskSet].sort();

  const arms: ArmSummary[] = [];
  for (const [armId, aRows] of [...byArm.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const armKind = aRows[0]?.arm ?? 'unknown';
    const termCounts: Record<string, number> = {};
    const cfrCodes: Record<string, number> = {};
    const byTask: ArmSummary['by_task'] = {};
    const taskStats: Array<{ passes: number; trials: number }> = [];

    for (const tid of taskIds) {
      const tRows = aRows.filter((r) => r.task_id === tid);
      if (tRows.length === 0) continue;
      const passes = tRows.filter((r) => r.resolved).length;
      const scores = tRows.map(primaryScore);
      byTask[tid] = {
        passes,
        trials: tRows.length,
        pass_rate: r4(passes / tRows.length),
        mean_score: r4(avg(scores)),
        term: tRows.map((r) => r.termination_reason ?? 'unknown'),
        cfr: tRows.filter((r) => Boolean(r.cfr) || Boolean(r.cfr_code)).map((r) => r.cfr_code ?? 'cfr'),
      };
      taskStats.push({ passes, trials: tRows.length });
    }

    for (const r of aRows) {
      const tr = r.termination_reason ?? 'unknown';
      termCounts[tr] = (termCounts[tr] ?? 0) + 1;
      if (Boolean(r.cfr) || Boolean(r.cfr_code)) {
        const cc = r.cfr_code ?? 'cfr';
        cfrCodes[cc] = (cfrCodes[cc] ?? 0) + 1;
      }
    }

    const repeats = Math.max(1, ...taskStats.map((t) => t.trials));
    arms.push({
      arm_id: armId,
      arm: armKind,
      is_fam: isFamArm(armKind, armId),
      n: aRows.length,
      num_tasks: taskStats.length,
      pass_at_1: r4(passAt1(taskStats)),
      pass_pow_k: r4(passPowM(taskStats, repeats)),
      mean_score: r4(avg(aRows.map(primaryScore))),
      cfr_rate: r4(aRows.filter((r) => Boolean(r.cfr) || Boolean(r.cfr_code)).length / Math.max(1, aRows.length)),
      mean_tokens: Math.round(avg(aRows.map((r) => r.total_tokens ?? 0))),
      mean_sec: Math.round(avg(aRows.map((r) => (r.duration_ms ?? r.wall_clock_ms ?? 0) / 1000)) * 10) / 10,
      termination_counts: termCounts,
      cfr_codes: cfrCodes,
      by_task: byTask,
    });
  }

  const baselines = arms.filter((a) => !a.is_fam);
  const fams = arms.filter((a) => a.is_fam);

  const bestBaseline = [...baselines].sort((a, b) => b.pass_at_1 - a.pass_at_1 || b.mean_score - a.mean_score)[0] ?? null;
  const bestSingleFam = [...fams].sort((a, b) => b.pass_at_1 - a.pass_at_1 || b.mean_score - a.mean_score)[0] ?? null;

  // Oracle FAM portfolio: for each task, max pass_rate and max mean_score across all FAM arms
  const taskOraclePass: Record<string, number> = {};
  const taskOracleScore: Record<string, number> = {};
  const taskWinners: SetCoverResult['task_winners'] = {};

  for (const tid of taskIds) {
    let bestBPass = 0;
    for (const b of baselines) {
      const pr = b.by_task[tid]?.pass_rate ?? 0;
      if (pr > bestBPass) bestBPass = pr;
    }
    let bestFPass = 0;
    let bestFScore = 0;
    const winners: string[] = [];
    for (const f of fams) {
      const entry = f.by_task[tid];
      if (!entry) continue;
      if (entry.pass_rate > bestFPass) bestFPass = entry.pass_rate;
      if (entry.mean_score > bestFScore) bestFScore = entry.mean_score;
    }
    for (const f of fams) {
      const entry = f.by_task[tid];
      if (entry && entry.pass_rate > 0 && entry.pass_rate >= bestFPass) {
        winners.push(f.arm_id);
      }
    }
    taskOraclePass[tid] = bestFPass;
    taskOracleScore[tid] = bestFScore;
    taskWinners[tid] = {
      best_baseline_pass: r4(bestBPass),
      best_fam_pass: r4(bestFPass),
      winning_fams: winners,
      fam_only_win: bestFPass > bestBPass,
      baseline_only_win: bestBPass > bestFPass,
    };
  }

  const oraclePassRate = r4(avg(taskIds.map((t) => taskOraclePass[t] ?? 0)));
  const oracleMeanScore = r4(avg(taskIds.map((t) => taskOracleScore[t] ?? 0)));

  // Exact Minimum Set Cover over FAMs (if <= 16 FAMs, brute-force by cardinality for guaranteed optimality)
  const targetTasks = taskIds.filter((t) => (taskOraclePass[t] ?? 0) > 0);
  let minBasis: string[] = [];
  if (fams.length > 0 && targetTasks.length > 0) {
    const evalSubset = (subset: ArmSummary[]) => {
      let sumPass = 0;
      let sumScore = 0;
      for (const tid of taskIds) {
        let mp = 0;
        let ms = 0;
        for (const f of subset) {
          const e = f.by_task[tid];
          if (!e) continue;
          if (e.pass_rate > mp) mp = e.pass_rate;
          if (e.mean_score > ms) ms = e.mean_score;
        }
        sumPass += mp;
        sumScore += ms;
      }
      return { pass: sumPass / taskIds.length, score: sumScore / taskIds.length };
    };

    const eps = 1e-6;
    const maxExact = Math.min(fams.length, 16);
    let found = false;
    if (fams.length <= maxExact) {
      for (let size = 1; size <= fams.length && !found; size++) {
        let bestSub: ArmSummary[] | null = null;
        let bestScore = -1;
        const choose = (start: number, cur: ArmSummary[]) => {
          if (cur.length === size) {
            const ev = evalSubset(cur);
            if (ev.pass + eps >= oraclePassRate && ev.score > bestScore) {
              bestScore = ev.score;
              bestSub = [...cur];
            }
            return;
          }
          for (let i = start; i <= fams.length - (size - cur.length); i++) {
            cur.push(fams[i]);
            choose(i + 1, cur);
            cur.pop();
          }
        };
        choose(0, []);
        if (bestSub) {
          minBasis = (bestSub as ArmSummary[]).map((f) => f.arm_id);
          found = true;
        }
      }
    }
  }

  // Greedy marginal coverage curve k = 1, 2, ...
  const chosen: ArmSummary[] = [];
  const remaining = [...fams];
  const marginalCurve: SetCoverResult['marginal_curve'] = [];
  const curPass: Record<string, number> = Object.fromEntries(taskIds.map((t) => [t, 0]));
  const curScore: Record<string, number> = Object.fromEntries(taskIds.map((t) => [t, 0]));

  while (remaining.length > 0) {
    let bestIdx = -1;
    let bestGainPass = -1;
    let bestGainScore = -1;
    for (let i = 0; i < remaining.length; i++) {
      const f = remaining[i];
      let gp = 0;
      let gs = 0;
      for (const tid of taskIds) {
        const e = f.by_task[tid];
        if (!e) continue;
        if (e.pass_rate > curPass[tid]) gp += e.pass_rate - curPass[tid];
        if (e.mean_score > curScore[tid]) gs += e.mean_score - curScore[tid];
      }
      if (gp > bestGainPass + 1e-9 || (Math.abs(gp - bestGainPass) <= 1e-9 && gs > bestGainScore + 1e-9)) {
        bestIdx = i;
        bestGainPass = gp;
        bestGainScore = gs;
      }
    }
    if (bestIdx < 0 || (bestGainPass <= 1e-9 && bestGainScore <= 1e-9)) break;
    const picked = remaining.splice(bestIdx, 1)[0];
    const newlySolved: string[] = [];
    for (const tid of taskIds) {
      const e = picked.by_task[tid];
      if (!e) continue;
      if (e.pass_rate > curPass[tid]) {
        if (curPass[tid] === 0 && e.pass_rate > 0) newlySolved.push(tid);
        curPass[tid] = e.pass_rate;
      }
      if (e.mean_score > curScore[tid]) curScore[tid] = e.mean_score;
    }
    chosen.push(picked);
    marginalCurve.push({
      k: chosen.length,
      added_fam: picked.arm_id,
      cumulative_pass_rate: r4(avg(taskIds.map((t) => curPass[t]))),
      cumulative_score: r4(avg(taskIds.map((t) => curScore[t]))),
      newly_solved: newlySolved,
    });
  }

  return {
    task_ids: taskIds,
    arms,
    portfolio: {
      oracle_pass_rate: oraclePassRate,
      oracle_mean_score: oracleMeanScore,
      best_baseline_arm: bestBaseline?.arm_id ?? null,
      best_baseline_pass_rate: bestBaseline?.pass_at_1 ?? 0,
      best_baseline_score: bestBaseline?.mean_score ?? 0,
      best_single_fam: bestSingleFam?.arm_id ?? null,
      best_single_fam_pass_rate: bestSingleFam?.pass_at_1 ?? 0,
      best_single_fam_score: bestSingleFam?.mean_score ?? 0,
      oracle_gap_pass: r4(oraclePassRate - (bestSingleFam?.pass_at_1 ?? 0)),
      oracle_gap_score: r4(oracleMeanScore - (bestSingleFam?.mean_score ?? 0)),
      min_basis_fams: minBasis,
      min_basis_pass_rate: oraclePassRate,
      marginal_curve: marginalCurve,
      task_winners: taskWinners,
    },
  };
}

function inspectFailureDiagnostics(rows: BatchTrialRow[]): void {
  const fails = rows.filter((r) => !r.resolved);
  console.log(`\n=== Failure Diagnostics (${fails.length} / ${rows.length} failed trials) ===`);
  for (const r of fails) {
    let stepInfo = '';
    const tdir = r.bundle_dir ?? r.trial_dir;
    if (tdir && existsSync(join(tdir, 'execution.json'))) {
      try {
        const ex = JSON.parse(readFileSync(join(tdir, 'execution.json'), 'utf8')) as {
          status?: string;
          executions?: Array<{ step_id?: string; status?: string }>;
        };
        const steps = (ex.executions ?? []).map((e) => `${e.step_id}:${e.status}`).join(' -> ');
        stepInfo = ` | fam=${ex.status} [${steps}]`;
      } catch {
        // ignore
      }
    }
    const sec = Math.round((r.duration_ms ?? r.wall_clock_ms ?? 0) / 1000);
    console.log(
      `  [FAIL] ${r.arm_id.padEnd(22)} | ${r.task_id.padEnd(36)} | f2p=${(primaryScore(r) * 100).toFixed(0).padStart(3)}% | p2p=${r.p2p_passed ?? r.p2p_ok ?? '?'} | ${r.termination_reason ?? '?'} | ${r.cfr_code ?? 'ok'} | ${sec}s | ${r.total_tokens ?? 0} tok${stepInfo}`,
    );
  }
}

function main(): void {
  const args = process.argv.slice(2);
  let jsonOut: string | null = null;
  let diag = false;
  const dirs: string[] = [];

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--json' && args[i + 1]) {
      jsonOut = resolve(args[++i]);
    } else if (args[i] === '--include-diagnostics') {
      diag = true;
    } else {
      dirs.push(resolve(args[i]));
    }
  }

  if (dirs.length === 0) {
    console.error('Usage: analyzePortfolio.ts <run-dir...> [--json out.json] [--include-diagnostics]');
    process.exit(1);
  }

  const rows = loadBatchRows(dirs);
  const res = analyzeRows(rows);

  console.log(`=== Portfolio Analysis (${dirs.map((d) => basename(d)).join(' + ')}, ${rows.length} trials, ${res.task_ids.length} tasks) ===\n`);
  console.log(
    `${'Arm'.padEnd(24)} | ${'Kind'.padEnd(10)} | ${'N'.padStart(3)} | ${'Pass@1'.padStart(7)} | ${'Score'.padStart(7)} | ${'CFR'.padStart(6)} | ${'Tok'.padStart(7)} | ${'Sec'.padStart(6)} | Terminations`,
  );
  console.log('-'.repeat(110));
  for (const a of res.arms) {
    const terms = Object.entries(a.termination_counts)
      .map(([k, v]) => `${k}:${v}`)
      .join(', ');
    console.log(
      `${a.arm_id.padEnd(24)} | ${(a.is_fam ? 'FAM' : 'baseline').padEnd(10)} | ${String(a.n).padStart(3)} | ${(a.pass_at_1 * 100).toFixed(1).padStart(6)}% | ${(a.mean_score * 100).toFixed(1).padStart(6)}% | ${(a.cfr_rate * 100).toFixed(0).padStart(5)}% | ${String(a.mean_tokens).padStart(7)} | ${a.mean_sec.toFixed(0).padStart(5)}s | ${terms}`,
    );
  }

  console.log('\n=== Task x Arm Matrix (PASS%=score%) ===');
  const armIds = res.arms.map((a) => a.arm_id);
  console.log(`${'Task'.padEnd(36)} | ${armIds.map((a) => a.slice(0, 12).padEnd(12)).join(' | ')}`);
  console.log('-'.repeat(40 + armIds.length * 15));
  for (const tid of res.task_ids) {
    const cells = res.arms.map((a) => {
      const e = a.by_task[tid];
      if (!e) return '-'.padEnd(12);
      const tag = e.pass_rate >= 1 ? 'PASS' : e.pass_rate > 0 ? `${Math.round(e.pass_rate * 100)}%` : 'fail';
      return `${tag}(${Math.round(e.mean_score * 100)}%)`.padEnd(12);
    });
    console.log(`${tid.slice(0, 36).padEnd(36)} | ${cells.join(' | ')}`);
  }

  const p = res.portfolio;
  console.log('\n=== RQ9 Portfolio Coverage & Core FAM Basis ===');
  console.log(`  Best Baseline      : ${p.best_baseline_arm ?? 'none'}  Pass@1=${(p.best_baseline_pass_rate * 100).toFixed(1)}%  Score=${(p.best_baseline_score * 100).toFixed(1)}%`);
  console.log(`  Best Single FAM    : ${p.best_single_fam ?? 'none'}  Pass@1=${(p.best_single_fam_pass_rate * 100).toFixed(1)}%  Score=${(p.best_single_fam_score * 100).toFixed(1)}%`);
  console.log(`  Oracle FAM Portfolio: Pass@1=${(p.oracle_pass_rate * 100).toFixed(1)}%  Score=${(p.oracle_mean_score * 100).toFixed(1)}%`);
  console.log(`  Oracle Gap vs 1-FAM: +${(p.oracle_gap_pass * 100).toFixed(1)} pp pass  /  +${(p.oracle_gap_score * 100).toFixed(1)} pp score`);
  console.log(`  Min Set-Cover Basis: k=${p.min_basis_fams.length} [${p.min_basis_fams.join(', ')}]`);
  if (p.marginal_curve.length > 0) {
    console.log('  Marginal Coverage Curve:');
    for (const step of p.marginal_curve) {
      console.log(
        `    k=${step.k}: +${step.added_fam.padEnd(22)} -> Pass=${(step.cumulative_pass_rate * 100).toFixed(1)}%  Score=${(step.cumulative_score * 100).toFixed(1)}%  newly_solved=[${step.newly_solved.join(', ')}]`,
      );
    }
  }
  const famOnly = Object.entries(p.task_winners).filter(([, w]) => w.fam_only_win).map(([t, w]) => `${t} (${w.winning_fams.join(',')})`);
  const baseOnly = Object.entries(p.task_winners).filter(([, w]) => w.baseline_only_win).map(([t]) => t);
  console.log(`  FAM-only wins      : ${famOnly.length > 0 ? famOnly.join('; ') : 'none'}`);
  console.log(`  Baseline-only wins : ${baseOnly.length > 0 ? baseOnly.join('; ') : 'none'}`);

  if (diag) inspectFailureDiagnostics(rows);
  if (jsonOut) {
    writeFileSync(jsonOut, JSON.stringify({ dirs, ...res }, null, 2));
    console.log(`\nWrote JSON report -> ${jsonOut}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
