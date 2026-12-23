import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { findObject, sha256Of } from '../../playbook-engine/src/history.ts';
import { parsePlaybookMd } from '../../playbook-engine/src/playbook-md.ts';
import type { Playbook, Step } from '../../playbook-engine/src/playbook.ts';
import type { Execution, StateJson } from '../../playbook-engine/src/state.ts';
import { BudgetEnforcer, loadPricingTable } from './budget.ts';
import { type ObservableHarness, ZeroHitlController } from './controller.ts';
import { captureGitState, materializeTreeToDir } from './sandbox.ts';
import type { BudgetLimits, EvalTraceSidecar, TrialManifest, TrialOutcome } from './types.ts';

export interface StepReplayOptions {
  bundleDir: string;
  execId: string;
  candidatePlaybookSource: string;
  harnessFactory: (budget: BudgetEnforcer) => ObservableHarness;
  /** Optional local repo directory holding git objects for `pre_worktree_tree` / `base_commit_sha`. */
  repoDir?: string;
  budgets?: Partial<BudgetLimits>;
  tickIntervalMs?: number;
}

export interface StepReplayResult {
  execId: string;
  step: string;
  outcome: TrialOutcome;
  publishedFiles: string[];
  patchDiff: string;
  firstTryAccepted: boolean;
  rejectionCount: number;
  replayDir: string;
}

/**
 * Isolated single-step replay from a captured trial bundle (Track 2 §4 & Track 4 Tier 1):
 *  1. Loads `execution.json` + `eval-trace.json` + `snapshots/<execId>/objects/<sha256>`.
 *  2. Restores frozen consumed inputs into an isolated replay artifacts dir, verifying sha256 hashes.
 *  3. Materializes `pre_worktree_tree` (or nearest upstream coding tree, else `base_commit_sha`) if `repoDir` is provided.
 *  4. Synthesizes a 1-step `Playbook` preserving exact `inputs`/`outputs`/`isCodingStep` with the candidate step's prompt.
 *  5. Runs the 1-step `Engine` via `ZeroHitlController` and returns step-local acceptance, usage, and git diff.
 */
