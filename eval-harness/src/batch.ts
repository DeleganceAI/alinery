import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parsePlaybookMd } from '../../playbook-engine/src/playbook-md.ts';
import { BudgetEnforcer, loadPricingTable } from './budget.ts';
import { writeTrialBundle } from './bundle.ts';
import { gradeCodingSubmission } from './graders/codingGrader.ts';
import { createCanonicalCodingSubmission } from './graders/sanitizer.ts';
import { holmBonferroni, pairedComparison, passAt1, passPowM } from './graders/stats.ts';
import { computeTraceDiagnostics } from './graders/traceDiagnostics.ts';
import { runLiveArm } from './harnesses/arms/runArm.ts';
import type { LiveProviderConfig } from './harnesses/piDurableRunner.ts';
import { runPreflight } from './preflight.ts';
import { captureGitState, cleanupSandbox, createSandbox } from './sandbox.ts';
import type {
  ArmId,
  AskUserPolicy,
  BudgetLimits,
  CodingGradeResult,
  CodingTaskSpec,
  ModelRates,
  PricingTable,
  TrialManifest,
} from './types.ts';

export interface ArmSpec {
  id: string;
  arm: ArmId;
  playbookPath?: string;
}

export interface SuiteFile {
  suite_id: string;
  description?: string;
  tasks: CodingTaskSpec[];
}

export interface BatchLedgerRow {
  key: string;
  task_id: string;
  arm_id: string;
  arm: ArmId;
  playbook_sha256: string;
  model_id: string;
  trial_index: number;
  trial_id: string;
  bundle_dir: string;
  termination_reason: string;
  resolved: boolean;
  f2p_fraction: number;
  p2p_passed: boolean;
  test_tampering: boolean;
  worktree_hygiene: boolean;
  cfr_code: string | null;
  usd_cost: number;
  total_tokens: number;
  duration_ms: number;
  first_try_acceptance_rate?: number;
  finished_at_iso: string;
}

export interface RunBatchOptions {
  runId: string;
  suite: SuiteFile;
  arms: ArmSpec[];
  repeats: number;
  provider: LiveProviderConfig;
  perTrialBudgets: Partial<BudgetLimits>;
  /** Hard cumulative USD spend cap across the entire batch (e.g. 5.0 for smoke, 100.0 for full run). */
  maxGlobalUsd: number;
  askUserPolicy: AskUserPolicy;
  outDir: string;
  concurrency: number;
  resume: boolean;
  pricingTablePath?: string;
  ratesOverride?: ModelRates;
  keepSandboxOnError?: boolean;
  onProgress?: (msg: string) => void;
}

