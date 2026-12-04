import { useEffect, useMemo, useRef, useState } from "react";
import { type ArchiveTaskPhase, archiveBoardTask } from "../archiveTask";
import { ORB_STATE } from "../Indicators";
import { ArchiveFilter, ListToolbar, SessionsToggle } from "../ListToolbar";
import type { StarterTaskPreset } from "../onboarding";
import { PlaybookStarterDeck } from "../PlaybookStarterDeck";
import { DEFAULT_TASK_SESSION_SORT, hasAcknowledgedExit, orderSessionListItems, sessionListItemKey, sessionUpdatedAt, supersededSessionKeys } from "../sessionAttention";
import {
  ArchiveTaskModal,
  EMPTY_TASK_ACTIVITY,
  EmptyState,
  formatAbsolute,
  formatAge,
  harnessDisplayName,
  InlineStatus,
  LoadingState,
  RepoLinkNotices,
  repoName,
  StatusDot,
  sessionKindLabel,
  TaskActivityIndicators,
  taskKey,
  useBoardTaskActivity,
  useMinuteNow,
} from "../shared";
import { useRepoBoard, useSessionItems } from "../sync/board";
import { useSessionObservations } from "../sync/sessionObservation";
import type { BoardNav, BoardTask, PlaybookRef, SessionListItem, TaskActivitySession, TaskActivityStatus, TaskActivitySummary } from "../types";
import "./TaskList.css";

export type TaskListRow = {
  task: BoardTask;
  depth: number;
  parentHidden: boolean;
};

/** One selectable row of the table: a task, or while Show Sessions is on one session nested under its task. */
type TaskListVisibleRow = { kind: "task"; row: TaskListRow; key: string } | { kind: "session"; item: SessionListItem; key: string };

const sessionRowKey = (item: SessionListItem) => `session:${sessionListItemKey(item)}`;
const taskSessionKey = (repoPath: string, slug: string) => `${repoPath}\u0000${slug}`;

const taskNameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
const STATUS_ORDER = ["waiting_for_input", "waiting_for_approval", "failed", "running", "completed"] as const;
// Filter wording matches the accessible names TaskActivityIndicators gives each status icon.
const STATUS_LABELS: Record<TaskActivityStatus, string> = {
  waiting_for_input: "Needs input",
  waiting_for_approval: "Needs approval",
  failed: "Failed",
  running: "Running",
  completed: "Completed",
};
const NO_ACTIVITY = "none";
const playbookLabel = (task: BoardTask) => task.playbook_title || task.playbook || "Playbook";
const TASK_COLUMNS = [
  { field: "name", label: "Name", className: "task-col-name name-col", value: (task: BoardTask) => task.name },
  {
    field: "status",
    label: "Status",
    className: "task-col-status status-col",
    value: (_task: BoardTask, activity: TaskActivitySummary) => (activity.status ? STATUS_ORDER.indexOf(activity.status) : null),
  },
  {
    field: "active",
    label: "Active session",
    className: "task-col-active",
    value: (_task: BoardTask, activity: TaskActivitySummary) => activity.active_session?.step_title ?? null,
  },
  { field: "playbook", label: "Playbook", className: "task-col-playbook", value: playbookLabel },
  { field: "sessions", label: "Sessions", className: "task-col-sessions num-col", value: (task: BoardTask) => task.session_count },
  { field: "created", label: "Created", className: "task-col-created age-col", value: (task: BoardTask) => task.created },
  { field: "updated", label: "Updated", className: "task-col-updated age-col", value: (task: BoardTask) => task.updated || task.created },
] as const;
type TaskColumn = (typeof TASK_COLUMNS)[number];
type SortDirection = "asc" | "desc";
type TaskSort = { column: TaskColumn; direction: SortDirection };
const TASK_SORT_STORAGE_KEY = "alinery:task-list:sort";
const firstSortDirection = (field: TaskColumn["field"]): SortDirection => (field === "created" || field === "updated" || field === "sessions" ? "desc" : "asc");

function compareTaskRows(left: BoardTask, right: BoardTask): number {
  return left.created - right.created || left.repo_path.localeCompare(right.repo_path) || left.slug.localeCompare(right.slug);
}

function lineageKey(task: Pick<BoardTask, "repo_path" | "slug">): string {
  return `${task.repo_path}\u0000${task.slug}`;
}

