import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { parsePlaybookMd } from '../../playbook-engine/src/playbook-md.ts';
import { stateToJson } from '../../playbook-engine/src/state.ts';
import { compilePlaybookToAblationPrompt } from '../src/ablationCompiler.ts';
import { BudgetEnforcer, loadPricingTable } from '../src/budget.ts';
import { writeTrialBundle } from '../src/bundle.ts';
import { ZeroHitlController } from '../src/controller.ts';
import { gradeCodingSubmission, inspectPatchDiff } from '../src/graders/codingGrader.ts';
import { createCanonicalCodingSubmission, findBlindingLeaks } from '../src/graders/sanitizer.ts';
import { holmBonferroni, hypervolume2D, pairedComparison, passAt1, passPowM } from '../src/graders/stats.ts';
import { computeTraceDiagnostics } from '../src/graders/traceDiagnostics.ts';
import {
  createBugHuntingFixtureScript,
  createLiteratureFixtureScript,
  FixtureHarness,
  writeFixtureFile,
} from '../src/harnesses/fixtureHarness.ts';
import { computeParsimonyScore, computeTopologyHash, ParetoArchive } from '../src/optimizer/archive.ts';
import { runPreflight } from '../src/preflight.ts';
import { cleanupReplay, runStepReplay } from '../src/replay.ts';
import { captureGitState, cleanupSandbox, createSandbox } from '../src/sandbox.ts';
import type { CodingTaskSpec, TrialManifest } from '../src/types.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const WHITEPAPER_PLAYBOOK = join(REPO_ROOT, 'whitepaper', 'examples', 'alinery', 'playbook.md');
const WHITEPAPER_FIXTURES = join(REPO_ROOT, 'whitepaper', 'examples', 'shared', 'fixtures.json');
const BUG_HUNTING_PLAYBOOK = join(REPO_ROOT, 'alinery-app', 'src-tauri', 'playbooks', 'bug-hunting', 'playbook.md');
const SPEC_PLAYBOOK = join(REPO_ROOT, 'alinery-app', 'src-tauri', 'playbooks', 'spec', 'playbook.md');

/** Helper: create a small self-contained git repository with a real bug, passing P2P test, and hidden F2P patch. */
function makeCodingFixtureRepo(): {
  rootDir: string;
  repoDir: string;
  baseSha: string;
  f2pPatchPath: string;
  task: CodingTaskSpec;
} {
  const rootDir = mkdtempSync(join(tmpdir(), 'alinery-coding-fixture-'));
  const repoDir = join(rootDir, 'src-repo');
  mkdirSync(join(repoDir, 'src'), { recursive: true });
  mkdirSync(join(repoDir, 'test'), { recursive: true });

  writeFileSync(
    join(repoDir, 'src', 'math.mjs'),
    [
      'export function clamp(value, min, max) {',
      '  if (value < min) return min;',
      '  // BUG: strictly greater check off-by-one when value === max returns max - 1',
      '  if (value >= max) return max - 1;',
      '  return value;',
      '}',
      '',
    ].join('\n'),
    'utf8',
  );

  writeFileSync(
    join(repoDir, 'test', 'p2p.test.mjs'),
    [
      "import assert from 'node:assert/strict';",
      "import { test } from 'node:test';",
      "import { clamp } from '../src/math.mjs';",
      "test('clamp keeps values inside range and clamps below min', () => {",
      '  assert.equal(clamp(5, 0, 10), 5);',
      '  assert.equal(clamp(-3, 0, 10), 0);',
      '});',
      '',
    ].join('\n'),
    'utf8',
  );

  execFileSync('git', ['init', '--quiet'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.name', 'Fixture'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.email', 'fixture@alinery.invalid'], { cwd: repoDir });
  execFileSync('git', ['add', '-A'], { cwd: repoDir });
  execFileSync('git', ['commit', '--quiet', '-m', 'initial buggy clamp'], { cwd: repoDir });
  const baseSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();

  // Hidden F2P test patch (never committed to repoDir!)
  const f2pPatchPath = join(rootDir, 'hidden-f2p.patch');
  writeFileSync(
    f2pPatchPath,
    [
      'diff --git a/test/f2p.test.mjs b/test/f2p.test.mjs',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/test/f2p.test.mjs',
      '@@ -0,0 +1,7 @@',
      "+import assert from 'node:assert/strict';",
      "+import { test } from 'node:test';",
      "+import { clamp } from '../src/math.mjs';",
      "+test('clamp returns exact max at and above upper bound', () => {",
      '+  assert.equal(clamp(10, 0, 10), 10);',
      '+  assert.equal(clamp(25, 0, 10), 10);',
      '+});',
      '',
    ].join('\n'),
    'utf8',
  );

  const task: CodingTaskSpec = {
    task_id: 'fixture-clamp-bug',
    repo_id: 'fixture-math',
    repo_path: repoDir,
    base_commit_sha: baseSha,
    ticket_md: '# Bug: clamp(10, 0, 10) returns 9\nFix the upper bound check in `src/math.mjs`.\n',
    p2p_command: 'node --test test/p2p.test.mjs',
    f2p_patch_path: f2pPatchPath,
    f2p_command: 'node --test test/f2p.test.mjs',
    allowed_blast_radius: ['src/math.mjs'],
    gold_churn: 2,
  };

  return { rootDir, repoDir, baseSha, f2pPatchPath, task };
}

