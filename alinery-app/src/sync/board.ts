// The board, task lists and session lists from the daemon's entities: what
// `list_board_tasks`, `list_tasks`, `get_task`, `list_task_activity`, `list_sessions`,
// `list_session_items` and `get_session_display` answered, read from subscriptions. Task rows come from
// each repo's repo scope; session rows from a task scope, opened only for tasks that have sessions.

import { create } from "@bufbuild/protobuf";
import type { Entity, Session, Task } from "alinery-proto/alinery/v1/entities_pb";
import { ScopeSchema } from "alinery-proto/alinery/v1/sync_pb";
import { useEffect, useMemo, useState } from "react";
import type {
  BoardTask,
  SessionDisplayMeta,
  SessionListItem,
  SessionMeta,
  SessionNameSource,
  TaskActivityMap,
  TaskActivityRef,
  TaskActivityStatus,
  TaskActivitySummary,
} from "../types";
import { acquireScope, REPO_SCOPE, useKeyedScopes } from "./hooks";
import { usePendingVersion, withPendingTasks } from "./pendingTasks";
import type { Replica } from "./replica";

export const taskEntityKey = (slug: string) => `task/${slug}/${slug}`;
const num = (v: bigint | undefined) => (v === undefined ? null : Number(v));

/** The `BoardTask` a Task entity stands for; `repoPath` is the repo key the board addresses it by. */
export function boardTaskOf(e: Entity, repoPath: string): BoardTask | undefined {
  return e.value.case === "task" ? boardTaskFromProto(e.value.value, repoPath) : undefined;
}

/** The same row from a `Task` message that did not come from the stream (a write's reply). */
export function boardTaskFromProto(t: Task, repoPath: string): BoardTask {
  const b = t.board;
  return {
    name: t.name,
    slug: t.slug,
    requested_slug: t.requestedSlug || undefined,
    parent_task: t.parentTask || undefined,
    active_subtask: t.activeSubtask || undefined,
    subtask_outcome: (t.subtaskOutcome || "") as BoardTask["subtask_outcome"],
    branch: t.branch,
    worktree: t.worktree,
    has_worktree: t.hasWorktree,
    created: Number(t.created),
    archived: t.archived,
    pr_url: t.prUrl,
    linear_id: t.linearId,
    github_issue: t.githubIssue,
    playbook: t.playbook,
    engine_version: t.engineVersion,
    playbook_ref: t.playbookRef ? { scope: t.playbookRef.scope as "bundled" | "global" | "repo", key: t.playbookRef.key } : undefined,
    max_live_sessions: t.maxLiveSessions,
    launch_defaults: t.launchDefaults ? { harness: t.launchDefaults.harness, model: t.launchDefaults.model } : undefined,
    auto_advance: t.autoAdvance,
    auto_approve_all: t.autoApproveAll,
    step_models: { ...t.stepModels },
    draft: t.draft,
    draft_base_ref: t.draftBaseRef ?? null,
    related_tasks: t.relatedTasks.map((r) => ({ repo_path: r.repoPath, slug: r.slug, name: r.name })),
    repo_path: repoPath,
    session_count: Number(b?.sessionCount ?? 0n),
    playbook_title: b?.playbookTitle ?? t.playbook,
    playbook_steps: (b?.playbookSteps ?? []).map((s) => ({ key: s.key, title: s.title })),
    updated: Number(b?.updated ?? 0n),
    current_phase: b?.currentPhase ?? "",
    current_step_title: b?.currentStepTitle ?? "",
    latest_session_title: b?.latestSessionTitle ?? "",
    // The columns are the board's own to assign; the Rust board left these empty too.
    latest_session_column_key: "",
    current_column_key: "",
    current_column_title: "",
  };
}

export function activityOf(e: Entity | undefined): TaskActivitySummary {
  const a = e?.value.case === "task" ? e.value.value.activity : undefined;
  const s = a?.activeSession;
  return {
    status: (a?.status || null) as TaskActivityStatus | null,
    active_session: s
      ? { id: s.id, worktree: s.worktree, phase: s.phase, harness: s.harness, model: s.model, playbook: s.playbook, generic: s.generic, step_title: s.stepTitle }
      : null,
  };
}

/** The meta and display name a Session entity stands for. */
export function sessionDisplayOf(e: Entity): SessionDisplayMeta | undefined {
  return e.value.case === "session" ? sessionDisplayFromProto(e.value.value) : undefined;
}

