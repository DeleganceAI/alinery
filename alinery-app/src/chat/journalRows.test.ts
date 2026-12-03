import { describe, expect, it } from "vitest";
import { applyVinculumTranscript, type VinculumMessage } from "../chatTranscript";
import { journalItems } from "./journalRows";
import { ACTOR, type ChatEntry } from "./types";

const ask = (id: string, at: number, text = "do it"): ChatEntry => ({ id, at, actor: ACTOR.you, type: "prompt", text });
const say = (id: string, at: number, text = "ok"): ChatEntry => ({ id, at, actor: ACTOR.agent, type: "text", text });
const call = (id: string, at: number, status: "ok" | "running" | "error" = "ok"): ChatEntry => ({ id, at, actor: ACTOR.agent, type: "tool_call", tool: "bash", status });
const result = (id: string, at: number): ChatEntry => ({ id, at, actor: ACTOR.agent, type: "tool_result", tool: "bash", text: "out", status: "ok" });
const think = (id: string, at: number): ChatEntry => ({ id, at, actor: ACTOR.agent, type: "thinking", text: "hm" });

const shape = (entries: ChatEntry[], running = false) =>
  journalItems(entries, running).map((item) =>
    item.kind === "entry"
      ? `${item.role}:${item.key}`
      : item.kind === "work"
        ? `work:${item.entries.map((e) => e.id).join(",")}`
        : item.kind === "task"
          ? `task:${item.offer.name}`
          : `turn:${item.steps}:${item.durationMs}`,
  );

describe("journalItems", () => {
  it("folds each run of work into one strip, reads text before later work as narration, and closes the turn", () => {
    const entries = [ask("p", 0), think("t", 1000), call("c1", 2000), result("r1", 3000), say("n", 4000), call("c2", 5000), result("r2", 6000), say("a", 9000)];
    expect(shape(entries)).toEqual(["you:p", "work:t,c1,r1", "narration:n", "work:c2,r2", "answer:a", "turn:3:9000"]);
  });

  it("keeps every text of a turn with no work after it as the answer", () => {
    expect(shape([ask("p", 0), say("a1", 1), say("a2", 2), ask("q", 3), say("b", 4)])).toEqual(["you:p", "answer:a1", "answer:a2", "turn:0:2", "you:q", "answer:b", "turn:0:1"]);
  });

  it("gives a running last turn no footer, and its trailing text stays the answer until more work arrives", () => {
    expect(shape([ask("p", 0), call("c", 1, "running")], true)).toEqual(["you:p", "work:c"]);
    expect(journalItems([ask("p", 0), call("c", 1, "running")], true)[1]).toMatchObject({ kind: "work", live: true });
    expect(shape([ask("p", 0), call("c", 1), say("a", 2)], true)).toEqual(["you:p", "work:c", "answer:a"]);
  });

  it("gives no footer to a turn without its prompt, from an older page not loaded yet, or without an answer", () => {
    expect(shape([call("c", 1), say("a", 2)])).toEqual(["work:c", "answer:a"]);
    expect(shape([ask("p", 0), call("c", 1)])).toEqual(["you:p", "work:c"]);
  });

  it("splits work around an approval and keeps a queued follow-up inside its turn", () => {
    const approval: ChatEntry = { id: "ap", at: 2, actor: ACTOR.alinery, type: "approval", requestId: "r", action: "push", detail: "" };
    const queued: ChatEntry = { id: "f", at: 3, actor: ACTOR.you, type: "follow_up", text: "then test" };
    expect(shape([ask("p", 0), call("c1", 1), approval, queued, call("c2", 4), say("a", 5)])).toEqual(["you:p", "work:c1", "wait:ap", "you:f", "work:c2", "answer:a", "turn:2:5"]);
  });

  it("counts hidden work and its time in the footer without giving it a row", () => {
    const entries = [ask("p", 0), think("t", 1000), call("c1", 2000), result("r1", 3000), say("n", 4000), call("c2", 5000), result("r2", 9000), say("a", 6000)];
    const toolsHidden = (e: ChatEntry) => e.type !== "tool_call" && e.type !== "tool_result";
    expect(journalItems(entries, false, toolsHidden).map((i) => (i.kind === "turn" ? `turn:${i.steps}:${i.durationMs}` : i.key))).toEqual(["p", "t", "n", "a", "turn:3:9000"]);
    // Hidden work of one turn never leaks into the next.
    const next = journalItems([ask("p", 0), call("c", 1), say("a", 2), ask("q", 3), say("b", 4)], false, (e) => e.type !== "tool_call");
    expect(next.filter((i) => i.kind === "turn").map((i) => (i.kind === "turn" ? i.steps : 0))).toEqual([1, 0]);
  });
});