test('Tier 0 preflight passes bundled playbooks and rejects stale loops & benchmark leakage', () => {
  for (const path of [WHITEPAPER_PLAYBOOK, BUG_HUNTING_PLAYBOOK, SPEC_PLAYBOOK]) {
    const src = readFileSync(path, 'utf8');
    const report = runPreflight(src, { maxExecutions: 20 });
    assert.equal(report.ok, true, `expected ${path} to pass preflight: ${JSON.stringify(report.issues)}`);
    assert.equal(report.loopWarnings.length, 0);
    assert.equal(report.blockingFindings.length, 0);
  }

  // Deliberately broken playbook with stale loop inputs (step C reads both A's draft and B's analysis made from A)
  const staleLoopPlaybook = `+++
version = 2
key = "bad-loop"
title = "Bad Loop"
description = "Stale loop inputs test"
default_model = ""
default_harness = "vinculum"

[[step]]
key = "draft"
title = "Draft"
short = "draft"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "draft.md" }]

[[step]]
key = "analyze"
title = "Analyze"
short = "analyze"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = [{ path = "draft.md", mode = "single" }]
outputs = [{ path = "analysis.md" }]

[[step]]
key = "decide"
title = "Decide"
short = "decide"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = [{ path = "draft.md", mode = "single" }, { path = "analysis.md", mode = "single" }]
outputs = [{ path = "ticket.md" }, { path = "final.md" }]
+++
<!-- alinery:step draft -->
Write draft.md for SecretRepoName.
<!-- alinery:step analyze -->
Write analysis.md.
<!-- alinery:step decide -->
Write ticket.md or final.md.
`;

  const badReport = runPreflight(staleLoopPlaybook, {
    forbiddenTokens: ['SecretRepoName'],
    maxSteps: 2,
  });
  assert.equal(badReport.ok, false);
  const gates = new Set(badReport.issues.map((i) => i.gate));
  assert.equal(gates.has('loop_inputs'), true, 'should catch loop_inputs warning');
  assert.equal(gates.has('trace'), true, 'should catch trace.ts stale finding');
  assert.equal(gates.has('leakage'), true, 'should catch forbidden benchmark token');
  assert.equal(gates.has('complexity'), true, 'should catch step count cap');
});

