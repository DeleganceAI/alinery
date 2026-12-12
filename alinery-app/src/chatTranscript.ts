/**
 * The chat transcript the panes render, folded from the daemon's transcript frames (`applyVinculumTranscript`)
 * and journal pages (`applyFilePage`). Journal rows live on `entries`; `messages` stays the hydrate snapshot.
 */

import { parseFileTrailers, type UserRowAttachment } from "./chat/attachments";
import { parseSlash } from "./chat/commands";
import { explodeAssistantParts, resolveToolCallStatuses } from "./chat/journal";
import { ACTOR, type ChatCommand, type ChatEntry, type QueuedLine } from "./chat/types";
import type { ChatMessage, ChatPart } from "./types";

export type { ChatCommand } from "./chat/types";

export type PendingUi = {
  id: string;
  method?: string;
  widgetKey?: string;
  url?: string;
  launchUrl?: string;
  title?: string;
  placeholder?: string;
  instructions?: string;
  options?: string[];
  optionDetails?: { description?: string }[];
};

export type DumpTool = { name: string; description?: string; parameters?: unknown; examples?: unknown };

export type ChatModelOption = { provider: string; id: string; label?: string };

export type ChatLoginProvider = {
  id: string;
  name: string;
  available: boolean;
  authenticated: boolean;
};

export type SessionChatMeta = {
  model?: string;
  thinking?: string;
  /** The levels the current model offers, `off` first; `[]` when it offers none. Absent until a model is known. */
  thinkingLevels?: string[];
  contextUsage?: { tokens: number; contextWindow: number; percent?: number };
  autoCompactionEnabled?: boolean;
  dumpTools?: DumpTool[];
  models?: ChatModelOption[];
  loginProviders?: ChatLoginProvider[];
  queuedMessageCount?: number;
};

export type ChatTranscriptState = {
  ready: boolean;
  messages: ChatMessage[];
  commands: ChatCommand[];
  pendingUi: PendingUi[];
  /** Latest harness/error line for callers that still read a single notice. */
  notice: string | null;
  entries: ChatEntry[];
  sessionMeta: SessionChatMeta;
  turn: number;
  /** Vinculum said a turn is open: set by `turn_start`, cleared by `turn_end`. Never guessed. */
  turnOpen: boolean;
  /**
   * We sent something that should start a turn and Vinculum has not answered yet. Send routing needs
   * this because `turn_start` trails the write, but it is deliberately NOT `turnOpen`: keeping
   * them apart is what lets `turn_start` still emit its marker, and what lets a refusal clear
   * the guess without inventing a `turn_end` Vinculum never sent.
   */
  pendingTurn: boolean;
  entrySeq: number;
  /**
   * Index of the seam: entries below it came from the journal, entries at or above it from the
   * live stream. Streaming updates only ever rewrite the tail, so a large loaded history costs
   * nothing per token.
   */
  liveStart: number;
  /**
   * Byte offset of the oldest journal row currently loaded, or null when nothing has been read
   * from disk. Zero means the whole conversation is loaded — there is nothing older to page in.
   */
  fileStart: number | null;
  /**
   * What the Queued panel shows, in delivery order (next first): the inputs the daemon holds and has not delivered,
   * plus the lines this client just sent that no frame has confirmed yet. It is the one home of the count.
   */
  queued: QueuedPanelLine[];
};

/** One line of the Queued panel. `origin` says who knows it — the server's own item, or this client's send not yet
 *  confirmed — and `stale` marks a pending line a frame did not mention, which is not removed until a second frame
 *  agrees (a frame's read can pre-date the send's commit). */
export type QueuedPanelLine = QueuedLine & { origin: "server" | "pending"; stale: boolean };

