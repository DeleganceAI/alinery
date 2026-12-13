import { describe, expect, it } from "vitest";
import { buildPromptMessage } from "./chat/attachments";
import { queuedLineOf, restoreAfterRejectedAbort } from "./chat/send";
import {
  appendHarnessNotice,
  appendOptimisticUser,
  applyFilePage,
  applyVinculumTranscript,
  type ChatTranscriptState,
  consumeQueueCue,
  emptyTranscript,
  mapHydratedMessage,
  type QueueAbortCue,
  reconcileQueued,
  settleRefusedSend,
} from "./chatTranscript";
import type { ChatMessage } from "./types";

describe("chatTranscript (live grok-4.6 / vinculum 18.1.10)", () => {
  it("hydrates journal rows without inventing timestamps", () => {
    const state = applyFilePage(
      emptyTranscript(),
      {
        start: 0,
        messages: [
          { rowId: "u1", role: "user", content: [{ type: "text", text: "hi" }] },
          {
            rowId: "a1",
            role: "assistant",
            content: [
              { type: "thinking", thinking: "plan" },
              { type: "text", text: "yo" },
            ],
          },
        ],
      },
      "initial",
    );
    expect(state.entries.map((e) => e.type)).toEqual(["prompt", "thinking", "text"]);
    // A row read off disk has no wall-clock we can trust, so it gets none rather than Date.now().
    expect(state.entries.every((e) => e.at == null)).toBe(true);
  });

  it("appends a host hatch notice without inventing a prompt", () => {
    const state = appendHarnessNotice(emptyTranscript(), "hatch", "Use Terminal to log in.");
    expect(state.entries).toEqual([expect.objectContaining({ type: "harness", event: "hatch", text: "Use Terminal to log in." })]);
    expect(state.notice).toBe("Use Terminal to log in.");
  });
});

describe("journal pages", () => {
  const msg = (rowId: string, role: "user" | "assistant" | "toolResult", text: string, extra = {}) => ({
    rowId,
    role,
    content: [{ type: "text" as const, text }],
    ...extra,
  });

  // hydrateEntries only branched on user and assistant, so every toolResult message fell through
  // with no entry pushed — 37 of 49 message rows in a real journal rendered as nothing.
  it("renders tool output instead of dropping it", () => {
    const state = applyFilePage(emptyTranscript(), { start: 0, messages: [msg("t1", "toolResult", "ls output", { toolName: "bash" })] }, "initial");
    expect(state.entries).toHaveLength(1);
    expect(state.entries[0]).toMatchObject({ type: "tool_result", tool: "bash", text: "ls output", status: "ok" });
  });

  it("marks a failed tool result", () => {
    const state = applyFilePage(emptyTranscript(), { start: 0, messages: [msg("t2", "toolResult", "boom", { toolName: "bash", isError: true })] }, "initial");
    expect(state.entries[0]).toMatchObject({ status: "error" });
  });

  // Entry ids must come from the Vinculum row, or prepending an older page renumbers every mounted row
  // and React remounts the whole journal.
  it("keeps entry ids stable when an older page is prepended", () => {
    const first = applyFilePage(emptyTranscript(), { start: 400, messages: [msg("b", "user", "second")] }, "initial");
    const idsBefore = first.entries.map((entry) => entry.id);
    const older = applyFilePage(first, { start: 0, messages: [msg("a", "user", "first")] }, "older");
    expect(older.entries.map((entry) => entry.id).slice(1)).toEqual(idsBefore);
    expect(older.entries.map((entry) => entry.id)).toEqual(["f:a", "f:b"]);
    expect(older.fileStart).toBe(0);
  });

  // The seam: the journal owns everything below it, the stream everything above.
  it("keeps live entries when a page lands", () => {
    const live = appendHarnessNotice(emptyTranscript(), "notice", "connected");
    expect(live.entries.every((entry) => !entry.id.startsWith("f:"))).toBe(true);
    const merged = applyFilePage(live, { start: 0, messages: [msg("a", "user", "from disk")] }, "initial");
    expect(merged.entries.map((entry) => entry.id.startsWith("f:"))).toEqual([true, false]);
  });

  it("tracks how far back the journal is loaded", () => {
    const state = applyFilePage(emptyTranscript(), { start: 900, messages: [] }, "initial");
    expect(state.fileStart).toBe(900);
  });
});

