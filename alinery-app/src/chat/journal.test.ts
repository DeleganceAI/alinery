import { describe, expect, it } from "vitest";
import { formatComposerStats, formatContextUsage, formatDuration } from "./format";
import { explodeAssistantParts, resolveToolCallStatuses, toolResultsByCall } from "./journal";
import { collectLiveSubagents } from "./subagents";
import { ACTOR, type ChatEntry, subagent } from "./types";

describe("formatDuration", () => {
  it("uses ms then seconds", () => {
    expect(formatDuration(82)).toBe("82ms");
    expect(formatDuration(1180)).toBe("1.2s");
    expect(formatDuration(14600)).toBe("15s");
  });
});

describe("formatContextUsage", () => {
  it("renders used/window in thousands", () => {
    expect(formatContextUsage(19200, 128000)).toBe("19.2k/128k (15%)");
    expect(formatContextUsage(undefined, 128000)).toBe("");
  });

  it("shows accumulated tokens when the context limit is unknown", () => {
    expect(formatContextUsage(19200, 0)).toBe("19.2k/?");
    expect(formatContextUsage(850)).toBe("850/?");
  });
});

describe("formatComposerStats", () => {
  it("formats the draft as a locale char count", () => {
    expect(formatComposerStats(128)).toBe("128 chars");
    expect(formatComposerStats(0)).toBe("0 chars");
  });
});

describe("explodeAssistantParts", () => {
  it("keeps thinking, text, and toolCall as sibling rows", () => {
    const rows = explodeAssistantParts(
      [
        { type: "thinking", thinking: "plan", streaming: true },
        { type: "text", text: "323" },
        { type: "toolCall", id: "t1", name: "read", args: { path: "a.ts" } },
      ],
      (key) => key,
      1,
      false,
    );
    expect(rows.map((r) => r.type)).toEqual(["thinking", "text", "tool_call"]);
    expect(rows[0]).toMatchObject({ type: "thinking", text: "plan", streaming: true });
    expect(rows[1]).toMatchObject({ type: "text", text: "323" });
    expect(rows[2]).toMatchObject({ type: "tool_call", tool: "read", target: "a.ts", status: "unconfirmed" });
  });

  it("does not make a reply row for blank assistant text, and still does for a real reply", () => {
    const blank = explodeAssistantParts(
      [
        { type: "thinking", thinking: "plan" },
        { type: "text", text: "\n" },
        { type: "text", text: "   " },
        { type: "toolCall", id: "c1", name: "read", args: { path: "a.ts" } },
        { type: "toolResult", body: "export const n = 1;" },
      ],
      (key) => key,
      1,
      false,
    );
    expect(blank.map((row) => row.type)).toEqual(["thinking", "tool_call", "tool_result"]);
    expect(blank.some((row) => row.type === "text")).toBe(false);

    const kept = explodeAssistantParts([{ type: "text", text: "  Reading it.\n", streaming: true }], (key) => key, 1, false);
    expect(kept).toMatchObject([{ type: "text", text: "  Reading it.\n", streaming: true }]);
    expect(explodeAssistantParts([{ type: "text", text: "\n", streaming: true }], (key) => key, 1, false)).toEqual([]);
    expect(
      explodeAssistantParts(
        [
          { type: "text", text: "\n" },
          { type: "text", text: "kept" },
        ],
        (key) => key,
        1,
        false,
      ),
    ).toMatchObject([{ id: "text:1", text: "kept" }]);
  });

  it("reuses ids so a later snapshot patches in place", () => {
    const first = explodeAssistantParts([{ type: "thinking", thinking: "a", streaming: true }], (key) => key, 1, false);
    const second = explodeAssistantParts([{ type: "thinking", thinking: "ab" }], (key) => key, 1, true);
    expect(first[0].id).toBe(second[0].id);
    expect(second[0]).toMatchObject({ type: "thinking", text: "ab", aborted: true });
  });
});

describe("collectLiveSubagents", () => {
  it("keeps spawned/running/waiting and drops completed", () => {
    const entries: ChatEntry[] = [
      {
        id: "1",
        actor: subagent("plan"),
        type: "subagent_status",
        subagentId: "sa-plan",
        agent: "plan",
        role: "architect",
        status: "running",
        summary: "drafting",
      },
      {
        id: "2",
        actor: subagent("explore"),
        type: "subagent_status",
        subagentId: "sa-explore",
        agent: "explore",
        status: "completed",
        summary: "done",
      },

      {
        id: "3",
        actor: ACTOR.agent,
        type: "text",
        text: "ok",
      },
    ];
    expect(collectLiveSubagents(entries).map((s) => s.name)).toEqual(["plan"]);
  });
});

describe("tool outcome evidence", () => {
  const call = (id: string): ChatEntry => ({ id, actor: ACTOR.agent, type: "tool_call", tool: "write", toolId: id, status: "unconfirmed" });
  const result = (id: string, toolCallId?: string, status: "running" | "ok" | "error" = "ok"): ChatEntry => ({
    id,
    actor: ACTOR.agent,
    type: "tool_result",
    tool: "write",
    toolCallId,
    status,
    text: id,
  });

  it("uses exact IDs for concurrent same-name calls and never consumes an unknown named result", () => {
    const a = call("c1"),
      b = call("c2");
    const entries = [
      a,
      b,
      result("orphan", "unknown"),
      result("live2", "c2", "running"),
      result("end1", "c1", "error"),
      result("end2", "c2"),
      result("lateLive2", "c2", "running"),
    ];
    const matches = toolResultsByCall(entries);
    expect([...matches].map(([id, r]) => [id, r.id])).toEqual([
      ["c2", "end2"],
      ["c1", "end1"],
    ]);
    expect(resolveToolCallStatuses(entries).filter((e) => e.type === "tool_call")).toMatchObject([{ status: "error" }, { status: "ok" }]);
    expect(entries[0]).toBe(a);
    expect(a).toMatchObject({ status: "unconfirmed" });
  });

  it("keeps ID-less FIFO compatibility without letting live output consume a terminal answer", () => {
    const entries = [call("c1"), call("c2"), result("live", undefined, "running"), result("end1"), result("end2", undefined, "error")];
    expect([...toolResultsByCall(entries)].map(([id, r]) => [id, r.id])).toEqual([
      ["c1", "end1"],
      ["c2", "end2"],
    ]);
  });

  it("does not invent outcomes and preserves untouched row references", () => {
    const a = call("c1");
    const entries = [a, result("orphan", "missing")];
    expect(resolveToolCallStatuses(entries)[0]).toBe(a);
    expect(resolveToolCallStatuses(entries)[1]).toBe(entries[1]);
  });

  it("uses phase, not argument shape, with conservative legacy and explicit abort handling", () => {
    const parts = [
      { type: "toolCall" as const, id: "a", args: {}, streaming: true },
      { type: "toolCall" as const, id: "b", args: {} },
      { type: "toolCall" as const, id: "c", args: {}, toolPhase: "tool_round" as const },
    ];
    expect(explodeAssistantParts(parts, (id) => id, 0, false)).toMatchObject([
      { status: "generating", args: "{}" },
      { status: "unconfirmed", args: "{}" },
      { status: "running", args: "{}" },
    ]);
    expect(explodeAssistantParts(parts, (id) => id, 0, true).every((e) => e.type === "tool_call" && e.status === "aborted")).toBe(true);
    const confirmed = resolveToolCallStatuses([...explodeAssistantParts(parts, (id) => id, 0, true), result("end", "a")]);
    expect(confirmed[0]).toMatchObject({ status: "ok" });
  });
});
