import { ArrowUpCircle, Check, ChevronDown, CircleAlert, CircleCheck, FolderPlus, Info, Plus, Search, Server, TriangleAlert, X } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { type OrbState, ThinkingOrb } from "thinking-orbs";
import { AccountMenu } from "./AccountMenu";
import type { ArchiveTaskPhase } from "./archiveTask";
import { confirmDanger } from "./confirm";
import { pickEmptyStateArt } from "./emptyStateArt";
import { gridViewShortcut, gridViewShortcutDigit, trailingTabDigit } from "./gridViews";
import { IdleDot, ORB_SPEED, ORB_STATE, RunningIndicator, StateIcon } from "./Indicators";
import * as ipc from "./ipc";
import { BrandMark } from "./Logo";
import { deriveModelRows } from "./modelFavorites";
import { parseRemoteRepo, repoDisplayPath } from "./remoteRepo";
import { type ObservationDisplayKind, observationDisplayKind, sessionDisplayKind } from "./sessionAttention";
import { useTaskActivityMap } from "./sync/board";
import { listModels } from "./sync/providers";
import { killSession } from "./sync/sessions";
import { useTabPill } from "./tabMotion";
import { toast } from "./toast";
import type {
  AppConfig,
  ArtifactListItem,
  ArtifactTreeNode,
  BoardTask,
  DesktopTeams,
  ExecutionAvailability,
  ExecutionRecord,
  GridViewDefinition,
  LifecycleState,
  PickerPreferences,
  PlaybookCandidate,
  PlaybookRef,
  RepoScope,
  ReviewHandoffRecord,
  SessionDisplayMeta,
  SessionListItem,
  SessionObservation,
  Tab,
  Task,
  TaskActivityMap,
  TaskActivityRef,
  TaskActivityStatus,
  TaskActivitySummary,
  TaskExecutionReply,
  TaskExecutionState,
  UpdateStatus,
} from "./types";
import { useRemoteHosts } from "./useRemoteHosts";
import { isVinculumHarness } from "./vinculumHarness";
import { WindowControls } from "./WindowChrome";

export { isVinculumHarness };

export const ALL_REPOS = "__all_repos__";

export function isDevelopmentProductName(name: string | null | undefined) {
  return name === "Alinery Dev";
}

export function repoName(path: string) {
  return path.split(/[\\/]/).filter(Boolean).pop() || path;
}
export function taskKey(t: BoardTask) {
  return `${t.repo_path}:${t.slug}`;
}

export const playbookRefKey = (reference: PlaybookRef) => `${reference.scope}/${reference.key}`;
export const samePlaybookRef = (left: PlaybookRef | null | undefined, right: PlaybookRef | null | undefined) =>
  left === right || (!!left && !!right && left.scope === right.scope && left.key === right.key);

export const RECOMMENDED_PLAYBOOK: PlaybookRef = { scope: "bundled", key: "superdevelop" };

export function starredPlaybookKeys(preferences: PickerPreferences | undefined): Set<string> {
  if (!preferences) return new Set();
  if (preferences.order.length === 0 && preferences.entries.length === 0) return new Set([playbookRefKey(RECOMMENDED_PLAYBOOK)]);
  return new Set(preferences.entries.filter((entry) => entry.preferred).map((entry) => playbookRefKey(entry.reference)));
}

export function withPlaybookStar(preferences: PickerPreferences, reference: PlaybookRef, starred: boolean): PickerPreferences {
  const entryFor = (ref: PlaybookRef, value: boolean) => ({
    reference: ref,
    hidden: false,
    collapsed: false,
    badge: null,
    color: null,
    last_imported_at_ms: null,
    ...preferences.entries.find((entry) => samePlaybookRef(entry.reference, ref)),
    preferred: value,
  });
  // Persist the initial star on first edit, including an explicit false when it is removed.
  const entries = preferences.order.length === 0 && preferences.entries.length === 0 ? [entryFor(RECOMMENDED_PLAYBOOK, true)] : preferences.entries;
  const entry = entryFor(reference, starred);
  return {
    ...preferences,
    entries: entries.some((item) => samePlaybookRef(item.reference, reference))
      ? entries.map((item) => (samePlaybookRef(item.reference, reference) ? entry : item))
      : [...entries, entry],
  };
}

export function orderPlaybookCandidates(candidates: PlaybookCandidate[], preferences?: PickerPreferences): PlaybookCandidate[] {
  const ranks = new Map(preferences?.order.map((reference, index) => [playbookRefKey(reference), index]));
  const starred = starredPlaybookKeys(preferences);
  return [...candidates].sort((left, right) => {
    const a = playbookRefKey(left.source.reference);
    const b = playbookRefKey(right.source.reference);
    return Number(starred.has(b)) - Number(starred.has(a)) || (ranks.get(a) ?? Number.MAX_SAFE_INTEGER) - (ranks.get(b) ?? Number.MAX_SAFE_INTEGER) || a.localeCompare(b);
  });
}

export function findOwnedArtifactNode(nodes: ArtifactTreeNode[], relativePath: string): ArtifactTreeNode | undefined {
  const visit = (items: ArtifactTreeNode[], parent: string): ArtifactTreeNode | undefined => {
    for (const node of items) {
      if (node.source !== "owned" || node.kind === "attachment" || node.kind === "referenced") continue;
      const path = parent ? `${parent}/${node.label}` : node.label;
      if (node.kind === "owned" && path === relativePath && node.children.length === 0) return node;
      const match = visit(node.children, path);
      if (match) return match;
    }
    return undefined;
  };
  return visit(nodes, "");
}

export function isAllowedLaunchHarness(key: string): boolean {
  return isVinculumHarness(key) || key === "no-harness";
}

export function vinculumDefaultModel(defaults: { harness?: string; model?: string } | null | undefined): string {
  const harness = defaults?.harness?.trim() ?? "";
  if (harness === "" || isAllowedLaunchHarness(harness)) {
    return defaults?.model || "";
  }
  return "";
}

export function harnessDisplayName(harness: string) {
  if (harness === "no-harness") return "Terminal";
  if (isVinculumHarness(harness)) return "Vinculum";
  return "Unsupported";
}

/** A session row's kind label: the sub-task manager, a generic session, or the step it runs. */
export function sessionKindLabel(item: SessionListItem) {
  if (item.subtask_manager) return "Sub-task manager";
  if (item.generic) return "Generic";
  return item.step_title || item.phase || "No step";
}

export function finalizedSubtaskNotice(task: Pick<Task, "archived" | "parent_task" | "subtask_outcome">, parent?: Pick<Task, "name" | "slug"> | null): string {
  if (!task.archived || !task.parent_task || !task.subtask_outcome) return "";
  const parentLabel = parent?.name || task.parent_task;
  return `Finalized into ${parentLabel} as ${task.subtask_outcome.toUpperCase()}. Any open session may be stale. Changes after finalization are not included in the parent snapshot or integrated result.`;
}

export function sameSessionMetas(left: SessionDisplayMeta[], right: SessionDisplayMeta[]) {
  return (
    left.length === right.length &&
    left.every((session, index) => {
      const other = right[index];
      return (
        session.id === other.id &&
        session.name === other.name &&
        session.name_source === other.name_source &&
        session.name_error === other.name_error &&
        session.worktree === other.worktree &&
        session.created === other.created &&
        session.archived === other.archived &&
        session.phase === other.phase &&
        session.harness === other.harness &&
        session.model === other.model &&
        session.playbook === other.playbook &&
        session.execution_id === other.execution_id &&
        session.execution_revision === other.execution_revision &&
        session.generic === other.generic &&
        session.subtask_manager === other.subtask_manager &&
        session.subtask_slug === other.subtask_slug &&
        session.artifact === other.artifact &&
        session.handoff_artifact === other.handoff_artifact &&
        session.prompt_extra === other.prompt_extra &&
        session.prompt === other.prompt &&
        session.started_at === other.started_at &&
        session.status_changed_at === other.status_changed_at &&
        session.ended_at === other.ended_at &&
        session.exit_code === other.exit_code &&
        session.harness_resume_token === other.harness_resume_token &&
        session.resume_of === other.resume_of &&
        session.notification_read_at === other.notification_read_at &&
        session.exit_notification_read_at === other.exit_notification_read_at
      );
    })
  );
}

function sameHandoffRecords(left: ReviewHandoffRecord[], right: ReviewHandoffRecord[]) {
  return (
    left.length === right.length &&
    left.every((record, index) => {
      const other = right[index];
      return (
        record.version === other.version &&
        record.direction === other.direction &&
        record.source_task === other.source_task &&
        record.source_session === other.source_session &&
        record.source_artifact === other.source_artifact &&
        record.target_task === other.target_task &&
        record.target_artifact === other.target_artifact &&
        record.target_session === other.target_session &&
        record.target_phase === other.target_phase &&
        record.created_at_ms === other.created_at_ms
      );
    })
  );
}

