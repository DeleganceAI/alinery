#!/usr/bin/env node
/**
 * Runner for `v1-architect` (Architecture Survey & Build-Brief benchmark for DreamArchitect).
 * Compares `single_agent`, `freeform_subagents`, `prompt_matched_architect` (Arm D),
 * and `fam_dream_architect` (and any optimized DreamArchitect variants) under matched parity.
 */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePlaybookMd } from '../../playbook-engine/src/playbook-md.ts';
import type { ArchitectSuiteFile, ArchitectTaskSpec } from '../benchmarks/v1-architect/build-suite.ts';
import type { ArmSpec } from './batch.ts';
import { BudgetEnforcer, loadPricingTable } from './budget.ts';
import { writeTrialBundle } from './bundle.ts';
import { gradeArchitectDeliverable, type ArchitectGradeResult } from './graders/architectGrader.ts';
import { holmBonferroni, pairedComparison, passAt1, passPowM } from './graders/stats.ts';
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

interface ArchitectLedgerRow {
  key: string;
  task_id: string;
  arm_id: string;
  arm: ArmId;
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

/** Collect all generated Markdown deliverables from artifactsDir (excluding 00-ticket.md and attachments/) */
function collectAllGeneratedMarkdown(artifactsDir: string, fallbackMd: string): string {
  const chunks: string[] = [];
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir).sort()) {
      if (entry === 'attachments' || entry === '00-ticket.md') continue;
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else if (entry.endsWith('.md')) {
        chunks.push(readFileSync(full, 'utf8'));
      }
    }
  };
  walk(artifactsDir);
  if (fallbackMd && !chunks.some((c) => c.trim() === fallbackMd.trim())) {
    chunks.push(fallbackMd);
  }
  return chunks.join('\n\n---\n\n');
}

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const flag = (name: string, def: string) => {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : def;
};

const suitePath = resolve(flag('suite', join(REPO_ROOT, 'eval-harness/benchmarks/v1-architect/generated/suite.json')));
const outDir = resolve(flag('out', join(REPO_ROOT, 'eval-harness/results/rq1-dream-architect-deepseek')));
const providerId = flag('provider', 'deepinfra');
const baseUrl = flag('base-url', DEEPINFRA_BASE_URL);
const apiKey = flag('api-key', '');
const modelId = flag('model', 'deepseek-ai/DeepSeek-V4.1-Flash');
const contextWindow = flag('context-window', '') ? Number(flag('context-window', '')) : undefined;
const maxOutputTokens = flag('max-output-tokens', '') ? Number(flag('max-output-tokens', '')) : undefined;
const temperature = flag('temperature', '') ? Number(flag('temperature', '')) : undefined;
const maxWallMs = Number(flag('max-wall-ms', '600000'));
const maxTokens = Number(flag('max-tokens', '6000000'));
const repeats = Number(flag('repeats', '2'));
const maxGlobalUsd = Number(flag('max-global-usd', '8.0'));
const trialMaxUsd = Number(flag('trial-max-usd', '0.80'));
const concurrency = Number(flag('concurrency', '4'));
const runId = flag('run-id', 'rq1-dream-architect-deepseek');

const suite = JSON.parse(readFileSync(suitePath, 'utf8')) as ArchitectSuiteFile;
const dreamArchPb = join(REPO_ROOT, 'eval-harness/playbooks/dream-architect/playbook.md');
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
      { id: 'prompt_matched_architect', arm: 'prompt_matched', playbookPath: dreamArchPb },
      { id: 'fam_dream_architect', arm: 'fam_playbook', playbookPath: dreamArchPb },
    ];

mkdirSync(outDir, { recursive: true });
const ledgerPath = join(outDir, 'batch-state.jsonl');
const completed = new Map<string, ArchitectLedgerRow>();
if (existsSync(ledgerPath)) {
  for (const line of readFileSync(ledgerPath, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as ArchitectLedgerRow;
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

const jobs: { key: string; task: ArchitectTaskSpec; armSpec: ArmSpec; trialIndex: number }[] = [];
for (const task of suite.tasks) {
  for (let r = 0; r < repeats; r++) {
    for (const armSpec of arms) {
      const key = `${task.task_id}::${armSpec.id}::${modelId}::r${r}`;
      if (!completed.has(key)) jobs.push({ key, task, armSpec, trialIndex: r });
    }
  }
}

console.log(
  `Architect batch ${runId}: ${jobs.length} pending / ${suite.tasks.length * arms.length * repeats} total (spent=$${cumulativeUsd.toFixed(4)}/$${maxGlobalUsd.toFixed(2)})`,
);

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
      attachmentsDir: job.task.attachments_dir,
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

      const fullDeliverable = collectAllGeneratedMarkdown(sandbox.artifactsDir, run.deliverableMd);
      const grade: ArchitectGradeResult = gradeArchitectDeliverable(job.task, fullDeliverable);
      const usageBundle = budget.toUsageBundle();
      const gitState = captureGitState(sandbox.worktreeDir, sandbox.baseSha);

      const manifest: TrialManifest = {
        schema_version: '1.0',
        run_id: runId,
        trial_id: trialId,
        task_id: job.task.task_id,
        arm: job.armSpec.arm,
        execution_tier: 'tier_b1_pi_durable',
        target_repo: { id: job.task.task_id, base_commit_sha: sandbox.baseSha },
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
          writeFileSync(join(bundleDir, 'trace-diagnostics.json'), JSON.stringify(td, null, 2) + '\n', 'utf8');
        }
      }

      const row: ArchitectLedgerRow = {
        key: job.key,
        task_id: job.task.task_id,
        arm_id: job.armSpec.id,
        arm: job.armSpec.arm,
        trial_index: job.trialIndex,
        termination_reason: run.outcome.termination_reason,
        resolved: grade.resolved,
        arch_q: grade.arch_q,
        evidence_coverage: grade.evidence_coverage,
        codebase_binding: grade.codebase_binding,
        constraint_compliance: grade.constraint_compliance,
        multi_option_coverage: grade.multi_option_coverage,
        unread_honesty: grade.unread_honesty,
        rubric_and_diagrams: grade.rubric_and_diagrams,
        build_brief_actionability: grade.build_brief_actionability,
        clear_favor: grade.clear_favor,
        usd_cost: usageBundle.totals.usd_cost,
        total_tokens: usageBundle.totals.total_tokens,
        duration_ms: run.outcome.duration_ms,
        execution_count: run.outcome.execution_count,
      };
      cumulativeUsd += row.usd_cost;
      completed.set(row.key, row);
      appendFileSync(ledgerPath, JSON.stringify(row) + '\n', 'utf8');
      console.log(
        `[done] ${trialId} | resolved=${row.resolved} | ArchQ=${row.arch_q.toFixed(3)} | ${grade.details} | execs=${row.execution_count} | cost=$${row.usd_cost.toFixed(4)} | spent=$${cumulativeUsd.toFixed(4)}`,
      );
    } catch (err) {
      console.error(`[error] ${trialId}:`, err instanceof Error ? err.message : String(err));
    } finally {
      cleanupSandbox(sandbox);
    }
  }
};

