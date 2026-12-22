import { ArrowUpRight, FileText } from "lucide-react";
import { lazy, type ReactNode, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ChatPrefs } from "../chat/visibility";
import { lineageSessionIntent } from "../executionLineage";
import type { HomeAsk, HomeReason, HomeRun } from "../homeModel";
import { formatElapsed, isLive } from "../rolloutModel";
import { sessionListItemKey } from "../sessionAttention";
import { isTurnActive } from "../sessionMessage";
import { formatAge, LoadingState, repoName } from "../shared";
import { readArtifactText, useTaskArtifacts } from "../sync/artifacts";
import type { ChatThread, ExecutionRecord, SessionListItem, SessionObservation, TaskExecutionReply, View } from "../types";
import { useFollowEnd } from "../useFollowEnd";
import { ChatThreadBody } from "./ChatThreadBody";
import { threadKey, threadLabel, useChatThread } from "./chatThreadSession";
import type { SessionBare } from "./SessionView";
import { HIT_TEXT, StopResumeButtons } from "./TaskRunPanel";
import "../TaskRollout.css";

// It brings mermaid, which only a document needs.
const ArtifactMarkdown = lazy(() => import("../ArtifactMarkdown").then((module) => ({ default: module.ArtifactMarkdown })));

/** What `renderSession` needs to mount a session, the same fields a session page is opened with. */
export type HomeSession = Pick<Extract<View, { kind: "session" }>, "id" | "cwd" | "taskSlug" | "phase" | "harness" | "model" | "playbook" | "intent">;
export type RenderSession = (repoPath: string, target: HomeSession, bare: SessionBare, onOpenPath: () => void) => ReactNode;

export const REASON_LABEL: Record<HomeReason, string> = {
  waiting_for_input: "Needs input",
  waiting_for_approval: "Needs approval",
  failure: "Failed",
  review: "Needs review",
  out_of_reminders: "Needs a nudge",
  check_in: "Paused at a check-in",
};

function DeskHead({ title, meta, onOpen }: { title: string; meta: string; onOpen: () => void }) {
  return (
    <div className="home-desk-head">
      <h2 title={title}>{title}</h2>
      <span className="home-meta">{meta}</span>
      <button type="button" className="btn ghost small" onClick={onOpen}>
        Open
        <ArrowUpRight size={14} strokeWidth={1.5} aria-hidden="true" />
      </button>
    </div>
  );
}

type TaskProps = {
  row: HomeRun;
  reply: TaskExecutionReply | undefined;
  items: SessionListItem[];
  observations: Record<string, SessionObservation>;
  /** The task has moved on and this is how it was: a message about it is still being written. */
  behind: boolean;
  /** Everything has reported, so what is shown first is what is being read. */
  settled: boolean;
  /** Archived or removed while it was being read: there is nothing left to act on. */
  gone: boolean;
  onOpen: () => void;
  onDiagramZoomOpenChange: (open: boolean) => void;
  renderSession: RenderSession;
};

type Field = HTMLTextAreaElement | HTMLInputElement;
/** The box beside the list that holds a message the person is in the middle of. A box elsewhere in the app is about something else. */
export function beingWritten(): Field | null {
  const field = document.activeElement;
  return (field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement) && field.value && field.closest(".home-desk") ? field : null;
}

export const askKey = (ask: HomeAsk) => ask.session?.id ?? ask.execution?.id ?? ask.reason;

/** The work of one task: what it asks of the person, one thing at a time, or what it is doing. */
export function TaskDesk(props: TaskProps) {
  const { row, reply, settled, gone, onOpen } = props;
  const { task, asks } = row;
  const [picked, setPicked] = useState("");
  const ask = asks.find((item) => askKey(item) === picked) ?? asks[0];
  // What is being read stays when a more urgent one arrives above it.
  const at = ask && askKey(ask);
  useEffect(() => {
    if (settled && at) setPicked(at);
  }, [settled, at]);
  const nameOf = (item: HomeAsk) => stepTitle(props, item.execution) || item.session?.name || item.session?.step_title || "";
  const playbook = task.playbook_title || reply?.definition.title;
  return (
    <>
      <DeskHead title={task.name} meta={[(ask && nameOf(ask)) || playbook, repoName(task.repo_path)].filter(Boolean).join(" · ")} onOpen={onOpen} />
      {!gone && asks.length > 1 && (
        <fieldset className="btn-group home-asks" aria-label="What needs you">
          {asks.map((item) => (
            <button key={askKey(item)} type="button" className="btn ghost small" aria-pressed={item === ask} onClick={() => setPicked(askKey(item))}>
              {[nameOf(item), REASON_LABEL[item.reason]].filter(Boolean).join(": ")}
            </button>
          ))}
        </fieldset>
      )}
      {gone ? (
        <div className="home-desk-body">
          <p className="home-says">This task was archived or removed.</p>
        </div>
      ) : ask ? (
        <Ask key={askKey(ask)} {...props} ask={ask} />
      ) : (
        <Progress {...props} />
      )}
    </>
  );
}