describe("queued panel reconciliation", () => {
  const waiting = { id: "7", mode: "followUp", text: "later", images: [] as { name: string; mimeType: string }[] };
  const pending = { ...waiting, origin: "pending" as const, stale: false };

  it("a frame without the queue field leaves the list untouched", () => {
    expect(reconcileQueued([pending], undefined)).toEqual([pending]);
    const held = applyVinculumTranscript({ messages: [], queued: [waiting] });
    const untouched = applyVinculumTranscript({ messages: [{ role: "user", content: [{ type: "text", text: "kept" }] }] }, held);
    expect(untouched.queued).toEqual(held.queued);
    expect(untouched.sessionMeta.queuedMessageCount).toBe(1);
  });

  it("an authoritative frame drops the server lines it omits but marks this client's own line stale", () => {
    const held = applyVinculumTranscript({ messages: [], queued: [waiting] });
    // The ghosts the rule exists for are server lines: the queue they described is gone.
    const dropped = applyVinculumTranscript({ messages: [], queued: [], queueAuthoritative: true }, held);
    expect(dropped.queued).toEqual([]);
    expect(dropped.sessionMeta.queuedMessageCount).toBe(0);
    // A line this client made and the daemon has not confirmed is spared instead: a reconnect's first read can land
    // before the send's commit, and dropping it would make the line blink out and back — what the no-blink rule prevents.
    const sent: ChatTranscriptState = { ...emptyTranscript(), queued: [pending], sessionMeta: { queuedMessageCount: 1 } };
    const spared = applyVinculumTranscript({ messages: [], queued: [], queueAuthoritative: true }, sent);
    expect(spared.queued).toEqual([{ ...pending, stale: true }]);
    expect(spared.sessionMeta.queuedMessageCount).toBe(1);
    // The ordinary stale-then-drop rule owns it from there: the next omission drops it.
    const gone = applyVinculumTranscript({ messages: [], queued: [], queueAuthoritative: true }, spared);
    expect(gone.queued).toEqual([]);
    // A frame that arrives while the send is still in flight still only marks the line stale.
    expect(reconcileQueued([pending], [])).toEqual([{ ...pending, stale: true }]);
  });

  it("an authoritative frame that carries no queue spares the same pending line and drops the same ghosts", () => {
    // Absence on the first frame of a connection means empty — but only the server's lines are the ghosts.
    const held = applyVinculumTranscript({ messages: [], queued: [waiting] });
    const cleared = applyVinculumTranscript({ messages: [], queueAuthoritative: true }, held);
    expect(cleared.queued).toEqual([]);
    const sent: ChatTranscriptState = { ...emptyTranscript(), queued: [pending], sessionMeta: { queuedMessageCount: 1 } };
    const spared = applyVinculumTranscript({ messages: [], queueAuthoritative: true }, sent);
    expect(spared.queued).toEqual([{ ...pending, stale: true }]);
  });

  it("drops the panel on a queue-less frame once the session reads as ended", () => {
    const held = applyVinculumTranscript({ messages: [], queued: [waiting] });
    const ended = applyVinculumTranscript({ messages: [{ role: "assistant", content: [{ type: "text", text: "done" }] }] }, held, { ended: true });
    expect(ended.queued).toEqual([]);
    expect(ended.sessionMeta.queuedMessageCount).toBe(0);
  });

  it("drops a withdrawn line on a queue-less abort frame and keeps it gone on the next queue-less frame", () => {
    const held = applyVinculumTranscript({ messages: [], queued: [waiting] });
    const abortFrame = applyVinculumTranscript({ messages: [{ role: "assistant", content: [{ type: "text", text: "stopped" }] }] }, held, { withdrawn: true });
    expect(abortFrame.queued).toEqual([]);
    expect(abortFrame.sessionMeta.queuedMessageCount).toBe(0);
    const further = applyVinculumTranscript({ messages: [{ role: "assistant", content: [{ type: "text", text: "stopped" }] }] }, abortFrame);
    expect(further.queued).toEqual([]);
    expect(further.sessionMeta.queuedMessageCount).toBe(0);
  });

  it("the coalesce window hides the empty queue and the withdrawn lines still do not come back", () => {
    const held = applyVinculumTranscript({ messages: [], queued: [waiting] });
    const cue: QueueAbortCue = { ended: false, withdrawn: true, settled: true };
    // `[] → [item] → []` inside one coalesce window: no frame ever says the queue emptied, so the fold says it for them.
    const abortFrame = applyVinculumTranscript({ messages: [{ role: "assistant", content: [{ type: "text", text: "stopped" }] }] }, held, consumeQueueCue(cue));
    expect(abortFrame.queued).toEqual([]);
    // Every frame after it omits the queue, and a queue-less frame never brings a line back.
    const omitted = applyVinculumTranscript({ messages: [{ role: "assistant", content: [{ type: "text", text: "streaming" }] }] }, abortFrame);
    expect(omitted.queued).toEqual([]);
    expect(omitted.sessionMeta.queuedMessageCount).toBe(0);
  });

  it("a withdrawal never removes a line this client made after the abort", () => {
    const sent: ChatTranscriptState = { ...emptyTranscript(), queued: [pending], sessionMeta: { queuedMessageCount: 1 } };
    const cue: QueueAbortCue = { ended: false, withdrawn: true, settled: true };
    const covered = applyVinculumTranscript({ messages: [{ role: "assistant", content: [{ type: "text", text: "streaming" }] }] }, sent, consumeQueueCue(cue));
    expect(covered.queued).toEqual([pending]);
    expect(covered.sessionMeta.queuedMessageCount).toBe(1);
  });

  it("an abort that rejects leaves no latch, so a later queue-less frame does not empty the list the server still holds", () => {
    const cue: QueueAbortCue = { ended: false, withdrawn: true, settled: false };
    const held = applyVinculumTranscript({ messages: [], queued: [waiting] });
    // The frames in flight at the abort are the cue's: it says the queue they describe is gone.
    const inflight = applyVinculumTranscript({ messages: [] }, held, consumeQueueCue(cue));
    expect(inflight.queued).toEqual([]);
    expect(cue.withdrawn).toBe(true);
    // The abort call rejected: it withdrew nothing, so every rejection path retracts the claim and puts the lines the
    // server still holds back. Its `finally` settles the cue either way.
    const restored = restoreAfterRejectedAbort(cue, inflight, held.queued);
    cue.settled = true;
    expect(restored.queued).toEqual([{ ...waiting, origin: "server", stale: false }]);
    expect(cue.withdrawn).toBe(false);
    // No frame will ever say the queue emptied — a rejected abort changes nothing, so the daemon sends none. Every
    // frame from here is queue-less, and none may take the lines back out.
    const later = applyVinculumTranscript({ messages: [{ role: "user", content: [{ type: "text", text: "later" }] }] }, restored, consumeQueueCue(cue));
    expect(later.queued).toEqual([{ ...waiting, origin: "server", stale: false }]);
    const stillLater = applyVinculumTranscript(
      {
        messages: [
          { role: "user", content: [{ type: "text", text: "later" }] },
          { role: "assistant", content: [{ type: "text", text: "streaming" }] },
        ],
      },
      later,
      consumeQueueCue(cue),
    );
    expect(stillLater.queued).toEqual([{ ...waiting, origin: "server", stale: false }]);
    expect(stillLater.sessionMeta.queuedMessageCount).toBe(1);
  });

  it("a line the client made after the abort survives every frame the cue covers, and the cue is gone after the settle", () => {
    const sent: ChatTranscriptState = { ...emptyTranscript(), queued: [pending], sessionMeta: { queuedMessageCount: 1 } };
    const cue: QueueAbortCue = { ended: false, withdrawn: true, settled: false };
    const streaming = { messages: [{ role: "assistant" as const, content: [{ type: "text" as const, text: "streaming" }] }] };
    expect(applyVinculumTranscript(streaming, sent, consumeQueueCue(cue)).queued).toEqual([pending]);
    cue.settled = true;
    expect(applyVinculumTranscript(streaming, sent, consumeQueueCue(cue)).queued).toEqual([pending]);
    expect(cue.withdrawn).toBe(false);
    expect(applyVinculumTranscript(streaming, sent, consumeQueueCue(cue)).queued).toEqual([pending]);
  });

  it("queuedMessageCount follows the list, including 0", () => {
    const held = applyVinculumTranscript({ messages: [], queued: [waiting] });
    expect(held.sessionMeta.queuedMessageCount).toBe(1);
    const emptied = applyVinculumTranscript({ messages: [], queued: [] }, held);
    expect(emptied.queued).toEqual([]);
    expect(emptied.sessionMeta.queuedMessageCount).toBe(0);
  });

  it("a frame with the queue updates the list by id and the count follows it", () => {
    const first = applyVinculumTranscript({ messages: [], queued: [waiting] });
    expect(first.queued).toEqual([{ ...waiting, origin: "server", stale: false }]);
    expect(first.sessionMeta.queuedMessageCount).toBe(1);
    const second = applyVinculumTranscript({ messages: [], queued: [{ ...waiting, mode: "steer", text: "stop", images: [{ name: "shot.png", mimeType: "image/png" }] }] }, first);
    expect(second.queued).toEqual([{ id: "7", mode: "steer", text: "stop", images: [{ name: "shot.png", mimeType: "image/png" }], origin: "server", stale: false }]);
    expect(second.sessionMeta.queuedMessageCount).toBe(1);
  });

  it("two identical sentences stay two lines and a server frame adds no third", () => {
    const lines = [
      { ...pending, id: "1" },
      { ...pending, id: "2" },
    ];
    const next = reconcileQueued(lines, [
      { ...waiting, id: "1" },
      { ...waiting, id: "2" },
    ]);
    expect(next.map((line) => line.id)).toEqual(["1", "2"]);
    expect(next.every((line) => line.origin === "server" && line.text === "later")).toBe(true);
  });

  it("a frame arriving as the send returns leaves exactly one line and never blanks", () => {
    const early = reconcileQueued([pending], []);
    expect(early).toEqual([{ ...pending, stale: true }]);
    const confirmed = reconcileQueued(early, [waiting]);
    expect(confirmed).toEqual([{ ...waiting, origin: "server", stale: false }]);
  });

  it("delivery removes the line and adds one ordinary user message in a single fold", () => {
    const held = { ...emptyTranscript(), queued: [pending], sessionMeta: { queuedMessageCount: 1 } };
    const placed = applyVinculumTranscript({ messages: [{ role: "user", content: [{ type: "text", text: "later" }] }], queued: [] }, held);
    expect(placed.queued).toEqual([]);
    expect(placed.sessionMeta.queuedMessageCount).toBe(0);
    expect(placed.entries.filter((entry) => entry.type === "prompt" || entry.type === "follow_up").map((entry) => entry.type)).toEqual(["prompt"]);
  });

  it("the delivery-race frame removes a pending line immediately", () => {
    const raced = reconcileQueued([pending], [], [{ text: "later", images: [] }]);
    expect(raced).toEqual([]);
  });

  it("a placement is recognised when the streaming partial settles in the same fold", () => {
    // A real turn boundary: the assistant's partial settles in the same commit window as the placement, and the daemon
    // coalesces the two reads into one frame — so the message before the placed one changed too.
    const held: ChatTranscriptState = {
      ...emptyTranscript(),
      messages: [
        { role: "user", content: [{ type: "text", text: "seeded" }] },
        { role: "assistant", content: [{ type: "text", text: "work" }], streaming: true },
      ],
      queued: [pending],
      sessionMeta: { queuedMessageCount: 1 },
    };
    const placed = applyVinculumTranscript(
      {
        messages: [
          { role: "user", content: [{ type: "text", text: "seeded" }] },
          { role: "assistant", content: [{ type: "text", text: "working on it" }] },
          { role: "user", content: [{ type: "text", text: "later" }] },
        ],
        queued: [],
      },
      held,
    );
    // The line the placement became is gone at once — not marked stale, which would leave a phantom panel line for a
    // message already in the thread and keep the count at one.
    expect(placed.queued).toEqual([]);
    expect(placed.sessionMeta.queuedMessageCount).toBe(0);
  });

  it("a coalesced delivery that appends the reply behind the placed message still removes the line", () => {
    // The inbox emptied and the placement and the reply it started landed inside one coalesce window, so this +2 fold
    // is the last frame the daemon ever sends for the queue: the line it did not recognise would go stale and stay —
    // the phantom "Queued · 1" the panel kept for a message already in the thread.
    const held: ChatTranscriptState = {
      ...emptyTranscript(),
      messages: [{ role: "user", content: [{ type: "text", text: "seeded" }] }],
      queued: [pending],
      sessionMeta: { queuedMessageCount: 1 },
    };
    const placed = applyVinculumTranscript(
      {
        messages: [
          { role: "user", content: [{ type: "text", text: "seeded" }] },
          { role: "user", content: [{ type: "text", text: "later" }] },
          { role: "assistant", content: [{ type: "text", text: "the reply" }] },
        ],
        queued: [],
      },
      held,
    );
    expect(placed.queued).toEqual([]);
    expect(placed.sessionMeta.queuedMessageCount).toBe(0);
  });

  it("a replace-shaped delivering fold — the partial settles and two messages place in one frame — removes the line", () => {
    // The daemon's frame covers from the streaming row's index, so the client's list changes at the end and grows by
    // two: the settle takes the one allowed difference, and the placed message and the reply follow as the append.
    const held: ChatTranscriptState = {
      ...emptyTranscript(),
      messages: [
        { role: "user", content: [{ type: "text", text: "seeded" }] },
        { role: "assistant", content: [{ type: "text", text: "work" }], streaming: true },
      ],
      queued: [pending],
      sessionMeta: { queuedMessageCount: 1 },
    };
    const placed = applyVinculumTranscript(
      {
        messages: [
          { role: "user", content: [{ type: "text", text: "seeded" }] },
          { role: "assistant", content: [{ type: "text", text: "working on it" }] },
          { role: "user", content: [{ type: "text", text: "later" }] },
          { role: "assistant", content: [{ type: "text", text: "the reply" }] },
        ],
        queued: [],
      },
      held,
    );
    expect(placed.queued).toEqual([]);
    expect(placed.sessionMeta.queuedMessageCount).toBe(0);
  });

  it("two placements coalesced into one fold remove two lines, one per message", () => {
    const lines = [
      { ...pending, id: "1", text: "first" },
      { ...pending, id: "2", text: "second" },
    ];
    const placed = applyVinculumTranscript(
      {
        messages: [
          { role: "user", content: [{ type: "text", text: "first" }] },
          { role: "user", content: [{ type: "text", text: "second" }] },
        ],
        queued: [],
      },
      { ...emptyTranscript(), queued: lines, sessionMeta: { queuedMessageCount: 2 } },
    );
    expect(placed.queued).toEqual([]);
    expect(placed.sessionMeta.queuedMessageCount).toBe(0);
  });

  it("a line built from a file attachment's prepared message is removed by the frame that places it", () => {
    // The chat thread builds its line from the prepared message, so the line carries the send's own file trailers.
    const prepared = buildPromptMessage("see", [{ name: "notes.pdf" }], "/repo/.alinery/sessions/s1.attachments");
    const line = queuedLineOf({ submissionId: "7" }, prepared, []);
    const held = { ...emptyTranscript(), queued: [{ ...line, origin: "pending" as const, stale: false }], sessionMeta: { queuedMessageCount: 1 } };
    const placed = applyVinculumTranscript({ messages: [{ role: "user", content: [{ type: "text", text: prepared }] }], queued: [] }, held);
    // Gone in the fold that places it — not marked stale, which would keep it until a later frame carries the queue.
    expect(placed.queued).toEqual([]);
    expect(placed.sessionMeta.queuedMessageCount).toBe(0);
    expect(placed.entries.filter((entry) => entry.type === "prompt").map((entry) => entry.type)).toEqual(["prompt"]);
  });

  it("a frame that appends another window's placed message leaves this client's unconfirmed line", () => {
    const held: ChatTranscriptState = {
      ...emptyTranscript(),
      messages: [{ role: "user", content: [{ type: "text", text: "seeded" }] }],
      queued: [pending],
      sessionMeta: { queuedMessageCount: 1 },
    };
    // Another window's item is placed; the frame's read predates this window's commit, so its queue omits this line.
    const placed = applyVinculumTranscript(
      {
        messages: [
          { role: "user", content: [{ type: "text", text: "seeded" }] },
          { role: "user", content: [{ type: "text", text: "the other window" }] },
        ],
        queued: [],
      },
      held,
    );
    expect(placed.queued.map((line) => line.id)).toEqual(["7"]);
    expect(placed.sessionMeta.queuedMessageCount).toBe(1);
  });

  it("a frame that places an earlier item and carries a shorter queue leaves the line it never delivered", () => {
    const held: ChatTranscriptState = {
      ...emptyTranscript(),
      messages: [{ role: "user", content: [{ type: "text", text: "seeded" }] }],
      queued: [
        { ...waiting, id: "1", origin: "server", stale: false },
        { ...waiting, id: "2", origin: "server", stale: false },
        { ...pending, id: "3", text: "and this too" },
      ],
      sessionMeta: { queuedMessageCount: 3 },
    };
    const placed = applyVinculumTranscript(
      {
        messages: [
          { role: "user", content: [{ type: "text", text: "seeded" }] },
          { role: "user", content: [{ type: "text", text: "later" }] },
        ],
        queued: [{ ...waiting, id: "2" }],
      },
      held,
    );
    // The frame placed the first item and still carries the second; the third was never delivered.
    expect(placed.queued.map((line) => line.id)).toEqual(["2", "3"]);
  });

  it("a replace fold that ends on a user message and is shorter than the last state drops no client line", () => {
    const held: ChatTranscriptState = {
      ...emptyTranscript(),
      messages: [
        { role: "user", content: [{ type: "text", text: "seeded" }] },
        { role: "assistant", content: [{ type: "text", text: "one" }] },
        { role: "assistant", content: [{ type: "text", text: "two" }] },
      ],
      queued: [pending],
      sessionMeta: { queuedMessageCount: 1 },
    };
    // A replay after a reconnect, or a `replace` from an earlier index: not one new message at the end.
    const replaced = applyVinculumTranscript(
      {
        messages: [
          { role: "user", content: [{ type: "text", text: "seeded" }] },
          { role: "user", content: [{ type: "text", text: "later" }] },
        ],
        queued: [],
      },
      held,
    );
    expect(replaced.queued.map((line) => line.id)).toEqual(["7"]);
  });
});

