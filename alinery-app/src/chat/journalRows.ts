import type { ChatEntry, WrapUpPrompt } from "./types";

/**
 * The journal as the reader sees it: one row per message, each run of agent work (thinking, tool calls and their results,
 * subagent rows) folded into one strip, and a footer closing each finished turn. `role` says how a message reads:
 * `answer` is agent text with no work after it in its turn, `narration` is agent text the agent kept working past.
 */
export type JournalRole = "you" | "answer" | "narration" | "wait" | "error" | "meta";
export type JournalItem =
  | { kind: "entry"; key: string; entry: ChatEntry; role: JournalRole }
  | { kind: "work"; key: string; entries: ChatEntry[]; live: boolean }
  | { kind: "task"; key: string; offer: ChatTaskOffer; task?: ChatTaskRef }
  | { kind: "turn"; key: string; steps: number; durationMs?: number };

export type ChatTaskRef = { repoPath: string; slug: string; name: string };

/** Where a proposed task would be created: the repository and starting branch chosen on its card. */
export type ChatTaskTarget = { repoPath: string; baseRef: string | null };

/** What a task card says: an offer the user's Create task makes and starts, or the request behind a task the agent made. */
export type ChatTaskOffer = { name: string; description: string; playbook?: { scope: string; key: string } };

/** The task a call asks for, from its arguments. */
function offerOf(call: ChatEntry): ChatTaskOffer | null {
  if (call.type !== "tool_call") return null;
  try {
    const a = JSON.parse(call.args ?? "") as Partial<ChatTaskOffer>;
    if (typeof a.name !== "string") return null;
    const playbook = typeof a.playbook?.scope === "string" && typeof a.playbook?.key === "string" ? { scope: a.playbook.scope, key: a.playbook.key } : undefined;
    return { name: a.name, description: typeof a.description === "string" ? a.description : "", playbook };
  } catch {
    return null;
  }
}

/** The offer an `alinery_propose_task` call carries. */
export function proposedTask(call: ChatEntry): ChatTaskOffer | null {
  return call.type === "tool_call" && call.tool.endsWith("alinery_propose_task") ? offerOf(call) : null;
}

/** A string field of JSON text that may be cut short, so it is not parsed whole. */
function field(text: string, key: string): string | undefined {
  const raw = new RegExp(`"${key}"\\s*:\\s*("(?:[^"\\\\]|\\\\.)*")`).exec(text)?.[1];
  try {
    return raw ? (JSON.parse(raw) as string) : undefined;
  } catch {
    return undefined;
  }
}

/** The task an `alinery_create_task` call made, read from the call's arguments and its reply. */
export function createdTask(call: ChatEntry, reply: string): ChatTaskRef | null {
  // The tool's name carries its server's prefix (`mcp__alinery__`).
  if (call.type !== "tool_call" || !call.tool.endsWith("alinery_create_task")) return null;
  const slug = field(reply, "slug");
  const repoPath = field(call.args ?? "", "repo");
  return slug && repoPath ? { repoPath, slug, name: field(call.args ?? "", "name") ?? slug } : null;
}

export function isWorkEntry(entry: ChatEntry): boolean {
  if (entry.type === "thinking" || entry.type === "redacted_thinking" || entry.type === "tool_call" || entry.type === "tool_result" || entry.type === "subagent_status") {
    return true;
  }
  return entry.actor.kind === "subagent";
}

export function isLiveWork(entry: ChatEntry): boolean {
  if (entry.type === "thinking") return Boolean(entry.streaming) && !entry.aborted;
  if (entry.type === "tool_call") return entry.status === "running";
  if (entry.type === "subagent_status") return entry.status === "running";
  return false;
}

/** A step is a unit of work; a tool's result belongs to its call's step, so it is not counted. */
export const countsAsStep = (entry: ChatEntry) => entry.type !== "tool_result";

function startsTurn(entry: ChatEntry): boolean {
  return entry.type === "prompt" && !entry.nudgeDeliveryId;
}

export function currentTurnPosition(entries: readonly ChatEntry[]): WrapUpPrompt["position"] {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (startsTurn(entries[i])) return { promptId: entries[i].id, offset: entries.length - i };
  }
}

export function nudgeInsertionIndex(entries: readonly ChatEntry[], nudge: WrapUpPrompt): number {
  const { position } = nudge;
  if (position) {
    const start = entries.findIndex((entry) => entry.id === position.promptId);
    if (start >= 0) {
      // A streaming tail can shrink or be replaced. Keep the nudge inside the turn where it was sent.
      let index = start + 1;
      const end = Math.min(start + position.offset, entries.length);
      while (index < end && !startsTurn(entries[index])) index++;
      return index;
    }
  }
  const next = entries.findIndex((entry) => entry.at != null && entry.at > nudge.at);
  return next < 0 ? entries.length : next;
}