export function flattenTaskRows(tasks: BoardTask[], compare = compareTaskRows): TaskListRow[] {
  const byKey = new Map(tasks.map((task) => [lineageKey(task), task]));
  const children = new Map<string, BoardTask[]>();
  for (const task of tasks) {
    if (!task.parent_task) continue;
    const parentKey = `${task.repo_path}\u0000${task.parent_task}`;
    const siblings = children.get(parentKey) ?? [];
    siblings.push(task);
    children.set(parentKey, siblings);
  }
  for (const siblings of children.values()) siblings.sort(compare);

  const rows: TaskListRow[] = [];
  const visited = new Set<string>();
  const append = (task: BoardTask, depth: number, parentHidden: boolean) => {
    const key = lineageKey(task);
    if (visited.has(key)) return;
    visited.add(key);
    rows.push({ task, depth, parentHidden });
    for (const child of children.get(key) ?? []) append(child, depth + 1, false);
  };
  const roots = tasks
    .filter((task) => !task.parent_task || !byKey.has(`${task.repo_path}\u0000${task.parent_task}`))
    .slice()
    .sort(compare);
  for (const root of roots) append(root, 0, Boolean(root.parent_task));
  for (const task of tasks.slice().sort(compare)) {
    if (!visited.has(lineageKey(task))) append(task, 0, Boolean(task.parent_task));
  }
  return rows;
}

