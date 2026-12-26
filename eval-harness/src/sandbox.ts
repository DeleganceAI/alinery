import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export interface SandboxHandle {
  rootDir: string;
  repoDir: string;
  worktreeDir: string;
  alineryDir: string;
  taskDir: string;
  artifactsDir: string;
  historyDir: string;
  appConfigDir: string;
  ticketPath: string;
  baseSha: string;
  slug: string;
}

export interface CreateSandboxOptions {
  sourceRepoPath: string;
  baseCommitSha: string;
  slug: string;
  ticketMd: string;
  attachmentsDir?: string;
  parentTempDir?: string;
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: 'true',
      GIT_CONFIG_NOSYSTEM: '1',
    },
  }).trim();
}

/**
 * Create an isolated git checkout + clean `.alinery/` task layout for one trial.
 * - Uses `git clone --no-hardlinks` from a local repo/mirror.
 * - Pins `eval-base` to `baseCommitSha` and strips `origin` to prevent accidental network/push leaks.
 * - Creates a dedicated git worktree under `.alinery/worktrees/<slug>` matching Alinery's layout.
 * - Writes an isolated `app-config/app.toml` with telemetry & keep_awake disabled.
 */
function defaultEvalTempDir(): string {
  // Prefer /dev/shm (large tmpfs on Linux) for ephemeral sandboxes to avoid exhausting root disk
  if (existsSync('/dev/shm')) return '/dev/shm/alinery-eval-tmp';
  return tmpdir();
}

export function createSandbox(opts: CreateSandboxOptions): SandboxHandle {
  const baseTemp = opts.parentTempDir ?? defaultEvalTempDir();
  mkdirSync(baseTemp, { recursive: true });
  const rootDir = mkdtempSync(join(baseTemp, `alinery-eval-${opts.slug}-`));
  const repoDir = join(rootDir, 'repo');
  const appConfigDir = join(rootDir, 'app-config');
  mkdirSync(appConfigDir, { recursive: true });

  const absSource = resolve(opts.sourceRepoPath);
  execFileSync('git', ['clone', '--no-hardlinks', '--quiet', absSource, repoDir], {
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });

  // Resolve and pin exact base commit, then strip all remotes
  const resolvedBase = git(repoDir, ['rev-parse', '--verify', `${opts.baseCommitSha}^{commit}`]);
  git(repoDir, ['checkout', '--quiet', '-B', 'eval-base', resolvedBase]);
  const remotes = git(repoDir, ['remote']);
  if (remotes) {
    for (const remote of remotes.split('\n').filter(Boolean)) {
      git(repoDir, ['remote', 'remove', remote]);
    }
  }

  // Ensure local git identity for commits / snapshots
  git(repoDir, ['config', 'user.name', 'Alinery Eval']);
  git(repoDir, ['config', 'user.email', 'eval@alinery.invalid']);

  // Strip any inherited .alinery/ from source repo
  const alineryDir = join(repoDir, '.alinery');
  if (existsSync(alineryDir)) rmSync(alineryDir, { recursive: true, force: true });
  mkdirSync(join(alineryDir, 'worktrees'), { recursive: true });

  const worktreeDir = join(alineryDir, 'worktrees', opts.slug);
  git(repoDir, ['worktree', 'add', '--quiet', '-b', opts.slug, worktreeDir, resolvedBase]);

  const taskDir = join(alineryDir, 'tasks', opts.slug);
  const artifactsDir = join(taskDir, 'artifacts');
  const historyDir = join(taskDir, 'executions');
  mkdirSync(artifactsDir, { recursive: true });
  mkdirSync(historyDir, { recursive: true });

  const ticketPath = join(artifactsDir, '00-ticket.md');
  writeFileSync(ticketPath, opts.ticketMd, 'utf8');

  if (opts.attachmentsDir && existsSync(opts.attachmentsDir)) {
    const destAttachments = join(artifactsDir, 'attachments');
    cpSync(opts.attachmentsDir, destAttachments, { recursive: true });
  }

  // Isolated minimal app.toml with telemetry and keep_awake disabled
  writeFileSync(
    join(appConfigDir, 'app.toml'),
    [
      'telemetry_enabled = false',
      'keep_awake = false',
      'custom_system_prompt = ""',
      '',
    ].join('\n'),
    'utf8',
  );

  return {
    rootDir,
    repoDir,
    worktreeDir,
    alineryDir,
    taskDir,
    artifactsDir,
    historyDir,
    appConfigDir,
    ticketPath,
    baseSha: resolvedBase,
    slug: opts.slug,
  };
}

