import { Archive, ChevronDown, ChevronRight, Pin, PinOff, SlidersHorizontal, X } from "lucide-react";
import { type PointerEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ActionMenu, type ActionMenuItem } from "../ActionMenu";
import { type ArchiveTaskPhase, archiveBoardTask } from "../archiveTask";
import { ORB_STATE } from "../Indicators";
import { ArchiveFilter, ListToolbar, SessionsToggle } from "../ListToolbar";
import type { TaskPreset } from "../onboarding";
import { PlaybookStarterDeck } from "../PlaybookStarterDeck";
import { sessionListItemKey } from "../sessionAttention";
import {
  ArchiveTaskModal,
  Checkbox,
  Dialog,
  EMPTY_TASK_ACTIVITY,
  EmptyState,
  InlineStatus,
  LoadingState,
  RepoLinkNotices,
  RepoReconnectButton,
  taskKey,
  useMinuteNow,
} from "../shared";
import type { BoardNav, BoardTask, PlaybookRef, SessionListItem, TaskActivitySession } from "../types";
import { useTaskPullRequests } from "../useTaskPullRequests";
import { TaskListColGroup, TaskListHeaders, TaskListSessionRow, TaskListTaskRow, TaskListUnavailableRow } from "./TaskListRows";
import { pinRecoveryEligibility } from "./taskListLocation";
import {
  firstSortDirection,
  lineageKey,
  loadHiddenTaskColumns,
  NO_ACTIVITY,
  type SortDirection,
  STATUS_LABELS,
  STATUS_ORDER,
  TASK_COLUMNS,
  TASK_HIDDEN_COLUMNS_STORAGE_KEY,
  TASK_TOGGLE_COLUMNS,
  type TaskColumn,
  type TaskListVisibleRow,
  taskIdentityKey,
  taskListActionTarget,
} from "./taskListModel";
import { pinIdentity } from "./taskListPins";
import { type TaskListInputs, useTaskListController } from "./useTaskListController";
import { useTaskPinDrag } from "./useTaskPinDrag";
import "./TaskList.css";

export { flattenTaskRows, type TaskListRow } from "./taskListModel";

