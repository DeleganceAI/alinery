/**
 * Product mapper for Vinculum RPC stdout.
 * Rules from docs/research/vinculum-rpc-probe.md: replace sibling snapshots, do not flatten,
 * do not append text_end, do not treat stopReason "stop" as turn-complete.
 * Journal rows live on `entries`; `messages` stays the hydrate/upsert snapshot.
 */

import { parseFileTrailers, type UserRowAttachment } from "./chat/attachments";
import { parseSlash } from "./chat/commands";
import { explodeAssistantParts, resolveToolCallStatuses } from "./chat/journal";
import { ACTOR, type ChatCommand, type ChatEntry, type CommandSource, type QueuedLine, type SubagentStatus, subagent } from "./chat/types";
import type { ChatMessage, ChatPart } from "./types";
import { transportLimitMessage } from "./vinculumRpc";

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

type AssistantStreamKind = "thinking" | "text" | "toolCall";
type AssistantActivity = Readonly<Partial<Record<number, AssistantStreamKind>>>;

export type ChatTranscriptState = {
  ready: boolean;
  protocolVersion: number | null;
  messages: ChatMessage[];
  commands: ChatCommand[];
  pendingUi: PendingUi[];
  /** Requests already answered here. A reattach replays the turn's lines, and an answered request
   *  coming back as a live card cannot be answered again (Vinculum has settled it). Carried across a
   *  journal rebuild with `carryOver`. */
  answeredUi: string[];
  /** Distinct event types nothing handles. */
  unknownTypes: string[];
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
  liveAssistantKeys: Record<string, string>;
  assistantActivity: AssistantActivity;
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
    protocolVersion: null,
    messages: [],
    commands: [],
    pendingUi: [],
    answeredUi: [],
    unknownTypes: [],
    notice: null,
    entries: [],
    sessionMeta: {},
    turn: 0,
    turnOpen: false,
    pendingTurn: false,
    liveAssistantKeys: {},
    assistantActivity: {},
    entrySeq: 0,
    liveStart: 0,
    fileStart: null,
    queued: [],
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function streamKind(type: unknown): AssistantStreamKind | undefined {
  if (type === "thinking" || type === "text") return type;
  if (type === "toolCall" || type === "tool_call") return "toolCall";
  return undefined;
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
  if (streamKind(part.type) === "toolCall") {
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

function mapContent(raw: unknown, activity?: AssistantActivity): ChatPart[] {
  if (!Array.isArray(raw)) return [];
  const content: ChatPart[] = [];
  // Producer indices precede filtering and are unrelated to the projector's per-kind row keys.
  for (const [index, value] of raw.entries()) {
    const part = mapPart(value);
    if (!part) continue;
    if ((part.type === "thinking" || part.type === "text" || part.type === "toolCall") && activity?.[index] === part.type) {
      part.streaming = true;
    }
    content.push(part);
  }
  return content;
}

function updateAssistantActivity(activity: AssistantActivity, raw: unknown, eventType: string, contentIndex: unknown): AssistantActivity {
  if (eventType === "start" || eventType === "done" || eventType === "error") return {};
  if (!Array.isArray(raw)) return activity;
  let changed: Partial<Record<number, AssistantStreamKind>> | undefined;
  for (const key of Object.keys(activity)) {
    const index = Number(key);
    if (streamKind(asRecord(raw[index])?.type) !== activity[index]) {
      changed ??= { ...activity };
      delete changed[index];
    }
  }
  const event = /^(thinking|text|toolcall)_(start|delta|end)$/.exec(eventType);
  if (event && typeof contentIndex === "number" && Number.isInteger(contentIndex) && contentIndex >= 0 && contentIndex < raw.length) {
    const kind = event[1] === "toolcall" ? "toolCall" : streamKind(event[1]);
    if (kind && streamKind(asRecord(raw[contentIndex])?.type) === kind) {
      const next = event[2] === "end" ? undefined : kind;
      if ((changed ?? activity)[contentIndex] !== next) {
        changed ??= { ...activity };
        if (next) changed[contentIndex] = next;
        else delete changed[contentIndex];
      }
    }
  }
  return changed ?? activity;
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

const HARNESS_EVENTS = new Set([
  "command_output",
  "notice",
  "auto_compaction_start",
  "auto_compaction_end",
  "model_changed",
  "usage",
  "todo",
  "retry_fallback_applied",
  "thinking_level_changed",
  "follow_up",
  "available_commands_update",
]);

const PRESENTATION_UI = new Set(["setWidget", "notify", "setStatus", "setTitle", "set_editor_text"]);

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

function patchLastSlash(state: ChatTranscriptState, local: boolean): ChatTranscriptState {
  for (let i = state.entries.length - 1; i >= 0; i -= 1) {
    const row = state.entries[i];
    if (row?.type === "slash") {
      const entries = state.entries.slice();
      entries[i] = { ...row, local };
      return { ...state, entries };
    }
  }
  return state;
}

function upsertMessages(state: ChatTranscriptState, content: ChatPart[], stopReason: string | undefined): ChatMessage[] {
  const message: ChatMessage = { role: "assistant", content };
  if (stopReason) message.stopReason = stopReason;
  const messages = state.messages.slice();
  const last = messages[messages.length - 1];
  // Only an in-flight assistant message is upserted in place. A message carrying a rowId came off
  // the journal and is already committed — a page whose last row is an assistant message (the
  // common case) would otherwise be overwritten by the first delta of the next turn.
  if (last?.role === "assistant" && last.rowId === undefined) messages[messages.length - 1] = message;
  else messages.push(message);
  return messages;
}

function dropLiveAssistantRows(state: ChatTranscriptState): ChatTranscriptState {
  const ids = Object.values(state.liveAssistantKeys);
  if (ids.length === 0) return { ...state, liveAssistantKeys: {} };
  const drop = new Set(ids);
  return { ...state, entries: state.entries.filter((entry) => !drop.has(entry.id)), liveAssistantKeys: {} };
}

/**
 * True when the newest assistant message read off the journal is this streamed one. A reattach
 * replays the open turn's lines, and Vinculum may already have persisted that turn's message whole. The
 * replay holds only the open turn, so no older assistant row can be it. Identity is Vinculum's per-message
 * stamp, which the journal row keeps, never the text: one reply can begin with another's words. With
 * no stamp this answers false, because a possible duplicate is better than a lost reply.
 */
function journalHoldsAssistant(state: ChatTranscriptState, timestamp: unknown): boolean {
  if (typeof timestamp !== "number") return false;
  for (let i = state.messages.length - 1; i >= 0; i -= 1) {
    const message = state.messages[i];
    if (message?.role === "assistant" && message.rowId !== undefined) return message.timestamp === timestamp;
  }
  return false;
}

function syncLiveAssistant(state: ChatTranscriptState, content: ChatPart[], stopReason: string | undefined, timestamp: unknown): ChatTranscriptState {
  const messages = upsertMessages(state, content, stopReason);
  if (journalHoldsAssistant(state, timestamp)) {
    return { ...state, messages };
  }
  const aborted = stopReason === "aborted";
  let entrySeq = state.entrySeq;
  const keys = { ...state.liveAssistantKeys };
  const idFor = (key: string) => {
    const existing = keys[key];
    if (existing) return existing;
    entrySeq += 1;
    const id = `e${entrySeq}`;
    keys[key] = id;
    return id;
  };
  const exploded = explodeAssistantParts(content, idFor, Date.now(), aborted);
  // Everything below the seam is committed journal history and can never be part of the message
  // being streamed, so it is never scanned. This runs on every token delta: over a fully loaded
  // 50 MB journal the old whole-array Map, findIndex and two filters were ~12,000 elements each.
  const committed = state.entries.slice(0, state.liveStart);
  const live = state.entries.slice(state.liveStart);
  const oldById = new Map(live.map((e) => [e.id, e]));
  const stamped = exploded.map((row) => {
    const prev = oldById.get(row.id);
    return prev?.at != null ? ({ ...row, at: prev.at } as ChatEntry) : row;
  });
  const oldLiveIds = new Set(Object.values(state.liveAssistantKeys));
  const firstLiveIndex = live.findIndex((e) => oldLiveIds.has(e.id));
  const before = firstLiveIndex === -1 ? live : live.slice(0, firstLiveIndex).filter((e) => !oldLiveIds.has(e.id));
  const after = firstLiveIndex === -1 ? [] : live.slice(firstLiveIndex).filter((e) => !oldLiveIds.has(e.id));
  const used = new Set(stamped.map((e) => e.id));
  const liveAssistantKeys = Object.fromEntries(Object.entries(keys).filter(([, id]) => used.has(id)));
  return { ...state, messages, entries: [...committed, ...resolveToolCallStatuses([...before, ...stamped, ...after])], liveAssistantKeys, entrySeq };
}

function mapCommands(raw: unknown): ChatCommand[] {
  if (!Array.isArray(raw)) return [];
  const commands: ChatCommand[] = [];
  for (const item of raw) {
    const command = asRecord(item);
    if (!command || typeof command.name !== "string") continue;
    const aliases = Array.isArray(command.aliases) ? command.aliases.filter((a): a is string => typeof a === "string") : undefined;
    const input = asRecord(command.input);
    const hint = asString(input?.hint);
    const source = asString(command.source) as CommandSource | undefined;
    commands.push({
      name: command.name,
      ...(aliases && aliases.length > 0 ? { aliases } : {}),
      ...(typeof command.description === "string" ? { description: command.description } : {}),
      ...(source ? { source } : {}),
      ...(hint ? { input: { hint } } : {}),
    });
  }
  return commands;
}

function eventText(event: Record<string, unknown>): string {
  if (typeof event.text === "string") return event.text;
  if (typeof event.message === "string") return event.message;
  if (typeof event.model === "string") return event.model;
  if (typeof event.level === "string") return event.level;
  return "";
}

function mapContextUsage(raw: unknown): SessionChatMeta["contextUsage"] {
  const usage = asRecord(raw);
  if (!usage) return undefined;
  const tokens = typeof usage.tokens === "number" ? usage.tokens : typeof usage.used === "number" ? usage.used : undefined;
  const contextWindow = typeof usage.contextWindow === "number" ? usage.contextWindow : typeof usage.window === "number" ? usage.window : undefined;
  const percent = typeof usage.percent === "number" ? usage.percent : undefined;
  if (tokens == null && contextWindow == null) return undefined;
  return { tokens: tokens ?? 0, contextWindow: contextWindow ?? 0, percent };
}

function modelLabel(raw: unknown): string | undefined {
  if (typeof raw === "string") return raw;
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const provider = asString(rec.provider);
  const id = asString(rec.id) ?? asString(rec.modelId);
  if (provider && id) return `${provider}/${id}`;
  return id ?? provider;
}

/** Mirrors Vinculum `getSupportedEfforts`. A lone "off" is deliberately left out. The `set_model` reply
 *  carries the model before Vinculum refreshes it, so the next `get_state` re-confirms the levels. */
function thinkingLevelsFor(raw: unknown): string[] | undefined {
  const model = asRecord(raw);
  if (!model) return undefined;
  const efforts = asRecord(model.thinking)?.efforts;
  const named = Array.isArray(efforts) ? efforts.filter((effort): effort is string => typeof effort === "string") : [];
  return model.reasoning === true && named.length > 0 ? ["off", ...named] : [];
}

function applySessionMeta(state: ChatTranscriptState, data: Record<string, unknown>): ChatTranscriptState {
  const sessionMeta: SessionChatMeta = { ...state.sessionMeta };
  const model = modelLabel(data.model);
  if (model) sessionMeta.model = model;
  const levels = thinkingLevelsFor(data.model);
  if (levels) sessionMeta.thinkingLevels = levels;
  const thinking = asString(data.thinking) ?? asString(data.thinkingLevel);
  if (thinking) sessionMeta.thinking = thinking;
  // Vinculum omits the field for a model without reasoning, so a model with no level has none.
  else if (levels) delete sessionMeta.thinking;
  const usage = mapContextUsage(data.contextUsage);
  if (usage) sessionMeta.contextUsage = usage;
  if (typeof data.autoCompactionEnabled === "boolean") sessionMeta.autoCompactionEnabled = data.autoCompactionEnabled;
  if (typeof data.queuedMessageCount === "number") sessionMeta.queuedMessageCount = data.queuedMessageCount;

  if (Array.isArray(data.dumpTools)) {
    sessionMeta.dumpTools = data.dumpTools.flatMap((item) => {
      const tool = asRecord(item);
      if (!tool || typeof tool.name !== "string") return [];
      return [
        {
          name: tool.name,
          ...(typeof tool.description === "string" ? { description: tool.description } : {}),
          ...(tool.parameters !== undefined ? { parameters: tool.parameters } : {}),
          ...(tool.examples !== undefined ? { examples: tool.examples } : {}),
        },
      ];
    });
  }
  return { ...state, sessionMeta };
}

function applyModels(state: ChatTranscriptState, data: Record<string, unknown>): ChatTranscriptState {
  const list = Array.isArray(data.models) ? data.models : [];
  const models: ChatModelOption[] = [];
  for (const item of list) {
    const rec = asRecord(item);
    if (!rec) continue;
    const provider = asString(rec.provider);
    const id = asString(rec.id) ?? asString(rec.modelId);
    if (!provider || !id) continue;
    models.push({ provider, id });
  }
  return { ...state, sessionMeta: { ...state.sessionMeta, models } };
}

function applyLoginProviders(state: ChatTranscriptState, data: Record<string, unknown>): ChatTranscriptState {
  const list = Array.isArray(data.providers) ? data.providers : [];
  const loginProviders: ChatLoginProvider[] = [];
  for (const item of list) {
    const rec = asRecord(item);
    if (!rec) continue;
    const id = asString(rec.id);
    if (!id) continue;
    loginProviders.push({
      id,
      name: asString(rec.name) ?? id,
      available: rec.available !== false,
      authenticated: rec.authenticated === true,
    });
  }
  return { ...state, sessionMeta: { ...state.sessionMeta, loginProviders } };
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

function hydrateEntries(messages: ChatMessage[]): { entries: ChatEntry[]; entrySeq: number; liveAssistantKeys: Record<string, string> } {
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
  return { entries: resolveToolCallStatuses(entries), entrySeq, liveAssistantKeys: {} };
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

function lastUserText(state: ChatTranscriptState): string | undefined {
  const last = state.messages[state.messages.length - 1];
  if (last?.role !== "user") return undefined;
  const text = last.content.find((p) => p.type === "text");
  return text && text.type === "text" ? text.text : undefined;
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

/** True when this response is the failure of the prompt/follow_up we just wrote. */
export function matchingSendFailure(value: unknown, commandId: string): string | null {
  const event = asRecord(value);
  if (!event || event.type !== "response" || event.success !== false) return null;
  if (event.id !== commandId) return null;
  if (event.command !== "prompt" && event.command !== "follow_up" && event.command !== "abort_and_prompt") return null;

  return typeof event.error === "string" ? event.error : "Send was refused.";
}

/** True when this response is the success of the prompt/follow_up we just wrote. */
export function matchingSendSuccess(value: unknown, commandId: string): boolean {
  const event = asRecord(value);
  if (!event || event.type !== "response" || event.success !== true) return false;
  if (event.id !== commandId) return false;
  return event.command === "prompt" || event.command === "follow_up" || event.command === "abort_and_prompt";
}

export function appendOptimisticAbort(state: ChatTranscriptState, text = "Stopped the running turn."): ChatTranscriptState {
  return appendEntry(state, { actor: ACTOR.you, type: "abort", text, at: Date.now() });
}

export function appendHarnessNotice(state: ChatTranscriptState, event: string, text: string): ChatTranscriptState {
  return appendEntry(state, { actor: ACTOR.vinculum, type: "harness", event, text, at: Date.now() });
}

function finalizeLiveAssistant(state: ChatTranscriptState, stopReason?: string): ChatTranscriptState {
  const ids = new Set(Object.values(state.liveAssistantKeys));
  let entries = state.entries;
  // Hydration can replace messages while retaining live rows; finalize each projection in place.
  for (let i = state.liveStart; i < entries.length; i += 1) {
    const row = entries[i];
    if (!row || !ids.has(row.id)) continue;
    let finalized = row;
    if (row.type === "thinking" && (row.streaming || (stopReason === "aborted" && !row.aborted))) {
      finalized = { ...row, streaming: false, aborted: row.aborted || stopReason === "aborted" || undefined };
    } else if (row.type === "text" && row.streaming) {
      finalized = { ...row, streaming: false };
    } else if (row.type === "tool_call" && (row.status === "running" || row.status === "generating" || row.status === "unconfirmed")) {
      finalized = { ...row, status: stopReason === "aborted" ? "aborted" : "unconfirmed" };
    }
    if (finalized !== row) {
      if (entries === state.entries) entries = entries.slice();
      entries[i] = finalized;
    }
  }
  let messages = state.messages;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message?.role !== "assistant") continue;
    if (message.rowId === undefined) {
      const content = message.content.map((part) =>
        part.type === "toolCall" ? { ...part, streaming: false, toolPhase: "unconfirmed" as const } : "streaming" in part && part.streaming ? { ...part, streaming: false } : part,
      );
      messages = messages.slice();
      messages[i] = { ...message, content, ...(stopReason === "aborted" ? { stopReason } : {}) };
    }
    break;
  }
  return { ...state, entries: [...entries.slice(0, state.liveStart), ...resolveToolCallStatuses(entries.slice(state.liveStart))], messages, assistantActivity: {} };
}

function openTurn(state: ChatTranscriptState): ChatTranscriptState {
  if (state.turnOpen) return { ...state, pendingTurn: false };
  const cleaned = dropLiveAssistantRows(finalizeLiveAssistant(state));
  const turn = cleaned.turn + 1;
  return appendEntry({ ...cleaned, turn, turnOpen: true, pendingTurn: false }, { actor: ACTOR.vinculum, type: "turn_marker", turn, phase: "start", at: Date.now() });
}

function closeTurn(state: ChatTranscriptState, stopReason?: string): ChatTranscriptState {
  state = finalizeLiveAssistant(state, stopReason);
  if (!state.turnOpen) {
    return { ...dropLiveAssistantRows(state), pendingTurn: false };
  }
  // Keep this turn's live assistant rows as committed history. Deleting them would
  // wipe the visible reply at turn_end (the grok dump / any live session without a
  // journal re-seed). Keys are cleared and liveStart advances so the next turn cannot
  // orphan or rewrite them.
  return appendEntry(
    { ...state, turnOpen: false, pendingTurn: false, liveAssistantKeys: {}, liveStart: state.entries.length },
    { actor: ACTOR.vinculum, type: "turn_marker", turn: state.turn, phase: "end", stopReason, at: Date.now() },
  );
}

const SUBAGENT_STATUS: SubagentStatus[] = ["spawned", "running", "waiting", "completed", "failed", "aborted"];

function subagentEnvelopeId(event: Record<string, unknown>): string | undefined {
  const progress = asRecord(event.progress);
  return asString((progress?.id ?? event.id) as unknown);
}

function applySubagent(state: ChatTranscriptState, event: Record<string, unknown>): ChatTranscriptState {
  const progress = asRecord(event.progress);
  const subagentId = subagentEnvelopeId(event);
  if (!subagentId) return state;
  const named = asString(event.agent) ?? asString(event.name);
  const label = named ?? subagentId;
  const role = asString(event.agentSource) ?? asString(event.role);
  // Locals so TS narrows them: optional-chain property narrowing is unreliable.
  const rawRecentOutput: unknown = progress?.recentOutput;
  const progressToolCount: unknown = progress?.toolCount;
  const progressDurationMs: unknown = progress?.durationMs;
  // Vinculum stores recentOutput newest-first (executor.ts refreshRecentOutput reverses the tail), so
  // element 0 is what the subagent is saying now. `description` is an async LLM-generated label,
  // so it is a fallback, not a live preview.
  const newestOutput = Array.isArray(rawRecentOutput) ? asString(rawRecentOutput[0]) : undefined;
  const summary =
    newestOutput ||
    asString(progress?.lastIntent) ||
    asString(progress?.description) ||
    asString((event.description ?? event.summary ?? event.text ?? event.message ?? event.preview) as unknown) ||
    "";
  let rawStatus = asString((progress?.status ?? event.status ?? event.state) as unknown) ?? "running";
  if (rawStatus === "started" || rawStatus === "pending") rawStatus = "running";
  const status = (SUBAGENT_STATUS as string[]).includes(rawStatus) ? (rawStatus as SubagentStatus) : "running";
  const currentTool = asString(progress?.currentTool);
  // Only a progress snapshot carries activity, and its status stays "running" until the terminal
  // frame — so a running agent with no current tool is reasoning between tool calls. Lifecycle,
  // event, and hydration frames leave `activity` undefined on purpose.
  const activity = progress ? (currentTool ? `using ${currentTool}` : status === "running" ? "thinking" : undefined) : undefined;
  const tools = typeof progressToolCount === "number" ? progressToolCount : typeof event.tools === "number" ? event.tools : undefined;
  const durationMs =
    typeof progressDurationMs === "number"
      ? progressDurationMs
      : typeof event.durationMs === "number"
        ? event.durationMs
        : typeof event.duration_ms === "number"
          ? event.duration_ms
          : undefined;
  const at = Date.now();
  // One row per Vinculum id. `events` subscription delivers a frame per tick; appending each one
  // made the journal (and a full re-render of it) grow without bound. Same merge as the drawer:
  // status is last-write-wins, and a frame with no summary or activity must not wipe the last one.
  const index = state.entries.findIndex((entry) => entry.type === "subagent_status" && entry.subagentId === subagentId);
  if (index === -1) {
    return appendEntry(state, {
      actor: subagent(label),
      type: "subagent_status",
      subagentId,
      agent: label,
      role,
      status,
      summary,
      activity,
      tools,
      durationMs,
      at,
    });
  }
  const prev = state.entries[index];
  if (prev?.type !== "subagent_status") return state;
  const agent = named || prev.agent;
  const entries = state.entries.slice();
  entries[index] = {
    ...prev,
    actor: subagent(agent),
    agent,
    role: role || prev.role,
    status,
    summary: summary || prev.summary,
    activity: activity || prev.activity,
    tools: tools ?? prev.tools,
    durationMs: durationMs ?? prev.durationMs,
    at,
  };
  return { ...state, entries };
}

function applyPendingUi(state: ChatTranscriptState, event: Record<string, unknown>): ChatTranscriptState {
  const id = asString(event.id);
  if (!id || state.answeredUi.includes(id) || state.pendingUi.some((pending) => pending.id === id)) return state;
  const method = asString(event.method);
  const pending: PendingUi = { id, method };
  const widgetKey = asString(event.widgetKey);
  if (widgetKey) pending.widgetKey = widgetKey;
  const url = asString(event.url);
  if (url) pending.url = url;
  const launchUrl = asString(event.launchUrl);
  if (launchUrl) pending.launchUrl = launchUrl;
  const title = asString(event.title);
  if (title) pending.title = title;
  const placeholder = asString(event.placeholder);
  if (placeholder) pending.placeholder = placeholder;
  const instructions = asString(event.instructions);
  const message = asString(event.message);
  if (instructions) pending.instructions = instructions;
  else if (message) pending.instructions = message;
  const options = event.options;
  if (Array.isArray(options)) pending.options = options.filter((o): o is string => typeof o === "string");
  const details = event.optionDetails;
  if (Array.isArray(details)) {
    pending.optionDetails = details.map((item) => {
      const rec = asRecord(item);
      return { description: asString(rec?.description) };
    });
  }
  let next: ChatTranscriptState = { ...state, pendingUi: [...state.pendingUi, pending] };
  if (method === "confirm") {
    next = appendEntry(next, {
      actor: ACTOR.alinery,
      type: "approval",
      requestId: id,
      action: title ?? "Approval required",
      detail: message ?? instructions ?? "",
      options: pending.options,
      at: Date.now(),
    });
  }
  if (method === "open_url") {
    // An extension-supplied link is never launched on arrival: it becomes an approval the user has
    // to answer. The heading stays ours because `title` is extension-controlled and could dress
    // the link up, and the detail is the origin rather than the raw string — `new URL()` resolves
    // `https://accounts.google.com@evil.example/x` to `https://evil.example`, which is the part
    // that decides where the click actually goes.
    next = appendEntry(next, {
      actor: ACTOR.alinery,
      type: "approval",
      requestId: id,
      action: "Open a link in your browser?",
      detail: displayUrl(pending.launchUrl ?? pending.url ?? ""),
      detailFormat: "plain",
      at: Date.now(),
    });
  }
  if (method === "notify") {
    next = appendEntry(next, { actor: ACTOR.vinculum, type: "harness", event: "notify", text: title ?? instructions ?? "", at: Date.now() });
  }
  return next;
}

/** Origin + path of an extension-supplied URL: drops userinfo, query and fragment, which are
 *  where a link disguises its destination. Falls back to the raw string when it will not parse —
 *  such a URL is refused at approval time anyway, and the user should still see what was asked. */
function displayUrl(raw: string): string {
  try {
    const parsed = new URL(raw);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return raw;
  }
}

/**
 * What a journal rebuild keeps of the transcript it replaces, in one place:
 *  - the older journal rows `previous` had paged in. A reattach reads the tail and the gap back to
 *    the old boundary, but a page the reader loaded while that read was in flight is not in it. The
 *    cut is by row id, not byte offset, so a journal that moved under us carries nothing over.
 *  - the requests already answered, which the reattach's replay would bring back as live cards.
 *  - the rows Vinculum refused, which exist nowhere else: the journal never held them. They get fresh ids,
 *    as the rebuild restarts them.
 */
export function carryOver(previous: ChatTranscriptState | undefined, rebuilt: ChatTranscriptState): ChatTranscriptState {
  if (!previous) return rebuilt;
  let next = rebuilt;
  const first = rebuilt.messages[0]?.rowId;
  const cut = first === undefined ? -1 : previous.messages.findIndex((message) => message.rowId === first);
  if (cut > 0 && previous.fileStart !== null) next = applyFilePage(next, { start: previous.fileStart, messages: previous.messages.slice(0, cut) }, "older");
  for (const row of previous.entries) {
    if (row.type !== "prompt" || !row.failed) continue;
    const { id: _stale, ...rest } = row;
    next = appendEntry(next, rest);
  }
  return previous.answeredUi.length > 0 ? { ...next, answeredUi: previous.answeredUi } : next;
}

export function dismissPendingUi(state: ChatTranscriptState, id: string): ChatTranscriptState {
  return {
    ...state,
    pendingUi: state.pendingUi.filter((p) => p.id !== id),
    answeredUi: state.answeredUi.includes(id) ? state.answeredUi : [...state.answeredUi, id],
    entries: state.entries.filter((e) => !(e.type === "approval" && e.requestId === id)),
  };
}

export function applyRpcLine(state: ChatTranscriptState, value: unknown): ChatTranscriptState {
  const event = asRecord(value);
  if (!event || typeof event.type !== "string") return state;

  if (event.type === "ready") {
    return {
      ...state,
      ready: true,
      protocolVersion: typeof event.protocolVersion === "number" ? event.protocolVersion : state.protocolVersion,
    };
  }

  if (event.type === "extension_ui_request") {
    return applyPendingUi(state, event);
  }

  if (event.type === "available_commands_update") {
    return { ...state, commands: mapCommands(event.commands) };
  }

  if (HARNESS_EVENTS.has(event.type) && event.type !== "available_commands_update") {
    const text =
      event.type === "auto_compaction_start"
        ? (asString(event.text) ?? "Compacting conversation…")
        : event.type === "auto_compaction_end"
          ? (asString(event.text) ?? "")
          : event.type === "thinking_level_changed"
            ? (asString(event.thinkingLevel) ?? eventText(event))
            : eventText(event);
    // Retired auto-compaction events still append a harness row for an old journal. They do not drive live state.
    const nextMeta =
      event.type === "model_changed" && text
        ? { ...state.sessionMeta, model: text }
        : event.type === "thinking_level_changed"
          ? { ...state.sessionMeta, thinking: text || undefined }
          : state.sessionMeta;
    return appendEntry({ ...state, sessionMeta: nextMeta }, { actor: ACTOR.vinculum, type: "harness", event: event.type, text, at: Date.now() });
  }

  if (event.type === "response") {
    const sendCommand = event.command === "prompt" || event.command === "follow_up";
    if (event.success === false && typeof event.error === "string") {
      // Vinculum refuses history requests while it is busy. Nothing asks for history over RPC any
      // more (the journal is read from disk), so a history-shaped refusal is noise. A rejected
      // prompt/follow_up is not — that is a real user-facing failure.
      if ((event.code === "session_busy" || event.code === "stale_cursor") && !sendCommand) return state;
      // Only a refused send clears the turn guess. A failed get_state / set_model / login must
      // not open a window where the next submit uses `prompt` inside an active turn.
      const next = sendCommand ? { ...state, pendingTurn: false } : state;
      return appendEntry(next, { actor: ACTOR.vinculum, type: "error", text: transportLimitMessage(event.error), at: Date.now() });
    }
    if (event.command === "negotiate_protocol") {
      const data = asRecord(event.data);
      const version = typeof data?.protocolVersion === "number" ? data.protocolVersion : 2;
      return { ...state, protocolVersion: version };
    }
    const data = asRecord(event.data);
    if (event.command === "get_available_commands" && data) {
      return { ...state, commands: mapCommands(data.commands) };
    }
    if (event.command === "get_state" && data) {
      return applySessionMeta(state, data);
    }
    if (event.command === "set_auto_compaction" && data && typeof data.enabled === "boolean") {
      return { ...state, sessionMeta: { ...state.sessionMeta, autoCompactionEnabled: data.enabled } };
    }
    if (event.command === "get_available_models" && data) {
      return applyModels(state, data);
    }
    if (event.command === "get_login_providers" && data) {
      return applyLoginProviders(state, data);
    }
    if (event.command === "get_subagents") {
      const subagents = data?.subagents;
      if (!Array.isArray(subagents)) return state;
      return subagents.reduce<ChatTranscriptState>((next, item) => {
        const rec = asRecord(item);
        if (!rec) return next;
        const subagentId = subagentEnvelopeId(rec);
        if (subagentId && next.entries.some((entry) => entry.type === "subagent_status" && entry.subagentId === subagentId)) {
          return next;
        }
        return applySubagent(next, rec);
      }, state);
    }

    if (event.command === "set_model" && data) {
      const model = modelLabel(data) ?? modelLabel({ provider: data.provider, id: data.modelId ?? data.id });
      return model ? { ...state, sessionMeta: { ...state.sessionMeta, model, thinkingLevels: thinkingLevelsFor(data) } } : state;
    }
    if (sendCommand && data?.agentInvoked === false) {
      // Vinculum handled it locally — no turn is coming.
      return patchLastSlash({ ...state, pendingTurn: false }, true);
    }
    if (sendCommand && data?.agentInvoked === true) {
      return patchLastSlash(state, false);
    }
    return state;
  }

  if (event.type === "message_start" || event.type === "message_end") {
    const message = asRecord(event.message);
    if (!message) return state;
    // Tool output arrives live as a toolResult message; it used to show only after a journal re-read.
    // A reattach replays results the journal already holds, so one per tool call.
    if (message.role === "toolResult") {
      const result = event.type === "message_end" ? mapHydratedMessage(message) : null;
      if (!result || (result.toolCallId && state.messages.some((m) => m.role === "toolResult" && m.toolCallId === result.toolCallId))) return state;
      const next = appendEntry({ ...state, messages: [...state.messages, result] }, { ...toolResultEntry(result), at: Date.now() });
      let start = result.toolCallId ? state.liveStart : 0;
      // A late legacy result can answer a call on the loaded side of the seam. Include that context only
      // when the result arrives; token updates still project just the live tail. ID-less history needs FIFO context.
      if (result.toolCallId) {
        for (let i = next.entries.length - 1; i >= 0; i--) {
          const entry = next.entries[i];
          if (entry.type === "tool_call" && entry.toolId === result.toolCallId) {
            start = Math.min(start, i);
            break;
          }
        }
      }
      return { ...next, entries: [...next.entries.slice(0, start), ...resolveToolCallStatuses(next.entries.slice(start))] };
    }
    const role = message.role === "user" || message.role === "assistant" ? message.role : null;
    const content = mapContent(message.content);
    if (role === "user") {
      if (event.type === "message_start") {
        const incomingText = content.find((part) => part.type === "text");
        const incoming = incomingText?.type === "text" ? incomingText.text : "";
        let lastUserIndex = -1;
        for (let i = state.entries.length - 1; i >= 0; i -= 1) {
          const entry = state.entries[i];
          // A not-sent row is not this echo's send: Vinculum never took it.
          if ((entry?.type === "prompt" || entry?.type === "follow_up") && !entry.failed) {
            lastUserIndex = i;
            break;
          }
        }
        const lastUserEntry = lastUserIndex >= 0 ? state.entries[lastUserIndex] : undefined;
        if (lastUserEntry?.type === "prompt" || lastUserEntry?.type === "follow_up") {
          const attachments = lastUserEntry.attachments ?? [];
          const sent = lastUserText(state);
          const parsedIncoming = parseFileTrailers(incoming);
          const sameOptimistic =
            (incoming !== "" && (incoming === lastUserEntry.text || incoming === sent)) ||
            (attachments.length > 0 &&
              (incoming === lastUserEntry.text ||
                incoming === sent ||
                parsedIncoming.caption === lastUserEntry.text ||
                (incoming === "" && attachments.some((item) => item.kind === "image"))));
          if (sameOptimistic) {
            const imageChips = imageRowAttachments(
              content,
              attachments.filter((item) => item.kind === "image"),
            );
            const fileChips: UserRowAttachment[] =
              parsedIncoming.files.length > 0
                ? parsedIncoming.files.map((file) => ({ kind: "file" as const, name: file.name }))
                : attachments.filter((item) => item.kind === "file");
            const nextAttachments = [...(imageChips.length > 0 ? imageChips : attachments.filter((item) => item.kind === "image")), ...fileChips];
            const entries = state.entries.slice();
            entries[lastUserIndex] = {
              ...lastUserEntry,
              type: lastUserEntry.type === "follow_up" ? "prompt" : lastUserEntry.type,
              ...(nextAttachments.length > 0 ? { attachments: nextAttachments } : {}),
            };
            return { ...state, entries };
          }
        }
        const parsed = parseSlash(incoming);
        const next = { ...state, messages: [...state.messages, { role: "user" as const, content }] };
        if (parsed) {
          return appendEntry(next, { actor: ACTOR.you, type: "slash", name: parsed.name, args: parsed.args || undefined, at: Date.now() });
        }
        return appendEntry(next, { actor: ACTOR.you, type: "prompt", text: incoming, at: Date.now() });
      }
      return state;
    }
    if (role === "assistant") {
      return syncLiveAssistant({ ...state, assistantActivity: {} }, content, typeof message.stopReason === "string" ? message.stopReason : undefined, message.timestamp);
    }
    return state;
  }

  if (event.type === "message_update") {
    const incoming = asRecord(event.message);
    if (incoming?.role !== "assistant") return state;
    const rpcEvent = asRecord(event.assistantMessageEvent);
    const eventType = typeof rpcEvent?.type === "string" ? rpcEvent.type : "";
    const assistantActivity = updateAssistantActivity(state.assistantActivity, incoming.content, eventType, rpcEvent?.contentIndex);
    const content = mapContent(incoming.content, assistantActivity);
    const stopReason = typeof incoming.stopReason === "string" ? incoming.stopReason : undefined;
    return syncLiveAssistant({ ...state, assistantActivity }, content, stopReason, incoming.timestamp);
  }

  if (event.type === "agent_start" || event.type === "turn_start") {
    return openTurn(state);
  }
  if (event.type === "agent_end" || event.type === "turn_end") {
    const message = asRecord(event.message);
    const stop = asString(event.stopReason) ?? asString(message?.stopReason) ?? (event.isTerminal === false ? undefined : asString(event.reason));
    let next = closeTurn(state, stop);
    const errorText = asString(message?.errorMessage);
    if (stop === "error" && errorText) {
      const hostedKeyDeath = message?.errorStatus === 401 && /invalid_api_key/i.test(errorText);
      const text = hostedKeyDeath ? `${errorText} Kill this session, then Start fresh.` : errorText;
      next = appendEntry(next, { actor: ACTOR.vinculum, type: "error", text, at: Date.now() });
    }
    return next;
  }

  if (event.type === "subagent_lifecycle" || event.type === "subagent_progress" || event.type === "subagent_event" || event.type === "subagent_status") {
    const payload = asRecord(event.payload) ?? asRecord(event.event) ?? asRecord(event.data) ?? event;
    return applySubagent(state, payload);
  }

  if (event.type === "advisor_cost_changed" || event.type === "prompt_result") {
    if (event.type === "prompt_result") {
      const data = asRecord(event.data) ?? event;
      // An extension command's `prompt` response carries no agentInvoked; this is the only "no turn
      // is coming" signal, so it must release the pendingTurn claim or the session reads busy forever.
      if (data.agentInvoked === false) return patchLastSlash({ ...state, pendingTurn: false }, true);
      if (data.agentInvoked === true) return patchLastSlash(state, false);
    }
    return state;
  }

  if (event.type === "error") {
    return appendEntry(state, { actor: ACTOR.vinculum, type: "error", text: eventText(event) || "Error", at: Date.now() });
  }

  void PRESENTATION_UI;
  // Distinct only: `tool_execution_update` and friends arrive constantly, and an append per line grew
  // this (and copied it) without bound.
  return state.unknownTypes.includes(event.type) ? state : { ...state, unknownTypes: [...state.unknownTypes, event.type] };
}

export function applyRpcLines(lines: unknown[]): ChatTranscriptState {
  return lines.reduce<ChatTranscriptState>((state, line) => applyRpcLine(state, line), emptyTranscript());
}

export function flattenWouldFail(parts: ChatPart[]): boolean {
  return parts.length > 1;
}

export function isPresentationUi(method?: string): boolean {
  return method != null && PRESENTATION_UI.has(method);
}

export function needsUiReply(method?: string): boolean {
  return method === "select" || method === "confirm" || method === "input" || method === "editor" || method === "open_url";
}