export async function runStepReplay(opts: StepReplayOptions): Promise<StepReplayResult> {
  const bundleDir = resolve(opts.bundleDir);
  const stateJson = JSON.parse(readFileSync(join(bundleDir, 'execution.json'), 'utf8')) as StateJson;
  const trace = JSON.parse(readFileSync(join(bundleDir, 'eval-trace.json'), 'utf8')) as EvalTraceSidecar;
  const manifest = JSON.parse(readFileSync(join(bundleDir, 'manifest.json'), 'utf8')) as TrialManifest;

  const targetExec: Execution | undefined = stateJson.executions.find((e) => e.id === opts.execId);
  if (!targetExec) throw new Error(`Execution ${opts.execId} not found in ${bundleDir}/execution.json`);

  const parsed = parsePlaybookMd(opts.candidatePlaybookSource);
  if (!parsed.playbook) {
    throw new Error(`Candidate playbook is invalid: ${parsed.diagnostics.map((d) => d.message).join('; ')}`);
  }

  const candidateStep: Step | undefined = parsed.playbook.steps.find((s) => s.key === targetExec.step);
  if (!candidateStep) {
    throw new Error(`Candidate playbook does not contain step "${targetExec.step}"`);
  }

  const replayDir = mkdtempSync(join(tmpdir(), `alinery-replay-${targetExec.step}-`));
  const inputsDir = join(replayDir, 'inputs');
  const artifactsDir = join(replayDir, 'artifacts');
  const historyDir = join(replayDir, 'executions');
  const worktreeDir = join(replayDir, 'worktree');
  mkdirSync(inputsDir, { recursive: true });
  mkdirSync(artifactsDir, { recursive: true });
  mkdirSync(historyDir, { recursive: true });
  mkdirSync(worktreeDir, { recursive: true });

  // 1. Materialize frozen consumed inputs from snapshots/<execId>/objects/<sha256>
  const snapshotsDir = join(bundleDir, 'snapshots');
  const seeds: { role: string; path: string }[] = [];
  const consumed = targetExec.manifest?.consumed ?? [];
  for (const [idx, rec] of consumed.entries()) {
    let sourcePath: string | null = null;
    if (rec.sha256) {
      const obj = findObject(snapshotsDir, targetExec.id, rec.sha256);
      if (obj.kind === 'found') {
        const verified = sha256Of(obj.path).sha256;
        if (verified !== rec.sha256) {
          throw new Error(`Snapshot corruption for ${rec.occurrence}: expected ${rec.sha256}, got ${verified}`);
        }
        sourcePath = obj.path;
      }
    }
    if (!sourcePath && existsSync(rec.path)) {
      sourcePath = rec.path;
    }
    if (!sourcePath) {
      throw new Error(`Missing frozen input object for ${rec.occurrence} (sha256=${rec.sha256 ?? 'none'})`);
    }
    const dest = join(inputsDir, `${idx}-${rec.role}`);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(sourcePath, dest);
    seeds.push({ role: rec.role, path: dest });
  }

  // Fallback seed if the original step had 0 inputs (e.g. `frame`)
  const ticketSeedPath = join(inputsDir, '00-ticket.md');
  if (seeds.length === 0) {
    const origTicket = join(bundleDir, 'artifacts', '00-ticket.md');
    if (existsSync(origTicket)) {
      copyFileSync(origTicket, ticketSeedPath);
      seeds.push({ role: 'ticket.md', path: ticketSeedPath });
    }
  }

  // 2. Materialize frozen worktree if repoDir is provided
  let hasGitWorktree = false;
  let replayBaseSha = '';
  if (opts.repoDir && existsSync(opts.repoDir)) {
    const sidecar = trace.executions[targetExec.id];
    const treeRef = sidecar?.pre_worktree_tree ?? manifest.target_repo.base_commit_sha;
    if (treeRef) {
      materializeTreeToDir(opts.repoDir, treeRef, worktreeDir);
      // Initialize ephemeral git repo inside replay worktree so we can extract exact step patch diff
      const { execFileSync } = await import('node:child_process');
      execFileSync('git', ['init', '--quiet'], { cwd: worktreeDir });
      execFileSync('git', ['config', 'user.name', 'Alinery Replay'], { cwd: worktreeDir });
      execFileSync('git', ['config', 'user.email', 'replay@alinery.invalid'], { cwd: worktreeDir });
      execFileSync('git', ['add', '-A'], { cwd: worktreeDir });
      execFileSync('git', ['commit', '--quiet', '--allow-empty', '-m', 'replay-base'], { cwd: worktreeDir });
      replayBaseSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: worktreeDir, encoding: 'utf8' }).trim();
      hasGitWorktree = true;
    }
  }

  // 3. Build 1-step synthetic Playbook preserving the exact candidate step contract
  const syntheticPlaybook: Playbook = {
    key: `${parsed.playbook.key}-replay`,
    title: `${parsed.playbook.title} (Replay ${candidateStep.key})`,
    description: `Isolated step replay of ${candidateStep.key}`,
    defaultModel: parsed.playbook.defaultModel,
    defaultHarness: parsed.playbook.defaultHarness,
    steps: [
      {
        ...candidateStep,
        autoAdvanceDefault: true,
      },
    ],
  };

  const budget = new BudgetEnforcer(
    {
      max_executions: 1,
      max_step_repeats: 1,
      max_live_sessions: 1,
      ...opts.budgets,
    },
    loadPricingTable(),
  );
  const harness = opts.harnessFactory(budget);

  const controller = new ZeroHitlController({
    trialId: `replay-${targetExec.id}`,
    playbook: syntheticPlaybook,
    harness,
    budget,
    artifactsDir,
    historyDir,
    worktreeDir,
    executionJsonPath: join(replayDir, 'execution.json'),
    seeds,
    slug: `replay-${targetExec.id}`,
    ticketPath: seeds[0]?.path ?? ticketSeedPath,
    askUserPolicy: 'bounce',
    tickIntervalMs: opts.tickIntervalMs ?? 5,
    disableGitSnapshots: true,
  });

  const run = await controller.run();
  const replayedExec = [...run.state.executions.values()][0];
  const sc = replayedExec ? run.trace.executions[replayedExec.id] : undefined;
  const rejections = sc ? sc.completion_attempts.filter((a) => a.outcome === 'rejected').length : 0;
  const publishedFiles = replayedExec?.receipt?.map((o) => o.path) ?? [];
  const patchDiff = hasGitWorktree ? captureGitState(worktreeDir, replayBaseSha).patchDiff : '';

  return {
    execId: opts.execId,
    step: targetExec.step,
    outcome: run.outcome,
    publishedFiles,
    patchDiff,
    firstTryAccepted: Boolean(replayedExec?.receipt) && rejections === 0,
    rejectionCount: rejections,
    replayDir,
  };
}

export function cleanupReplay(replayDir: string): void {
  rmSync(replayDir, { recursive: true, force: true });
}