export function sameArtifactListItems(left: ArtifactListItem[], right: ArtifactListItem[]) {
  return (
    left.length === right.length &&
    left.every((artifact, index) => {
      const other = right[index];
      return (
        artifact.name === other.name &&
        artifact.modified_at_ms === other.modified_at_ms &&
        artifact.playbook_step === other.playbook_step &&
        artifact.session_id === other.session_id &&
        !!artifact.attachment === !!other.attachment &&
        sameHandoffRecords(artifact.handoffs, other.handoffs)
      );
    })
  );
}

export function sameLifecycleMaps(left: Record<string, LifecycleState>, right: Record<string, LifecycleState>) {
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => {
      const previous = left[key];
      const next = right[key];
      if (!next || previous.state !== next.state) return false;
      if (previous.state === "exited" && next.state === "exited") return previous.code === next.code;
      return true;
    })
  );
}
function sameStringMap(left: Record<string, string> | undefined, right: Record<string, string> | undefined): boolean {
  const a = Object.keys(left ?? {}).sort();
  const b = Object.keys(right ?? {}).sort();
  return a.length === b.length && a.every((key, index) => key === b[index] && left?.[key] === right?.[key]);
}

export function sameTask(left: Task, right: Task): boolean {
  return (
    left.name === right.name &&
    left.slug === right.slug &&
    left.requested_slug === right.requested_slug &&
    left.branch === right.branch &&
    left.worktree === right.worktree &&
    left.has_worktree === right.has_worktree &&
    left.created === right.created &&
    left.archived === right.archived &&
    left.pr_url === right.pr_url &&
    left.linear_id === right.linear_id &&
    left.github_issue === right.github_issue &&
    left.playbook === right.playbook &&
    samePlaybookRef(left.playbook_ref, right.playbook_ref) &&
    left.max_live_sessions === right.max_live_sessions &&
    left.engine_version === right.engine_version &&
    left.launch_defaults?.harness === right.launch_defaults?.harness &&
    left.launch_defaults?.model === right.launch_defaults?.model &&
    left.draft === right.draft &&
    left.draft_base_ref === right.draft_base_ref &&
    left.auto_advance.length === right.auto_advance.length &&
    left.auto_advance.every((edge, index) => edge === right.auto_advance[index]) &&
    (left.auto_approve_all ?? false) === (right.auto_approve_all ?? false) &&
    sameStringMap(left.step_models, right.step_models) &&
    (left.related_tasks ?? []).length === (right.related_tasks ?? []).length &&
    (left.related_tasks ?? []).every((tag, index) => {
      const other = (right.related_tasks ?? [])[index];
      return other && tag.repo_path === other.repo_path && tag.slug === other.slug && tag.name === other.name;
    })
  );
}

// Board pollers rebuild fresh arrays every 3s. Gate their setState with these
// comparators so an idle board commits no new state (and running-indicator animations keep
// identity). Same shape as sameSessionMetas / sameArtifactListItems / sameLifecycleMaps.
export function sameBoardTasks(left: BoardTask[], right: BoardTask[]) {
  return (
    left.length === right.length &&
    left.every((task, index) => {
      const other = right[index];
      return (
        task.name === other.name &&
        task.slug === other.slug &&
        task.requested_slug === other.requested_slug &&
        task.parent_task === other.parent_task &&
        task.active_subtask === other.active_subtask &&
        task.branch === other.branch &&
        task.worktree === other.worktree &&
        task.has_worktree === other.has_worktree &&
        task.created === other.created &&
        task.archived === other.archived &&
        task.pr_url === other.pr_url &&
        task.linear_id === other.linear_id &&
        task.github_issue === other.github_issue &&
        task.playbook === other.playbook &&
        samePlaybookRef(task.playbook_ref, other.playbook_ref) &&
        task.max_live_sessions === other.max_live_sessions &&
        task.engine_version === other.engine_version &&
        task.launch_defaults?.harness === other.launch_defaults?.harness &&
        task.launch_defaults?.model === other.launch_defaults?.model &&
        task.draft === other.draft &&
        task.draft_base_ref === other.draft_base_ref &&
        task.auto_advance.length === other.auto_advance.length &&
        task.auto_advance.every((value, i) => value === other.auto_advance[i]) &&
        (task.auto_approve_all ?? false) === (other.auto_approve_all ?? false) &&
        sameStringMap(task.step_models, other.step_models) &&
        task.repo_path === other.repo_path &&
        task.session_count === other.session_count &&
        task.playbook_title === other.playbook_title &&
        task.playbook_steps.length === other.playbook_steps.length &&
        task.playbook_steps.every((step, i) => step.key === other.playbook_steps[i].key && step.title === other.playbook_steps[i].title) &&
        task.updated === other.updated &&
        task.current_phase === other.current_phase &&
        task.current_step_title === other.current_step_title &&
        task.current_column_key === other.current_column_key &&
        task.current_column_title === other.current_column_title
      );
    })
  );
}

export function sameBoardBuckets(left: Record<string, BoardTask[]>, right: Record<string, BoardTask[]>) {
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => {
      const next = right[key];
      return next !== undefined && sameBoardTasks(left[key], next);
    })
  );
}

export function sameTaskActivityMaps(left: TaskActivityMap, right: TaskActivityMap) {
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => {
      const previous = left[key];
      const next = right[key];
      if (!next || previous.status !== next.status) {
        return false;
      }
      const previousSession = previous.active_session;
      const nextSession = next.active_session;
      return (
        previousSession === nextSession ||
        (!!previousSession &&
          !!nextSession &&
          previousSession.id === nextSession.id &&
          previousSession.worktree === nextSession.worktree &&
          previousSession.phase === nextSession.phase &&
          previousSession.harness === nextSession.harness &&
          previousSession.model === nextSession.model &&
          previousSession.playbook === nextSession.playbook &&
          previousSession.generic === nextSession.generic &&
          previousSession.step_title === nextSession.step_title)
      );
    })
  );
}

// Shared age formatters: used by TaskList's Updated/Created columns and Canvas's
// card age slot. No seconds unit — anything under a minute reads "now".
export function formatAge(epochSeconds: number | null | undefined, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!epochSeconds) return "—";
  const diff = Math.max(0, nowSeconds - epochSeconds);
  if (diff < 60) return "now";
  const units: [number, string][] = [
    [31536000, "y"],
    [2592000, "mo"],
    [604800, "w"],
    [86400, "d"],
    [3600, "h"],
    [60, "m"],
  ];
  const unit = units.find(([seconds]) => diff >= seconds);
  return unit ? `${Math.floor(diff / unit[0])}${unit[1]}` : "now";
}

export function formatAbsolute(epochSeconds: number | null | undefined) {
  return epochSeconds ? new Date(epochSeconds * 1000).toLocaleString() : "";
}