describe("chat attachments", () => {
  const imagePart = { type: "image", mimeType: "image/png", data: "aa" };

  it("maps image parts instead of dropping them", () => {
    const mapped = mapHydratedMessage({
      role: "user",
      content: [{ type: "text", text: "look" }, imagePart],
    });
    expect(mapped?.content).toEqual([
      { type: "text", text: "look" },
      { type: "image", mimeType: "image/png", data: "aa" },
    ]);
  });

  it("keeps the name of a prompt image and gives it no src, so the pane reads the copy back", () => {
    const mapped = mapHydratedMessage({
      role: "user",
      rowId: "u1",
      content: [
        { type: "text", text: "look" },
        { type: "image", mimeType: "image/png", name: "shot.png" },
      ],
    });
    expect(mapped?.content).toEqual([
      { type: "text", text: "look" },
      { type: "image", mimeType: "image/png", name: "shot.png" },
    ]);
    const state = applyFilePage(emptyTranscript(), { start: 0, messages: mapped ? [mapped] : [] }, "initial");
    const entry = state.entries[0];
    expect(entry && "attachments" in entry && entry.attachments).toEqual([{ kind: "image", name: "shot.png", mimeType: "image/png" }]);
  });

  it("names an image the transcript carried without one, leaving it unreadable rather than guessed", () => {
    const state = applyFilePage(emptyTranscript(), { start: 0, messages: [{ role: "user", rowId: "u1", content: [{ type: "image", mimeType: "image/png" }] }] }, "initial");
    const entry = state.entries[0];
    expect(entry && "attachments" in entry && entry.attachments).toEqual([{ kind: "image", name: "", mimeType: "image/png" }]);
  });

  it("still drops unknown content types", () => {
    const mapped = mapHydratedMessage({
      role: "assistant",
      content: [{ type: "video", mimeType: "video/mp4" }],
    });
    expect(mapped?.content).toEqual([]);
  });

  it("hydrates a user message with text and an image into a prompt with a data URL", () => {
    const mapped = mapHydratedMessage({
      role: "user",
      rowId: "u1",
      content: [{ type: "text", text: "look" }, imagePart],
    });
    expect(mapped).not.toBeNull();
    const state = applyFilePage(emptyTranscript(), { start: 0, messages: mapped ? [mapped] : [] }, "initial");
    expect(state.entries).toHaveLength(1);
    const entry = state.entries[0];
    expect(entry).toMatchObject({ type: "prompt", text: "look" });
    expect(entry && "attachments" in entry && entry.attachments).toEqual([{ kind: "image", name: expect.any(String), mimeType: "image/png", src: "data:image/png;base64,aa" }]);
  });

  it("turns trailer-only user text into file chips and strips trailers from the caption", () => {
    const state = applyFilePage(
      emptyTranscript(),
      {
        start: 0,
        messages: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: "Attached file: /repo/.alinery/tasks/task/artifacts/attachments/notes.pdf",
              },
            ],
          },
        ],
      },
      "initial",
    );
    const entry = state.entries[0];
    expect(entry).toMatchObject({ type: "prompt", text: "" });
    expect(entry && "attachments" in entry && entry.attachments).toEqual([{ kind: "file", name: "notes.pdf" }]);
  });

  it("preserves attachments on an optimistic user row", () => {
    const attachments = [{ kind: "image" as const, name: "shot.png", mimeType: "image/png", src: "blob:1" }];
    const next = appendOptimisticUser(emptyTranscript(), "hi", "prompt", undefined, attachments);
    const entry = next.entries[0];
    expect(entry).toMatchObject({ type: "prompt", text: "hi" });
    expect(entry && "attachments" in entry && entry.attachments).toEqual(attachments);
  });
});