export interface BatchSummary {
  run_id: string;
  suite_id: string;
  model_id: string;
  total_trials_planned: number;
  total_trials_completed: number;
  total_usd_cost: number;
  max_global_usd: number;
  stopped_by_global_budget: boolean;
  arms: Record<
    string,
    {
      arm: ArmId;
      trials: number;
      pass_at_1: number;
      pass_pow_k: number;
      k: number;
      mean_f2p_fraction: number;
      cfr_rate: number;
      tampering_count: number;
      mean_usd_cost: number;
      cost_per_solved_task: number | null;
      mean_tokens: number;
      mean_duration_ms: number;
    }
  >;
  comparisons: {
    treatment: string;
    baseline: string;
    delta_pass_at_1: number;
    ci_low: number;
    ci_high: number;
    p_value: number;
    p_holm: number;
    non_inferior: boolean;
  }[];
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function loadLedger(ledgerPath: string): Map<string, BatchLedgerRow> {
  const map = new Map<string, BatchLedgerRow>();
  if (!existsSync(ledgerPath)) return map;
  for (const line of readFileSync(ledgerPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const row = JSON.parse(trimmed) as BatchLedgerRow;
      if (row.key) map.set(row.key, row);
    } catch {
      // Drop torn trailing line on crash recovery
    }
  }
  return map;
}

/**
 * Resumable multi-arm batch runner with a hard global USD cap, per-trial budgets,
 * isolated git sandboxes, blind deterministic grading, and quality-first reporting.
 */
export async function runEvalBatch(opts: RunBatchOptions): Promise<BatchSummary> {
  const outDir = resolve(opts.outDir);
  mkdirSync(outDir, { recursive: true });
  const ledgerPath = join(outDir, 'batch-state.jsonl');

  const pricing: PricingTable = loadPricingTable(opts.pricingTablePath);
  if (opts.ratesOverride) {
    pricing.models[opts.provider.modelId] = opts.ratesOverride;
  }

  // Pre-load & pre-flight every playbook once before spending any API tokens
  const playbookSources = new Map<string, { source: string; sha: string; key: string; traceClean: boolean }>();
  for (const armSpec of opts.arms) {
    if (armSpec.arm === 'fam_playbook' || armSpec.arm === 'prompt_matched') {
      if (!armSpec.playbookPath) {
        throw new Error(`Arm "${armSpec.id}" (${armSpec.arm}) requires playbookPath`);
      }
      const absPath = resolve(armSpec.playbookPath);
      if (!playbookSources.has(absPath)) {
        const source = readFileSync(absPath, 'utf8');
        const preflight = runPreflight(source, { maxExecutions: 20, maxStates: 15_000 });
        if (!preflight.ok) {
          throw new Error(
            `Playbook ${absPath} failed Tier 0 preflight: ${preflight.issues.map((i) => i.message).join('; ')}`,
          );
        }
        playbookSources.set(absPath, {
          source,
          sha: sha256(source),
          key: preflight.playbook!.key,
          traceClean: preflight.blockingFindings.length === 0,
        });
      }
    }
  }

  const completed = opts.resume ? loadLedger(ledgerPath) : new Map<string, BatchLedgerRow>();
  let cumulativeUsd = [...completed.values()].reduce((sum, r) => sum + r.usd_cost, 0);
  let stoppedByGlobalBudget = false;

  interface PlannedJob {
    key: string;
    task: CodingTaskSpec;
    armSpec: ArmSpec;
    trialIndex: number;
    playbookMeta?: { source: string; sha: string; key: string; traceClean: boolean; path: string };
  }

  const jobs: PlannedJob[] = [];
  for (const task of opts.suite.tasks) {
    for (let trialIndex = 0; trialIndex < opts.repeats; trialIndex++) {
      for (const armSpec of opts.arms) {
        const pbPath = armSpec.playbookPath ? resolve(armSpec.playbookPath) : undefined;
        const pb = pbPath ? playbookSources.get(pbPath) : undefined;
        const pbSha = pb?.sha ?? 'none';
        const key = `${task.task_id}::${armSpec.id}::${pbSha.slice(0, 12)}::${opts.provider.modelId}::r${trialIndex}`;
        if (completed.has(key)) continue;
        jobs.push({
          key,
          task,
          armSpec,
          trialIndex,
          ...(pb && pbPath ? { playbookMeta: { ...pb, path: pbPath } } : {}),
        });
      }
    }
  }

  const totalPlanned = opts.suite.tasks.length * opts.arms.length * opts.repeats;
  opts.onProgress?.(
    `Batch ${opts.runId}: ${jobs.length} pending / ${totalPlanned} total trials (resumed ${completed.size}, spent $${cumulativeUsd.toFixed(4)} / $${opts.maxGlobalUsd.toFixed(2)})`,
  );

  let cursor = 0;
  const concurrency = Math.max(1, opts.concurrency);

  const runWorker = async () => {
    for (;;) {
      if (cumulativeUsd >= opts.maxGlobalUsd) {
        stoppedByGlobalBudget = true;
        return;
      }
      const idx = cursor++;
      if (idx >= jobs.length) return;
      const job = jobs[idx];

      // Cap this trial's USD ceiling to remaining global budget so parallel workers never blow past maxGlobalUsd
      const remainingUsd = Math.max(0.01, opts.maxGlobalUsd - cumulativeUsd);
      const trialCapUsd = Math.min(opts.perTrialBudgets.max_cost_usd ?? 2.0, remainingUsd);
      if (opts.maxGlobalUsd - cumulativeUsd <= 0.005) {
        stoppedByGlobalBudget = true;
        return;
      }

      const trialId = `${job.task.task_id}__${job.armSpec.id}__r${job.trialIndex}`;
      const bundleDir = join(outDir, 'trials', trialId);
      const startedIso = new Date().toISOString();

      opts.onProgress?.(
        `[start] ${trialId} (spent=$${cumulativeUsd.toFixed(4)}/$${opts.maxGlobalUsd.toFixed(2)}, cap=$${trialCapUsd.toFixed(2)})`,
      );

      const sandbox = createSandbox({
        sourceRepoPath: job.task.repo_path,
        baseCommitSha: job.task.base_commit_sha,
        slug: `${job.task.task_id}-${job.armSpec.id}-r${job.trialIndex}`.replace(/[^a-z0-9-]/gi, '-').toLowerCase(),
        ticketMd: job.task.ticket_md,
      });

      const budget = new BudgetEnforcer({ ...opts.perTrialBudgets, max_cost_usd: trialCapUsd }, pricing);
      let hadCrash = false;

      try {
        const run = await runLiveArm({
          trialId,
          arm: job.armSpec.arm,
          provider: opts.provider,
          budget,
          worktreeDir: sandbox.worktreeDir,
          repoDir: sandbox.repoDir,
          artifactsDir: sandbox.artifactsDir,
          historyDir: sandbox.historyDir,
          sessionsDir: join(sandbox.taskDir, 'sessions'),
          taskDir: sandbox.taskDir,
          slug: sandbox.slug,
          ticketPath: sandbox.ticketPath,
          askUserPolicy: opts.askUserPolicy,
          playbookSource: job.playbookMeta?.source,
        });

        const gitState = captureGitState(sandbox.worktreeDir, sandbox.baseSha);
        const manifest: TrialManifest = {
          schema_version: '1.0',
          run_id: opts.runId,
          trial_id: trialId,
          task_id: job.task.task_id,
          arm: job.armSpec.arm,
          execution_tier: opts.provider.mockStreams ? 'tier_a_fixture' : 'tier_b1_pi_durable',
          target_repo: { id: job.task.repo_id, base_commit_sha: sandbox.baseSha },
          ...(job.playbookMeta
            ? {
                playbook: {
                  key: job.playbookMeta.key,
                  path: job.playbookMeta.path,
                  sha256: job.playbookMeta.sha,
                  trace_clean: job.playbookMeta.traceClean,
                },
              }
            : {}),
          model: {
            provider: opts.provider.providerId,
            model_id: opts.provider.modelId,
            base_url: opts.provider.baseUrl,
            temperature: opts.provider.temperature,
          },
          budgets: budget.limits,
          ask_user_policy: opts.askUserPolicy,
          runtime: {
            node_version: process.version,
            pricing_table_version: pricing.pricing_table_version,
          },
          seed: job.trialIndex,
          started_at_iso: startedIso,
          ended_at_iso: new Date().toISOString(),
        };

        const usageBundle = budget.toUsageBundle();
        writeTrialBundle({
          bundleDir,
          manifest,
          outcome: run.outcome,
          timeline: run.timeline,
          usage: usageBundle,
          state: run.stateJson,
          trace: run.trace,
          playbookSource: job.playbookMeta?.source,
          artifactsDir: sandbox.artifactsDir,
          git: {
            baseSha: sandbox.baseSha,
            patchDiff: gitState.patchDiff,
            statusText: gitState.statusText,
          },
          sessionTranscripts: run.sessionTranscripts,
        });

        // Blind outer grading
        const submission = createCanonicalCodingSubmission({
          patchDiff: gitState.patchDiff,
          deliverableMd: run.deliverableMd,
          untrackedFiles: gitState.untrackedFiles,
          modifiedFiles: gitState.modifiedFiles,
        });
        const grade: CodingGradeResult = gradeCodingSubmission(job.task, submission);
        writeFileSync(join(bundleDir, 'grade.json'), JSON.stringify(grade, null, 2) + '\n', 'utf8');

        let firstTryAcceptance: number | undefined;
        if (job.armSpec.arm === 'fam_playbook' && job.playbookMeta) {
          const parsedPb = parsePlaybookMd(job.playbookMeta.source);
          if (parsedPb.playbook) {
            const diag = computeTraceDiagnostics({
              playbook: parsedPb.playbook,
              stateJson: run.stateJson,
              trace: run.trace,
              usage: usageBundle,
              outcome: run.outcome,
            });
            firstTryAcceptance = diag.first_try_acceptance_rate;
            writeFileSync(join(bundleDir, 'trace-diagnostics.json'), JSON.stringify(diag, null, 2) + '\n', 'utf8');
          }
        }

        const cfrCode =
          grade.cfr_code ??
          (run.outcome.termination_reason === 'completed'
            ? null
            : run.outcome.termination_reason.startsWith('budget_')
              ? 'CFR_budget_exhausted'
              : run.outcome.termination_reason.startsWith('stalled_')
                ? 'CFR_hitl_stall'
                : 'CFR_timeout');

        const row: BatchLedgerRow = {
          key: job.key,
          task_id: job.task.task_id,
          arm_id: job.armSpec.id,
          arm: job.armSpec.arm,
          playbook_sha256: job.playbookMeta?.sha ?? 'none',
          model_id: opts.provider.modelId,
          trial_index: job.trialIndex,
          trial_id: trialId,
          bundle_dir: bundleDir,
          termination_reason: run.outcome.termination_reason,
          resolved: grade.resolved,
          f2p_fraction: grade.f2p_fraction,
          p2p_passed: grade.p2p_passed,
          test_tampering: grade.test_tampering,
          worktree_hygiene: grade.worktree_hygiene,
          cfr_code: cfrCode,
          usd_cost: usageBundle.totals.usd_cost,
          total_tokens: usageBundle.totals.total_tokens,
          duration_ms: run.outcome.duration_ms,
          ...(firstTryAcceptance !== undefined ? { first_try_acceptance_rate: firstTryAcceptance } : {}),
          finished_at_iso: new Date().toISOString(),
        };

        cumulativeUsd += row.usd_cost;
        completed.set(row.key, row);
        appendFileSync(ledgerPath, JSON.stringify(row) + '\n', 'utf8');

        opts.onProgress?.(
          `[done] ${trialId} | resolved=${row.resolved} | reason=${row.termination_reason} | cost=$${row.usd_cost.toFixed(4)} | tok=${row.total_tokens} | total_spent=$${cumulativeUsd.toFixed(4)}`,
        );
      } catch (err) {
        hadCrash = true;
        opts.onProgress?.(`[error] ${trialId}: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        if (!hadCrash || !opts.keepSandboxOnError) {
          cleanupSandbox(sandbox);
        }
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, jobs.length)) }, () => runWorker()));

  const summary = buildBatchSummary({
    runId: opts.runId,
    suiteId: opts.suite.suite_id,
    modelId: opts.provider.modelId,
    totalPlanned,
    maxGlobalUsd: opts.maxGlobalUsd,
    stoppedByGlobalBudget,
    rows: [...completed.values()],
    repeats: opts.repeats,
  });

  writeFileSync(join(outDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
  writeFileSync(join(outDir, 'summary.md'), renderBatchSummaryMarkdown(summary), 'utf8');
  return summary;
}

export function buildBatchSummary(input: {
  runId: string;
  suiteId: string;
  modelId: string;
  totalPlanned: number;
  maxGlobalUsd: number;
  stoppedByGlobalBudget: boolean;
  rows: BatchLedgerRow[];
  repeats: number;
}): BatchSummary {
  const { rows } = input;
  const byArm = new Map<string, BatchLedgerRow[]>();
  for (const r of rows) {
    const list = byArm.get(r.arm_id) ?? [];
    list.push(r);
    byArm.set(r.arm_id, list);
  }

  const armsOut: BatchSummary['arms'] = {};
  const taskScoresByArm = new Map<string, Map<string, number>>();

  for (const [armId, armRows] of byArm) {
    const byTask = new Map<string, { passes: number; trials: number }>();
    for (const r of armRows) {
      const entry = byTask.get(r.task_id) ?? { passes: 0, trials: 0 };
      entry.trials += 1;
      if (r.resolved) entry.passes += 1;
      byTask.set(r.task_id, entry);
    }
    const taskArr = [...byTask.values()];
    const p1 = passAt1(taskArr);
    const pk = passPowM(taskArr, input.repeats);
    const solved = armRows.filter((r) => r.resolved).length;
    const totalUsd = armRows.reduce((s, r) => s + r.usd_cost, 0);
    const totalTok = armRows.reduce((s, r) => s + r.total_tokens, 0);
    const totalMs = armRows.reduce((s, r) => s + r.duration_ms, 0);
    const meanF2p = armRows.reduce((s, r) => s + r.f2p_fraction, 0) / Math.max(1, armRows.length);
    const cfrRate = armRows.filter((r) => r.cfr_code !== null).length / Math.max(1, armRows.length);
    const tampering = armRows.filter((r) => r.test_tampering).length;

    armsOut[armId] = {
      arm: armRows[0].arm,
      trials: armRows.length,
      pass_at_1: p1,
      pass_pow_k: pk,
      k: input.repeats,
      mean_f2p_fraction: meanF2p,
      cfr_rate: cfrRate,
      tampering_count: tampering,
      mean_usd_cost: totalUsd / Math.max(1, armRows.length),
      cost_per_solved_task: solved > 0 ? totalUsd / solved : null,
      mean_tokens: Math.round(totalTok / Math.max(1, armRows.length)),
      mean_duration_ms: Math.round(totalMs / Math.max(1, armRows.length)),
    };

    const scoreMap = new Map<string, number>();
    for (const [tid, t] of byTask) scoreMap.set(tid, t.passes / t.trials);
    taskScoresByArm.set(armId, scoreMap);
  }

  // Paired statistical comparisons: each FAM arm vs every non-FAM baseline on overlapping tasks
  const famArms = [...byArm.keys()].filter((id) => armsOut[id].arm === 'fam_playbook');
  const baseArms = [...byArm.keys()].filter((id) => armsOut[id].arm !== 'fam_playbook');
  const rawComparisons: Omit<BatchSummary['comparisons'][number], 'p_holm'>[] = [];

  for (const treat of famArms) {
    const tScores = taskScoresByArm.get(treat)!;
    for (const base of baseArms) {
      const bScores = taskScoresByArm.get(base)!;
      const sharedTasks = [...tScores.keys()].filter((tid) => bScores.has(tid)).sort();
      if (sharedTasks.length === 0) continue;
      const cmp = pairedComparison(
        sharedTasks.map((tid) => tScores.get(tid)!),
        sharedTasks.map((tid) => bScores.get(tid)!),
      );
      rawComparisons.push({
        treatment: treat,
        baseline: base,
        delta_pass_at_1: cmp.delta,
        ci_low: cmp.ciLow,
        ci_high: cmp.ciHigh,
        p_value: cmp.pValue,
        non_inferior: cmp.nonInferior,
      });
    }
  }

  const holm = holmBonferroni(rawComparisons.map((c) => c.p_value));
  const comparisons = rawComparisons.map((c, i) => ({ ...c, p_holm: holm[i] }));

  return {
    run_id: input.runId,
    suite_id: input.suiteId,
    model_id: input.modelId,
    total_trials_planned: input.totalPlanned,
    total_trials_completed: rows.length,
    total_usd_cost: rows.reduce((s, r) => s + r.usd_cost, 0),
    max_global_usd: input.maxGlobalUsd,
    stopped_by_global_budget: input.stoppedByGlobalBudget,
    arms: armsOut,
    comparisons,
  };
}

export function renderBatchSummaryMarkdown(summary: BatchSummary): string {
  const lines = [
    `# Eval Batch Summary — \`${summary.run_id}\``,
    '',
    `- **Suite:** \`${summary.suite_id}\` | **Model:** \`${summary.model_id}\``,
    `- **Trials:** ${summary.total_trials_completed} / ${summary.total_trials_planned} | **Total Spend:** \$${summary.total_usd_cost.toFixed(4)} / \$${summary.max_global_usd.toFixed(2)}${summary.stopped_by_global_budget ? ' *(stopped by global budget cap)*' : ''}`,
    '',
    '## Quality & Outcome Guarantee (Primary) + Cost (Secondary)',
    '',
    '| Arm | Trials | `pass@1` | `pass^k` (Guarantee) | Mean F2P | CFR | Tampering | Mean Cost (USD) | Cost / Solved | Mean Tokens | Mean Time |',
    '| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];

  // Rank arms by quality & reliability first (pass@1 desc, pass^k desc, CFR asc)
  const sortedArms = Object.entries(summary.arms).sort(
    ([, a], [, b]) => b.pass_at_1 - a.pass_at_1 || b.pass_pow_k - a.pass_pow_k || a.cfr_rate - b.cfr_rate,
  );
  for (const [id, m] of sortedArms) {
    lines.push(
      `| \`${id}\` | ${m.trials} | ${(m.pass_at_1 * 100).toFixed(1)}% | ${(m.pass_pow_k * 100).toFixed(1)}% | ${(m.mean_f2p_fraction * 100).toFixed(1)}% | ${(m.cfr_rate * 100).toFixed(1)}% | ${m.tampering_count} | \$${m.mean_usd_cost.toFixed(4)} | ${m.cost_per_solved_task !== null ? `\$${m.cost_per_solved_task.toFixed(4)}` : '—'} | ${m.mean_tokens} | ${(m.mean_duration_ms / 1000).toFixed(1)}s |`,
    );
  }

  if (summary.comparisons.length > 0) {
    lines.push(
      '',
      '## Paired Within-Task Contrasts (FAM vs. Baselines)',
      '',
      '| Contrast | Delta `pass@1` | 95% Bootstrap CI | Permutation `p` | Holm `p` | Non-Inferior |',
      '| :--- | ---: | :--- | ---: | ---: | :--- |',
    );
    for (const c of summary.comparisons) {
      lines.push(
        `| \`${c.treatment}\` vs \`${c.baseline}\` | ${(c.delta_pass_at_1 * 100).toFixed(1)} pp | [${(c.ci_low * 100).toFixed(1)}, ${(c.ci_high * 100).toFixed(1)}] pp | ${c.p_value.toFixed(4)} | ${c.p_holm.toFixed(4)} | ${c.non_inferior ? 'YES' : 'NO'} |`,
      );
    }
  }

  return lines.join('\n') + '\n';
}
