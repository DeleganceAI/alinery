import { type KeyboardEvent, type PointerEvent, type ReactNode, useId } from "react";
import { PullRequestIndicator } from "../PullRequestIndicator";
import { hasAcknowledgedExit, sessionListItemKey, sessionUpdatedAt } from "../sessionAttention";
import { formatAbsolute, formatAge, harnessDisplayName, StatusDot, sessionKindLabel, TaskActivityIndicators } from "../shared";
import type { BoardTask, PullRequestSnapshot, SessionListItem, SessionObservation, TaskActivitySession, TaskActivitySummary } from "../types";
import type { TaskLocation } from "./taskListLocation";
import {
  firstSortDirection,
  playbookLabel,
  type SortDirection,
  TASK_COLUMNS,
  type TaskColumn,
  type TaskListSection,
  type TaskListVisibleRow,
  type TaskSort,
} from "./taskListModel";

// Pinned and ordinary rows share the one header row.
const headerId = (_section: TaskListSection, field: string) => `task-col-${field}`;
export function TaskListColGroup() {
  return (
    <colgroup>
      {TASK_COLUMNS.map((column) => (
        <col key={column.field} className={column.className} />
      ))}
      <col className="task-col-pr" />
      <col className="task-col-actions" />
    </colgroup>
  );
}
export function TaskListHeaders({ sort, chooseSort }: { sort: TaskSort; chooseSort: (column: TaskColumn, direction: SortDirection) => void }) {
  return (
    <thead>
      <tr>
        {TASK_COLUMNS.map((column) => {
          const { field, label, className } = column;
          const active = sort.field === field;
          const nextDirection = active ? (sort.direction === "asc" ? "desc" : "asc") : firstSortDirection(field);
          return (
            <th
              key={field}
              id={headerId("ordinary", field)}
              scope="col"
              className={className}
              aria-sort={active ? (sort.direction === "asc" ? "ascending" : "descending") : undefined}
            >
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
        <th id={headerId("ordinary", "pr")} scope="col" className="task-col-pr" title="Pull request">
          PR
        </th>
        <th id={headerId("ordinary", "actions")} scope="col" className="task-col-actions">
          <span className="sr-only">Actions</span>
        </th>
      </tr>
    </thead>
  );
}
function activateRow(event: KeyboardEvent<HTMLTableRowElement>, open: () => void) {
  if (event.target !== event.currentTarget || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || (event.key !== " " && event.key !== "Enter")) return;
  event.preventDefault();
  event.stopPropagation();
  open();
}
/** Existing focus/hover detail treatment; labels truncate but exact location never does. */
export function TaskLocationDetail({ label, context }: { label: string; context: string }) {
  const id = useId();
  return (
    <span className="hover-tip-host task-location-detail">
      <button
        type="button"
        className="task-location-button"
        aria-describedby={id}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === " " || event.key === "Enter" || event.key.startsWith("Arrow")) event.stopPropagation();
        }}
      >
        {label}
      </button>
      <span id={id} role="tooltip" className="hover-tip">
        {context}
      </span>
    </span>
  );
}
type RowInteraction = {
  rowKey: string;
  rootKey: string | null;
  selected: boolean;
  onSelect: () => void;
  onOpen: () => void;
  /** Pinned rows only: a press that may become a drag of the row's family. */
  onPointerDown?: (event: PointerEvent<HTMLTableRowElement>) => void;
};
export function TaskListTaskRow({
  task: t,
  depth,
  parentHidden,
  parentName,
  lineageContext,
  section,
  current,
  location,
  summary,
  now,
  controls,
  actions,
  pullRequest,
  statusLabels,
  rowKey,
  rootKey,
  selected,
  onSelect,
  onOpen,
  onPointerDown,
  onOpenActiveSession,
}: {
  /** The Status column has room for the state in words. */
  statusLabels: boolean;
  task: BoardTask;
  depth: number;
  parentHidden: boolean;
  parentName?: string;
  lineageContext?: string;
  section: TaskListSection;
  current: boolean;
  location?: TaskLocation;
  summary: TaskActivitySummary;
  now: number;
  controls: ReactNode;
  actions: ReactNode;
  pullRequest?: PullRequestSnapshot;
  onOpenActiveSession: (session: TaskActivitySession) => void;
} & RowInteraction) {
  const updated = t.updated || t.created;
  const activeSession = summary.active_session;
  const playbook = playbookLabel(t);
  const parent = t.parent_task ? `Child of ${parentName ?? t.parent_task}` : "";
  const detail = `${lineageContext ? `Lineage: ${lineageContext} · ` : ""}${t.branch}${parent ? ` · ${parent}` : ""} · Playbook: ${playbook} · Sessions: ${t.session_count} · Created: ${formatAbsolute(t.created)} · Updated: ${formatAbsolute(updated)}${location ? ` · Repository: ${location.repositoryLabel} · Server: ${location.serverLabel} · ${location.fullContext}` : ""}`;
  const active = (compact = false) =>
    activeSession ? (
      <button
        type="button"
        disabled={!current}
        className="badge res active-session-action"
        aria-label={compact ? `Open ${activeSession.step_title} session (compact)` : undefined}
        title={`Open ${activeSession.step_title} session`}
        onKeyDown={(event) => {
          if (event.key === " " || event.key === "Enter") event.stopPropagation();
        }}
        onClick={(event) => {
          event.stopPropagation();
          onOpenActiveSession(activeSession);
        }}
      >
        {activeSession.step_title}
      </button>
    ) : (
      <span className="dim">—</span>
    );
  const cell = (field: string) => headerId(section, field);
  return (
    <tr
      data-row-key={rowKey}
      data-family-key={rootKey ?? undefined}
      aria-label={lineageContext ? `${t.name}, lineage: ${lineageContext}` : undefined}
      className={`${selected ? "sel" : ""}${t.archived ? " row-archived" : ""}${current ? "" : " task-last-known"}`}
      tabIndex={selected ? 0 : -1}
      aria-current={selected || undefined}
      onFocus={onSelect}
      onPointerDown={onPointerDown}
      onKeyDown={(event) =>
        activateRow(event, () => {
          onSelect();
          if (current) onOpen();
        })
      }
      onClick={() => {
        onSelect();
        if (current) onOpen();
      }}
    >
      <td headers={cell("name")} className={`task-col-name task-name-cell${depth ? " nested" : ""}`} style={{ ["--task-depth" as string]: Math.min(depth, 3) }}>
        <span className="task-name-line">
          <span className="task-family-controls">{controls}</span>
          <span className="task-name-text" title={t.name}>
            {t.name}
          </span>
          {t.archived && <span className="pill task-archived">Archived</span>}
          {t.draft && <span className="pill">Draft</span>}
        </span>
        {!current && <span className="task-availability">Last known — unavailable</span>}
        <span className="task-subline" title={detail}>
          <TaskLocationDetail label={t.branch || "Task details"} context={detail} />
          {parentHidden && <span className="task-parent-context">{parent}</span>}
          <span className="task-compact-meta">{`Playbook: ${playbook} · Sessions: ${t.session_count} · Created: ${formatAge(t.created, now)} · Updated: ${formatAge(updated, now)}`}</span>
          <span className="task-compact-location">
            {location && (
              <>
                <span>Repository: {location.repositoryLabel}</span>
                <span>Server: {location.serverLabel}</span>
              </>
            )}
          </span>
          <span className="task-compact-active">Active session: {active(true)}</span>
        </span>
      </td>
      <td headers={cell("status")} className="task-col-status status-col">
        <TaskActivityIndicators activity={summary} labeled={statusLabels} />
      </td>
      <td headers={cell("active")} className="task-col-active">
        {active()}
      </td>
      <td headers={cell("playbook")} className="task-col-playbook">
        <span className="task-playbook" title={playbook}>
          {playbook}
        </span>
      </td>
      <td headers={cell("sessions")} className="task-col-sessions num-col">
        {t.session_count}
      </td>
      <td headers={cell("created")} className="age-cell task-col-created age-col" title={formatAbsolute(t.created)}>
        {formatAge(t.created, now)}
      </td>
      <td headers={cell("updated")} className="age-cell task-col-updated age-col" title={formatAbsolute(updated)}>
        {formatAge(updated, now)}
      </td>
      <td headers={cell("repository")} className="task-col-repository">
        {location && <TaskLocationDetail label={location.repositoryLabel} context={location.fullContext} />}
      </td>
      <td headers={cell("server")} className="task-col-server">
        {location && <TaskLocationDetail label={location.serverLabel} context={location.fullContext} />}
      </td>
      <td headers={cell("pr")} className="task-col-pr">
        <PullRequestIndicator snapshot={pullRequest} compact />
      </td>
      <td headers={cell("actions")} className="task-col-actions">
        {actions}
      </td>
    </tr>
  );
}
/**
 * A row's cells after Name, one per column, so a rule that hides a column hides it in every row. A cell spanning the
 * columns instead would add a column for each one the stylesheet hides, and Name would share the room with them.
 */
function TaskListRowCells({ section, content, actions }: { section: TaskListSection; content?: (field: string) => ReactNode; actions?: ReactNode }) {
  return (
    <>
      {TASK_COLUMNS.slice(1).map((column) => (
        <td key={column.field} headers={headerId(section, column.field)} className={column.className}>
          {content?.(column.field)}
        </td>
      ))}
      <td headers={headerId(section, "pr")} className="task-col-pr" />
      <td headers={headerId(section, "actions")} className="task-col-actions">
        {actions}
      </td>
    </>
  );
}
export function TaskListUnavailableRow({
  visible,
  location,
  controls,
  actions,
  recovery,
  selected,
  onSelect,
  onPointerDown,
}: {
  visible: Extract<TaskListVisibleRow, { kind: "unavailable" }>;
  location?: TaskLocation;
  controls: ReactNode;
  actions: ReactNode;
  recovery: ReactNode;
  selected: boolean;
  onSelect: () => void;
  onPointerDown?: RowInteraction["onPointerDown"];
}) {
  const { pin, reason } = visible;
  return (
    <tr
      data-row-key={visible.key}
      data-family-key={visible.rootKey}
      tabIndex={selected ? 0 : -1}
      className={`task-unavailable-row${selected ? " sel" : ""}`}
      aria-current={selected || undefined}
      onFocus={onSelect}
      onPointerDown={onPointerDown}
      onClick={onSelect}
      onKeyDown={(event) => activateRow(event, onSelect)}
    >
      <td headers={headerId("pinned", "name")} className="task-col-name task-name-cell">
        <span className="task-name-line">
          <span className="task-family-controls">{controls}</span>
          <span className="task-name-text">{pin.recognition.taskName}</span>
        </span>
        <span className="task-availability">
          {reason === "missing" ? "Task unavailable" : "Unavailable"}
          {reason === "not-root" ? " — no longer a root task" : ""}
        </span>
        <span className="task-subline">
          <TaskLocationDetail
            label={`Repository: ${location?.repositoryLabel ?? pin.recognition.repositoryName} · Server: ${location?.serverLabel ?? pin.recognition.serverLabel}`}
            context={location?.fullContext ?? pin.repoKey}
          />
          {recovery}
        </span>
      </td>
      <TaskListRowCells
        section="pinned"
        content={(field) =>
          field === "repository"
            ? (location?.repositoryLabel ?? pin.recognition.repositoryName)
            : field === "server"
              ? (location?.serverLabel ?? pin.recognition.serverLabel)
              : null
        }
        actions={actions}
      />
    </tr>
  );
}
export function TaskListSessionRow({
  item,
  obs,
  superseded,
  now,
  section,
  current,
  rowKey,
  rootKey,
  selected,
  onSelect,
  onOpen,
  onPointerDown,
}: { item: SessionListItem; obs: SessionObservation | undefined; superseded: Set<string>; now: number; section: TaskListSection; current: boolean } & RowInteraction) {
  const openable = current && Boolean(item.task_worktree) && !item.archived;
  const title = item.name || item.step_title || sessionKindLabel(item);
  const updated = sessionUpdatedAt(item);
  const open = () => {
    onSelect();
    if (openable) onOpen();
  };
  return (
    <tr
      data-row-key={rowKey}
      data-family-key={rootKey ?? undefined}
      className={`task-session-row${selected ? " sel" : ""}${item.archived ? " row-archived" : ""}${openable ? "" : " disabled"}`}
      tabIndex={selected ? 0 : -1}
      aria-current={selected || undefined}
      onFocus={onSelect}
      onPointerDown={onPointerDown}
      onKeyDown={(event) => activateRow(event, open)}
      onClick={(event) => {
        event.stopPropagation();
        open();
      }}
    >
      <td headers={headerId(section, "name")} className="task-session-cell">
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
          {!current && <span>Last known — unavailable</span>}
          <span className="task-session-meta">
            <span title={sessionKindLabel(item)}>{sessionKindLabel(item)}</span>
            <span title={`Agent: ${harnessDisplayName(item.harness)}${item.model ? ` · ${item.model}` : ""}`}>{harnessDisplayName(item.harness)}</span>
            <span title={formatAbsolute(updated)}>{formatAge(updated, now)}</span>
          </span>
        </span>
      </td>
      <TaskListRowCells section={section} />
    </tr>
  );
}