describe("settleRefusedSend", () => {
  const journalMessage: ChatMessage = { rowId: "u1", role: "user", content: [{ type: "text", text: "continue" }] };
  const sent = (text: string, kind: "prompt" | "follow_up" = "prompt") => {
    const state = appendOptimisticUser(emptyTranscript(), text, kind);
    return { state, id: state.entries[state.entries.length - 1]?.id ?? "" };
  };
  const userRows = (state: ChatTranscriptState) => state.entries.flatMap((entry) => (entry.type === "prompt" || entry.type === "follow_up" ? [entry] : []));

  it("takes a refused send back without leaving the user bubble behind", () => {
    const { state, id } = sent("keep me");
    const next = settleRefusedSend({ ...state, pendingTurn: true }, id, "keep me", true);
    expect(next.entries).toEqual([]);
    expect(next.messages).toEqual([]);
    expect(next.pendingTurn).toBe(false);
  });

  it("takes back only its own message, never one Vinculum wrote with the same words", () => {
    const journal = applyFilePage(emptyTranscript(), { start: 0, messages: [journalMessage] }, "initial");
    const state = appendOptimisticUser(journal, "continue", "prompt");
    const next = settleRefusedSend(state, "e1", "continue", true);
    expect(next.messages.map((message) => message.rowId)).toEqual(["u1"]);
    expect(next.entries.map((entry) => entry.id)).toEqual(["f:u1"]);
    // Nothing to take back: the journal's row is not this send's.
    expect(settleRefusedSend(journal, null, "continue", true).messages).toEqual(journal.messages);
  });

  it("keeps the row as not sent, in place and with its attachments, when the composer cannot take the text back", () => {
    const attachments = [{ kind: "file" as const, name: "notes.pdf" }];
    const first = appendOptimisticUser(emptyTranscript(), "A", "prompt", undefined, attachments);
    const second = appendOptimisticUser(first, "B", "prompt");
    const next = settleRefusedSend(second, "e1", "A", false);
    expect(next.entries.map((entry) => entry.id)).toEqual(["e1", "e2"]);
    expect(next.entries[0]).toMatchObject({ type: "prompt", text: "A", failed: true, attachments });
    expect(next.entries[1]).toMatchObject({ type: "prompt", text: "B" });
    expect(userRows(next)[1]?.failed).toBeUndefined();
    expect(next.messages.map((message) => (message.content[0] as { text: string }).text)).toEqual(["B"]);
  });

  it("turns a refused follow-up and a refused slash command into a not-sent prompt", () => {
    const queued = sent("later", "follow_up");
    expect(settleRefusedSend(queued.state, queued.id, "later", false).entries[0]).toMatchObject({ type: "prompt", text: "later", failed: true });
    const slash = appendOptimisticUser(emptyTranscript(), "/skill:review the diff", "slash", { name: "skill:review", args: "the diff" });
    const next = settleRefusedSend(slash, "e1", "/skill:review the diff", false);
    expect(next.entries).toHaveLength(1);
    expect(next.entries[0]).toMatchObject({ id: "e1", type: "prompt", text: "/skill:review the diff", failed: true });
  });

  it("appends a not-sent row when the refusal beat the write's ack, and has nothing to take back", () => {
    const earlier = sent("continue").state;
    const appended = settleRefusedSend(earlier, null, "continue", false);
    expect(userRows(appended).map((entry) => entry.failed)).toEqual([undefined, true]);
    expect(appended.messages).toEqual(earlier.messages);
    expect(settleRefusedSend(earlier, null, "continue", true).entries).toEqual(earlier.entries);
  });

  it("counts a row only while it is still this send's: an id left over from before a rebuild is absent", () => {
    // A rebuild restarts ids, so `e1` can now be any row: a different prompt, a failed one, a command.
    const other = sent("something else").state;
    expect(settleRefusedSend(other, "e1", "continue", true).entries).toEqual(other.entries);
    const next = settleRefusedSend(other, "e1", "continue", false);
    expect(userRows(next).map((entry) => [entry.text, entry.failed])).toEqual([
      ["something else", undefined],
      ["continue", true],
    ]);
    const failedAlready = settleRefusedSend(sent("continue").state, "e1", "continue", false);
    expect(userRows(settleRefusedSend(failedAlready, "e1", "continue", false)).map((entry) => entry.failed)).toEqual([true, true]);
    const command = appendOptimisticUser(emptyTranscript(), "/compact", "slash", { name: "compact" });
    expect(userRows(settleRefusedSend(command, "e1", "/skill:x", false)).map((entry) => entry.text)).toEqual(["/skill:x"]);
    expect(settleRefusedSend(command, "e1", "/skill:x", false).entries[0]).toMatchObject({ type: "slash", name: "compact" });
  });
});

