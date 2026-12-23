import type { UserRowAttachment } from "./attachments";

export type ActorKind = "user" | "assistant" | "harness" | "system";

export type Actor = {
  kind: ActorKind;
  name: string;
};

export type ToolStatus = "running" | "ok" | "error" | "blocked" | "aborted" | "denied";

export type ToolCallStatus = ToolStatus | "generating" | "unconfirmed";

export type WrapUpPrompt = {
  deliveryId: string;
  text: string;
  status: "sending" | "pending" | "unconfirmed" | "failed" | "ended";
  at: number;
  position?: { promptId: string; offset: number };
};

/**
 * One input the daemon accepted but has not delivered: it waits in the Queued panel above the composer. `id` is the
 * submission's, the same id the send call answered with, and `mode` is the harness's own word — `followUp` (delivered
 * after this turn) or `steer` (interrupts the running turn).
 */
export type QueuedLine = { id: string; mode: string; text: string; images: { name: string; mimeType: string }[] };

export type ChatEntryType =
  | "prompt"
  | "follow_up"
  | "slash"
  | "thinking"
  | "redacted_thinking"
  | "text"
  | "tool_call"
  | "tool_result"
  | "turn_marker"
  | "error"
  | "abort"
  | "harness"
  | "compaction";

type Base = {
  id: string;
  /** Wall clock when we first saw this row. Omitted for hydrated history with no timestamp. */
  at?: number;
  actor: Actor;
};

export type ChatEntry =
  | (Base & {
      type: "prompt" | "follow_up";
      text: string;
      nudgeDeliveryId?: string;
      nudgeStatus?: WrapUpPrompt["status"];
      attachments?: UserRowAttachment[];
      /** Vinculum refused this send and the composer could not take the text back, so the row stays as "not sent". */
      failed?: boolean;
    })
  | (Base & { type: "slash"; name: string; args?: string; local?: boolean })
  | (Base & {
      type: "thinking";
      text: string;
      streaming?: boolean;
      durationMs?: number;
      aborted?: boolean;
    })
  | (Base & { type: "redacted_thinking" })
  | (Base & { type: "text"; text: string; streaming?: boolean })
  | (Base & {
      type: "tool_call";
      tool: string;
      toolId?: string;
      args?: string;
      target?: string;
      status: ToolCallStatus;
      durationMs?: number;
      detail?: string;
    })
  | (Base & { type: "tool_result"; tool: string; text: string; status: ToolStatus /** The call this answers; absent from older transcripts. */; toolCallId?: string })
  | (Base & { type: "turn_marker"; turn: number; phase: "start" | "end"; stopReason?: string })
  | (Base & { type: "error"; text: string; failedEntryId?: string })
  | (Base & { type: "abort"; text: string })
  | (Base & { type: "harness"; event: string; text: string })
  | (Base & { type: "compaction"; text: string; reason?: string });

export type SessionChatStatus = "idle" | "running";

export type CommandSource = "builtin" | "skill" | "extension" | "custom" | "mcp_prompt" | "file";

export type ChatCommand = {
  name: string;
  aliases?: string[];
  description?: string;
  source?: CommandSource;
  input?: { hint: string };
};

export const ACTOR = {
  you: { kind: "user", name: "You" } as const,
  agent: { kind: "assistant", name: "Agent" } as const,
  vinculum: { kind: "harness", name: "Vinculum" } as const,
  alinery: { kind: "system", name: "Alinery" } as const,
};

export type WhoLane = "you" | "agent" | "alinery";

export function whoLane(actor: Actor): WhoLane {
  if (actor.kind === "user") return "you";
  if (actor.kind === "system") return "alinery";
  return "agent";
}

export function whoLabel(actor: Actor): string {
  const lane = whoLane(actor);
  if (lane === "you") return "You";
  if (lane === "alinery") return "Alinery";
  return "Agent";
}

export const TYPE_LABEL: Record<ChatEntryType, string> = {
  prompt: "Prompt",
  follow_up: "Queued",

  slash: "Command",
  thinking: "Thinking",
  redacted_thinking: "Thinking",
  text: "Reply",
  tool_call: "Tool",
  tool_result: "Result",
  turn_marker: "Turn",
  error: "Error",
  abort: "Abort",
  harness: "Harness",
  compaction: "Compaction",
};

export const SOURCE_GROUPS: CommandSource[] = ["builtin", "skill", "extension", "custom", "mcp_prompt", "file"];

export const SOURCE_LABEL: Record<CommandSource, string> = {
  builtin: "builtin",
  skill: "skill",
  extension: "extension",
  custom: "custom",
  mcp_prompt: "mcp",
  file: "file",
};