function roleOf(entry: ChatEntry): JournalRole {
  if (entry.type === "prompt" || entry.type === "follow_up") return "you";
  if (entry.type === "text") return "answer";
  if (entry.type === "approval") return "wait";
  if (entry.type === "error" || entry.type === "abort") return "error";
  return "meta";
}

/**
 * `running`: the last turn is still going, so it gets no footer and its last text may yet become narration.
 * `shown`: the display filter. A hidden entry gets no row, but the footer still counts it and its time, so a
 * turn whose tool calls are hidden reads "14 steps", not "0 steps".
 */
export function journalItems(entries: ChatEntry[], running: boolean, shown: (entry: ChatEntry) => boolean = () => true): JournalItem[] {
  const items: JournalItem[] = [];
  let turnStart = 0;
  let hiddenSteps = 0;
  let hiddenEnd = Number.NEGATIVE_INFINITY;

  const closeTurn = (final: boolean) => {
    const turn = items.slice(turnStart);
    let lastWork = -1;
    for (const [at, item] of turn.entries()) if (item.kind === "work") lastWork = at;
    for (const [at, item] of turn.entries()) {
      if (item.kind === "entry" && item.role === "answer" && at < lastWork) item.role = "narration";
    }
    const first = turn[0];
    const answered = turn.some((item) => item.kind === "entry" && item.role === "answer");
    if (final && running) return;
    if (first?.kind !== "entry" || first.entry.type !== "prompt" || first.entry.nudgeDeliveryId || !answered) return;
    const steps = turn.reduce((n, item) => n + (item.kind === "work" ? item.entries.filter(countsAsStep).length : 0), hiddenSteps);
    // A loop, not Math.max(...): spreading a long turn's timestamps overflows the call stack.
    let end = hiddenEnd;
    for (const item of turn) for (const e of item.kind === "work" ? item.entries : item.kind === "entry" ? [item.entry] : []) if (e.at != null && e.at > end) end = e.at;
    const start = first.entry.at;
    items.push({ kind: "turn", key: `turn:${first.entry.id}`, steps, durationMs: start != null && Number.isFinite(end) && end > start ? end - start : undefined });
  };

  // A result answers the call its id names: a running call's live output is placed before an earlier call's stored
  // result. A result with no id (older transcripts) answers the earliest call still waiting.
  const waiting: ChatEntry[] = [];
  // A task the agent made or offers gets its own row, so it shows where the reader hides tool calls.
  const addTask = (entry: ChatEntry) => {
    if (entry.type === "tool_call") waiting.push(entry);
    // A call's live output is not its answer: the stored result for the same call can follow in the same snapshot.
    if (entry.type !== "tool_result" || (entry.toolCallId && entry.status === "running")) return;
    const at = entry.toolCallId ? waiting.findIndex((c) => c.type === "tool_call" && c.toolId === entry.toolCallId) : 0;
    if (at < 0 || at >= waiting.length) return;
    const [call] = waiting.splice(at, 1);
    const task = createdTask(call, entry.text);
    const offer = task ? (offerOf(call) ?? { name: task.name, description: "" }) : entry.status === "ok" ? proposedTask(call) : null;
    // Keyed by the call, which is what the card remembers an offer's task under.
    if (offer) items.push({ kind: "task", key: `task:${call.id}`, offer, task: task ?? undefined });
  };

  for (const entry of entries) {
    if (!shown(entry)) {
      if (isWorkEntry(entry) && countsAsStep(entry)) hiddenSteps += 1;
      if (entry.at != null && entry.at > hiddenEnd) hiddenEnd = entry.at;
      addTask(entry);
      continue;
    }
    if (isWorkEntry(entry)) {
      const last = items[items.length - 1];
      if (last?.kind === "work") {
        last.entries.push(entry);
        last.live ||= isLiveWork(entry);
      } else {
        items.push({ kind: "work", key: entry.id, entries: [entry], live: isLiveWork(entry) });
      }
      addTask(entry);
      continue;
    }
    if (startsTurn(entry)) {
      if (items.length > turnStart) closeTurn(false);
      turnStart = items.length;
      hiddenSteps = 0;
      hiddenEnd = Number.NEGATIVE_INFINITY;
    }
    // The local nudge and its subsequent transcript entry are the same message inside this turn.
    const key = entry.type === "prompt" && entry.nudgeDeliveryId ? `nudge:${entry.nudgeDeliveryId}` : entry.id;
    items.push({ kind: "entry", key, entry, role: roleOf(entry) });
  }
  if (items.length > turnStart) closeTurn(true);
  return items;
}
