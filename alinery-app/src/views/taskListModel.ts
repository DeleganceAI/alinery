import { EMPTY_TASK_ACTIVITY, harnessDisplayName, repoName, taskKey } from "../shared";
import type { RepoBoardState } from "../sync/board";
import type { BoardTask, SessionListItem, TaskActivityMap, TaskActivityStatus, TaskActivitySummary } from "../types";
import type { TaskLocation } from "./taskListLocation";
import { type PinnedRootPreference, pinIdentity } from "./taskListPins";
export type TaskListRow = {
  task: BoardTask;
  depth: number;
  parentHidden: boolean;
};

export type TaskListSection = "pinned" | "ordinary";
export type TaskListVisibleRow =
  | { kind: "task"; row: TaskListRow; key: string; section: TaskListSection; rootKey: string | null; availability: "current" | "stale" }
  | { kind: "session"; item: SessionListItem; key: string; owner: string; section: TaskListSection; rootKey: string | null; currentness: boolean }
  | { kind: "unavailable"; pin: PinnedRootPreference; key: string; section: "pinned"; rootKey: string; reason: "no-snapshot" | "missing" | "unconfigured" | "not-root" };

/** Index unfiltered lineage before archive/search/collapse; display roots are not pinnable roots. */
export function buildTaskFamilyIndex(tasks: BoardTask[]) {
  const byKey = new Map<string, BoardTask>();
  for (const task of tasks) if (!byKey.has(lineageKey(task))) byKey.set(lineageKey(task), task);
  const children = new Map<string, BoardTask[]>();
  for (const task of byKey.values()) {
    if (!task.parent_task) continue;
    const parent = taskIdentityKey(task.repo_path, task.parent_task);
    const siblings = children.get(parent) ?? [];
    siblings.push(task);
    children.set(parent, siblings);
  }
  const exact = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  for (const siblings of children.values()) siblings.sort((a, b) => a.created - b.created || exact(a.repo_path, b.repo_path) || exact(a.slug, b.slug));
  const family = (root: string) => {
    const members = new Set<string>();
    const stack = [root];
    while (stack.length) {
      const key = stack.pop();
      if (!key || members.has(key)) continue;
      members.add(key);
      for (const child of children.get(key) ?? []) stack.push(lineageKey(child));
    }
    return members;
  };
  const lineage = (key: string): string[] => {
    const path: string[] = [];
    const seen = new Set<string>();
    let task = byKey.get(key);
    while (task?.parent_task) {
      const parent = taskIdentityKey(task.repo_path, task.parent_task);
      if (seen.has(parent)) break;
      seen.add(parent);
      path.unshift(byKey.get(parent)?.name ?? task.parent_task);
      task = byKey.get(parent);
    }
    return path;
  };
  return { byKey, children, family, lineage };
}

export const sessionRowKey = (item: SessionListItem) => sessionIdentityKey(item);
export const taskSessionKey = (repoPath: string, slug: string) => taskIdentityKey(repoPath, slug);

export const taskNameCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
export const STATUS_ORDER = ["waiting_for_input", "waiting_for_approval", "failed", "running", "completed"] as const;
// Filter wording matches the accessible names TaskActivityIndicators gives each status icon.
export const STATUS_LABELS: Record<TaskActivityStatus, string> = {
  waiting_for_input: "Needs input",
  waiting_for_approval: "Needs approval",
  failed: "Failed",
  running: "Running",
  completed: "Completed",
};
export const NO_ACTIVITY = "none";
export const playbookLabel = (task: BoardTask) => task.playbook_title || task.playbook || "Playbook";
export const TASK_COLUMNS = [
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
  {
    field: "repository",
    label: "Repository",
    className: "task-col-repository",
    value: (task: BoardTask, _activity: TaskActivitySummary, location?: TaskLocation) => location?.repositoryLabel ?? repoName(task.repo_path),
  },
  {
    field: "server",
    label: "Server",
    className: "task-col-server",
    value: (_task: BoardTask, _activity: TaskActivitySummary, location?: TaskLocation) => location?.serverLabel ?? "This computer",
  },
] as const;
export type TaskColumn = (typeof TASK_COLUMNS)[number];
/** Every column the user may hide: all but Name, plus the pull request mark, which is not a sort. */
export const TASK_TOGGLE_COLUMNS: readonly { field: string; label: string }[] = [...TASK_COLUMNS.slice(1), { field: "pr", label: "Pull request" }];
export const TASK_HIDDEN_COLUMNS_STORAGE_KEY = "alinery:task-list:hidden-columns";
export function loadHiddenTaskColumns(): string[] {
  try {
    const saved = JSON.parse(window.localStorage.getItem(TASK_HIDDEN_COLUMNS_STORAGE_KEY) ?? "[]");
    if (Array.isArray(saved)) return TASK_TOGGLE_COLUMNS.map((column) => column.field).filter((field) => saved.includes(field));
  } catch {
    /* Every column shows without storage. */
  }
  return [];
}
export type SortDirection = "asc" | "desc";
export type TaskSortField = TaskColumn["field"];
export type TaskSort = { field: TaskSortField; direction: SortDirection };
export const TASK_SORT_STORAGE_KEY = "alinery:task-list:sort";
export const firstSortDirection = (field: TaskColumn["field"]): SortDirection => (field === "created" || field === "updated" || field === "sessions" ? "desc" : "asc");

