import { expect, test } from "bun:test";
import { STEP_MODE_NOTE_ENTRY } from "../../../shared/stepModeNotes.ts";
import { WRAP_UP_NUDGE_ENTRY } from "../../../shared/wrapUpNudge.ts";
import { appendEntryMessages, COMPACTION_ENTRY, failedTurnText, formatTranscript, retryNotice, transcriptSource, type TranscriptSource, type TranscriptToolSlot } from "./transcript.ts";

const SUMMARY_PREFIX = "The conversation history before this point was compacted into the following summary:\n\n<summary>\n";
const SUMMARY_SUFFIX = "\n</summary>";

function fromEntry(entry: { id: unknown; kind?: string; head?: unknown; data?: unknown; model?: unknown }): TranscriptSource[] {
  const messages: TranscriptSource[] = [];
  appendEntryMessages(messages, entry);
  return formatTranscript(messages);
}

const SIGNATURE = "secret-thinking-signature-do-not-show";

const stored = [
  transcriptSource("u1", { role: "user", content: "What is in this file?" }),
  transcriptSource("a1", {
    role: "assistant",
    content: [
      { type: "thinking", thinking: "Look at the file.", thinkingSignature: SIGNATURE },
      { type: "thinking", thinking: "hidden", thinkingSignature: SIGNATURE, redacted: true },
      { type: "text", text: "Reading it." },
      { type: "toolCall", id: "c1", name: "read", arguments: { path: "a.ts" } },
    ],
  }),
  transcriptSource("r1", {
    role: "toolResult",
    toolName: "read",
    toolCallId: "c1",
    isError: false,
    content: [{ type: "text", text: "export const n = 1;" }],
  }),
  transcriptSource(
    "live",
    {
      role: "assistant",
      content: [
        { type: "thinking", thinking: "Next", thinkingSignature: SIGNATURE },
        { type: "text", text: "And" },
      ],
    },
    true,
  ),
];

test("a stored turn and the live partial keep thinking, text, tool calls, and tool results", () => {
  const reply = formatTranscript(stored);
  expect(reply.map((message) => message.role)).toEqual(["user", "assistant", "toolResult", "assistant"]);
  expect(reply[1]).toMatchObject({
    id: "a1",
    content: [
      { type: "thinking", thinking: "Look at the file." },
      { type: "redactedThinking" },
      { type: "text", text: "Reading it." },
      { type: "toolCall", id: "c1", name: "read", arguments: { path: "a.ts" } },
    ],
  });
  expect(reply[2]).toMatchObject({ id: "r1", role: "toolResult", toolName: "read", toolCallId: "c1", content: [{ type: "text", text: "export const n = 1;" }] });
  expect(reply[3]).toMatchObject({ id: "live", streaming: true, content: [{ type: "thinking", thinking: "Next" }, { type: "text", text: "And" }] });
  expect(JSON.stringify(reply).includes(SIGNATURE)).toBe(false);
});

test("a running slot keeps the call running and carries its output; a finished call stays the stored result", () => {
  const tools: TranscriptToolSlot[] = [
    { callId: "c1", name: "read", status: "done", output: "should not repeat" },
    { callId: "c2", name: "bash", status: "running", output: "partial out" },
    { callId: "c3", name: "edit", status: "pending" },
  ];
  const messages = [
    transcriptSource("a1", {
      role: "assistant",
      content: [
        { type: "toolCall", id: "c1", name: "read", arguments: {} },
        { type: "toolCall", id: "c2", name: "bash", arguments: { command: "ls" } },
        { type: "toolCall", id: "c3", name: "edit", arguments: { path: "a.ts" } },
      ],
    }),
    transcriptSource("r1", { role: "toolResult", toolName: "read", toolCallId: "c1", content: [{ type: "text", text: "stored" }] }),
  ];
  const reply = formatTranscript(messages, tools);
  expect(reply[0]).toMatchObject({ runningToolIds: ["c2", "c3"] });
  expect(reply[1]).toMatchObject({ id: "live:c2", role: "toolResult", streaming: true, toolName: "bash", toolCallId: "c2", content: [{ type: "text", text: "partial out" }] });
  expect(reply[2]).toMatchObject({ id: "r1", content: [{ type: "text", text: "stored" }] });
  expect(JSON.stringify(reply).includes("should not repeat")).toBe(false);
});

