#!/usr/bin/env node
/**
 * Context-Cliff Scaling Curve Runner (`v3-context-cliff`, RQ8):
 * Measures Quality vs. Active Working-Set Scale across S1 (6 claims / ~27k active),
 * S2 (24 claims / ~116k active), and S3 (60 claims / ~291k active) on BOTH:
 *   - `--backend deepinfra`: open models (`single_agent`, `prompt_matched`, `fam_playbook`) with true native contextWindow
 *   - `--backend agy`: frontier models (`agy_single`, `agy_swarm` = real `/swarm`, `agy_fam`)
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ContextCliffSuiteFile, ContextCliffTaskSpec } from '../../benchmarks/v3-context-cliff/build-suite.ts';
import { BudgetEnforcer, loadPricingTable } from '../budget.ts';
import { gradeDeepCitationReport } from '../graders/deepCitationGrader.ts';
import { runAgyDirectArm, runAgyFamArm, type AgyArmResult } from '../harnesses/agyCliHarness.ts';
import { runLiveArm } from '../harnesses/arms/runArm.ts';
import { DEEPINFRA_BASE_URL } from '../harnesses/piDurableRunner.ts';
import { cleanupSandbox, createSandbox } from '../sandbox.ts';
import type { ArmId } from '../types.ts';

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

const backend = flag('backend', 'deepinfra') as 'deepinfra' | 'agy';
const model = flag('model', backend === 'agy' ? 'gemini-4-neon-medium' : 'deepseek-ai/DeepSeek-V4.1-Flash');
const suitePath = resolve(flag('suite', join(REPO_ROOT, 'eval-harness/benchmarks/v3-context-cliff/generated/suite.json')));
const playbookPath = resolve(flag('playbook', join(REPO_ROOT, 'eval-harness/opt_runs/citation-audit/sharded-fam/playbook.md')));
const scalesFilter = flag('scales', 'S1,S2,S3')
  .split(',')
  .map((s) => s.trim().toUpperCase())
  .filter(Boolean);
const defaultArms = backend === 'agy' ? 'agy_single,agy_swarm,agy_fam' : 'single_agent,prompt_matched,fam_playbook';
const armsList = flag('arms', defaultArms)
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const runId = flag('run-id', `cliff-${backend}-${model.replace(/[^a-z0-9-]/gi, '-').toLowerCase()}`);
const outDir = resolve(flag('out', join(REPO_ROOT, 'eval-harness/results', runId)));
const maxGlobalUsd = Number(flag('max-global-usd', '4.0'));
const repeats = Number(flag('repeats', '1'));
const disableBash = args.includes('--no-bash');
const concurrency = Number(flag('concurrency', backend === 'agy' ? '1' : '2'));

const MODEL_CONTEXT_WINDOW: Record<string, number> = {
  'openai/gpt-oss-120b-Ultra': 131_072,
  'google/gemma-4-31B-it': 262_144,
  'Qwen/Qwen4-35B-A3B': 262_144,
  'Qwen/Qwen3-Coder-480B-A35B-Instruct-Turbo': 262_144,
  'deepseek-ai/DeepSeek-V4.1-Flash': 1_048_576,
  'zai-org/GLM-5.3-Flash': 1_048_576,
  'thinkingmachines/Inkling-2-Mini': 1_048_576,
};

function findDeliverable(artifactsDir: string, worktreeDir: string, fallback: string): string {
  const candidates: { path: string; mtime: number; hasJson: boolean; isReview: boolean }[] = [];
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir)) {
      if (entry === 'attachments' || entry === '00-ticket.md' || entry === 'corpus' || entry === '.git') continue;
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else if (entry.endsWith('.md') || entry.endsWith('.json')) {
        const txt = readFileSync(full, 'utf8');
        candidates.push({
          path: full,
          mtime: st.mtimeMs,
          hasJson: /"claims"\s*:/.test(txt),
          isReview: /(?:review|report|verdict)/i.test(entry),
        });
      }
    }
  };
  walk(artifactsDir);
  walk(worktreeDir);
  candidates.sort(
    (a, b) =>
      Number(b.hasJson && b.isReview) - Number(a.hasJson && a.isReview) ||
      Number(b.hasJson) - Number(a.hasJson) ||
      b.mtime - a.mtime,
  );
  if (candidates.length > 0 && candidates[0].hasJson) return readFileSync(candidates[0].path, 'utf8');
  if (/"claims"\s*:/.test(fallback)) return fallback;
  if (candidates.length > 0) return readFileSync(candidates[0].path, 'utf8');
  return fallback;
}

function scaleBudgets(scale: 'S1' | 'S2' | 'S3' | 'S4') {
  if (scale === 'S1') {
    return { maxTokens: 1_200_000, maxWallMs: 600_000, maxUsd: 1.0, maxExecs: 12, maxRepeats: 8, agyTimeoutSec: 480, agyWallSec: 720 };
  }
  if (scale === 'S2') {
    return { maxTokens: 4_000_000, maxWallMs: 1_200_000, maxUsd: 2.0, maxExecs: 20, maxRepeats: 14, agyTimeoutSec: 840, agyWallSec: 1500 };
  }
  if (scale === 'S3') {
    return { maxTokens: 10_000_000, maxWallMs: 1_800_000, maxUsd: 3.5, maxExecs: 32, maxRepeats: 24, agyTimeoutSec: 1200, agyWallSec: 2400 };
  }
  return { maxTokens: 25_000_000, maxWallMs: 2_400_000, maxUsd: 3.5, maxExecs: 48, maxRepeats: 36, agyTimeoutSec: 1800, agyWallSec: 3000 };
}

async function main() {
  mkdirSync(outDir, { recursive: true });
  const suite = JSON.parse(readFileSync(suitePath, 'utf8')) as ContextCliffSuiteFile;
  const tasks = suite.tasks.filter((t) => scalesFilter.includes(t.scale));
  const pbSource = readFileSync(playbookPath, 'utf8');
  const pricing = loadPricingTable();
  const ledgerPath = join(outDir, 'batch-state.jsonl');

  const completed = new Set<string>();
  let cumulativeUsd = 0;
  if (existsSync(ledgerPath)) {
    for (const l of readFileSync(ledgerPath, 'utf8').split('\n')) {
      if (!l.trim()) continue;
      try {
        const r = JSON.parse(l) as { key?: string; usd_cost?: number };
        if (r.key) completed.add(r.key);
        cumulativeUsd += Number(r.usd_cost ?? 0);
      } catch {
        // ignore
      }
    }
  }

  const canonicalModel = backend === 'agy' ? `agy/${model}` : model;
  const jobs: Array<{ key: string; task: ContextCliffTaskSpec; armId: string; trialIndex: number }> = [];
  for (const task of tasks) {
    for (let r = 0; r < repeats; r++) {
      for (const armId of armsList) {
        const key = `${task.task_id}::${armId}::${canonicalModel}::r${r}`;
        if (!completed.has(key)) jobs.push({ key, task, armId, trialIndex: r });
      }
    }
  }

  console.log(
    `[cliff] ${runId} | backend=${backend} model=${canonicalModel} | scales=${scalesFilter.join(',')} | ${jobs.length} pending / ${tasks.length * armsList.length * repeats} total | priorUSD=$${cumulativeUsd.toFixed(4)}`,
  );

  let cursor = 0;
  let aborted = false;

  const worker = async () => {
    while (!aborted) {
      const idx = cursor++;
      if (idx >= jobs.length) return;
      if (backend === 'deepinfra' && cumulativeUsd >= maxGlobalUsd) {
        console.warn(`[cliff] Global USD cap $${maxGlobalUsd.toFixed(2)} reached ($${cumulativeUsd.toFixed(4)}). Stopping.`);
        aborted = true;
        return;
      }
      const job = jobs[idx];
      const lim = scaleBudgets(job.task.scale);
      const sb = createSandbox({
        sourceRepoPath: job.task.repo_path,
        baseCommitSha: job.task.base_commit_sha,
        slug: `cliff-${job.task.scale}-${job.armId}-r${job.trialIndex}`.replace(/[^a-z0-9-]/gi, '-').toLowerCase(),
        ticketMd: job.task.ticket_md,
      });

      try {
        let terminationReason = 'completed';
        let rawReport = '';
        let totalTokens = 0;
        let inputTokens = 0;
        let outputTokens = 0;
        let cacheReadTokens = 0;
        let usdCost = 0;
        let durationMs = 0;
        let executionCount = 1;
        let compactions = 0;
        let armCanonical: ArmId = 'single_agent';

        if (backend === 'agy') {
          const reportDest = join(sb.artifactsDir, 'review.md');
          let res: AgyArmResult;
          if (job.armId === 'agy_fam') {
            armCanonical = 'fam_playbook';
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
              maxExecutions: lim.maxExecs,
              maxWallSec: lim.agyWallSec,
              stepTimeoutSec: 300,
            });
          } else {
            armCanonical = job.armId === 'agy_swarm' ? 'coordinator_swarm' : 'single_agent';
            res = await runAgyDirectArm({
              arm: job.armId as 'agy_single' | 'agy_swarm',
              model,
              worktreeDir: sb.worktreeDir,
              artifactsDir: sb.artifactsDir,
              ticketMd: job.task.ticket_md,
              deliverablePath: reportDest,
              timeoutSec: lim.agyTimeoutSec,
            });
          }
          if (res.usage.total_tokens === 0 && res.terminationReason !== 'completed') {
            console.error(`[cliff] Aborting: zero-token error (likely 429/quota) on ${job.key}`);
            aborted = true;
            return;
          }
          terminationReason = res.terminationReason;
          rawReport = findDeliverable(sb.artifactsDir, sb.worktreeDir, res.deliverableMd);
          totalTokens = res.usage.total_tokens;
          inputTokens = res.usage.input_tokens;
          outputTokens = res.usage.output_tokens;
          cacheReadTokens = res.usage.cache_read_tokens;
          usdCost = 0;
          durationMs = res.durationMs;
          executionCount = res.executionCount;
        } else {
          armCanonical = job.armId as ArmId;
          const trialCap = Math.min(lim.maxUsd, Math.max(0.05, maxGlobalUsd - cumulativeUsd));
          const budget = new BudgetEnforcer(
            {
              max_cost_usd: trialCap,
              max_total_tokens: lim.maxTokens,
              max_wall_clock_ms: lim.maxWallMs,
              max_executions: lim.maxExecs,
              max_step_repeats: lim.maxRepeats,
              max_live_sessions: 4,
            },
            pricing,
          );
          const t0 = Date.now();
          const run = await runLiveArm({
            trialId: `${job.task.task_id}__${job.armId}__r${job.trialIndex}`,
            arm: armCanonical,
            provider: {
              providerId: 'deepinfra',
              modelId: model,
              baseUrl: DEEPINFRA_BASE_URL,
              apiKeyEnv: 'DEEPINFRA_API_KEY',
              contextWindow: MODEL_CONTEXT_WINDOW[model] ?? 262_144,
              maxTokens: 16_384,
            },
            budget,
            worktreeDir: sb.worktreeDir,
            repoDir: sb.repoDir,
            artifactsDir: sb.artifactsDir,
            historyDir: sb.historyDir,
            sessionsDir: join(sb.taskDir, 'sessions'),
            taskDir: sb.taskDir,
            slug: sb.slug,
            ticketPath: sb.ticketPath,
            askUserPolicy: 'disable',
            playbookSource: armCanonical === 'fam_playbook' || armCanonical === 'prompt_matched' ? pbSource : undefined,
            disableBash,
          });
          durationMs = Date.now() - t0;
          terminationReason = run.outcome.termination_reason;
          const u = budget.toUsageBundle().totals;
          totalTokens = u.total_tokens;
          inputTokens = u.input;
          outputTokens = u.output;
          cacheReadTokens = u.cache_read;
          usdCost = Math.round(u.usd_cost * 10000) / 10000;
          compactions = u.compactions;
          executionCount = run.stateJson.executions.length || 1;
          cumulativeUsd += usdCost;

          // Prefer FAM review.md receipt if present, else search deliverables
          let famDeliverable = run.deliverableMd;
          if (armCanonical === 'fam_playbook') {
            for (let i = run.stateJson.executions.length - 1; i >= 0; i--) {
              const m = run.stateJson.executions[i].receipt?.find((o) => o.role === 'review.md');
              if (m && existsSync(m.path)) {
                famDeliverable = readFileSync(m.path, 'utf8');
                break;
              }
            }
          }
          rawReport = findDeliverable(sb.artifactsDir, sb.worktreeDir, famDeliverable);
          if (totalTokens === 0 && terminationReason !== 'completed') {
            console.error(`[cliff] Aborting: zero-token API error on ${job.key}`);
            aborted = true;
            return;
          }
        }

        const grade = gradeDeepCitationReport(job.task, rawReport);
        const row = {
          key: job.key,
          task_id: job.task.task_id,
          scale: job.task.scale,
          pure_reading: disableBash,
          num_claims: job.task.num_claims,
          est_corpus_tokens: job.task.est_corpus_tokens,
          est_active_tokens: job.task.est_active_tokens,
          model_id: canonicalModel,
          arm_id: job.armId,
          arm: armCanonical,
          trial_index: job.trialIndex,
          termination_reason: terminationReason,
          resolved: grade.resolved,
          quality_score: grade.deep_q,
          claim_verdict_accuracy: grade.claim_verdict_accuracy,
          claim_evidence_accuracy: grade.claim_evidence_accuracy,
          homonym_resistance: grade.homonym_resistance,
          flaw_detection: grade.flaw_detection,
          epistemic_discipline: grade.epistemic_discipline,
          hallucinated_count: grade.hallucinated_ids.length,
          internal_misattributed_count: grade.internal_misattributed.length,
          homonyms_wrongly_cited_count: grade.homonyms_wrongly_cited.length,
          parsed_json: grade.parsed_json,
          usd_cost: usdCost,
          total_tokens: totalTokens,
          input_tokens: inputTokens,
          output_tokens: outputTokens,
          cache_read_tokens: cacheReadTokens,
          compactions,
          duration_ms: durationMs,
          execution_count: executionCount,
          details: grade.details,
        };
        appendFileSync(ledgerPath, JSON.stringify(row) + '\n', 'utf8');
        console.log(
          `[done] ${job.task.scale} ${job.armId} (${canonicalModel}) | pass=${grade.resolved} | DeepQ=${grade.deep_q.toFixed(3)} | ${grade.details} | execs=${executionCount} | tok=${totalTokens} | usd=$${usdCost.toFixed(4)} | ${(durationMs / 1000).toFixed(0)}s | term=${terminationReason}`,
        );
      } finally {
        cleanupSandbox(sb);
      }
    }
  };

  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, () => worker()));
  console.log(`[cliff] Complete: ${runId} (cumulativeUSD=$${cumulativeUsd.toFixed(4)})`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
