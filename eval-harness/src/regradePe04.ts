#!/usr/bin/env node
/**
 * Deterministic $0 re-grader for `pe-04-state-export-and-provenance-slice` trials
 * whose original grading ran before the escaped-slash regex fix in `pe-04.patch`.
 *
 * Reads each trial's saved `git/final.patch`, re-runs `gradeCodingSubmission` against
 * the current `suite.json` + fixed `pe-04.patch`, updates `grade.json`, rewrites
 * `batch-state.jsonl`, and regenerates `summary.json` + `summary.md`.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import {
  buildBatchSummary,
  renderBatchSummaryMarkdown,
  type BatchLedgerRow,
  type SuiteFile,
} from './batch.ts';
import { gradeCodingSubmission } from './graders/codingGrader.ts';
import { createCanonicalCodingSubmission } from './graders/sanitizer.ts';

const args = process.argv.slice(2);
const outDirArg = args[0];
const suiteArg = args[1] ?? 'eval-harness/benchmarks/v2-hard-coding/generated/suite.json';
const taskFilter = args[2] ?? 'pe-04-state-export-and-provenance-slice';

if (!outDirArg) {
  console.error('Usage: node eval-harness/src/regradePe04.ts <results-dir> [suite.json] [task-id]');
  process.exit(1);
}

const outDir = resolve(outDirArg);
const suite = JSON.parse(readFileSync(resolve(suiteArg), 'utf8')) as SuiteFile;
const task = suite.tasks.find((t) => t.task_id === taskFilter);
if (!task) {
  throw new Error(`Task ${taskFilter} not found in ${suiteArg}`);
}

const ledgerPath = join(outDir, 'batch-state.jsonl');
const rows: BatchLedgerRow[] = readFileSync(ledgerPath, 'utf8')
  .split('\n')
  .filter((l) => l.trim().length > 0)
  .map((l) => JSON.parse(l) as BatchLedgerRow);

let regraded = 0;
let flippedToPass = 0;
let flippedToFail = 0;

for (const row of rows) {
  if (row.task_id !== taskFilter) continue;
  const bundleDir = resolve(row.bundle_dir);
  const patchPath = join(bundleDir, 'git', 'final.patch');
  const statusPath = join(bundleDir, 'git', 'status.txt');
  const patchDiff = existsSync(patchPath) ? readFileSync(patchPath, 'utf8') : '';
  const statusText = existsSync(statusPath) ? readFileSync(statusPath, 'utf8') : '';

  const modifiedFiles: string[] = [];
  const untrackedFiles: string[] = [];
  for (const line of statusText.split('\n')) {
    if (!line.trim()) continue;
    if (line.startsWith('?? ')) untrackedFiles.push(line.slice(3).trim());
    else modifiedFiles.push(line.slice(3).trim());
  }

  const submission = createCanonicalCodingSubmission({
    submissionId: row.trial_id,
    patchDiff,
    deliverableMd: '',
    modifiedFiles,
    untrackedFiles,
  });

  const prevResolved = row.resolved;
  const grade = gradeCodingSubmission(task, submission);
  writeFileSync(join(bundleDir, 'grade.json'), JSON.stringify(grade, null, 2) + '\n', 'utf8');

  row.resolved = grade.resolved;
  row.f2p_fraction = grade.f2p_fraction;
  row.p2p_passed = grade.p2p_passed;
  row.test_tampering = grade.test_tampering;
  row.worktree_hygiene = grade.worktree_hygiene;
  row.cfr_code = grade.cfr_code;
  regraded += 1;
  if (!prevResolved && row.resolved) flippedToPass += 1;
  if (prevResolved && !row.resolved) flippedToFail += 1;
  console.log(
    `[regrade] ${row.trial_id}: ${prevResolved ? 'PASS' : 'FAIL'} -> ${row.resolved ? 'PASS' : 'FAIL'} (f2p=${grade.f2p_passed}/${grade.f2p_total})`,
  );
}

// Atomically rewrite ledger and regenerate summary.json + summary.md
writeFileSync(ledgerPath, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');

const prevSummaryPath = join(outDir, 'summary.json');
const prevSummary = existsSync(prevSummaryPath) ? JSON.parse(readFileSync(prevSummaryPath, 'utf8')) : null;
const repeats = Math.max(1, ...rows.map((r) => r.trial_index + 1));
const armIds = new Set(rows.map((r) => r.arm_id));
const summary = buildBatchSummary({
  runId: prevSummary?.run_id ?? outDir.split('/').pop() ?? 'regraded',
  suiteId: prevSummary?.suite_id ?? suite.suite_id,
  modelId: prevSummary?.model_id ?? rows[0]?.model_id ?? 'unknown',
  totalPlanned: prevSummary?.total_trials_planned ?? suite.tasks.length * armIds.size * repeats,
  maxGlobalUsd: prevSummary?.max_global_usd ?? 20,
  stoppedByGlobalBudget: prevSummary?.stopped_by_global_budget ?? false,
  rows,
  repeats,
});
writeFileSync(join(outDir, 'summary.json'), JSON.stringify(summary, null, 2) + '\n', 'utf8');
writeFileSync(join(outDir, 'summary.md'), renderBatchSummaryMarkdown(summary), 'utf8');

console.log(
  `\nDone: regraded ${regraded} ${taskFilter} trials (${flippedToPass} flipped FAIL->PASS, ${flippedToFail} flipped PASS->FAIL).`,
);
