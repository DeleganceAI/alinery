import { useEffect, useMemo, useRef, useState } from "react";
import { IdleDot, StateIcon } from "../Indicators";
import { hasUnacknowledgedExit, type SessionNotice, type SessionNoticeRow, sessionListItemKey } from "../sessionAttention";
import { EmptyState, InlineStatus, LoadingState, repoName, SessionTimestamp, useMinuteNow } from "../shared";
import type { BoardNav, SessionListItem } from "../types";
import type { SessionNoticeError } from "../useSessionNoticeSnapshot";

const NOTICE_LABEL: Record<SessionNotice, string> = {
  waiting_for_input: "Needs input",
  waiting_for_approval: "Needs approval",
  failure: "Failed",
  unread_completion: "Completed",
};

function NoticeBadge({ notice }: { notice: SessionNotice }) {
  if (notice === "unread_completion") {
    return (
      <span className="statusdot statusdot-badge statusdot-completed">
        <IdleDot />
        {NOTICE_LABEL[notice]}
      </span>
    );
  }
  const state = notice === "failure" ? "failed" : notice;
  return (
    <span className={`statusdot statusdot-badge statusdot-${state}`}>
      <StateIcon state={state} />
      {NOTICE_LABEL[notice]}
    </span>
  );
}

// When the row began to need the person. A completion and an exited failure carry their own stamp; a wait or a live
// failure carries none, so its row shows no time rather than an older one.
function noticeSince({ item, notice }: SessionNoticeRow): number | null {
  if (notice === "unread_completion") return item.semantic?.phase_completed_at ?? null;
  if (notice === "failure" && hasUnacknowledgedExit(item)) return item.ended_at ?? null;
  return null;
}

export function NotificationsList({
  allRepos,
  activeRepo,
  rows,
  loaded,
  error,
  busy,
  onClear,
  onClearAll,
  onOpen,
  registerNav,
}: {
  allRepos: boolean;
  activeRepo: string;
  rows: SessionNoticeRow[];
  loaded: boolean;
  error: SessionNoticeError | null;
  busy: boolean;
  onClear: () => void | Promise<void>;
  onClearAll: () => void | Promise<void>;
  onOpen: (item: SessionListItem) => void;
  registerNav: (nav: BoardNav | null) => void;
}) {
  const [selectedKey, setSelectedKey] = useState("");
  const now = useMinuteNow();
  const displayedRows = useMemo(() => (allRepos ? rows : rows.filter((row) => row.item.repo_path === activeRepo)), [activeRepo, allRepos, rows]);
  const rowsRef = useRef(displayedRows);
  rowsRef.current = displayedRows;

  useEffect(() => {
    if (displayedRows.length === 0) {
      setSelectedKey("");
      return;
    }
    if (!displayedRows.some((row) => sessionListItemKey(row.item) === selectedKey)) {
      setSelectedKey(sessionListItemKey(displayedRows[0].item));
    }
  }, [displayedRows, selectedKey]);

  useEffect(() => {
    const moveRow = (delta: number) => {
      const currentRows = rowsRef.current;
      if (currentRows.length === 0) return;
      const index = currentRows.findIndex((row) => sessionListItemKey(row.item) === selectedKey);
      const next = Math.max(0, Math.min(currentRows.length - 1, (index < 0 ? 0 : index) + delta));
      setSelectedKey(sessionListItemKey(currentRows[next].item));
    };
    const openSelected = () => {
      const selected = rowsRef.current.find((row) => sessionListItemKey(row.item) === selectedKey) ?? rowsRef.current[0];
      if (selected) onOpen(selected.item);
    };
    registerNav({ moveRow, moveCol: () => {}, openSelected, duplicateSelected: () => {}, archiveSelected: () => {} });
    return () => registerNav(null);
  }, [onOpen, registerNav, selectedKey]);

  if (!loaded) return <LoadingState label="Loading notifications" />;

  const actionsDisabled = busy || rows.length === 0;
  return (
    <div className="listwrap">
      <div className="listhead">
        <h1 className="view-title">Notifications</h1>
        <span className="dim">{displayedRows.length === 1 ? "1 notice" : `${displayedRows.length} notices`}</span>
        <div className="notification-actions">
          {/* Both act on every repository's notices, not only the rows in view. */}
          <button
            type="button"
            className="btn ghost small"
            disabled={actionsDisabled}
            title="Mark completions and failed exits read, in every repository. Sessions waiting for you and other failures stay listed."
            onClick={() => void onClear()}
          >
            Clear finished
          </button>
          <button
            type="button"
            className="btn ghost small"
            disabled={actionsDisabled}
            title="Mark completions and failed exits read, and hide sessions waiting for you and other failures, in every repository. Each of those comes back when it asks or changes again."
            onClick={() => void onClearAll()}
          >
            Clear all, including waiting
          </button>
        </div>
      </div>
      {error && (
        <InlineStatus tone="error" detail={error.detail}>
          {error.source === "load" ? "Could not load notifications." : "Could not clear notifications."}
        </InlineStatus>
      )}
      {!error && displayedRows.length === 0 ? (
        <div className="list list-empty">
          <EmptyState title="No notifications" hint="Sessions waiting for you, failures, and unread completions appear here." />
        </div>
      ) : (
        <div className="list notification-list">
          {displayedRows.map(({ item, notice }) => {
            const key = sessionListItemKey(item);
            const since = noticeSince({ item, notice });
            return (
              <button key={key} type="button" className={`row notification-row${key === selectedKey ? " sel" : ""}`} onClick={() => onOpen(item)}>
                <span className="notification-condition">
                  <NoticeBadge notice={notice} />
                </span>
                <span className="notification-identity">
                  <strong>{item.task_name}</strong>
                  {/* The session's name says what is waiting. Its id stays as the tooltip, and as the line itself for a session not yet named. */}
                  <span className={item.name ? "notification-session" : "mono"} title={item.name ? item.id : undefined}>
                    {item.name || item.id}
                  </span>
                </span>
                <span className="notification-context">
                  <span>{item.playbook_title || item.playbook}</span>
                  <span>{item.step_title || item.phase || "Generic"}</span>
                  {allRepos && <span className="repochip">{repoName(item.repo_path)}</span>}
                </span>
                <span className="notification-time">{since != null && <SessionTimestamp kind="updated" value={since} now={now} />}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