export function compareTaskRows(left: BoardTask, right: BoardTask): number {
  return left.created - right.created || left.repo_path.localeCompare(right.repo_path) || left.slug.localeCompare(right.slug);
}

export const taskIdentityKey = (repoKey: string, taskSlug: string) => JSON.stringify([repoKey, taskSlug]);
export const sessionIdentityKey = (item: Pick<SessionListItem, "repo_path" | "task_slug" | "id">) => `session:${JSON.stringify([item.repo_path, item.task_slug, item.id])}`;
export const lineageKey = (task: Pick<BoardTask, "repo_path" | "slug">) => taskIdentityKey(task.repo_path, task.slug);

export function flattenTaskRows(tasks: BoardTask[], compare = compareTaskRows): TaskListRow[] {
  const byKey = new Map(tasks.map((task) => [lineageKey(task), task]));
  const children = new Map<string, BoardTask[]>();
  for (const task of tasks) {
    if (!task.parent_task) continue;
    const parentKey = taskIdentityKey(task.repo_path, task.parent_task);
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
    .filter((task) => !task.parent_task || !byKey.has(taskIdentityKey(task.repo_path, task.parent_task)))
    .slice()
    .sort(compare);
  for (const root of roots) append(root, 0, Boolean(root.parent_task));
  for (const task of tasks.slice().sort(compare)) {
    if (!visited.has(lineageKey(task))) append(task, 0, Boolean(task.parent_task));
  }
  return rows;
}

export const DEFAULT_TASK_SORT: TaskSort = { field: "updated", direction: "desc" };
export function readTaskSort(): TaskSort {
  try {
    const saved = JSON.parse(window.localStorage.getItem(TASK_SORT_STORAGE_KEY) ?? "null");
    if (TASK_COLUMNS.some((column) => column.field === saved?.field) && (saved.direction === "asc" || saved.direction === "desc")) return saved;
  } catch {
    /* Sorting remains usable without storage. */
  }
  return DEFAULT_TASK_SORT;
}
export function projectTaskCollection({
  tasks: allTasks,
  query,
  statusFilter,
  playbookFilter,
  showSessions,
  sort,
  activity,
  sessionsByTask,
  locations = new Map(),
  pins = [],
  ordinaryRepos,
  showArchived = true,
  repoStates,
  configuredRepos,
  expanded = {},
  currentSessionTasks,
}: {
  tasks: BoardTask[];
  query: string;
  statusFilter: string;
  playbookFilter: string;
  showSessions: boolean;
  sort: TaskSort;
  activity: TaskActivityMap;
  sessionsByTask: Map<string, SessionListItem[]>;
  locations?: Map<string, TaskLocation>;
  pins?: PinnedRootPreference[];
  ordinaryRepos?: string[];
  showArchived?: boolean;
  repoStates?: Record<string, RepoBoardState>;
  configuredRepos?: Set<string>;
  expanded?: Record<string, boolean>;
  currentSessionTasks?: Set<string>;
}) {
  const familyIndex = buildTaskFamilyIndex(allTasks);
  const reserved = new Set<string>();
  for (const pin of pins) for (const key of familyIndex.family(pinIdentity(pin))) reserved.add(key);
  const tasks = [...familyIndex.byKey.values()].filter(
    (task) => !reserved.has(lineageKey(task)) && (!ordinaryRepos || ordinaryRepos.includes(task.repo_path)) && (showArchived || !task.archived),
  );
  const isCurrent = (repo: string) => !repoStates || Boolean(repoStates[repo]?.loaded && repoStates[repo].reachable && !repoStates[repo].stale);
  const summaryOf = (task: BoardTask) => activity[taskKey(task)] ?? EMPTY_TASK_ACTIVITY;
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
  const taskNames = new Map(allTasks.map((task) => [lineageKey(task), task.name]));

  // Sort roots and siblings, never separate children from their parent. A child whose parent is
  // filtered out becomes a root and carries an explicit hint instead of borrowing a hidden row.
  const rows = flattenTaskRows(visibleTasks, (left, right) => {
    const a = TASK_COLUMNS.find((column) => column.field === sort.field)?.value(left, summaryOf(left), locations.get(left.repo_path));
    const b = TASK_COLUMNS.find((column) => column.field === sort.field)?.value(right, summaryOf(right), locations.get(right.repo_path));
    // Tasks without activity stay last in either direction.
    if (a === null || b === null) return a === b ? compareTaskRows(left, right) : a === null ? 1 : -1;
    const compared = typeof a === "number" && typeof b === "number" ? a - b : taskNameCollator.compare(String(a), String(b));
    return (sort.direction === "asc" ? compared : -compared) || compareTaskRows(left, right);
  });
  // While Show Sessions is on, each task's sessions sit under its row and join the keyboard row order.
  const interleave = (row: TaskListRow, section: TaskListSection, rootKey: string | null, sessions: SessionListItem[]): TaskListVisibleRow[] => [
    { kind: "task", row, key: lineageKey(row.task), section, rootKey, availability: isCurrent(row.task.repo_path) ? "current" : "stale" },
    ...sessions.map(
      (item): TaskListVisibleRow => ({
        kind: "session",
        item,
        key: sessionRowKey(item),
        owner: lineageKey(row.task),
        section,
        rootKey,
        currentness: isCurrent(row.task.repo_path) && (!currentSessionTasks || currentSessionTasks.has(lineageKey(row.task))),
      }),
    ),
  ];
  const ordinaryRows = rows.flatMap((row) => interleave(row, "ordinary", null, visibleSessionsOf(row.task)));
  const pinnedRows: TaskListVisibleRow[] = [];
  const emitted = new Set<string>();
  const savedKeys = new Set(pins.map(pinIdentity));
  for (const pin of pins) {
    const key = pinIdentity(pin);
    const task = familyIndex.byKey.get(key);
    const state = repoStates?.[pin.repoKey];
    const reason =
      configuredRepos && !configuredRepos.has(pin.repoKey) ? "unconfigured" : task?.parent_task ? "not-root" : !task ? (state?.loaded ? "missing" : "no-snapshot") : null;
    if (reason || !task) {
      pinnedRows.push({ kind: "unavailable", pin, key, section: "pinned", rootKey: key, reason: reason ?? "no-snapshot" });
      continue;
    }
    const append = (task: BoardTask, depth: number) => {
      const childKey = lineageKey(task);
      if (emitted.has(childKey) || (childKey !== key && savedKeys.has(childKey))) return;
      emitted.add(childKey);
      pinnedRows.push(...interleave({ task, depth, parentHidden: false }, "pinned", key, showSessions ? (sessionsByTask.get(childKey) ?? []) : []));
      if (expanded[childKey]) for (const child of familyIndex.children.get(childKey) ?? []) append(child, depth + 1);
    };
    append(task, 0);
  }
  const visibleRows = [...pinnedRows, ...ordinaryRows];
  return {
    filtered,
    visibleTasks,
    playbookOptions,
    taskNames,
    rows,
    visibleRows,
    pinnedRows,
    ordinaryRows,
    ordinaryTotal: tasks.length,
    ordinaryShown: visibleTasks.length,
    reserved,
    familyIndex,
  };
}

export function reconcileTaskListSelection(rows: TaskListVisibleRow[], key: string, previousIndex = 0, familyIndex?: ReturnType<typeof buildTaskFamilyIndex>): string {
  if (rows.some((row) => row.key === key)) return key;
  const seen = new Set<string>();
  let task = familyIndex?.byKey.get(key);
  while (task?.parent_task) {
    const parent = taskIdentityKey(task.repo_path, task.parent_task);
    if (seen.has(parent)) break;
    seen.add(parent);
    if (rows.some((row) => row.key === parent)) return parent;
    task = familyIndex?.byKey.get(parent);
  }
  return rows[Math.min(Math.max(0, previousIndex), rows.length - 1)]?.key ?? "";
}
/** Re-resolve identity against the latest visible projection, never a retained array index. */
export function taskListActionTarget(rows: TaskListVisibleRow[], key: string): Exclude<TaskListVisibleRow, { kind: "unavailable" }> | undefined {
  const row = rows.find((row) => row.key === key);
  return (row?.kind === "task" && row.availability === "current") || (row?.kind === "session" && row.currentness) ? row : undefined;
}
