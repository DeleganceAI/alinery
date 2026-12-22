import { CircleDashed, FileText, MessageSquare, SquareCheck } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { ChatPrefs } from "../chat/visibility";
import { type HomeDocument, type HomeReason, type HomeRun, homeBoard, homeDocuments, homeRuns, recentChats } from "../homeModel";
import { type BadgeState, RunningIndicator, StateIcon } from "../Indicators";
import { repoName, taskKey } from "../shared";
import { useDocumentsForTasks } from "../sync/artifacts";
import { useRepoBoard, useSessionItemsForTasks } from "../sync/board";
import { useChatThreads, useOpenChatRepos } from "../sync/chat";
import { executionKey, replyOf } from "../sync/execution";
import { REPO_SCOPE, useKeyedScopes } from "../sync/hooks";
import { useSessionObservations } from "../sync/sessionObservation";
import { toast } from "../toast";
import type { BoardNav, BoardTask, ChatThread, SessionListItem, SessionObservation, TaskExecutionReply } from "../types";
import { threadKey, threadLabel, useChatRegistry } from "./chatThreadSession";
import { readDocumentPins, setDocumentPinned } from "./documentPins";
import { ago, askKey, beingWritten, ChatDesk, DocumentDesk, isPaused, REASON_LABEL, type RenderSession, TaskDesk } from "./HomeDesk";
import { HomeRate } from "./HomeRate";
import { baseName, QuickLook } from "./QuickLook";
import { readTaskPins } from "./taskListPins";
import "./HomeView.css";

export type HomeViewProps = {
  /** The header's scope: every known repo, or the active one. */
  repos: string[];
  allRepos: boolean;
  knownRepos: string[];
  /** Changes when a repo's link does, so the open chats are read again. */
  linkKey: string;
  /** False while a dialog or the palette owns the keyboard. */
  active: boolean;
  visibility: ChatPrefs;
  /** Whether to read and show how fast the tasks use tokens. */
  tokenRate: boolean;
  registerNav: (nav: BoardNav | null) => void;
  /** `artifact` is the file its page opens on. */
  onOpenTask: (task: BoardTask, artifact?: string) => void;
  onOpenChat: () => void;
  onCreate: () => void;
  /** A quick look or a zoomed diagram is open, so the app's own keys rest. */
  onOverlayOpenChange: (open: boolean) => void;
  renderSession: RenderSession;
};

const RECENT = 5;
const ICON: Record<HomeReason, BadgeState> = {
  waiting_for_input: "waiting_for_input",
  waiting_for_approval: "waiting_for_approval",
  failure: "failed",
  review: "waiting_for_approval",
  out_of_reminders: "nudge",
  check_in: "waiting_for_approval",
};

/** What the right side shows. */
type Desk = {
  at: string;
  row?: HomeRun;
  /** The task was archived or removed while it was picked. */
  gone?: boolean;
  chat?: ChatThread;
  doc?: HomeDocument;
  reply?: TaskExecutionReply;
  items: SessionListItem[];
  observations: Record<string, SessionObservation>;
};
/** Where a task stands: what it asks and what works on it. */
const stage = ({ row, gone }: Desk) =>
  JSON.stringify([gone, row?.asks.map(({ reason, session, execution }) => [reason, session?.id, execution?.id]), row?.working.map((execution) => execution.id)]);

