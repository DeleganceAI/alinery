#!/usr/bin/env node
/**
 * Runner for Class 3A Offline-Corpus Multi-Wave Literature Survey (RQ1 Exploratory Fan-Out & Looping).
 * Compares `single_agent`, `freeform_subagents`, `prompt_matched` (compiled from `academic-survey`),
 * `fam_lit_review` (`whitepaper/examples/alinery/playbook.md`), and bundled `academic-survey`!
 */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePlaybookMd } from '../../playbook-engine/src/playbook-md.ts';
import type { SurveySuiteFile, SurveyTaskSpec } from '../benchmarks/v1-survey/build-suite.ts';
import type { ArmSpec } from './batch.ts';
import { BudgetEnforcer, loadPricingTable } from './budget.ts';
import { writeTrialBundle } from './bundle.ts';
import { holmBonferroni, pairedComparison, passAt1, passPowM } from './graders/stats.ts';
import { gradeSurveyReport, type SurveyGradeResult } from './graders/surveyGrader.ts';
import { computeTraceDiagnostics } from './graders/traceDiagnostics.ts';
import { runLiveArm } from './harnesses/arms/runArm.ts';
import { DEEPINFRA_BASE_URL } from './harnesses/piDurableRunner.ts';
import { runPreflight } from './preflight.ts';
import { captureGitState, cleanupSandbox, createSandbox } from './sandbox.ts';
import type { ArmId, TrialManifest } from './types.ts';

