import { ArrowUpRight, ChevronDown, ChevronUp, FileText, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { defaultFocus, formatElapsed, needsNudge, type RolloutArtifact, type RolloutEntry, type RolloutRow } from "./rolloutModel";
import { hasAcknowledgedExit, observationDisplayKind } from "./sessionAttention";
import { Dialog, formatAbsolute, StatusDot } from "./shared";
import type { SessionDisplayMeta, SessionObservation } from "./types";
import type { SessionBare } from "./views/SessionView";
import { sessionIsRecoverable, sessionIsResumable, sessionTerminalLabel } from "./vinculumHarness";
import "./TaskRollout.css";

/** `index` is a session's place among the ones that ran together, written as a subscript: step 3's second is 3₂. */
function Bubble({ entry, state, index }: { entry: RolloutEntry; state: string; index?: number }) {
  const step = entry.stepNumber ? `Step ${entry.stepNumber}` : "Auxiliary session";
  return (
    <span
      className={`rollout-bubble${entry.auxiliary ? " aux" : ""}${index ? " sub" : ""}${state}`}
      role="img"
      aria-label={index ? `${step}, agent ${index}` : step}
      title={index ? entry.session.name || entry.title : undefined}
    >
      {entry.stepNumber ?? ""}
      {index ? <sub>{index}</sub> : null}
    </span>
  );
}

/** Never empty: a step that has published nothing still shows a sliver, so its line reads as started. */
const MIN_PROGRESS = 0.06;

/** A group shows this many of its sessions as bubbles, then a count of the rest. */
const MAX_DOTS = 12;

/** Keep file count from determining a row's width (or turning an expanded step into a wall of files). */
const MAX_ARTIFACTS = 3;

function RolloutArtifacts({ artifacts, label, onOpen }: { artifacts: RolloutArtifact[]; label: string; onOpen: (path: string) => void }) {
  const [showAll, setShowAll] = useState(false);
  const remaining = artifacts.length - MAX_ARTIFACTS;
  const close = () => setShowAll(false);
  const fileButton = (artifact: RolloutArtifact, full = false) => (
    <button
      key={artifact.path}
      type="button"
      className="rollout-artifact"
      disabled={artifact.pending}
      aria-label={full ? artifact.path : artifact.path.slice(artifact.path.lastIndexOf("/") + 1)}
      title={artifact.pending ? `${artifact.path} — not written yet` : artifact.path}
      onClick={() => {
        close();
        onOpen(artifact.path);
      }}
    >
      <FileText size={full ? 16 : 12} aria-hidden="true" />
      <span className="rollout-artifact-name">{full ? artifact.path : artifact.path.slice(artifact.path.lastIndexOf("/") + 1)}</span>
      {full && artifact.pending && <span className="rollout-artifact-pending">Not written yet</span>}
    </button>
  );
  return (
    <div className="rollout-artifacts">
      {artifacts.slice(0, MAX_ARTIFACTS).map((artifact) => fileButton(artifact))}
      {remaining > 0 && (
        <button
          type="button"
          className="rollout-artifact rollout-artifact-more"
          aria-haspopup="dialog"
          aria-label={`Show all ${artifacts.length} files for ${label}`}
          title={`Show all ${artifacts.length} files`}
          onClick={(event) => {
            // WebKit does not focus clicked buttons; the shared dialog restores focus to its opener.
            event.currentTarget.focus();
            setShowAll(true);
          }}
        >
          +{remaining} {remaining === 1 ? "file" : "files"}
        </button>
      )}
      {showAll && (
        <Dialog onClose={close} ariaLabel={`Files for ${label}`} className="rollout-files-dialog">
          <div className="mh">
            <span className="mt">
              Files for {label} ({artifacts.length})
            </span>
            <button type="button" className="x" aria-label="Close files" title="Close files" data-autofocus onClick={close}>
              <X size={18} aria-hidden="true" />
            </button>
          </div>
          <div className="rollout-files-list">{artifacts.map((artifact) => fileButton(artifact, true))}</div>
        </Dialog>
      )}
    </div>
  );
}

/**
 * A task as one conversation: every session in the order it ran, each introduced by its step's bubble. A running
 * session shows one line of what it is doing; a click opens its messages in place. The session itself is mounted
 * for both (`renderSession`), so nothing here is a second conversation, and its composer lands in the one box
 * pinned at the bottom. Sessions that ran at the same time are a group: one line for the step, then a line each.
 */
export function TaskRollout({
  rows,
  observations,
  repoPath,
  slug,
  now,
  renderSession,
  onOpenSession,
  onOpenArtifact,
}: {
  rows: RolloutRow[];
  observations: Record<string, SessionObservation>;
  repoPath: string;
  slug: string;
  /** Epoch seconds. */
  now: number;
  /** The session of a row, without its own header; `collapse` closes the row (the session was archived). */
  renderSession: (session: SessionDisplayMeta, bare: SessionBare, collapse: () => void) => ReactNode;
  onOpenSession: (session: SessionDisplayMeta) => void;
  onOpenArtifact: (path: string) => void;
}) {
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const [picked, setPicked] = useState("");
  const [composerSlot, setComposerSlot] = useState<HTMLElement | null>(null);
  const kindOf = (entry: RolloutEntry) => (observations[entry.session.id] ? observationDisplayKind(observations[entry.session.id]) : "loading");
  const asked = (entry: RolloutEntry) => ["waiting_for_input", "waiting_for_approval"].includes(kindOf(entry));
  const nudge = (entry: RolloutEntry) => kindOf(entry) === "idle" && needsNudge(entry.execution, entry.session.id);
  /** Its step stopped before it was accepted and the conversation is on disk: only the person can bring it back. */
  const recoverable = (entry: RolloutEntry) => !entry.session.archived && sessionIsRecoverable(entry.session.harness, entry.session.id, entry.execution);
  /** A session of no step that ran and ended: it can be reopened, but nothing waits on it. */
  const resumable = (entry: RolloutEntry) =>
    !entry.session.archived && sessionIsResumable(entry.session.harness, entry.session.generic, entry.execution, entry.end != null && entry.session.started_at != null);
  const needsUser = (entry: RolloutEntry) => !entry.session.archived && (asked(entry) || Boolean(entry.review) || nudge(entry) || recoverable(entry));
  /** Why a session that is not working stopped. A plain idle session with no step of its own has no verdict. */
  const verdictOf = (entry: RolloutEntry): SessionBare["verdict"] => {
    if (entry.review) return { label: "Review", text: entry.review, needsUser: true };
    if (recoverable(entry)) return { label: "Recoverable", text: "stopped before this step was accepted", needsUser: true };
    const state = observations[entry.session.id]?.state;
    if (["failed", "errored"].includes(kindOf(entry))) {
      const reason = state?.playbook.state === "failed" ? state.playbook.reason : state?.agent.state === "errored" ? state.agent.reason : "";
      return { label: "Failed", text: reason || entry.execution?.error || undefined, failed: true };
    }
    if (asked(entry)) return { label: "Asked", text: observations[entry.session.id]?.wait_prompt, needsUser: true };
    if (nudge(entry))
      return entry.execution?.nudges_spent ? { label: "Stuck", text: "reminders used up, still not finished", needsUser: true } : { label: "Stopped", needsUser: true };
    // An automatic step that stopped is about to be reminded by the engine: not the person's turn yet.
    if (kindOf(entry) === "idle" && entry.execution?.owner_session_id === entry.session.id && !entry.execution.receipt_id) return { label: "Stopped" };
  };
  const stateOf = (entry: RolloutEntry): "needs-user" | "running" | "failed" | "done" | "" => {
    const kind = kindOf(entry);
    if (needsUser(entry)) return "needs-user";
    if (kind === "busy" || kind === "starting") return "running";
    if (kind === "failed" || kind === "errored" || kind === "stale") return "failed";
    return entry.execution?.receipt_id || kind === "completed" ? "done" : "";
  };
  const stateClass = (entry: RolloutEntry) => (stateOf(entry) ? ` ${stateOf(entry)}` : "");
  const isOpen = (entry: RolloutEntry) => toggled[entry.session.id] ?? needsUser(entry);

  // The one composer talks to a running session: the one the reader picked or last opened, else one waiting on them, else the newest step.
  // A stopped session that can be brought back holds the box too, as a Recover button: when picked, or by the same order when nothing is running.
  // ponytail: no menu; the reader changes it by clicking a session's line or bubble.
  const pickable = (entry: RolloutEntry) => !entry.session.archived && (entry.end == null || recoverable(entry) || resumable(entry));
  const reachable = rows.flat().filter((entry) => pickable(entry) && entry.session.worktree);
  const running = reachable.filter((entry) => entry.end == null);
  const pool = running.length ? running : reachable;
  const target = reachable.find((entry) => entry.session.id === picked) ?? (pool.length ? pool.find((entry) => entry.session.id === defaultFocus(pool, needsUser)) : undefined);

  // A session that starts waiting on the reader takes the composer, and with it the question card; they can pick another again.
  const waiting = running
    .filter(needsUser)
    .map((entry) => entry.session.id)
    .join(",");
  useEffect(() => {
    if (waiting) setPicked("");
  }, [waiting]);

  /** The session the composer sends to wears a ring on its bubble, wherever that bubble is drawn. */
  const bubbleState = (entry: RolloutEntry) => `${stateClass(entry)}${entry === target ? " target" : ""}`;
  const targetRow = rows.find((row) => target && row.includes(target));
  /** The same ringed bubble sits in the composer, before its prompt mark: the box says who it sends to. */
  const composerMark = target && (
    <span className="rollout-to" title={`Sending to ${[target.title, target.session.name].filter(Boolean).join(" · ")}`}>
      <Bubble entry={target} state={bubbleState(target)} index={targetRow && targetRow.length > 1 ? targetRow.indexOf(target) + 1 : 0} />
    </span>
  );

  // One scroll for the whole task: follow new output while the reader is at the bottom, and stay put once they scroll up.
  const stream = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const stick = useRef(true);
  useEffect(() => {
    const el = stream.current;
    if (!el || !list.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(list.current);
    // The stream itself shrinks when the box under it grows (the question card, a taller composer): keep the last line in view.
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // The line beside a step is its progress: the files its sessions owe, filled as they are written.
  const progress = (entries: RolloutEntry[], label: string) => {
    const owed = entries.flatMap((item) => item.artifacts);
    const total = owed.length;
    const done = owed.filter((artifact) => !artifact.pending).length;
    const fraction = total ? Math.max(MIN_PROGRESS, done / total) : entries.every((item) => item.end != null) ? 1 : MIN_PROGRESS;
    return (
      <span
        className={`rollout-rule${entries.some((item) => stateOf(item) === "running") ? " working" : ""}`}
        role="progressbar"
        aria-label={`${label} artifacts`}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        title={total ? `${done} of ${total} artifacts written` : undefined}
      >
        <span className="rollout-rule-fill" style={{ width: `${fraction * 100}%` }} />
      </span>
    );
  };

  /** One session: its line, its conversation or preview, its files. In a group the session's own name leads, since the step is the group's. */
  const turn = (entry: RolloutEntry, index = 0) => {
    const member = index > 0;
    const s = entry.session;
    const open = isOpen(entry);
    const live = entry.end == null && !s.archived;
    const superseded = Boolean(entry.execution && entry.execution.owner_session_id !== s.id);
    const toggle = () => {
      setToggled((current) => ({ ...current, [s.id]: !open }));
      // Clicking a session's line is how the reader says which one they are talking to.
      if (pickable(entry)) setPicked(s.id);
    };
    return (
      // A closed member is one table-like line: its preview and files sit in the line, by CSS alone, so the session never moves or remounts.
      <div key={s.id} className={`rollout-turn${member ? " member" : ""}${member && !open ? " inline" : ""}`}>
        <div className="rollout-mark">
          <button type="button" className="rollout-toggle" aria-expanded={open} disabled={!s.worktree} onClick={toggle}>
            <Bubble entry={entry} state={bubbleState(entry)} index={index} />
            <span className="rollout-step-title">{member ? s.name || entry.title : entry.title}</span>
            {!member && s.name && <span className="rollout-step-name">{s.name}</span>}
          </button>
          {progress([entry], member ? s.name || entry.title : entry.title)}
          <StatusDot
            id={s.id}
            slug={slug}
            repoPath={repoPath}
            observation={observations[s.id] ?? null}
            superseded={superseded}
            stepStatus={entry.review ? "Ready for review" : needsNudge(entry.execution, s.id) ? "Needs a nudge" : undefined}
            exitCode={s.exit_code}
            exitAcknowledged={hasAcknowledgedExit(s)}
            terminalLabel={superseded ? null : sessionTerminalLabel(s.harness, s.id, entry.execution, entry.end != null)}
          />
          <span className="rollout-elapsed" title={`Started ${formatAbsolute(entry.start)}`}>
            {formatElapsed((entry.end ?? now) - entry.start)}
          </span>
          <button type="button" className="btn ghost small rollout-open" aria-label="Open session" title="Open session" disabled={!s.worktree} onClick={() => onOpenSession(s)}>
            <ArrowUpRight size={14} aria-hidden="true" />
          </button>
        </div>
        {/* A running session stays mounted while collapsed: its one-line preview and its composer come from it. So does the one the box is addressed to. */}
        {s.worktree && (open || live || entry === target) && (
          <div className="rollout-session">
            {renderSession(
              s,
              {
                composerSlot: target?.session.id === s.id ? composerSlot : null,
                composerMark,
                composerLabel: target?.session.id === s.id ? [target.title, target.session.name].filter(Boolean).join(" · ") : undefined,
                preview: !open,
                verdict: verdictOf(entry),
                onExpand: toggle,
              },
              () => setToggled((current) => ({ ...current, [s.id]: false })),
            )}
          </div>
        )}
        {entry.artifacts.length > 0 && <RolloutArtifacts artifacts={entry.artifacts} label={s.name || entry.title} onOpen={onOpenArtifact} />}
      </div>
    );
  };

  return (
    <div className="rollout">
      <div
        className="rollout-stream"
        ref={stream}
        onScroll={(event) => {
          const el = event.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 72;
        }}
      >
        {rows.length === 0 && <p className="dim">No sessions yet.</p>}
        <ol className="rollout-rows" aria-label="Rollout" ref={list}>
          {rows.map((row) => {
            if (row.length === 1) {
              return (
                <li key={row[0].session.id} className="rollout-row">
                  {turn(row[0])}
                </li>
              );
            }
            const lead = row.find((entry) => !entry.auxiliary) ?? row[0];
            const title = row.every((entry) => entry.title === lead.title) ? lead.title : "Running together";
            const count = (state: string) => row.filter((entry) => stateOf(entry) === state).length;
            const stopped = row.filter((entry) => verdictOf(entry)?.label === "Stopped").length;
            const summary = [
              `${row.length} agents`,
              count("done") && `${count("done")} done`,
              count("failed") && `${count("failed")} failed`,
              count("needs-user") && `${count("needs-user")} waiting on you`,
              stopped && `${stopped} stopped`,
            ]
              .filter(Boolean)
              .join(" · ");
            // A group is one line until the reader opens it, or one of its sessions is waiting on them.
            const id = row[0].session.id;
            const open = toggled[`group:${id}`] ?? row.some(needsUser);
            const flip = () => setToggled((current) => ({ ...current, [`group:${id}`]: !open }));
            return (
              <li key={id} className="rollout-row rollout-group">
                <div className="rollout-mark rollout-group-mark">
                  <button type="button" className="rollout-toggle" aria-expanded={open} onClick={flip}>
                    <Bubble entry={lead} state="" />
                    <span className="rollout-step-title">{title}</span>
                    <span className="rollout-step-name">{summary}</span>
                  </button>
                  {progress(row, title)}
                  <button type="button" className="btn ghost small rollout-open" aria-label={`${open ? "Hide" : "Show"} ${row.length} agents`} onClick={flip}>
                    {open ? <ChevronUp size={14} aria-hidden="true" /> : <ChevronDown size={14} aria-hidden="true" />}
                  </button>
                </div>
                {/* Closed, a numbered bubble per session says this line holds more than a single step; one of them opens the group at its session. */}
                {!open && (
                  <div className="rollout-dots">
                    {row.slice(0, MAX_DOTS).map((entry, at) => (
                      <button
                        key={entry.session.id}
                        type="button"
                        className="rollout-dot"
                        aria-label={`Open ${entry.session.name || entry.title}`}
                        onClick={() => {
                          setToggled((current) => ({ ...current, [`group:${id}`]: true, [entry.session.id]: true }));
                          if (pickable(entry)) setPicked(entry.session.id);
                        }}
                      >
                        <Bubble entry={entry} state={bubbleState(entry)} index={at + 1} />
                      </button>
                    ))}
                    {row.length > MAX_DOTS && <span>… +{row.length - MAX_DOTS}</span>}
                  </div>
                )}
                {/* Closed, only the session the composer talks to stays mounted, unseen: its composer comes from it. */}
                <div hidden={!open}>{row.map((entry, at) => (open || entry === target ? turn(entry, at + 1) : null))}</div>
              </li>
            );
          })}
        </ol>
      </div>
      <div className="rollout-composer">
        <div className="rollout-composer-slot" ref={setComposerSlot} data-empty={target ? "Connecting to the session…" : "No session is running. Start one to send a message."} />
      </div>
    </div>
  );
}
