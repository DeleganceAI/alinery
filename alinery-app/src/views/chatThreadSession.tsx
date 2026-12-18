import { createContext, type ReactNode, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { canStage, chatThreadAttachmentDir, classifyAttachment, type DraftAttachment, draftToRowAttachments, isHttpUrl, revokeDraftPreviewUrls } from "../chat/attachments";
import { prepareChatAttachments } from "../chat/prepareAttachments";
import {
  applySendPlan,
  type ChatSendPlan,
  dropQueuedLine,
  planChatSend,
  queuedLineOf,
  queueOptimisticLine,
  removeQueuedAndRestore,
  restoreAfterRejectedAbort,
  restoreQueuedLine,
} from "../chat/send";
import type { McpServerRow, ProvidersDialogTab } from "../chat/slash";
import type { SessionChatStatus } from "../chat/types";
import {
  appendOptimisticAbort,
  appendOptimisticUser,
  applySessionControls,
  applyVinculumTranscript,
  type ChatTranscriptState,
  consumeQueueCue,
  emptyTranscript,
  type QueueAbortCue,
  type SessionControls,
  settleRefusedSend,
  withoutQueued,
} from "../chatTranscript";
import * as ipc from "../ipc";
import type { SessionTerminalIo } from "../SessionTerminal";
import { type ObservationDisplayKind, observationDisplayKind } from "../sessionAttention";
import { isTurnActive } from "../sessionMessage";
import { attentionBody } from "../shared";
import {
  abortChatThread,
  compactChatThread,
  copyChatThreadAttachments,
  promptChatThread,
  readChatThreadImage,
  resumeChatThread,
  setChatModel,
  startChatThread,
  writeChatThreadAttachmentBytes,
} from "../sync/chat";
import { useSessionObservation } from "../sync/sessionObservation";
import { removeQueuedMessage } from "../sync/sessions";
import { watchSessionTranscript } from "../sync/transcript";
import { toast } from "../toast";
import type { ChatThread, SessionObservation } from "../types";
import { STALLED_RETRY_PROMPT, type TurnRetryControl, useTurnRetry } from "../useTurnRetry";
import { getStateCommand, type ImageContent, promptCommand } from "../vinculumRpc";
import { ChatMcpDialog } from "./ChatMcpDialog";
import { ChatToolsDialog } from "./ChatToolsDialog";
import { isRecoverable } from "./chatRail";
import { applyPlainSend, chatTerminalIo, sendCommand, sendNowCommand } from "./chatSession";
import { ProviderSetupDialog } from "./ProviderSetupDialog";

export function threadLabel(thread: ChatThread): string {
  if (thread.name) return thread.name;
  return `Chat ${thread.session.id.slice(0, 8)}`;
}

export function threadKey(thread: ChatThread): string {
  return `${thread.repo_path}:${thread.session.id}`;
}

export function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

const NO_TRANSCRIPT = emptyTranscript();

/**
 * The RPC link to a thread's Vinculum. `offline` is a thread with no process to talk to
 * (never started, exited, or in its terminal): its history is readable and that is not an error.
 */
type Connection = { state: "connecting" } | { state: "ready" } | { state: "offline" } | { state: "failed"; detail: string };

/**
 * Busy comes from the turn itself (live transcript first, then the observation poll), the same
 * predicate task sessions use, and decides whether a send queues. The displayed kind is the observed
 * one; the transcript only moves it to Running in the gap before the poll sees the turn, and a
 * booting Vinculum (process up, agent not yet `ready`) has no turn, so a new thread reads Idle.
 */
export function chatActivity(
  observation: SessionObservation | null,
  transcript: ChatTranscriptState,
): { status: SessionChatStatus; turnActive: boolean; kind: ObservationDisplayKind } {
  const raw = observation ? observationDisplayKind(observation) : null;
  const turnActive = isTurnActive({ pendingTurn: transcript.pendingTurn, observation });
  const status: SessionChatStatus = turnActive ? "running" : "idle";
  // Nothing observed yet is Loading, never Idle.
  if (raw === null) return { status, turnActive, kind: "loading" };
  if (raw === "errored" && turnActive) return { status, turnActive, kind: "busy" };
  const quiet = raw === "loading" || raw === "starting" || raw === "idle";
  return { status, turnActive, kind: quiet ? (turnActive ? "busy" : "idle") : raw };
}

export type ChatThreadSnapshot = {
  transcript: ChatTranscriptState;
  observation: SessionObservation | null;
  connection: Connection;
  activity: ReturnType<typeof chatActivity>;
  draft: string;
  attachments: DraftAttachment[];
  sending: boolean;
  error: string;
  processLive: boolean;
  inTerminal: boolean;
  terminalIo: SessionTerminalIo | undefined;
  statusKind: ObservationDisplayKind;
  modelLabel: string;
  blocked: boolean;
  disconnected: string | null;
  sendNowEnabled: boolean;
  turnRetry?: TurnRetryControl;
  providersDialog: { tab: ProvidersDialogTab; preselect: string } | null;
  toolsOpen: boolean;
  mcpDialog: { rows: McpServerRow[]; empty: boolean } | null;
};

type ChatThreadApi = {
  send: (who: symbol, override?: string) => void;
  sendNow: (who: symbol) => void;
  abort: () => void;
  retryStalled: () => void;
  removeQueued: (submissionId: string) => void;
  reconnect: () => void;
  setDraft: (value: string) => void;
  stagePaths: (paths: string[]) => void;
  stageBlobs: (files: File[]) => void;
  removeAttachment: (id: string) => void;
  clearComposer: () => void;
  setProvidersDialog: (value: { tab: ProvidersDialogTab; preselect: string } | null) => void;
  setToolsOpen: (value: boolean) => void;
  setMcpDialog: (value: { rows: McpServerRow[]; empty: boolean } | null) => void;
  applyControls: (controls: Partial<SessionControls>) => void;
  recover: () => void;
};

const IDLE_ACTIVITY = chatActivity(null, NO_TRANSCRIPT);

const EMPTY_SNAPSHOT: ChatThreadSnapshot = {
  transcript: NO_TRANSCRIPT,
  observation: null,
  connection: { state: "connecting" },
  activity: IDLE_ACTIVITY,
  draft: "",
  attachments: [],
  sending: false,
  error: "",
  processLive: false,
  inTerminal: false,
  terminalIo: undefined,
  statusKind: "loading",
  modelLabel: "Model",
  blocked: false,
  disconnected: null,
  sendNowEnabled: false,
  providersDialog: null,
  toolsOpen: false,
  mcpDialog: null,
};

const NO_API: ChatThreadApi = {
  send: () => {},
  sendNow: () => {},
  abort: () => {},
  retryStalled: () => {},
  removeQueued: () => {},
  reconnect: () => {},
  setDraft: () => {},
  stagePaths: () => {},
  stageBlobs: () => {},
  removeAttachment: () => {},
  clearComposer: () => {},
  setProvidersDialog: () => {},
  setToolsOpen: () => {},
  setMcpDialog: () => {},
  applyControls: () => {},
  recover: () => {},
};

type Verdict = { text: string; attachments: DraftAttachment[]; entryId: string | null; refused: boolean };

type Sub = {
  id: symbol;
  active: boolean;
  isFocused: () => boolean;
  onReload: () => Promise<void> | void;
  onResumeRefresh: () => Promise<void> | void;
  onRebind: (key: string) => void;
};

type Entry = {
  key: string;
  thread?: ChatThread;
  subs: Map<symbol, Sub>;
  draft: string;
  attachments: DraftAttachment[];
  verdicts: Map<string, Verdict>;
  autoCompaction: boolean;
  /** Slash row painted before the successor hook mounts, so rebind does not abandon it. */
  seededTranscript?: ChatTranscriptState;
  /** Wakes a compact that is waiting for the chat-scope stream to set started_at. */
  onThread?: (thread: ChatThread) => void;
  kick?: () => void;
  snapshot: ChatThreadSnapshot;
  listeners: Set<() => void>;
  api: ChatThreadApi;
  /** Set while an exited thread is being reopened on this id, so a stale exited observation cannot mark the link offline. */
  recovering: boolean;
};

type Registry = {
  entries: Map<string, Entry>;
  host: () => void;
  error: string;
  errorListeners: Set<() => void>;
  setError: (next: string | ((current: string) => string)) => void;
  listenError: (fn: () => void) => () => void;
  sendingKey: string | null;
  setSending: (key: string | null) => void;
  pendingPrompt: { key: string; text: string; attachments: DraftAttachment[] } | null;
  pendingCompact: { key: string; text: string; plan: ChatSendPlan; entryId: string } | null;
  pendingFocus: string | null;
  focusListeners: Set<() => void>;
  requestOpen: (key: string) => void;
  takeFocus: () => string | null;
  listenFocus: (fn: () => void) => () => void;
  retain: (thread: ChatThread, sub: Sub) => () => void;
  noteThread: (thread: ChatThread) => void;
  observeTurn: (thread: ChatThread, observation: SessionObservation | null | undefined) => void;
  subFor: (key: string, id: symbol) => Sub | undefined;
  setAutoCompaction: (key: string, value: boolean) => void;
  touch: (entry: Entry) => void;
  moveDraft: (from: string, to: string, fallback: string) => void;
};

function createEntry(key: string): Entry {
  return {
    key,
    subs: new Map(),
    draft: "",
    attachments: [],
    verdicts: new Map(),
    autoCompaction: true,
    snapshot: EMPTY_SNAPSHOT,
    listeners: new Set(),
    api: NO_API,
    recovering: false,
  };
}

function createRegistry(): Registry {
  // The rail, selected Chat and pinned window can receive the same failure on different streams.
  const seenFailures = new Map<string, Set<string>>();
  const registry: Registry = {
    entries: new Map(),
    host: () => {},
    error: "",
    errorListeners: new Set(),
    sendingKey: null,
    pendingPrompt: null,
    pendingCompact: null,
    pendingFocus: null,
    focusListeners: new Set(),
    setError: () => {},
    listenError: () => () => {},
    setSending: () => {},
    requestOpen: () => {},
    takeFocus: () => null,
    listenFocus: () => () => {},
    retain: () => () => {},
    noteThread: () => {},
    observeTurn(thread, observation) {
      if (!observation || observation.stale || thread.session.archived || thread.session.ended_at != null || observation.state?.process.state !== "alive") return;
      const agent = observation.state.agent;
      if (agent.state === "unknown") return;
      const key = threadKey(thread);
      const seen = seenFailures.get(key);
      const failedId = agent.state === "errored" ? agent.correlation_id : undefined;
      if (!seen) {
        // The initial snapshot can include a failure that happened before Chat was opened.
        seenFailures.set(key, new Set(failedId ? [failedId] : []));
      } else if (failedId && !seen.has(failedId)) {
        seen.add(failedId);
        void ipc.notifySessionAttention(attentionBody(threadLabel(thread), "errored")).catch(() => {});
      }
    },
    subFor: () => undefined,
    setAutoCompaction: () => {},
    touch: () => {},
    moveDraft: () => {},
  };

  const ensure = (key: string) => {
    let entry = registry.entries.get(key);
    if (!entry) {
      entry = createEntry(key);
      registry.entries.set(key, entry);
    }
    return entry;
  };

  registry.touch = (entry) => {
    const draft = entry.draft;
    const attachments = entry.attachments;
    const base = entry.snapshot;
    const agent = base.observation?.state?.agent?.state;
    entry.snapshot = {
      ...base,
      draft,
      attachments,
      sending: registry.sendingKey === entry.key,
      error: registry.error,
      blocked: registry.error === "cannot continue",
      disconnected: base.connection.state === "failed" && !base.inTerminal ? base.connection.detail : null,
      // The composer reads this off the snapshot. A keystroke updates the draft without re-rendering the owner.
      sendNowEnabled:
        base.connection.state === "ready" &&
        base.activity.status === "running" &&
        agent !== "waiting_for_input" &&
        agent !== "waiting_for_approval" &&
        (draft.trim().length > 0 || attachments.length > 0),
    };
    for (const listener of entry.listeners) listener();
  };

  registry.setError = (next) => {
    const value = typeof next === "function" ? next(registry.error) : next;
    if (value === registry.error) return;
    registry.error = value;
    for (const listener of registry.errorListeners) listener();
    for (const entry of registry.entries.values()) registry.touch(entry);
  };

  registry.listenError = (fn) => {
    registry.errorListeners.add(fn);
    return () => registry.errorListeners.delete(fn);
  };

  registry.setSending = (key) => {
    registry.sendingKey = key;
    for (const entry of registry.entries.values()) registry.touch(entry);
  };

  registry.requestOpen = (key) => {
    registry.pendingFocus = key;
    for (const listener of registry.focusListeners) listener();
  };

  registry.takeFocus = () => {
    const key = registry.pendingFocus;
    registry.pendingFocus = null;
    return key;
  };

  registry.listenFocus = (fn) => {
    registry.focusListeners.add(fn);
    return () => registry.focusListeners.delete(fn);
  };

  registry.noteThread = (thread) => {
    const entry = registry.entries.get(threadKey(thread));
    if (!entry) return;
    entry.thread = thread;
    entry.onThread?.(thread);
  };

  registry.subFor = (key, id) => registry.entries.get(key)?.subs.get(id);

  registry.setAutoCompaction = (key, value) => {
    const entry = registry.entries.get(key);
    if (!entry || entry.autoCompaction === value) return;
    entry.autoCompaction = value;
    entry.kick?.();
  };

  registry.moveDraft = (from, to, fallback) => {
    const src = ensure(from);
    const text = src.draft || fallback;
    const attachments = src.attachments;
    src.draft = "";
    src.attachments = [];
    const dest = ensure(to);
    dest.draft = text;
    dest.attachments = attachments;
    registry.touch(src);
    registry.touch(dest);
  };

  registry.retain = (thread, sub) => {
    const key = threadKey(thread);
    const entry = ensure(key);
    entry.thread = thread;
    entry.onThread?.(thread);
    entry.subs.set(sub.id, sub);
    registry.host();
    return () => {
      entry.subs.delete(sub.id);
      registry.host();
    };
  };

  return registry;
}

export const ChatSessionContext = createContext<Registry | null>(null);

export function ChatSessionProvider({ children }: { children: ReactNode }) {
  const registry = useRef<Registry | null>(null);
  if (!registry.current) registry.current = createRegistry();
  const reg = registry.current;
  const [tick, setTick] = useState(0);
  // Assigned during render so a child's retain effect, which runs before this effect, can wake the host.
  reg.host = () => setTick((n) => n + 1);
  useEffect(() => {
    return () => {
      reg.host = () => {};
      for (const entry of reg.entries.values()) revokeDraftPreviewUrls(entry.attachments);
      reg.entries.clear();
      reg.pendingPrompt = null;
      reg.pendingCompact = null;
      reg.sendingKey = null;
      reg.error = "";
      reg.pendingFocus = null;
    };
  }, [reg]);
  return (
    <ChatSessionContext.Provider value={reg}>
      {children}
      <ChatSessionHost registry={reg} tick={tick} />
    </ChatSessionContext.Provider>
  );
}

function ChatSessionHost({ registry, tick }: { registry: Registry; tick: number }) {
  void tick;
  const live = [...registry.entries.values()].filter((entry) => entry.subs.size > 0 && entry.thread);
  return (
    <>
      {live.map((entry) => (
        <ChatThreadController key={entry.key} entry={entry} />
      ))}
    </>
  );
}

export function useChatRegistry(): Registry {
  const registry = useContext(ChatSessionContext);
  if (!registry) throw new Error("ChatSessionProvider missing");
  return registry;
}

export type ChatThreadOptions = {
  active: boolean;
  autoCompaction: boolean;
  isFocused: (key: string) => boolean;
  onReload: () => Promise<void> | void;
  onResumeRefresh: () => Promise<void> | void;
  onRebind: (key: string) => void;
};

export type ChatThreadHandle = ChatThreadSnapshot & {
  setDraft: (value: string) => void;
  stagePaths: (paths: string[]) => void;
  stageBlobs: (files: File[]) => void;
  removeAttachment: (id: string) => void;
  clearComposer: () => void;
  setError: (next: string | ((current: string) => string)) => void;
  send: (override?: string) => void;
  sendNow: () => void;
  abort: () => void;
  /** Stop a reply the model went quiet on and ask it to carry on. */
  retryStalled: () => void;
  removeQueued: (submissionId: string) => void;
  reconnect: () => void;
  setProvidersDialog: (value: { tab: ProvidersDialogTab; preselect: string } | null) => void;
  setToolsOpen: (value: boolean) => void;
  setMcpDialog: (value: { rows: McpServerRow[]; empty: boolean } | null) => void;
  applyControls: (controls: Partial<SessionControls>) => void;
  recover: () => void;
  canRecover: boolean;
};

/**
 * One live Vinculum attach per thread. Chat and the pinned window both call this; the first subscriber
 * starts the connection and the last one detaches it. A second attach's detach drops the first.
 */
export function useChatThread(thread: ChatThread | null, opts: ChatThreadOptions): ChatThreadHandle {
  const registry = useChatRegistry();
  const subId = useRef(Symbol());
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const key = thread ? threadKey(thread) : null;
  if (thread) registry.noteThread(thread);

  const sub = key ? registry.subFor(key, subId.current) : undefined;
  if (sub && key) {
    sub.active = opts.active;
    sub.isFocused = () => optsRef.current.isFocused(key);
    sub.onReload = () => optsRef.current.onReload();
    sub.onResumeRefresh = () => optsRef.current.onResumeRefresh();
    sub.onRebind = (next) => optsRef.current.onRebind(next);
  }

  // `thread` is read when the key changes. A later list refresh updates `entry.thread` and must not reattach.
  // biome-ignore lint/correctness/useExhaustiveDependencies: key is the retain identity.
  useEffect(() => {
    if (!thread || !key) return;
    const created: Sub = {
      id: subId.current,
      active: optsRef.current.active,
      isFocused: () => optsRef.current.isFocused(key),
      onReload: () => optsRef.current.onReload(),
      onResumeRefresh: () => optsRef.current.onResumeRefresh(),
      onRebind: (next) => optsRef.current.onRebind(next),
    };
    return registry.retain(thread, created);
  }, [registry, key]);

  useEffect(() => {
    if (!key) return;
    registry.setAutoCompaction(key, optsRef.current.autoCompaction);
  }, [registry, key, opts.autoCompaction]);

  const [trackedKey, setTrackedKey] = useState(key);
  const [snap, setSnap] = useState(EMPTY_SNAPSHOT);
  if (key !== trackedKey) {
    setTrackedKey(key);
    setSnap(key ? (registry.entries.get(key)?.snapshot ?? EMPTY_SNAPSHOT) : EMPTY_SNAPSHOT);
  }

  useEffect(() => {
    if (!key) return;
    const entry = registry.entries.get(key);
    if (!entry) return;
    setSnap(entry.snapshot);
    const pull = () => setSnap(entry.snapshot);
    entry.listeners.add(pull);
    return () => {
      entry.listeners.delete(pull);
    };
  }, [registry, key]);

  const [error, setErrorState] = useState(registry.error);
  useEffect(() => registry.listenError(() => setErrorState(registry.error)), [registry]);

  const entry = key ? registry.entries.get(key) : undefined;
  const api = entry?.api ?? NO_API;
  const disconnected = snap.connection.state === "failed" && !snap.inTerminal ? snap.connection.detail : null;
  return {
    ...snap,
    turnRetry: snap.sending ? undefined : snap.turnRetry,
    error,
    blocked: error === "cannot continue",
    disconnected,
    setDraft: (value) => {
      if (!entry) return;
      entry.draft = value;
      registry.touch(entry);
    },
    stagePaths: (paths) => api.stagePaths(paths),
    stageBlobs: (files) => api.stageBlobs(files),
    removeAttachment: (id) => api.removeAttachment(id),
    clearComposer: () => api.clearComposer(),
    setError: registry.setError,
    send: (override) => {
      if (key) api.send(subId.current, override);
    },
    sendNow: () => {
      if (key) api.sendNow(subId.current);
    },
    abort: () => api.abort(),
    retryStalled: () => api.retryStalled(),
    removeQueued: (submissionId) => api.removeQueued(submissionId),
    reconnect: () => api.reconnect(),
    setProvidersDialog: (value) => api.setProvidersDialog(value),
    setToolsOpen: (value) => api.setToolsOpen(value),
    setMcpDialog: (value) => api.setMcpDialog(value),
    applyControls: (controls) => api.applyControls(controls),
    recover: () => {
      if (key) api.recover();
    },
    canRecover: thread != null && isRecoverable(thread, snap.observation) && !snap.inTerminal && registry.sendingKey !== key,
  };
}

let attachmentSeq = 0;

function nextAttachmentId() {
  attachmentSeq += 1;
  return `att-${attachmentSeq}`;
}

function threadAttachmentStore(repoPath: string, sessionId: string) {
  return {
    stat: (path: string) => ipc.chatFileStat(path),
    copy: (paths: string[]) => copyChatThreadAttachments(repoPath, sessionId, paths),
    writeBytes: (fileName: string, bytes: number[]) => writeChatThreadAttachmentBytes(repoPath, sessionId, fileName, Uint8Array.from(bytes)),
    readImage: (name: string) => readChatThreadImage(repoPath, sessionId, name),
    trailerDir: chatThreadAttachmentDir(repoPath, sessionId),
  };
}

function entryIsActive(entry: Entry): boolean {
  for (const sub of entry.subs.values()) if (sub.active) return true;
  return false;
}

/** Exited, or a failed open that is still starting. A missing observation is not this: that is the first paint. */
function successorWillNotStart(observation: SessionObservation | null | undefined): boolean {
  return successorExited(observation) || observation?.state?.playbook.state === "failed";
}

/** Process or lifecycle already exited. A playbook failure while still starting is not this. */
function successorExited(observation: SessionObservation | null | undefined): boolean {
  const process = observation?.state?.process.state;
  const lifecycle = observation?.lifecycle.state;
  return process === "exited" || lifecycle === "exited" || lifecycle === "live_exited";
}

/** Shown on the Reconnect banner when a resumed /compact is abandoned because the successor exited. */
const RESUMED_COMPACT_EXITED_DETAIL = "The resumed chat exited before it could start.";

/** Resolves when the thread the attach effect reads has started_at. The chat-scope stream is what writes it. */
function whenThreadStarted(entry: Entry): Promise<void> {
  if (entry.thread?.session.started_at != null) return Promise.resolve();
  return new Promise((resolve) => {
    const previous = entry.onThread;
    entry.onThread = (thread) => {
      previous?.(thread);
      if (thread.session.started_at == null) return;
      entry.onThread = previous;
      resolve();
    };
  });
}

function threadIsOpen(thread: ChatThread): boolean {
  return thread.session.started_at != null && thread.session.ended_at == null && thread.session.archived !== true;
}

/** Resolves when the thread is open again: started, not ended, and not archived. */
function whenThreadOpen(entry: Entry): Promise<void> {
  if (entry.thread && threadIsOpen(entry.thread)) return Promise.resolve();
  return new Promise((resolve) => {
    const previous = entry.onThread;
    entry.onThread = (thread) => {
      previous?.(thread);
      if (!threadIsOpen(thread)) return;
      entry.onThread = previous;
      resolve();
    };
  });
}

/**
 * The single attach for one thread. Chat and the pinned window are subscribers; this is the owner.
 * Dialogs opened by a slash command render here so the two windows don't each open one.
 */
function ChatThreadController({ entry }: { entry: Entry }) {
  const registry = useChatRegistry();
  const thread = entry.thread as ChatThread;
  const repo = thread.repo_path;
  const id = thread.session.id;
  const key = entry.key;
  const [epoch, setEpoch] = useState(0);
  const [transcript, setTranscript] = useState<ChatTranscriptState>(() => {
    const seeded = entry.seededTranscript;
    entry.seededTranscript = undefined;
    return seeded ?? NO_TRANSCRIPT;
  });
  const transcriptRef = useRef(transcript);
  transcriptRef.current = transcript;
  const observation = useSessionObservation(repo, "", id);
  const queueCue = useRef<QueueAbortCue>({ ended: false, withdrawn: false, settled: false });
  const sessionEnded = thread.session.ended_at != null || thread.session.archived || observation?.lifecycle.state === "exited" || observation?.lifecycle.state === "live_exited";
  queueCue.current.ended = sessionEnded;
  const endedRef = useRef<(() => void) | null>(null);
  // Set when a resumed /compact is abandoned because the successor exited. The stopped effect must not
  // put that connection back to offline: Reconnect is the recovery, and it only shows while failed.
  const compactExitFailed = useRef(false);
  const [connection, setConnection] = useState<Connection>({ state: "connecting" });
  const [providersDialog, setProvidersDialog] = useState<{ tab: ProvidersDialogTab; preselect: string } | null>(null);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [mcpDialog, setMcpDialog] = useState<{ rows: McpServerRow[]; empty: boolean } | null>(null);
  const mcpListWait = useRef(false);
  const [autoCompaction, setAutoCompactionState] = useState(entry.autoCompaction);
  const autoCompactionRef = useRef(autoCompaction);
  autoCompactionRef.current = entry.autoCompaction;
  const compactionPushed = useRef("");
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    entry.kick = () => setAutoCompactionState(entry.autoCompaction);
    return () => {
      if (entry.kick) entry.kick = undefined;
    };
  }, [entry]);

  const updateTranscript = useCallback((update: (current: ChatTranscriptState) => ChatTranscriptState) => {
    setTranscript(update);
  }, []);

  useEffect(() => {
    if (!sessionEnded) return;
    updateTranscript((current) => withoutQueued(current));
  }, [sessionEnded, updateTranscript]);

  // The thread object is read at the start of the run. A later list refresh must not restart the attach.
  // biome-ignore lint/correctness/useExhaustiveDependencies: epoch, repo, and id are the attach identity.
  useEffect(() => {
    const threadNow = entry.thread ?? thread;
    compactionPushed.current = `${key}:${autoCompactionRef.current}`;
    const claimed = registry.pendingPrompt?.key === key ? registry.pendingPrompt : null;
    let cancelled = false;
    registry.setError((current) => (current === "cannot continue" ? "" : current));
    // A reconnect while the successor is still exited must keep the failed mark. Clearing it here would
    // let the stopped effect hide Reconnect again. A fresh attach that is not exited starts clean.
    if (!successorExited(observation)) compactExitFailed.current = false;
    // ended_at on a failed open must not overwrite this with offline, and a still-exited reconnect must
    // not flash connecting or ready. The ref stays set so the stopped effect can put the mark back.
    const keepFailedExit = compactExitFailed.current && successorExited(observation);
    if (!keepFailedExit) setConnection({ state: "connecting" });
    let endedSeen = false;
    const ended = () => {
      if (cancelled || endedSeen) return;
      endedSeen = true;
      setConnection(compactExitFailed.current ? { state: "failed", detail: RESUMED_COMPACT_EXITED_DETAIL } : { state: "offline" });
      for (const sub of entry.subs.values()) void Promise.resolve(sub.onReload()).catch(() => {});
    };
    endedRef.current = ended;
    const dropClaim = (message: string) => {
      if (!claimed || registry.pendingPrompt !== claimed) return;
      registry.pendingPrompt = null;
      registry.setSending(null);
      registry.setError(message);
    };
    const stopTranscript = watchSessionTranscript(repo, { taskSlug: "", id }, (reply) => {
      if (cancelled) return;
      // The fold consumes the withdrawal cue: it covers the frames in flight at the abort and the first one after it settles.
      const cue = consumeQueueCue(queueCue.current);
      updateTranscript((current) => applyVinculumTranscript(reply, current, cue));
    });
    if (keepFailedExit) {
      setConnection({ state: "failed", detail: RESUMED_COMPACT_EXITED_DETAIL });
    } else if (threadNow.session.started_at == null || threadNow.session.ended_at != null || threadNow.session.archived) {
      setConnection({ state: "offline" });
      dropClaim("Ava is not running in this thread, so the message was not sent. It is still in the composer.");
    } else {
      setConnection({ state: "ready" });
      if (claimed) {
        void (async () => {
          try {
            const prepared = claimed.attachments.length > 0 ? await prepareChatAttachments(threadAttachmentStore(repo, id), claimed.text, claimed.attachments) : null;
            await writeSend(
              prepared?.message ?? claimed.text,
              sendCommand(prepared?.message ?? claimed.text, false),
              (current) => applyPlainSend(current, claimed.text, false, prepared ? draftToRowAttachments(prepared.copied) : undefined),
              claimed.attachments,
            );
          } catch (cause) {
            if (!cancelled) dropClaim(`Not sent: ${errorMessage(cause)}`);
            return;
          }
          if (registry.pendingPrompt === claimed) registry.pendingPrompt = null;
          if (registry.sendingKey === key) registry.setSending(null);
        })();
      }
    }
    return () => {
      cancelled = true;
      endedRef.current = null;
      stopTranscript();
    };
  }, [epoch, repo, id]);

  // Resume's reply does not mean the successor conversation exists. started_at, and the
  // connection-ready path above, are earlier. Process alive is published only after openHarness
  // has a conversation, which is when a compaction can admit. A successor that has exited or
  // whose playbook has failed will not become alive; holding the stash would disable Send forever.
  useEffect(() => {
    const claimed = registry.pendingCompact;
    if (!claimed || claimed.key !== key) return;
    // The slash row was seeded before admission. Refusal and abandonment must take it back, including
    // a seed the successor has not consumed yet, so a later mount cannot paint a command that never ran.
    const dropSeededSlash = () => {
      entry.seededTranscript = undefined;
      updateTranscript((current) => settleRefusedSend(current, claimed.entryId, claimed.text, true));
    };
    if (successorWillNotStart(observation)) {
      registry.pendingCompact = null;
      dropSeededSlash();
      if (registry.sendingKey === key) registry.setSending(null);
      registry.setError("The resumed chat will not start, so /compact was not sent. It is still in the composer.");
      // Playbook-failed while still starting stays ready: an ordinary send must still prompt. An exit
      // is a dead connection. Mark it failed before the stopped effect runs, so that effect cannot
      // overwrite this with offline and hide Reconnect. A later alive does not admit the abandoned command.
      if (successorExited(observation)) {
        compactExitFailed.current = true;
        setConnection({ state: "failed", detail: RESUMED_COMPACT_EXITED_DETAIL });
      }
      return;
    }
    // Missing on the first paint, or still starting with a playbook that has not failed: keep waiting.
    if (observation?.state?.process.state !== "alive") return;
    registry.pendingCompact = null;
    const { text, plan } = claimed;
    registry.setSending(key);
    void (async () => {
      try {
        const instructions = plan.dispatch.kind === "compact" ? plan.dispatch.customInstructions : undefined;
        await compactChatThread(repo, id, instructions);
        // A refusal from an earlier attempt must not outlive a compact that then succeeds.
        registry.setError("");
        if (entry.draft === text) {
          entry.draft = "";
          registry.touch(entry);
        }
      } catch (cause) {
        dropSeededSlash();
        registry.setError(errorMessage(cause));
      } finally {
        if (registry.sendingKey === key) registry.setSending(null);
      }
    })();
  }, [observation, key, registry, repo, id, entry, updateTranscript]);

  // A thread whose process has exited ends the attach, once per attach.
  const stopped = observation?.lifecycle.state === "exited" || observation?.lifecycle.state === "live_exited";
  // biome-ignore lint/correctness/useExhaustiveDependencies: epoch is a new attach, which may need ending again
  useEffect(() => {
    if (entry.recovering) return;
    // A failed open stamps ended_at before the person can click Reconnect. The ref still has to win, or
    // that stamp leaves the connection offline and the banner's Reconnect disappears.
    const recordEnded = (entry.thread ?? thread).session.ended_at != null;
    if (stopped && entryIsActive(entry) && (!recordEnded || compactExitFailed.current)) endedRef.current?.();
  }, [stopped, epoch]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: epoch is the reopen; clear the guard only after that observation can see it
  useEffect(() => {
    if (entry.recovering) entry.recovering = false;
  }, [epoch]);

  /**
   * Send one message. The daemon answers whether the input waits (`queued`) or is already a message (`placed`); only a
   * queued admission becomes a panel line, whether or not the caller passed a routing plan. A missing plan — a claimed
   * prompt after a start or resume, or a send that aborted the turn first — still follows that answer. The pending-turn
   * flag follows the plan when one was given, and is set when there was none.
   */
  async function writeSend(
    text: string,
    command: { id: string; type: string; images?: ImageContent[] },
    addRow: (current: ChatTranscriptState) => { state: ChatTranscriptState; entryId: string },
    attachments: DraftAttachment[] = [],
    plan?: ChatSendPlan,
  ) {
    const verdict: Verdict = { text, attachments, entryId: null, refused: false };
    const judged = command.type === "prompt" || command.type === "follow_up" || command.type === "abort_and_prompt";
    if (judged) entry.verdicts.set(command.id, verdict);
    let admitted: Awaited<ReturnType<typeof promptChatThread>>;
    try {
      admitted = await promptChatThread(repo, id, text, command.images, transcript.sessionMeta.model);
    } catch (cause) {
      entry.verdicts.delete(command.id);
      throw cause;
    }
    if (verdict.refused || !alive.current) return;
    if (admitted?.status === "queued" && admitted.submissionId !== "") {
      // The panel's line appears only now, when the id that names it exists: the id is the send's own answer.
      const line = queuedLineOf(admitted, text, command.images ?? []);
      updateTranscript((current) => queueOptimisticLine(current, line, plan ?? { invokesModel: true }));
    } else {
      updateTranscript((current) => {
        const added = addRow(current);
        verdict.entryId = added.entryId;
        return added.state;
      });
    }
    if (entry.draft === text || (entry.draft.length > 0 && text.startsWith(entry.draft))) entry.draft = "";
    if (attachments.length > 0) {
      const sent = new Set(attachments.map((item) => item.id));
      entry.attachments = entry.attachments.filter((item) => !sent.has(item.id));
    }
    registry.touch(entry);
  }

  async function reopenExited(): Promise<boolean> {
    if (registry.sendingKey === key || entry.recovering) return false;
    entry.recovering = true;
    registry.setSending(key);
    registry.setError("");
    try {
      const reply = await startChatThread(repo, id, thread.session.model ?? "");
      if (reply.start === "failed") throw new Error(reply.errors?.[0]?.message ?? "start failed");
      await whenThreadOpen(entry);
      setEpoch((value) => value + 1);
      return true;
    } catch (cause) {
      entry.recovering = false;
      registry.setSending(null);
      registry.setError(errorMessage(cause));
      return false;
    }
  }

  async function send(who: symbol, override?: string) {
    const currentThread = entry.thread;
    // pendingCompact is the stashed resume. A second send must not take the live compact branch while it is armed.
    if (!currentThread || registry.sendingKey === key || registry.pendingCompact?.key === key) return;
    const text = override ?? entry.draft;
    const attachments = override === undefined ? entry.attachments.slice() : [];
    if (!text.trim() && attachments.length === 0) return;
    if (text.trim().startsWith("/") && attachments.length > 0) {
      registry.setError("Remove attachments or clear the slash command");
      return;
    }
    const sub = () => entry.subs.get(who);
    registry.setError("");
    // A first send and a resume replay the draft as a prompt. /compact must not take that path:
    // the command would reach the model, which is the bug this intercept exists to stop.
    const compactPlan = planChatSend(text, transcript.commands, false);
    const compact = compactPlan.dispatch.kind === "compact" ? compactPlan : null;
    if (currentThread.session.archived) {
      registry.setSending(key);
      let successorKey = key;
      let stashedCompact = false;
      let rebound = false;
      try {
        const successorId = await resumeChatThread(repo, id);
        successorKey = `${repo}:${successorId}`;
        const refresh = sub()?.onResumeRefresh;
        const rebind = sub()?.onRebind;
        // Checked before the list refresh: that refresh drops the ended row, and flushing it
        // re-renders with nothing selected. The user's selection has not moved.
        if (!sub()?.isFocused()) {
          registry.setSending(null);
          return;
        }
        if (compact?.dispatch.kind === "compact") {
          // Resume returns before the successor conversation exists. Stash the command; the
          // successor admits it once its process is alive. The slash row is seeded on that entry,
          // not painted here: rebind abandons this hook. sendingKey stays on the successor until
          // that admit finishes, so Send and Send now cannot admit a second compaction first.
          registry.moveDraft(key, successorKey, text);
          const seeded = applySendPlan(emptyTranscript(), text, compact);
          const dest = registry.entries.get(successorKey);
          if (dest) dest.seededTranscript = seeded.state;
          registry.pendingCompact = { key: successorKey, text, plan: compact, entryId: seeded.entryId };
          stashedCompact = true;
          registry.setSending(successorKey);
          await refresh?.();
          if (rebind) {
            rebind(successorKey);
            rebound = true;
          }
        } else {
          registry.moveDraft(key, successorKey, text);
          registry.pendingPrompt = { key: successorKey, text, attachments };
          registry.setSending(successorKey);
          await refresh?.();
          rebind?.(successorKey);
        }
      } catch (cause) {
        // A thrown refresh or rebind must not leave the stash armed for a later visit, or a seed a later mount would paint.
        if (stashedCompact && registry.pendingCompact?.key === successorKey) registry.pendingCompact = null;
        if (stashedCompact) {
          const dest = registry.entries.get(successorKey);
          if (dest) dest.seededTranscript = undefined;
        }
        // rebind did not return, so this thread is still on screen. Put the text back, including
        // attachments moveDraft moved. Do not re-arm the stash. The ordinary resume branch is untouched.
        if (stashedCompact && !rebound) registry.moveDraft(successorKey, key, text);
        registry.setSending(null);
        registry.setError(errorMessage(cause));
      }
      return;
    }
    if (currentThread.session.ended_at != null) {
      const reopened = await reopenExited();
      if (!reopened) return;
      if (compact?.dispatch.kind === "compact") {
        let paintedId = "";
        try {
          // Commit the row before the call so a same-tick refusal has its id. The updater does not run until React renders.
          flushSync(() => {
            updateTranscript((current) => {
              const added = applySendPlan(current, text, compact);
              paintedId = added.entryId;
              return added.state;
            });
          });
          try {
            await compactChatThread(repo, id, compact.dispatch.customInstructions);
          } catch (cause) {
            // A refusal must not leave a slash row for a command that did not run.
            const refusedId = paintedId;
            updateTranscript((current) => settleRefusedSend(current, refusedId, text, true));
            throw cause;
          }
          if (entry.draft === text) {
            entry.draft = "";
            registry.touch(entry);
          }
        } catch (cause) {
          registry.setSending(null);
          registry.setError(errorMessage(cause));
        } finally {
          if (registry.sendingKey === key) registry.setSending(null);
        }
      } else {
        registry.pendingPrompt = { key, text, attachments };
      }
      return;
    }
    if (currentThread.session.started_at == null) {
      registry.setSending(key);
      try {
        const started = await startChatThread(repo, id, currentThread.session.model ?? "");
        if (started.start === "failed") {
          registry.setSending(null);
          registry.setError(started.errors?.[0]?.message ?? "start failed");
          return;
        }
        await sub()?.onReload();
        if (!sub()?.isFocused()) {
          registry.setSending(null);
          return;
        }
        if (compact?.dispatch.kind === "compact") {
          // onReload does not set started_at. The chat-scope stream writes it onto the thread the
          // attach effect reads. Bump epoch only after that write, or the effect sees null and sets offline again.
          void whenThreadStarted(entry).then(() => {
            if (!alive.current || entry.thread?.session.started_at == null) return;
            setEpoch((value) => value + 1);
          });
          let paintedId = "";
          // Commit the row before the call so a same-tick refusal has its id. The updater does not run until React renders.
          flushSync(() => {
            updateTranscript((current) => {
              const added = applySendPlan(current, text, compact);
              paintedId = added.entryId;
              return added.state;
            });
          });
          try {
            await compactChatThread(repo, id, compact.dispatch.customInstructions);
          } catch (cause) {
            // A refusal must not leave a slash row for a command that did not run.
            const refusedId = paintedId;
            updateTranscript((current) => settleRefusedSend(current, refusedId, text, true));
            throw cause;
          }
          if (entry.draft === text) {
            entry.draft = "";
            registry.touch(entry);
          }
        } else {
          registry.pendingPrompt = { key, text, attachments };
          setEpoch((value) => value + 1);
        }
      } catch (cause) {
        registry.setSending(null);
        registry.setError(errorMessage(cause));
      } finally {
        if (compact && registry.sendingKey === key) registry.setSending(null);
      }
      return;
    }
    if (connection.state !== "ready") {
      registry.setError(
        connection.state === "failed" ? "Not connected to Ava, so nothing was sent. Reconnect, then send again." : "Still connecting to Ava. Send again in a moment.",
      );
      return;
    }
    const busy = activity.turnActive;
    const plan = planChatSend(text, transcript.commands, busy);
    const dispatch = plan.dispatch;
    if (dispatch.kind === "open-providers") {
      if (entry.draft === text) {
        entry.draft = "";
        registry.touch(entry);
      }
      setProvidersDialog({ tab: dispatch.tab, preselect: dispatch.args });
      return;
    }
    if (dispatch.kind === "hatch") {
      updateTranscript((current) => applySendPlan(current, text, plan).state);
      if (entry.draft === text) {
        entry.draft = "";
        registry.touch(entry);
      }
      return;
    }
    if (dispatch.kind === "compact") {
      registry.setSending(key);
      let paintedId = "";
      try {
        // Commit the row before the call so a same-tick refusal has its id. The updater does not run until React renders.
        flushSync(() => {
          updateTranscript((current) => {
            const added = applySendPlan(current, text, plan);
            paintedId = added.entryId;
            return added.state;
          });
        });
        await compactChatThread(repo, id, dispatch.customInstructions);
        if (entry.draft === text) {
          entry.draft = "";
          registry.touch(entry);
        }
      } catch (cause) {
        const refusedId = paintedId;
        updateTranscript((current) => settleRefusedSend(current, refusedId, text, true));
        registry.setError(errorMessage(cause));
      } finally {
        if (registry.sendingKey === key) registry.setSending(null);
      }
      return;
    }
    const carriesAttachments = dispatch.kind !== "get-tools" && dispatch.kind !== "mcp-list";
    registry.setSending(key);
    try {
      let wire = text;
      let images: ImageContent[] | undefined;
      let row: ReturnType<typeof draftToRowAttachments> | undefined;
      if (attachments.length > 0 && carriesAttachments) {
        const prepared = await prepareChatAttachments(threadAttachmentStore(repo, id), text, attachments);
        wire = prepared.message;
        images = prepared.images;
        row = draftToRowAttachments(prepared.copied);
      }
      const command = dispatch.kind === "get-tools" ? getStateCommand() : dispatch.kind === "mcp-list" ? promptCommand("/mcp list") : sendCommand(wire, busy, images);
      if (dispatch.kind === "mcp-list") mcpListWait.current = true;
      // The daemon's answer, not the busy guess, says whether this is a message: a placed send is a prompt row even if
      // a turn looked open when it left, and a queued one is no row at all.
      const placed = busy ? planChatSend(text, transcript.commands, false) : plan;
      await writeSend(wire, command, (current) => applySendPlan(current, text, placed, row), carriesAttachments ? attachments : [], plan);
      if (dispatch.kind === "get-tools") setToolsOpen(true);
    } catch (cause) {
      if (dispatch.kind === "mcp-list") mcpListWait.current = false;
      registry.setError(errorMessage(cause));
    } finally {
      if (registry.sendingKey === key) registry.setSending(null);
    }
  }

  async function sendNow(who: symbol) {
    void who;
    // The button lock is not enough: Send now does not consult it. A stashed resume must not admit twice.
    if (registry.sendingKey === key || registry.pendingCompact?.key === key) return;
    const text = entry.draft;
    const attachments = entry.attachments.slice();
    if (!text.trim() && attachments.length === 0) return;
    if (text.trim().startsWith("/") && attachments.length > 0) {
      registry.setError("Remove attachments or clear the slash command");
      return;
    }
    registry.setError("");
    const compactPlan = planChatSend(text, transcript.commands, true);
    if (compactPlan.dispatch.kind === "compact") {
      registry.setSending(key);
      let paintedId = "";
      try {
        // Commit the row before the call so a same-tick refusal has its id. The updater does not run until React renders.
        flushSync(() => {
          updateTranscript((current) => {
            const added = applySendPlan(current, text, compactPlan);
            paintedId = added.entryId;
            return added.state;
          });
        });
        await compactChatThread(repo, id, compactPlan.dispatch.customInstructions);
        if (entry.draft === text) {
          entry.draft = "";
          registry.touch(entry);
        }
      } catch (cause) {
        const refusedId = paintedId;
        updateTranscript((current) => settleRefusedSend(current, refusedId, text, true));
        registry.setError(errorMessage(cause));
      } finally {
        if (registry.sendingKey === key) registry.setSending(null);
      }
      return;
    }
    try {
      const prepared = attachments.length > 0 ? await prepareChatAttachments(threadAttachmentStore(repo, id), text, attachments) : null;
      const row = prepared ? draftToRowAttachments(prepared.copied) : undefined;
      // Abort can withdraw the queue inside the coalesce window, so no frame will say it is empty. Drop the lines here.
      // The cue is this abort's own: it is raised here and settled when the call answers, resolved or rejected.
      // Captured before the cue is raised: a fold while the abort is in flight empties the panel, and that is the list
      // a rejected abort must put back — read it after the call settles and the restore is a no-op exactly when needed.
      const held = transcriptRef.current.queued;
      queueCue.current.withdrawn = true;
      queueCue.current.settled = false;
      let aborted = false;
      try {
        await abortChatThread(repo, id);
        aborted = true;
      } catch {
        // The daemon refused the abort and withdrew nothing: the lines it holds are kept, not dropped.
      } finally {
        queueCue.current.settled = true;
      }
      updateTranscript((current) => {
        const cleared = withoutQueued(current);
        return aborted ? cleared : restoreAfterRejectedAbort(queueCue.current, cleared, held);
      });
      await writeSend(
        prepared?.message ?? text,
        sendNowCommand(prepared?.message ?? text, prepared?.images),
        (current) => {
          const state = appendOptimisticUser(current, text, "prompt", undefined, row);
          return { state, entryId: state.entries[state.entries.length - 1]?.id ?? "" };
        },
        attachments,
      );
    } catch (cause) {
      registry.setError(errorMessage(cause));
    }
  }

  /** True when the daemon stopped the turn; a refused abort says why and puts the queued lines back. */
  async function abortTurn(): Promise<boolean> {
    // The cue is this abort's own: raised here, and settled when the call answers — resolved or rejected.
    queueCue.current.withdrawn = true;
    queueCue.current.settled = false;
    // The lines this clear drops are kept: an abort that rejects withdraws nothing, and the server still holds them.
    const held = transcriptRef.current.queued;
    updateTranscript((current) => withoutQueued(appendOptimisticAbort(current)));
    try {
      await abortChatThread(repo, id);
      return true;
    } catch (cause) {
      registry.setError(String(cause));
      updateTranscript((current) => restoreAfterRejectedAbort(queueCue.current, current, held));
      return false;
    } finally {
      queueCue.current.settled = true;
    }
  }

  function abort() {
    void abortTurn();
  }

  async function recover() {
    const reopened = await reopenExited();
    if (!reopened) return;
    if (registry.sendingKey === key && registry.pendingPrompt?.key !== key) registry.setSending(null);
  }

  async function retryStalled() {
    if (!(await abortTurn())) return;
    try {
      await promptChatThread(repo, id, STALLED_RETRY_PROMPT, undefined, transcriptRef.current.sessionMeta.model);
    } catch (cause) {
      registry.setError(errorMessage(cause));
    }
  }

  const activity = chatActivity(observation, transcript);
  const processLive = observation?.state?.process.state === "alive";
  const inTerminal = processLive && observation?.transport === "pty";
  const terminalIo = useMemo(() => chatTerminalIo(repo, id), [repo, id]);
  const agentState = observation?.state?.agent?.state;
  const turnRetry = useTurnRetry(repo, id, observation, connection.state === "ready" && !thread.session.archived && thread.session.ended_at == null && !activity.turnActive);
  useEffect(() => {
    registry.observeTurn(thread, observation);
  }, [registry, thread, observation]);
  const sendNowEnabled =
    connection.state === "ready" &&
    activity.status === "running" &&
    agentState !== "waiting_for_input" &&
    agentState !== "waiting_for_approval" &&
    (entry.draft.trim().length > 0 || entry.attachments.length > 0);

  useEffect(() => {
    const pushed = `${key}:${autoCompaction}`;
    compactionPushed.current = pushed;
  }, [autoCompaction, key]);

  const stageIncoming = (accepted: DraftAttachment[]) => {
    if (accepted.length === 0) return;
    entry.attachments = [...entry.attachments, ...accepted];
    registry.touch(entry);
  };

  const stagePaths = async (paths: string[]) => {
    const incoming = paths.filter((path) => path.length > 0 && !isHttpUrl(path));
    if (incoming.length === 0) return;
    const staged = [...entry.attachments];
    const accepted: DraftAttachment[] = [];
    for (const path of incoming) {
      try {
        const stat = await ipc.chatFileStat(path);
        const kind = classifyAttachment({ name: stat.name });
        const verdict = canStage(staged, [{ name: stat.name, mimeType: kind === "image" ? "image/png" : "application/octet-stream", bytes: stat.bytes }])[0];
        if (!verdict || verdict.ok === false) {
          toast.error(verdict && verdict.ok === false ? verdict.reason : `${stat.name} — could not attach`);
          continue;
        }
        const item: DraftAttachment = {
          id: nextAttachmentId(),
          kind,
          name: stat.name,
          mimeType: kind === "image" ? "image/png" : "application/octet-stream",
          bytes: stat.bytes,
          sourcePath: path,
        };
        accepted.push(item);
        staged.push(item);
      } catch (error) {
        toast.error(String(error));
      }
    }
    stageIncoming(accepted);
  };

  const stageBlobs = (files: File[]) => {
    const staged = [...entry.attachments];
    const accepted: DraftAttachment[] = [];
    for (const file of files) {
      if (isHttpUrl(file.name)) continue;
      const kind = classifyAttachment({ mimeType: file.type, name: file.name });
      const mimeType = file.type || (kind === "image" ? "image/png" : "application/octet-stream");
      const verdict = canStage(staged, [{ name: file.name, mimeType, bytes: file.size }])[0];
      if (!verdict || verdict.ok === false) {
        toast.error(verdict && verdict.ok === false ? verdict.reason : `${file.name} — could not attach`);
        continue;
      }
      const item: DraftAttachment = {
        id: nextAttachmentId(),
        kind,
        name: file.name,
        mimeType,
        bytes: file.size,
        previewUrl: URL.createObjectURL(file),
      };
      accepted.push(item);
      staged.push(item);
    }
    stageIncoming(accepted);
  };

  entry.api = {
    send: (who, override) => {
      void send(who, override);
    },
    sendNow: (who) => {
      void sendNow(who);
    },
    abort,
    retryStalled: () => {
      void retryStalled();
    },
    removeQueued: (submissionId) => {
      void removeQueuedAndRestore(
        () => {
          const line = transcriptRef.current.queued.find((item) => item.id === submissionId);
          if (!line) return undefined;
          updateTranscript((current) => dropQueuedLine(current, submissionId).state);
          return line;
        },
        () => removeQueuedMessage(repo, id, submissionId),
        (line) => updateTranscript((current) => restoreQueuedLine(current, line)),
      );
    },
    recover: () => {
      void recover();
    },
    reconnect: () => setEpoch((value) => value + 1),
    setDraft: (value) => {
      entry.draft = value;
      registry.touch(entry);
    },
    stagePaths: (paths) => {
      void stagePaths(paths);
    },
    stageBlobs: (files) => {
      stageBlobs(files);
    },
    removeAttachment: (attachmentId) => {
      const removed = entry.attachments.find((item) => item.id === attachmentId);
      if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl);
      entry.attachments = entry.attachments.filter((item) => item.id !== attachmentId);
      registry.touch(entry);
    },
    clearComposer: () => {
      revokeDraftPreviewUrls(entry.attachments);
      entry.draft = "";
      entry.attachments = [];
      registry.touch(entry);
    },
    setProvidersDialog,
    setToolsOpen,
    setMcpDialog,
    applyControls: (controls) => updateTranscript((current) => applySessionControls(current, controls)),
  };

  const view: ChatThreadSnapshot = {
    transcript,
    observation,
    connection,
    activity,
    draft: entry.draft,
    attachments: entry.attachments,
    sending: registry.sendingKey === key,
    error: registry.error,
    processLive,
    inTerminal,
    terminalIo,
    statusKind: activity.kind,
    modelLabel: transcript.sessionMeta.model || thread.session.model || "Model",
    blocked: registry.error === "cannot continue",
    disconnected: connection.state === "failed" && !inTerminal ? connection.detail : null,
    sendNowEnabled,
    turnRetry,
    providersDialog,
    toolsOpen,
    mcpDialog,
  };

  useLayoutEffect(() => {
    entry.snapshot = {
      ...view,
      draft: entry.draft,
      sending: registry.sendingKey === key,
      error: registry.error,
    };
    for (const listener of entry.listeners) listener();
  });

  return (
    <>
      {providersDialog ? (
        <ProviderSetupDialog
          mode="manual"
          initialTab={providersDialog.tab}
          preselect={providersDialog.preselect}
          repo={repo}
          current={transcript.sessionMeta.model}
          onPick={(model) => {
            setProvidersDialog(null);
            void setChatModel(repo, id, model).then(
              (controls) => updateTranscript((current) => applySessionControls(current, controls)),
              (cause: unknown) => registry.setError(errorMessage(cause)),
            );
          }}
          onClose={() => setProvidersDialog(null)}
        />
      ) : null}
      {toolsOpen ? <ChatToolsDialog tools={transcript.sessionMeta.dumpTools ?? []} onClose={() => setToolsOpen(false)} /> : null}
      {mcpDialog ? (
        <ChatMcpDialog
          rows={mcpDialog.rows}
          empty={mcpDialog.empty}
          onPrompt={(message) => {
            setMcpDialog(null);
            const who = entry.subs.keys().next().value;
            if (who) void send(who, message);
          }}
          onClose={() => setMcpDialog(null)}
        />
      ) : null}
    </>
  );
}