type ErrState = { msg: string; detail: string } | null;
export function TaskList({
  allRepos,
  onOpen,
  onDuplicate,
  registerNav,
  onOpenActiveSession,
  onOpenSession,
  onCreate,
  onReplayOnboarding,
  ...inputs
}: TaskListInputs & {
  allRepos: boolean;
  onOpen: (task: BoardTask) => void;
  onDuplicate: (task: BoardTask) => void;
  registerNav: (nav: BoardNav | null) => void;
  onOpenActiveSession: (task: BoardTask, session: TaskActivitySession) => void;
  onOpenSession: (item: SessionListItem) => void;
  onCreate: (initialPlaybook?: PlaybookRef, initialPreset?: TaskPreset) => void;
  onReplayOnboarding?: () => void;
}) {
  const c = useTaskListController(inputs);
  const { controls, board, activity, observations, superseded, selectedKey } = c;
  const { query, statusFilter, playbookFilter, showArchived, showSessions, sort, resetFilters } = controls;
  const [err, setErr] = useState<ErrState>(null);
  const [pendingArchive, setPendingArchive] = useState<BoardTask | null>(null);
  const [hiddenColumns, setHiddenColumns] = useState(loadHiddenTaskColumns);
  const [customizing, setCustomizing] = useState(false);
  const showColumn = (field: string, shown: boolean) => {
    const next = shown ? hiddenColumns.filter((hidden) => hidden !== field) : [...hiddenColumns, field];
    setHiddenColumns(next);
    try {
      window.localStorage.setItem(TASK_HIDDEN_COLUMNS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* The choice still holds for this visit. */
    }
  };
  // A hidden column asks GitHub nothing.
  const pullRequests = useTaskPullRequests(
    hiddenColumns.includes("pr")
      ? []
      : [...c.pinnedRows, ...c.ordinaryRows].flatMap((row) =>
          row.kind === "task" && row.availability === "current" && !row.row.task.draft ? [{ repoPath: row.row.task.repo_path, taskSlug: row.row.task.slug }] : [],
        ),
  );
  const now = useMinuteNow();
  const collectionRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<{ key: string; role: string } | null>(null);
  const latest = useRef(c);
  latest.current = c;
  const drag = useTaskPinDrag({
    order: c.pins.roots.map(pinIdentity),
    repositorySignature: JSON.stringify([[...c.readRepos].sort(), [...inputs.knownRepos].sort(), Object.keys(inputs.configuredHosts).sort()]),
    nameOf: (key) => {
      const row = latest.current.visibleRows.find((r) => r.key === key);
      return row?.kind === "task" ? row.row.task.name : (latest.current.pins.roots.find((p) => pinIdentity(p) === key)?.recognition.taskName ?? "Task");
    },
    collection: collectionRef,
    onCommit: (order) => latest.current.pins.commit(order.flatMap((key) => latest.current.pins.roots.find((p) => pinIdentity(p) === key) ?? [])),
    onActiveChange: c.setDragging,
    onPreview: c.setPreviewOrder,
  });
  const currentTarget = (key: string) => (drag.isActive() || latest.current.dragging ? undefined : taskListActionTarget(latest.current.visibleRows, key));
  const openRow = (key: string) => {
    const row = currentTarget(key);
    if (row?.kind === "task") onOpen(row.row.task);
    if (row?.kind === "session" && row.item.task_worktree && !row.item.archived) onOpenSession(row.item);
  };
  const chooseSort = (column: TaskColumn, direction: SortDirection) => controls.change("sort", { field: column.field, direction });
  useEffect(() => {
    void import("./TaskDetail");
  }, []);
  // Reveal the rendered selection across both tables; scrolling does not transfer DOM focus.
  useEffect(() => {
    if (selectedKey) collectionRef.current?.querySelector("tr.sel")?.scrollIntoView?.({ block: "nearest" });
  }, [selectedKey]);
  const rowNode = (key: string) => [...(collectionRef.current?.querySelectorAll<HTMLElement>("[data-row-key]") ?? [])].find((node) => node.dataset.rowKey === key);
  // Restore only explicit interaction focus, never steal focus for incoming activity or a sort.
  useLayoutEffect(() => {
    const wanted = pendingFocus.current;
    if (!wanted) return;
    pendingFocus.current = null;
    const row = rowNode(wanted.key);
    const target =
      row?.querySelector<HTMLElement>(`[data-control="${wanted.role}"]`) ??
      row ??
      collectionRef.current?.querySelector<HTMLElement>("tr.sel") ??
      collectionRef.current?.querySelector<HTMLElement>("input[type=search]");
    target?.focus({ preventScroll: true });
    // A pin transfer can keep selectedKey unchanged while moving to the other table.
    // Reveal this resolved destination only for the explicit interaction, not background updates.
    target?.scrollIntoView?.({ block: "nearest" });
  });
  useEffect(() => {
    registerNav({
      moveRow: (d) => {
        if (drag.isActive() || latest.current.dragging) return;
        const rows = latest.current.visibleRows;
        const index = Math.max(
          0,
          rows.findIndex((r) => r.key === latest.current.selectedRef.current),
        );
        const row = rows[Math.max(0, Math.min(index + d, rows.length - 1))];
        if (!row) return;
        latest.current.select(row.key);
        // A row holding keyboard focus hands it to the row j, k and the arrow keys moved to, so Enter and Space act on the
        // selection. Focus anywhere else (the toolbar, a dialog, a row's own control) stays where it is.
        const focused = document.activeElement;
        if (!(focused instanceof HTMLElement && focused.matches("tr[data-row-key]") && collectionRef.current?.contains(focused))) return;
        rowNode(row.key)?.focus({ preventScroll: true });
      },
      moveCol: () => {},
      openSelected: () => openRow(latest.current.selectedRef.current),
      duplicateSelected: () => {
        const row = currentTarget(latest.current.selectedRef.current);
        if (row?.kind === "task") onDuplicate(row.row.task);
      },
      archiveSelected: () => {
        const row = currentTarget(latest.current.selectedRef.current);
        if (row?.kind === "task") setPendingArchive(row.row.task);
      },
    });
    return () => registerNav(null);
  });
  const confirmArchive = async (removeWt: boolean, onPhase: (phase: ArchiveTaskPhase) => void) => {
    if (!pendingArchive) return;
    const row = currentTarget(lineageKey(pendingArchive));
    if (row?.kind !== "task") {
      setPendingArchive(null);
      setErr({
        msg: "Archive cancelled: this task is no longer available in the list.",
        detail: "Its visibility or connection changed. Restore the task's current row before trying again.",
      });
      return;
    }
    const failure = await archiveBoardTask(row.row.task, removeWt, onPhase);
    setPendingArchive(null);
    if (failure) setErr(failure);
  };
  const pinControls = (visible: TaskListVisibleRow): ReactNode => {
    if (visible.kind === "session") return null;
    const pinnedRoot = visible.section === "pinned" && visible.rootKey === visible.key;
    const task = visible.kind === "task" ? visible.row.task : null;
    const name = task?.name ?? (visible.kind === "unavailable" ? visible.pin.recognition.taskName : "");
    const children = visible.kind === "task" && c.familyIndex.children.has(visible.key);
    const expanded = Boolean(c.expanded[visible.key]);
    return (
      <>
        {pinnedRoot && (
          <button
            type="button"
            className="task-reorder-handle"
            data-control="reorder"
            aria-label={`Reorder ${name} family`}
            aria-describedby="task-pin-reorder-instructions"
            aria-pressed={drag.state?.source === visible.key}
            onPointerDown={(event) => drag.onPointerDown(visible.key, event)}
            onKeyDown={(event) => drag.onKeyDown(visible.key, event)}
            onKeyUp={(event) => {
              if (event.key === " ") {
                event.preventDefault();
                event.stopPropagation();
              }
            }}
            onClick={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
          />
        )}
        {/* Says why this row leads the table whatever the sort. */}
        {pinnedRoot && (
          <button
            type="button"
            data-control="unpin"
            className="task-icon-control task-pinned-mark"
            aria-label={`Unpin ${name}`}
            disabled={c.dragging}
            onKeyDown={(event) => {
              if (event.key === " " || event.key === "Enter") event.stopPropagation();
            }}
            onClick={(event) => {
              event.stopPropagation();
              c.select(visible.key);
              pendingFocus.current = { key: visible.key, role: "menu" };
              c.togglePin(visible.key);
            }}
          >
            <Pin size={14} fill="currentColor" aria-hidden="true" />
          </button>
        )}

        {visible.section === "pinned" && children && (
          <button
            type="button"
            data-control="disclosure"
            className="task-icon-control"
            aria-label={`${expanded ? "Collapse" : "Expand"} ${name} children`}
            aria-expanded={expanded}
            onKeyDown={(event) => {
              if (event.key === " " || event.key === "Enter") event.stopPropagation();
            }}
            onClick={(event) => {
              event.stopPropagation();
              pendingFocus.current = { key: visible.key, role: "disclosure" };
              c.toggleDisclosure(visible.key);
            }}
          >
            {expanded ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />}
          </button>
        )}
      </>
    );
  };
  const rowActions = (visible: TaskListVisibleRow): ReactNode => {
    if (visible.kind === "session") return null;
    const pinnedRoot = visible.section === "pinned" && visible.rootKey === visible.key;
    const task = visible.kind === "task" && visible.availability === "current" ? visible.row.task : null;
    const items: ActionMenuItem[] = [];
    if (pinnedRoot || (task && !task.parent_task))
      items.push({
        label: pinnedRoot ? "Unpin" : "Pin",
        icon: pinnedRoot ? <PinOff size={16} aria-hidden="true" /> : <Pin size={16} aria-hidden="true" />,
        disabled: c.dragging,
        onSelect: () => {
          c.select(visible.key);
          pendingFocus.current = { key: visible.key, role: "menu" };
          c.togglePin(visible.key);
        },
      });
    if (task && !task.archived) items.push({ label: "Archive", icon: <Archive size={16} aria-hidden="true" />, danger: true, onSelect: () => setPendingArchive(task) });
    if (!items.length) return null;
    return <ActionMenu label={`${task?.name ?? (visible.kind === "unavailable" ? visible.pin.recognition.taskName : visible.row.task.name)} actions`} items={items} />;
  };
  // The list's scope and its pinned families name one repository, so its rows would repeat one Repository and one Server
  // down the list. The table drops those two columns then, and Status takes some of their room to say each state in
  // words. Decided from what the list can show, not from the rows on screen: a search must not make columns come and go.
  const oneLocation = new Set([...inputs.repos, ...c.pins.roots.map((pin) => pin.repoKey)]).size <= 1;
  const renderRow = (visible: TaskListVisibleRow) => {
    const root = visible.rootKey;
    const common = {
      rowKey: visible.key,
      rootKey: visible.rootKey,
      selected: selectedKey === visible.key,
      onSelect: () => c.select(visible.key),
      onOpen: () => openRow(visible.key),
      onPointerDown: visible.section === "pinned" && root ? (event: PointerEvent<HTMLTableRowElement>) => drag.onRowPointerDown(root, event) : undefined,
    };
    if (visible.kind === "unavailable") {
      const recovery = pinRecoveryEligibility(
        visible.pin.repoKey,
        inputs.knownRepos,
        inputs.configuredHosts,
        inputs.hostStates,
        board.repos[visible.pin.repoKey],
        visible.reason === "missing",
      );
      return (
        <TaskListUnavailableRow
          key={visible.key}
          {...common}
          visible={visible}
          location={c.locations.get(visible.pin.repoKey)}
          controls={pinControls(visible)}
          actions={rowActions(visible)}
          recovery={
            recovery && visible.reason !== "not-root" ? (
              <span onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
                <RepoReconnectButton repo={visible.pin.repoKey} disabled={recovery.disabled} />
              </span>
            ) : null
          }
        />
      );
    }
    if (visible.kind === "session")
      return (
        <TaskListSessionRow
          key={visible.key}
          {...common}
          section={visible.section}
          current={visible.currentness}
          item={visible.item}
          obs={observations[sessionListItemKey(visible.item)]}
          superseded={superseded}
          now={now}
        />
      );
    const task = visible.row.task;
    return (
      <TaskListTaskRow
        key={visible.key}
        {...common}
        {...visible.row}
        statusLabels={oneLocation}
        section={visible.section}
        current={visible.availability === "current"}
        location={c.locations.get(task.repo_path)}
        pullRequest={pullRequests[`${task.repo_path}:${task.slug}`]}
        lineageContext={c.familyIndex.lineage(visible.key).join(" › ")}
        parentName={task.parent_task ? c.taskNames.get(taskIdentityKey(task.repo_path, task.parent_task)) : undefined}
        controls={pinControls(visible)}
        actions={rowActions(visible)}
        summary={activity[taskKey(task)] ?? EMPTY_TASK_ACTIVITY}
        now={now}
        onOpenActiveSession={(session) => {
          const row = currentTarget(visible.key);
          if (row?.kind === "task") {
            const active = latest.current.activity[taskKey(row.row.task)]?.active_session;
            if (active?.id === session.id) onOpenActiveSession(row.row.task, active);
          }
        }}
      />
    );
  };
  const unreachable = Object.values(c.ordinaryStates).some((state) => !state.loaded || !state.reachable || state.stale);
  const starter = c.loaded && !unreachable && !c.filtered && !c.pins.roots.length && !board.tasks.some((t) => inputs.repos.includes(t.repo_path)) && !err;
  const sortColumn = TASK_COLUMNS.find((column) => column.field === sort.field) ?? TASK_COLUMNS[0];
  // "Ordinary" sets these rows apart from pinned families. With nothing pinned they are simply the tasks.
  const pinned = c.pinnedRows.length > 0;
  const noun = pinned ? "ordinary tasks" : "tasks";
  const countNoun = c.ordinaryTotal === 1 ? noun.slice(0, -1) : noun;
  return (
    <section className="listwrap collection-view task-list-view">
      <p id="task-pin-reorder-instructions" className="sr-only">
        Space picks up or drops a family. Up and Down move it. Escape cancels.
      </p>
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {drag.announcement}
      </div>
      <div className="collection-heading">
        <h1 className="view-title">Tasks</h1>
        {!starter && (
          <button type="button" className="btn small" onClick={() => onCreate()}>
            New task
          </button>
        )}
      </div>
      {c.pins.readWarning && <InlineStatus tone="warning">{c.pins.readWarning}</InlineStatus>}
      {c.pins.duplicateRecovery && <InlineStatus tone="warning">Duplicate saved pins were recovered using their first position.</InlineStatus>}
      {c.pins.saveFailed && (
        <InlineStatus
          tone="warning"
          action={
            <button type="button" className="btn small" disabled={c.dragging} onClick={c.pins.retrySave}>
              Retry save
            </button>
          }
        >
          Pin changes could not be saved and may not survive restart.
        </InlineStatus>
      )}
      {err && (
        <InlineStatus tone="error" detail={err.detail}>
          {err.msg}
        </InlineStatus>
      )}
      <div className="task-collection-scroll" ref={collectionRef}>
        <ListToolbar
          label="Tasks"
          countLabel={countNoun}
          searchLabel={noun}
          scopeDescription={pinned ? "Search, status, playbook and archive filters apply to ordinary tasks in this repository scope. Show Sessions affects both areas." : undefined}
          query={query}
          onQueryChange={(v) => controls.change("query", v)}
          shown={c.ordinaryShown}
          total={c.ordinaryTotal}
          filtered={c.filtered}
          onReset={resetFilters}
        >
          <label>
            <span>Status</span>
            <select value={statusFilter} onChange={(e) => controls.change("statusFilter", e.currentTarget.value)}>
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
            <select value={playbookFilter} onChange={(e) => controls.change("playbookFilter", e.currentTarget.value)}>
              <option value="">All playbooks</option>
              {c.playbookOptions.map((playbook) => (
                <option key={playbook} value={playbook}>
                  {playbook}
                </option>
              ))}
            </select>
          </label>
          <label className="task-compact-sort">
            <span>Sort</span>
            <select
              value={sort.field}
              onChange={(e) => {
                const column = TASK_COLUMNS.find((col) => col.field === e.currentTarget.value);
                if (column) chooseSort(column, firstSortDirection(column.field));
              }}
            >
              {TASK_COLUMNS.map((col) => (
                <option key={col.field} value={col.field}>
                  {col.label}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="btn ghost small task-compact-sort"
            aria-label={`Sort ${sortColumn.label} ${sort.direction === "asc" ? "descending" : "ascending"}`}
            title={`Sort ${sort.direction === "asc" ? "descending" : "ascending"}`}
            onClick={() => chooseSort(sortColumn, sort.direction === "asc" ? "desc" : "asc")}
          >
            <span aria-hidden="true">{sort.direction === "asc" ? "↑" : "↓"}</span>
          </button>
          {!allRepos && (
            <ArchiveFilter
              title={`Show archived ${noun} and archived sessions${pinned ? "; pinned tasks remain visible" : ""}.`}
              checkedTitle={`Hide archived ${noun} and archived sessions${pinned ? "; pinned tasks remain visible" : ""}.`}
              checked={showArchived}
              onChange={(v) => controls.change("showArchived", v)}
            />
          )}
          <SessionsToggle checked={showSessions} onChange={(v) => controls.change("showSessions", v)} />
          <button type="button" className="btn ghost small" onClick={() => setCustomizing(true)}>
            <SlidersHorizontal size={14} aria-hidden="true" /> Customize
          </button>
        </ListToolbar>
        <RepoLinkNotices
          repos={board.repos}
          reconnectDisabled={(repo) => pinRecoveryEligibility(repo, inputs.knownRepos, inputs.configuredHosts, inputs.hostStates, board.repos[repo])?.disabled ?? true}
        />
        {!c.loaded && <LoadingState label={`Loading ${noun}`} state={ORB_STATE} />}
        {starter ? (
          <div className="task-list-starter">
            <PlaybookStarterDeck onCreate={onCreate} onReplayOnboarding={onReplayOnboarding} />
          </div>
        ) : c.loaded && c.ordinaryShown === 0 ? (
          <div className="task-list-no-matches">
            <EmptyState
              title={c.filtered ? `No ${noun} match these filters.` : `No ${noun} in this repository scope.`}
              hint={c.filtered && c.ordinaryTotal > 0 ? `Clear filters to show ${c.ordinaryTotal} ${countNoun}.` : undefined}
            />
          </div>
        ) : null}
        <div className="task-table-wrap">
          {/* The stylesheet hides a listed column, the way it already drops columns at narrow widths. */}
          <table className="task-table sticky-head" aria-label="Tasks" data-hidden={hiddenColumns.join(" ")} data-one-location={oneLocation || undefined}>
            <TaskListColGroup />
            <TaskListHeaders sort={sort} chooseSort={chooseSort} />
            {/* Pinned families lead the table in the user's own order, whatever the sort and filters say. */}
            {c.pinnedRows.length > 0 && (
              <tbody className="task-pinned-rows" aria-label="Pinned task families">
                {c.pinnedRows.map(renderRow)}
              </tbody>
            )}
            <tbody aria-label="Ordinary tasks">{c.ordinaryRows.map(renderRow)}</tbody>
          </table>
        </div>
      </div>
      {customizing && (
        <Dialog onClose={() => setCustomizing(false)} ariaLabel="Customize columns">
          <div className="mh">
            <span className="mt">Customize columns</span>
            <button type="button" className="x" aria-label="Close" title="Close" onClick={() => setCustomizing(false)}>
              <X size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
          <div className="mb task-column-choices">
            <Checkbox checked disabled onChange={() => {}} label="Name" />
            {TASK_TOGGLE_COLUMNS.map((column) => (
              <Checkbox key={column.field} checked={!hiddenColumns.includes(column.field)} onChange={(shown) => showColumn(column.field, shown)} label={column.label} />
            ))}
            {oneLocation && <span className="dim">Repository and Server show when the list spans more than one repository.</span>}
          </div>
        </Dialog>
      )}
      <ArchiveTaskModal task={pendingArchive} onCancel={() => setPendingArchive(null)} onConfirm={confirmArchive} />
    </section>
  );
}