describe("applyVinculumTranscript", () => {
  const reply = [
    { id: "u1", role: "user", content: [{ type: "text", text: "hi" }] },
    {
      id: "live",
      role: "assistant",
      streaming: true,
      content: [
        { type: "thinking", thinking: "plan" },
        { type: "redactedThinking" },
        { type: "text", text: "Hel" },
        { type: "toolCall", id: "c1", name: "read", arguments: { path: "a.ts" } },
      ],
    },
  ];

  it("builds thinking, tool-call, and tool-result rows, and a longer partial keeps the earlier row ids", () => {
    const state = applyVinculumTranscript(reply);
    expect(state.entries.map((entry) => entry.type)).toEqual(["prompt", "thinking", "redacted_thinking", "text", "tool_call"]);
    expect(state.entries[1]).toMatchObject({ id: "f:live:thinking:0", type: "thinking", text: "plan", streaming: true });
    expect(state.entries[4]).toMatchObject({ id: "f:live:tool:c1", type: "tool_call", tool: "read", status: "generating", args: '{"path":"a.ts"}' });
    const ids = state.entries.map((entry) => entry.id);

    const grown = applyVinculumTranscript([
      reply[0],
      {
        ...reply[1],
        content: [
          { type: "thinking", thinking: "plan" },
          { type: "redactedThinking" },
          { type: "text", text: "Hello" },
          { type: "toolCall", id: "c1", name: "read", arguments: { path: "a.ts" } },
        ],
      },
    ]);
    expect(grown.entries.map((entry) => entry.id)).toEqual(ids);
    expect(grown.entries[3]).toMatchObject({ id: "f:live:text:0", text: "Hello" });
  });

  it("stamps each entry with when its message was complete", () => {
    const state = applyVinculumTranscript([
      { id: "u", role: "user", at: 1000, content: [{ type: "text", text: "go" }] },
      { id: "a", role: "assistant", at: 5000, content: [{ type: "toolCall", id: "c", name: "read" }] },
      { id: "r", role: "toolResult", at: 6000, toolCallId: "c", toolName: "read", content: [{ type: "text", text: "x" }] },
    ]);
    expect(state.entries.map((entry) => entry.at)).toEqual([1000, 5000, 6000]);
  });

  it("keeps a committed tool call running while its slot has output", () => {
    const state = applyVinculumTranscript([
      {
        id: "a1",
        role: "assistant",
        runningToolIds: ["c2"],
        content: [
          { type: "text", text: "Running." },
          { type: "toolCall", id: "c1", name: "read", arguments: {} },
          { type: "toolCall", id: "c2", name: "bash", arguments: { command: "ls" } },
        ],
      },
      { id: "r1", role: "toolResult", toolName: "read", toolCallId: "c1", content: [{ type: "text", text: "stored" }] },
      { id: "live:c2", role: "toolResult", streaming: true, toolName: "bash", toolCallId: "c2", content: [{ type: "text", text: "partial out" }] },
    ]);
    const calls = state.entries.flatMap((entry) => (entry.type === "tool_call" ? [{ id: entry.id, status: entry.status, tool: entry.tool }] : []));
    expect(calls).toEqual([
      { id: "f:a1:tool:c1", status: "ok", tool: "read" },
      { id: "f:a1:tool:c2", status: "running", tool: "bash" },
    ]);
    expect(state.entries.filter((entry) => entry.type === "tool_result")).toMatchObject([
      { id: "f:r1", tool: "read", text: "stored", status: "ok" },
      { id: "f:live:c2", tool: "bash", text: "partial out", status: "running" },
    ]);
  });

  it("keeps the model and thinking level when a later poll only appends a message", () => {
    const controls = { model: "xai/grok-4.6", thinking: "high", thinking_levels: ["off", "low", "high"] };
    const first = applyVinculumTranscript({ messages: [reply[0]], ...controls });
    expect(first.sessionMeta).toMatchObject({ model: "xai/grok-4.6", thinking: "high", thinkingLevels: ["off", "low", "high"] });
    const second = applyVinculumTranscript({ messages: [...reply], ...controls });
    expect(second.messages).toHaveLength(2);
    expect(second.sessionMeta).toMatchObject({ model: "xai/grok-4.6", thinking: "high", thinkingLevels: ["off", "low", "high"] });
    const quiet = applyVinculumTranscript({ messages: [reply[0]], model: "alinery/DeepSeek", thinking: "off", thinking_levels: [] });
    expect(quiet.sessionMeta.thinking).toBe("off");
    expect(quiet.sessionMeta.thinkingLevels).toEqual([]);
  });
});