describe("journalItems task cards", () => {
  const create = { type: "toolCall", id: "c1", name: "mcp__alinery__alinery_create_task", arguments: { repo: "/r", name: "Fix login" } };
  const bash = { type: "toolCall", id: "c2", name: "bash", arguments: { command: "make" } };
  const created: VinculumMessage = {
    id: "r1",
    role: "toolResult",
    toolName: "mcp__alinery__alinery_create_task",
    toolCallId: "c1",
    content: [{ type: "text", text: '{"slug":"fix-login"}' }],
  };
  const cards = (messages: VinculumMessage[], shown?: (e: ChatEntry) => boolean) =>
    journalItems(applyVinculumTranscript(messages).entries, true, shown).flatMap((item) => (item.kind === "task" ? [{ key: item.key, task: item.task }] : []));
  const card = [{ key: "task:f:a1:tool:c1", task: { repoPath: "/r", slug: "fix-login", name: "Fix login" } }];
  const toolsHidden = (e: ChatEntry) => e.type !== "tool_call" && e.type !== "tool_result";

  it("attaches the created task to its own call when a later call's live output comes first", () => {
    // The daemon places a running call's output right after its assistant message, before stored results.
    const streaming: VinculumMessage[] = [
      { id: "u", role: "user", content: [{ type: "text", text: "go" }] },
      { id: "a1", role: "assistant", runningToolIds: ["c2"], content: [create, bash] },
      { id: "live:c2", role: "toolResult", streaming: true, toolName: "bash", toolCallId: "c2", content: [{ type: "text", text: "building" }] },
      created,
    ];
    expect(cards(streaming)).toEqual(card);
    expect(cards(streaming, toolsHidden)).toEqual(card);
  });

  it("attaches the created task to its own call when a replayed journal stores a later call's result first", () => {
    const replayed: VinculumMessage[] = [
      { id: "u", role: "user", content: [{ type: "text", text: "go" }] },
      { id: "a1", role: "assistant", content: [create, bash] },
      { id: "r2", role: "toolResult", toolName: "bash", toolCallId: "c2", content: [{ type: "text", text: "done" }] },
      created,
    ];
    expect(cards(replayed)).toEqual(card);
    expect(cards(replayed, toolsHidden)).toEqual(card);
  });

  it("keeps the card when a snapshot holds the creating call's live output and then its stored result", () => {
    const both: VinculumMessage[] = [
      { id: "u", role: "user", content: [{ type: "text", text: "go" }] },
      { id: "a1", role: "assistant", runningToolIds: ["c1"], content: [create] },
      { id: "live:c1", role: "toolResult", streaming: true, toolName: "mcp__alinery__alinery_create_task", toolCallId: "c1", content: [{ type: "text", text: "" }] },
      created,
    ];
    expect(cards(both)).toEqual(card);
    expect(cards(both, toolsHidden)).toEqual(card);
  });

  it("still pairs results without an id with the earliest waiting call", () => {
    const { toolCallId: _, ...unnamed } = created;
    const legacy: VinculumMessage[] = [{ id: "u", role: "user", content: [{ type: "text", text: "go" }] }, { id: "a1", role: "assistant", content: [create, bash] }, unnamed];
    expect(cards(legacy)).toEqual(card);
  });
});
