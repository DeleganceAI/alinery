// Every daemon file write goes through here (check-daemon-fs-writes.sh). Mirrors alinery-core/src/fs_atomic.rs.
import { chmodSync, closeSync, mkdirSync, openSync, renameSync, rmSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";

let tmpSeq = 0;

/** Deterministic post-rename fault injection for real-filesystem tests; never populated from an RPC. */
export const fsTestHooks: { afterRename?: () => void } = {};

/** The atomic replacement happened, but its directory sync did not complete. Callers must not claim a definite refusal. */
export class DurableCompletionError extends Error {
  constructor() {
    super("The replacement occurred, but durable completion was not confirmed.");
    this.name = "DurableCompletionError";
  }
}

// The syncs of writeDurable run on one long-lived Worker; see fsync-worker.ts.
let worker: Worker | undefined;
let syncSeq = 0;
let syncsIssued = 0;
const waiting = new Map<number, { resolve: () => void; reject: (error: Error) => void }>();

/**
 * Where a `--compile` binary mounts the files it embedded: `/$bunfs/root/` on unix, and
 * `<drive>:\~BUN\root\` on Windows, whose `import.meta.url` spells the `~` as `%7E` and names the
 * executable rather than the entry module. Undefined in a source run.
 */
function embeddedRoot(url: string): string | undefined {
  const decoded = decodeURIComponent(url);
  if (decoded.includes("/$bunfs/root/")) return "/$bunfs/root/";
  const mounted = /^file:\/\/\/([A-Za-z]):\/~BUN\/root\//.exec(decoded);
  return mounted ? `${mounted[1]}:\\~BUN\\root\\` : undefined;
}

function syncWorker(): Worker {
  if (worker) return worker;
  // In the compiled daemon every module's import.meta.url is the entry's, so the worker (a second
  // entry point of the build, see dev-fetch-bun.sh) is addressed inside the embedded filesystem.
  const root = embeddedRoot(import.meta.url);
  const created = new Worker(root ? `${root}platform/fsync-worker.js` : new URL("./fsync-worker.ts", import.meta.url));
  created.onmessage = (event: MessageEvent<{ id: number; syncs: number; error?: string }>) => {
    const { id, syncs, error } = event.data;
    syncsIssued = syncs;
    const wait = waiting.get(id);
    waiting.delete(id);
    if (error) wait?.reject(new Error(error));
    else wait?.resolve();
  };
  created.onerror = (event) => {
    worker = undefined;
    for (const wait of waiting.values()) wait.reject(new Error(`fsync worker failed: ${event.message}`));
    waiting.clear();
  };
  created.unref(); // an idle worker must not keep the daemon alive
  worker = created;
  return created;
}

function fullSync(path: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const id = syncSeq++;
    waiting.set(id, { resolve, reject });
    syncWorker().postMessage({ id, paths: [path] });
  });
}

/** How many full syncs the worker has issued since it started (a test reads this). */
export const fullSyncsIssued = () => syncsIssued;

function writeTemp(path: string, data: string | Uint8Array, mode: number): string {
  const tmp = `${path}.tmp.${process.pid}.${process.hrtime.bigint()}.${tmpSeq++}`;
  const fd = openSync(tmp, "wx", mode);
  try {
    writeSync(fd, data);
  } finally {
    closeSync(fd);
  }
  return tmp;
}

/** fs_atomic.rs write_bytes_atomic: temp file in the same directory, then rename. */
export function writeAtomic(path: string, data: string | Uint8Array, mode = 0o644) {
  renameSync(writeTemp(path, data, mode), path);
}

/**
 * fs_atomic.rs write_bytes_durable: as writeAtomic, plus a full sync of the file before the rename
 * and of its directory after, the same order as Rust. Write and rename run here; the syncs run on the
 * fsync Worker, and the returned promise settles when both are on disk. A caller inside
 * withTaskMutation awaits it with the flock held; the wait is bounded by the disk, not by a client.
 */
export async function writeDurable(path: string, data: string | Uint8Array, mode = 0o644): Promise<void> {
  const tmp = writeTemp(path, data, mode);
  try {
    await fullSync(tmp);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
  renameSync(tmp, path);
  await fullSync(dirname(path));
}

/** A durable replacement with a final synchronous precondition after the temp fsync. The flock-owning
 * caller rechecks snapshots here; arbitrary writers still retain the unavoidable check-to-rename window. */
export async function writeDurableGuarded(path: string, data: string | Uint8Array, mode: number, beforeRename: () => void): Promise<void> {
  const tmp = writeTemp(path, data, mode);
  try {
    await fullSync(tmp);
    beforeRename();
    renameSync(tmp, path);
    try {
      fsTestHooks.afterRename?.();
      await fullSync(dirname(path));
    } catch {
      throw new DurableCompletionError();
    }
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

/** Windows has no unix modes: what may read a file comes from the ACL its directory hands it, which is this user
 * alone under the app-config dir and %TEMP%. `team-share.json` is why that is not enough to rely on: it holds a team
 * token and sits in the repository, which can be a shared folder. So every owner-only path replaces the inherited
 * ACL with a grant to this user, exactly as the mode beside it restricts the file on unix. Best effort: a volume
 * without ACLs keeps the write. */
function restrictToOwner(path: string) {
  if (process.platform !== "win32") return;
  const user = process.env.USERNAME;
  if (!user) return;
  const icacls = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "icacls.exe");
  const result = Bun.spawnSync([icacls, path, "/inheritance:r", "/grant:r", `${user}:F`], { stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  if (result.exitCode !== 0) console.error(`could not restrict ${path} to ${user}: icacls exit ${result.exitCode}`);
}

/** 0700 directory for anything secret. */
export function mkdirOwnerOnly(path: string) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  chmodSync(path, 0o700);
  restrictToOwner(path);
}

/** 0600 file, replaced atomically. */
export function writeOwnerOnly(path: string, data: string | Uint8Array) {
  writeAtomic(path, data, 0o600);
  restrictToOwner(path);
}
