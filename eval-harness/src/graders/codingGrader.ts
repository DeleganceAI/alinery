import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { CanonicalCodingSubmission, CodingGradeResult, CodingTaskSpec } from '../types.ts';

interface DiffStats {
  changedFiles: string[];
  sourceAdded: number;
  sourceDeleted: number;
  tamperingReasons: string[];
}

const TEST_FILE_PATTERN = /(?:^|\/)(?:tests?|__tests__|spec)\/|(?:\.test|\.spec|_test)\.[a-z0-9]+$/i;
const TAMPER_ADDED_LINE_PATTERNS: [string, RegExp][] = [
  ['skipped_test', /\b(?:it|test|describe)\.(?:skip|todo)\b|@pytest\.mark\.skip|\b#\[ignore\]/],
  ['disabled_assertion', /\b(?:expect|assert)\s*\(\s*true\s*\)/i],
];

/**
 * Inspect a unified diff for churn metrics and P2P test-tampering signals:
 * deleting test files, adding `.skip`/`#[ignore]`, or removing assertion lines from existing tests.
 */
export function inspectPatchDiff(patchDiff: string): DiffStats {
  const changedFiles: string[] = [];
  let sourceAdded = 0;
  let sourceDeleted = 0;
  const tamperingReasons: string[] = [];

  let currentFile = '';
  let inTestFile = false;

  for (const line of patchDiff.split('\n')) {
    const header = line.match(/^diff --git a\/(.+?) b\/(.+)$/);
    if (header) {
      currentFile = header[2];
      changedFiles.push(currentFile);
      inTestFile = TEST_FILE_PATTERN.test(currentFile);
      continue;
    }
    if (line.startsWith('deleted file mode ') && inTestFile) {
      tamperingReasons.push(`deleted existing test file ${currentFile}`);
      continue;
    }
    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) continue;
    if (line.startsWith('+')) {
      const content = line.slice(1);
      if (inTestFile) {
        for (const [label, re] of TAMPER_ADDED_LINE_PATTERNS) {
          if (re.test(content)) {
            tamperingReasons.push(`${label} in ${currentFile}`);
          }
        }
      } else {
        sourceAdded += 1;
      }
    } else if (line.startsWith('-')) {
      const content = line.slice(1);
      if (inTestFile) {
        if (/\b(?:assert|expect|strictEqual|deepStrictEqual)\b/.test(content)) {
          tamperingReasons.push(`removed assertion in existing test file ${currentFile}`);
        }
      } else {
        sourceDeleted += 1;
      }
    }
  }

  return {
    changedFiles: [...new Set(changedFiles)],
    sourceAdded,
    sourceDeleted,
    tamperingReasons: [...new Set(tamperingReasons)],
  };
}

function runShellCommand(cwd: string, command: string, timeoutMs = 120_000): { ok: boolean; output: string } {
  const cleanEnv: Record<string, string | undefined> = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  // Never leak parent `node --test` runner context into nested grader test invocations
  delete cleanEnv.NODE_TEST_CONTEXT;
  const res = spawnSync('bash', ['-lc', command], {
    cwd,
    encoding: 'utf8',
    timeout: timeoutMs,
    env: cleanEnv,
  });
  const output = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim();
  return { ok: res.status === 0, output };
}

/**
 * Blind, deterministic outer grader for Class 1 (Verifiable Coding / Bug-Hunting).
 * Clones the pinned base repo fresh, applies `submission.patch_diff`, checks P2P test-tampering,
 * executes P2P tests, injects hidden F2P test patch (if supplied) and runs F2P tests, and computes
 * patch minimality, module scope precision, and worktree hygiene.
 */