/** Home: what needs you, what is running, what you pinned, your last documents and chats on the left; the work of the picked row on the right. */
export function HomeView({
  repos,
  allRepos,
  knownRepos,
  linkKey,
  active,
  visibility,
  tokenRate,
  registerNav,
  onOpenTask,
  onOpenChat,
  onCreate,
  onOverlayOpenChange,
  renderSession,
}: HomeViewProps) {
  // Mounted only while shown, so a pin made in Tasks is here on the next visit.
  const [pins] = useState(() => {
    const read = readTaskPins();
    return "document" in read ? read.document.roots : [];
  });
  const [documentPins, setDocumentPins] = useState(() => readDocumentPins() ?? []);
  const [picked, setPicked] = useState("");
  /** The document beside the one in the quick look. */
  const [second, setSecond] = useState("");
  const board = useRepoBoard(repos);
  const { tasks, pinned, readable, unreadable } = useMemo(() => homeBoard(repos, board, pins), [repos, board, pins]);
  const { items, loaded } = useSessionItemsForTasks(tasks, true);
  const refs = useMemo(() => items.filter((item) => !item.archived).map(({ repo_path, task_slug, id }) => ({ repo_path, task_slug, id })), [items]);
  const observations = useSessionObservations(refs);
  const replicas = useKeyedScopes(repos.map((repo) => ({ repo, scope: REPO_SCOPE })));
  const replies = useMemo(() => {
    const byRepo = new Map(replicas.map(({ repo, replica }) => [repo, replica]));
    return new Map<string, TaskExecutionReply | undefined>(tasks.map((task) => [taskKey(task), replyOf(byRepo.get(task.repo_path)?.get(executionKey(task.slug)))]));
  }, [replicas, tasks]);
  const { needsYou, running } = useMemo(() => homeRuns(tasks, (task) => replies.get(taskKey(task))?.state, items, observations), [tasks, replies, items, observations]);
  const { repos: chatRepos } = useOpenChatRepos(true, `${knownRepos.join("\n")}\n${linkKey}`);
  const threads = useChatThreads(chatRepos ?? undefined, false);
  const chats = useMemo(() => recentChats(threads, readable).filter((thread, i) => i < RECENT || `chat:${threadKey(thread)}` === picked), [threads, readable, picked]);
  const registry = useChatRegistry();
  const held = useDocumentsForTasks([
    ...tasks.map((task) => ({ repo: task.repo_path, slug: task.slug })),
    // An archived task's pins stay. A task that is gone has nothing to follow.
    ...documentPins
      .filter((pin) => readable.has(pin.repoKey) && board.tasks.some((task) => task.repo_path === pin.repoKey && task.slug === pin.taskSlug))
      .map((pin) => ({ repo: pin.repoKey, slug: pin.taskSlug })),
  ]);
  const documents = useMemo(() => homeDocuments(tasks, board.tasks, readable, held, documentPins), [tasks, board.tasks, readable, held, documentPins]);
  // What is being read stays listed when newer ones arrive.
  const recent = documents.recent.filter((item, i) => i < RECENT || `doc:${item.key}` === picked || item.key === second);

  const idle = (task: BoardTask): HomeRun => ({ task, asks: [], working: [] });
  const byTask = new Map([...needsYou, ...running].map((row) => [taskKey(row.task), row]));
  const rows = [
    ...[...needsYou, ...running].map((row) => ({ id: `task:${taskKey(row.task)}`, key: taskKey(row.task) })),
    ...pinned.map((task) => ({ id: `pin:${taskKey(task)}`, key: taskKey(task) })),
  ];
  const docs = [...documents.pinned, ...recent];
  const ids = [...rows.map((row) => row.id), ...docs.map((item) => `doc:${item.key}`), ...chats.map((thread) => `chat:${threadKey(thread)}`)];
  // A picked row can leave the list while it is being read: its last step finishes, or its project drops. It stays on the
  // right, as it is now or as it was last seen, until the person picks another.
  const shown = useRef<Desk>({ at: "", items: [], observations });
  const at = ids.includes(picked) || (picked && shown.current.at === picked) ? picked : (ids[0] ?? "");
  const kept = shown.current.at === at ? shown.current : undefined;
  const key = rows.find((item) => item.id === at)?.key ?? (kept?.row && taskKey(kept.row.task));
  const task = tasks.find((item) => taskKey(item) === key);
  const chat = chats.find((thread) => `chat:${threadKey(thread)}` === at);
  const doc = docs.find((item) => `doc:${item.key}` === at);
  const now: Desk = task
    ? {
        at,
        row: byTask.get(taskKey(task)) ?? idle(task),
        reply: replies.get(taskKey(task)),
        items: items.filter((session) => session.task_slug === task.slug && session.repo_path === task.repo_path),
        observations,
      }
    : chat
      ? { at, chat, items: [], observations }
      : doc
        ? { at, doc, items: [], observations }
        : kept?.row && readable.has(kept.row.task.repo_path)
          ? { ...kept, gone: true }
          : (kept ?? { at, items: [], observations });
  // A run can also move on while a message about it is being written. Everything on the right waits until that is sent or
  // cleared: the box would go in the middle of a word, and the next keys would drive the list. Once it waits, looking
  // something up elsewhere on the page does not end that. A dialog may have been opened from the work, and would go with it.
  const unsent = useRef<ReturnType<typeof beingWritten>>(null);
  const field = beingWritten() ?? (unsent.current?.isConnected && unsent.current.value ? unsent.current : null);
  const behind = !!kept && (!!field || !!document.querySelector("dialog[open]")) && stage(kept) !== stage(now);
  unsent.current = behind ? field : null;
  if (!behind) shown.current = now;
  const desk = shown.current;

  // Until every session has reported, a task that waits still reads as running. Hold the first row only once the list has
  // settled, and from then on: work that arrives above must not swap what is being read.
  const settled = board.loaded && loaded && refs.every((ref) => observations[`${ref.repo_path}:${ref.task_slug}:${ref.id}`]);
  useEffect(() => {
    // Not over a row picked since this render.
    if (settled && at && picked !== at) setPicked((now) => (now === picked ? at : now));
  }, [settled, at, picked]);

  // Ages and running times are read at render, and Home can stay open with nothing else changing. A message that is sent
  // empties its box without telling Home.
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), behind ? 300 : 60_000);
    return () => clearInterval(timer);
  }, [behind]);

  const list = useRef<HTMLElement>(null);
  const focusRow = (id: string) => list.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`)?.focus();
  const open = () => {
    if (desk.row) onOpenTask(desk.row.task);
    else if (desk.doc?.task) onOpenTask(desk.doc.task, desk.doc.name);
    else if (desk.chat) {
      registry.requestOpen(threadKey(desk.chat));
      onOpenChat();
    }
  };
  const move = (by: number) => {
    const next = ids[Math.min(Math.max(ids.indexOf(at) + by, 0), ids.length - 1)];
    if (next) focusRow(next);
  };
  const [looking, setLooking] = useState(false);
  const [zoomed, setZoomed] = useState(false);
  const look = looking && doc?.state === "ready" ? doc : undefined;
  const readableDocs = docs.filter((item) => item.state === "ready");
  const walk = (by: number) => {
    const next = readableDocs[readableDocs.findIndex((item) => item.key === doc?.key) + by];
    if (next) setPicked(`doc:${next.key}`);
  };
  const startLook = () => {
    if (doc?.state !== "ready") return false;
    setPicked(at);
    setLooking(true);
    return true;
  };
  // The dialog gives focus back to where it was opened from. The row of the document read last is where the person is now.
  const looked = useRef(false);
  useEffect(() => {
    if (looked.current && !look) {
      setLooking(false);
      setSecond("");
      focusRow(at);
    }
    looked.current = !!look;
  });
  const covered = !!look || zoomed;
  useEffect(() => {
    onOverlayOpenChange(covered);
    return () => onOverlayOpenChange(false);
  }, [onOverlayOpenChange, covered]);
  const pin = (item: HomeDocument) => {
    const next = setDocumentPinned({ repoKey: item.repo, taskSlug: item.slug, name: item.name, taskName: item.taskName }, !item.pinned);
    if (!next) return toast.error(`${baseName(item.name)} could not be ${item.pinned ? "unpinned" : "pinned"}. Your saved pins could not be read or changed.`);
    // An unavailable one has no other row to go to.
    if (item.pinned && item.state !== "ready") {
      const beside = ids[ids.indexOf(at) + 1] ?? ids[ids.indexOf(at) - 1] ?? "";
      setPicked(beside);
      focusRow(beside);
    }
    setDocumentPins(next);
  };
  const keys = useRef({ move, open, startLook });
  keys.current = { move, open, startLook };
  useEffect(() => {
    registerNav({ moveRow: (by) => keys.current.move(by), moveCol: () => {}, openSelected: () => keys.current.open(), duplicateSelected: () => {}, archiveSelected: () => {} });
    return () => registerNav(null);
  }, [registerNav]);
  // How the person last used the work on the right: with its controls, or only by pointing at it.
  const working = useRef<"" | "keys" | "pointer">("");
  // The list's own keys, not the app's board keys: those also take j, k and the arrows from the work beside it.
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      const from = document.activeElement;
      // The key that closed a quick look still arrives here, with the list already in focus.
      if (event.defaultPrevented) return;
      if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || document.querySelector("dialog[open]")) return;
      // With nothing focused the list has the keys, unless what the person was using on the right has just gone.
      if (from && from !== document.body ? !list.current?.contains(from) : working.current === "keys") return;
      if (event.key === "j" || event.key === "ArrowDown") keys.current.move(1);
      else if (event.key === "k" || event.key === "ArrowUp") keys.current.move(-1);
      else if (event.key === "Enter") keys.current.open();
      else if (event.key !== " " || event.repeat || !keys.current.startLook()) return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active]);

  // Once something is answered, bring up the next thing that waits and put the keyboard back on the list. Only after the
  // person worked on the right, and never over a message they are writing: a row that settles by itself must not move them.
  // shortcut: an own answer typed in a question's card goes with the card when someone else answers first, and Home then
  // moves on as if it had been sent; have the card say what was sent if two people often answer the same run.
  const waited = useRef<{ at: string; keys: string[]; asks?: string }>({ at: "", keys: [] });
  const [said, setSaid] = useState("");
  const needs = JSON.stringify(needsYou.map((item) => taskKey(item.task)));
  // After every render: React can work out one it then has no use for, and that one would use up a change of dependencies.
  useEffect(() => {
    if (behind || beingWritten()) return;
    const was = waited.current;
    const now: string[] = JSON.parse(needs);
    const asks = desk.row?.asks.map(askKey).join();
    waited.current = { at, keys: now, asks };
    const left = task ? was.keys.indexOf(taskKey(task)) : -1;
    if (!task || !working.current || was.at !== at || left < 0) return;
    if (now.includes(taskKey(task))) {
      // One of its asks is dealt with and what was pressed is gone, but another waits: the list takes the keys again.
      if (was.asks !== asks && document.activeElement === document.body) working.current = "";
      return;
    }
    setSaid(`${task.name} no longer needs you.`);
    // What was pressed is gone with the row. With no next one, the list takes the keys again.
    working.current = "";
    const next = now.length ? `task:${now[Math.min(left, now.length - 1)]}` : at;
    // Someone who has gone on to another part of the app keeps their keyboard.
    const from = document.activeElement;
    if (from && from !== document.body && !from.closest(".home")) setPicked(next);
    else focusRow(next);
  });

  const item = (id: string, icon: ReactNode, name: string, meta: string, repo: string) => (
    <li key={id}>
      <button
        type="button"
        className="home-item"
        data-id={id}
        tabIndex={id === (ids.includes(at) ? at : ids[0]) ? 0 : -1}
        aria-current={id === at ? "true" : undefined}
        onFocus={() => setPicked(id)}
        // WebKit does not focus a button that is clicked.
        onClick={(event) => event.currentTarget.focus()}
      >
        <span className="home-item-icon">{icon}</span>
        <span className="home-item-name">{name}</span>
        <span className="home-meta">{allRepos ? `${repoName(repo)} · ${meta}` : meta}</span>
      </button>
    </li>
  );
  const stepOf = ({ task, working: busy }: HomeRun) => {
    const keys = [...new Set(busy.map((execution) => execution.candidate.step_key))];
    const step = task.playbook_steps.findIndex((candidate) => candidate.key === keys[0]);
    if (step < 0) return "Between steps";
    const words = `Step ${step + 1} of ${task.playbook_steps.length}, ${task.playbook_steps[step].title}`;
    return keys.length > 1 ? `${words} and ${keys.length - 1} more` : words;
  };
  const askOf = ({ task, asks }: HomeRun) => {
    const since = asks[0].session?.status_changed_at ?? asks[0].session?.ended_at ?? task.updated;
    return `${REASON_LABEL[asks[0].reason]}${asks.length > 1 ? ` and ${asks.length - 1} more` : ""} · ${ago(since)}`;
  };
  const documentItem = (file: HomeDocument) =>
    item(
      `doc:${file.key}`,
      <FileText size={16} strokeWidth={1.5} aria-hidden="true" />,
      baseName(file.name),
      `${file.taskName} · ${file.state === "ready" ? ago((file.at ?? 0) / 1000) : file.state === "loading" ? "Loading…" : "Unavailable"}`,
      file.repo,
    );
  const down = unreadable.filter((repo) => repo.reason === "not_connected").map(({ repo }) => repoName(repo));
  const loading = unreadable.filter((repo) => repo.reason === "loading").map(({ repo }) => repoName(repo));

  return (
    <div className="home">
      <p className="sr-only" aria-live="polite">
        {said}
      </p>
      <nav
        className="home-list"
        aria-label="Home"
        ref={list}
        onFocusCapture={() => {
          working.current = "";
        }}
        onPointerDownCapture={() => {
          working.current = "";
        }}
      >
        {loading.length > 0 && <p className="home-note">Loading {loading.join(", ")}…</p>}
        {down.length > 0 && (
          <p className="home-note">
            Not connected: {down.join(", ")}. {down.length === 1 ? "Its" : "Their"} work is not listed here.
          </p>
        )}
        {readable.size > 0 && (
          <>
            <Group title="Needs you" count={needsYou.length} empty="Nothing needs you.">
              {needsYou.map((run) =>
                item(
                  `task:${taskKey(run.task)}`,
                  <span className={`statusdot-badge task-status-icon statusdot-${ICON[run.asks[0].reason] === "nudge" ? "waiting_for_approval" : ICON[run.asks[0].reason]}`}>
                    <StateIcon state={ICON[run.asks[0].reason]} />
                  </span>,
                  run.task.name,
                  askOf(run),
                  run.task.repo_path,
                ),
              )}
            </Group>
            <Group title="Running" count={running.length} empty="Nothing is running.">
              {running.map((run) =>
                item(
                  `task:${taskKey(run.task)}`,
                  run.working.length ? <RunningIndicator /> : <CircleDashed size={16} strokeWidth={1.5} aria-hidden="true" />,
                  run.task.name,
                  stepOf(run),
                  run.task.repo_path,
                ),
              )}
            </Group>
            <Group title="Pinned" count={pinned.length + documents.pinned.length} empty="Pin a document here, or a task in Tasks, to keep it at hand.">
              {pinned.map((task) => {
                const run = byTask.get(taskKey(task));
                return item(
                  `pin:${taskKey(task)}`,
                  <SquareCheck size={16} strokeWidth={1.5} aria-hidden="true" />,
                  task.name,
                  run?.asks.length
                    ? REASON_LABEL[run.asks[0].reason]
                    : run
                      ? stepOf(run)
                      : [isPaused(replies.get(taskKey(task))) ? "Paused" : task.current_step_title, ago(task.updated)].filter(Boolean).join(" · "),
                  task.repo_path,
                );
              })}
              {documents.pinned.map(documentItem)}
            </Group>
            <Group title="Recent documents" count={recent.length} empty="Plans, research and reviews your tasks write show up here.">
              {recent.map(documentItem)}
            </Group>
            <Group title="Recent chats" count={chats.length} empty="Ask about your project in Chat without starting a task.">
              {chats.map((thread) =>
                item(
                  `chat:${threadKey(thread)}`,
                  <MessageSquare size={16} strokeWidth={1.5} aria-hidden="true" />,
                  threadLabel(thread),
                  ago(thread.session.activity_at ?? thread.session.created),
                  thread.repo_path,
                ),
              )}
            </Group>
          </>
        )}
      </nav>
      <section
        className="home-desk rollout"
        aria-label="Work"
        onFocusCapture={() => {
          working.current = "keys";
          setPicked(at);
        }}
        // WebKit does not focus a button that is clicked.
        onPointerDownCapture={() => {
          working.current = "pointer";
          setPicked(at);
        }}
      >
        {desk.row ? (
          <TaskDesk
            key={taskKey(desk.row.task)}
            row={desk.row}
            reply={desk.reply}
            items={desk.items}
            observations={desk.observations}
            behind={behind}
            settled={settled}
            gone={!!desk.gone}
            onOpen={open}
            onDiagramZoomOpenChange={setZoomed}
            renderSession={renderSession}
          />
        ) : desk.chat ? (
          <ChatDesk key={threadKey(desk.chat)} thread={desk.chat} visibility={visibility} onOpen={open} onRebind={(key) => setPicked(`chat:${key}`)} />
        ) : desk.doc ? (
          <DocumentDesk doc={desk.doc} onOpen={open} onLook={startLook} onPin={() => desk.doc && pin(desk.doc)} onDiagramZoomOpenChange={setZoomed} />
        ) : readable.size > 0 ? (
          <div className="home-desk-body">
            <div className="home-desk-col">
              <p className="home-says">Nothing is running yet. A task you start shows up here, with its step and anything it needs from you.</p>
              <button type="button" className="btn primary" onClick={onCreate}>
                New task
              </button>
            </div>
          </div>
        ) : null}
      </section>
      {/* After the work, so Tab still goes from a row to its work. */}
      {tokenRate && readable.size > 0 && <HomeRate needsYou={needsYou} running={running} items={items} current={key} onPick={(task) => focusRow(`task:${task}`)} />}
      {look && (
        <QuickLook
          doc={look}
          docs={readableDocs}
          second={second}
          onSecond={setSecond}
          onWalk={walk}
          onPin={() => pin(look)}
          onOpen={open}
          onClose={() => setLooking(false)}
          onDiagramZoomOpenChange={setZoomed}
        />
      )}
    </div>
  );
}

function Group({ title, count, empty, children }: { title: string; count: number; empty: string; children: ReactNode }) {
  return (
    <section className="home-group" aria-label={title}>
      <div className="home-group-head">
        <h2>{title}</h2>
        {count > 0 && <span className="home-meta">{count}</span>}
      </div>
      {count > 0 ? <ul>{children}</ul> : <p className="home-meta home-empty">{empty}</p>}
    </section>
  );
}