export function emptyTranscript(): ChatTranscriptState {
  return {
    ready: false,
    messages: [],
    commands: [],
    pendingUi: [],
    notice: null,
    entries: [],
    sessionMeta: {},
    turn: 0,
    turnOpen: false,
    pendingTurn: false,
    entrySeq: 0,
    liveStart: 0,
    fileStart: null,
    queued: [],
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function mapPart(raw: unknown): ChatPart | null {
  const part = asRecord(raw);
  if (!part || typeof part.type !== "string") return null;
  if (part.type === "thinking") {
    return { type: "thinking", thinking: typeof part.thinking === "string" ? part.thinking : "" };
  }
  if (part.type === "redactedThinking") return { type: "redactedThinking" };
  if (part.type === "text") {
    return { type: "text", text: typeof part.text === "string" ? part.text : "" };
  }
  if (part.type === "toolCall" || part.type === "tool_call") {
    return {
      type: "toolCall",
      name: typeof part.name === "string" ? part.name : undefined,
      id: typeof part.id === "string" ? part.id : undefined,
      args: part.arguments ?? part.args,
    };
  }
  if (part.type === "toolResult" || part.type === "tool_result") {
    const body = typeof part.text === "string" ? part.text : typeof part.content === "string" ? part.content : undefined;
    return { type: "toolResult", body };
  }
  if (part.type === "image") {
    return {
      type: "image",
      mimeType: typeof part.mimeType === "string" ? part.mimeType : "image/png",
      ...(typeof part.data === "string" ? { data: part.data } : {}),
      ...(typeof part.name === "string" && part.name.length > 0 ? { name: part.name } : {}),
    };
  }
  return null;
}

function mapContent(raw: unknown): ChatPart[] {
  return Array.isArray(raw) ? raw.flatMap((value) => mapPart(value) ?? []) : [];
}

function toolResultEntry(message: ChatMessage) {
  return {
    actor: ACTOR.agent,
    type: "tool_result" as const,
    tool: message.toolName ?? "tool",
    text: message.content.map((part) => (part.type === "text" ? part.text : "")).join(""),
    status: message.isError ? ("error" as const) : message.streaming ? ("running" as const) : ("ok" as const),
    ...(message.toolCallId ? { toolCallId: message.toolCallId } : {}),
  };
}

export function mapHydratedMessage(raw: unknown, rowId?: string): ChatMessage | null {
  const message = asRecord(raw);
  if (!message) return null;
  const role =
    message.role === "user" || message.role === "assistant" ? message.role : message.role === "toolResult" ? "toolResult" : message.role === "compaction" ? "compaction" : null;
  if (!role) return null;
  const mapped: ChatMessage = {
    role,
    content: mapContent(message.content),
    ...(role === "compaction" && typeof message.compactionReason === "string" ? { compactionReason: message.compactionReason } : {}),
  };
  if (typeof message.stopReason === "string") mapped.stopReason = message.stopReason;
  if (role === "assistant" && mapped.stopReason === "error" && typeof message.errorMessage === "string" && message.errorMessage.trim()) {
    mapped.turnError = { reason: message.errorMessage };
  }
  if (typeof message.customType === "string") mapped.customType = message.customType;
  if (rowId) mapped.rowId = rowId;
  if (typeof message.timestamp === "number") mapped.timestamp = message.timestamp;
  if (typeof message.toolName === "string") mapped.toolName = message.toolName;
  if (typeof message.toolCallId === "string") mapped.toolCallId = message.toolCallId;
  if (message.isError === true) mapped.isError = true;
  return mapped;
}

function allocId(state: ChatTranscriptState): { id: string; entrySeq: number } {
  const entrySeq = state.entrySeq + 1;
  return { id: `e${entrySeq}`, entrySeq };
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

function appendEntry(state: ChatTranscriptState, entry: DistributiveOmit<ChatEntry, "id"> & { id?: string }): ChatTranscriptState {
  const { id, entrySeq } = entry.id ? { id: entry.id, entrySeq: state.entrySeq } : allocId(state);
  const row = { ...entry, id } as ChatEntry;
  const notice = row.type === "harness" || row.type === "error" ? row.text : state.notice;
  return { ...state, entrySeq, entries: [...state.entries, row], notice };
}

/**
 * A prompt's image parts as transcript chips. The pane shows the bytes when the part carried them (a live
 * message) and otherwise reads the named copy back from the daemon, so history costs the wire nothing.
 * `named` is the row's own image chips, in order: a live part carries the bytes but not always the name the
 * copy went under, and the row already knows it.
 */
function imageRowAttachments(content: ChatMessage["content"], named: UserRowAttachment[] = []): UserRowAttachment[] {
  let index = -1;
  return content.flatMap((part) => {
    if (part.type !== "image") return [];
    index += 1;
    const chip: UserRowAttachment = { kind: "image", name: part.name ?? named[index]?.name ?? "", mimeType: part.mimeType };
    if (part.data) chip.src = `data:${part.mimeType};base64,${part.data}`;
    return [chip];
  });
}

function hydrateEntries(messages: ChatMessage[]): { entries: ChatEntry[]; entrySeq: number } {
  let entrySeq = 0;
  const entries: ChatEntry[] = [];
  // A message read from the journal keys its entries off the Vinculum row id, so paging older history
  // in leaves every already-mounted row's key untouched. Positional `e1..eN` ids would renumber
  // the whole list on each prepend and remount the pane.
  const allocFor = (message: ChatMessage) => {
    const rowId = message.rowId;
    if (rowId) return (key?: string) => (key === undefined ? `f:${rowId}` : `f:${rowId}:${key}`);
    return () => {
      entrySeq += 1;
      return `e${entrySeq}`;
    };
  };
  for (const message of messages) {
    const alloc = allocFor(message);
    if (message.role === "user") {
      const joined = message.content
        .filter((part) => part.type === "text")
        .map((part) => (part.type === "text" ? part.text : ""))
        .join("");
      const parsed = parseFileTrailers(joined);
      const attachments: UserRowAttachment[] = [...imageRowAttachments(message.content), ...parsed.files.map((file) => ({ kind: "file" as const, name: file.name }))];
      entries.push({
        id: alloc(),
        at: message.at,
        actor: ACTOR.you,
        type: "prompt",
        text: parsed.caption,
        ...(message.nudgeDeliveryId ? { nudgeDeliveryId: message.nudgeDeliveryId } : {}),
        ...(attachments.length > 0 ? { attachments } : {}),
      });
      continue;
    }
    // Tool output used to vanish here: the loop only branched on user and assistant, so every
    // toolResult message fell through with no entry pushed. They are the bulk of a real journal.
    if (message.role === "toolResult") {
      entries.push({ id: alloc(), at: message.at, ...toolResultEntry(message) });
      continue;
    }
    // A compaction summary is one row. It is not a prompt: no trailer parse, no attachment chips, no "you".
    if (message.role === "compaction") {
      const text = message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
      entries.push({ id: alloc(), at: message.at, actor: ACTOR.vinculum, type: "compaction", text, ...(message.compactionReason ? { reason: message.compactionReason } : {}) });
      continue;
    }
    if (message.role === "assistant") {
      const keys: Record<string, string> = {};
      const exploded = explodeAssistantParts(
        message.content,
        (key) => {
          if (!keys[key]) keys[key] = alloc(key);
          return keys[key];
        },
        message.at,
        message.stopReason === "aborted",
      );
      entries.push(...exploded);
      if (message.turnError) {
        entries.push({ id: alloc("error"), type: "error", actor: ACTOR.agent, text: message.turnError.reason, at: message.at, failedEntryId: message.turnError.failedEntryId });
      }
    }
  }
  return { entries: resolveToolCallStatuses(entries), entrySeq };
}

/**
 * Fold one page of the on-disk journal into the transcript.
 *
 * The seam: the journal owns everything up to the byte offset read at attach, the RPC stream owns
 * everything after it. Live entries are identified by their ids never starting with `f:`, so they
 * survive a page landing and always sort after the file content.
 */
export type VinculumMessage = {
  id?: string;
  role: string;
  /** Older replies were a single string. A part list wins when it is present. */
  text?: string;
  content?: unknown;
  streaming?: boolean;
  toolName?: string;
  toolCallId?: string;
  isError?: boolean;
  turnError?: string;
  nudgeDeliveryId?: string;
  runningToolIds?: string[];
  /** Present when this item is a compaction summary. */
  compactionReason?: string;
  /** When the message was complete, ms since the epoch. */
  at?: number;
};

/** Model and thinking level for the next turn, and the context it carries. Empty `thinking_levels` means no menu. */
export type SessionControls = {
  model: string;
  thinking: string;
  thinking_levels: string[];
  context_tokens?: number;
  /** 0 when the model's limit is unknown. */
  context_window?: number;
};

/** A live transcript fold. `queued` is present exactly when the frame carried the queue: absent means "unchanged". */
export type VinculumTranscript = {
  messages: VinculumMessage[];
  queued?: QueuedLine[];
  /** First frame of a watch, including the first after a reconnect. The queue it carries — or its absence — is ground truth. */
  queueAuthoritative?: boolean;
} & Partial<SessionControls>;

export const NEXT_TURN_MODEL_TITLE = "This turn keeps the model it started with. The next message uses the new one.";
export const NEXT_TURN_THINKING_TITLE = "This turn keeps the thinking level it started with. The next message uses the new one.";

function vinculumChatMessage(message: VinculumMessage, index: number): ChatMessage | null {
  const raw = message.content !== undefined ? message : { ...message, content: [{ type: "text", text: message.text ?? "" }] };
  const mapped = mapHydratedMessage(raw, message.id && message.id.length > 0 ? message.id : `v${index}`);
  if (!mapped) return null;
  if (mapped.role === "user" && message.nudgeDeliveryId) mapped.nudgeDeliveryId = message.nudgeDeliveryId;
  if (mapped.role === "assistant" && message.turnError) mapped.turnError = { reason: message.turnError, failedEntryId: message.id };
  if (message.streaming && mapped.role === "toolResult") mapped.streaming = true;
  if (message.at) mapped.at = message.at;
  const running = new Set(message.runningToolIds ?? []);
  mapped.content = mapped.content.map((part) => {
    if (part.type === "toolCall") {
      const toolPhase = part.id && running.has(part.id) ? "tool_round" : message.streaming ? "generating" : "unconfirmed";
      return { ...part, toolPhase };
    }
    if (message.streaming && (part.type === "thinking" || part.type === "text")) return { ...part, streaming: true };
    return part;
  });
  return mapped;
}

/** The reply's model and thinking level. A poll is the source of truth and replaces whatever a set just wrote. */
export function applySessionControls(state: ChatTranscriptState, controls: Partial<SessionControls>): ChatTranscriptState {
  const sessionMeta: SessionChatMeta = { ...state.sessionMeta };
  if (controls.model) sessionMeta.model = controls.model;
  if (typeof controls.thinking === "string") {
    if (controls.thinking) sessionMeta.thinking = controls.thinking;
    else delete sessionMeta.thinking;
  }
  if (Array.isArray(controls.thinking_levels)) sessionMeta.thinkingLevels = controls.thinking_levels;
  // Both 0 is the proto default from a daemon that does not report it, not an empty context.
  if (controls.context_tokens || controls.context_window) {
    sessionMeta.contextUsage = { tokens: controls.context_tokens ?? 0, contextWindow: controls.context_window ?? 0 };
  }
  return { ...state, sessionMeta };
}

/** A fold that knows more than the frame. `ended` is a session that has ended; `withdrawn` is an abort or Send now whose empty queue may never be emitted. */
export type QueueFoldCue = { ended?: boolean; withdrawn?: boolean };

/** The cue one abort raises, and where it stands. `settled` is the abort call's own answer: it is set resolved or rejected. */
export type QueueAbortCue = { ended: boolean; withdrawn: boolean; settled: boolean };

/**
 * A fold's share of the cue, and the cue it leaves behind. A withdrawal covers the frames in flight at the abort and the
 * first fold after the abort call settles — the coalesce window can hide the frame that says the queue emptied, and a
 * frame of the old queue can arrive after the call did — and that fold consumes it. Clearing the cue when the call
 * returns instead leaves that frame uncovered; leaving it set is the latch that empties a later send's line.
 */
export function consumeQueueCue(cue: QueueAbortCue): QueueFoldCue {
  const fold: QueueFoldCue = cue.withdrawn ? { ended: cue.ended, withdrawn: true } : { ended: cue.ended };
  if (cue.withdrawn && cue.settled) cue.withdrawn = false;
  return fold;
}

/** Drop every panel line. An ended session's queue is empty, and so is a queue an abort or Send now just withdrew. */
export function withoutQueued(state: ChatTranscriptState): ChatTranscriptState {
  if (state.queued.length === 0 && (state.sessionMeta.queuedMessageCount ?? 0) === 0) return state;
  return { ...state, queued: [], sessionMeta: { ...state.sessionMeta, queuedMessageCount: 0 } };
}

/** Replace the pane with the daemon transcript. Row ids are the entry id plus the part key, so a growing partial does not remount earlier rows. */
export function applyVinculumTranscript(reply: VinculumMessage[] | VinculumTranscript, previous?: ChatTranscriptState, cue?: QueueFoldCue): ChatTranscriptState {
  const transcript = Array.isArray(reply) ? { messages: reply } : reply;
  const messages = transcript.messages ?? [];
  const page = {
    start: 0,
    messages: messages.flatMap((message, index) => {
      const mapped = vinculumChatMessage(message, index);
      return mapped ? [mapped] : [];
    }),
  };
  const state = { ...applyFilePage(emptyTranscript(), page, "initial"), ready: true, fileStart: 0 };
  const base = Array.isArray(reply) ? state : applySessionControls(state, transcript);
  // The delivery race: the send answered `queued`, and this same fold appended the user message the line became. A
  // genuine append adds one or more messages at the end of what the client held: a fold that is shorter than what the
  // client held, or that changes more than the end, is a replay, and the message another window's line became is never
  // this client's to remove. Everything the client held except its last entry must be unchanged at the same indices —
  // the held last entry is the streaming partial that may settle in this very frame (a real turn boundary coalesces
  // both into one), so it is the one entry allowed to differ. The append is not always one message: a coalesced frame
  // can carry the placed message and the reply it started together, and because the daemon sends the queue only when
  // it changes, that one fold is the last frame the line will ever see — an unrecognised placement would leave a stale
  // line no later frame drops. So the trailing user messages the append added are all delivery candidates; the
  // content-gated match below is what actually identifies the line, so a loose guess cannot drop a line one of these
  // messages did not become.
  const held = previous?.messages ?? [];
  const appended =
    previous !== undefined &&
    page.messages.length >= held.length &&
    held.slice(0, -1).every((message, index) => messageSignature(page.messages[index]) === messageSignature(message))
      ? page.messages.slice(held.length)
      : undefined;
  const delivered = appended?.flatMap((message) => (message.role === "user" ? [deliveryOf(message)] : []));
  const carried = Array.isArray(reply) ? undefined : transcript.queued;
  const authoritative = (!Array.isArray(reply) && transcript.queueAuthoritative === true) || cue?.ended === true;
  // An ended session has no queue. A withdrawal whose frame carries no queue is the same fact about the server's lines:
  // the coalesced read may never say the queue emptied, so the fold says it for them. A line this client made after the
  // abort is not the abort's to remove — the ordinary stale-then-drop rule owns it — so the cue never touches one.
  const withdrew = cue?.withdrawn === true && carried === undefined;
  const prior = withdrew ? (previous?.queued ?? []).filter((line) => line.origin !== "server") : (previous?.queued ?? []);
  const queued = reconcileQueued(prior, cue?.ended === true ? [] : carried, delivered, authoritative);
  return { ...base, queued, sessionMeta: { ...base.sessionMeta, queuedMessageCount: queued.length } };
}

/** Each user message a fold appended at the end of what the client held: the queued line one of them became is gone in that fold. */
export type DeliveredMessage = { text: string; images: string[] };

/** What a message says, for the append test: its parts, not the row id the fold gives it. */
function messageSignature(message: ChatMessage | undefined): string {
  if (!message) return "";
  return JSON.stringify([
    message.role,
    message.content.map((part) => {
      if (part.type === "text") return ["text", part.text];
      if (part.type === "thinking") return ["thinking", part.thinking];
      if (part.type === "image") return ["image", part.name ?? "", part.mimeType];
      if (part.type === "toolCall") return ["toolCall", part.id ?? "", part.name ?? ""];
      return [part.type];
    }),
  ]);
}

/** The words and image names a user message carries. */
function deliveryOf(message: ChatMessage): DeliveredMessage {
  const text: string[] = [];
  const images: string[] = [];
  for (const part of message.content) {
    if (part.type === "text") text.push(part.text);
    else if (part.type === "image") images.push(part.name ?? "");
  }
  return { text: text.join("\n"), images };
}

/**
 * Whether the appended user message is the one this line became: the same image names and the same words. A placed
 * message carries no submission id, so the words are all that is left to match on. A send's own file trailers follow the
 * words in the message, and a line built from the prepared message carries them too — the chat thread's line is built
 * from the prepared message — so both sides are compared as captions, trailers stripped. Left raw on either side, a
 * file attachment's line could never match and would stay in the panel after its message was placed.
 */
function isDeliveryOf(line: QueuedPanelLine, delivered: DeliveredMessage): boolean {
  const names = line.images.map((image) => image.name);
  return (
    names.length === delivered.images.length &&
    names.every((name, index) => name === delivered.images[index]) &&
    parseFileTrailers(delivered.text).caption.trim() === parseFileTrailers(line.text).caption.trim()
  );
}

/**
 * The panel's rule, applied on every fold and matching by `id` only — never by words, so two identical sentences stay
 * two lines. `queued` is the frame's queue; `undefined` means the frame carried none and the lines are untouched, unless
 * the frame is authoritative (the first of a watch, or the first after a reconnect), in which case absence is empty.
 *  - an id the queue holds is updated in place and is the server's line again (delivery has not happened yet);
 *  - an id the queue omits is gone when the server made it (delivered or withdrawn — the thread shows which), and when
 *    this client's own line was already `stale`;
 *  - the trailing user messages the fold appended are the delivery candidates: each one removes the line it became
 *    at once (the delivery race) and is then consumed, so no candidate takes a second line and no other line with it;
 *  - an authoritative frame drops the server lines it omits (the ghosts of a queue that is gone) but still only marks a
 *    line this client made `stale` — a read that lands before the send's commit cannot make the line blink, and the
 *    ordinary stale-then-drop rule owns it from there;
 *  - otherwise a pending line only turns `stale`, so a frame read before the send's commit cannot make it blink.
 */
export function reconcileQueued(
  lines: readonly QueuedPanelLine[],
  queued: QueuedLine[] | undefined,
  delivered?: readonly DeliveredMessage[],
  authoritative = false,
): QueuedPanelLine[] {
  if (queued === undefined) return authoritative ? reconcileQueued(lines, [], delivered, false) : [...lines];
  const held = new Set(queued.map((item) => item.id));
  const next: QueuedPanelLine[] = queued.map((item) => ({ ...item, origin: "server", stale: false }));
  // A candidate is spent by the line it matched, so a fold's own words can never take a second line.
  const unmatched = delivered ? [...delivered] : [];
  for (const line of lines) {
    if (held.has(line.id) || line.origin === "server" || line.stale) continue;
    const delivery = unmatched.findIndex((message) => isDeliveryOf(line, message));
    if (delivery >= 0) {
      unmatched.splice(delivery, 1);
      continue;
    }
    next.push({ ...line, stale: true });
  }
  return next;
}

export function applyFilePage(state: ChatTranscriptState, page: { start: number; messages: ChatMessage[] }, position: "initial" | "older"): ChatTranscriptState {
  const messages = position === "older" ? [...page.messages, ...state.messages] : page.messages;
  // Only journal rows carry a Vinculum row id. Messages the stream added since attach already have their
  // live entries below, so hydrating them again would show each one twice.
  const hydrated = hydrateEntries(position === "older" ? messages.filter((message) => message.rowId !== undefined) : messages);
  const live = state.entries.filter((entry) => !entry.id.startsWith("f:"));
  return {
    ...state,
    messages,
    entries: resolveToolCallStatuses([...hydrated.entries, ...live]),
    entrySeq: Math.max(state.entrySeq, hydrated.entrySeq),
    liveStart: hydrated.entries.length,
    fileStart: page.start,
  };
}

export type OptimisticKind = "prompt" | "follow_up" | "slash";

export function appendOptimisticUser(
  state: ChatTranscriptState,
  text: string,
  kind: OptimisticKind = "prompt",
  slash?: { name: string; args?: string },
  attachments?: UserRowAttachment[],
): ChatTranscriptState {
  const messages: ChatMessage[] = [...state.messages, { role: "user", content: [{ type: "text", text }] }];
  if (kind === "slash" && slash) {
    return appendEntry({ ...state, messages }, { actor: ACTOR.you, type: "slash", name: slash.name, args: slash.args, at: Date.now() });
  }
  return appendEntry(
    { ...state, messages },
    {
      actor: ACTOR.you,
      type: kind === "follow_up" ? "follow_up" : "prompt",
      text,
      at: Date.now(),
      ...(attachments ? { attachments } : {}),
    },
  );
}

/** The optimistic copy of a send in `messages`. A message with a `rowId` is Vinculum's own, so one with the same words stays. */
function dropOptimisticMessage(messages: ChatMessage[], text: string): ChatMessage[] {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message?.role !== "user" || message.rowId !== undefined) continue;
    const part = message.content.find((item) => item.type === "text");
    if (part?.type === "text" && part.text === text) return [...messages.slice(0, i), ...messages.slice(i + 1)];
  }
  return messages;
}

type SendRow = Extract<ChatEntry, { type: "prompt" | "follow_up" | "slash" }>;

/** Whether `row` is still the row that sending `text` added. */
function isSendOf(row: ChatEntry, text: string): row is SendRow {
  if (row.type === "slash") {
    const parsed = parseSlash(text);
    return row.actor.kind === "user" && parsed?.name === row.name && parsed.args === (row.args ?? "");
  }
  return (row.type === "prompt" || row.type === "follow_up") && row.text === text && !row.failed;
}

/**
 * Vinculum refused a send the daemon had already acked. `restore` means the composer takes the text back,
 * so the row goes. Otherwise the row stays as "not sent" (a prompt, so a queue trim cannot delete it),
 * rewritten in place, or appended when the refusal beat the write's ack and there is no row yet.
 * `entryId` names the row at send time, but ids restart at every rebuild and may by now belong to an
 * unrelated row, so it counts only while it is still this send's.
 */
export function settleRefusedSend(state: ChatTranscriptState, entryId: string | null, text: string, restore: boolean): ChatTranscriptState {
  const index = entryId === null ? -1 : state.entries.findIndex((row) => row.id === entryId);
  const found = state.entries[index];
  const own = found !== undefined && isSendOf(found, text) ? found : undefined;
  const settled = { ...state, pendingTurn: false };
  if (restore) return own ? { ...settled, entries: state.entries.filter((_, i) => i !== index), messages: dropOptimisticMessage(state.messages, text) } : settled;
  if (!own) return appendEntry(settled, { actor: ACTOR.you, type: "prompt", text, failed: true, at: Date.now() });
  const entries = state.entries.slice();
  entries[index] = own.type === "slash" ? { id: own.id, at: own.at, actor: own.actor, type: "prompt", text, failed: true } : { ...own, type: "prompt", failed: true };
  return { ...settled, entries, messages: dropOptimisticMessage(state.messages, text) };
}

export function appendOptimisticAbort(state: ChatTranscriptState, text = "Stopped the running turn."): ChatTranscriptState {
  return appendEntry(state, { actor: ACTOR.you, type: "abort", text, at: Date.now() });
}

export function appendHarnessNotice(state: ChatTranscriptState, event: string, text: string): ChatTranscriptState {
  return appendEntry(state, { actor: ACTOR.vinculum, type: "harness", event, text, at: Date.now() });
}

export function needsUiReply(method?: string): boolean {
  return method === "select" || method === "confirm" || method === "input" || method === "editor" || method === "open_url";
}
