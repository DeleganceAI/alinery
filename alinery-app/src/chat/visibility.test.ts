import { describe, expect, it } from "vitest";
import { ACTOR, type ChatEntry, subagent } from "./types";
import { chatActivityLabel, chatVisibilityFromAppearance, DEFAULT_CHAT_VISIBILITY, modelBeat, modelQuietFor, visibleChatEntries, workRailDefaultExpanded } from "./visibility";

const thinking: ChatEntry = { id: "1", actor: ACTOR.agent, type: "thinking", text: "plan" };
const tool: ChatEntry = { id: "2", actor: ACTOR.agent, type: "tool_call", tool: "read", status: "ok" };
const text: ChatEntry = { id: "3", actor: ACTOR.agent, type: "text", text: "hi" };
const harness: ChatEntry = { id: "4", actor: ACTOR.vinculum, type: "harness", event: "model_changed", text: "xai/grok" };
const compaction: ChatEntry = { id: "7", actor: ACTOR.vinculum, type: "compaction", text: "folded summary", reason: "threshold" };
const turn: ChatEntry = { id: "5", actor: ACTOR.vinculum, type: "turn_marker", turn: 1, phase: "end" };
const subRow: ChatEntry = {
  id: "6",
  actor: subagent("plan"),
  type: "subagent_status",
  subagentId: "sa-plan",
  agent: "plan",
  status: "running",
  summary: "drafting",
};

describe("visibleChatEntries", () => {
  it("keeps replies and filters thinking/tools by prefs", () => {
    const all = [thinking, tool, text];
    expect(visibleChatEntries(all, DEFAULT_CHAT_VISIBILITY).map((e) => e.type)).toEqual(["text"]);
    expect(visibleChatEntries(all, { ...DEFAULT_CHAT_VISIBILITY, showThinking: true }).map((e) => e.type)).toEqual(["thinking", "text"]);
    expect(visibleChatEntries(all, { ...DEFAULT_CHAT_VISIBILITY, showTools: true }).map((e) => e.type)).toEqual(["tool_call", "text"]);
    expect(visibleChatEntries(all, { ...DEFAULT_CHAT_VISIBILITY, showThinking: true, showTools: true }).map((e) => e.type)).toEqual(["thinking", "tool_call", "text"]);
  });

  it("filters harness, turn markers, and subagent journal rows", () => {
    const all = [harness, turn, subRow, text];
    expect(visibleChatEntries(all, DEFAULT_CHAT_VISIBILITY).map((e) => e.type)).toEqual(["harness", "subagent_status", "text"]);
    expect(visibleChatEntries(all, { ...DEFAULT_CHAT_VISIBILITY, showHarness: false }).map((e) => e.type)).toEqual(["subagent_status", "text"]);
    expect(visibleChatEntries(all, { ...DEFAULT_CHAT_VISIBILITY, showTurnMarkers: true }).map((e) => e.type)).toEqual(["harness", "turn_marker", "subagent_status", "text"]);
    expect(visibleChatEntries(all, { ...DEFAULT_CHAT_VISIBILITY, showSubagentRows: false }).map((e) => e.type)).toEqual(["harness", "text"]);
  });

  it("keeps a compaction row visible when harness and every other filter are off", () => {
    const hidden = {
      ...DEFAULT_CHAT_VISIBILITY,
      showHarness: false,
      showThinking: false,
      showTools: false,
      showTurnMarkers: false,
      showSubagentRows: false,
      showMeta: false,
    };
    expect(visibleChatEntries([harness, compaction, text], hidden).map((e) => e.type)).toEqual(["compaction", "text"]);
  });
});

describe("workRailDefaultExpanded", () => {
  it("follows expand prefs per kind", () => {
    expect(workRailDefaultExpanded(thinking, DEFAULT_CHAT_VISIBILITY)).toBe(false);
    expect(workRailDefaultExpanded(thinking, { ...DEFAULT_CHAT_VISIBILITY, expandThinking: true })).toBe(true);
    expect(workRailDefaultExpanded(tool, { ...DEFAULT_CHAT_VISIBILITY, expandTools: true })).toBe(true);
  });
});