export function useMinuteNow(): number {
  const [now, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Math.floor(Date.now() / 1000)), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

export function SessionTimestamp({ kind, value, now }: { kind: "started" | "updated"; value: number | null | undefined; now: number }) {
  const label = kind === "started" ? "Started" : "Updated";
  const descriptionPrefix = kind === "started" ? "Started" : "Status changed";
  const absolute = formatAbsolute(value);
  const description = absolute ? `${descriptionPrefix} ${absolute}` : `${descriptionPrefix} —`;
  return (
    <time className="session-time" dateTime={value ? new Date(value * 1000).toISOString() : undefined} title={absolute ? description : undefined}>
      <span className="session-time-label" aria-hidden="true">
        {label}
      </span>
      <span className="session-time-value" aria-hidden="true">
        {formatAge(value, now)}
      </span>
      <span className="sr-only">{description}</span>
    </time>
  );
}
export function Checkbox({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; disabled?: boolean }) {
  // A real <input> so the control is keyboard-operable and announced; the
  // native box stays visually hidden behind the styled .chk twin.
  return (
    <label className={`opt${disabled ? " disabled" : ""}`}>
      <input type="checkbox" className="chk-input" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className={`chk${checked ? " on" : ""}`} aria-hidden="true">
        {checked ? <Check size={12} strokeWidth={2.5} /> : null}
      </span>
      <span className="opt-copy">{label}</span>
    </label>
  );
}

/** Visible indeterminate wait: a 20px Thinking Orb beside its static label —
 *  the app's only loader language (DESIGN.md §Loading). `state` picks the orb
 *  animation whose verb truthfully matches the operation. Pass `ORB_STATE` when
 *  the wait is the app fetching its own data, so the region resolves into the
 *  same orb the resulting rows carry; it is slowed to ORB_SPEED to match. Named
 *  verbs and the `working` default keep the package's baked speed — those waits
 *  are short, and a slow rate on a brief flash only shows a static frame. */
export function LoadingState({ label, state = "working" }: { label: string; state?: OrbState }) {
  return (
    <div className="loading-state">
      <ThinkingOrb state={state} speed={state === ORB_STATE ? ORB_SPEED : undefined} size={20} aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

/** Inline status line (DESIGN.md §Error/§Success): plain-language message with
 *  tone icon; optional exact technical detail (copyable) and recovery action.
 *  Errors are announced; other tones are polite status. */
export function InlineStatus({
  tone,
  children,
  detail,
  action,
  onDismiss,
}: {
  tone: "error" | "warning" | "success" | "info";
  children: ReactNode;
  detail?: string;
  action?: ReactNode;
  onDismiss?: () => void;
}) {
  const Icon = tone === "error" ? CircleAlert : tone === "warning" ? TriangleAlert : tone === "success" ? CircleCheck : Info;
  return (
    <div className={`inline-status ${tone}`} role={tone === "error" ? "alert" : "status"}>
      <Icon size={14} strokeWidth={2} aria-hidden="true" />
      <div className="inline-status-body">
        <div className="inline-status-msg">{children}</div>
        {detail && <pre className="inline-status-detail">{detail}</pre>}
        {action && <div className="inline-status-action">{action}</div>}
      </div>
      {onDismiss && (
        <button type="button" className="iconbtn" aria-label="Dismiss notice" title="Dismiss notice" onClick={onDismiss}>
          <X size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

export function executionAvailabilityLabel(live: ExecutionAvailability | undefined): string {
  switch (live?.status) {
    case "available":
      return "Live execution status available";
    case "offline":
      return "Owner daemon is unavailable";
    case "foreign_owner":
      return "Owned by another Alinery app instance";
    case "incompatible":
      return "Owner daemon uses an incompatible protocol";
    default:
      return "Live execution status is unavailable";
  }
}

export function executionControlsAvailable(view: TaskExecutionReply | null | undefined): boolean {
  return view?.live?.status === "available" && !view.state.history_only && !view.state.engine_unavailable;
}

/** `repo` is the task's repository: a remote one whose host is not connected says so here, with Reconnect. */
export function ExecutionAvailabilityNotice({ view, repo }: { view: TaskExecutionReply; repo?: string }) {
  const { live, state } = view;
  if (live?.status === "available") {
    if (state.engine_unavailable) {
      return (
        <InlineStatus tone="warning" detail={state.engine_unavailable}>
          Playbook execution controls are unavailable for this task.
        </InlineStatus>
      );
    }
    return state.history_only ? <InlineStatus tone="info">This task uses an older execution format. Its playbook history is read-only.</InlineStatus> : null;
  }
  return (
    <InlineStatus tone="info">
      {executionAvailabilityLabel(live)}. Showing saved progress, not confirmed live status. Execution controls are disabled until project ownership and live status are available.
      {repo && <RemoteHostLinkStatus repo={repo} />}
      <details>
        <summary>Technical details</summary>
        <pre className="inline-status-detail">{live?.detail ?? "Owner availability could not be determined."}</pre>
      </details>
    </InlineStatus>
  );
}

export function ExecutionOutputs({ execution, occurrences }: { execution: ExecutionRecord; occurrences: TaskExecutionState["occurrences"] }) {
  const accepted = Object.values(occurrences ?? {}).filter((occurrence) => occurrence.producer_execution_id === execution.id);
  return (
    <ul aria-label="Execution outputs">
      {execution.outputs.map((output) => {
        const wildcard = output.selector.includes("*");
        const count = accepted.filter((occurrence) => occurrence.selector === output.selector && (wildcard || occurrence.relative_path === output.relative_path)).length;
        const status = !execution.receipt_id ? "pending" : wildcard ? `${count} accepted` : count ? "accepted" : "not published";
        return (
          <li key={output.relative_path}>
            <code>{output.selector}</code> → <code>{output.relative_path}</code> · {status}
          </li>
        );
      })}
      {accepted
        .filter((occurrence) => occurrence.selector.includes("*"))
        .map((occurrence) => (
          <li key={occurrence.id}>
            Accepted member <code>{occurrence.relative_path}</code> · occurrence {occurrence.id}
          </li>
        ))}
    </ul>
  );
}

/** Empty surface (DESIGN.md §Empty): say what belongs here, why it is empty
 *  when known, and offer one next action when the user can resolve it.
 *
 *  `art` is for major empty states only — one surface, one piece, plenty of
 *  room. Decorative, so it carries an empty alt and never replaces the title:
 *  the words still have to work with images off. `true` picks a catalog plate
 *  on mount; a string is an explicit URL (tests). */
export function EmptyState({ title, hint, action, art }: { title: string; hint?: ReactNode; action?: ReactNode; art?: string | true }) {
  return (
    <div className="empty-state">
      {art ? <EmptyStateArt src={art} /> : null}
      <div className="empty-state-title">{title}</div>
      {hint && <div className="empty-state-hint">{hint}</div>}
      {action && <div className="empty-state-action">{action}</div>}
    </div>
  );
}

/** The plate is held at opacity 0 until it decodes, so a half-painted image never
 *  shows. That gate needs an exit for the failure case too: the image's box is now
 *  reserved from its 900:510 ratio, so one that never loads would hold an empty mat
 *  open forever. On error, drop the frame and let the words stand on their own. */
function EmptyStateArt({ src }: { src: string | true }) {
  const [url] = useState(() => (src === true ? pickEmptyStateArt() : src));
  const [state, setState] = useState<"pending" | "ready" | "failed">("pending");
  if (state === "failed") return null;
  return (
    <div className="empty-state-art-frame">
      <img className={`empty-state-art${state === "ready" ? " on" : ""}`} src={url} alt="" draggable={false} onLoad={() => setState("ready")} onError={() => setState("failed")} />
    </div>
  );
}

/**
 * The shared alinery dialog: native <dialog> + showModal() for real modality —
 * inert background, native Esc (forwarded to onClose via the cancel event, unless
 * the dialog opts out) and top-layer stacking — plus explicit focus restoration
 * to the opener on close.
 * Mount it conditionally ({open && <Dialog …>}). Initial focus goes to the
 * element marked data-autofocus (React's autoFocus fires while the dialog is
 * still display:none, so it cannot be used here); confirm.tsx keeps its tested
 * safe-default-focus contract through that attribute.
 *
 * It is portaled to document.body. A modal inside a container query (the
 * playbooks page is one) is painted in the top layer, but WebKit still
 * hit-tests it where the container laid it out, so the buttons you see never
 * receive the click.
 */
export function Dialog({
  onClose,
  className,
  role,
  ariaLabel,
  dismissOnBackdrop = true,
  dismissOnEscape = true,
  children,
}: {
  onClose: () => void;
  className?: string;
  role?: "dialog" | "alertdialog";
  ariaLabel?: string;
  /** A press that ends on the scrim closes the dialog. Off for dialogs that
   *  only dismiss from their own controls — a mouse-up outside the box is
   *  still delivered here as a click. */
  dismissOnBackdrop?: boolean;
  /** Escape closes the dialog. Off when discarding the contents has to be a button. */
  dismissOnEscape?: boolean;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const opener = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // jsdom (tests) has no dialog methods; the attribute fallback still renders
    // the content so behaviour around the dialog stays testable.
    if (typeof el.showModal === "function") el.showModal();
    else el.setAttribute("open", "");
    const target = el.querySelector<HTMLElement>("[data-autofocus]");
    (target ?? el).focus();
    return () => {
      if (typeof el.close === "function" && el.open) el.close();
      opener.current?.focus();
    };
  }, []);

  return createPortal(
    <dialog
      ref={ref}
      className={`modal${className ? ` ${className}` : ""}`}
      role={role}
      aria-label={ariaLabel}
      onKeyDown={(e) => {
        // Keep native Escape cancellation, but do not also trigger page Back.
        if (e.key === "Escape") e.stopPropagation();
      }}
      onCancel={(e) => {
        e.preventDefault();
        if (dismissOnEscape) onClose();
      }}
      onClick={(e) => {
        // A click outside the dialog box lands on the element itself (backdrop
        // clicks are dispatched to it); geometry separates that from content.
        // A mouse-up on the scrim after a press that started inside is that
        // same click, so dialogs that opt out never dismiss from it.
        if (!dismissOnBackdrop) return;
        const el = ref.current;
        if (!el || e.target !== el) return;
        const r = el.getBoundingClientRect();
        const inside = e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
        if (!inside) onClose();
      }}
    >
      {children}
    </dialog>,
    document.body,
  );
}

export function TopBar({
  isDev,
  active,
  activeGridViewId,
  scope,
  appConfig,
  gridViews = [],
  showTeam = false,
  onSwitch,
  onOpenProviders,
  onSwitchGrid,
  onSelectRepo,
  onRemoveRepo,
  onAddRepo,
  onAddRemote,
  remoteStates,
  onBrand,
  onSearch,
  onCreate,
  instant = false,
  update,
  onUpgrade,
  updating,
  updateProgress,
  onTeams,
}: {
  isDev: boolean;
  active: Tab;
  activeGridViewId?: string;
  scope: RepoScope;
  appConfig: AppConfig;
  gridViews?: GridViewDefinition[];
  /** The account owns or belongs to a team. Pending invites do not count. */
  showTeam?: boolean;
  instant?: boolean;
  onSwitch: (k: Tab) => void;
  /** Opens the providers and models dialog from the account menu. */
  onOpenProviders: () => void;
  onSwitchGrid: (gridViewId: string) => void;
  onSelectRepo: (path: string) => void;
  onRemoveRepo: (path: string) => void;
  onAddRepo: () => void;
  /** Opens the remote repositories modal. */
  onAddRemote?: () => void;
  /** Connection state per remote host id, for the repo menu. */
  remoteStates?: Record<string, string>;
  onBrand: () => void;
  onSearch: () => void;
  onCreate: () => void;
  update?: UpdateStatus | null;
  onUpgrade?: () => void;
  updating?: boolean;
  /** Fractional download progress (0-1) while an update downloads or is staged; null/absent = no download in flight. */
  updateProgress?: number | null;
  onTeams?: (teams: DesktopTeams | null) => void;
}) {
  const ringFraction = updateProgress == null ? null : Math.min(1, Math.max(0, updateProgress));
  const ringC = 2 * Math.PI * 6.5;
  const updateTitle = !update?.available
    ? undefined
    : ringFraction == null
      ? `Upgrade to ${update.available.version}`
      : ringFraction >= 1
        ? `Alinery ${update.available.version} is ready — restart to install`
        : `Downloading Alinery ${update.available.version}… ${Math.round(ringFraction * 100)}%`;
  const includeAll = active !== "settings";
  const value = includeAll && scope === "all" ? ALL_REPOS : appConfig.active_repo;
  const tabsRef = useRef<HTMLElement>(null);
  const activeKey = active === "grid" && activeGridViewId ? `grid:${activeGridViewId}` : String(active);
  useTabPill(tabsRef, activeKey, instant);
  const tab = (k: Tab, label: string, digit?: string) => (
    <button type="button" className={`tab${active === k ? " on" : ""}`} aria-current={active === k ? "page" : undefined} data-tab={k} onClick={() => onSwitch(k)}>
      {label}
      {digit && <span className="k">{digit}</span>}
    </button>
  );
  const gridTab = (gridView: GridViewDefinition, index: number) => {
    const selected = active === "grid" && activeGridViewId === gridView.id;
    const key = `grid:${gridView.id}`;
    return (
      <button
        type="button"
        key={gridView.id}
        className={`tab${selected ? " on" : ""}`}
        aria-current={selected ? "page" : undefined}
        data-tab={key}
        title={`${gridView.name} (${gridViewShortcut(index)})`}
        onClick={() => onSwitchGrid(gridView.id)}
      >
        <span className="tab-label">{gridView.name}</span>
        <span className="k">{gridViewShortcutDigit(index)}</span>
      </button>
    );
  };
  return (
    <header data-tauri-drag-region="">
      <WindowControls />
      <div className="brand" onClick={onBrand}>
        <BrandMark />
        {isDev && (
          <span className="dev-badge" aria-label="Development build">
            DEV
          </span>
        )}
        {update?.available && (
          <button
            type="button"
            className="iconbtn upgrade"
            title={updateTitle}
            aria-label={updateTitle}
            disabled={updating && ringFraction == null}
            onClick={(e) => {
              e.stopPropagation();
              onUpgrade?.();
            }}
          >
            {ringFraction == null ? (
              <ArrowUpCircle size={16} strokeWidth={1.5} aria-hidden="true" />
            ) : (
              <svg className="update-ring" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
                <circle className="update-ring-track" cx="8" cy="8" r="6.5" />
                <circle className="update-ring-bar" cx="8" cy="8" r="6.5" strokeDasharray={ringC} strokeDashoffset={ringC * (1 - ringFraction)} transform="rotate(-90 8 8)" />
              </svg>
            )}
          </button>
        )}
      </div>
      <nav className="tabs" ref={tabsRef}>
        <span className="tab-indicator" aria-hidden="true" />
        {/* Chat leads, then any Grid views, then Tasks. Shortcuts stay bound to the view, not its
          position. Sessions, Notifications and Settings live in the command palette and account menu. */}
        {tab("chat", "Chat", String(trailingTabDigit(gridViews.length, "chat")))}
        {gridViews.map((gridView, index) => gridTab(gridView, index))}
        {tab("list", "Tasks", String(trailingTabDigit(gridViews.length, "tasks")))}
        {tab("playbooks", "Playbooks")}
        {showTeam && tab("team", "Team")}
      </nav>
      <div className="spacer" />
      <button type="button" className="iconbtn new-task" title="New task (⌘N)" aria-label="New task" onClick={onCreate}>
        <Plus size={18} strokeWidth={1.5} aria-hidden="true" />
        <span className="k" aria-hidden="true">
          N
        </span>
      </button>
      <div className="repo-switcher">
        <RepoSelect value={value} includeAll={includeAll} knownRepos={appConfig.known_repos} remoteStates={remoteStates} onSelect={onSelectRepo} onRemove={onRemoveRepo} />
        <button type="button" className="iconbtn repo-add" title="Add repo" aria-label="Add repository" onClick={onAddRepo}>
          <FolderPlus size={16} strokeWidth={1.5} aria-hidden="true" />
        </button>
        {onAddRemote ? (
          <button type="button" className="iconbtn repo-add" title="Add remote repo (SSH)" aria-label="Add remote repository" onClick={onAddRemote}>
            <Server size={16} strokeWidth={1.5} aria-hidden="true" />
          </button>
        ) : null}
      </div>
      <button type="button" className="iconbtn search" title="Search (⌘K)" aria-label="Search" onClick={onSearch}>
        <Search size={15} strokeWidth={1.5} aria-hidden="true" />
        <span className="k" aria-hidden="true">
          K
        </span>
      </button>
      <AccountMenu
        onOpenNotifications={() => onSwitch("notifications")}
        onOpenProviders={onOpenProviders}
        onOpenSettings={() => onSwitch("settings")}
        onOpenTeam={showTeam ? () => onSwitch("team") : undefined}
        onTeams={onTeams}
      />
    </header>
  );
}

/** Repo switcher: custom dropdown so each known repo can carry its own remove (X) button,
 *  which a native <select> cannot render. */
function RepoSelect({
  value,
  includeAll,
  knownRepos,
  remoteStates,
  onSelect,
  onRemove,
}: {
  value: string;
  includeAll: boolean;
  knownRepos: string[];
  remoteStates?: Record<string, string>;
  onSelect: (path: string) => void;
  onRemove: (path: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const menu = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    // Keyboard users need focus inside the menu the moment it opens; start on
    // the current selection so Enter re-confirms rather than surprises.
    const first = menu.current?.querySelector<HTMLElement>(".repo-opt.on .repo-opt-main") ?? menu.current?.querySelector<HTMLElement>(".repo-opt-main");
    first?.focus();
    const onDown = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const onMenuKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const options = Array.from(menu.current?.querySelectorAll<HTMLElement>(".repo-opt-main") ?? []);
    if (options.length === 0) return;
    const at = options.findIndex((el) => el === document.activeElement || el.parentElement?.contains(document.activeElement));
    const next = e.key === "ArrowDown" ? (at + 1 + options.length) % options.length : (at - 1 + options.length) % options.length;
    options[next]?.focus();
  };

  const all = value === ALL_REPOS;
  return (
    <div className="repo-select" ref={box}>
      <button
        type="button"
        ref={trigger}
        className="repo"
        aria-label="Repository"
        aria-haspopup="true"
        aria-expanded={open}
        title={all ? "All repos" : value}
        onClick={() => setOpen((o) => !o)}
      >
        <span className="dot" />
        <span className="repo-label">{all ? "All repos" : repoName(value)}</span>
        <span className="repo-caret" aria-hidden="true">
          <ChevronDown size={14} strokeWidth={1.5} />
        </span>
      </button>
      {open && (
        <div className="repo-menu" ref={menu} onKeyDown={onMenuKey}>
          {includeAll && (
            <div className={`repo-opt${all ? " on" : ""}`}>
              <button
                type="button"
                className="repo-opt-main"
                onClick={() => {
                  setOpen(false);
                  trigger.current?.focus();
                  onSelect(ALL_REPOS);
                }}
              >
                <span className="repo-opt-name">All repos</span>
              </button>
            </div>
          )}
          {knownRepos.map((repo) => {
            const remote = parseRemoteRepo(repo);
            const offline = remote !== null && remoteStates?.[remote.hostId] !== "connected";
            return (
              <div key={repo} className={`repo-opt${repo === value ? " on" : ""}${offline ? " offline" : ""}`}>
                <button
                  type="button"
                  className="repo-opt-main"
                  title={remote && offline ? `${repoDisplayPath(repo)} — not connected` : repoDisplayPath(repo)}
                  onClick={() => {
                    setOpen(false);
                    trigger.current?.focus();
                    onSelect(repo);
                  }}
                >
                  <span className="repo-opt-name">
                    {repoName(repo)}
                    {remote ? (
                      <span className="repo-host-badge">{!offline ? "SSH" : remoteStates?.[remote.hostId] === "reconnecting" ? "SSH · reconnecting" : "SSH · offline"}</span>
                    ) : null}
                  </span>
                  <span className="repo-opt-path">{repoDisplayPath(repo)}</span>
                </button>
                <button
                  type="button"
                  className="repo-opt-x"
                  title={
                    remote
                      ? `Remove ${repoName(repo)} from the list — its sessions keep running on the host`
                      : `Close ${repoName(repo)} — stops its session daemon (killing live sessions) and drops it from the list; repo files are untouched`
                  }
                  aria-label={`Close ${repoName(repo)}`}
                  onClick={() => {
                    setOpen(false);
                    trigger.current?.focus();
                    onRemove(repo);
                  }}
                >
                  <X size={14} strokeWidth={1.5} aria-hidden="true" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

export type ContextAction = {
  key: string;
  label: string;
  title?: string;
  disabled?: boolean;
  busy?: boolean;
  tone?: "normal" | "warning" | "danger" | "ok";
  icon?: "warning";
  badge?: string | number;
  onClick: () => void;
};

export function ContextActionBar({ actions }: { actions: ContextAction[] }) {
  if (actions.length === 0) return null;
  return (
    <div className="context-action-strip">
      {actions.map((action) => (
        <button
          type="button"
          key={action.key}
          className={`context-action-pill${action.tone && action.tone !== "normal" ? ` ${action.tone}` : ""}${action.busy ? " busy" : ""}`}
          disabled={action.disabled || action.busy}
          title={action.title}
          aria-label={action.title || action.label}
          onClick={action.onClick}
        >
          {action.icon === "warning" && <WarningGlyph />}
          <span>{action.label}</span>
          {action.badge !== undefined && <span className="context-action-badge">{action.badge}</span>}
        </button>
      ))}
    </div>
  );
}

function WarningGlyph() {
  return <TriangleAlert className="context-action-icon warning" aria-hidden="true" focusable="false" />;
}

function HandoffGlyph({ kind }: { kind: "inbound" | "outbound" | "open" }) {
  if (kind === "inbound") {
    return (
      <svg className="artifact-provenance-svg" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <path d="M3.5 3.5h9v9h-9z" />
        <path d="M8 2.5v6.7" />
        <path d="M5.6 6.9 8 9.3l2.4-2.4" />
      </svg>
    );
  }
  if (kind === "outbound") {
    return (
      <svg className="artifact-provenance-svg" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
        <path d="M3.5 6.5v6h9v-6" />
        <path d="M6.2 9.8 12 4" />
        <path d="M8.3 4H12v3.7" />
      </svg>
    );
  }
  return (
    <svg className="artifact-provenance-svg" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d="M4.7 11.3 11.6 4.4" />
      <path d="M7.4 4.4h4.2v4.2" />
    </svg>
  );
}

export function ArtifactProvenanceBadges({ handoffs, onOpenRelatedTask }: { handoffs?: ReviewHandoffRecord[]; onOpenRelatedTask?: (slug: string) => void }) {
  if (!handoffs || handoffs.length === 0) return null;
  return (
    <span className="artifact-provenance-badges">
      {handoffs.map((record, index) => {
        const inbound = record.direction === "inbound";
        const relatedTask = inbound ? record.source_task : record.target_task;
        const indicatorLabel = inbound ? `Incoming review from ${relatedTask}` : `Review sent to ${relatedTask}`;
        const openLabel = inbound ? `Open source review task ${relatedTask}` : `Open target task ${relatedTask}`;
        return (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: composite key of four record fields; index is only a tiebreaker for duplicate handoff records, which the backend does not forbid — dropping it would collide
            key={`${record.direction}:${record.source_task}:${record.target_task}:${record.target_artifact}:${index}`}
            className={`artifact-provenance-icons ${inbound ? "inbound" : "outbound"}`}
          >
            <span className="artifact-provenance-indicator" title={indicatorLabel} aria-label={indicatorLabel}>
              <HandoffGlyph kind={inbound ? "inbound" : "outbound"} />
            </span>
            <button
              type="button"
              className="artifact-provenance-open"
              title={openLabel}
              aria-label={openLabel}
              disabled={!relatedTask}
              onClick={(ev) => {
                ev.stopPropagation();
                if (relatedTask) onOpenRelatedTask?.(relatedTask);
              }}
            >
              <HandoffGlyph kind="open" />
            </button>
          </span>
        );
      })}
    </span>
  );
}

// Visible status vocabulary — DESIGN.md §Agent lifecycle canonical labels,
// compacted only where a row badge cannot carry the full phrase.
export function obsLabel(kind: ObservationDisplayKind): string {
  switch (kind) {
    case "errored":
      return "Turn failed";
    case "failed":
      return "Failed";
    case "stale":
      return "Stale";
    case "completed":
      return "Completed";
    case "ready_to_advance":
      return "Ready to advance";
    case "exited":
      return "Exited";
    case "never_started":
      return "Not started";
    case "loading":
      return "Loading";
    case "unsupported":
      return "Running";
    case "starting":
      return "Starting";
    case "waiting_for_input":
      return "Needs input";
    case "waiting_for_approval":
      return "Needs approval";
    case "busy":
      return "Running";
    case "idle":
      return "Idle";
    case "unknown":
      return "Unknown";
  }
}

function obsTooltip(kind: ObservationDisplayKind): string {
  switch (kind) {
    case "errored":
      return "The provider could not finish the last turn";
    case "failed":
      return "Playbook failed";
    case "stale":
      return "A newer session owns completion for this phase";
    case "completed":
      return "Phase completed — checkpoint accepted";
    case "ready_to_advance":
      return "Phase completed — ready to advance to the next step";
    case "exited":
      return "Session is not live in the current daemon";
    case "never_started":
      return "Session has not started";
    case "loading":
      return "Waiting for the first semantic adapter event";
    case "unsupported":
      return "Harness has no semantic adapter — process lifecycle only";
    case "starting":
      return "Process is starting";
    case "waiting_for_input":
      return "Agent is waiting for human input (ask)";
    case "waiting_for_approval":
      return "Agent is waiting for tool-call approval";
    case "busy":
      return "Agent is processing — in progress";
    case "idle":
      return "Agent turn complete — idle";
    case "unknown":
      return "Agent state unknown";
  }
}

// Attention reason to pass to notify_session_attention, or null if no notification.
// Unsupported/unknown never notify.
function attentionReason(kind: ObservationDisplayKind): keyof typeof ATTENTION_SUFFIX | null {
  if (kind === "errored") return "errored";
  if (kind === "idle") return "idle";
  if (kind === "waiting_for_input") return "waiting_for_input";
  if (kind === "waiting_for_approval") return "waiting_for_approval";
  return null;
}

// Both standalone dots and filtered collections use the same transition policy: a session that was
// settled and now waits on something it was not waiting on (a new Attention `wait`) notifies, and so
// does busy -> idle. A first sighting ("loading", or no previous kind) and a re-render that shows the
// same kind again, which is all a reconnect snapshot of an unchanged session is, raise nothing.
export function notifySessionAttentionTransition(previous: ObservationDisplayKind | null, current: ObservationDisplayKind, label: string) {
  const reason = attentionReason(current);
  if (reason === null || previous === null || previous === "loading" || previous === "unknown" || previous === current) return;
  if (reason === "idle" && previous !== "busy") return;
  ipc.notifySessionAttention(attentionBody(label, reason)).catch(() => {});
}

const ATTENTION_SUFFIX = {
  idle: "idle, needs you",
  errored: "turn failed",
  waiting_for_input: "waiting for your input",
  waiting_for_approval: "waiting for your approval",
} as const;

/** The text of an attention notification: the label the session entity carries (its task's name) and why it needs the person. */
export const attentionBody = (label: string, reason: keyof typeof ATTENTION_SUFFIX) => `${label || "session"} — ${ATTENTION_SUFFIX[reason]}`;

// Whether this kind should suppress the dot in minimal mode (only show for notable states).
function obsMinimalHide(kind: ObservationDisplayKind): boolean {
  return kind === "exited" || kind === "unknown";
}

export function StatusDot({
  id,
  slug,
  repoPath,
  minimal,
  observation,
  superseded = false,
  unreadCompletion = false,
  exitCode = null,
  exitAcknowledged = false,
  notifyTransitions = true,
  terminalLabel = null,
  stepStatus,
}: {
  id: string;
  slug?: string;
  repoPath?: string;
  minimal?: boolean;
  // The parent reads the session from its subscription (useSessionObservations); null shows "loading".
  observation?: SessionObservation | null;
  superseded?: boolean;
  unreadCompletion?: boolean;
  exitCode?: number | null;
  exitAcknowledged?: boolean;
  notifyTransitions?: boolean;
  /** Replaces Exited when the session is stopped: recoverable, completed, or a real exit. */
  terminalLabel?: "Recoverable" | "Completed" | "Ready to advance" | "Exited" | null;
  /** The owning execution distinguishes a review request from accepted outputs awaiting shutdown. */
  stepStatus?: "Ready for review" | "Ready to advance" | "Finishing step…" | "Needs a nudge";
}) {
  const pollKey = `${slug ?? ""}\u0000${id}`;
  const prevKind = useRef<{ key: string; kind: ObservationDisplayKind } | null>(null);
  const obs = observation ?? null;
  const observedKind: ObservationDisplayKind = obs ? observationDisplayKind(obs) : "loading";
  const kind = sessionDisplayKind(obs, superseded, exitCode, exitAcknowledged);
  const processLive =
    obs?.lifecycle.state === "live" || obs?.lifecycle.state === "live_exited" || obs?.state?.process.state === "alive" || obs?.state?.process.state === "starting";

  // Attention notifications: fire on transitions into idle/waiting states.
  // Never notify for unsupported/unknown; artifact presence never triggers.
  useEffect(() => {
    const prev = prevKind.current?.key === pollKey ? prevKind.current.kind : null;
    prevKind.current = { key: pollKey, kind: observedKind };
    if (!notifyTransitions || !slug || !repoPath) return;
    notifySessionAttentionTransition(prev, observedKind, obs?.attention_label ?? "");
  }, [observedKind, notifyTransitions, pollKey, repoPath, slug, obs?.attention_label]);

  if (kind === "failed" && !exitAcknowledged && exitCode != null && exitCode !== 0) {
    return (
      <span
        className="statusdot statusdot-badge statusdot-failed statusdot-chip"
        title={`Process exited with code ${exitCode}`}
        role="img"
        aria-label={`Failed: process exited with code ${exitCode}`}
      >
        <StateIcon state="failed" />
        Failed
      </span>
    );
  }

  if (stepStatus && !unreadCompletion && (kind === "idle" || kind === "ready_to_advance" || (stepStatus === "Finishing step…" && kind === "exited"))) {
    const title =
      stepStatus === "Finishing step…"
        ? "Outputs accepted; waiting for session shutdown"
        : stepStatus === "Ready for review"
          ? "Waiting for your review"
          : "Ready to continue to the next step";
    if (stepStatus === "Needs a nudge") {
      // Only an idle session needs one: the same step ready for review shows that instead, and a working one is working.
      if (kind !== "idle") return <StatusMarker kind={kind} minimal={minimal} />;
      return (
        <span className="statusdot statusdot-badge statusdot-waiting_for_approval" title="Stopped without finishing or asking, and nothing will remind it">
          <StateIcon state="nudge" />
          Needs a nudge
        </span>
      );
    }
    if (stepStatus === "Finishing step…") return <StatusMarker kind="ready_to_advance" label={stepStatus} title={title} minimal={minimal} />;
    // Waiting for the person to continue the step is blocked on them, like a question: it carries the chip.
    return (
      <span className="statusdot statusdot-badge statusdot-waiting_for_approval" title={title}>
        <StateIcon state="waiting_for_approval" />
        Needs review
      </span>
    );
  }

  // An accepted completion the user has not opened outranks the bare "Exited" word.
  if (
    terminalLabel &&
    !(unreadCompletion && terminalLabel === "Exited") &&
    !processLive &&
    kind !== "busy" &&
    kind !== "starting" &&
    kind !== "waiting_for_input" &&
    kind !== "waiting_for_approval"
  ) {
    const title =
      terminalLabel === "Recoverable"
        ? "This step was not accepted. The conversation is still in the session file."
        : terminalLabel === "Completed"
          ? "Phase completed \u2014 checkpoint accepted"
          : terminalLabel === "Ready to advance"
            ? "Phase completed \u2014 ready to advance to the next step"
            : "Session is not live in the current daemon";
    const quiet = terminalLabel === "Recoverable" || terminalLabel === "Exited";
    return (
      <span className="statusdot" title={title}>
        <span className="d" style={{ background: quiet ? "var(--text-faint)" : "var(--success)" }} />
        {terminalLabel}
      </span>
    );
  }

  if (unreadCompletion && kind !== "busy" && kind !== "starting" && kind !== "waiting_for_input" && kind !== "waiting_for_approval" && kind !== "failed" && kind !== "errored") {
    return (
      <span className="statusdot" title="Completed — not yet opened">
        <span className="ind-wrap" role="img" aria-label="Unread completion">
          <IdleDot />
        </span>
        Completed
      </span>
    );
  }

  const agent = obs?.state?.agent;
  return <StatusMarker kind={kind} minimal={minimal} title={kind === "errored" && agent?.state === "errored" ? agent.reason || undefined : undefined} />;
}

/**
 * One display kind's treatment from DESIGN.md's status table. `StatusDot` resolves a session's kind
 * and renders this; a surface that already holds the kind (the Chat view merges its live transcript
 * into it) composes this directly instead of drawing its own marker.
 */
export function StatusMarker({
  kind,
  minimal,
  label = obsLabel(kind),
  title = obsTooltip(kind),
}: {
  kind: ObservationDisplayKind;
  minimal?: boolean;
  label?: string;
  title?: string;
}) {
  if (kind === "busy" || kind === "starting" || kind === "loading") {
    // When minimal mode suppresses the visible label, the accessible name keeps
    // the state text-readable (state never lives in motion alone). All three
    // kinds share the one activity orb; only its rate differs, because `busy`
    // is work actually moving while starting and loading are still warming up.
    // The visible label ("Running", "Starting", "Loading") carries the state.
    return (
      <span className="statusdot running" title={title} aria-label={minimal ? label : undefined}>
        <span className="ind-wrap">
          <RunningIndicator running={kind === "busy"} />
        </span>
        {minimal ? null : label}
      </span>
    );
  }

  // Compact badges for waits and failures.
  if (kind === "waiting_for_input" || kind === "waiting_for_approval" || kind === "failed" || kind === "errored" || kind === "unknown") {
    const badge = kind === "errored" ? "failed" : kind;
    return (
      <span className={`statusdot statusdot-badge statusdot-${badge}${badge === "failed" ? " statusdot-chip" : ""}`} title={title}>
        <StateIcon state={badge} />
        {label}
      </span>
    );
  }

  // Quiet dot states: stale, idle, completed, ready_to_advance, exited.
  if (minimal && obsMinimalHide(kind)) return null;
  const color = kind === "idle" || kind === "completed" || kind === "ready_to_advance" || kind === "unsupported" ? "var(--success)" : "var(--text-faint)";
  const showLabel = !(minimal && kind !== "completed" && kind !== "ready_to_advance");
  return (
    <span className="statusdot" title={title} aria-label={showLabel ? undefined : label}>
      <span className="d" style={{ background: color }} />
      {showLabel ? label : null}
    </span>
  );
}

// A per-session [Kill session] affordance for rows the running daemon still owns (live process).
// Gated on lifecycle.state === "live" — agent idle/waiting/completed never blocks kill.
// It asks first: a kill loses the turn in progress, and DESIGN.md has destructive actions confirm.
// A parent that already batches status may provide `live`; standalone uses retain their poller.
// `repoPath` makes the kill repository-explicit; omitting it (the drawer's root session, which
// has no per-repo identity) falls back to the active-repo command — same idiom as
// the model list's optional repository (`listModels`).
export function KillButton({
  id,
  slug,
  repoPath,
  onKilled,
  live,
  danger = false,
}: {
  id: string;
  slug?: string;
  repoPath?: string;
  onKilled?: () => void;
  live: boolean;
  danger?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  if (!live) return null;
  return (
    <button
      type="button"
      className={danger ? "btn danger small" : "btn ghost small"}
      disabled={busy}
      title="Kill this session's harness and its child processes now"
      onClick={async (e) => {
        e.stopPropagation();
        if (!(await confirmDanger("Kill this session?", <p>Its harness and child processes end now. A turn in progress is lost; its history stays.</p>, "Kill session"))) return;
        setBusy(true);
        (repoPath ? killSession(repoPath, id, slug ?? "") : ipc.readAppConfig().then((config) => killSession(config.active_repo, id, slug ?? "")))
          .then(() => {
            toast("Session killed", "success");
            onKilled?.();
          })
          .catch((err) => toast(String(err), "error"))
          .finally(() => setBusy(false));
      }}
    >
      Kill session
    </button>
  );
}

/** Activity of these tasks, kept current by their repos' streams (the daemon derives it onto the task row). */
export function useBoardTaskActivity(tasks: BoardTask[], active = true): TaskActivityMap {
  const refs: TaskActivityRef[] = useMemo(
    () => tasks.map((task) => ({ repoPath: task.repo_path, taskSlug: task.slug })),
    // biome-ignore lint/correctness/useExhaustiveDependencies: the signature stands for the tasks
    [tasks.map(taskKey).sort().join("\u0000")],
  );
  const next = useTaskActivityMap(refs, active);
  const last = useRef(next);
  if (!sameTaskActivityMaps(last.current, next)) last.current = next;
  return last.current;
}

/** Brings a repo's daemon back on demand: a remote repo reconnects its host (which reinstalls a stale runtime and reattaches every repo on
 *  it), a local one reattaches its daemon the way opening it does. The notice clears by itself when the daemon answers again. */
export function RepoReconnectButton({ repo, disabled = false }: { repo: string; disabled?: boolean }) {
  const [busy, setBusy] = useState(false);
  const remote = parseRemoteRepo(repo);
  const reconnect = () => {
    setBusy(true);
    (remote ? ipc.remoteConnect(remote.hostId, false) : ipc.setActiveRepo(repo)).catch((error) => toast(String(error), "error")).finally(() => setBusy(false));
  };
  return (
    <button type="button" className="btn ghost small" disabled={busy || disabled} onClick={reconnect}>
      {busy ? "Reconnecting…" : "Reconnect"}
    </button>
  );
}

/** Why a remote repo's daemon is unavailable when its ssh host is the cause: the supervisor's attempt in progress, its wait
 *  before the next one, or a host nothing is retrying. The Reconnect button is the same connect as choosing the repo in the
 *  switcher, so it stays offered between attempts; it is off only while an attempt runs. A connected host (a daemon
 *  conflict, which has its own banner) shows nothing here. */
function RemoteHostLinkStatus({ repo }: { repo: string }) {
  const remote = parseRemoteRepo(repo);
  const { hosts } = useRemoteHosts(remote !== null);
  const host = remote ? hosts.find((candidate) => candidate.host_id === remote.hostId) : undefined;
  if (!host || host.state === "connected") return null;
  const label = host.label || host.host_id;
  const lastError = host.error ? ` Last attempt: ${host.error}.` : "";
  const message =
    host.state === "connecting"
      ? `Reconnecting to ${label}${host.phase ? `: ${host.phase}` : ""}…`
      : host.state === "reconnecting"
        ? `Reconnecting to ${label} automatically.${lastError}`
        : `${label} is not connected.${lastError}`;
  return (
    <div className="inline-status-action">
      <span role="status">{message}</span> <RepoReconnectButton repo={repo} disabled={host.state === "connecting"} />
    </div>
  );
}

/** One warning per repo whose daemon is not answering: stale task data is last-known; a cold saved shortcut is recognition only. */
export function RepoLinkNotices({
  repos,
  reconnectDisabled = () => false,
}: {
  repos: Record<string, { loaded: boolean; reachable: boolean; stale: boolean }>;
  reconnectDisabled?: (repo: string) => boolean;
}) {
  const down = Object.entries(repos).filter(([, state]) => !state.reachable);
  if (!down.length) return null;
  return (
    <>
      {down.map(([repo, state]) => (
        <InlineStatus key={repo} tone="warning" action={<RepoReconnectButton repo={repo} disabled={reconnectDisabled(repo)} />}>
          {repoName(repo)}: {state.stale ? "daemon not connected, showing the last known tasks" : "no daemon connection"}
        </InlineStatus>
      ))}
    </>
  );
}

export const EMPTY_TASK_ACTIVITY: TaskActivitySummary = {
  status: null,
  active_session: null,
};

const TASK_STATUS_DETAIL: Record<TaskActivityStatus, string> = {
  running: "is running",
  waiting_for_input: "is waiting for user input",
  waiting_for_approval: "is waiting for user approval",
  failed: "failed",
  completed: "completed and has not been opened",
};

const TASK_STATUS_WORD: Record<TaskActivityStatus, string> = {
  running: "Running",
  waiting_for_input: "Needs input",
  waiting_for_approval: "Needs approval",
  failed: "Failed",
  completed: "Completed",
};

/** `labeled`: the state in words beside its glyph, in the treatment a session's own status takes. The stylesheet hides the word where the column is narrow. */
export function TaskActivityIndicators({ activity, labeled = false }: { activity: TaskActivitySummary; labeled?: boolean }) {
  if (labeled && activity.status) {
    const status = activity.status;
    const word = <span className="task-status-word">{TASK_STATUS_WORD[status]}</span>;
    const named = { title: `Highest-priority session ${TASK_STATUS_DETAIL[status]}`, role: "img", "aria-label": TASK_STATUS_WORD[status] };
    if (status === "running")
      return (
        <span className="statusdot running task-status" {...named}>
          <span className="ind-wrap">
            <RunningIndicator />
          </span>
          {word}
        </span>
      );
    return (
      <span className={`statusdot statusdot-badge statusdot-${status}${status === "failed" ? " statusdot-chip" : ""} task-status`} {...named}>
        {status === "completed" ? <IdleDot /> : <StateIcon state={status} />}
        {word}
      </span>
    );
  }
  let indicator: ReactNode;
  switch (activity.status) {
    case "running":
      indicator = (
        <span className="ind-wrap task-state-indicator task-status-icon" title={`Highest-priority session ${TASK_STATUS_DETAIL.running}`} role="img" aria-label="Running">
          <RunningIndicator />
        </span>
      );
      break;
    case "waiting_for_input":
      indicator = (
        <span
          className="task-state-indicator task-status-icon statusdot-badge statusdot-waiting_for_input"
          title={`Highest-priority session ${TASK_STATUS_DETAIL.waiting_for_input}`}
          role="img"
          aria-label="Needs input"
        >
          <StateIcon state="waiting_for_input" />
        </span>
      );
      break;
    case "waiting_for_approval":
      indicator = (
        <span
          className="task-state-indicator task-status-icon statusdot-badge statusdot-waiting_for_approval"
          title={`Highest-priority session ${TASK_STATUS_DETAIL.waiting_for_approval}`}
          role="img"
          aria-label="Needs approval"
        >
          <StateIcon state="waiting_for_approval" />
        </span>
      );
      break;
    case "failed":
      indicator = (
        <span
          className="task-state-indicator task-status-icon statusdot-badge statusdot-failed"
          title={`Highest-priority session ${TASK_STATUS_DETAIL.failed}`}
          role="img"
          aria-label="Failed"
        >
          <StateIcon state="failed" />
        </span>
      );
      break;
    case "completed":
      indicator = (
        <span
          className="task-state-indicator task-status-icon statusdot-badge statusdot-completed"
          title={`Highest-priority session ${TASK_STATUS_DETAIL.completed}`}
          role="img"
          aria-label="Completed"
        >
          <IdleDot />
        </span>
      );
      break;
    default:
      return null;
  }
  return <span className="task-activity-indicators">{indicator}</span>;
}

const rememberedModelKey = (harness: string, repoPath?: string) => (repoPath ? `alinery.lastmodel.${repoPath}:${harness}` : `alinery.lastmodel.${harness}`);

/**
 * Model selector: a select-style trigger showing the chosen `provider/id`, opening either the
 * host's picker (`onOpenPicker`, the account-aware Vinculum dialog) or this component's own
 * per-harness list. The empty value means the harness default; the clear control restores it.
 */
export function ModelInput({
  harness,
  value,
  onChange,
  onCommit,
  style,
  repoPath,
  prefillRemembered = true,
  onOpenPicker,
  ariaLabel = "Model",
  placeholder = "Harness default",
}: {
  harness: string;
  value: string;
  onChange: (v: string) => void;
  onCommit?: (v: string) => void;
  style?: CSSProperties;
  repoPath?: string;
  prefillRemembered?: boolean;
  ariaLabel?: string;
  /**
   * Host the providers/models dialog instead of this component's own picker.
   *
   * Model picking lives in one place across the app, and it is the surface that also knows
   * about accounts -- so a model you cannot reach because you are not signed in tells you so.
   * `shared` cannot import it directly (that would cycle through `views`), so the page opens it
   * and this becomes a plain trigger.
   */
  onOpenPicker?: () => void;
  /** Shown when no model is chosen. */
  placeholder?: string;
}) {
  const [models, setModels] = useState<string[]>([]);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [pendingFavorites, setPendingFavorites] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const modelListRef = useRef<HTMLUListElement>(null);
  const favoriteContextRef = useRef(0);
  const favoriteReadRequestRef = useRef(0);
  const discoveryRequestRef = useRef(0);
  const favoritesReadyRef = useRef(false);
  const waitingDiscoveryRef = useRef<number | null>(null);
  const lastKey = rememberedModelKey(harness, repoPath);

  // Prefill from the last model remembered for this provider, if the field is empty.
  useEffect(() => {
    if (prefillRemembered && !value) {
      const last = harness && localStorage.getItem(lastKey);
      if (last) onChange(last);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [harness, repoPath, prefillRemembered]);

  useEffect(() => {
    const context = ++favoriteContextRef.current;
    const request = ++favoriteReadRequestRef.current;
    favoritesReadyRef.current = !harness.trim();
    waitingDiscoveryRef.current = null;
    setFavorites([]);
    setPendingFavorites(new Set());

    const finish = (next?: string[]) => {
      if (favoriteContextRef.current !== context) return;
      if (favoriteReadRequestRef.current === request && next) setFavorites(next);
      favoritesReadyRef.current = true;
      if (waitingDiscoveryRef.current === discoveryRequestRef.current) {
        waitingDiscoveryRef.current = null;
        setPickerOpen(true);
        setBusy(false);
      }
    };

    if (harness.trim()) {
      ipc
        .readModelFavorites(harness)
        .then(finish)
        .catch(() => finish());
    }

    return () => {
      if (favoriteContextRef.current === context) favoriteContextRef.current++;
      if (favoriteReadRequestRef.current === request) favoriteReadRequestRef.current++;
    };
  }, [harness]);

  useEffect(() => {
    const request = ++discoveryRequestRef.current;
    setModels([]);
    setPickerOpen(false);
    setBusy(false);
    waitingDiscoveryRef.current = null;

    return () => {
      if (discoveryRequestRef.current === request) discoveryRequestRef.current++;
    };
  }, [harness, repoPath]);

  useEffect(() => {
    if (pickerOpen) {
      setQ("");
      setIdx(0);
      const t = setTimeout(() => searchRef.current?.focus(), 40);
      return () => clearTimeout(t);
    }
  }, [pickerOpen]);

  const refresh = () => {
    if (!harness) {
      setModels([]);
      setPickerOpen(false);
      return;
    }
    const request = ++discoveryRequestRef.current;
    waitingDiscoveryRef.current = null;
    setBusy(true);
    // The daemon of `repoPath` (else the active repository) lists its own host's models.
    listModels(harness, repoPath)
      .then((next) => {
        if (discoveryRequestRef.current !== request) return;
        setModels(next);
        if (next.length && favoritesReadyRef.current) {
          setPickerOpen(true);
          setBusy(false);
        } else if (next.length) {
          waitingDiscoveryRef.current = request;
        } else {
          setPickerOpen(false);
          setBusy(false);
          toast("No models found");
        }
      })
      .catch(() => {
        if (discoveryRequestRef.current !== request) return;
        waitingDiscoveryRef.current = null;
        setModels([]);
        setPickerOpen(false);
        setBusy(false);
      });
  };

  const pick = (model: string) => {
    onChange(model);
    if (harness) localStorage.setItem(lastKey, model);
    setPickerOpen(false);
    onCommit?.(model);
  };

  const toggleFavorite = (model: string, favorite: boolean) => {
    if (!harness.trim() || !model.trim() || pendingFavorites.has(model)) return;
    const context = favoriteContextRef.current;
    favoriteReadRequestRef.current++;
    setPendingFavorites((pending) => new Set(pending).add(model));
    ipc
      .setModelFavorite(harness, model, !favorite)
      .then((next) => {
        if (favoriteContextRef.current === context) setFavorites(next);
      })
      .catch((error) => {
        if (favoriteContextRef.current === context) {
          toast.error(`Couldn't ${favorite ? "remove" : "add"} favorite ${model}: ${String(error)}`);
        }
      })
      .finally(() => {
        if (favoriteContextRef.current !== context) return;
        setPendingFavorites((pending) => {
          const next = new Set(pending);
          next.delete(model);
          return next;
        });
      });
  };

  const visible = deriveModelRows(models, favorites, q);
  const sel = Math.min(idx, Math.max(0, visible.length - 1));
  const occurrenceByModel = new Map<string, number>();
  const custom = q.trim();
  // A plain filter word stays a filter; a `provider/id` or a term with no matches is an id to use.
  const customOffered = custom.length > 0 && !models.includes(custom) && (visible.length === 0 || custom.includes("/"));
  const open = onOpenPicker ?? refresh;
  const clear = () => {
    onChange("");
    onCommit?.("");
  };

  return (
    <div className="model-select" style={style}>
      <input
        className="model-select-trigger field-input"
        role="combobox"
        readOnly
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={pickerOpen}
        aria-busy={busy || undefined}
        title={value || placeholder}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        onClick={() => {
          if (!busy) open();
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " " || e.key === "ArrowDown") {
            e.preventDefault();
            if (!busy) open();
          } else if ((e.key === "Backspace" || e.key === "Delete") && value) {
            e.preventDefault();
            clear();
          }
        }}
      />
      <span className="model-select-caret" aria-hidden="true">
        {busy ? "…" : <ChevronDown size={14} strokeWidth={1.6} />}
      </span>
      {value && (
        <button type="button" className="model-select-clear" aria-label={`Clear ${ariaLabel.toLowerCase()}`} title="Use harness default" onClick={clear}>
          <X size={13} strokeWidth={1.6} aria-hidden="true" />
        </button>
      )}
      {!onOpenPicker && pickerOpen && (
        <Dialog onClose={() => setPickerOpen(false)} ariaLabel={`Select model — ${harness}`}>
          <div className="mh">
            <span className="mt">Select model — {harness}</span>
            <button type="button" className="x" aria-label="Close" title="Close" onClick={() => setPickerOpen(false)}>
              <X size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
          <div className="mb">
            <input
              ref={searchRef}
              className="field-input"
              aria-label="Filter models"
              value={q}
              placeholder="Filter models or type a model id…"
              autoComplete="off"
              data-autofocus=""
              style={{ marginBottom: 8 }}
              onChange={(e) => {
                setQ(e.target.value);
                setIdx(0);
              }}
              onKeyDown={(e) => {
                const moveTo = (next: number) => {
                  setIdx(next);
                  modelListRef.current?.children[next]?.scrollIntoView({ block: "nearest" });
                };
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  moveTo(Math.min(sel + 1, visible.length - 1));
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  moveTo(Math.max(sel - 1, 0));
                } else if (e.key === "Enter") {
                  e.preventDefault();
                  if (visible[sel]) pick(visible[sel].model);
                  else if (customOffered) pick(custom);
                } else if (e.key === "Escape") {
                  e.preventDefault();
                  setPickerOpen(false);
                }
              }}
            />
            <ul className="list" aria-label="Models" ref={modelListRef} style={{ maxHeight: "50vh", overflowY: "auto" }}>
              {visible.length === 0 && !customOffered && <li className="row disabled">No matching models</li>}
              {visible.map((row, i) => {
                const action = row.favorite ? "Remove" : "Add";
                const label = `${action} ${row.model} ${row.favorite ? "from" : "to"} favorites`;
                const occurrence = occurrenceByModel.get(row.model) ?? 0;
                occurrenceByModel.set(row.model, occurrence + 1);
                return (
                  <li key={JSON.stringify([row.model, occurrence])} className={`row${i === sel ? " sel" : ""}`} onMouseEnter={() => setIdx(i)}>
                    <button type="button" className="model-selection-button" aria-label={`Select ${row.model}`} onClick={() => pick(row.model)}>
                      <div className="rt">
                        <div className="rtt">{row.model}</div>
                      </div>
                    </button>
                    <button
                      type="button"
                      className="model-favorite-button"
                      title={label}
                      aria-label={label}
                      aria-pressed={row.favorite}
                      disabled={!harness.trim() || !row.model.trim() || pendingFavorites.has(row.model)}
                      onClick={() => toggleFavorite(row.model, row.favorite)}
                    >
                      {row.favorite ? "★" : "☆"}
                    </button>
                  </li>
                );
              })}
              {customOffered && (
                <li className={`row${visible.length === 0 ? " sel" : ""}`}>
                  <button type="button" className="model-selection-button" aria-label={`Use custom model ${custom}`} onClick={() => pick(custom)}>
                    <div className="rt">
                      <div className="rtt">
                        Use <code>{custom}</code>
                      </div>
                      <div className="rts">Custom model id, not from the harness list</div>
                    </div>
                  </button>
                </li>
              )}
            </ul>
          </div>
        </Dialog>
      )}
    </div>
  );
}

export function ArchiveTaskModal({
  task,
  onCancel,
  onConfirm,
}: {
  task: { slug: string; name: string; has_worktree: boolean } | null;
  onCancel: () => void;
  onConfirm: (removeWorktree: boolean, onPhase: (phase: ArchiveTaskPhase) => void) => Promise<void>;
}) {
  const [removeWt, setRemoveWt] = useState(false);
  const [phase, setPhase] = useState<ArchiveTaskPhase | null>(null);
  const pending = useRef(false);
  const cancel = () => {
    if (!pending.current) onCancel();
  };
  const confirmArchive = async () => {
    if (pending.current) return;
    pending.current = true;
    setPhase("archiving");
    try {
      await onConfirm(removeWt, setPhase);
    } finally {
      pending.current = false;
      setPhase(null);
    }
  };
  useEffect(() => setRemoveWt(false), [task?.slug]);
  const progressLabel = phase === "archiving" ? "Archiving…" : phase === "removing-worktree" ? "Removing worktree…" : "";
  if (!task) return null;
  return (
    <Dialog onClose={cancel} role="alertdialog" ariaLabel="Archive task">
      <div className="mh">
        <span className="mt">Archive task</span>
        <button type="button" className="x" aria-label="Close" title="Close" disabled={phase !== null} onClick={cancel}>
          <X size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </div>
      <div className="mb">
        <p>Archive "{task.name}"? It becomes read-only — no new sessions, no commits, no push.</p>
        {task.has_worktree && (
          <div>
            <Checkbox checked={removeWt} onChange={setRemoveWt} disabled={phase !== null} label="Also permanently remove the worktree (uncommitted changes are lost)" />
            {removeWt && (
              <p className="dim">
                Restoring later keeps this task available for history and related-task links, but it does not recreate the worktree. New sessions, commits, and pushes remain
                unavailable; create a new task and tag this one as related to continue the work.
              </p>
            )}
          </div>
        )}
      </div>
      <div className="sr-only" role="status">
        {progressLabel}
      </div>
      <div className="mfoot">
        <button type="button" className="btn danger small" disabled={phase !== null} onClick={() => void confirmArchive()}>
          {progressLabel || "Archive task"}
        </button>
        {/* Safe default focus: Enter must never archive (same contract as confirm-focus.ts). */}
        <button type="button" className="btn ghost small" data-autofocus="" disabled={phase !== null} onClick={cancel}>
          Cancel
        </button>
      </div>
    </Dialog>
  );
}
