#!/usr/bin/env node
/**
 * Runner for Deep Track B (`v3-deep-arch-to-code`):
 * Zero-leakage, 100% objective multi-file architecture-to-code benchmark!
 *
 * Stage 1 (Architect on `agy` CLI — $0 cash cost):
 *   Compares Arm A (`agy_single`) vs. Arm C (`agy_swarm` = real `/swarm`) vs. Arm E (`agy_fam` = Alinery FAM
 *   using Design Principle #9 self-contained terminal brief) on realistic 8-file Node.js services with
 *   invariants buried across source modules.
 *
 * Stage 2 (Low-Variance Objective Downstream Transfer — k=3 independent implementer runs per spec!):
 *   Sanitizes the architecture spec blindly (`sanitizeDeliverableMarkdown`), hands it to a fixed cheap
 *   implementer (`Qwen/Qwen4-35B-A3B` via DeepInfra, ~$0.015/run = ~$0.045/spec) 3 separate times,
 *   and grades every resulting code patch against hidden cross-module integration, fencing-race,
 *   atomicity-rollback, and invariant tests. ZERO formatting proxies!
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DeepArchToCodeSuite, DeepArchToCodeTask } from '../../benchmarks/v3-deep-arch-to-code/build-suite.ts';
import { BudgetEnforcer, loadPricingTable } from '../budget.ts';
import { mintSubmissionId, sanitizeDeliverableMarkdown } from '../graders/sanitizer.ts';
import { runAgyDirectArm, runAgyFamArm, type AgyArmResult } from '../harnesses/agyCliHarness.ts';
import { runLiveArm } from '../harnesses/arms/runArm.ts';
import { DEEPINFRA_BASE_URL } from '../harnesses/piDurableRunner.ts';
import { cleanupSandbox, createSandbox } from '../sandbox.ts';

function loadEnvLocal(): void {
  const envPath = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '.env.local');
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim().replace(/^export\s+/, '');
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    if (!process.env[key]) process.env[key] = val;
  }
}
loadEnvLocal();

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const args = process.argv.slice(2);
const flag = (name: string, def: string) => {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : def;
};

const model = flag('model', 'gemini-4-neon-medium');
const implModelId = flag('impl-model', 'Qwen/Qwen4-35B-A3B');
const implRepeats = Number(flag('impl-repeats', '3'));
const suitePath = resolve(flag('suite', join(REPO_ROOT, 'eval-harness/benchmarks/v3-deep-arch-to-code/generated/suite.json')));
const playbookPath = resolve(flag('playbook', join(REPO_ROOT, 'eval-harness/opt_runs/dream-architect/opt-joint-inlined/playbook.md')));
const runId = flag('run-id', `deep-b-a2c-${model.replace(/[^a-z0-9-]/gi, '-')}`);
const outDir = resolve(flag('out', join(REPO_ROOT, 'eval-harness/results', runId)));
const armsList = flag('arms', 'agy_single,agy_swarm,agy_fam').split(',').map((s) => s.trim()).filter(Boolean) as Array<
  'agy_single' | 'agy_swarm' | 'agy_fam'
>;

function countTapTests(output: string): { passed: number; total: number } {
  const passMatch = output.match(/# pass (\d+)/);
  const testsMatch = output.match(/# tests (\d+)/);
  if (passMatch && testsMatch) return { passed: Number(passMatch[1]), total: Number(testsMatch[1]) };
  const okCount = (output.match(/^ok \d+/gm) ?? []).length;
  const notOkCount = (output.match(/^not ok \d+/gm) ?? []).length;
  return { passed: okCount, total: okCount + notOkCount };
}

function collectSpec(artifactsDir: string, worktreeDir: string, fallback: string): string {
  // Prefer terminal architecture-survey.md or brief.md first (Principle #9 self-contained!)
  const candidates: { path: string; prio: number; mtime: number }[] = [];
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir)) {
      if (entry === 'attachments' || entry === '00-ticket.md' || entry === 'node_modules' || entry === '.git') continue;
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else if (entry.endsWith('.md') && entry !== 'README.md') {
        const prio = /architecture-survey\.md$/i.test(entry) ? 3 : /(?:brief|design|report|spec)\.md$/i.test(entry) ? 2 : 1;
        candidates.push({ path: full, prio, mtime: st.mtimeMs });
      }
    }
  };
  walk(artifactsDir);
  walk(worktreeDir);
  candidates.sort((a, b) => b.prio - a.prio || b.mtime - a.mtime);
  if (candidates.length > 0 && candidates[0].prio >= 2) {
    return readFileSync(candidates[0].path, 'utf8');
  }
  return fallback || (candidates[0] ? readFileSync(candidates[0].path, 'utf8') : '');
}

async function runOneDownstreamImpl(
  task: DeepArchToCodeTask,
  sanitizedBrief: string,
  pricing: ReturnType<typeof loadPricingTable>,
): Promise<{ p2p: boolean; passed: number; total: number; f2p: number; resolved: boolean; usd: number }> {
  const implTicket = `# Implementation Task

Implement the architecture and specification below directly inside \`{{WORKTREE}}\` so all existing tests (\`node --test\`) pass and every module invariant, error class, edge case, and race guard is cleanly satisfied.

---

${sanitizedBrief.slice(0, 30_000)}
`;
  const sb = createSandbox({
    sourceRepoPath: task.repo_path,
    baseCommitSha: task.base_commit_sha,
    slug: `deepb-impl-${mintSubmissionId()}`.slice(0, 44),
    ticketMd: implTicket,
  });
  const budget = new BudgetEnforcer(
    {
      max_cost_usd: 0.40,
      max_total_tokens: 2_500_000,
      max_wall_clock_ms: 240_000,
      max_executions: 10,
      max_step_repeats: 3,
      max_live_sessions: 2,
    },
    pricing,
  );
  try {
    await runLiveArm({
      trialId: `impl-${task.task_id}-${mintSubmissionId()}`.slice(0, 48),
      arm: 'single_agent',
      worktreeDir: sb.worktreeDir,
      repoDir: sb.repoDir,
      artifactsDir: sb.artifactsDir,
      historyDir: sb.historyDir,
      sessionsDir: join(sb.taskDir, 'sessions'),
      taskDir: sb.taskDir,
      slug: sb.slug,
      ticketPath: sb.ticketPath,
      provider: {
        providerId: 'deepinfra',
        modelId: implModelId,
        baseUrl: DEEPINFRA_BASE_URL,
        apiKeyEnv: 'DEEPINFRA_API_KEY',
      },
      budget,
      askUserPolicy: 'disable',
    });

    const cleanEnv: Record<string, string | undefined> = { ...process.env };
    delete cleanEnv.NODE_TEST_CONTEXT;
    const p2p = spawnSync('bash', ['-lc', task.p2p_cmd], { cwd: sb.worktreeDir, encoding: 'utf8', timeout: 60_000, env: cleanEnv });
    const p2pOk = p2p.status === 0;

    const hiddenDest = join(sb.worktreeDir, task.hidden_test_rel_path);
    mkdirSync(dirname(hiddenDest), { recursive: true });
    writeFileSync(hiddenDest, readFileSync(task.hidden_test_file_path, 'utf8'), 'utf8');
    const f2p = spawnSync('bash', ['-lc', task.f2p_cmd], { cwd: sb.worktreeDir, encoding: 'utf8', timeout: 60_000, env: cleanEnv });
    const tap = countTapTests(`${f2p.stdout ?? ''}\n${f2p.stderr ?? ''}`);
    const total = Math.max(1, tap.total);
    const f2pFrac = Math.round((tap.passed / total) * 1000) / 1000;
    const resolved = p2pOk && f2p.status === 0 && tap.passed === total;
    return {
      p2p: p2pOk,
      passed: tap.passed,
      total,
      f2p: f2pFrac,
      resolved,
      usd: Math.round(budget.toUsageBundle().totals.usd_cost * 10000) / 10000,
    };
  } finally {
    cleanupSandbox(sb);
  }
}

async function main() {
  mkdirSync(join(outDir, 'specs'), { recursive: true });
  const suite = JSON.parse(readFileSync(suitePath, 'utf8')) as DeepArchToCodeSuite;
  const pbSource = readFileSync(playbookPath, 'utf8');
  const pricing = loadPricingTable();
  const ledgerPath = join(outDir, 'batch-state.jsonl');

  const completed = new Set<string>();
  if (existsSync(ledgerPath)) {
    for (const l of readFileSync(ledgerPath, 'utf8').split('\n')) {
      if (!l.trim()) continue;
      try {
        const r = JSON.parse(l) as { key?: string };
        if (r.key) completed.add(r.key);
      } catch {
        // skip
      }
    }
  }

  const jobs: Array<{ key: string; task: DeepArchToCodeTask; arm: 'agy_single' | 'agy_swarm' | 'agy_fam' }> = [];
  for (const task of suite.tasks) {
    for (const arm of armsList) {
      const key = `${task.task_id}::${arm}::agy/${model}::r0`;
      if (!completed.has(key)) jobs.push({ key, task, arm });
    }
  }

  console.log(`[deep-b] ${runId} | arch=agy/${model} | impl=${implModelId} (k=${implRepeats}) | ${jobs.length} pending`);

  for (const job of jobs) {
    const sb = createSandbox({
      sourceRepoPath: job.task.repo_path,
      baseCommitSha: job.task.base_commit_sha,
      slug: `deepb-${job.task.task_id}-${job.arm}`.replace(/[^a-z0-9-]/gi, '-').toLowerCase(),
      ticketMd: job.task.ticket_md,
    });

    try {
      const briefDest = join(sb.artifactsDir, 'brief.md');
      let res: AgyArmResult;
      if (job.arm === 'agy_fam') {
        res = await runAgyFamArm({
          model,
          worktreeDir: sb.worktreeDir,
          repoDir: sb.repoDir,
          artifactsDir: sb.artifactsDir,
          historyDir: sb.historyDir,
          taskDir: sb.taskDir,
          slug: sb.slug,
          ticketPath: sb.ticketPath,
          playbookSource: pbSource,
          maxExecutions: 20,
          maxWallSec: 720,
          stepTimeoutSec: 240,
        });
      } else {
        res = await runAgyDirectArm({
          arm: job.arm,
          model,
          worktreeDir: sb.worktreeDir,
          artifactsDir: sb.artifactsDir,
          ticketMd: job.task.ticket_md,
          deliverablePath: briefDest,
          timeoutSec: 540,
        });
      }

      if (res.usage.total_tokens === 0 && res.terminationReason !== 'completed') {
        console.error(`[deep-b] Aborting: zero-token error (likely 429/quota) on ${job.key}`);
        break;
      }

      const rawSpec = collectSpec(sb.artifactsDir, sb.worktreeDir, res.deliverableMd);
      const sanitized = sanitizeDeliverableMarkdown(rawSpec);
      const subId = mintSubmissionId();
      writeFileSync(join(outDir, 'specs', `${subId}.md`), sanitized, 'utf8');

      // Stage 2: k=3 independent fixed downstream implementers in parallel!
      const implRuns = await Promise.all(
        Array.from({ length: implRepeats }, () => runOneDownstreamImpl(job.task, sanitized, pricing)),
      );
      const passRate = implRuns.filter((r) => r.resolved).length / implRuns.length;
      const meanF2p = implRuns.reduce((s, r) => s + r.f2p, 0) / implRuns.length;
      const implUsd = Math.round(implRuns.reduce((s, r) => s + r.usd, 0) * 10000) / 10000;
      const armCanonical = job.arm === 'agy_single' ? 'single_agent' : job.arm === 'agy_swarm' ? 'coordinator_swarm' : 'fam_playbook';

      const row = {
        key: job.key,
        task_id: job.task.task_id,
        model_id: `agy/${model}`,
        arm_id: job.arm,
        arm: armCanonical,
        trial_index: 0,
        submission_id: subId,
        termination_reason: res.terminationReason,
        resolved: passRate >= 2 / 3,
        downstream_pass_rate: Math.round(passRate * 1000) / 1000,
        downstream_f2p: Math.round(meanF2p * 1000) / 1000,
        f2p_fraction: Math.round(meanF2p * 1000) / 1000,
        impl_runs: implRuns,
        spec_chars: sanitized.length,
        usd_cost: implUsd,
        total_tokens: res.usage.total_tokens,
        input_tokens: res.usage.input_tokens,
        output_tokens: res.usage.output_tokens,
        thinking_tokens: res.usage.thinking_tokens,
        cache_read_tokens: res.usage.cache_read_tokens,
        duration_ms: res.durationMs,
        execution_count: res.executionCount,
      };
      appendFileSync(ledgerPath, JSON.stringify(row) + '\n', 'utf8');
      console.log(
        `[done] ${job.task.task_id} ${job.arm} | k=${implRepeats} pass=${(passRate * 100).toFixed(0)}% meanF2P=${(meanF2p * 100).toFixed(1)}% [${implRuns.map((r) => `${r.passed}/${r.total}`).join(', ')}] | spec=${sanitized.length}B | archTok=${res.usage.total_tokens} | implUSD=$${implUsd.toFixed(4)}`,
      );
    } finally {
      cleanupSandbox(sb);
    }
  }
  console.log(`[deep-b] Complete: ${runId}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