function stepTitle({ row, reply }: Pick<TaskProps, "row" | "reply">, execution: ExecutionRecord | undefined): string {
  const key = execution?.candidate.step_key;
  if (!key) return "";
  return reply?.definition.step.find((step) => step.key === key)?.title ?? row.task.playbook_steps.find((step) => step.key === key)?.title ?? key;
}

const observationsById = ({ items, observations }: Pick<TaskProps, "items" | "observations">) =>
  Object.fromEntries(items.map((item) => [item.id, observations[sessionListItemKey(item)]]));

/** Held by the person, with steps still to do. */
export const isPaused = (reply: TaskExecutionReply | undefined) =>
  !!reply?.state.paused && Object.values(reply.state.executions ?? {}).some((execution) => execution.lifecycle !== "completed");

const MOVED = "This has moved on since you started writing. Send or clear your message to see where it is now.";

/** The sentence above the work. An open question needs none: its card says it. */
function says(props: TaskProps, { reason, session, execution }: HomeAsk): string {
  if (props.behind) return MOVED;
  const observation = session && props.observations[sessionListItemKey(session)];
  const name = stepTitle(props, execution) || session?.name || session?.step_title || "This session";
  if (reason === "check_in") return `${HIT_TEXT[props.reply?.state.check_in_hit ?? ""] ?? "Paused"}. No new session starts until you resume.`;
  if (reason === "review") return `${name} is ready for your review.${execution?.ready?.endpoint ? " It is the last step, and finishing it closes the session." : ""}`;
  if (reason === "failure") {
    const state = observation?.state;
    const why = execution?.error || (state?.playbook.state === "failed" ? state.playbook.reason : state?.agent.state === "errored" ? state.agent.reason : "");
    return why ? `${name} failed: ${why}` : `${name} stopped before it finished.`;
  }
  if (observation?.asked) return "";
  if (observation?.wait_prompt) return observation.wait_prompt;
  if (observation?.state?.agent.state === "idle") return `${name} stopped without finishing or asking. Send a message to carry on.`;
  return `${name} is waiting for you.`;
}

function Ask({ ask, ...props }: TaskProps & { ask: HomeAsk }) {
  const { row, reply, behind, onOpen } = props;
  const { repo_path: repo, slug } = row.task;
  const { session, execution, reason } = ask;
  const [open, setOpen] = useState(false);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const { stream, content, onScroll } = useFollowEnd<HTMLDivElement, HTMLDivElement>(open);
  const sentence = says(props, ask);
  return (
    <>
      <div className="home-desk-body" ref={stream} onScroll={onScroll}>
        <div className="home-desk-col" ref={content}>
          {sentence && <p className="home-says">{sentence}</p>}
          {reason === "check_in" && !behind && (
            <div className="home-acts">
              <StopResumeButtons repo={repo} slug={slug} view={reply} observations={observationsById(props)} />
            </div>
          )}
          {session && <SessionLine {...props} session={session} open={open} onToggle={() => setOpen(!open)} slot={slot} />}
          {reason === "review" && execution && !open && (
            <Written repo={repo} slug={slug} execution={execution} onOpen={onOpen} onDiagramZoomOpenChange={props.onDiagramZoomOpenChange} />
          )}
        </div>
      </div>
      {session && <MessageSlot session={session} slot={setSlot} />}
    </>
  );
}

/** Where the session puts its message box. The words show until it does, or for good once it has ended. */
const MessageSlot = ({ session, slot }: { session: SessionListItem; slot: (at: HTMLElement | null) => void }) => (
  <div className="home-desk-foot rollout-composer">
    <div
      className="rollout-composer-slot"
      ref={slot}
      data-empty={session.ended_at == null ? "Connecting to the session…" : "This session has ended. Open the task to see what it left."}
    />
  </div>
);