function loadEnvLocal(): void {
  const envPath = resolve(dirname(fileURLToPath(import.meta.url)), '..', '.env.local');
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

interface SurveyLedgerRow {
  key: string;
  task_id: string;
  arm_id: string;
  arm: ArmId;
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

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const flag = (name: string, def: string) => {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : def;
};

const suitePath = resolve(flag('suite', join(REPO_ROOT, 'eval-harness/benchmarks/v1-survey/generated/suite.json')));
const outDir = resolve(flag('out', join(REPO_ROOT, 'eval-harness/results/rq1-survey-deepseek-v41flash')));
const providerId = flag('provider', 'deepinfra');
const baseUrl = flag('base-url', DEEPINFRA_BASE_URL);
const apiKey = flag('api-key', '');
const modelId = flag('model', 'deepseek-ai/DeepSeek-V4.1-Flash');
const contextWindow = flag('context-window', '') ? Number(flag('context-window', '')) : undefined;
const maxOutputTokens = flag('max-output-tokens', '') ? Number(flag('max-output-tokens', '')) : undefined;
const temperature = flag('temperature', '') ? Number(flag('temperature', '')) : undefined;
const maxWallMs = Number(flag('max-wall-ms', '480000'));
const maxTokens = Number(flag('max-tokens', '5000000'));
const stepProvidersPath = flag('step-providers-json', '');
const stepProviders = stepProvidersPath
  ? (JSON.parse(readFileSync(resolve(stepProvidersPath), 'utf8')) as Record<string, import('./harnesses/piDurableRunner.ts').LiveProviderConfig>)
  : undefined;
const repeats = Number(flag('repeats', '2'));
const maxGlobalUsd = Number(flag('max-global-usd', '8.0'));
const trialMaxUsd = Number(flag('trial-max-usd', '0.60'));
const concurrency = Number(flag('concurrency', '4'));
const runId = flag('run-id', 'rq1-survey-deepseek-v41flash');

const suite = JSON.parse(readFileSync(suitePath, 'utf8')) as SurveySuiteFile;
const academicSurveyPb = join(REPO_ROOT, 'alinery-app/src-tauri/playbooks/academic-survey/playbook.md');
const litReviewPb = join(REPO_ROOT, 'whitepaper/examples/alinery/playbook.md');
const armsRaw = flag('arms', '');

const arms: ArmSpec[] = armsRaw
  ? armsRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((entry) => {
        const eq = entry.indexOf('=');
        const id = eq >= 0 ? entry.slice(0, eq).trim() : '';
        const rest = eq >= 0 ? entry.slice(eq + 1).trim() : entry;
        const colon = rest.indexOf(':');
        const arm = (colon >= 0 ? rest.slice(0, colon) : rest).trim() as ArmId;
        const playbookPath = colon >= 0 ? resolve(rest.slice(colon + 1).trim()) : undefined;
        return { id: id || arm, arm, ...(playbookPath ? { playbookPath } : {}) };
      })
  : [
      { id: 'single_agent', arm: 'single_agent' },
      { id: 'freeform_subagents', arm: 'freeform_subagents' },
      { id: 'prompt_matched_survey', arm: 'prompt_matched', playbookPath: academicSurveyPb },
      { id: 'fam_lit_review', arm: 'fam_playbook', playbookPath: litReviewPb },
      { id: 'fam_academic_survey', arm: 'fam_playbook', playbookPath: academicSurveyPb },
    ];

mkdirSync(outDir, { recursive: true });
const ledgerPath = join(outDir, 'batch-state.jsonl');
const completed = new Map<string, SurveyLedgerRow>();
if (existsSync(ledgerPath)) {
  for (const line of readFileSync(ledgerPath, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as SurveyLedgerRow;
      if (row.key) completed.set(row.key, row);
    } catch {
      // ignore torn line
    }
  }
}

const pbCache = new Map<string, { source: string; sha: string; key: string }>();
for (const a of arms) {
  if (!a.playbookPath) continue;
  if (!pbCache.has(a.playbookPath)) {
    const src = readFileSync(a.playbookPath, 'utf8');
    const pre = runPreflight(src, { maxExecutions: 20 });
    if (!pre.ok) throw new Error(`Preflight failed for ${a.playbookPath}`);
    pbCache.set(a.playbookPath, {
      source: src,
      sha: createHash('sha256').update(src).digest('hex'),
      key: pre.playbook!.key,
    });
  }
}

const pricing = loadPricingTable();
let cumulativeUsd = [...completed.values()].reduce((s, r) => s + r.usd_cost, 0);

const jobs: { key: string; task: SurveyTaskSpec; armSpec: ArmSpec; trialIndex: number }[] = [];
for (const task of suite.tasks) {
  for (let r = 0; r < repeats; r++) {
    for (const armSpec of arms) {
      const key = `${task.task_id}::${armSpec.id}::${modelId}::r${r}`;
      if (!completed.has(key)) jobs.push({ key, task, armSpec, trialIndex: r });
    }
  }
}

console.log(`Survey batch ${runId}: ${jobs.length} pending / ${suite.tasks.length * arms.length * repeats} total (spent=$${cumulativeUsd.toFixed(4)}/$${maxGlobalUsd.toFixed(2)})`);

let cursor = 0;
const worker = async () => {
  for (;;) {
    if (cumulativeUsd >= maxGlobalUsd) return;
    const idx = cursor++;
    if (idx >= jobs.length) return;
    const job = jobs[idx];
    const trialId = `${job.task.task_id}__${job.armSpec.id}__r${job.trialIndex}`;
    const bundleDir = join(outDir, 'trials', trialId);
    const pb = job.armSpec.playbookPath ? pbCache.get(job.armSpec.playbookPath) : undefined;
    const trialCap = Math.min(trialMaxUsd, Math.max(0.05, maxGlobalUsd - cumulativeUsd));

    const sandbox = createSandbox({
      sourceRepoPath: job.task.repo_path,
      baseCommitSha: job.task.base_commit_sha,
      slug: `${job.task.task_id}-${job.armSpec.id}-r${job.trialIndex}`.replace(/[^a-z0-9-]/gi, '-').toLowerCase(),
      ticketMd: job.task.ticket_md,
    });
    const budget = new BudgetEnforcer(
      {
        max_cost_usd: trialCap,
        max_total_tokens: maxTokens,
        max_wall_clock_ms: maxWallMs,
        max_executions: 30,
        max_step_repeats: 12,
        max_live_sessions: 6,
      },
      pricing,
    );

    try {
      const run = await runLiveArm({
        trialId,
        arm: job.armSpec.arm,
        provider: {
          providerId,
          modelId,
          baseUrl,
          apiKeyEnv: 'DEEPINFRA_API_KEY',
          ...(apiKey ? { apiKey } : {}),
          ...(contextWindow ? { contextWindow } : {}),
          ...(maxOutputTokens ? { maxTokens: maxOutputTokens } : {}),
          ...(temperature !== undefined ? { temperature } : {}),
          ...(stepProviders ? { stepProviders } : {}),
        },
        budget,
        worktreeDir: sandbox.worktreeDir,
        repoDir: sandbox.repoDir,
        artifactsDir: sandbox.artifactsDir,
        historyDir: sandbox.historyDir,
        sessionsDir: join(sandbox.taskDir, 'sessions'),
        taskDir: sandbox.taskDir,
        slug: sandbox.slug,
        ticketPath: sandbox.ticketPath,
        askUserPolicy: 'disable',
        playbookSource: pb?.source,
      });

      // For FAM survey playbooks, prefer `review.md` or `survey-draft.md` or `review-stopping-report.md` if present
      let reportMd = run.deliverableMd;
      if (job.armSpec.arm === 'fam_playbook') {
        const preferred = ['review.md', 'survey-draft.md', 'review-stopping-report.md', 'synthesis.md'];
        for (const role of preferred) {
          for (let i = run.stateJson.executions.length - 1; i >= 0; i--) {
            const match = run.stateJson.executions[i].receipt?.find((o) => o.role === role);
            if (match && existsSync(match.path)) {
              reportMd = readFileSync(match.path, 'utf8');
              break;
            }
          }
          if (reportMd && reportMd !== run.deliverableMd) break;
        }
      }

      const grade: SurveyGradeResult = gradeSurveyReport(job.task, reportMd);
      const usageBundle = budget.toUsageBundle();
      const gitState = captureGitState(sandbox.worktreeDir, sandbox.baseSha);

      const manifest: TrialManifest = {
        schema_version: '1.0',
        run_id: runId,
        trial_id: trialId,
        task_id: job.task.task_id,
        arm: job.armSpec.arm,
        execution_tier: 'tier_b1_pi_durable',
        target_repo: { id: 'v1-survey-corpus', base_commit_sha: sandbox.baseSha },
        ...(pb && job.armSpec.playbookPath
          ? { playbook: { key: pb.key, path: job.armSpec.playbookPath, sha256: pb.sha, trace_clean: true } }
          : {}),
        model: { provider: 'deepinfra', model_id: modelId, base_url: DEEPINFRA_BASE_URL },
        budgets: budget.limits,
        ask_user_policy: 'disable',
        runtime: { node_version: process.version, pricing_table_version: pricing.pricing_table_version },
        seed: job.trialIndex,
        started_at_iso: new Date().toISOString(),
        ended_at_iso: new Date().toISOString(),
      };

      writeTrialBundle({
        bundleDir,
        manifest,
        outcome: run.outcome,
        timeline: run.timeline,
        usage: usageBundle,
        state: run.stateJson,
        trace: run.trace,
        playbookSource: pb?.source,
        artifactsDir: sandbox.artifactsDir,
        git: { baseSha: sandbox.baseSha, patchDiff: gitState.patchDiff, statusText: gitState.statusText },
        sessionTranscripts: run.sessionTranscripts,
      });
      writeFileSync(join(bundleDir, 'grade.json'), JSON.stringify(grade, null, 2) + '\n', 'utf8');

      let fanoutFamilies: number | undefined;
      if (job.armSpec.arm === 'fam_playbook' && pb) {
        const parsedPb = parsePlaybookMd(pb.source).playbook;
        if (parsedPb) {
          const td = computeTraceDiagnostics({
            playbook: parsedPb,
            stateJson: run.stateJson,
            trace: run.trace,
            usage: usageBundle,
            outcome: run.outcome,
          });
          fanoutFamilies = td.fanout_families.length;
          writeFileSync(join(bundleDir, 'trace-diagnostics.json'), JSON.stringify(td, null, 2) + '\n', 'utf8');
        }
      }

      const row: SurveyLedgerRow = {
        key: job.key,
        task_id: job.task.task_id,
        arm_id: job.armSpec.id,
        arm: job.armSpec.arm,
        trial_index: job.trialIndex,
        termination_reason: run.outcome.termination_reason,
        resolved: grade.resolved,
        quality_score: grade.quality_score,
        gold_recall: grade.gold_recall,
        wave23_recall: grade.wave23_recall,
        fact_coverage: grade.fact_coverage,
        citation_precision: grade.citation_precision,
        hallucinated_count: grade.hallucinated_ids.length,
        distractor_fp_count: grade.distractor_fps.length,
        usd_cost: usageBundle.totals.usd_cost,
        total_tokens: usageBundle.totals.total_tokens,
        duration_ms: run.outcome.duration_ms,
        execution_count: run.outcome.execution_count,
        ...(fanoutFamilies !== undefined ? { fanout_families: fanoutFamilies } : {}),
      };
      cumulativeUsd += row.usd_cost;
      completed.set(row.key, row);
      appendFileSync(ledgerPath, JSON.stringify(row) + '\n', 'utf8');
      console.log(
        `[done] ${trialId} | resolved=${row.resolved} | Q=${row.quality_score.toFixed(3)} | w23=${row.wave23_recall.toFixed(2)} | execs=${row.execution_count} | cost=$${row.usd_cost.toFixed(4)} | spent=$${cumulativeUsd.toFixed(4)}`,
      );
    } catch (err) {
      console.error(`[error] ${trialId}:`, err instanceof Error ? err.message : String(err));
    } finally {
      cleanupSandbox(sandbox);
    }
  }
};

await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, jobs.length)) }, () => worker()));