/** The same, from the `Session` message itself, which a reply carries without the entity around it. */
export function sessionDisplayFromProto(s: Session): SessionDisplayMeta {
  const sem = s.semantic;
  const meta: SessionMeta = {
    id: s.id,
    worktree: s.worktree,
    created: Number(s.created),
    archived: s.archived,
    pinned: s.pinned,
    phase: s.phase,
    harness: s.harness,
    model: s.model,
    playbook: s.playbook,
    execution_id: s.executionId,
    execution_revision: Number(s.executionRevision),
    generic: s.generic,
    subtask_manager: s.subtaskManager,
    subtask_slug: s.subtaskSlug,
    artifact: s.artifact,
    handoff_artifact: s.handoffArtifact,
    prompt_extra: s.promptExtra,
    prompt: s.prompt ?? null,
    started_at: num(s.startedAt),
    status_changed_at: num(s.statusChangedAt),
    activity_at: num(s.activityAt),
    status_revision: Number(s.statusRevision),
    ended_at: num(s.endedAt),
    exit_code: s.exitCode ?? null,
    harness_resume_token: s.harnessResumeToken,
    resume_of: s.resumeOf ?? null,
    notification_read_at: num(s.notificationReadAt),
    exit_notification_read_at: num(s.exitNotificationReadAt),
    notification_suppression: s.notificationSuppression ? { notice: s.notificationSuppression.notice as never, occurrence: s.notificationSuppression.occurrence } : null,
    semantic: sem ? { phase_completed_at: num(sem.phaseCompletedAt), vinculum_session_id: sem.vinculumSessionId ?? null, vinculum_turn_id: num(sem.vinculumTurnId) } : null,
  };
  return { ...meta, name: s.name ?? null, name_source: (s.nameSource || null) as SessionNameSource | null, name_error: s.nameError ?? null };
}