/** The session itself, as one line of what it last said. A click opens the conversation in place, as a step does on the task's page. */
function SessionLine({
  row,
  reply,
  session,
  open,
  onToggle,
  slot,
  onOpen,
  renderSession,
}: TaskProps & { session: SessionListItem; open: boolean; onToggle: () => void; slot: HTMLElement | null }) {
  // The button that was pressed goes away. Its counterpart takes the keyboard.
  const box = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);
  const toggle = () => {
    pressed.current = true;
    onToggle();
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per opening or hiding
  useLayoutEffect(() => {
    if (pressed.current) box.current?.querySelector<HTMLElement>(open ? ".home-hide" : ".rollout-preview")?.focus();
    pressed.current = false;
  }, [open]);
  if (!session.worktree) return null;
  return (
    <div className="home-session" ref={box}>
      {open && (
        <button type="button" className="btn ghost small home-hide" aria-expanded={true} onClick={toggle}>
          Hide conversation
        </button>
      )}
      {renderSession(
        row.task.repo_path,
        {
          id: session.id,
          cwd: session.worktree,
          taskSlug: session.task_slug,
          phase: session.phase,
          harness: session.harness,
          model: session.model,
          playbook: session.playbook,
          intent: lineageSessionIntent(reply?.state, session),
        },
        { composerSlot: slot, preview: !open, verdict: { label: "Last message" }, onExpand: toggle, keepFocus: true, finish: true },
        onOpen,
      )}
    </div>
  );
}

/** The document a step wrote for the review, read here so it can be judged without leaving. */
function Written({
  repo,
  slug,
  execution,
  onOpen,
  onDiagramZoomOpenChange,
}: {
  repo: string;
  slug: string;
  execution: ExecutionRecord;
  onOpen: () => void;
  onDiagramZoomOpenChange: (open: boolean) => void;
}) {
  const artifacts = useTaskArtifacts(repo, slug);
  const [picked, setPicked] = useState("");
  const [read, setRead] = useState<{ key: string; text?: string; error?: string }>({ key: "" });
  // The daemon says which step wrote a file, also for an output with a wildcard. One still to come has no time.
  const files = artifacts.items.filter((item) => item.execution_id === execution.id && item.modified_at_ms != null);
  const file = files.find((item) => item.name === picked) ?? files.find((item) => item.name.endsWith(".md")) ?? files[0];
  const name = file?.name.endsWith(".md") ? file.name : "";
  const key = name && `${name}\u0000${file?.modified_at_ms ?? ""}`;
  useEffect(() => {
    if (!name) return;
    let live = true;
    readArtifactText(repo, slug, name).then(
      (text) => live && setRead({ key, text }),
      (error) => live && setRead({ key, error: String(error) }),
    );
    return () => {
      live = false;
    };
  }, [repo, slug, name, key]);
  if (!file && !artifacts.ready) return <LoadingState label="Loading what it wrote…" />;
  if (!file) return execution.outputs.length ? <p className="home-meta">What it wrote is not listed here. Open the task to look for it.</p> : null;
  // A rewrite keeps the last text on screen until the new one is read.
  const shown = read.key.startsWith(`${name}\u0000`) ? read : undefined;
  return (
    <>
      {files.length > 1 && (
        <fieldset className="btn-group home-files" aria-label="What this step wrote">
          {files.map((item) => (
            <button key={item.name} type="button" className="btn ghost small" aria-pressed={item === file} onClick={() => setPicked(item.name)}>
              {item.name.slice(item.name.lastIndexOf("/") + 1)}
            </button>
          ))}
        </fieldset>
      )}
      {!name ? (
        <button type="button" className="btn ghost small" onClick={onOpen}>
          <FileText size={14} strokeWidth={1.5} aria-hidden="true" />
          Open {file.name.slice(file.name.lastIndexOf("/") + 1)} in the task
        </button>
      ) : shown?.error ? (
        <p role="alert">
          Couldn't read {name}: {shown.error}
        </p>
      ) : shown?.text === undefined ? (
        <LoadingState label="Loading what it wrote…" />
      ) : (
        <Suspense fallback={<LoadingState label="Loading what it wrote…" />}>
          <article className="md artifactmd">
            <ArtifactMarkdown text={shown.text} repoPath={repo} taskSlug={slug} artifactPath={name} onDiagramZoomOpenChange={onDiagramZoomOpenChange} />
          </article>
        </Suspense>
      )}
    </>
  );
}

/** More than this many sessions side by side are counted, not shown: each one here is a live connection. */
const MAX_LINES = 3;