await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, jobs.length)) }, () => worker()));

const rows = [...completed.values()];
const byArm = new Map<string, ArchitectLedgerRow[]>();
for (const r of rows) {
  const list = byArm.get(r.arm_id) ?? [];
  list.push(r);
  byArm.set(r.arm_id, list);
}

const lines = [
  `# Architect Batch Summary — \`${runId}\``,
  '',
  `- **Suite:** \`${suite.suite_id}\` | **Model:** \`${modelId}\` | **Trials:** ${rows.length} | **Total Spend:** \$${cumulativeUsd.toFixed(4)} / \$${maxGlobalUsd.toFixed(2)}`,
  '',
  '| Arm | Trials | Mean ArchQ | `pass@1` | `pass^k` | Evid | CodeBind | Constr | Opts | Unread | Rubric+Mermaid | Brief | Favor | Mean Cost | Mean Time |',
  '| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
];

const qByArmTask = new Map<string, Map<string, number>>();
const statsList: { id: string; arm: ArmId; meanQ: number; row: string }[] = [];

for (const [armId, armRows] of byArm) {
  const byTask = new Map<string, { passes: number; trials: number; qSum: number }>();
  for (const r of armRows) {
    const e = byTask.get(r.task_id) ?? { passes: 0, trials: 0, qSum: 0 };
    e.trials += 1;
    if (r.resolved) e.passes += 1;
    e.qSum += r.arch_q;
    byTask.set(r.task_id, e);
  }
  const avg = (fn: (r: ArchitectLedgerRow) => number) => armRows.reduce((s, r) => s + fn(r), 0) / Math.max(1, armRows.length);
  const meanQ = avg((r) => r.arch_q);
  const p1 = passAt1([...byTask.values()]);
  const pk = passPowM([...byTask.values()], repeats);
  const pct = (fn: (r: ArchitectLedgerRow) => number) => `${(avg(fn) * 100).toFixed(0)}%`;
  const rowStr = `| \`${armId}\` | ${armRows.length} | ${meanQ.toFixed(3)} | ${(p1 * 100).toFixed(1)}% | ${(pk * 100).toFixed(1)}% | ${pct((r) => r.evidence_coverage)} | ${pct((r) => r.codebase_binding)} | ${pct((r) => r.constraint_compliance)} | ${pct((r) => r.multi_option_coverage)} | ${pct((r) => r.unread_honesty)} | ${pct((r) => r.rubric_and_diagrams)} | ${pct((r) => r.build_brief_actionability)} | ${pct((r) => r.clear_favor)} | \$${avg((r) => r.usd_cost).toFixed(4)} | ${(avg((r) => r.duration_ms) / 1000).toFixed(1)}s |`;
  statsList.push({ id: armId, arm: armRows[0].arm, meanQ, row: rowStr });

  const qMap = new Map<string, number>();
  for (const [tid, v] of byTask) qMap.set(tid, v.qSum / v.trials);
  qByArmTask.set(armId, qMap);
}

for (const s of statsList.sort((a, b) => b.meanQ - a.meanQ)) lines.push(s.row);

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
  lines.push('', '## Paired Contrasts on Mean ArchQ', '', '| Contrast | Delta ArchQ | 95% CI | Perm `p` | Holm `p` |', '| :--- | ---: | :--- | ---: | ---: |');
  contrasts.forEach((c, i) => {
    lines.push(`| \`${c.t}\` vs \`${c.b}\` | ${(c.cmp.delta >= 0 ? '+' : '') + c.cmp.delta.toFixed(3)} | [${c.cmp.ciLow.toFixed(3)}, ${c.cmp.ciHigh.toFixed(3)}] | ${c.cmp.pValue.toFixed(4)} | ${holm[i].toFixed(4)} |`);
  });
}

const md = lines.join('\n') + '\n';
writeFileSync(join(outDir, 'summary.md'), md, 'utf8');
console.log('\n' + md);
