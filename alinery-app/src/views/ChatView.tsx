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
  Play,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import { type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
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
  startChatThread,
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
import { ChatThreadMenu, type ChatThreadMenuItem } from "./ChatThreadMenu";
import { archiveBatchCopy, archiveFailureCopy, isRecoverable, mayBeRunning, repoGroups, shiftRange, visibleThreadKeys } from "./chatRail";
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

function ThreadRow({
  thread,
  repoText,
  picked,
  current,
  tabOpen,
  kind,
  showArchived,
  renaming,
  onActivate,
  onContextMenu,
  onMenuKey,
  onStartRename,
  onSaveName,
  onCancelRename,
  onPin,
  onArchive,
  onResume,
}: {
  thread: ChatThread;
  repoText: string | null;
  picked: boolean;
  current: boolean;
  tabOpen: boolean;
  kind: ObservationDisplayKind;
  showArchived: boolean;
  renaming: boolean;
  onActivate: (event: MouseEvent<HTMLButtonElement>) => void;
  onContextMenu: (event: MouseEvent<HTMLLIElement>) => void;
  onMenuKey: (event: KeyboardEvent<HTMLLIElement>) => void;
  onStartRename: () => void;
  onSaveName: (name: string) => Promise<void>;
  onCancelRename: () => void;
  onPin: () => void;
  onArchive: () => void;
  onResume: () => void;
}) {
  const archived = Boolean(thread.session.archived);
  return (
    <li
      className="chat-thread"
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onContextMenu(event);
      }}
      onKeyDown={onMenuKey}
    >
      {renaming ? (
        <NameEditor value={thread.name ?? ""} label="Thread name" onSave={onSaveName} onCancel={onCancelRename} />
      ) : (
        <>
          <button
            type="button"
            className="chat-thread-btn"
            aria-current={current ? "true" : undefined}
            aria-selected={picked ? "true" : undefined}
            data-open={tabOpen ? "true" : undefined}
            data-archived={archived ? "true" : undefined}
            aria-label={archived ? threadLabel(thread) : `${threadLabel(thread)}, ${obsLabel(kind)}`}
            onClick={onActivate}
          >
            <span
              className="chat-thread-name"
              onDoubleClick={(event) => {
                event.preventDefault();
                event.stopPropagation();
                onStartRename();
              }}
            >
              {threadLabel(thread)}
            </span>
            {repoText !== null ? (
              <span className="chat-thread-repo" title={thread.repo_path}>
                {repoText}
              </span>
            ) : null}
            <span className="chat-thread-trail">
              {thread.session.pinned ? <Pin size={12} aria-hidden="true" className="chat-thread-pin" /> : null}
              {archived ? null : <StatusMarker kind={kind} />}
            </span>
          </button>
          {showArchived && archived ? (
            <button type="button" className="btn ghost small chat-thread-resume" onClick={onResume}>
              Resume
            </button>
          ) : (
            <span className="chat-thread-actions">
              <button
                type="button"
                className={`chat-icon-btn${thread.session.pinned ? " on" : ""}`}
                aria-label={`${thread.session.pinned ? "Unpin" : "Pin"} ${threadLabel(thread)}`}
                title={thread.session.pinned ? "Unpin" : "Pin"}
                onClick={onPin}
              >
                {thread.session.pinned ? <PinOff size={13} aria-hidden="true" /> : <Pin size={13} aria-hidden="true" />}
              </button>
              <button type="button" className="chat-icon-btn" aria-label={`Archive ${threadLabel(thread)}`} title="Archive" onClick={onArchive}>
                <Archive size={13} aria-hidden="true" />
              </button>
            </span>
          )}
        </>
      )}
    </li>
  );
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
  const [pickedKeys, setPickedKeys] = useState<string[]>([]);
  const [anchorKey, setAnchorKey] = useState<string | null>(null);
  const [menu, setMenu] = useState<{ x: number; y: number; items: ChatThreadMenuItem[]; returnFocus: HTMLElement | null } | null>(null);
  const [renamingKey, setRenamingKey] = useState<string | null>(null);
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
  const threadsRef = useRef(threads);
  threadsRef.current = threads;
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
  const pinned = threads.filter((thread) => thread.session.pinned);
  const repoPaths = groups.map((group) => group.path);
  const repoName = (path: string) => repoLabel(path, repoPaths);
  const visibleKeys = visibleThreadKeys(
    pinned.map(threadKey),
    groups.map((group) => ({ path: group.path, rowKeys: group.rows.map(threadKey) })),
    collapsedRepos,
  );
  const dirsRef = useRef(dirs);
  dirsRef.current = dirs;
  const collapsedRef = useRef(collapsedRepos);
  collapsedRef.current = collapsedRepos;
  const showArchivedRef = useRef(showArchived);
  showArchivedRef.current = showArchived;
  const observationRef = useRef(observation);
  observationRef.current = observation;
  const railObsRef = useRef(railObservations);
  railObsRef.current = railObservations;
  const selectionKeyRef = useRef(selectionKey);
  selectionKeyRef.current = selectionKey;

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (menu) return;
      const reset = selectedKey ? [selectedKey] : [];
      setPickedKeys((current) => (current.length === reset.length && current.every((key, index) => key === reset[index]) ? current : reset));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [menu, selectedKey]);

  useEffect(() => {
    const live = new Set(threads.map((thread) => threadKey(thread)));
    setPickedKeys((current) => {
      const next = current.filter((key) => live.has(key));
      return next.length === current.length ? current : next;
    });
    setAnchorKey((current) => (current != null && !live.has(current) ? null : current));
    setRenamingKey((current) => (current != null && !live.has(current) ? null : current));
  }, [threads]);

  function observationFor(thread: ChatThread): SessionObservation | undefined | null {
    return threadKey(thread) === selectionKeyRef.current ? observationRef.current : railObsRef.current[railKey(thread)];
  }

  function reportArchive(succeeded: ChatThread[], failed: ChatThread[]) {
    const message = archiveFailureCopy(
      succeeded.map((thread) => threadLabel(thread)),
      failed.map((thread) => threadLabel(thread)),
    );
    if (message) setError(message);
    if (showArchivedRef.current) return;
    const drop = new Set(succeeded.map((thread) => threadKey(thread)));
    setPickedKeys((current) => {
      const next = current.filter((key) => !drop.has(key));
      return next.length === current.length ? current : next;
    });
  }

  async function archiveThread(thread: ChatThread) {
    const repo = thread.repo_path;
    const id = thread.session.id;
    const running = mayBeRunning(thread, observationFor(thread));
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

  const MISSING_PICK = "Those threads are no longer in the list. Pick the threads that are still listed.";

  function threadsFor(keys: string[], source: ChatThread[]): ChatThread[] {
    return keys.flatMap((key) => {
      const found = source.find((item) => threadKey(item) === key);
      return found ? [found] : [];
    });
  }

  function resolveTargets(pick: string[]): ChatThread[] | null {
    const found = threadsFor(pick, threadsRef.current);
    if (found.length === 0) {
      setError(MISSING_PICK);
      return null;
    }
    return found;
  }

  function resolveOne(pick: string[], key: string): ChatThread | null {
    const found = resolveTargets(pick);
    if (!found) return null;
    const thread = found.find((item) => threadKey(item) === key);
    if (!thread) {
      setError(MISSING_PICK);
      return null;
    }
    return thread;
  }

  async function archiveAll(path: string) {
    const targets = threads.filter((thread) => thread.repo_path === path && !thread.session.archived);
    const copy = archiveBatchCopy({
      mode: "all-in-repo",
      repoName: repoName(path),
      threads: targets.map((thread) => ({
        label: threadLabel(thread),
        repo: repoName(path),
        running: mayBeRunning(thread, observationFor(thread)),
        pinned: thread.session.pinned === true,
        archived: false,
      })),
    });
    if (!copy) return;
    const accepted = await confirmDanger(copy.title, copy.body, copy.accept);
    if (accepted !== true) return;
    const succeeded: ChatThread[] = [];
    const failed: ChatThread[] = [];
    for (const thread of targets) {
      try {
        await archiveChatThread(thread.repo_path, thread.session.id, false);
        succeeded.push(thread);
      } catch {
        failed.push(thread);
      }
    }
    reportArchive(succeeded, failed);
  }

  function latestVisibleKeys(): string[] {
    const latest = threadsRef.current;
    const latestGroups = repoGroups(dirsRef.current, latest);
    return visibleThreadKeys(
      latest.filter((thread) => thread.session.pinned).map(threadKey),
      latestGroups.map((group) => ({ path: group.path, rowKeys: group.rows.map(threadKey) })),
      collapsedRef.current,
    );
  }

  async function archivePicked(pick: string[]) {
    const found = resolveTargets(pick);
    if (!found) return;
    const nonArchived = found.filter((thread) => !thread.session.archived);
    if (nonArchived.length === 1) {
      await archiveThread(nonArchived[0]);
      return;
    }
    const wanted = new Set(nonArchived.map(threadKey));
    const visible = latestVisibleKeys();
    const orderedKeys = [...visible.filter((key) => wanted.has(key)), ...pick.filter((key) => wanted.has(key) && !visible.includes(key))];
    const ordered = threadsFor(orderedKeys, nonArchived);
    const archived = found.filter((thread) => thread.session.archived);
    const paths = new Set(ordered.map((thread) => thread.repo_path));
    const only = [...paths][0];
    const shared = paths.size === 1 && only ? repoName(only) : "";
    const itemOf = (thread: ChatThread, isArchived: boolean) => ({
      label: threadLabel(thread),
      repo: repoLabel(thread.repo_path, repoPaths),
      running: mayBeRunning(thread, observationFor(thread)),
      pinned: thread.session.pinned === true,
      archived: isArchived,
    });
    const copy = archiveBatchCopy({
      mode: "selection",
      repoName: shared,
      threads: [...ordered.map((thread) => itemOf(thread, false)), ...archived.map((thread) => itemOf(thread, true))],
    });
    if (!copy) {
      setError(MISSING_PICK);
      return;
    }
    const accepted = await confirmDanger(copy.title, copy.body, copy.accept);
    if (accepted !== true) return;
    const succeeded: ChatThread[] = [];
    const failed: ChatThread[] = [];
    for (const thread of ordered) {
      try {
        await archiveChatThread(thread.repo_path, thread.session.id, false);
        succeeded.push(thread);
      } catch {
        failed.push(thread);
      }
    }
    reportArchive(succeeded, failed);
  }

  function buildMenuItems(pick: string[]): ChatThreadMenuItem[] {
    const targets = threadsFor(pick, threads);
    if (targets.length === 0) return [];
    const items: ChatThreadMenuItem[] = [];
    const single = targets.length === 1 ? targets[0] : undefined;
    if (single && isRecoverable(single, observationFor(single))) {
      const key = threadKey(single);
      items.push({
        label: "Recover",
        icon: <RotateCcw size={16} aria-hidden="true" />,
        onSelect: () => {
          const latest = resolveOne(pick, key);
          if (!latest) return;
          if (key === selectedKeyRef.current) {
            chat.recover();
            return;
          }
          void startChatThread(latest.repo_path, latest.session.id, latest.session.model ?? "").then(
            (reply) => {
              if (reply.start === "failed") setError(reply.errors?.[0]?.message ?? "start failed");
            },
            (cause) => setError(errorMessage(cause)),
          );
        },
      });
    }
    if (single?.session.archived) {
      const key = threadKey(single);
      items.push({
        label: "Resume",
        icon: <Play size={16} aria-hidden="true" />,
        onSelect: () => {
          const latest = resolveOne(pick, key);
          if (latest) void resume(latest);
        },
      });
    }
    if (single && !single.session.archived) {
      const key = threadKey(single);
      const pinnedNow = single.session.pinned === true;
      items.push({
        label: pinnedNow ? "Unpin" : "Pin",
        icon: pinnedNow ? <PinOff size={16} aria-hidden="true" /> : <Pin size={16} aria-hidden="true" />,
        onSelect: () => {
          const latest = resolveOne(pick, key);
          if (latest) togglePin(latest);
        },
      });
    }
    if (single) {
      const key = threadKey(single);
      items.push({
        label: "Rename",
        icon: <Pencil size={16} aria-hidden="true" />,
        onSelect: () => {
          if (resolveOne(pick, key)) setRenamingKey(key);
        },
      });
    }
    const tail: ChatThreadMenuItem[] = [];
    if (single && threadKey(single) === selectionKey && !single.checkout && !mayBeRunning(single, observationFor(single))) {
      const key = threadKey(single);
      tail.push({
        label: "Remove worktree",
        icon: <Trash2 size={16} aria-hidden="true" />,
        danger: true,
        onSelect: () => {
          if (resolveOne(pick, key)) void removeWorktree();
        },
      });
    }
    const archivable = targets.filter((thread) => !thread.session.archived);
    if (archivable.length > 0) {
      tail.push({
        label: archivable.length === 1 ? "Archive" : `Archive ${archivable.length} threads`,
        icon: <Archive size={16} aria-hidden="true" />,
        danger: true,
        onSelect: () => {
          void archivePicked(pick);
        },
      });
    }
    if (items.length > 0 && tail.length > 0) items.push({ sep: true });
    items.push(...tail);
    return items;
  }

  function openThreadMenu(key: string, x: number, y: number, returnFocus: HTMLElement | null) {
    const pick = pickedKeys.includes(key) ? pickedKeys : [key];
    if (!pickedKeys.includes(key)) {
      setPickedKeys([key]);
      setAnchorKey(key);
    }
    const items = buildMenuItems(pick);
    if (!items.some((item) => !("sep" in item))) return;
    setMenu({ x, y, items, returnFocus });
  }

  function menuReturnFocus(li: HTMLElement): HTMLElement | null {
    const active = document.activeElement;
    if (active instanceof HTMLElement && li.contains(active)) return active;
    return li.querySelector("button.chat-thread-btn");
  }

  async function saveThreadName(thread: ChatThread, name: string) {
    await renameSession({ repoPath: thread.repo_path, taskSlug: "", sessionId: thread.session.id, name });
    setRenamingKey((current) => (current === threadKey(thread) ? null : current));
  }

  function activateThread(thread: ChatThread, event: MouseEvent<HTMLButtonElement>) {
    const key = threadKey(thread);
    if (event.shiftKey) {
      const next = shiftRange(visibleKeys, anchorKey, key);
      setPickedKeys(next);
      if (anchorKey == null) setAnchorKey(key);
      return;
    }
    setPickedKeys([key]);
    setAnchorKey(key);
    setSelectedKey(key);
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
            <div
              className="chat-rail-scroll"
              onMouseDown={(event) => {
                if (event.target !== event.currentTarget) return;
                setPickedKeys(selectedKey ? [selectedKey] : []);
              }}
            >
              {pinned.length === 0 ? null : (
                <section className="chat-repo chat-pinned" aria-label="Pinned threads">
                  <div className="chat-repo-head">
                    <div className="chat-repo-toggle" aria-label="Pinned threads">
                      <Pin size={16} aria-hidden="true" />
                      <span className="chat-repo-name">Pinned</span>
                      <span className="chat-repo-count">{pinned.length}</span>
                    </div>
                  </div>
                  <ul className="chat-thread-list">
                    {pinned.map((thread) => {
                      const key = threadKey(thread);
                      return (
                        <ThreadRow
                          key={key}
                          thread={thread}
                          repoText={repoLabel(thread.repo_path, repoPaths)}
                          picked={pickedKeys.includes(key)}
                          current={key === selectedKey}
                          tabOpen={openKeys.includes(key)}
                          kind={key === selectionKey ? statusKind : railKind(thread, railObservations[railKey(thread)])}
                          showArchived={showArchived}
                          renaming={renamingKey === key}
                          onStartRename={() => setRenamingKey(key)}
                          onSaveName={(name) => saveThreadName(thread, name)}
                          onCancelRename={() => setRenamingKey((current) => (current === key ? null : current))}
                          onActivate={(event) => activateThread(thread, event)}
                          onContextMenu={(event) => openThreadMenu(key, event.clientX, event.clientY, event.currentTarget)}
                          onMenuKey={(event) => {
                            if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return;
                            event.preventDefault();
                            event.stopPropagation();
                            const rect = event.currentTarget.getBoundingClientRect();
                            openThreadMenu(key, rect.left, rect.bottom, menuReturnFocus(event.currentTarget));
                          }}
                          onPin={() => togglePin(thread)}
                          onArchive={() => void archiveThread(thread)}
                          onResume={() => void resume(thread)}
                        />
                      );
                    })}
                  </ul>
                </section>
              )}
              {/* Shown paths, not the open set: a closed repo's group stays until its threads reload, and "none available" must not sit above it. */}
              <OpenReposNotice repos={openRepos === null ? null : repoPaths} error={reposError} className="chat-rail-empty" />
              {groups.map(({ path, rows }) => {
                const open = !collapsedRepos.has(path);
                const hasArchivable = threads.some((thread) => thread.repo_path === path && !thread.session.archived);
                const pinnedHere = threads.some((thread) => thread.repo_path === path && thread.session.pinned);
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
                        aria-label={`Archive all threads in ${repoName(path)}`}
                        title={hasArchivable ? "Archive all threads in this repository" : "No threads to archive"}
                        disabled={!hasArchivable}
                        onClick={() => void archiveAll(path)}
                      >
                        <Archive size={16} aria-hidden="true" />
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
                        {rows.length === 0 ? (
                          <li className="chat-thread-none">{pinnedHere ? "No threads. Pinned ones are listed above. Unpin one to list it here." : "No threads"}</li>
                        ) : null}
                        {rows.map((thread) => {
                          const key = threadKey(thread);
                          return (
                            <ThreadRow
                              key={key}
                              thread={thread}
                              repoText={null}
                              picked={pickedKeys.includes(key)}
                              current={key === selectedKey}
                              tabOpen={openKeys.includes(key)}
                              kind={key === selectionKey ? statusKind : railKind(thread, railObservations[railKey(thread)])}
                              showArchived={showArchived}
                              renaming={renamingKey === key}
                              onStartRename={() => setRenamingKey(key)}
                              onSaveName={(name) => saveThreadName(thread, name)}
                              onCancelRename={() => setRenamingKey((current) => (current === key ? null : current))}
                              onActivate={(event) => activateThread(thread, event)}
                              onContextMenu={(event) => openThreadMenu(key, event.clientX, event.clientY, event.currentTarget)}
                              onMenuKey={(event) => {
                                if (event.key !== "ContextMenu" && !(event.key === "F10" && event.shiftKey)) return;
                                event.preventDefault();
                                event.stopPropagation();
                                const rect = event.currentTarget.getBoundingClientRect();
                                openThreadMenu(key, rect.left, rect.bottom, menuReturnFocus(event.currentTarget));
                              }}
                              onPin={() => togglePin(thread)}
                              onArchive={() => void archiveThread(thread)}
                              onResume={() => void resume(thread)}
                            />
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
                  {chat.canRecover ? (
                    <button
                      type="button"
                      className="chat-icon-btn"
                      aria-label={`Recover ${threadLabel(selected)}`}
                      title="Recover"
                      disabled={sending}
                      onClick={() => chat.recover()}
                    >
                      <RotateCcw size={16} aria-hidden="true" />
                    </button>
                  ) : null}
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
          {disconnected !== null ? (
            <div className="chat-banner" role="alert">
              <span>
                Lost the connection to Ava in this thread. Replies and approvals will not show until it reconnects. <span className="chat-banner-detail">{disconnected}</span>
              </span>
              <button type="button" className="btn small" onClick={() => chat.reconnect()}>
                Reconnect
              </button>
            </div>
          ) : chat.canRecover ? (
            <div className="chat-banner chat-banner-recover" role="status">
              <span>This thread exited. The conversation is saved.</span>
              <button type="button" className="btn small" onClick={() => chat.recover()}>
                Recover
              </button>
            </div>
          ) : null}
          {error ? (
            <div className="chat-banner" role="alert">
              <span>{error}</span>
              {blocked ? (
                <button type="button" className="btn small" onClick={() => setCreating(true)}>
                  New thread
                </button>
              ) : null}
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
              disabledReason={
                connection.state === "ready" && processLive
                  ? null
                  : selected && isRecoverable(selected, observation)
                    ? "This thread exited. Recover it, then change this."
                    : "Ava is not running in this thread. Send a message to start it, then change this."
              }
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
        {menu ? <ChatThreadMenu x={menu.x} y={menu.y} items={menu.items} returnFocus={menu.returnFocus} onClose={() => setMenu(null)} /> : null}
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
