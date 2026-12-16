import {
  Archive,
  ChevronDown,
  ChevronRight,
  FolderGit2,
  GitBranch,
  LayoutGrid,
  MessageSquare,
  Minimize2,
  PanelLeftClose,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { type KeyboardEvent, type PointerEvent, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ChatComposer } from "../ChatComposer";
import { DROP_WITHOUT_FILE } from "../chat/attachments";
import { withLocalBuiltins } from "../chat/commands";
import type { ChatTaskOffer, ChatTaskRef, ChatTaskTarget } from "../chat/journalRows";
import type { ChatPrefs } from "../chat/visibility";
import { emptyTranscript, NEXT_TURN_MODEL_TITLE, NEXT_TURN_THINKING_TITLE } from "../chatTranscript";
import { askConfirm, confirmDanger } from "../confirm";
import { GoalGrid } from "../GoalGrid";
import { ORB_STATE } from "../Indicators";
import * as ipc from "../ipc";
import { MainTabs } from "../MainTabs";
import { NameEditor } from "../NameEditor";
import { PaneResizer } from "../PaneResizer";
import { repoDisplayPath } from "../remoteRepo";
import { SessionTerminal } from "../SessionTerminal";
import type { ObservationDisplayKind } from "../sessionAttention";
import { Checkbox, Dialog, InlineStatus, LoadingState, obsLabel, StatusMarker } from "../shared";
import {
  archiveChatThread,
  createChatThread,
  enableCanvas,
  readChatThreadImage,
  removeChatWorktree,
  resumeChatThread,
  setChatModel,
  setChatPinned,
  setChatThinkingLevel,
  useCanvas,
  useChatThreads,
  useOpenChatRepos,
} from "../sync/chat";
import { useSessionObservations } from "../sync/sessionObservation";
import { renameSession } from "../sync/sessions";
import { toast } from "../toast";
import type { AppearancePrefs, ChatThread, SessionObservation } from "../types";
import { useArtifactPaneWidth } from "../useArtifactPaneWidth";
import { usePointerDrag } from "../usePointerDrag";
import { ChatCanvas } from "./ChatCanvas";
import { ChatModelBar, ComposerStats } from "./ChatModelBar";
import { ChatPane } from "./ChatPane";
import { OpenChatTaskContext } from "./ChatTaskCard";
import { ChatSessionContext, ChatSessionProvider, chatActivity, errorMessage, threadKey, threadLabel, useChatRegistry, useChatThread } from "./chatThreadSession";

/** The shortest path tail that tells this repo apart from every other one shown: `alinery`, or `work/alinery` beside `oss/alinery`. */
export function repoLabel(path: string, all: string[]): string {
  const parts = path.split("/").filter(Boolean);
  const others = all.filter((other) => other !== path).map((other) => other.split("/").filter(Boolean));
  for (let n = 1; n <= parts.length; n += 1) {
    const tail = parts.slice(-n).join("/");
    if (!others.some((other) => other.slice(-n).join("/") === tail)) return tail;
  }
  return path;
}

/** Threads under their repo, known repos first (empty ones too, so a thread can start there), pinned first within a repo. */
function repoGroups(repos: string[], threads: ChatThread[]): { path: string; rows: ChatThread[] }[] {
  const order = [...repos];
  for (const thread of threads) if (!order.includes(thread.repo_path)) order.push(thread.repo_path);
  return order.map((path) => ({
    path,
    rows: threads.filter((thread) => thread.repo_path === path).sort((a, b) => Number(Boolean(b.session.pinned)) - Number(Boolean(a.session.pinned))),
  }));
}

/**
 * Loading, a failed read, and nothing open each read differently: `repos` is null until a read
 * succeeds, and a failed refresh keeps the last list. The read gives no reason a repo is missing,
 * so the empty copy names none.
 */
function OpenReposNotice({ repos, error, className }: { repos: string[] | null; error: string; className: string }) {
  if (error) {
    return (
      <InlineStatus tone="error" detail={error}>
        {repos === null ? "Couldn't read which repositories are open in this window." : "Couldn't refresh which repositories are open in this window. Showing the last list read."}{" "}
        Reading again when you return to this window.
      </InlineStatus>
    );
  }
  if (repos === null) return <LoadingState label="Loading repositories" state={ORB_STATE} />;
  if (repos.length > 0) return null;
  return <p className={className}>No repositories are currently available to Chat in this window. Open or check one in the repo switcher.</p>;
}

const NO_TRANSCRIPT = emptyTranscript();

/** `session_list_statuses` keys a root session as `repo::id` (empty task slug). */
function railKey(thread: ChatThread): string {
  return `${thread.repo_path}::${thread.session.id}`;
}

/** An unselected row reads the same as the title bar, from its observation alone; an ended thread is not polled and reads Exited. */
function railKind(thread: ChatThread, polled: SessionObservation | undefined): ObservationDisplayKind {
  if (polled) return chatActivity(polled, NO_TRANSCRIPT).kind;
  return thread.session.ended_at != null || thread.session.started_at == null ? "exited" : "loading";
}

/** Whether archiving would stop a process. Unknown (not polled yet) counts as running, so the dialog never under-discloses. */
function mayBeRunning(thread: ChatThread, observation: SessionObservation | undefined | null): boolean {
  const process = observation?.state?.process.state;
  if (process) return process === "alive" || process === "starting";
  return thread.session.started_at != null && thread.session.ended_at == null;
}

const RESUME_IN_CHECKOUT = "The conversation is kept. Continuing it later opens in the repository checkout, on whatever branch is checked out then, not on this worktree's branch.";

const CHAT_WIDTH_KEY = "alinery.chatBesideTaskWidth";
const CHAT_WIDTH_MIN = 320;
const CHAT_WIDTH_MAX = 900;
const clampChatWidth = (width: number) => Math.round(Math.max(CHAT_WIDTH_MIN, Math.min(CHAT_WIDTH_MAX, width)));
function readChatWidth(): string | null {
  try {
    return localStorage.getItem(CHAT_WIDTH_KEY);
  } catch {
    return null;
  }
}

function ChatViewBody({
  active = true,
  terminalFontSize,
  visibility,
  knownRepos = [],
  canvasAllowed = false,
  linkKey = "",
  appearance,
  onAppearanceChange,
  onFocusedCwdChange,
  renderTask,
  taskActions,
  chatActivation = 0,
}: {
  /** The task view, for a task opened beside the conversation. Without it the conversation offers no task cards. */
  renderTask?: (task: ChatTaskRef, actions: { onClose: () => void }) => ReactNode;
  /** Leaving the chat: a task as its own page, and the new-task form filled with an offer. */
  taskActions?: { openPage: (task: ChatTaskRef) => void; openEditor: (offer: ChatTaskOffer, target?: ChatTaskTarget) => void };
  /**
   * How many times Chat has been activated (the tab and ⌘1). A change closes a task opened beside the
   * conversation and brings the thread list back. The same count changes nothing, including which thread is open.
   */
  chatActivation?: number;
  active?: boolean;
  terminalFontSize: number;
  visibility: ChatPrefs;
  knownRepos?: string[];
  /** Settings' Thread canvas: off hides every canvas here (the files and the agent's tools stay). */
  canvasAllowed?: boolean;
  /** Changes when the active repo's daemon link does: a daemon that attaches after the view opened makes its repo usable here. */
  linkKey?: string;
  /** The thread list's width is the side panel width the task and session views use. */
  appearance: AppearancePrefs;
  onAppearanceChange: (next: AppearancePrefs) => void;
  /** The focused thread's directory, for the terminal drawer's "cd here"; "" when no thread is open. */
  onFocusedCwdChange?: (cwd: string) => void;
}) {
  const [showArchived, setShowArchived] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [railWidth, railResizerProps, railCollapse] = useArtifactPaneWidth(appearance, onAppearanceChange, "left", window.innerWidth <= 900);
  const collapsed = railCollapse.collapsed;
  const setCollapsed = railCollapse.setCollapsed;
  // A task opened beside the conversation: the thread list steps aside, the conversation keeps a dragged width on the
  // left and can be put away, and the task takes the rest.
  const [taskPane, setTaskPane] = useState<ChatTaskRef | null>(null);
  const [chatHidden, setChatHidden] = useState(false);
  // Adjusted during render so the pane is gone before paint, including when Chat was already showing.
  // A user's own thread-list collapse is left alone: the pane only forced the list off while it was open.
  const [seenActivation, setSeenActivation] = useState(chatActivation);
  if (seenActivation !== chatActivation) {
    setSeenActivation(chatActivation);
    setTaskPane(null);
    setChatHidden(false);
  }
  const [chatWidth, setChatWidth] = useState(() => clampChatWidth(Number(readChatWidth()) || 420));
  const openTask = useCallback((task: ChatTaskRef) => {
    setTaskPane(task);
    setChatHidden(false);
  }, []);
  const showTask = Boolean(taskPane && renderTask);
  const chatDrag = usePointerDrag();
  const saveChatWidth = (width: number) => {
    setChatWidth(width);
    try {
      localStorage.setItem(CHAT_WIDTH_KEY, String(width));
    } catch {
      // Storage can be blocked; the width still holds for this view.
    }
  };
  const chatResizerProps = {
    role: "separator" as const,
    "aria-orientation": "vertical" as const,
    "aria-label": "Resize the conversation",
    "aria-valuemin": CHAT_WIDTH_MIN,
    "aria-valuemax": CHAT_WIDTH_MAX,
    "aria-valuenow": chatWidth,
    tabIndex: 0 as const,
    onPointerDown: (ev: PointerEvent<HTMLElement>) => {
      const at = (clientX: number) => clampChatWidth(chatWidth + clientX - ev.clientX);
      chatDrag.start(ev, { onMove: (move) => setChatWidth(at(move.clientX)), onComplete: (done) => saveChatWidth(at(done.clientX)) });
    },
    onKeyDown: (ev: KeyboardEvent<HTMLElement>) => {
      const step = ev.key === "ArrowLeft" ? -20 : ev.key === "ArrowRight" ? 20 : 0;
      if (!step) return;
      ev.preventDefault();
      saveChatWidth(clampChatWidth(chatWidth + step));
    },
  };
  // The threads open as tabs, in the order they were opened; the selected thread is the active tab.
  const [openKeys, setOpenKeys] = useState<string[]>([]);
  useEffect(() => {
    if (selectedKey) setOpenKeys((keys) => (keys.includes(selectedKey) ? keys : [...keys, selectedKey]));
  }, [selectedKey]);
  const [creating, setCreating] = useState(false);
  // A goal picked on the blank state: its ask goes into the composer of the thread the New thread form then creates.
  const pendingAsk = useRef<{ text: string; key: string | null } | null>(null);
  // null until the first read: the thread list waits for it rather than loading twice.
  const { repos: openRepos, error: reposError } = useOpenChatRepos(active, `${knownRepos.join("\n")}\n${linkKey}`);
  const dirs = openRepos ?? [];
  const threads = useChatThreads(openRepos ?? undefined, showArchived);
  const [pickedRepo, setRepoPath] = useState("");
  const [createWorktree, setCreateWorktree] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [collapsedRepos, setCollapsedRepos] = useState<Set<string>>(() => new Set());
  const selectedKeyRef = useRef(selectedKey);
  selectedKeyRef.current = selectedKey;
  // An explicit pick (the select or a repo's "+") stays the target after its repo closes: the form
  // says so and will not create, rather than quietly retarget another repo. No pick follows the
  // first open repo.
  const repoPath = pickedRepo || (dirs[0] ?? "");
  const pickClosed = pickedRepo !== "" && !dirs.includes(pickedRepo);

  // Every live thread in the rail, from one chat-scope stream per repo.
  const liveRefs = useMemo(
    () =>
      threads
        .filter((thread) => !thread.session.archived && thread.session.ended_at == null)
        .map((thread) => ({ repo_path: thread.repo_path, task_slug: "", id: thread.session.id })),
    [threads],
  );
  const railObservations = useSessionObservations(liveRefs, active);

  const selected = useMemo(() => threads.find((thread) => threadKey(thread) === selectedKey) ?? null, [threads, selectedKey]);
  const selectionKey = selected ? threadKey(selected) : null;
  // A thread runs in its own worktree, or in the repo when it has none: that directory is where a shell
  // beside this view should land. Reported up rather than read there, because which thread is focused is this
  // view's state, and the view stays mounted (hidden) so the report outlives a trip to another tab.
  const focusedCwd = selected?.session.worktree.trim() ?? "";
  const reportFocusedCwd = useRef(onFocusedCwdChange);
  reportFocusedCwd.current = onFocusedCwdChange;
  useEffect(() => {
    reportFocusedCwd.current?.(focusedCwd);
  }, [focusedCwd]);
  const threadTabs = openKeys.flatMap((key) => {
    const thread = threads.find((t) => threadKey(t) === key);
    return thread ? [{ key, name: threadLabel(thread), mode: "preview" as const }] : [];
  });
  const closeThreadTab = (key: string) => {
    const at = threadTabs.findIndex((tab) => tab.key === key);
    setOpenKeys((keys) => keys.filter((k) => k !== key));
    if (key === selectedKey) setSelectedKey(threadTabs[at - 1]?.key ?? threadTabs[at + 1]?.key ?? null);
  };
  const canvas = useCanvas(canvasAllowed && selected ? selected.repo_path : "", selected?.session.id ?? "");
  const registry = useChatRegistry();
  useEffect(() => {
    if (active) for (const thread of threads) registry.observeTurn(thread, railObservations[railKey(thread)]);
  }, [registry, active, threads, railObservations]);
  useEffect(() => {
    const take = () => {
      const focus = registry.takeFocus();
      if (focus) setSelectedKey(focus);
    };
    take();
    return registry.listenFocus(take);
  }, [registry]);

  const chat = useChatThread(selected, {
    active,
    autoCompaction: visibility.autoCompaction,
    isFocused: (key) => selectedKeyRef.current === key,
    // The rail follows the chat-scope stream, and every write waits for it to catch up, so there is nothing to reload.
    onReload: async () => {},
    onResumeRefresh: async () => flushSync(() => setShowArchived(false)),
    onRebind: (key) => {
      flushSync(() => {
        setShowArchived(false);
        setSelectedKey(key);
      });
    },
  });
  const { transcript, observation, connection, activity } = chat;
  const compactionState = useMemo(
    () => (observation?.state ? { compactions: observation.state.compactions, failure: observation.state.compactionFailure } : undefined),
    [observation?.state],
  );
  const error = chat.error;
  // A prompt's images are the thread's own copies: read back by name, so they survive a reload of the pane.
  // The scope names the thread, so a cached read from one thread is never served to another.
  const threadRepo = selected?.repo_path ?? "";
  const threadId = selected?.session.id ?? "";
  const readThreadImages = useMemo(
    () => ({ scope: `thread:${threadRepo}/${threadId}`, read: (name: string) => readChatThreadImage(threadRepo, threadId, name) }),
    [threadRepo, threadId],
  );
  const setError = chat.setError;
  const body = chat.draft;
  const sending = chat.sending;
  const sendNowEnabled = chat.sendNowEnabled;
  const statusKind = activity.kind;
  const processLive = chat.processLive;
  const inTerminal = chat.inTerminal;
  const showCanvas = Boolean(canvasAllowed && canvas && selected && !inTerminal);
  const terminalIo = chat.terminalIo;
  const modelLabel = chat.modelLabel;
  const blocked = chat.blocked;
  const disconnected = chat.disconnected;
  // Banners are dismissible; remembering the dismissed text means a *new* message shows again, and a cleared condition resets below.
  const [dismissedDisconnect, setDismissedDisconnect] = useState<string | null>(null);
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  useEffect(() => {
    if (disconnected === null) setDismissedDisconnect(null);
    if (!error) setDismissedError(null);
  }, [disconnected, error]);
  const send = (override?: string) => {
    chat.send(override);
  };
  const sendNow = () => {
    chat.sendNow();
  };
  const abort = () => {
    chat.abort();
  };
  const [dropping, setDropping] = useState(false);
  const inTerminalRef = useRef(inTerminal);
  inTerminalRef.current = inTerminal;
  const stagePathsRef = useRef(chat.stagePaths);
  stagePathsRef.current = chat.stagePaths;
  useEffect(() => {
    if (!active || !selectionKey) return;
    const un = ipc.getCurrentWebview().onDragDropEvent((event) => {
      if (inTerminalRef.current) return;
      if (event.payload.type === "enter" || event.payload.type === "over") {
        setDropping(true);
        return;
      }
      if (event.payload.type === "leave") {
        setDropping(false);
        return;
      }
      const { paths } = event.payload;
      setDropping(false);
      if (paths.length === 0) toast.error(DROP_WITHOUT_FILE);
      else stagePathsRef.current(paths);
    });
    return () => {
      un.then((finish) => finish());
    };
  }, [active, selectionKey]);
  const selectedId = selected?.session.id;
  const selectedRepo = selected?.repo_path;
  // A reconnect keeps a half-typed rename. Switching threads does not. The ids are the trigger, not values the effect reads.
  // biome-ignore lint/correctness/useExhaustiveDependencies: selected thread identity.
  useEffect(() => {
    setRenaming(false);
  }, [selectedId, selectedRepo]);

  const groups = repoGroups(dirs, threads);
  const repoPaths = groups.map((group) => group.path);
  const repoName = (path: string) => repoLabel(path, repoPaths);

  async function archiveThread(thread: ChatThread) {
    const repo = thread.repo_path;
    const id = thread.session.id;
    const running = mayBeRunning(thread, threadKey(thread) === selectionKey ? observation : railObservations[railKey(thread)]);
    const subject = `Archive “${threadLabel(thread)}” in ${repoName(repo)}.`;
    const stops = running ? " Its Ava process is still running, and archiving stops it." : "";
    setError("");
    try {
      if (thread.checkout) {
        const accepted = await confirmDanger(
          "Archive chat",
          `${subject}${stops} The conversation is kept and can be resumed. The repository checkout is not touched.`,
          running ? "Stop and archive" : "Archive",
        );
        if (!accepted) return;
        await archiveChatThread(repo, id, false);
      } else {
        const choice = await askConfirm({
          title: "Archive chat",
          cancelKey: "cancel",
          body: `${subject}${stops} The conversation is kept and can be resumed either way. Worktree: ${thread.session.worktree}. Archive keeps the worktree. Removing it runs git worktree remove --force and discards uncommitted work in that worktree only. ${RESUME_IN_CHECKOUT}`,
          choices: [
            { key: "archive", label: running ? "Stop and archive" : "Archive" },
            { key: "remove", label: running ? "Stop, archive and remove worktree" : "Archive and remove worktree", tone: "danger" },
            { key: "cancel", label: "Cancel", tone: "ghost" },
          ],
        });
        if (choice === "cancel") return;
        await archiveChatThread(repo, id, choice === "remove");
      }
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  function togglePin(thread: ChatThread) {
    setChatPinned(thread.repo_path, thread.session.id, !thread.session.pinned).catch((cause: unknown) => setError(String(cause)));
  }

  async function removeWorktree() {
    if (!selected || selected.checkout) return;
    setError("");
    try {
      const accepted = await confirmDanger(
        "Remove worktree",
        `Remove the worktree of “${threadLabel(selected)}” in ${repoName(selected.repo_path)}: ${selected.session.worktree}. git worktree remove --force discards uncommitted work in that worktree. ${RESUME_IN_CHECKOUT}`,
        "Remove worktree",
      );
      if (!accepted) return;
      await removeChatWorktree(selected.repo_path, selected.session.id);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  async function resume(thread: ChatThread) {
    setError("");
    try {
      const successorId = await resumeChatThread(thread.repo_path, thread.session.id);
      setShowArchived(false);
      setSelectedKey(`${thread.repo_path}:${successorId}`);
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  async function createThread() {
    if (!repoPath || pickClosed) return;
    setError("");
    try {
      const reply = await createChatThread({ repoPath, createWorktree });
      setCreating(false);
      setCreateWorktree(false);
      setShowArchived(false);
      setSelectedKey(`${repoPath}:${reply.session.id}`);
      if (pendingAsk.current) pendingAsk.current.key = `${repoPath}:${reply.session.id}`;
      if (reply.start === "failed") setError(reply.errors?.[0]?.message ?? "start failed");
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }

  function pickModel(model: string) {
    if (!selected) return;
    void setChatModel(selected.repo_path, selected.session.id, model).then(
      (controls) => chat.applyControls(controls),
      (cause: unknown) => setError(errorMessage(cause)),
    );
  }

  function pickThinking(level: string) {
    if (!selected) return;
    void setChatThinkingLevel(selected.repo_path, selected.session.id, level).then(
      (controls) => chat.applyControls(controls),
      (cause: unknown) => setError(errorMessage(cause)),
    );
  }

  async function turnOnCanvas(thread: ChatThread) {
    const ok = await confirmDanger(
      "Turn on the canvas for this thread?",
      "Ava gets up to four panels beside the chat for charts, tables, documents and small pages. Once on, the canvas cannot be turned off for this thread.",
      "Turn on",
    );
    if (!ok) return;
    try {
      await enableCanvas(thread.repo_path, thread.session.id);
    } catch (e) {
      toast.error(errorMessage(e));
    }
  }

  function startThreadIn(path: string, ask?: string) {
    pendingAsk.current = ask ? { text: ask, key: null } : null;
    setRepoPath(path);
    setCreating(true);
  }
  // No deps: the thread's composer state appears a render or two after the thread is selected, and until then
  // setDraft is a no-op. The ask is dropped once the draft holds it, or when another thread is opened instead.
  useEffect(() => {
    const ask = pendingAsk.current;
    if (!ask?.key || !selectionKey) return;
    if (ask.key !== selectionKey || body === ask.text) pendingAsk.current = null;
    else chat.setDraft(ask.text);
  });

  function toggleRepo(path: string) {
    setCollapsedRepos((current) => {
      const next = new Set(current);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  const openProviders = chat.setProvidersDialog;
  const taskContext = useMemo(
    () =>
      renderTask && taskActions
        ? { repoPath: threadRepo, threadId, open: openTask, ...taskActions, openProviders: () => openProviders({ tab: "models", preselect: "" }), knownRepos }
        : null,
    [renderTask, taskActions, threadRepo, threadId, openTask, openProviders, knownRepos],
  );

  return (
    <OpenChatTaskContext.Provider value={taskContext}>
      <div
        className="chat-view"
        data-testid="chat-view"
        data-rail={collapsed || showTask ? "closed" : "open"}
        data-link={selected ? connection.state : undefined}
        data-canvas={showCanvas ? "on" : undefined}
        data-task={showTask ? "on" : undefined}
        style={{
          ["--chat-col-max" as string]: visibility.maxWidth === "none" ? "100%" : `${visibility.maxWidth}px`,
          ["--artifact-width" as string]: `${railWidth}px`,
          ["--chat-beside-task-width" as string]: `${chatWidth}px`,
        }}
      >
        {collapsed || showTask ? null : (
          <aside className="chat-rail" data-testid="chat-rail" aria-label="Threads">
            <div className="chat-rail-head">
              <span className="chat-rail-title">Threads</span>
              <div className="chat-rail-head-actions">
                <button type="button" className="btn small chat-new-btn" onClick={() => setCreating(true)}>
                  <Plus size={14} aria-hidden="true" />
                  New thread
                </button>
                <button type="button" className="chat-icon-btn" aria-label="Collapse threads" title="Collapse threads" onClick={() => setCollapsed(true)}>
                  <PanelLeftClose size={16} aria-hidden="true" />
                </button>
              </div>
            </div>
            <div className="chat-rail-scroll">
              {/* Shown paths, not the open set: a closed repo's group stays until its threads reload, and "none available" must not sit above it. */}
              <OpenReposNotice repos={openRepos === null ? null : repoPaths} error={reposError} className="chat-rail-empty" />
              {groups.map(({ path, rows }) => {
                const open = !collapsedRepos.has(path);
                return (
                  <section key={path} className="chat-repo">
                    <div className="chat-repo-head">
                      <button type="button" className="chat-repo-toggle" aria-expanded={open} onClick={() => toggleRepo(path)} title={path}>
                        <ChevronRight size={14} aria-hidden="true" className="chat-repo-chevron" />
                        <FolderGit2 size={14} aria-hidden="true" />
                        <span className="chat-repo-name">{repoName(path)}</span>
                        <span className="chat-repo-count">{rows.length}</span>
                      </button>
                      <button
                        type="button"
                        className="chat-icon-btn chat-repo-add"
                        aria-label={`New thread in ${repoName(path)}`}
                        title="New thread here"
                        onClick={() => startThreadIn(path)}
                      >
                        <Plus size={14} aria-hidden="true" />
                      </button>
                    </div>
                    {open ? (
                      <ul className="chat-thread-list">
                        {rows.length === 0 ? <li className="chat-thread-none">No threads</li> : null}
                        {rows.map((thread) => {
                          const key = threadKey(thread);
                          const archived = Boolean(thread.session.archived);
                          const kind = key === selectionKey ? statusKind : railKind(thread, railObservations[railKey(thread)]);
                          return (
                            <li key={key} className="chat-thread">
                              <button
                                type="button"
                                className="chat-thread-btn"
                                aria-current={key === selectedKey ? "true" : undefined}
                                data-open={openKeys.includes(key) ? "true" : undefined}
                                data-archived={archived ? "true" : undefined}
                                aria-label={archived ? threadLabel(thread) : `${threadLabel(thread)}, ${obsLabel(kind)}`}
                                onClick={() => setSelectedKey(key)}
                              >
                                <span className="chat-thread-name">{threadLabel(thread)}</span>
                                <span className="chat-thread-trail">
                                  {thread.session.pinned ? <Pin size={12} aria-hidden="true" className="chat-thread-pin" /> : null}
                                  {archived ? null : <StatusMarker kind={kind} />}
                                </span>
                              </button>
                              {showArchived && archived ? (
                                <button type="button" className="btn ghost small chat-thread-resume" onClick={() => resume(thread)}>
                                  Resume
                                </button>
                              ) : (
                                <span className="chat-thread-actions">
                                  <button
                                    type="button"
                                    className={`chat-icon-btn${thread.session.pinned ? " on" : ""}`}
                                    aria-label={`${thread.session.pinned ? "Unpin" : "Pin"} ${threadLabel(thread)}`}
                                    title={thread.session.pinned ? "Unpin" : "Pin"}
                                    onClick={() => togglePin(thread)}
                                  >
                                    {thread.session.pinned ? <PinOff size={13} aria-hidden="true" /> : <Pin size={13} aria-hidden="true" />}
                                  </button>
                                  <button
                                    type="button"
                                    className="chat-icon-btn"
                                    aria-label={`Archive ${threadLabel(thread)}`}
                                    title="Archive"
                                    onClick={() => void archiveThread(thread)}
                                  >
                                    <Archive size={13} aria-hidden="true" />
                                  </button>
                                </span>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}
                  </section>
                );
              })}
            </div>
            <div className="chat-rail-foot">
              <button
                type="button"
                className={`btn ghost small${showArchived ? " on" : ""}`}
                aria-pressed={showArchived}
                onClick={() => {
                  setShowArchived(!showArchived);
                }}
              >
                {showArchived ? "Hide archived" : "Show archived"}
              </button>
            </div>
          </aside>
        )}
        {showTask ? null : <PaneResizer props={railResizerProps} collapse={railCollapse} />}
        {showCanvas && !showTask && selected && canvas ? <ChatCanvas repo={selected.repo_path} threadId={selected.session.id} canvas={canvas} /> : null}
        <section className="chat-main" hidden={showTask && chatHidden}>
          {threadTabs.length > 0 && <MainTabs tabs={threadTabs} active={selectedKey ?? ""} onSelect={setSelectedKey} onClose={closeThreadTab} />}
          <header className="chat-titlebar">
            <div className="chat-titlebar-identity">
              {selected && renaming ? (
                <NameEditor
                  value={selected.name ?? ""}
                  label="Thread name"
                  onCancel={() => setRenaming(false)}
                  onSave={async (name) => {
                    await renameSession({ repoPath: selected.repo_path, taskSlug: "", sessionId: selected.session.id, name });
                    setRenaming(false);
                  }}
                />
              ) : (
                <div className="chat-titlebar-name">
                  <h1>{selected ? threadLabel(selected) : "Ava"}</h1>
                  {selected ? (
                    <button type="button" className="chat-icon-btn" aria-label="Rename thread" title="Rename" onClick={() => setRenaming(true)}>
                      <Pencil size={14} aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
              )}
              {selected && !visibility.showMeta ? null : selected ? (
                <div className="chat-titlebar-meta">
                  <span className="chat-meta-item" title={selected.repo_path}>
                    <FolderGit2 size={13} aria-hidden="true" />
                    {repoName(selected.repo_path)}
                  </span>
                  <span className="chat-meta-item">
                    <GitBranch size={13} aria-hidden="true" />
                    {selected.branch_label}
                    {selected.checkout ? <span className="chat-meta-tag">checkout</span> : <span className="chat-meta-tag">worktree</span>}
                  </span>
                  {disconnected !== null ? <StatusMarker kind="failed" label="Disconnected" title={disconnected} /> : <StatusMarker kind={statusKind} />}
                </div>
              ) : (
                <div className="chat-titlebar-meta">Pick a thread or start a new one.</div>
              )}
            </div>
            <div className="chat-titlebar-actions">
              {selected ? (
                <>
                  <button
                    type="button"
                    className={`chat-icon-btn${selected.session.pinned ? " on" : ""}`}
                    aria-label={selected.session.pinned ? "Unpin" : "Pin"}
                    title={selected.session.pinned ? "Unpin" : "Pin"}
                    onClick={() => togglePin(selected)}
                  >
                    {selected.session.pinned ? <PinOff size={16} aria-hidden="true" /> : <Pin size={16} aria-hidden="true" />}
                  </button>
                  {selected.checkout ? null : (
                    <button
                      type="button"
                      className="chat-icon-btn"
                      aria-label="Remove worktree"
                      title={processLive ? "Ava is running in this worktree. Archive the thread to remove it." : "Remove worktree"}
                      disabled={processLive}
                      onClick={() => void removeWorktree()}
                    >
                      <Trash2 size={16} aria-hidden="true" />
                    </button>
                  )}
                  {showTask ? (
                    <button type="button" className="chat-icon-btn" aria-label="Hide the conversation" title="Hide the conversation" onClick={() => setChatHidden(true)}>
                      <Minimize2 size={16} aria-hidden="true" />
                    </button>
                  ) : null}
                  {canvasAllowed && !canvas && !inTerminal ? (
                    <button type="button" className="chat-icon-btn" aria-label="Turn on the canvas" title="Turn on the canvas" onClick={() => void turnOnCanvas(selected)}>
                      <LayoutGrid size={16} aria-hidden="true" />
                    </button>
                  ) : null}
                  <button type="button" className="chat-icon-btn" aria-label="Archive" title="Archive" onClick={() => void archiveThread(selected)}>
                    <Archive size={16} aria-hidden="true" />
                  </button>
                </>
              ) : null}
            </div>
          </header>
          {selected && inTerminal ? (
            <div className="terminal-frame chat-terminal">
              <SessionTerminal
                key={selected.session.id}
                sessionId={selected.session.id}
                cwd={selected.session.worktree}
                taskSlug=""
                phase=""
                harness="vinculum"
                model=""
                intent="attach"
                terminalFontSize={terminalFontSize}
                io={terminalIo}
              />
            </div>
          ) : selected ? (
            <ChatPane
              entries={transcript.entries}
              status={activity.status}
              visibility={visibility}
              atStart={transcript.fileStart === 0}
              compactionState={compactionState}
              turnRetry={chat.turnRetry}
              onRetryStalled={chat.retryStalled}
              agentBusy={observation?.state?.agent.state === "busy"}
              readImage={readThreadImages}
            />
          ) : (
            <div className="chat-blank">
              <MessageSquare size={28} aria-hidden="true" />
              <p className="chat-blank-title">What do you want to accomplish?</p>
              <p className="chat-blank-hint">Pick one to ask Ava to set up the task, choose a thread on the left, or start a new one.</p>
              <div className="chat-blank-goals">
                <GoalGrid onPick={(goal) => startThreadIn("", goal.ask)} />
              </div>
              <button type="button" className="btn small chat-new-btn" onClick={() => startThreadIn("")}>
                <Plus size={14} aria-hidden="true" />
                Start a new chat
              </button>
            </div>
          )}
          {disconnected !== null && disconnected !== dismissedDisconnect ? (
            <div className="chat-banner" role="alert">
              <span>
                Lost the connection to Ava in this thread. Replies and approvals will not show until it reconnects. <span className="chat-banner-detail">{disconnected}</span>
              </span>
              <button type="button" className="btn small" onClick={() => chat.reconnect()}>
                Reconnect
              </button>
              <button type="button" className="iconbtn" aria-label="Dismiss notice" title="Dismiss notice" onClick={() => setDismissedDisconnect(disconnected)}>
                <X size={14} strokeWidth={1.5} aria-hidden="true" />
              </button>
            </div>
          ) : null}
          {error && error !== dismissedError ? (
            <div className="chat-banner" role="alert">
              <span>{error}</span>
              {blocked ? (
                <button type="button" className="btn small" onClick={() => setCreating(true)}>
                  New thread
                </button>
              ) : null}
              <button type="button" className="iconbtn" aria-label="Dismiss notice" title="Dismiss notice" onClick={() => setDismissedError(error)}>
                <X size={14} strokeWidth={1.5} aria-hidden="true" />
              </button>
            </div>
          ) : null}
          {/* No composer without a thread: drafts are per thread, so the box would swallow every keystroke. */}
          {inTerminal || !selected ? null : (
            <ChatModelBar
              model={modelLabel}
              repoPath={selected.repo_path}
              title={activity.turnActive ? NEXT_TURN_MODEL_TITLE : undefined}
              thinkingTitle={activity.turnActive ? NEXT_TURN_THINKING_TITLE : undefined}
              thinking={transcript.sessionMeta.thinking}
              thinkingLevels={transcript.sessionMeta.thinkingLevels}
              disabledReason={connection.state === "ready" && processLive ? null : "Ava is not running in this thread. Send a message to start it, then change this."}
              onPickModel={pickModel}
              onPickThinking={pickThinking}
              onProviders={() => chat.setProvidersDialog({ tab: "models", preselect: "" })}
            />
          )}
          {inTerminal || !selected ? null : (
            <ChatComposer
              actions={<ComposerStats usage={transcript.sessionMeta.contextUsage} events={transcript.entries.length} />}
              body={body}
              status={activity.status}
              catalog={withLocalBuiltins(transcript.commands)}
              sending={sending}
              showHints={false}
              attachments={chat.attachments}
              dropping={dropping}
              onAttach={() => {
                void ipc
                  .pickAttachmentFilesDialog()
                  .then((paths) => chat.stagePaths(paths))
                  .catch((error: unknown) => toast.error(String(error)));
              }}
              onRemoveAttachment={(id) => chat.removeAttachment(id)}
              onClear={() => chat.clearComposer()}
              onPasteFiles={chat.stageBlobs}
              onBodyChange={(next) => {
                if (selectionKey) chat.setDraft(next);
              }}
              onSend={() => {
                send();
              }}
              onAbort={abort}
              onSendNow={sendNowEnabled ? () => void sendNow() : undefined}
              sendNowEnabled={sendNowEnabled}
              queued={transcript.queued}
              onRemoveQueued={chat.removeQueued}
            />
          )}
        </section>
        {showTask && taskPane && renderTask ? (
          <>
            <PaneResizer props={chatResizerProps} collapse={{ collapsed: chatHidden, setCollapsed: setChatHidden }} />
            <section className="chat-task-pane" aria-label="Task">
              {renderTask(taskPane, { onClose: () => setTaskPane(null) })}
            </section>
          </>
        ) : null}
        {creating ? (
          <Dialog onClose={() => setCreating(false)} ariaLabel="New thread" className="chat-new-dialog">
            <div className="mh">
              <span className="mt">New thread</span>
              <button type="button" className="x" aria-label="Close" title="Close" onClick={() => setCreating(false)}>
                <X size={14} strokeWidth={1.5} aria-hidden="true" />
              </button>
            </div>
            <div className="mb chat-new-body">
              <OpenReposNotice repos={openRepos} error={reposError} className="dsc" />
              <label className="chat-dialog-field">
                <span>Repository</span>
                <span className="field-select">
                  <select value={repoPath} onChange={(event) => setRepoPath(event.target.value)}>
                    {pickClosed ? (
                      <option value={pickedRepo} disabled>
                        {repoLabel(pickedRepo, dirs)} (not open)
                      </option>
                    ) : null}
                    {dirs.map((path) => (
                      <option key={path} value={path}>
                        {repoLabel(path, dirs)}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={14} aria-hidden="true" />
                </span>
              </label>
              {repoPath ? <p className="dsc chat-dialog-path">{repoDisplayPath(repoPath)}</p> : null}
              {pickClosed ? (
                <p className="dsc field-error" role="alert">
                  {repoLabel(pickedRepo, dirs)} is not open in this window. Open it again{dirs.length > 0 ? ", or choose another repository" : ""}.
                </p>
              ) : null}
              <Checkbox checked={createWorktree} onChange={setCreateWorktree} label="New worktree and branch" />
            </div>
            <div className="mfoot chat-new-foot">
              <button type="button" className="btn ghost" onClick={() => setCreating(false)}>
                Cancel
              </button>
              <button type="button" className="btn" onClick={() => void createThread()} disabled={!repoPath || pickClosed} data-autofocus>
                Create
              </button>
            </div>
          </Dialog>
        ) : null}
      </div>
    </OpenChatTaskContext.Provider>
  );
}

export function ChatView(props: Parameters<typeof ChatViewBody>[0]) {
  const existing = useContext(ChatSessionContext);
  if (!existing) {
    return (
      <ChatSessionProvider>
        <ChatViewBody {...props} />
      </ChatSessionProvider>
    );
  }
  return <ChatViewBody {...props} />;
}