type ErrState = { msg: string; detail: string } | null;
export function TaskList({
  allRepos,
  repos,
  onOpen,
  onDuplicate,
  registerNav,
  onOpenActiveSession,
  onOpenSession,
  onCreate,
  onReplayOnboarding,
}: {
  allRepos: boolean;
  /** The repos this list shows: every known repo, or the active one. Each has its own stream. */
  repos: string[];
  onOpen: (task: BoardTask) => void;
  onDuplicate: (task: BoardTask) => void;
  registerNav: (n: BoardNav | null) => void;
  onOpenActiveSession: (task: BoardTask, session: TaskActivitySession) => void;
  onOpenSession: (item: SessionListItem) => void;
  onCreate: (initialPlaybook?: PlaybookRef, initialPreset?: StarterTaskPreset) => void;
  onReplayOnboarding?: () => void;
}) {
  const [selectedKey, setSelectedKey] = useState("");
  const [err, setErr] = useState<ErrState>(null);
  const [pendingArchive, setPendingArchive] = useState<BoardTask | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const [showSessions, setShowSessions] = useState(false);
  const board = useRepoBoard(repos);
  const loaded = board.loaded;
  const tasks = useMemo(() => board.tasks.filter((task) => showArchived || !task.archived), [board.tasks, showArchived]);
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [playbookFilter, setPlaybookFilter] = useState("");
  const [sort, setSort] = useState<TaskSort>(() => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(TASK_SORT_STORAGE_KEY) ?? "null");
      const column = TASK_COLUMNS.find((column) => column.field === saved?.field);
      if (column && (saved.direction === "asc" || saved.direction === "desc")) return { column, direction: saved.direction };
    } catch {
      // Invalid or unavailable storage must not prevent opening the task list.
    }
    return { column: TASK_COLUMNS[6], direction: "desc" };
  });
  const activity = useBoardTaskActivity(tasks);
  const now = useMinuteNow();
  const summaryOf = (task: BoardTask) => activity[taskKey(task)] ?? EMPTY_TASK_ACTIVITY;

  // Nested session rows come from the same streams the Sessions list reads, and only while the toggle is on.
  // Include archived carries the same switch into the session rows, of archived tasks as well.
  const { items: sessionItems } = useSessionItems(repos, showArchived, showSessions, showArchived);
  const sessionRefs = useMemo(
    () => sessionItems.filter((item) => !item.archived).map((item) => ({ repo_path: item.repo_path, task_slug: item.task_slug, id: item.id })),
    [sessionItems],
  );
  const observations = useSessionObservations(sessionRefs, showSessions);
  const superseded = useMemo(() => supersededSessionKeys(sessionItems), [sessionItems]);
  // A task's sessions sit under its row, newest update first.
  const sessionsByTask = useMemo(() => {
    const byTask = new Map<string, SessionListItem[]>();
    for (const item of sessionItems) {
      const key = taskSessionKey(item.repo_path, item.task_slug);
      const list = byTask.get(key) ?? [];
      list.push(item);
      byTask.set(key, list);
    }
    for (const [key, list] of byTask) byTask.set(key, orderSessionListItems(list, observations, DEFAULT_TASK_SESSION_SORT));
    return byTask;
  }, [sessionItems, observations]);

  // Filters narrow the fetched rows only; polling replaces `tasks` and the filters re-apply.
  const filtered = query.trim() !== "" || statusFilter !== "" || playbookFilter !== "";
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const taskMatchesQuery = (task: BoardTask) => {
    const haystack = [task.name, task.branch, repoName(task.repo_path), task.playbook_title, task.playbook].join("\n").toLowerCase();
    return terms.every((term) => haystack.includes(term));
  };
  // While Show Sessions is on, a session match on its name, step title, or harness/model keeps the
  // task and shows the matching sessions under it.
  const sessionMatchesQuery = (item: SessionListItem) => {
    const haystack = [item.name, item.step_title, harnessDisplayName(item.harness), item.model].filter(Boolean).join("\n").toLowerCase();
    return terms.every((term) => haystack.includes(term));
  };
  const visibleTasks = filtered
    ? tasks.filter((task) => {
        if (statusFilter) {
          const observed = activity[taskKey(task)];
          if (!observed || (observed.status ?? NO_ACTIVITY) !== statusFilter) return false;
        }
        if (playbookFilter && playbookLabel(task) !== playbookFilter) return false;
        return taskMatchesQuery(task) || (showSessions && terms.length > 0 && (sessionsByTask.get(taskSessionKey(task.repo_path, task.slug)) ?? []).some(sessionMatchesQuery));
      })
    : tasks;
  // A task kept by its own fields keeps its sessions as they are; one kept by a session shows the matching sessions.
  const visibleSessionsOf = (task: BoardTask): SessionListItem[] => {
    if (!showSessions) return [];
    const list = sessionsByTask.get(taskSessionKey(task.repo_path, task.slug)) ?? [];
    return terms.length === 0 || taskMatchesQuery(task) ? list : list.filter(sessionMatchesQuery);
  };
  // Keep a chosen playbook listed even after its last task leaves, so the select never shows a value it lacks.
  const playbookOptions = [...new Set([...tasks.map(playbookLabel), ...(playbookFilter ? [playbookFilter] : [])])].sort(taskNameCollator.compare);
  const taskNames = new Map(tasks.map((task) => [lineageKey(task), task.name]));
  const resetFilters = () => {
    setQuery("");
    setStatusFilter("");
    setPlaybookFilter("");
  };

  // Sort roots and siblings, never separate children from their parent. A child whose parent is
  // filtered out becomes a root and carries an explicit hint instead of borrowing a hidden row.
  const rows = flattenTaskRows(visibleTasks, (left, right) => {
    const a = sort.column.value(left, summaryOf(left));
    const b = sort.column.value(right, summaryOf(right));
    // Tasks without activity stay last in either direction.
    if (a === null || b === null) return a === b ? compareTaskRows(left, right) : a === null ? 1 : -1;
    const compared = typeof a === "number" && typeof b === "number" ? a - b : taskNameCollator.compare(String(a), String(b));
    return (sort.direction === "asc" ? compared : -compared) || compareTaskRows(left, right);
  });
  // While Show Sessions is on, each task's sessions sit under its row and join the keyboard row order.
  const visibleRows: TaskListVisibleRow[] = rows.flatMap((row) => [
    { kind: "task" as const, row, key: taskKey(row.task) },
    ...visibleSessionsOf(row.task).map((item) => ({ kind: "session" as const, item, key: sessionRowKey(item) })),
  ]);
  const chooseSort = (column: TaskColumn, direction: SortDirection) => {
    setSort({ column, direction });
    try {
      window.localStorage.setItem(TASK_SORT_STORAGE_KEY, JSON.stringify({ field: column.field, direction }));
    } catch {
      // Sorting still works in memory when storage is unavailable.
    }
  };
  const bodyRef = useRef<HTMLTableSectionElement | null>(null);

  useEffect(() => {
    void import("../views/TaskDetail");
  }, []);

  // Selection only ever names a visible row: when filters or a poll remove it, the first visible
  // row takes over, so open/duplicate/archive can never reach a row the user cannot see.
  const keptIndex = visibleRows.findIndex((row) => row.key === selectedKey);
  const selectedIndex = keptIndex >= 0 ? keptIndex : visibleRows.length ? 0 : -1;
  const selectedRow = selectedIndex >= 0 ? visibleRows[selectedIndex] : null;
  const visibleSelectedKey = selectedRow ? selectedRow.key : "";
  useEffect(() => {
    if (visibleSelectedKey && visibleSelectedKey !== selectedKey) setSelectedKey(visibleSelectedKey);
  }, [visibleSelectedKey, selectedKey]);
  const empty = loaded && tasks.length === 0;
  // A repo the daemon cannot reach is not known to be empty, so it gets no starter (as a load error gets none).
  const unreachable = Object.values(board.repos).some((state) => !state.reachable);
  const noMatches = loaded && !empty && rows.length === 0;

  // Keyboard selection (j/k, arrows) must stay visible in long lists.
  useEffect(() => {
    bodyRef.current?.querySelector("tr.sel")?.scrollIntoView?.({ block: "nearest" });
  }, [visibleSelectedKey]);

  useEffect(() => {
    registerNav({
      moveRow: (d) =>
        setSelectedKey((prev) => {
          if (!visibleRows.length) return prev;
          const current = Math.max(
            0,
            visibleRows.findIndex((row) => row.key === prev),
          );
          const next = Math.max(0, Math.min(current + d, visibleRows.length - 1));
          return visibleRows[next].key;
        }),
      moveCol: () => {},
      openSelected: () => {
        if (!selectedRow) return;
        if (selectedRow.kind === "task") {
          onOpen(selectedRow.row.task);
          return;
        }
        // An archived session (or one whose worktree is gone) is not openable, as on the Sessions list.
        if (selectedRow.item.task_worktree && !selectedRow.item.archived) onOpenSession(selectedRow.item);
      },
      duplicateSelected: () => {
        if (selectedRow?.kind === "task") onDuplicate(selectedRow.row.task);
      },
      archiveSelected: () => {
        if (selectedRow?.kind === "task") setPendingArchive(selectedRow.row.task);
      },
    });
    return () => registerNav(null);
  });

  const confirmArchive = async (removeWt: boolean, onPhase: (phase: ArchiveTaskPhase) => void) => {
    const pending = pendingArchive;
    if (!pending) return;
    const failure = await archiveBoardTask(pending, removeWt, onPhase);
    setPendingArchive(null);
    if (failure) {
      setErr(failure);
      return;
    }
  };

  const heading = (
    <>
      <h1 className="view-title">Tasks</h1>
      {!empty && (
        <button type="button" className="btn small" onClick={() => onCreate()}>
          New task
        </button>
      )}
    </>
  );

  return (
    <section className="listwrap collection-view task-list-view">
      {loaded && (!empty || filtered) ? (
        <ListToolbar
          label="Tasks"
          heading={heading}
          query={query}
          onQueryChange={setQuery}
          shown={visibleTasks.length}
          total={tasks.length}
          filtered={filtered}
          onReset={resetFilters}
        >
          <label>
            <span>Status</span>
            <select value={statusFilter} onChange={(event) => setStatusFilter(event.currentTarget.value)}>
              <option value="">All statuses</option>
              {STATUS_ORDER.map((status) => (
                <option key={status} value={status}>
                  {STATUS_LABELS[status]}
                </option>
              ))}
              <option value={NO_ACTIVITY}>No activity</option>
            </select>
          </label>
          <label>
            <span>Playbook</span>
            <select value={playbookFilter} onChange={(event) => setPlaybookFilter(event.currentTarget.value)}>
              <option value="">All playbooks</option>
              {playbookOptions.map((playbook) => (
                <option key={playbook} value={playbook}>
                  {playbook}
                </option>
              ))}
            </select>
          </label>
          {/* Compact widths fold four columns into each row's metadata; these keep all seven sorts reachable. */}
          <label className="task-compact-sort">
            <span>Sort</span>
            <select
              value={sort.column.field}
              onChange={(event) => {
                const column = TASK_COLUMNS.find((candidate) => candidate.field === event.currentTarget.value);
                if (column) chooseSort(column, firstSortDirection(column.field));
              }}
            >
              {TASK_COLUMNS.map((column) => (
                <option key={column.field} value={column.field}>
                  {column.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="btn ghost small task-compact-sort"
            aria-label={`Sort ${sort.column.label} ${sort.direction === "asc" ? "descending" : "ascending"}`}
            title={`Sort ${sort.direction === "asc" ? "descending" : "ascending"}`}
            onClick={() => chooseSort(sort.column, sort.direction === "asc" ? "desc" : "asc")}
          >
            <span aria-hidden="true">{sort.direction === "asc" ? "↑" : "↓"}</span>
          </button>
          {!allRepos && <ArchiveFilter checked={showArchived} onChange={setShowArchived} />}
          <SessionsToggle checked={showSessions} onChange={setShowSessions} />
        </ListToolbar>
      ) : (
        <div className="collection-heading">
          {heading}
          {!allRepos && <ArchiveFilter checked={showArchived} onChange={setShowArchived} />}
          <SessionsToggle checked={showSessions} onChange={setShowSessions} />
        </div>
      )}
      {err && (
        <InlineStatus tone="error" detail={err.detail}>
          {err.msg}
        </InlineStatus>
      )}
      <RepoLinkNotices repos={board.repos} />
      {!loaded && <LoadingState label="Loading tasks" state={ORB_STATE} />}
      {empty ? (
        <div className="list list-empty task-list-starter">{!err && !unreachable && <PlaybookStarterDeck onCreate={onCreate} onReplayOnboarding={onReplayOnboarding} />}</div>
      ) : noMatches ? (
        <div className="list list-empty task-list-no-matches">
          <EmptyState title="No tasks match these filters." hint={`Clear filters to show all ${tasks.length} ${tasks.length === 1 ? "task" : "tasks"}.`} />
        </div>
      ) : (
        <div className="list task-table-wrap">
          <table className="task-table sticky-head">
            <thead>
              <tr>
                {TASK_COLUMNS.map((column) => {
                  const { field, label, className } = column;
                  const active = sort.column === column;
                  const nextDirection = active ? (sort.direction === "asc" ? "desc" : "asc") : firstSortDirection(field);
                  return (
                    <th key={field} scope="col" className={className} aria-sort={active ? (sort.direction === "asc" ? "ascending" : "descending") : undefined}>
                      <button
                        type="button"
                        className={`task-sort-header${active ? " active" : ""}`}
                        aria-label={`Sort by ${label}`}
                        title={`Sort ${label} ${nextDirection === "asc" ? "ascending" : "descending"}`}
                        onClick={() => chooseSort(column, nextDirection)}
                      >
                        {label} <span aria-hidden="true">{active ? (sort.direction === "asc" ? "↑" : "↓") : "↕"}</span>
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody ref={bodyRef}>
              {visibleRows.map((visible, i) => {
                if (visible.kind === "session") {
                  const item = visible.item;
                  const key = visible.key;
                  const obs = observations[sessionListItemKey(item)];
                  const openable = Boolean(item.task_worktree) && !item.archived;
                  // The name is primary; while it is pending the step title stands in for it.
                  const title = item.name || item.step_title || sessionKindLabel(item);
                  const updated = sessionUpdatedAt(item);
                  return (
                    <tr
                      key={key}
                      className={`task-session-row${i === selectedIndex ? " sel" : ""}${item.archived ? " row-archived" : ""}${openable ? "" : " disabled"}`}
                      tabIndex={i === selectedIndex ? 0 : -1}
                      aria-current={i === selectedIndex || undefined}
                      onFocus={() => setSelectedKey(key)}
                      onKeyDown={(event) => {
                        if (event.target !== event.currentTarget) return;
                        const plainEnter = event.key === "Enter" && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
                        if (event.key !== " " && !plainEnter) return;
                        event.preventDefault();
                        event.stopPropagation();
                        if (!openable) return;
                        setSelectedKey(key);
                        onOpenSession(item);
                      }}
                      onClick={(event) => {
                        event.stopPropagation();
                        setSelectedKey(key);
                        if (openable) onOpenSession(item);
                      }}
                    >
                      <td className="task-session-cell" colSpan={TASK_COLUMNS.length}>
                        <span className="task-session-line">
                          {item.archived ? (
                            <span className="statusdot">Archived</span>
                          ) : (
                            <StatusDot
                              id={item.id}
                              slug={item.task_slug}
                              repoPath={item.repo_path}
                              observation={obs ?? null}
                              superseded={superseded.has(sessionListItemKey(item))}
                              exitCode={item.exit_code}
                              exitAcknowledged={hasAcknowledgedExit(item)}
                              notifyTransitions={false}
                            />
                          )}
                          <span className="task-session-title" title={title}>
                            {title}
                          </span>
                          <span className="task-session-meta">
                            <span title={sessionKindLabel(item)}>{sessionKindLabel(item)}</span>
                            <span title={`Agent: ${harnessDisplayName(item.harness)}${item.model ? ` · ${item.model}` : ""}`}>{harnessDisplayName(item.harness)}</span>
                            <span title={formatAbsolute(updated)}>{formatAge(updated, now)}</span>
                          </span>
                        </span>
                      </td>
                    </tr>
                  );
                }
                const { task: t, depth, parentHidden } = visible.row;
                const updated = t.updated || t.created;
                const summary = summaryOf(t);
                const activeSession = summary.active_session;
                const playbook = playbookLabel(t);
                const parentName = parentHidden && t.parent_task ? taskNames.get(lineageKey({ repo_path: t.repo_path, slug: t.parent_task })) : undefined;
                return (
                  <tr
                    key={taskKey(t)}
                    className={`${i === selectedIndex ? "sel" : ""}${t.archived ? " row-archived" : ""}`}
                    tabIndex={i === selectedIndex ? 0 : -1}
                    aria-current={i === selectedIndex || undefined}
                    onFocus={() => setSelectedKey(taskKey(t))}
                    onKeyDown={(e) => {
                      if (e.key === " ") {
                        e.preventDefault();
                        onOpen(t);
                      }
                    }}
                    onClick={() => {
                      setSelectedKey(taskKey(t));
                      onOpen(t);
                    }}
                  >
                    <td className={`task-col-name task-name-cell${depth ? " nested" : ""}`} style={{ ["--task-depth" as string]: depth }}>
                      <span className="task-name-line" title={t.name}>
                        <span className="task-name-text">{t.name}</span>
                        {t.archived && <span className="pill task-archived">Archived</span>}
                        {t.draft && <span className="pill">Draft</span>}
                      </span>
                      <span
                        className="task-subline"
                        title={`${t.branch}${allRepos ? ` · ${repoName(t.repo_path)}` : ""}${parentHidden ? ` · Child of ${parentName ?? t.parent_task}` : ""} · ${playbook} · ${t.session_count} sessions · Created ${formatAbsolute(t.created)} · Updated ${formatAbsolute(updated)}`}
                      >
                        {t.branch}
                        {allRepos ? ` · ${repoName(t.repo_path)}` : ""}
                        {parentHidden && (
                          <>
                            {" · "}
                            <span title={`Parent task: ${parentName ?? t.parent_task}`}>Child of {parentName ?? t.parent_task}</span>
                          </>
                        )}
                        <span className="task-compact-meta">
                          {` · ${playbook} · ${t.session_count} ${t.session_count === 1 ? "session" : "sessions"} · created ${formatAge(t.created, now)} · updated ${formatAge(updated, now)}`}
                        </span>
                      </span>
                    </td>
                    <td className="task-col-status status-col">
                      <TaskActivityIndicators activity={summary} />
                    </td>
                    <td className="task-col-active">
                      {activeSession ? (
                        <button
                          type="button"
                          className="badge res active-session-action"
                          title={`Open ${activeSession.step_title} session`}
                          onClick={(event) => {
                            event.stopPropagation();
                            onOpenActiveSession(t, activeSession);
                          }}
                        >
                          {activeSession.step_title}
                        </button>
                      ) : (
                        <span className="dim">—</span>
                      )}
                    </td>
                    <td className="task-col-playbook">
                      <span className="task-playbook" title={playbook}>
                        {playbook}
                      </span>
                    </td>
                    <td className="task-col-sessions num-col">{t.session_count}</td>
                    <td className="age-cell task-col-created age-col" title={formatAbsolute(t.created)}>
                      {formatAge(t.created, now)}
                    </td>
                    <td className="age-cell task-col-updated age-col" title={formatAbsolute(updated)}>
                      {formatAge(updated, now)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <ArchiveTaskModal task={pendingArchive} onCancel={() => setPendingArchive(null)} onConfirm={confirmArchive} />
    </section>
  );
}
