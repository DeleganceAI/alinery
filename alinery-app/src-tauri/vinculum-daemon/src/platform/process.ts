// The one place the daemon starts child processes of its own and the one place it signals them, so
// scripts/tests/check-no-auto-session-kill.sh has a single file to trust. git has its own home (platform/git.ts).

import { join } from "node:path";

/** Why a child is being signalled. Each caller of signalChild is listed with its reason in the gate. */
export type SignalReason = "session-kill" | "mcp-restart" | "job-cancel" | "keepawake-release" | "convert-timeout";

const detachedChildren = new WeakSet<object>();

/** Bun.spawn in its own process group, so a signal aimed at the daemon's group does not reach the child.
 * Windows has no process groups, and `detached` there is DETACHED_PROCESS — no console — which is the
 * one thing a ConPTY terminal needs: a pty child keeps its console and is signalled by pid. */
export function spawnDetached<const Opts extends Bun.SpawnOptions.OptionsObject<any, any, any>>(cmd: string[], options: Opts) {
  const detached = process.platform !== "win32" || !("terminal" in options);
  const child = Bun.spawn(cmd, { ...options, detached });
  detachedChildren.add(child);
  return child;
}

/** The command line that runs this binary again with `args`: the compiled executable alone, or Bun and the entry script in development. */
export function selfCommand(...args: string[]): string[] {
  const compiled = import.meta.url.includes("/$bunfs/");
  return [process.execPath, ...(compiled ? [] : [Bun.main]), ...args];
}

/** Signal a child. A child that has already exited is not an error. */
export function signalChild(child: Bun.Subprocess, signal: NodeJS.Signals | number, _reason: SignalReason): void {
  try {
    child.kill(signal);
  } catch {
    /* already gone */
  }
}

/** Only children created here may receive group-directed signals. MCP live close and isolated-probe
 * finalization use mcp-restart: TERM the whole detached group, then KILL it after a bounded grace.
 * Leader exit says nothing about its descendants, so group liveness alone controls both signals. */
export async function signalDetachedGroup(child: Bun.Subprocess, reason: SignalReason): Promise<void> {
  if (!detachedChildren.has(child)) return;
  // Windows has no process groups and no signal to send, so the tree goes by pid instead. It cannot reach a
  // descendant whose leader has already exited: that is what a group gives unix and Windows does not have.
  if (process.platform === "win32") {
    const taskkill = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "taskkill.exe");
    await Bun.spawn([taskkill, "/F", "/T", "/PID", String(child.pid)], { stdout: "ignore", stderr: "ignore" }).exited;
    void reason;
    return;
  }
  try { process.kill(-child.pid, "SIGTERM"); } catch { return; /* the whole group is already gone */ }
  await new Promise((resolve) => setTimeout(resolve, 250));
  try { process.kill(-child.pid, "SIGKILL"); } catch { /* the group exited during the grace period */ }
  void reason;
}

/** Whether a process is running: signal 0 delivers nothing, it only asks. Another user's live process answers EPERM. */
export function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