describe("chatVisibilityFromAppearance", () => {
  it("defaults requested journal chrome on and density normal when absent", () => {
    expect(chatVisibilityFromAppearance({})).toEqual(DEFAULT_CHAT_VISIBILITY);
    expect(DEFAULT_CHAT_VISIBILITY).toMatchObject({
      showHarness: true,
      showSubagentRows: true,
      showSubagentDrawer: true,
      showDate: true,
      showTime: true,
      showCopyButtons: true,
      showThinking: false,
      showTools: false,
      showTurnMarkers: false,
      showActorLabels: true,
      showAgentBubbles: true,
      showBlockCopyButtons: true,
    });
    expect(
      chatVisibilityFromAppearance({
        chat_show_thinking: true,
        chat_expand_thinking: true,
        chat_rail_density: "dense",
        chat_font_size: 18,
        chat_rail_font_size: 14,
        chat_max_width: "600",
        chat_show_date: true,
        chat_show_actor_labels: false,
        chat_show_agent_bubbles: false,
        chat_show_block_copy_buttons: false,
        chat_show_copy_buttons: false,
      }),
    ).toEqual({
      ...DEFAULT_CHAT_VISIBILITY,
      showThinking: true,
      expandThinking: true,
      railDensity: "dense",
      fontSize: 18,
      railFontSize: 14,
      maxWidth: "600",
      showActorLabels: false,
      showAgentBubbles: false,
      showBlockCopyButtons: false,
      showCopyButtons: false,
    });
  });

  it("uses the default for unsupported density values", () => {
    expect(chatVisibilityFromAppearance({ chat_rail_density: "compact" }).railDensity).toBe("normal");
  });

  it("keeps showSubagentRows on when the pref is absent", () => {
    expect(DEFAULT_CHAT_VISIBILITY.showSubagentRows).toBe(true);
    expect(chatVisibilityFromAppearance({}).showSubagentRows).toBe(true);
  });
});

describe("chatActivityLabel", () => {
  it("is null when idle and labels busy states", () => {
    expect(chatActivityLabel("idle", [])).toBeNull();
    expect(chatActivityLabel("waiting_approval", [])).toBe("Waiting for approval…");
    expect(chatActivityLabel("running", [])).toBe("Working…");
    expect(chatActivityLabel("running", [{ id: "1", actor: ACTOR.agent, type: "thinking", text: "plan", streaming: true }])).toBe("Thinking…");
    expect(chatActivityLabel("running", [{ id: "1", actor: ACTOR.agent, type: "tool_call", tool: "read", status: "running" }])).toBe("Tool active…");
  });
});

describe("waiting for the model", () => {
  it("counts silence only while the model is the one being waited on", () => {
    const streaming: ChatEntry = { id: "1", actor: ACTOR.agent, type: "text", text: "hel", streaming: true };
    expect(modelBeat(false, [streaming])).toBeNull();
    expect(modelBeat(true, [{ id: "2", actor: ACTOR.agent, type: "tool_call", tool: "bash", status: "running" }])).toBeNull();
    expect(modelBeat(true, [streaming])).not.toBe(modelBeat(true, [{ ...streaming, text: "hello" }]));
    expect(modelBeat(true, [streaming])).toBe(modelBeat(true, [{ ...streaming }]));
  });

  it("warns after fifteen seconds, with how long in plain words", () => {
    expect(modelQuietFor(14_000)).toBeNull();
    expect(modelQuietFor(38_400)).toBe("38 seconds");
    expect(modelQuietFor(65_000)).toBe("1 minute");
    expect(modelQuietFor(185_000)).toBe("3 minutes");
  });
});

it("counts growing generated arguments as model progress without treating them as tool execution", () => {
  const call: ChatEntry = { id: "c", actor: ACTOR.agent, type: "tool_call", tool: "write", args: "{}", status: "generating" };
  const beat = modelBeat(true, [call]);
  expect(beat).not.toBeNull();
  expect(modelBeat(true, [{ ...call }])).toBe(beat);
  expect(modelBeat(true, [{ ...call, args: '{"content":"abc"}' }])).not.toBe(beat);
  expect(modelBeat(true, [{ ...call, status: "running" }])).toBeNull();
  expect(modelBeat(false, [call])).toBeNull();
  expect(chatActivityLabel("running", [call])).toBe("Generating arguments…");
  expect(chatActivityLabel("waiting_approval", [call])).toBe("Waiting for approval…");
  expect(chatActivityLabel("idle", [call])).toBeNull();
});
