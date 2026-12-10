import { useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_TASK_SESSION_SORT, orderSessionListItems, supersededSessionKeys } from "../sessionAttention";
import { useBoardTaskActivity } from "../shared";
import { useRepoBoard, useSessionItemsForTasks } from "../sync/board";
import { useSessionObservations } from "../sync/sessionObservation";
import type { RemoteHost, RemoteHostView, SessionListItem } from "../types";
import { buildTaskLocations, configuredPinRepo } from "./taskListLocation";
import {
  buildTaskFamilyIndex,
  lineageKey,
  projectTaskCollection,
  readTaskSort,
  reconcileTaskListSelection,
  TASK_SORT_STORAGE_KEY,
  type TaskSort,
  taskIdentityKey,
} from "./taskListModel";
import { type PinnedRootPreference, pinIdentity } from "./taskListPins";
import { useTaskListPins } from "./useTaskListPins";

type OrdinaryControls = { query: string; statusFilter: string; playbookFilter: string; showArchived: boolean; showSessions: boolean; sort: TaskSort };
const defaults = (): OrdinaryControls => ({ query: "", statusFilter: "", playbookFilter: "", showArchived: false, showSessions: false, sort: readTaskSort() });
/** A scope-tagged envelope prevents even one paint of old filters on a new scope. */
export function useOrdinaryTaskListControls(scopeKey: string) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new scope reloads the saved sort and ordinary defaults
  const fresh = useMemo(defaults, [scopeKey]);
  const [stored, setStored] = useState({ scopeKey, value: fresh });
  const value = stored.scopeKey === scopeKey ? stored.value : fresh;
  useEffect(() => {
    if (stored.scopeKey !== scopeKey) setStored({ scopeKey, value: fresh });
  }, [scopeKey, fresh, stored.scopeKey]);
  const change = <K extends keyof OrdinaryControls>(field: K, next: OrdinaryControls[K]) => {
    setStored((prev) => ({ scopeKey, value: { ...(prev.scopeKey === scopeKey ? prev.value : fresh), [field]: next } }));
    if (field === "sort")
      try {
        window.localStorage.setItem(TASK_SORT_STORAGE_KEY, JSON.stringify(next));
      } catch {
        /* Ordinary sorting remains usable in memory. */
      }
  };
  return {
    ...value,
    change,
    resetFilters: () => setStored((prev) => ({ scopeKey, value: { ...(prev.scopeKey === scopeKey ? prev.value : fresh), query: "", statusFilter: "", playbookFilter: "" } })),
  };
}
export type TaskListInputs = {
  repos: string[];
  scopeKey: string;
  knownRepos: string[];
  configuredHosts: Record<string, RemoteHost>;
  hostStates: Record<string, RemoteHostView["state"]>;
};
export function useTaskListController(inputs: TaskListInputs) {
  const { repos, scopeKey, knownRepos, configuredHosts } = inputs;
  const controls = useOrdinaryTaskListControls(scopeKey);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [dragging, setDragging] = useState(false);
  const [previewOrder, setPreviewOrder] = useState<string[] | null>(null);
  const pins = useTaskListPins([], dragging);
  const readRepos = useMemo(
    () => [...new Set([...repos, ...pins.roots.filter((pin) => configuredPinRepo(pin.repoKey, knownRepos, configuredHosts)).map((pin) => pin.repoKey)])],
    [repos, pins.roots, knownRepos, configuredHosts],
  );
  const board = useRepoBoard(readRepos);
  const activity = useBoardTaskActivity(board.tasks);
  const locations = useMemo(() => buildTaskLocations({ knownRepos, repos, pins: pins.roots, configuredHosts }), [pins.roots, knownRepos, repos, configuredHosts]);
  const familyIndex = useMemo(() => buildTaskFamilyIndex(board.tasks), [board.tasks]);
  const currentRecognition = pins.roots.flatMap((pin): PinnedRootPreference[] => {
    const state = board.repos[pin.repoKey];
    const task = familyIndex.byKey.get(pinIdentity(pin));
    const loc = locations.get(pin.repoKey);
    return state?.loaded && state.reachable && !state.stale && task && !task.parent_task && loc && configuredPinRepo(pin.repoKey, knownRepos, configuredHosts)
      ? [{ ...pin, recognition: { taskName: task.name, repositoryName: loc.repositoryLabel, serverLabel: loc.serverLabel } }]
      : [];
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: authoritative recognition is value-keyed, no task truth is stored
  useEffect(() => {
    pins.refreshRecognition(currentRecognition);
  }, [JSON.stringify(currentRecognition), dragging]);
  const reserved = useMemo(() => new Set(pins.roots.flatMap((pin) => [...familyIndex.family(pinIdentity(pin))])), [familyIndex, pins.roots]);
  const tasks = useMemo(() => board.tasks.filter((t) => repos.includes(t.repo_path) && (controls.showArchived || !t.archived)), [board.tasks, controls.showArchived, repos]);
  const sessionTasks = useMemo(
    () => board.tasks.filter((t) => reserved.has(lineageKey(t)) || (repos.includes(t.repo_path) && (controls.showArchived || !t.archived))),
    [board.tasks, reserved, controls.showArchived, repos],
  );
  const { items: sessionItems, currentTasks: currentSessionTasks } = useSessionItemsForTasks(sessionTasks, controls.showArchived, controls.showSessions, board.tasks);
  const sessionRefs = useMemo(
    () => sessionItems.filter((item) => !item.archived).map((item) => ({ repo_path: item.repo_path, task_slug: item.task_slug, id: item.id })),
    [sessionItems],
  );
  const observations = useSessionObservations(sessionRefs, controls.showSessions);
  const superseded = useMemo(() => supersededSessionKeys(sessionItems), [sessionItems]);
  const sessionsByTask = useMemo(() => {
    const map = new Map<string, SessionListItem[]>();
    for (const item of sessionItems) {
      const key = taskIdentityKey(item.repo_path, item.task_slug);
      const list = map.get(key) ?? [];
      list.push(item);
      map.set(key, list);
    }
    for (const [key, list] of map) map.set(key, orderSessionListItems(list, observations, DEFAULT_TASK_SESSION_SORT));
    return map;
  }, [sessionItems, observations]);
  const orderedPins = useMemo(() => (previewOrder ? previewOrder.flatMap((key) => pins.roots.find((p) => pinIdentity(p) === key) ?? []) : pins.roots), [pins.roots, previewOrder]);
  const projection = useMemo(
    () =>
      projectTaskCollection({
        tasks: board.tasks,
        query: controls.query,
        statusFilter: controls.statusFilter,
        playbookFilter: controls.playbookFilter,
        showSessions: controls.showSessions,
        showArchived: controls.showArchived,
        sort: controls.sort,
        activity,
        sessionsByTask,
        currentSessionTasks,
        locations,
        pins: orderedPins,
        ordinaryRepos: repos,
        repoStates: board.repos,
        configuredRepos: new Set(knownRepos.filter((repo) => configuredPinRepo(repo, knownRepos, configuredHosts))),
        expanded,
      }),
    [
      board.tasks,
      board.repos,
      orderedPins,
      expanded,
      controls.query,
      controls.statusFilter,
      controls.playbookFilter,
      controls.showSessions,
      controls.sort,
      activity,
      sessionsByTask,
      currentSessionTasks,
      locations,
      controls.showArchived,
      knownRepos,
      repos,
      configuredHosts,
    ],
  );
  const [selection, setSelection] = useState<{ key: string; scopeKey: string; owner?: string }>({ key: "", scopeKey });
  const candidate = selection.scopeKey === scopeKey || projection.visibleRows.some((r) => r.key === selection.key && r.section === "pinned") ? selection.key : "";
  const previousIndex = useRef(0);
  const selectionAnchor = !projection.visibleRows.some((r) => r.key === candidate) && candidate && selection.owner ? selection.owner : candidate;
  const selectedKey = reconcileTaskListSelection(projection.visibleRows, selectionAnchor, selection.scopeKey === scopeKey ? previousIndex.current : 0, familyIndex);
  previousIndex.current = Math.max(
    0,
    projection.visibleRows.findIndex((r) => r.key === selectedKey),
  );
  useEffect(() => {
    if ((selectedKey && selection.key !== selectedKey) || selection.scopeKey !== scopeKey) setSelection({ key: selectedKey, scopeKey });
  }, [selectedKey, scopeKey, selection.key, selection.scopeKey]);
  const selectedRef = useRef(selectedKey);
  selectedRef.current = selectedKey;
  const select = (key: string) => {
    selectedRef.current = key;
    const row = projection.visibleRows.find((r) => r.key === key);
    setSelection({ key, scopeKey, owner: row?.kind === "session" ? row.owner : undefined });
  };
  const ordinaryStates = Object.fromEntries(repos.flatMap((repo) => (board.repos[repo] ? [[repo, board.repos[repo]]] : [])));
  const loaded = repos.length === 0 || (Object.keys(ordinaryStates).length === new Set(repos).size && Object.values(ordinaryStates).some((s) => s.loaded));
  const togglePin = (key: string) => {
    if (dragging) return;
    const existing = pins.roots.find((pin) => pinIdentity(pin) === key);
    if (existing) {
      pins.commit(pins.roots.filter((pin) => pinIdentity(pin) !== key));
      return;
    }
    const target = projection.visibleRows.find((r) => r.key === key);
    if (target?.kind !== "task" || target.availability !== "current" || target.row.task.parent_task) return;
    const task = target.row.task;
    const loc = locations.get(task.repo_path);
    if (!loc || !task.name) return;
    const family = familyIndex.family(key);
    setExpanded((previous) => {
      const next = { ...previous };
      for (const row of projection.ordinaryRows)
        if (row.kind === "task" && family.has(row.key) && familyIndex.children.has(row.key) && next[row.key] === undefined) next[row.key] = true;
      return next;
    });
    pins.commit([
      ...pins.roots,
      { repoKey: task.repo_path, taskSlug: task.slug, recognition: { taskName: task.name, repositoryName: loc.repositoryLabel, serverLabel: loc.serverLabel } },
    ]);
  };
  const toggleDisclosure = (key: string) => setExpanded((prev) => ({ ...prev, [key]: !prev[key] }));
  return {
    ...projection,
    togglePin,
    toggleDisclosure,
    controls,
    pins,
    expanded,
    setExpanded,
    dragging,
    setDragging,
    setPreviewOrder,
    board,
    activity,
    locations,
    readRepos,
    observations,
    superseded,
    selectedKey,
    selectedRef,
    select,
    tasks,
    loaded,
    ordinaryStates,
  };
}