/** A task that needs nothing: what its sessions are doing now, then its steps. */
function Progress(props: TaskProps) {
  const { row, reply, items, observations, behind } = props;
  const [open, setOpen] = useState("");
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const { stream, content, onScroll } = useFollowEnd<HTMLDivElement, HTMLDivElement>(!!open);
  // The steps' own sessions, then any that work beside the run.
  const owners = row.working.map((execution) => execution.owner_session_id);
  const sessions = items.filter((item) => owners.includes(item.id) || (!item.archived && isTurnActive({ observation: observations[sessionListItemKey(item)] })));
  // An open conversation stays when its turn or step ends: it is being read, or written in.
  const lines = items
    .filter((item) => item.id === open || sessions.includes(item))
    .sort((a, b) => Number(owners.includes(b.id)) - Number(owners.includes(a.id)))
    .filter((item, i) => i < MAX_LINES || item.id === open);
  const more = sessions.filter((item) => !lines.includes(item)).length;
  const opened = lines.find((item) => item.id === open);
  const executions = Object.values(reply?.state.executions ?? {});
  const paused = isPaused(reply);
  const between = !paused && !sessions.length && executions.some((execution) => isLive(execution) || (execution.lifecycle === "queued" && execution.start_requested));
  const now = Date.now() / 1000;
  const stateOf = (key: string): { at: "done" | "now" | ""; words: string } => {
    const mine = executions.filter((execution) => execution.candidate.step_key === key);
    const working = mine.filter((execution) => row.working.includes(execution));
    if (working.length) {
      const since = Math.min(...working.map((execution) => items.find((item) => item.id === execution.owner_session_id)?.started_at ?? now));
      return { at: "now", words: working.length > 1 ? `${working.length} running, ${formatElapsed(now - since)}` : `Running for ${formatElapsed(now - since)}` };
    }
    if (mine.some(isLive)) return { at: "now", words: paused ? "Paused" : "Between turns" };
    if (mine.some((execution) => execution.lifecycle === "queued" && execution.start_requested))
      return paused ? { at: "", words: "Not started" } : { at: "now", words: "Starting" };
    if (mine.some((execution) => execution.lifecycle === "completed")) return { at: "done", words: "Done" };
    return { at: "", words: "Not started" };
  };
  return (
    <>
      <div className="home-desk-body" ref={stream} onScroll={onScroll}>
        <div className="home-desk-col" ref={content}>
          {behind ? (
            <p className="home-says">{MOVED}</p>
          ) : paused ? (
            <>
              <p className="home-says">Paused. No new session starts until you resume.</p>
              <div className="home-acts">
                <StopResumeButtons repo={row.task.repo_path} slug={row.task.slug} view={reply} observations={observationsById(props)} />
              </div>
            </>
          ) : between ? (
            <p className="home-says">Moving to its next turn or step.</p>
          ) : (
            !sessions.length && <p className="home-says">Nothing is running. Last updated {ago(row.task.updated)}.</p>
          )}
          {lines.map((session) => (
            <SessionLine
              key={session.id}
              {...props}
              session={session}
              open={open === session.id}
              onToggle={() => setOpen(open === session.id ? "" : session.id)}
              slot={open === session.id ? slot : null}
            />
          ))}
          {more > 0 && (
            <p className="home-meta">
              {more} more {more === 1 ? "is" : "are"} running beside these.
            </p>
          )}
          {!opened && reply && (
            <ol className="home-track" aria-label="Steps">
              {reply.definition.step.map((step) => {
                const { at, words } = stateOf(step.key);
                return (
                  <li key={step.key} data-at={at || undefined} aria-current={at === "now" ? "step" : undefined}>
                    {step.title}
                    <span className="home-meta">{words}</span>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      </div>
      {opened && <MessageSlot session={opened} slot={setSlot} />}
    </>
  );
}

export const ago = (at: number | null | undefined) => {
  const age = formatAge(at);
  return age === "now" || age === "—" ? "just now" : `${age} ago`;
};

export function ChatDesk({ thread, visibility, onOpen, onRebind }: { thread: ChatThread; visibility: ChatPrefs; onOpen: () => void; onRebind: (key: string) => void }) {
  const key = threadKey(thread);
  const chat = useChatThread(thread, {
    active: true,
    autoCompaction: visibility.autoCompaction,
    isFocused: (other) => other === key,
    // The list follows the chat-scope stream; every write waits for it to catch up.
    onReload: async () => {},
    onResumeRefresh: async () => {},
    onRebind,
  });
  return (
    <>
      <DeskHead title={threadLabel(thread)} meta={`Chat · ${repoName(thread.repo_path)}`} onOpen={onOpen} />
      <ChatThreadBody chat={chat} thread={thread} visibility={visibility} />
    </>
  );
}