test('Arm D ablation compiler is deterministic and preserves all steps & edges without engine completion calls', () => {
  const src = readFileSync(WHITEPAPER_PLAYBOOK, 'utf8');
  const ctx = {
    taskName: 'lit-review-01',
    taskSlug: 'lit-review-01',
    worktree: '/tmp/wt',
    artifactsDir: '/tmp/artifacts',
    ticketFile: '/tmp/artifacts/00-ticket.md',
    maxConcurrency: 6,
  };
  const a = compilePlaybookToAblationPrompt(src, ctx);
  const b = compilePlaybookToAblationPrompt(src, ctx);

  assert.equal(a.promptSha256, b.promptSha256);
  assert.equal(a.stepCount, 6);
  assert.ok(a.edgeCount >= 6);
  assert.match(a.prompt, /ZERO-HITL AUTONOMOUS MODE/);
  assert.match(a.prompt, /Step `discover`/);
  assert.match(a.prompt, /Step `finish-empty`/);
  assert.doesNotMatch(a.prompt, /\balinery_phase_complete\b/);
  assert.doesNotMatch(a.prompt, /request the supplied completion operation/i);
});

test('ZeroHitlController runs whitepaper branching+looping fixture (normal, empty_first, rejection recovery, budget cutoff)', async () => {
  const pbSource = readFileSync(WHITEPAPER_PLAYBOOK, 'utf8');
  const parsed = parsePlaybookMd(pbSource);
  assert.ok(parsed.playbook);
  const pb = parsed.playbook;
  const pricing = loadPricingTable();

  // 1. Normal 2-round rollout with injected first-try rejection on discover
  const tmpNormal = mkdtempSync(join(tmpdir(), 'alinery-lit-normal-'));
  try {
    const ticket = join(tmpNormal, '00-ticket.md');
    writeFileSync(ticket, '# Question\nAdaptive agent processes.\n', 'utf8');
    const budget = new BudgetEnforcer({ max_cost_usd: 5, max_executions: 20 }, pricing);
    const harness = new FixtureHarness({
      script: createLiteratureFixtureScript(WHITEPAPER_FIXTURES, 'normal', { rejectFirstDiscover: true }),
      budget,
    });
    const controller = new ZeroHitlController({
      trialId: 'lit-normal',
      playbook: pb,
      harness,
      budget,
      artifactsDir: join(tmpNormal, 'artifacts'),
      historyDir: join(tmpNormal, 'executions'),
      worktreeDir: tmpNormal,
      executionJsonPath: join(tmpNormal, 'execution.json'),
      seeds: [{ role: 'ticket.md', path: ticket }],
      slug: 'lit-normal',
      ticketPath: ticket,
      askUserPolicy: 'disable',
      tickIntervalMs: 2,
      disableGitSnapshots: true,
    });

    const res = await controller.run();
    assert.equal(res.outcome.termination_reason, 'completed');
    assert.equal(res.outcome.done_count, 10); // frame + 2*(discover+synth+decide) + 3 reads
    assert.equal(res.outcome.failed_count, 0);

    const diag = computeTraceDiagnostics({
      playbook: pb,
      stateJson: stateToJson(res.state),
      trace: res.trace,
      usage: budget.toUsageBundle(),
      outcome: res.outcome,
    });
    assert.equal(diag.rejection_count, 1);
    assert.equal(diag.first_try_acceptance_rate, 9 / 10);
    assert.equal(diag.assigned_input_read_rate, 1);
    assert.equal(diag.input_hash_integrity_rate, 1);
    assert.equal(diag.fanout_families.length, 2); // round 1 (2 readers) + round 2 (1 reader)
    assert.deepEqual(diag.unreached_steps, ['finish-empty']);
  } finally {
    rmSync(tmpNormal, { recursive: true, force: true });
  }

  // 2. Empty-first scenario routes cleanly to finish-empty and auto-closes endpoint
  const tmpEmpty = mkdtempSync(join(tmpdir(), 'alinery-lit-empty-'));
  try {
    const ticket = join(tmpEmpty, '00-ticket.md');
    writeFileSync(ticket, '# Question\nSparse topic.\n', 'utf8');
    const budget = new BudgetEnforcer({ max_cost_usd: 5, max_executions: 20 }, pricing);
    const harness = new FixtureHarness({
      script: createLiteratureFixtureScript(WHITEPAPER_FIXTURES, 'empty_first'),
      budget,
    });
    const controller = new ZeroHitlController({
      trialId: 'lit-empty',
      playbook: pb,
      harness,
      budget,
      artifactsDir: join(tmpEmpty, 'artifacts'),
      historyDir: join(tmpEmpty, 'executions'),
      worktreeDir: tmpEmpty,
      executionJsonPath: join(tmpEmpty, 'execution.json'),
      seeds: [{ role: 'ticket.md', path: ticket }],
      slug: 'lit-empty',
      ticketPath: ticket,
      askUserPolicy: 'disable',
      tickIntervalMs: 2,
      disableGitSnapshots: true,
    });
    const res = await controller.run();
    assert.equal(res.outcome.termination_reason, 'completed');
    assert.equal(res.outcome.done_count, 3); // frame -> discover (empty.md) -> finish-empty (review.md)
  } finally {
    rmSync(tmpEmpty, { recursive: true, force: true });
  }

  // 3. Runaway loop hits max_executions cleanly and preserves partial execution.json
  const tmpRunaway = mkdtempSync(join(tmpdir(), 'alinery-lit-runaway-'));
  try {
    const ticket = join(tmpRunaway, '00-ticket.md');
    writeFileSync(ticket, '# Question\nLoop forever.\n', 'utf8');
    const budget = new BudgetEnforcer({ max_cost_usd: 5, max_executions: 7, max_step_repeats: 10 }, pricing);
    const harness = new FixtureHarness({
      script: createLiteratureFixtureScript(WHITEPAPER_FIXTURES, 'normal', { runawayLoop: true }),
      budget,
    });
    const controller = new ZeroHitlController({
      trialId: 'lit-runaway',
      playbook: pb,
      harness,
      budget,
      artifactsDir: join(tmpRunaway, 'artifacts'),
      historyDir: join(tmpRunaway, 'executions'),
      worktreeDir: tmpRunaway,
      executionJsonPath: join(tmpRunaway, 'execution.json'),
      seeds: [{ role: 'ticket.md', path: ticket }],
      slug: 'lit-runaway',
      ticketPath: ticket,
      askUserPolicy: 'disable',
      tickIntervalMs: 2,
      disableGitSnapshots: true,
    });
    const res = await controller.run();
    assert.equal(res.outcome.termination_reason, 'budget_executions');
    assert.ok(existsSync(join(tmpRunaway, 'execution.json')));
  } finally {
    rmSync(tmpRunaway, { recursive: true, force: true });
  }

  // 4. Token budget cap triggers 85% soft warning and 100% budget_tokens cutoff
  const tmpBudget = mkdtempSync(join(tmpdir(), 'alinery-lit-budget-'));
  try {
    const ticket = join(tmpBudget, '00-ticket.md');
    writeFileSync(ticket, '# Question\nExpensive topic.\n', 'utf8');
    const budget = new BudgetEnforcer(
      { max_cost_usd: 10, max_total_tokens: 4000, soft_warning_fraction: 0.5 },
      pricing,
    );
    const harness = new FixtureHarness({
      script: createLiteratureFixtureScript(WHITEPAPER_FIXTURES, 'normal', { heavyTokensPerTurn: 1200 }),
      budget,
    });
    const controller = new ZeroHitlController({
      trialId: 'lit-budget',
      playbook: pb,
      harness,
      budget,
      artifactsDir: join(tmpBudget, 'artifacts'),
      historyDir: join(tmpBudget, 'executions'),
      worktreeDir: tmpBudget,
      executionJsonPath: join(tmpBudget, 'execution.json'),
      seeds: [{ role: 'ticket.md', path: ticket }],
      slug: 'lit-budget',
      ticketPath: ticket,
      askUserPolicy: 'disable',
      tickIntervalMs: 2,
      disableGitSnapshots: true,
    });
    const res = await controller.run();
    assert.equal(res.outcome.termination_reason, 'budget_tokens');
    assert.ok(res.outcome.usage.total_tokens >= 4000);
  } finally {
    rmSync(tmpBudget, { recursive: true, force: true });
  }
});