// Render quality-first survey summary
const rows = [...completed.values()];
const byArm = new Map<string, SurveyLedgerRow[]>();
for (const r of rows) {
  const list = byArm.get(r.arm_id) ?? [];
  list.push(r);
  byArm.set(r.arm_id, list);
}

const lines = [
  `# Survey Batch Summary — \`${runId}\``,
  '',
  `- **Suite:** \`${suite.suite_id}\` | **Model:** \`${modelId}\` | **Trials:** ${rows.length} | **Total Spend:** \$${cumulativeUsd.toFixed(4)} / \$${maxGlobalUsd.toFixed(2)}`,
  '',
  '| Arm | Trials | Mean Q | `pass@1` | `pass^k` | Gold Recall | Wave 2–3 Recall | Fact Cov | Prec | Halluc | Mean Cost | Mean Time |',
  '| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
];

const qByArmTask = new Map<string, Map<string, number>>();
const statsList: { id: string; arm: ArmId; meanQ: number; row: string }[] = [];

for (const [armId, armRows] of byArm) {
  const byTask = new Map<string, { passes: number; trials: number; qSum: number }>();
  for (const r of armRows) {
    const e = byTask.get(r.task_id) ?? { passes: 0, trials: 0, qSum: 0 };
    e.trials += 1;
    if (r.resolved) e.passes += 1;
    e.qSum += r.quality_score;
    byTask.set(r.task_id, e);
  }
  const avg = (fn: (r: SurveyLedgerRow) => number) => armRows.reduce((s, r) => s + fn(r), 0) / Math.max(1, armRows.length);
  const meanQ = avg((r) => r.quality_score);
  const p1 = passAt1([...byTask.values()]);
  const pk = passPowM([...byTask.values()], repeats);
  const hall = armRows.reduce((s, r) => s + r.hallucinated_count, 0);
  const rowStr = `| \`${armId}\` | ${armRows.length} | ${meanQ.toFixed(3)} | ${(p1 * 100).toFixed(1)}% | ${(pk * 100).toFixed(1)}% | ${(avg((r) => r.gold_recall) * 100).toFixed(1)}% | ${(avg((r) => r.wave23_recall) * 100).toFixed(1)}% | ${(avg((r) => r.fact_coverage) * 100).toFixed(1)}% | ${(avg((r) => r.citation_precision) * 100).toFixed(1)}% | ${hall} | \$${avg((r) => r.usd_cost).toFixed(4)} | ${(avg((r) => r.duration_ms) / 1000).toFixed(1)}s |`;
  statsList.push({ id: armId, arm: armRows[0].arm, meanQ, row: rowStr });

  const qMap = new Map<string, number>();
  for (const [tid, v] of byTask) qMap.set(tid, v.qSum / v.trials);
  qByArmTask.set(armId, qMap);
}