describe("applyVinculumTranscript context usage", () => {
  it("takes the daemon's context tokens and limit, and leaves both-zero (a daemon that does not report it) unset", () => {
    const reported = applyVinculumTranscript({ messages: [], model: "p/m", context_tokens: 20_000, context_window: 120_000 });
    expect(reported.sessionMeta.contextUsage).toEqual({ tokens: 20_000, contextWindow: 120_000 });
    const silent = applyVinculumTranscript({ messages: [], model: "p/m", context_tokens: 0, context_window: 0 });
    expect(silent.sessionMeta.contextUsage).toBeUndefined();
  });
});

describe("compaction hydration", () => {
  it("turns one compaction message into one compaction entry and keeps earlier user text", () => {
    const state = applyVinculumTranscript([
      { id: "u1", role: "user", content: [{ type: "text", text: "earlier question\n\nAttached: notes.md" }] },
      { id: "c1", role: "compaction", compactionReason: "threshold", content: [{ type: "text", text: "folded summary\n\nAttached: secret.md" }] },
    ]);
    const compaction = state.entries.filter((entry) => entry.type === "compaction");
    expect(compaction).toEqual([
      { id: "f:c1", actor: { kind: "harness", name: "Vinculum" }, type: "compaction", text: "folded summary\n\nAttached: secret.md", reason: "threshold" },
    ]);
    expect(state.entries.filter((entry) => entry.type === "prompt")).toHaveLength(1);
    expect(state.entries.some((entry) => entry.type === "prompt" && "attachments" in entry)).toBe(false);
    expect(JSON.stringify(compaction)).not.toContain("attachments");
  });
});