test("each message carries when it was complete: a reply's start plus its duration", () => {
  const reply = formatTranscript([
    transcriptSource("u", { role: "user", content: "go", timestamp: 1000 }),
    transcriptSource("a", { role: "assistant", content: [{ type: "text", text: "done" }], timestamp: 2000, durationMs: 500 }),
    transcriptSource("b", { role: "assistant", content: [{ type: "text", text: "old" }] }),
  ]);
  expect(reply.map((message) => message.at)).toEqual([1000, 2500, undefined]);
});

test("a prompt's images ride as named parts, so an image-only send is still a row", () => {
  const reply = formatTranscript([
    transcriptSource("u1", {
      role: "user",
      content: [
        { type: "text", text: "what is this?" },
        { type: "image", data: "AAAA", mimeType: "image/png", name: "shot.png" },
        { type: "image", data: "BBBB", mimeType: "image/jpeg" },
      ],
    }),
    transcriptSource("u2", { role: "user", content: [{ type: "image", data: "CCCC", mimeType: "image/png", name: "only.png" }] }),
    transcriptSource("u3", { role: "user", content: [{ type: "text", text: "   " }] }),
  ]);
  expect(reply.map((message) => message.id)).toEqual(["u1", "u2"]);
  expect(reply[0]?.content).toEqual([
    { type: "text", text: "what is this?" },
    { type: "image", mimeType: "image/png", name: "shot.png" },
    { type: "image", mimeType: "image/jpeg" },
  ]);
  expect(reply[1]?.content).toEqual([{ type: "image", mimeType: "image/png", name: "only.png" }]);
  // The bytes stay on disk: the pane reads them back through BlobService.
  expect(JSON.stringify(reply).includes("AAAA")).toBe(false);
});

test("a compaction entry with a head marker is one compaction item and an unwrapped summary", () => {
  const reply = fromEntry({
    id: "c1",
    kind: COMPACTION_ENTRY,
    head: "kept",
    data: { reason: "threshold" },
    model: [{ role: "user", content: [{ type: "text", text: `${SUMMARY_PREFIX}inner summary${SUMMARY_SUFFIX}` }] }],
  });
  expect(reply).toEqual([{ id: "c1", role: "compaction", content: [{ type: "text", text: "inner summary" }], compactionReason: "threshold" }]);
  expect(reply.some((item) => item.role === "user")).toBe(false);
});

test("a compaction summary without the envelope keeps the stored text", () => {
  const reply = fromEntry({
    id: "c1",
    kind: COMPACTION_ENTRY,
    head: "kept",
    data: { reason: "manual" },
    model: [{ role: "user", content: [{ type: "text", text: "plain stored summary" }] }],
  });
  expect(reply).toEqual([{ id: "c1", role: "compaction", content: [{ type: "text", text: "plain stored summary" }], compactionReason: "manual" }]);
});

test("a compaction entry with no head marker stays a plain user row", () => {
  const wrapped = `${SUMMARY_PREFIX}hidden?${SUMMARY_SUFFIX}`;
  const reply = fromEntry({
    id: "c1",
    kind: COMPACTION_ENTRY,
    data: { reason: "threshold" },
    model: [{ role: "user", content: [{ type: "text", text: wrapped }] }],
  });
  expect(reply).toEqual([{ id: "c1", role: "user", content: [{ type: "text", text: wrapped }] }]);
});

test("a compaction item with a blank reason is still a compaction row", () => {
  const missing = fromEntry({
    id: "c1",
    kind: COMPACTION_ENTRY,
    head: "kept",
    data: {},
    model: [{ role: "user", content: [{ type: "text", text: "summary" }] }],
  });
  const blank = fromEntry({
    id: "c2",
    kind: COMPACTION_ENTRY,
    head: "kept",
    data: { reason: "" },
    model: [{ role: "user", content: [{ type: "text", text: "summary" }] }],
  });
  expect(missing[0]).toMatchObject({ role: "compaction", compactionReason: "" });
  expect(blank[0]).toMatchObject({ role: "compaction", compactionReason: "" });
});

test("whitespace-only assistant text is not a part; thinking and tool calls stay", () => {
  for (const blank of ["\n", "   "]) {
    const withWork = formatTranscript([
      transcriptSource("a", {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "Look at the file." },
          { type: "text", text: blank },
          { type: "toolCall", id: "c1", name: "read", arguments: { path: "a.ts" } },
        ],
      }),
    ]);
    expect(withWork).toHaveLength(1);
    expect(withWork[0]?.content).toEqual([
      { type: "thinking", thinking: "Look at the file." },
      { type: "toolCall", id: "c1", name: "read", arguments: { path: "a.ts" } },
    ]);
    expect(formatTranscript([transcriptSource("b", { role: "assistant", content: [{ type: "text", text: blank }] })])).toEqual([]);
    expect(formatTranscript([transcriptSource("c", { role: "assistant", content: [{ type: "text", text: blank }] }, true)])).toEqual([]);
  }
  const streaming = formatTranscript([
    transcriptSource(
      "live",
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "Next" },
          { type: "text", text: "\n" },
        ],
      },
      true,
    ),
  ]);
  expect(streaming).toEqual([{ id: "live", role: "assistant", streaming: true, content: [{ type: "thinking", thinking: "Next" }] }]);
});

