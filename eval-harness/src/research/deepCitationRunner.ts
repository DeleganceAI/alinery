#!/usr/bin/env node
/**
 * Runner for Deep Track C (`v2-deep-citation-assurance`):
 * Compares Arm A (`agy_single`) vs. Arm C (`agy_swarm` = real `/swarm`) vs. Arm E (`agy_fam` = Alinery FAM on `agy`)
 * under 100% zero-leakage outcome grading (exact claim verdicts, homonym resistance, buried flaw detection,
 * and epistemic discipline) with exact token/duration capture!
 */
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DeepCitationSuiteFile, DeepCitationTaskSpec } from '../../benchmarks/v2-deep-citation-assurance/build-suite.ts';
import { gradeDeepCitationReport } from '../graders/deepCitationGrader.ts';
import { runAgyDirectArm, runAgyFamArm, type AgyArmResult } from '../harnesses/agyCliHarness.ts';
import { cleanupSandbox, createSandbox } from '../sandbox.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const args = process.argv.slice(2);
const flag = (name: string, def: string) => {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : def;
};

const model = flag('model', 'gemini-4-neon-medium');
const suitePath = resolve(flag('suite', join(REPO_ROOT, 'eval-harness/benchmarks/v2-deep-citation-assurance/generated/suite.json')));
const playbookPath = resolve(flag('playbook', join(REPO_ROOT, 'eval-harness/opt_runs/academic-survey/opt-joint/playbook.md')));
const runId = flag('run-id', `deep-c-citation-${model.replace(/[^a-z0-9-]/gi, '-')}`);
const outDir = resolve(flag('out', join(REPO_ROOT, 'eval-harness/results', runId)));
const repeats = Number(flag('repeats', '1'));
const armsList = flag('arms', 'agy_single,agy_swarm,agy_fam').split(',').map((s) => s.trim()).filter(Boolean) as Array<
  'agy_single' | 'agy_swarm' | 'agy_fam'
>;

function findDeliverable(artifactsDir: string, worktreeDir: string, fallback: string): string {
  const candidates: { path: string; mtime: number; hasJson: boolean }[] = [];
  const walk = (dir: string) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir)) {
      if (entry === 'attachments' || entry === '00-ticket.md' || entry === 'corpus') continue;
      const full = join(dir, entry);
      const st = statSync(full);
      if (st.isDirectory()) walk(full);
      else if (entry.endsWith('.md')) {
        const txt = readFileSync(full, 'utf8');
        candidates.push({ path: full, mtime: st.mtimeMs, hasJson: /"claims"\s*:/.test(txt) });
      }
    }
  };
  walk(artifactsDir);
  walk(worktreeDir);
  candidates.sort((a, b) => Number(b.hasJson) - Number(a.hasJson) || b.mtime - a.mtime);
  if (candidates.length > 0 && candidates[0].hasJson) return readFileSync(candidates[0].path, 'utf8');
  if (/"claims"\s*:/.test(fallback)) return fallback;
  if (candidates.length > 0) return readFileSync(candidates[0].path, 'utf8');
  return fallback;
}

async function main() {
  mkdirSync(outDir, { recursive: true });
  const suite = JSON.parse(readFileSync(suitePath, 'utf8')) as DeepCitationSuiteFile;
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

  const jobs: Array<{ key: string; task: DeepCitationTaskSpec; arm: 'agy_single' | 'agy_swarm' | 'agy_fam'; trialIndex: number }> = [];
  for (const task of suite.tasks) {
    for (let r = 0; r < repeats; r++) {
      for (const arm of armsList) {
        const key = `${task.task_id}::${arm}::agy/${model}::r${r}`;
        if (!completed.has(key)) jobs.push({ key, task, arm, trialIndex: r });
      }
    }
  }

  console.log(`[deep-c] ${runId} | model=agy/${model} | ${jobs.length} pending / ${suite.tasks.length * armsList.length * repeats} total`);

  for (const job of jobs) {
    const sb = createSandbox({
      sourceRepoPath: job.task.repo_path,
      baseCommitSha: job.task.base_commit_sha,
      slug: `deepc-${job.task.task_id}-${job.arm}-r${job.trialIndex}`.replace(/[^a-z0-9-]/gi, '-').toLowerCase(),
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
          maxExecutions: 22,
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
          deliverablePath: reportDest,
          timeoutSec: 540,
        });
      }

      if (res.usage.total_tokens === 0 && res.terminationReason !== 'completed') {
        console.error(`[deep-c] Aborting: zero-token error (likely 429/quota) on ${job.key}`);
        break;
      }

      const rawReport = findDeliverable(sb.artifactsDir, sb.worktreeDir, res.deliverableMd);
      const grade = gradeDeepCitationReport(job.task, rawReport);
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
        `[done] ${job.task.task_id} ${job.arm} r${job.trialIndex} | resolved=${grade.resolved} | ${grade.details} | execs=${res.executionCount} | tok=${res.usage.total_tokens} | ${Math.round(res.durationMs / 1000)}s`,
      );
    } finally {
      cleanupSandbox(sb);
    }
  }
  console.log(`[deep-c] Complete: ${runId}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