for (const s of statsList.sort((a, b) => b.meanQ - a.meanQ)) lines.push(s.row);

// Paired contrasts on Mean Q
const famIds = statsList.filter((s) => s.arm === 'fam_playbook').map((s) => s.id);
const baseIds = statsList.filter((s) => s.arm !== 'fam_playbook').map((s) => s.id);
const contrasts: { t: string; b: string; cmp: ReturnType<typeof pairedComparison> }[] = [];
for (const t of famIds) {
  for (const b of baseIds) {
    const tm = qByArmTask.get(t)!;
    const bm = qByArmTask.get(b)!;
    const shared = [...tm.keys()].filter((k) => bm.has(k)).sort();
    if (shared.length === 0) continue;
    contrasts.push({ t, b, cmp: pairedComparison(shared.map((k) => tm.get(k)!), shared.map((k) => bm.get(k)!)) });
  }
}
if (contrasts.length > 0) {
  const holm = holmBonferroni(contrasts.map((c) => c.cmp.pValue));
  lines.push('', '## Paired Contrasts on Mean Quality Score `Q`', '', '| Contrast | Delta Q | 95% CI | Perm `p` | Holm `p` |', '| :--- | ---: | :--- | ---: | ---: |');
  contrasts.forEach((c, i) => {
    lines.push(`| \`${c.t}\` vs \`${c.b}\` | ${(c.cmp.delta >= 0 ? '+' : '') + c.cmp.delta.toFixed(3)} | [${c.cmp.ciLow.toFixed(3)}, ${c.cmp.ciHigh.toFixed(3)}] | ${c.cmp.pValue.toFixed(4)} | ${holm[i].toFixed(4)} |`);
  });
}

const md = lines.join('\n') + '\n';
writeFileSync(join(outDir, 'summary.md'), md, 'utf8');
console.log('\n' + md);
