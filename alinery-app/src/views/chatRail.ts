import type { ChatThread, SessionObservation } from "../types";

// Known repos stay first, including empty ones, and a repo present only on a thread is still appended. Rows under a repo are the unpinned threads for that path, in useChatThreads order. Pinned threads are omitted here.
export function repoGroups(repos: string[], threads: ChatThread[]): { path: string; rows: ChatThread[] }[] {
  const order = [...repos];
  for (const thread of threads) if (!order.includes(thread.repo_path)) order.push(thread.repo_path);
  return order.map((path) => ({
    path,
    rows: threads.filter((thread) => thread.repo_path === path && thread.session.pinned !== true),
  }));
}

/** Whether archiving would stop a process. Unknown (not polled yet) counts as running, so the dialog never under-discloses. */
export function mayBeRunning(thread: ChatThread, observation: SessionObservation | undefined | null): boolean {
  const process = observation?.state?.process.state;
  if (process) return process === "alive" || process === "starting";
  return thread.session.started_at != null && thread.session.ended_at == null;
}

export function visibleThreadKeys(pinnedKeys: string[], groups: { path: string; rowKeys: string[] }[], collapsed: ReadonlySet<string>): string[] {
  const keys = [...pinnedKeys];
  for (const group of groups) {
    if (collapsed.has(group.path)) continue;
    keys.push(...group.rowKeys);
  }
  return keys;
}

export function shiftRange(visibleKeys: string[], anchorKey: string | null, key: string): string[] {
  if (anchorKey == null) return [key];
  const end = visibleKeys.indexOf(key);
  if (end < 0) return [key];
  const start = visibleKeys.indexOf(anchorKey);
  if (start < 0) return [key];
  const from = Math.min(start, end);
  const to = Math.max(start, end);
  return visibleKeys.slice(from, to + 1);
}

export function isRecoverable(thread: ChatThread, observation: SessionObservation | undefined | null): boolean {
  return thread.session.ended_at != null && !thread.session.archived && !mayBeRunning(thread, observation);
}

export function archiveFailureCopy(okLabels: string[], failedLabels: string[]): string | null {
  if (failedLabels.length === 0) return null;
  const failed = `Could not archive ${failedLabels.join(", ")}. Try those again.`;
  if (okLabels.length === 0) return failed;
  return `Archived ${okLabels.join(", ")}. ${failed}`;
}

const KEPT = " Conversations are kept and can be resumed. Worktrees are kept.";

function countSentence(n: number, repoName: string): string {
  return n === 1 ? `Archive ${n} thread in ${repoName}.` : `Archive ${n} threads in ${repoName}.`;
}

function runningSentence(running: number): string {
  if (running === 1) return " 1 still has a running Ava process, and archiving stops it.";
  if (running > 1) return ` ${running} still have a running Ava process, and archiving stops them.`;
  return "";
}

export function archiveBatchCopy(input: {
  mode: "all-in-repo" | "selection";
  repoName: string;
  threads: { label: string; repo: string; running: boolean; pinned: boolean; archived: boolean }[];
}): { title: string; body: string; accept: string } | null {
  if (input.mode === "all-in-repo") {
    if (input.threads.length === 0) return null;
    const n = input.threads.length;
    const pinned = input.threads.filter((thread) => thread.pinned).length;
    const running = input.threads.filter((thread) => thread.running).length;
    let body = countSentence(n, input.repoName);
    if (pinned === 1) body += " Includes 1 pinned thread.";
    else if (pinned > 1) body += ` Includes ${pinned} pinned threads.`;
    body += runningSentence(running);
    body += KEPT;
    return { title: "Archive all chats", body, accept: running > 0 ? "Stop and archive all" : "Archive all" };
  }
  const active = input.threads.filter((thread) => thread.archived === false);
  if (active.length === 0) return null;
  const n = active.length;
  const repos = new Set(active.map((thread) => thread.repo));
  let body = repos.size === 1 ? countSentence(n, input.repoName) : `Archive ${n} threads across ${repos.size} repositories.`;
  if (n <= 8) body += active.map((thread) => `: “${thread.label}” in ${thread.repo}`).join("; ");
  body += runningSentence(active.filter((thread) => thread.running).length);
  const archived = input.threads.filter((thread) => thread.archived === true).length;
  if (archived === 1) body += " 1 archived thread in the selection is left as it is.";
  else if (archived > 1) body += ` ${archived} archived threads in the selection are left as they are.`;
  body += KEPT;
  const running = active.some((thread) => thread.running);
  return { title: "Archive chats", body, accept: running ? "Stop and archive" : "Archive" };
}
