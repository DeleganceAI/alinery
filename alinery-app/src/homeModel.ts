import { isLive, isWaiting, isWorking, needsNudge, type Observations } from "./rolloutModel";
import { classifySessionNotice, isSessionNoticeSuppressed, observationDisplayKind, sessionListItemKey } from "./sessionAttention";
import type { RepoBoard } from "./sync/board";
import type { ArtifactListItem, BoardTask, ChatThread, ExecutionRecord, SessionListItem, TaskExecutionState } from "./types";
import { type DocumentPin, documentKey } from "./views/documentPins";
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

/** `at` is when the file last changed. `task` is missing when the task is gone from the board. */
export type HomeDocument = {
  key: string;
  repo: string;
  slug: string;
  name: string;
  taskName: string;
  task?: BoardTask;
  at: number | null;
  pinned: boolean;
  state: "ready" | "loading" | "unavailable";
};

/** `tasks` are Home's, `known` also has the archived ones, whose pins stay. `held` has only the tasks whose files have been read. */
export function homeDocuments(
  tasks: readonly BoardTask[],
  known: readonly BoardTask[],
  readable: ReadonlySet<string>,
  held: readonly { repo: string; slug: string; items: readonly ArtifactListItem[] }[],
  pins: readonly DocumentPin[],
) {
  const files = new Map(held.map(({ repo, slug, items }) => [pinIdentity({ repoKey: repo, taskSlug: slug }), items]));
  const byKey = new Map(known.map((task) => [taskKey(task), task]));
  const keys = new Set(pins.map(documentKey));
  // An unreadable project's pins are left out like the rest of its work, and Home says so once.
  const pinned = pins.flatMap((pin): HomeDocument | [] => {
    if (!readable.has(pin.repoKey)) return [];
    const task = byKey.get(pinIdentity(pin));
    const items = files.get(pinIdentity(pin));
    const at = items?.find((item) => item.name === pin.name)?.modified_at_ms ?? null;
    const state = at !== null ? "ready" : task && !items ? "loading" : "unavailable";
    return { key: documentKey(pin), repo: pin.repoKey, slug: pin.taskSlug, name: pin.name, taskName: task?.name ?? pin.taskName, task, at, pinned: true, state };
  });
  const recent = tasks
    .flatMap((task) =>
      (files.get(taskKey(task)) ?? []).flatMap(({ name, modified_at_ms: at }): HomeDocument | [] => {
        const key = documentKey({ repoKey: task.repo_path, taskSlug: task.slug, name });
        // A step's document is listed before it is written, with no time. A comments file is the agent's copy.
        if (at == null || name.endsWith(".comments.md") || keys.has(key)) return [];
        return { key, repo: task.repo_path, slug: task.slug, name, taskName: task.name, task, at, pinned: false, state: "ready" };
      }),
    )
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0) || a.key.localeCompare(b.key));
  return { pinned, recent };
}

export function recentChats(threads: readonly ChatThread[], readable: ReadonlySet<string>) {
  return threads
    .filter((thread) => readable.has(thread.repo_path) && !thread.session.archived)
    .sort((a, b) => (b.session.activity_at ?? b.session.created) - (a.session.activity_at ?? a.session.created) || a.session.id.localeCompare(b.session.id));
}
