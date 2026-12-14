import type { ChatPart } from "../types";
import { ACTOR, type ChatEntry, type ToolCallStatus } from "./types";

export function projectJournal(entries: ChatEntry[]): ChatEntry[] {
  return entries;
}

function argsText(args: unknown): string | undefined {
  if (args == null) return undefined;
  if (typeof args === "string") return args;
  try {
    return JSON.stringify(args);
  } catch {
    return String(args);
  }
}

function toolTarget(args: unknown): string | undefined {
  if (args == null || typeof args !== "object" || Array.isArray(args)) return undefined;
  const rec = args as Record<string, unknown>;
  for (const key of ["path", "command", "target", "file", "url"]) {
    if (typeof rec[key] === "string") return rec[key];
  }
  return undefined;
}

function toolStatus(part: Extract<ChatPart, { type: "toolCall" }>, aborted: boolean): ToolCallStatus {
  if (aborted) return "aborted";
  if (part.toolPhase === "tool_round") return "running";
  if (part.toolPhase === "generating" || (!part.toolPhase && part.streaming)) return "generating";
  return "unconfirmed";
}

/** Explode an assistant content[] snapshot into sibling journal rows. Stable ids come from `idFor`. */
export function explodeAssistantParts(content: ChatPart[], idFor: (key: string) => string, at: number | undefined, aborted: boolean): ChatEntry[] {
  const rows: ChatEntry[] = [];
  let thinkingIndex = 0;
  let textIndex = 0;
  let resultIndex = 0;
  for (const part of content) {
    if (part.type === "thinking") {
      const key = `thinking:${thinkingIndex}`;
      thinkingIndex += 1;
      rows.push({
        id: idFor(key),
        at,
        actor: ACTOR.agent,
        type: "thinking",
        text: part.thinking,
        streaming: part.streaming,
        aborted: aborted || undefined,
      });
      continue;
    }
    if (part.type === "redactedThinking") {
      rows.push({
        id: idFor(`redacted:${thinkingIndex}`),
        at,
        actor: ACTOR.agent,
        type: "redacted_thinking",
      });
      thinkingIndex += 1;
      continue;
    }
    if (part.type === "text") {
      const key = `text:${textIndex}`;
      textIndex += 1;
      // An older daemon can still send a newline. Drop it, but keep the index so a later real part keeps its key.
      if (part.text.trim().length === 0) continue;
      rows.push({
        id: idFor(key),
        at,
        actor: ACTOR.agent,
        type: "text",
        text: part.text,
        streaming: part.streaming,
      });
      continue;
    }
    if (part.type === "toolCall") {
      const key = `tool:${part.id ?? part.name ?? textIndex}`;
      rows.push({
        id: idFor(key),
        at,
        actor: ACTOR.agent,
        type: "tool_call",
        tool: part.name ?? "tool",
        toolId: part.id,
        args: argsText(part.args),
        target: toolTarget(part.args),
        status: toolStatus(part, aborted),
      });
      continue;
    }
    if (part.type !== "toolResult") continue;
    const key = `result:${resultIndex}`;
    resultIndex += 1;
    rows.push({
      id: idFor(key),
      at,
      actor: ACTOR.agent,
      type: "tool_result",
      tool: "tool",
      text: part.body ?? "",
      status: "ok",
    });
  }
  return rows;
}

type ToolCallEntry = Extract<ChatEntry, { type: "tool_call" }>;
type ToolResultEntry = Extract<ChatEntry, { type: "tool_result" }>;

/** Named results answer only that call; ID-less history uses the earliest waiting call. Live output does not
 * consume its terminal answer, and a stored outcome wins over coexisting live output. Shared by status and bodies. */
export function toolResultsByCall(entries: readonly ChatEntry[], associatedResultIds?: Set<string>): Map<string, ToolResultEntry> {
  const results = new Map<string, ToolResultEntry>();
  const byToolId = new Map<string, ToolCallEntry>();
  const waiting: ToolCallEntry[] = [];
  const answered = new Set<string>();
  let next = 0;
  for (const entry of entries) {
    if (entry.type === "tool_call") {
      waiting.push(entry);
      if (entry.toolId) byToolId.set(entry.toolId, entry);
    } else if (entry.type === "tool_result") {
      while (next < waiting.length && answered.has(waiting[next].id)) next++;
      const call = entry.toolCallId ? byToolId.get(entry.toolCallId) : waiting[next];
      if (!call) continue;
      associatedResultIds?.add(entry.id);
      const previous = results.get(call.id);
      if (previous && previous.status !== "running") continue;
      results.set(call.id, entry);
      if (entry.status !== "running") answered.add(call.id);
    }
  }
  return results;
}

export function resolveToolCallStatuses(entries: ChatEntry[]): ChatEntry[] {
  const results = toolResultsByCall(entries);
  return entries.map((entry) => {
    if (entry.type !== "tool_call") return entry;
    const result = results.get(entry.id);
    return result && entry.status !== result.status ? { ...entry, status: result.status } : entry;
  });
}
