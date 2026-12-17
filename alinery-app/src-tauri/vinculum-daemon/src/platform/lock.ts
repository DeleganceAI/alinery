// The lock is `flock(2)` through bun:ffi, ported from alinery-core/src/lockfile.rs. Windows has no
// `flock`: the whole 1-byte range at offset 0 is locked with `LockFileEx`, exactly as
// `lockfile.rs` does there, and it is mandatory rather than advisory — which is also what the
// shared probe `isLockedByOther` competes with. Lock markers are 0-byte files, never unlinked.
import { dlopen, FFIType, type Pointer, ptr, read } from "bun:ffi";
import { closeSync, constants, fstatSync, openSync, statSync } from "node:fs";
import { join } from "node:path";

const win32 = process.platform === "win32";
const darwin = process.platform === "darwin";

const LOCK_SH = 1;
const LOCK_EX = 2;
const LOCK_NB = 4;
const LOCK_UN = 8;
/** EWOULDBLOCK, which equals EAGAIN on both: 35 on macOS, 11 on Linux. */
const EWOULDBLOCK = darwin ? 35 : 11;
const ERRNO_FN = darwin ? "__error" : "__errno_location";

// One library per platform: the module never opens one the host does not have.
const libc = win32
  ? null
  : dlopen(darwin ? "libSystem.B.dylib" : "libc.so.6", {
      flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
      [ERRNO_FN]: { args: [], returns: FFIType.ptr },
    });
const kernel32 = win32
  ? dlopen("kernel32.dll", {
      CreateFileW: { args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr], returns: FFIType.ptr },
      LockFileEx: { args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.ptr], returns: FFIType.i32 },
      UnlockFileEx: { args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.u32, FFIType.ptr], returns: FFIType.i32 },
      GetFileInformationByHandle: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
      CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
      GetLastError: { args: [], returns: FFIType.u32 },
    })
  : null;

// bun:ffi cannot capture errno, so nothing may run between the failed flock and this read.
function flockErrno(fd: number, op: number): number {
  if (libc!.symbols.flock(fd, op) === 0) return 0;
  return read.i32(libc!.symbols[ERRNO_FN]() as Pointer, 0);
}

const GENERIC_READ_WRITE = 0x80000000 | 0x40000000;
const FILE_SHARE_ALL = 1 | 2 | 4;
const OPEN_ALWAYS = 4;
const FILE_ATTRIBUTE_NORMAL = 0x80;
const LOCKFILE_FAIL_IMMEDIATELY = 1;
const LOCKFILE_EXCLUSIVE_LOCK = 2;
/** ERROR_LOCK_VIOLATION: another handle already holds the range. */
const ERROR_LOCK_VIOLATION = 33;

/** Open the marker (creating it if needed) with every share mode, so a peer may open it too. */
function winOpen(path: string): number {
  const name = Buffer.from(`${path}\0`, "utf16le");
  const handle = kernel32!.symbols.CreateFileW(ptr(name), GENERIC_READ_WRITE, FILE_SHARE_ALL, null, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, null) as number | bigint;
  // bun:ffi hands back a small handle as a number and INVALID_HANDLE_VALUE (all ones) as a bigint.
  if (typeof handle === "bigint" || handle <= 0) throw new Error(`CreateFileW ${path}: error ${kernel32!.symbols.GetLastError()}`);
  return handle;
}

function winClose(handle: number): void {
  kernel32!.symbols.CloseHandle(handle);
}

/** 0 when the range was locked, otherwise the Win32 error. The OVERLAPPED is all zero: offset 0. */
function winLock(handle: number, exclusive: boolean): number {
  const overlapped = new Uint8Array(32);
  const flags = LOCKFILE_FAIL_IMMEDIATELY | (exclusive ? LOCKFILE_EXCLUSIVE_LOCK : 0);
  if (kernel32!.symbols.LockFileEx(handle, flags, 0, 1, 0, ptr(overlapped)) !== 0) return 0;
  return kernel32!.symbols.GetLastError();
}

function winUnlock(handle: number): void {
  kernel32!.symbols.UnlockFileEx(handle, 0, 1, 0, ptr(new Uint8Array(32)));
}

/** Volume serial and file index: Windows' stable name for a file, the counterpart of dev/ino. */
function winIdentity(handle: number): string | null {
  const info = new Uint8Array(52); // BY_HANDLE_FILE_INFORMATION
  if (kernel32!.symbols.GetFileInformationByHandle(handle, ptr(info)) === 0) return null;
  const view = new DataView(info.buffer);
  return `${view.getUint32(28, true)}:${view.getUint32(44, true)}:${view.getUint32(48, true)}`;
}

function winIdentityOfPath(path: string): string | null {
  let handle: number;
  try {
    handle = winOpen(path);
  } catch {
    return null;
  }
  try {
    return winIdentity(handle);
  } finally {
    winClose(handle);
  }
}