const sessionsOf = (replica: Replica, slug: string): SessionDisplayMeta[] =>
  replica
    .all()
    .filter((e) => e.key.startsWith(`session/${slug}/`))
    .flatMap((e) => sessionDisplayOf(e) ?? [])
    .sort((a, b) => a.created - b.created || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

/** Re-render when any of these replicas changes. The array must keep its identity between renders (state or `useMemo`). */
function useChanges(replicas: Replica[]): number {
  const [version, setVersion] = useState(0);
  useEffect(() => {
    const offs = replicas.map((r) => r.listen(() => setVersion((v) => v + 1)));
    setVersion((v) => v + 1);
    return () => {
      for (const off of offs) off();
    };
  }, [replicas]);
  return version;
}

/** Tagged current repo reads; unchanged identities retain their snapshots and leases.
 * The keyed hook owns content invalidation through its versioned returned array. */
function useRepoReplicas(repos: string[], enabled: boolean) {
  return useKeyedScopes(
    repos.map((repo) => ({ repo, scope: REPO_SCOPE })),
    enabled,
  );
}

export type RepoBoardState = {
  loaded: boolean;
  reachable: boolean;
  stale: boolean;
  /** The first connection has answered or failed; until then `reachable: false` only means not yet. */
  settled?: boolean;
};
export type RepoBoard = {
  tasks: BoardTask[];
  /** Per repo key: a repo whose daemon is down is `stale` (last known rows) or never `loaded`; the others stay live. */
  repos: Record<string, RepoBoardState>;
  /** At least one wanted repo has a snapshot (or none is wanted). */
  loaded: boolean;
};

/** Task rows of these repos, oldest first, each repo from its own stream (a down repo does not blank the others). */
export function useRepoBoard(repos: string[], enabled = true): RepoBoard {
  const replicas = useRepoReplicas(repos, enabled);
  const pendingVersion = usePendingVersion();
  // biome-ignore lint/correctness/useExhaustiveDependencies: pendingVersion stands for independent pending-task changes
  return useMemo(() => {
    const out: BoardTask[] = [];
    const states: Record<string, RepoBoardState> = {};
    const wanted = enabled ? repos : [];
    replicas.forEach(({ replica, repo }) => {
      states[repo] = { loaded: replica.ready, reachable: replica.reachable, stale: replica.stale, settled: replica.settled };
      const rows: BoardTask[] = [];
      for (const e of replica.all()) {
        const t = boardTaskOf(e, repo);
        if (t) rows.push(t);
      }
      out.push(...withPendingTasks(repo, rows, replica.cursor));
    });
    out.sort((a, b) => a.created - b.created);
    // One snapshot is enough for a board. No snapshot means no authoritative task data; a list may still show saved shortcut recognition.
    const loaded = replicas.length === new Set(wanted).size && (wanted.length === 0 || Object.values(states).some((s) => s.loaded));
    return { tasks: out, repos: states, loaded };
  }, [replicas, pendingVersion, enabled, JSON.stringify(repos)]);
}

/** One repo's tasks as `list_tasks` answered, or null before its first snapshot. */
export function useRepoTasks(repo: string | undefined): BoardTask[] | null {
  const replicas = useRepoReplicas(repo ? [repo] : [], !!repo);
  const pendingVersion = usePendingVersion();
  // biome-ignore lint/correctness/useExhaustiveDependencies: pendingVersion stands for independent pending-task changes
  return useMemo(() => {
    const replica = replicas.find((r) => r.repo === repo)?.replica;
    if (!replica?.ready || !repo) return null;
    const rows = replica
      .all()
      .flatMap((e) => [boardTaskOf(e, repo)])
      .filter((t): t is BoardTask => !!t)
      .sort((a, b) => a.created - b.created);
    return withPendingTasks(repo, rows, replica.cursor);
  }, [replicas, pendingVersion, repo]);
}

/** A task as `get_task` answered: undefined before the first snapshot, null once the repo is loaded and has no such task. */
export function useBoardTask(repo: string | undefined, slug: string): BoardTask | null | undefined {
  const replicas = useRepoReplicas(repo ? [repo] : [], !!repo);
  const pendingVersion = usePendingVersion();
  // biome-ignore lint/correctness/useExhaustiveDependencies: pendingVersion stands for independent pending-task changes
  return useMemo(() => {
    const replica = replicas.find((r) => r.repo === repo)?.replica;
    if (!repo || !replica?.ready) return undefined;
    const e = replica.get(taskEntityKey(slug));
    const row = e && boardTaskOf(e, repo);
    if (row) return row;
    // The row of a task just created is not in the replica yet: its pending card stands in for it.
    return withPendingTasks(repo, [], replica.cursor).find((t) => t.slug === slug) ?? null;
  }, [replicas, pendingVersion, slug, repo]);
}

/** Link state of one repo's repo scope, for a view that shows a stale banner. */
export function useRepoLink(repo: string | undefined): RepoBoardState {
  const replicas = useRepoReplicas(repo ? [repo] : [], !!repo);
  const r = replicas.find((r) => r.repo === repo)?.replica;
  return { loaded: !!r?.ready, reachable: !!r?.reachable, stale: !!r?.stale };
}

/** Task activity for these tasks, as `list_task_activity` keyed it (`<repo>:<slug>`). */
export function useTaskActivityMap(refs: TaskActivityRef[], enabled = true): TaskActivityMap {
  // biome-ignore lint/correctness/useExhaustiveDependencies: exact repository-value key, not input array identity
  const repos = useMemo(() => [...new Set(refs.map((r) => r.repoPath))], [JSON.stringify(refs.map((r) => r.repoPath))]);
  const replicas = useRepoReplicas(repos, enabled);
  const refsKey = JSON.stringify(refs.map((r) => [r.repoPath, r.taskSlug]));
  // biome-ignore lint/correctness/useExhaustiveDependencies: refsKey stands for refs
  return useMemo(() => {
    const out: TaskActivityMap = {};
    if (!enabled) return out;
    for (const r of refs) {
      const replica = replicas.find((entry) => entry.repo === r.repoPath)?.replica;
      out[`${r.repoPath}:${r.taskSlug}`] = activityOf(replica?.get(taskEntityKey(r.taskSlug)));
    }
    return out;
  }, [replicas, refsKey, enabled]);
}

const taskScope = (slug: string) => create(ScopeSchema, { kind: { case: "task", value: { slug } } });

/** A task's session rows as `list_sessions` answered, oldest first; null before the stream's first snapshot. */
export function useTaskSessions(repo: string | undefined, slug: string): SessionDisplayMeta[] | null {
  return useTaskSessionRows(repo, slug).sessions;
}

function useTaskSessionRows(repo: string | undefined, slug: string) {
  const [state, setState] = useState<{ repo: string; slug: string; replica: Replica } | null>(null);
  useEffect(() => {
    if (!repo || !slug) return setState(null);
    const mine = acquireScope(repo, taskScope(slug));
    setState({ repo, slug, replica: mine.replica });
    return () => {
      mine.release();
      setState(null);
    };
  }, [repo, slug]);
  const replicas = useMemo(() => (state ? [state.replica] : []), [state]);
  const version = useChanges(replicas);
  const replica = state?.repo === repo && state?.slug === slug ? state.replica : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: version stands for the replica's contents
  const sessions = useMemo(() => (replica?.ready ? sessionsOf(replica, slug) : null), [replica, version, slug]);
  return { sessions, sessionsCurrent: Boolean(replica?.ready && !replica.stale) };
}

/** One session as `get_session_display` answered: the row plus its task's and subtask's names; null until both streams have a snapshot, undefined-free. */
export function useSessionDisplay(repo: string | undefined, taskSlug: string, id: string) {
  const { sessions, sessionsCurrent } = useTaskSessionRows(repo, taskSlug);
  const task = useBoardTask(repo, taskSlug);
  const session = sessions?.find((s) => s.id === id) ?? null;
  const subtask = useBoardTask(repo, session?.subtask_slug ?? "");
  return {
    session,
    sessions,
    sessionsCurrent,
    taskName: task?.name ?? "",
    subtaskName: session?.subtask_slug ? (subtask?.name ?? null) : null,
    loaded: sessions !== null && task !== undefined,
  };
}

/**
 * Session rows of these repos' tasks, newest first, as `list_session_items` answered. Task rows come
 * from the repo scopes; sessions from one task scope per task that has any. `includeArchivedTasks`
 * adds the rows of archived tasks as well, for the Tasks list nesting sessions under rows its Include
 * archived switch is showing; the Sessions list keeps its unarchived-task scope.
 */
export function useSessionItems(repos: string[], includeArchived: boolean, enabled = true, includeArchivedTasks = false): { items: SessionListItem[]; loaded: boolean } {
  const board = useRepoBoard(repos, enabled);
  const withSessions = useMemo(() => board.tasks.filter((t) => includeArchivedTasks || !t.archived), [board.tasks, includeArchivedTasks]);
  const result = useSessionItemsForTasks(withSessions, includeArchived, enabled, board.tasks);
  return { ...result, loaded: board.loaded && result.loaded };
}

/** Explicit tasks include archived families if requested; includeArchived controls sessions only. */
export function useSessionItemsForTasks(
  tasks: BoardTask[],
  includeArchived: boolean,
  enabled = true,
  lineageTasks: BoardTask[] = tasks,
): { items: SessionListItem[]; loaded: boolean; currentTasks: Set<string> } {
  const sessionTasks = useMemo(
    () => [...new Map(tasks.filter((t) => t.session_count > 0 || includeArchived).map((t) => [JSON.stringify([t.repo_path, t.slug]), t])).values()],
    [tasks, includeArchived],
  );
  const held = useKeyedScopes(
    sessionTasks.map((t) => ({ repo: t.repo_path, scope: taskScope(t.slug) })),
    enabled,
  );
  return useMemo(() => {
    const items: SessionListItem[] = [];
    for (const h of held) {
      const slug = h.scope.kind.case === "task" ? h.scope.kind.value.slug : "";
      const task = sessionTasks.find((t) => t.repo_path === h.repo && t.slug === slug);
      if (!task) continue;
      const steps = task.playbook_steps;
      const all = sessionsOf(h.replica, slug);
      for (const s of all) {
        if (!includeArchived && s.archived) continue;
        const step = steps.find((x) => x.key === s.phase);
        const subtask = s.subtask_slug ? lineageTasks.find((t) => t.repo_path === h.repo && t.slug === s.subtask_slug) : undefined;
        items.push({
          ...s,
          task_slug: slug,
          task_name: task.name,
          subtask_name: subtask?.name ?? null,
          task_worktree: task.worktree,
          repo_path: h.repo,
          playbook_title: task.playbook_title,
          step_title: s.generic ? "Generic" : (step?.title ?? s.phase),
          is_playbook_step: !s.generic && !!s.execution_id && !!step,
        });
      }
    }
    items.sort(
      (a, b) =>
        b.created - a.created ||
        (a.repo_path < b.repo_path ? -1 : a.repo_path > b.repo_path ? 1 : 0) ||
        (a.task_slug < b.task_slug ? -1 : a.task_slug > b.task_slug ? 1 : 0) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
    return {
      items,
      loaded: !enabled || (held.length === sessionTasks.length && held.every((h) => h.replica.ready)),
      currentTasks: new Set(
        held
          .filter((h) => h.replica.ready && h.replica.reachable && !h.replica.stale && h.scope.kind.case === "task")
          .map((h) => JSON.stringify([h.repo, h.scope.kind.case === "task" ? h.scope.kind.value.slug : ""])),
      ),
    };
  }, [held, sessionTasks, lineageTasks, includeArchived, enabled]);
}
