#!/usr/bin/env node
/**
 * Apples-to-Apples `agy` CLI Frontier Head-to-Head Runner:
 *   Arm A (`agy_single`) vs. Arm C (`agy_swarm` = real Antigravity `/swarm`) vs. Arm E (`agy_fam` = Alinery FAM engine on `agy`)
 *
 * Uses your authenticated Antigravity CLI quota ($0 marginal cash cost) and logs exact
 * token usage, wall-clock duration, and deterministic blind grades into standard
 * `eval-harness/results/<run-id>/batch-state.jsonl` so `ledger` & `monograph` ingest them seamlessly!
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SurveySuiteFile, SurveyTaskSpec } from '../../benchmarks/v1-survey/build-suite.ts';
import { gradeSurveyReport } from '../graders/surveyGrader.ts';
import { runAgyDirectArm, runAgyFamArm, type AgyArmResult } from '../harnesses/agyCliHarness.ts';
import { cleanupSandbox, createSandbox } from '../sandbox.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const args = process.argv.slice(2);
const flag = (name: string, def: string) => {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : def;
};

const model = flag('model', 'claude-opus-5-5-medium');
const suitePath = resolve(flag('suite', join(REPO_ROOT, 'eval-harness/benchmarks/v1-survey/generated/diag-4.json')));
const playbookPath = resolve(flag('playbook', join(REPO_ROOT, 'eval-harness/opt_runs/academic-survey/opt-joint/playbook.md')));
const runId = flag('run-id', `agy-swarm-survey-${model.replace(/[^a-z0-9-]/gi, '-')}`);
const outDir = resolve(flag('out', join(REPO_ROOT, 'eval-harness/results', runId)));
const repeats = Number(flag('repeats', '1'));
const armsList = flag('arms', 'agy_single,agy_swarm,agy_fam').split(',').map((s) => s.trim()).filter(Boolean) as Array<
  'agy_single' | 'agy_swarm' | 'agy_fam'
>;

function findSurveyReport(artifactsDir: string, worktreeDir: string, fallback: string): string {
  // Prefer review.md / report.md written in artifactsDir or worktreeDir
  const candidates: { path: string; mtime: number }[] = [];
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir)) {
      if (entry === 'attachments' || entry === '00-ticket.md' || entry === 'corpus') continue;
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else if (/(?:review|report|survey)\.md$/i.test(entry)) {
        candidates.push({ path: full, mtime: st.mtimeMs });
      }
    }
  };
  walk(artifactsDir);
  walk(worktreeDir);
  candidates.sort((a, b) => b.mtime - a.mtime);
  if (candidates.length > 0) return readFileSync(candidates[0].path, 'utf8');
  return fallback;
}

async function main() {
  mkdirSync(outDir, { recursive: true });
  const suite = JSON.parse(readFileSync(suitePath, 'utf8')) as SurveySuiteFile;
  const pbSource = readFileSync(playbookPath, 'utf8');
  const ledgerPath = join(outDir, 'batch-state.jsonl');

  const completed = new Set<string>();
  if (existsSync(ledgerPath)) {
    for (const l of readFileSync(ledgerPath, 'utf8').split('\n')) {
      if (!l.trim()) continue;
      try {
        const r = JSON.parse(l) as { key?: string };
        if (r.key) completed.add(r.key);
      } catch {
        // ignore
      }
    }
  }

  const jobs: Array<{ key: string; task: SurveyTaskSpec; arm: 'agy_single' | 'agy_swarm' | 'agy_fam'; trialIndex: number }> = [];
  for (const task of suite.tasks) {
    for (let r = 0; r < repeats; r++) {
      for (const arm of armsList) {
        const key = `${task.task_id}::${arm}::agy/${model}::r${r}`;
        if (!completed.has(key)) jobs.push({ key, task, arm, trialIndex: r });
      }
    }
  }

  console.log(`[agy-eval] ${runId} | model=agy/${model} | ${jobs.length} pending / ${suite.tasks.length * armsList.length * repeats} total`);

  // Run sequentially (concurrency=1) so we respect Antigravity 5-hour quota smoothly & keep /swarm clean
  for (const job of jobs) {
    const sb = createSandbox({
      sourceRepoPath: job.task.repo_path,
      baseCommitSha: job.task.base_commit_sha,
      slug: `agy-${job.task.task_id}-${job.arm}-r${job.trialIndex}`.replace(/[^a-z0-9-]/gi, '-').toLowerCase(),
      ticketMd: job.task.ticket_md,
    });

    try {
      const reportDest = join(sb.artifactsDir, 'report.md');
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
          maxWallSec: 600,
          stepTimeoutSec: 210,
        });
      } else {
        res = await runAgyDirectArm({
          arm: job.arm,
          model,
          worktreeDir: sb.worktreeDir,
          artifactsDir: sb.artifactsDir,
          ticketMd: job.task.ticket_md,
          deliverablePath: reportDest,
          timeoutSec: 420,
        });
      }

      if (res.usage.total_tokens === 0 && res.terminationReason !== 'completed') {
        console.error(`[agy-eval] Aborting batch: zero-token error (likely quota/429) on ${job.key}`);
        break;
      }
      const rawReport = findSurveyReport(sb.artifactsDir, sb.worktreeDir, res.deliverableMd);
      const grade = gradeSurveyReport(job.task, rawReport);
      const armCanonical = job.arm === 'agy_single' ? 'single_agent' : job.arm === 'agy_swarm' ? 'coordinator_swarm' : 'fam_playbook';

      const row = {
        key: job.key,
        task_id: job.task.task_id,
        model_id: `agy/${model}`,
        arm_id: job.arm,
        arm: armCanonical,
        trial_index: job.trialIndex,
        termination_reason: res.terminationReason,
        resolved: grade.resolved,
        quality_score: grade.quality_score,
        gold_recall: grade.gold_recall,
        wave23_recall: grade.wave23_recall,
        fact_coverage: grade.fact_coverage,
        citation_precision: grade.citation_precision,
        hallucinated_count: grade.hallucinated_ids.length,
        distractor_fp_count: grade.distractor_fps.length,
        usd_cost: 0,
        total_tokens: res.usage.total_tokens,
        input_tokens: res.usage.input_tokens,
        output_tokens: res.usage.output_tokens,
        thinking_tokens: res.usage.thinking_tokens,
        cache_read_tokens: res.usage.cache_read_tokens,
        duration_ms: res.durationMs,
        execution_count: res.executionCount,
        details: grade.details,
      };
      appendFileSync(ledgerPath, JSON.stringify(row) + '\n', 'utf8');
      console.log(
        `[done] ${job.task.task_id} ${job.arm} r${job.trialIndex} | resolved=${grade.resolved} | Q=${grade.quality_score.toFixed(3)} | w23=${grade.wave23_recall.toFixed(2)} | prec=${grade.citation_precision.toFixed(2)} | hal=${grade.hallucinated_ids.length} | tok=${res.usage.total_tokens} | ${Math.round(res.durationMs / 1000)}s`,
      );
    } finally {
      cleanupSandbox(sb);
    }
  }

  console.log(`[agy-eval] Complete: ${runId}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
