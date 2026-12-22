import { isLive, isWaiting, isWorking, needsNudge, type Observations } from "./rolloutModel";
import { classifySessionNotice, isSessionNoticeSuppressed, observationDisplayKind, sessionListItemKey } from "./sessionAttention";
import type { RepoBoard } from "./sync/board";
import type { BoardTask, ChatThread, ExecutionRecord, SessionListItem, TaskExecutionState } from "./types";
import { type PinnedRootPreference, pinIdentity } from "./views/taskListPins";

const taskKey = (task: BoardTask) => pinIdentity({ repoKey: task.repo_path, taskSlug: task.slug });

export function homeBoard(repos: readonly string[], board: RepoBoard, pins: readonly PinnedRootPreference[]) {
  const readable = new Set<string>();
  const unreadable: { repo: string; reason: "loading" | "not_connected" }[] = [];
  for (const repo of repos) {
    const state = board.repos[repo];
    if (state?.loaded && state.reachable && !state.stale) readable.add(repo);
    else unreadable.push({ repo, reason: state?.settled && !state.reachable ? "not_connected" : "loading" });
  }
  const tasks = board.tasks.filter((task) => readable.has(task.repo_path) && !task.archived && !task.draft);
  const roots = new Map(tasks.filter((task) => !task.parent_task).map((task) => [taskKey(task), task]));
  const pinned = pins.flatMap((pin) => roots.get(pinIdentity(pin)) ?? []);
  return { tasks, pinned, readable, unreadable };
}

// Live requests block a turn, then failures and review block progress, then follow-ups. Newest task first within each reason.
const priority = ["waiting_for_input", "waiting_for_approval", "failure", "review", "out_of_reminders", "check_in"] as const;
export type HomeReason = (typeof priority)[number];
/** One thing the person has to do. A session or step asks once, for its most urgent reason. A check-in is the whole run's. */
export type HomeAsk = { reason: HomeReason; session?: SessionListItem; execution?: ExecutionRecord };
export type HomeRun = { task: BoardTask; asks: HomeAsk[]; working: ExecutionRecord[] };

/** `items` must include archived sessions: a failed step whose session was archived is over, and only the archived row says so. */
export function homeRuns(
  tasks: readonly BoardTask[],
  stateFor: (task: BoardTask) => TaskExecutionState | undefined,
  items: readonly SessionListItem[],
  observations: Observations,
) {
  const byTask = new Map<string, Map<string, SessionListItem>>();
  for (const item of items) {
    const key = pinIdentity({ repoKey: item.repo_path, taskSlug: item.task_slug });
    const sessions = byTask.get(key) ?? new Map<string, SessionListItem>();
    sessions.set(item.id, item);
    byTask.set(key, sessions);
  }

  const needsYou: HomeRun[] = [];
  const running: HomeRun[] = [];
  for (const task of tasks) {
    const state = stateFor(task);
    const executions = Object.values(state?.executions ?? {});
    const sessions = byTask.get(taskKey(task));
    const pending: ExecutionRecord[] = [];
    for (const execution of executions) {
      for (const id of execution.previous_session_ids ?? []) sessions?.delete(id);
      if (state?.history_only || execution.lifecycle === "completed") sessions?.delete(execution.owner_session_id);
      else pending.push(execution);
    }

    const asks = new Map<string, HomeAsk>();
    const ask = (next: HomeAsk) => {
      const key = next.session?.id || next.execution?.owner_session_id || next.execution?.id || "run";
      const had = asks.get(key);
      if (!had || priority.indexOf(next.reason) < priority.indexOf(had.reason)) asks.set(key, next);
    };
    // The daemon can hit a check-in after the last step has finished. A task made without starting keeps held records that never run.
    if (state?.check_in_hit && (!executions.length || pending.some((execution) => execution.lifecycle !== "queued" || execution.start_requested))) ask({ reason: "check_in" });
    const owners = new Map(pending.map((execution) => [execution.owner_session_id, execution]));
    const byId: Observations = {};
    const blocked = new Set<string>();
    for (const item of sessions?.values() ?? []) {
      const observation = observations[sessionListItemKey(item)];
      byId[item.id] = observation;
      const notice = classifySessionNotice(item, observation);
      // Dismissing an error ends it for a session beside the run. A step's error still holds the run.
      if (notice === "failure" && !owners.has(item.id) && isSessionNoticeSuppressed({ item, notice }, observation)) continue;
      if (notice && notice !== "unread_completion") {
        ask({ reason: notice, session: item, execution: owners.get(item.id) });
        blocked.add(item.id);
      }
    }
    const working: ExecutionRecord[] = [];
    for (const execution of pending) {
      const id = execution.owner_session_id;
      const session = sessions?.get(id);
      if (session?.archived) continue;
      // An automatic step is briefly ready too, until the engine accepts it. Only an endpoint or a locked step waits for the person.
      if (isWaiting(execution) && (execution.ready?.endpoint || execution.permission.kind === "locked")) ask({ reason: "review", session, execution });
      if (execution.lifecycle === "failed" || execution.lifecycle === "launch_failed") ask({ reason: "failure", session, execution });
      const observation = byId[id];
      if (observation && observationDisplayKind(observation) === "idle" && needsNudge(execution, id))
        ask({ reason: execution.nudges_spent ? "out_of_reminders" : "waiting_for_input", session, execution });
      if (!blocked.has(id) && isWorking(execution, byId)) working.push(execution);
    }
    const row = { task, asks: [...asks.values()].sort((a, b) => priority.indexOf(a.reason) - priority.indexOf(b.reason)), working };
    // Between turns and between steps nothing is working, but an unpaused run still moves by itself. A held step does not.
    const moving = !state?.paused && pending.some((execution) => isLive(execution) || (execution.lifecycle === "queued" && execution.start_requested));
    if (asks.size) needsYou.push(row);
    else if (working.length || moving) running.push(row);
  }
  const newest = (a: HomeRun, b: HomeRun) => (b.task.updated || b.task.created) - (a.task.updated || a.task.created);
  needsYou.sort((a, b) => priority.indexOf(a.asks[0].reason) - priority.indexOf(b.asks[0].reason) || newest(a, b));
  return { needsYou, running: running.sort(newest) };
}

export function recentChats(threads: readonly ChatThread[], readable: ReadonlySet<string>) {
  return threads
    .filter((thread) => readable.has(thread.repo_path) && !thread.session.archived)
    .sort((a, b) => (b.session.activity_at ?? b.session.created) - (a.session.activity_at ?? a.session.created) || a.session.id.localeCompare(b.session.id));
}