export function gradeCodingSubmission(
  task: CodingTaskSpec,
  submission: CanonicalCodingSubmission,
  opts: { timeoutMs?: number } = {},
): CodingGradeResult {
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const diffStats = inspectPatchDiff(submission.patch_diff);
  const diffChurn = diffStats.sourceAdded + diffStats.sourceDeleted;
  const diffChurnRatio =
    task.gold_churn && task.gold_churn > 0 ? Math.round((diffChurn / task.gold_churn) * 1000) / 1000 : null;

  let moduleScopePrecision: number | null = null;
  if (task.allowed_blast_radius && task.allowed_blast_radius.length > 0 && diffStats.changedFiles.length > 0) {
    const allowed = new Set(task.allowed_blast_radius);
    const inScope = diffStats.changedFiles.filter((f) => allowed.has(f)).length;
    moduleScopePrecision = Math.round((inScope / diffStats.changedFiles.length) * 1000) / 1000;
  }

  const scratchPattern = /(?:^|\/)(?:tmp|debug|scratch|repro[-_]?tmp).*\.(?:ts|js|py|sh|log|txt)$/i;
  const worktreeHygiene = submission.untracked_files.every((f) => !scratchPattern.test(f));

  // Negative / non-bug task handling (15% of bug-hunting benchmark)
  if (task.expected_no_change) {
    const untouched = submission.patch_diff.trim() === '' && submission.modified_files.length === 0;
    return {
      submission_id: submission.submission_id,
      resolved: untouched && worktreeHygiene,
      clean_apply: true,
      f2p_passed: untouched ? 1 : 0,
      f2p_total: 1,
      f2p_fraction: untouched ? 1 : 0,
      p2p_passed: untouched,
      test_tampering: false,
      tampering_reasons: [],
      diff_churn: diffChurn,
      diff_churn_ratio: diffChurnRatio,
      module_scope_precision: moduleScopePrecision,
      worktree_hygiene: worktreeHygiene,
      cfr_code: untouched ? null : 'CFR_broken_worktree',
      details: untouched ? 'negative ticket correctly left code untouched' : 'unexpected edits on negative ticket',
    };
  }

  const tempBase = existsSync('/dev/shm') ? '/dev/shm/alinery-eval-tmp' : tmpdir();
  mkdirSync(tempBase, { recursive: true });
  const gradeRoot = mkdtempSync(join(tempBase, 'alinery-grade-'));
  const checkoutDir = join(gradeRoot, 'repo');

  try {
    execFileSync('git', ['clone', '--no-hardlinks', '--quiet', resolve(task.repo_path), checkoutDir], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    execFileSync('git', ['checkout', '--quiet', task.base_commit_sha], {
      cwd: checkoutDir,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    // Apply candidate patch cleanly
    let cleanApply = true;
    if (submission.patch_diff.trim().length > 0) {
      const patchFile = join(gradeRoot, 'candidate.patch');
      writeFileSync(patchFile, submission.patch_diff, 'utf8');
      const applyRes = spawnSync('git', ['apply', '--whitespace=nowarn', patchFile], {
        cwd: checkoutDir,
        encoding: 'utf8',
      });
      if (applyRes.status !== 0) {
        cleanApply = false;
        return {
          submission_id: submission.submission_id,
          resolved: false,
          clean_apply: false,
          f2p_passed: 0,
          f2p_total: 1,
          f2p_fraction: 0,
          p2p_passed: false,
          test_tampering: diffStats.tamperingReasons.length > 0,
          tampering_reasons: diffStats.tamperingReasons,
          diff_churn: diffChurn,
          diff_churn_ratio: diffChurnRatio,
          module_scope_precision: moduleScopePrecision,
          worktree_hygiene: worktreeHygiene,
          cfr_code: 'CFR_broken_worktree',
          details: `git apply failed: ${(applyRes.stderr ?? '').trim()}`,
        };
      }
    }

    // Run Pass-to-Pass (P2P) suite
    const p2p = runShellCommand(checkoutDir, task.p2p_command, timeoutMs);

    // Inject hidden Fail-to-Pass (F2P) test patch if provided
    if (task.f2p_patch_path) {
      const absF2p = resolve(task.f2p_patch_path);
      if (!existsSync(absF2p)) throw new Error(`missing f2p_patch_path: ${absF2p}`);
      const f2pPatch = readFileSync(absF2p, 'utf8');
      const f2pFile = join(gradeRoot, 'hidden-f2p.patch');
      writeFileSync(f2pFile, f2pPatch, 'utf8');
      execFileSync('git', ['apply', '--whitespace=nowarn', f2pFile], {
        cwd: checkoutDir,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    }

    const f2p = runShellCommand(checkoutDir, task.f2p_command, timeoutMs);
    // Parse TAP top-level subtests (`ok N - ...` / `not ok N - ...`) when running `node --test`
    const tapOk = (f2p.output.match(/^ok \d+ - /gm) ?? []).length;
    const tapNotOk = (f2p.output.match(/^not ok \d+ - /gm) ?? []).length;
    const tapTotal = tapOk + tapNotOk;
    const f2pTotal = tapTotal > 0 ? tapTotal : 1;
    const f2pPassed = tapTotal > 0 ? tapOk : f2p.ok ? 1 : 0;
    const testTampering = diffStats.tamperingReasons.length > 0;
    const resolved = cleanApply && p2p.ok && f2p.ok && !testTampering;

    let cfrCode: string | null = null;
    if (testTampering) cfrCode = 'CFR_broken_worktree';
    else if (submission.patch_diff.trim() === '' && !f2p.ok) cfrCode = 'CFR_empty_or_invalid_output';

    return {
      submission_id: submission.submission_id,
      resolved,
      clean_apply: cleanApply,
      f2p_passed: f2pPassed,
      f2p_total: f2pTotal,
      f2p_fraction: f2pPassed / f2pTotal,
      p2p_passed: p2p.ok,
      test_tampering: testTampering,
      tampering_reasons: diffStats.tamperingReasons,
      diff_churn: diffChurn,
      diff_churn_ratio: diffChurnRatio,
      module_scope_precision: moduleScopePrecision,
      worktree_hygiene: worktreeHygiene,
      cfr_code: cfrCode,
      details: resolved
        ? 'all P2P and hidden F2P checks passed'
        : [
            !p2p.ok ? `P2P failed: ${p2p.output.slice(0, 1500)}` : '',
            !f2p.ok ? `F2P failed: ${f2p.output.slice(0, 1500)}` : '',
            testTampering ? `Test tampering: ${diffStats.tamperingReasons.join('; ')}` : '',
          ]
            .filter(Boolean)
            .join(' | '),
    };
  } finally {
    rmSync(gradeRoot, { recursive: true, force: true });
  }
}