describe("tool-call evidence across snapshots and pages", () => {
  const call = { id: "a", role: "assistant", content: [{ type: "toolCall", id: "c", name: "write", arguments: {} }] };
  const result = { id: "r", role: "toolResult", toolCallId: "c", content: [{ type: "text", text: "done" }] };

  it("resolves coalesced final frames without prior state and gives active IDs precedence over generation", () => {
    expect(applyVinculumTranscript([call, result]).entries[0]).toMatchObject({ status: "ok" });
    expect(applyVinculumTranscript([{ ...call, streaming: true, runningToolIds: ["c"] }]).entries[0]).toMatchObject({ status: "running" });
    const missingId = { ...call, streaming: true, runningToolIds: ["c"], content: [{ type: "toolCall", name: "write", arguments: {} }] };
    expect(applyVinculumTranscript([missingId]).entries[0]).toMatchObject({ status: "generating" });
    expect(applyVinculumTranscript([{ ...call, turnError: "generation failed" }]).entries).toMatchObject([{ status: "unconfirmed" }, { type: "error", text: "generation failed" }]);
    expect(applyVinculumTranscript([]).entries).toEqual([]);
  });

  it("stays neutral with only the call page, then resolves once the result's page and the call's page are both loaded", () => {
    const a = mapHydratedMessage(call, "a");
    const r = mapHydratedMessage(result, "r");
    if (!a || !r) throw new Error("Invalid call/result fixture");
    expect(applyFilePage(emptyTranscript(), { start: 1, messages: [a] }, "initial").entries[0]).toMatchObject({ status: "unconfirmed" });
    const onlyResult = applyFilePage(emptyTranscript(), { start: 1, messages: [r] }, "initial");
    const loaded = applyFilePage(onlyResult, { start: 0, messages: [a] }, "older");
    expect(loaded.entries[0]).toMatchObject({ status: "ok", toolId: "c" });
    expect(loaded.entries).toEqual(applyVinculumTranscript([call, result]).entries);
  });
});