test("a reply with real text still includes that text", () => {
  const reply = formatTranscript([
    transcriptSource(
      "a",
      {
        role: "assistant",
        content: [{ type: "text", text: "  Reading it.\n" }],
      },
      true,
    ),
  ]);
  expect(reply[0]).toMatchObject({ streaming: true, content: [{ type: "text", text: "  Reading it.\n" }] });
});

test("an ordinary user entry and a wrap-up nudge stay user rows", () => {
  const user = fromEntry({ id: "u1", kind: "pi.user", model: [{ role: "user", content: "hello" }] });
  const nudge = fromEntry({
    id: "n1",
    kind: WRAP_UP_NUDGE_ENTRY,
    data: { deliveryId: "d1" },
    model: [{ role: "user", content: [{ type: "text", text: "wrap up" }] }],
  });
  expect(user).toEqual([{ id: "u1", role: "user", content: [{ type: "text", text: "hello" }] }]);
  expect(nudge).toEqual([{ id: "n1", role: "user", content: [{ type: "text", text: "wrap up" }], nudgeDeliveryId: "d1" }]);
});

test("a toggle note entry carries its direction, and a malformed one degrades to a plain user row", () => {
  const note = fromEntry({ id: "t1", kind: STEP_MODE_NOTE_ENTRY, data: { direction: "continue", mutationId: "m1" }, model: [{ role: "user", content: "go on" }] });
  const reverse = fromEntry({ id: "t2", kind: STEP_MODE_NOTE_ENTRY, data: { direction: "wait" }, model: [{ role: "user", content: "hold" }] });
  const wrongDirection = fromEntry({ id: "t3", kind: STEP_MODE_NOTE_ENTRY, data: { direction: "sideways" }, model: [{ role: "user", content: "text" }] });
  const noData = fromEntry({ id: "t4", kind: STEP_MODE_NOTE_ENTRY, model: [{ role: "user", content: "text" }] });
  expect(note).toEqual([{ id: "t1", role: "user", content: [{ type: "text", text: "go on" }], stepModeNote: "continue" }]);
  expect(reverse).toEqual([{ id: "t2", role: "user", content: [{ type: "text", text: "hold" }], stepModeNote: "wait" }]);
  expect(wrongDirection).toEqual([{ id: "t3", role: "user", content: [{ type: "text", text: "text" }] }]);
  expect(noData).toEqual([{ id: "t4", role: "user", content: [{ type: "text", text: "text" }] }]);
});

test("a timeout is told in plain words; any other provider error stays the provider's", () => {
  expect(retryNotice("WebSocket idle timeout after 300000ms", 1)).toBe("The model did not respond for 5 minutes. Trying again (2 of 4).");
  expect(retryNotice("429 Too many requests", 3)).toBe("429 Too many requests. Trying again (4 of 4).");
  expect(failedTurnText("Request timed out.")).toBe("The model did not respond for 5 minutes. If this is a local model, it may still be loading.");
  expect(failedTurnText("401 Unauthorized")).toBe("401 Unauthorized");
});

test("a failed attempt promises another try only while Pi has one left, and only for an error Pi retries", () => {
  const lastErrors = new Map();
  const messages: TranscriptSource[] = [];
  const failed = (id: number, errorMessage: string) =>
    appendEntryMessages(messages, { id, byTaskId: "task" as never, model: [{ role: "assistant", content: [], stopReason: "error", errorMessage }] }, lastErrors);
  for (let id = 1; id <= 4; id++) failed(id, "WebSocket idle timeout after 300000ms");
  expect(messages.map((m) => m.retriedAttempt)).toEqual([1, 2, 3, undefined]);
  expect(formatTranscript(messages).map((m) => m.turnError)).toEqual([1, 2, 3].map((n) => retryNotice("idle timeout", n)));
  messages.length = 0;
  lastErrors.clear();
  failed(1, "400 Invalid request");
  expect(messages[0]?.retriedAttempt).toBeUndefined();
});