/**
 * Snapshot the entire working tree (tracked + untracked, excluding `.alinery/`) into a git tree SHA
 * kept alive under `refName` without modifying the real git index or working tree.
 * Mirrors `vinculum-daemon/src/domain/gitActions.ts:recordWorktreeTree`.
 */
export function snapshotWorktreeTree(worktreeDir: string, refName: string): { ref: string; tree: string } {
  const tempIndex = join(worktreeDir, `.git-eval-index-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`);
  const env = {
    ...process.env,
    GIT_INDEX_FILE: tempIndex,
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
  };
  try {
    execFileSync('git', ['add', '-A', '--', '.', ':!.alinery', ':!.git-eval-index-*', ':!node_modules'], {
      cwd: worktreeDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const tree = execFileSync('git', ['write-tree'], {
      cwd: worktreeDir,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    const commit = execFileSync('git', ['commit-tree', tree, '-m', `eval snapshot ${refName}`], {
      cwd: worktreeDir,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    execFileSync('git', ['update-ref', refName, commit], {
      cwd: worktreeDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { ref: refName, tree };
  } finally {
    rmSync(tempIndex, { force: true });
  }
}

/**
 * Materialize a previously snapshotted git tree SHA (or commit SHA) into a fresh clean directory.
 * Used by isolated step-level replay (`replay.ts`).
 */
export function materializeTreeToDir(repoDir: string, treeOrCommitSha: string, destDir: string): void {
  mkdirSync(destDir, { recursive: true });
  const archive = execFileSync('git', ['archive', '--format=tar', treeOrCommitSha], {
    cwd: repoDir,
    maxBuffer: 128 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  execFileSync('tar', ['-xf', '-', '-C', destDir], {
    input: archive,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

/** Capture unified diff against `baseSha` plus untracked/modified file lists, excluding `.alinery/`. */
export function captureGitState(worktreeDir: string, baseSha: string): {
  patchDiff: string;
  statusText: string;
  untrackedFiles: string[];
  modifiedFiles: string[];
} {
  const statusText = git(worktreeDir, ['status', '--porcelain=v1', '--untracked-files=all', '--', '.', ':!.alinery', ':!node_modules']);
  const untrackedRaw = git(worktreeDir, ['ls-files', '--others', '--exclude-standard', '--', '.', ':!.alinery', ':!node_modules']);
  const untrackedFiles = untrackedRaw ? untrackedRaw.split('\n').filter(Boolean) : [];

  // Build unified patch including both tracked changes against baseSha and untracked files using a temporary index
  const tempIndex = join(worktreeDir, `.git-eval-diff-index-${process.pid}-${Date.now()}`);
  const env = { ...process.env, GIT_INDEX_FILE: tempIndex, GIT_TERMINAL_PROMPT: '0' };
  let patchDiff = '';
  let modifiedFiles: string[] = [];
  try {
    execFileSync('git', ['add', '-A', '--', '.', ':!.alinery', ':!.git-eval-*', ':!node_modules'], {
      cwd: worktreeDir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    patchDiff = execFileSync('git', ['diff', '--cached', '--binary', baseSha, '--', '.', ':!.alinery', ':!.git-eval-*', ':!node_modules'], {
      cwd: worktreeDir,
      env,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const namesRaw = execFileSync('git', ['diff', '--cached', '--name-only', baseSha, '--', '.', ':!.alinery', ':!.git-eval-*', ':!node_modules'], {
      cwd: worktreeDir,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    modifiedFiles = namesRaw ? namesRaw.split('\n').filter(Boolean) : [];
  } finally {
    rmSync(tempIndex, { force: true });
  }

  return { patchDiff, statusText, untrackedFiles, modifiedFiles };
}

/** Compute unified diff between two git tree SHAs (e.g. `preWorktree` -> `postWorktree` for a coding step). */
export function diffTrees(repoDir: string, fromTree: string, toTree: string): string {
  return execFileSync('git', ['diff', fromTree, toTree], {
    cwd: repoDir,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function cleanupSandbox(handle: SandboxHandle): void {
  rmSync(handle.rootDir, { recursive: true, force: true });
}