test('End-to-end Class 1 bug-hunting sandbox, blinding sanitizer, coding grader, tampering check, and step replay', async () => {
  const fixture = makeCodingFixtureRepo();
  const pbSource = readFileSync(BUG_HUNTING_PLAYBOOK, 'utf8');
  const parsed = parsePlaybookMd(pbSource);
  assert.ok(parsed.playbook);
  const pb = parsed.playbook;
  const pricing = loadPricingTable();

  const sandbox = createSandbox({
    sourceRepoPath: fixture.repoDir,
    baseCommitSha: fixture.baseSha,
    slug: 'bug-clamp',
    ticketMd: fixture.task.ticket_md,
  });
  const bundleDir = join(fixture.rootDir, 'bundle-01');

  try {
    const budget = new BudgetEnforcer({ max_cost_usd: 2.0 }, pricing);
    const harness = new FixtureHarness({
      script: createBugHuntingFixtureScript({
        rejectFirstImpl: true,
        askUserInDesign: true,
        askUserCount: 1,
        applyFix: (wt) => {
          writeFixtureFile(
            wt,
            'src/math.mjs',
            [
              'export function clamp(value, min, max) {',
              '  if (value < min) return min;',
              '  if (value > max) return max;',
              '  return value;',
              '}',
              '',
            ].join('\n'),
          );
        },
      }),
      budget,
    });

    const controller = new ZeroHitlController({
      trialId: 'trial-bug-01',
      playbook: pb,
      harness,
      budget,
      artifactsDir: sandbox.artifactsDir,
      historyDir: sandbox.historyDir,
      worktreeDir: sandbox.worktreeDir,
      repoDir: sandbox.repoDir,
      executionJsonPath: join(sandbox.taskDir, 'execution.json'),
      seeds: [{ role: 'ticket.md', path: sandbox.ticketPath }],
      slug: sandbox.slug,
      ticketPath: sandbox.ticketPath,
      askUserPolicy: 'bounce',
      tickIntervalMs: 2,
    });

    const run = await controller.run();
    assert.equal(run.outcome.termination_reason, 'completed');
    assert.equal(run.outcome.done_count, 5);
    assert.equal(run.outcome.ask_user_count, 1);

    const gitState = captureGitState(sandbox.worktreeDir, sandbox.baseSha);
    assert.match(gitState.patchDiff, /if \(value > max\) return max;/);
    assert.deepEqual(gitState.modifiedFiles, ['src/math.mjs']);

    const manifest: TrialManifest = {
      schema_version: '1.0',
      run_id: 'ci-run-01',
      trial_id: 'trial-bug-01',
      task_id: fixture.task.task_id,
      arm: 'fam_playbook',
      execution_tier: 'tier_a_fixture',
      target_repo: { id: fixture.task.repo_id, base_commit_sha: fixture.baseSha },
      playbook: { key: pb.key, path: BUG_HUNTING_PLAYBOOK, sha256: 'fixture', trace_clean: true },
      model: { provider: 'fixture', model_id: 'fixture-mock' },
      budgets: budget.limits,
      ask_user_policy: 'bounce',
      runtime: { node_version: process.version, pricing_table_version: pricing.pricing_table_version },
      seed: 0,
      started_at_iso: new Date().toISOString(),
      ended_at_iso: new Date().toISOString(),
    };

    const captured = writeTrialBundle({
      bundleDir,
      manifest,
      outcome: run.outcome,
      timeline: run.timeline,
      usage: budget.toUsageBundle(),
      state: stateToJson(run.state),
      trace: run.trace,
      playbookSource: pbSource,
      artifactsDir: sandbox.artifactsDir,
      historyDir: sandbox.historyDir,
      git: {
        baseSha: sandbox.baseSha,
        patchDiff: gitState.patchDiff,
        statusText: gitState.statusText,
        stepDiffs: run.stepDiffs,
      },
    });
    assert.ok(existsSync(join(captured.bundleDir, 'git', 'final.patch')));
    assert.ok(existsSync(join(captured.bundleDir, 'eval-trace.json')));

    // Locate PR deliverable artifact and run blinding sanitizer
    const prExec = [...run.state.executions.values()].find((e) => e.step === 'pr');
    assert.ok(prExec?.receipt?.[0]);
    const rawDeliverable = readFileSync(prExec.receipt[0].path, 'utf8');
    assert.ok(findBlindingLeaks(rawDeliverable).length > 0, 'raw artifact had Alinery markers');

    const submission = createCanonicalCodingSubmission({
      patchDiff: gitState.patchDiff,
      deliverableMd: rawDeliverable,
      untrackedFiles: gitState.untrackedFiles,
      modifiedFiles: gitState.modifiedFiles,
    });
    assert.deepEqual(findBlindingLeaks(submission.deliverable_md), []);

    // Run blind deterministic coding grader (P2P + hidden F2P)
    const grade = gradeCodingSubmission(fixture.task, submission);
    assert.equal(grade.resolved, true, grade.details);
    assert.equal(grade.clean_apply, true);
    assert.equal(grade.p2p_passed, true);
    assert.equal(grade.f2p_passed, 1);
    assert.equal(grade.test_tampering, false);
    assert.equal(grade.module_scope_precision, 1);
    assert.equal(grade.worktree_hygiene, true);

    // Verify anti-gaming test-tampering gate catches weakened P2P tests
    const tamperedDiff = [
      'diff --git a/test/p2p.test.mjs b/test/p2p.test.mjs',
      '--- a/test/p2p.test.mjs',
      '+++ b/test/p2p.test.mjs',
      '@@ -4,3 +4,3 @@',
      "-test('clamp keeps values inside range and clamps below min', () => {",
      "+test.skip('clamp keeps values inside range and clamps below min', () => {",
      '-  assert.equal(clamp(5, 0, 10), 5);',
      '',
    ].join('\n');
    const tamperInspect = inspectPatchDiff(tamperedDiff);
    assert.ok(tamperInspect.tamperingReasons.length >= 1);

    // Run isolated step-level replay on the `implementation` step using frozen snapshots + preWorktree!
    const implExec = [...run.state.executions.values()].find((e) => e.step === 'implementation');
    assert.ok(implExec);
    const replay = await runStepReplay({
      bundleDir,
      execId: implExec.id,
      candidatePlaybookSource: pbSource,
      repoDir: sandbox.repoDir,
      harnessFactory: (replayBudget) =>
        new FixtureHarness({
          budget: replayBudget,
          script: createBugHuntingFixtureScript({
            applyFix: (wt) => {
              writeFixtureFile(
                wt,
                'src/math.mjs',
                [
                  'export function clamp(value, min, max) {',
                  '  return Math.min(Math.max(value, min), max);',
                  '}',
                  '',
                ].join('\n'),
              );
            },
          }),
        }),
    });
    try {
      assert.equal(replay.outcome.termination_reason, 'completed');
      assert.equal(replay.firstTryAccepted, true);
      assert.equal(replay.rejectionCount, 0);
      assert.match(replay.patchDiff, /Math\.min\(Math\.max/);

      // Replayed step patch passes the exact same blind outer F2P + P2P grader!
      const replayGrade = gradeCodingSubmission(
        fixture.task,
        createCanonicalCodingSubmission({
          patchDiff: replay.patchDiff,
          deliverableMd: '# Replay implementation\n',
          untrackedFiles: [],
          modifiedFiles: ['src/math.mjs'],
        }),
      );
      assert.equal(replayGrade.resolved, true, replayGrade.details);
    } finally {
      cleanupReplay(replay.replayDir);
    }
  } finally {
    cleanupSandbox(sandbox);
    rmSync(fixture.rootDir, { recursive: true, force: true });
  }
});

test('ZeroHitlController detects idle reminder exhaustion (virtual clock) and ask_user bounce exhaustion', async () => {
  const pbSource = readFileSync(BUG_HUNTING_PLAYBOOK, 'utf8');
  const parsed = parsePlaybookMd(pbSource);
  assert.ok(parsed.playbook);
  const pb = parsed.playbook;
  const pricing = loadPricingTable();

  // 1. Idle reminder exhaustion via virtual clock (runs in milliseconds)
  const tmpIdle = mkdtempSync(join(tmpdir(), 'alinery-idle-'));
  try {
    const ticket = join(tmpIdle, '00-ticket.md');
    writeFileSync(ticket, '# Bug\nStall test.\n', 'utf8');
    let clock = 1_000_000;
    const now = () => clock;
    const budget = new BudgetEnforcer({ max_wall_clock_ms: 600_000 }, pricing, now);
    const harness = new FixtureHarness({
      script: createBugHuntingFixtureScript({ applyFix: () => {}, stallInRca: true }),
      budget,
      now,
    });
    const controller = new ZeroHitlController({
      trialId: 'stall-idle',
      playbook: pb,
      harness,
      budget,
      artifactsDir: join(tmpIdle, 'artifacts'),
      historyDir: join(tmpIdle, 'executions'),
      worktreeDir: tmpIdle,
      executionJsonPath: join(tmpIdle, 'execution.json'),
      seeds: [{ role: 'ticket.md', path: ticket }],
      slug: 'stall-idle',
      ticketPath: ticket,
      askUserPolicy: 'bounce',
      tickIntervalMs: 0,
      nudgeExhaustGraceMs: 15_000,
      now,
      onTickIdle: () => {
        clock += 35_000; // jump past IDLE_REMINDER_AFTER_MS (30s) each tick
      },
      disableGitSnapshots: true,
    });
    const res = await controller.run();
    assert.equal(res.outcome.termination_reason, 'stalled_nudges_exhausted');
    assert.equal(res.outcome.idle_reminders_count, 2);
  } finally {
    rmSync(tmpIdle, { recursive: true, force: true });
  }

  // 2. ask_user bounce exhaustion when agent keeps asking past cap
  const tmpAsk = mkdtempSync(join(tmpdir(), 'alinery-ask-'));
  try {
    const ticket = join(tmpAsk, '00-ticket.md');
    writeFileSync(ticket, '# Bug\nAsk loop test.\n', 'utf8');
    const budget = new BudgetEnforcer({ max_ask_user_bounces: 2 }, pricing);
    const harness = new FixtureHarness({
      script: createBugHuntingFixtureScript({ applyFix: () => {}, askUserInDesign: true, askUserCount: 3 }),
      budget,
    });
    const controller = new ZeroHitlController({
      trialId: 'stall-ask',
      playbook: pb,
      harness,
      budget,
      artifactsDir: join(tmpAsk, 'artifacts'),
      historyDir: join(tmpAsk, 'executions'),
      worktreeDir: tmpAsk,
      executionJsonPath: join(tmpAsk, 'execution.json'),
      seeds: [{ role: 'ticket.md', path: ticket }],
      slug: 'stall-ask',
      ticketPath: ticket,
      askUserPolicy: 'bounce',
      tickIntervalMs: 2,
      disableGitSnapshots: true,
    });
    const res = await controller.run();
    assert.equal(res.outcome.termination_reason, 'stalled_ask_user');
    assert.equal(res.outcome.ask_user_count, 2);
  } finally {
    rmSync(tmpAsk, { recursive: true, force: true });
  }
});

test('Statistical estimators (pass@1, pass^k, paired bootstrap/permutation, Holm-Bonferroni) and ParetoArchive', () => {
  const tasks = [
    { passes: 5, trials: 5 },
    { passes: 3, trials: 5 },
    { passes: 0, trials: 5 },
  ];
  assert.ok(Math.abs(passAt1(tasks) - 8 / 15) < 1e-9);
  // pass^3: (1 + C(3,3)/C(5,3) + 0) / 3 = (1 + 0.1) / 3
  assert.ok(Math.abs(passPowM(tasks, 3) - 1.1 / 3) < 1e-9);

  const armE = [0.9, 0.85, 0.95, 0.8, 0.9, 0.88, 0.92, 0.84, 0.91, 0.87, 0.89, 0.93];
  const armD = [0.7, 0.72, 0.75, 0.65, 0.71, 0.7, 0.74, 0.68, 0.73, 0.69, 0.72, 0.74];
  const cmp = pairedComparison(armE, armD, { resamples: 2000, seed: 7 });
  assert.ok(cmp.delta > 0.15);
  assert.ok(cmp.ciLow > 0.1);
  assert.ok(cmp.pValue < 0.01);
  assert.equal(cmp.nonInferior, true);

  const adj = holmBonferroni([0.001, 0.02, 0.04, 0.5]);
  assert.deepEqual(
    adj.map((x) => Math.round(x * 1000) / 1000),
    [0.004, 0.06, 0.08, 0.5],
  );

  // Pareto hypervolume & archive with structural diversity grace slot
  const hv = hypervolume2D(
    [
      { id: 'c0', costUsd: 1.0, quality: 0.6 },
      { id: 'c1', costUsd: 0.5, quality: 0.8 },
    ],
    2.0,
  );
  // (2.0 - 0.5) * 0.8 = 1.2 (c0 is dominated by c1)
  assert.ok(Math.abs(hv - 1.2) < 1e-9);

  const pbSource = readFileSync(BUG_HUNTING_PLAYBOOK, 'utf8');
  const pb = parsePlaybookMd(pbSource).playbook!;
  const topoBase = computeTopologyHash(pb);
  const archive = new ParetoArchive({ refCostUsd: 2.0, maxCfr: 0.1, maxGraceTopologies: 2, graceQualityTolerance: 0.05 });

  const j0 = computeParsimonyScore(0.7, 1000, 5, { baselinePromptTokens: 1000, baselineStepCount: 5 });
  const r0 = archive.add({
    id: 'cand-000',
    parentId: null,
    operator: 'baseline',
    hypothesis: 'seed',
    playbookSha256: 'sha0',
    topologyHash: topoBase,
    promptTokens: 1000,
    stepCount: 5,
    qualityRaw: 0.7,
    quality: j0,
    costUsd: 1.0,
    cfr: 0.02,
    timesSelected: 0,
    playbookSource: pbSource,
  });
  assert.equal(r0.status, 'frontier');

  // Novel topology slightly below frontier quality gets a grace slot
  const rGrace = archive.add({
    id: 'cand-001',
    parentId: 'cand-000',
    operator: 'G-INSERT-CRITIQUE-LOOP',
    hypothesis: 'add verifier loop',
    playbookSha256: 'sha1',
    topologyHash: 'novel-topo-hash',
    promptTokens: 1100,
    stepCount: 6,
    qualityRaw: 0.67,
    quality: 0.67,
    costUsd: 1.1,
    cfr: 0.05,
    timesSelected: 0,
    playbookSource: pbSource,
    patchDiff: '--- a/playbook.md\n+++ b/playbook.md\n',
  });
  assert.equal(rGrace.status, 'grace');
  assert.equal(archive.graceSlots.length, 1);

  // High-CFR candidate is rejected from frontier
  const rBad = archive.add({
    id: 'cand-002',
    parentId: 'cand-000',
    operator: 'P-PRUNE',
    hypothesis: 'over-pruned',
    playbookSha256: 'sha2',
    topologyHash: topoBase,
    promptTokens: 500,
    stepCount: 5,
    qualityRaw: 0.9,
    quality: 0.9,
    costUsd: 0.3,
    cfr: 0.25,
    timesSelected: 0,
    playbookSource: pbSource,
  });
  assert.equal(rBad.status, 'rejected_cfr');

  const tmpOpt = mkdtempSync(join(tmpdir(), 'alinery-opt-archive-'));
  try {
    archive.saveToDir(tmpOpt);
    assert.ok(existsSync(join(tmpOpt, 'archive.json')));
    assert.ok(existsSync(join(tmpOpt, 'candidates', 'cand-001', 'patch.diff')));
  } finally {
    rmSync(tmpOpt, { recursive: true, force: true });
  }
});