export class DomainError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class LockHandle {
  /** The open descriptor on unix, the `CreateFileW` handle on Windows. */
  constructor(readonly fd: number) {}
  release() {
    if (win32) {
      winUnlock(this.fd);
      winClose(this.fd);
      return;
    }
    libc!.symbols.flock(this.fd, LOCK_UN);
    closeSync(this.fd);
  }
}

/**
 * lockfile.rs try_lock_exclusive. Never flock without LOCK_NB: it would block the event loop.
 * `afterOpen` runs between the open and the flock, so a test can replace the file there.
 */
export function tryLockExclusive(path: string, afterOpen?: () => void): LockHandle | null {
  for (let attempt = 0; attempt < 5; attempt++) {
    if (win32) {
      const handle = winOpen(path);
      afterOpen?.();
      const error = winLock(handle, true);
      if (error !== 0) {
        winClose(handle);
        if (error === ERROR_LOCK_VIOLATION) return null;
        throw new Error(`LockFileEx ${path}: error ${error}`);
      }
      // The lock is held on the file, not the path: if the marker was replaced between open and
      // lock, the one we locked is not the one on disk, so take the new one.
      const held = winIdentity(handle);
      if (held !== null && held === winIdentityOfPath(path)) return new LockHandle(handle);
      winClose(handle);
      continue;
    }
    const fd = openSync(path, constants.O_RDWR | constants.O_CREAT, 0o600);
    afterOpen?.();
    const err = flockErrno(fd, LOCK_EX | LOCK_NB);
    if (err !== 0) {
      closeSync(fd);
      if (err === EWOULDBLOCK) return null;
      throw new Error(`flock ${path}: errno ${err}`);
    }
    // flock is per inode: if the file was replaced between open and flock, lock the new one.
    const held = fstatSync(fd);
    const now = statSync(path, { throwIfNoEntry: false });
    if (now && now.dev === held.dev && now.ino === held.ino) return new LockHandle(fd);
    closeSync(fd);
  }
  throw new Error(`lock file kept being replaced underneath: ${path}`);
}

/**
 * lockfile.rs is_locked_by_other: is `path` held exclusively by someone else? A shared probe, so it
 * never competes with an owner's claim. A path that cannot be opened is not held.
 */
export function isLockedByOther(path: string): boolean {
  if (win32) {
    let handle: number;
    try {
      handle = winOpen(path);
    } catch {
      return false;
    }
    try {
      const error = winLock(handle, false);
      if (error !== 0) return error === ERROR_LOCK_VIOLATION;
      winUnlock(handle);
      return false;
    } finally {
      winClose(handle);
    }
  }
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDWR | constants.O_CREAT, 0o600);
  } catch {
    return false;
  }
  try {
    const err = flockErrno(fd, LOCK_SH | LOCK_NB);
    if (err !== 0) return err === EWOULDBLOCK;
    libc.symbols.flock(fd, LOCK_UN);
    return false;
  } finally {
    closeSync(fd);
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Retry tryLockExclusive with a 10, 20, 40 ms (cap 100 ms) timer backoff until `waitMs` has passed; 0 tries once. */
export async function waitForLock(path: string, waitMs: number): Promise<LockHandle | null> {
  const end = Date.now() + waitMs;
  let delay = 10;
  for (;;) {
    const lock = tryLockExclusive(path);
    if (lock) return lock;
    const left = end - Date.now();
    if (left <= 0) return null;
    await sleep(Math.min(delay, left));
    delay = Math.min(delay * 2, 100);
  }
}

export const taskMutationLockPath = (repo: string) => join(repo, ".alinery", ".task-mutation.lock");

/** lockfile.rs TASK_MUTATION_CONTENTION_WAIT. */
export const TASK_MUTATION_WAIT_MS = 2_000;

const queues = new Map<string, Promise<unknown>>(); // per repo: serializes callers in this process

/**
 * with_task_mutation_lock: a process queue, then the flock on `.alinery/.task-mutation.lock`.
 * `fn` does no client I/O while the flock is held, so a slow client cannot hold the repo lock. It may
 * return a promise only to await a durable write's sync (writeDurable), which the disk bounds. The
 * deadline starts at enqueue, so N callers behind a long hold all fail `repo_busy` together.
 */
export function withTaskMutation<T>(repo: string, op: string, fn: () => T | Promise<T>): Promise<T> {
  const prev = queues.get(repo) ?? Promise.resolve();
  const deadline = Date.now() + TASK_MUTATION_WAIT_MS;
  const run = prev
    .catch(() => {})
    .then(async () => {
      const lock = await waitForLock(taskMutationLockPath(repo), Math.max(0, deadline - Date.now()));
      if (!lock) throw new DomainError("repo_busy", `task mutation busy during ${op}`);
      try {
        return await fn();
      } finally {
        lock.release();
      }
    });
  queues.set(repo, run);
  return run;
}
