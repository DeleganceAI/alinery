import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { isLiveWork } from "../chat/journalRows";
import { applyFilePage, applyVinculumTranscript, emptyTranscript, type VinculumMessage } from "../chatTranscript";
import { ChatWorkStrip, workPreview } from "./ChatWorkStrip";

const call = (args: unknown = {}, streaming = true, runningToolIds: string[] = []): VinculumMessage => ({
  id: "a1",
  role: "assistant",
  streaming,
  runningToolIds,
  content: [{ type: "toolCall", id: "c1", name: "write", arguments: args }],
});
const result = (isError = false): VinculumMessage => ({
  id: "r1",
  role: "toolResult",
  toolCallId: "c1",
  isError,
  content: [{ type: "text", text: isError ? "Permission refused" : "Successfully wrote a.ts" }],
});

function strip(messages: VinculumMessage[]) {
  const entries = applyVinculumTranscript(messages).entries;
  return <ChatWorkStrip entries={entries} live={entries.some(isLiveWork)} defaultOpen collapseWhenDone={false} stepOpen={() => true} />;
}

describe("tool-call lifecycle presentation", () => {
  it("renders generation instead of the three empty-brace displays, then follows evidence through the same call", () => {
    const view = render(strip([call()]));
    expect(view.container.querySelector(".chat-work-live")?.textContent).toBe("Generating call");
    expect(view.getByRole("button", { name: "Generating call · 1 step · write" })).toBeTruthy();
    expect(view.container.querySelector(".chat-step-text")?.textContent).toBe("Generating arguments");
    expect(view.container.querySelector(".chat-work-now")?.textContent).toBe("Generating arguments");
    expect(view.container.textContent).not.toContain("{}");
    expect(view.container.querySelector("pre")).toBeNull();
    expect(workPreview(applyVinculumTranscript([call()]).entries)?.text).toBe("write · Generating arguments");
    const row = view.container.querySelector(".chat-step");
    const args = { path: "a.ts", content: "abc" };
    view.rerender(strip([call(args)]));
    expect(view.container.querySelector(".chat-step")).toBe(row);
    expect(view.container.querySelector(".chat-step-text")?.textContent).toBe("Generating arguments · a.ts");
    view.rerender(strip([call(args, false, ["c1"])]));
    expect(view.container.querySelector(".chat-work-live")?.textContent).toBe("Tool active");
    expect(view.container.querySelector(".chat-step-text")?.textContent).toBe("Tool active · a.ts");
    expect(view.container.querySelector(".lucide-check")).toBeNull();
    view.rerender(strip([call(args, false)]));
    expect(view.container.textContent).toContain("Result unavailable · a.ts");
    expect(view.container.querySelector(".chat-work.live")).toBeNull();
    expect(view.container.querySelector(".lucide-check")).toBeNull();
    view.rerender(strip([call(args, false), result()]));
    expect(view.container.querySelectorAll(".chat-step")).toHaveLength(1);
    expect(view.container.querySelector("pre")?.textContent).toBe("Successfully wrote a.ts");
    expect(view.container.querySelector(".chat-work-ok")).not.toBeNull();
    view.rerender(strip([call(args, false), result(true)]));
    expect(view.container.textContent).toContain("1 failed");
    expect(view.container.querySelector("pre")?.textContent).toBe("Permission refused");
    expect(view.container.querySelector(".lucide-check")).toBeNull();
    view.unmount();
  });
});

it("retains final zero-argument and malformed details, escapes raw text, and never checks aborts", () => {
  const view = render(strip([call({}, false, ["c1"])]));
  expect(view.container.textContent).toContain("Tool active");
  expect(view.container.querySelector("pre")?.textContent).toBe("{}");
  view.rerender(strip([call({}, false), result()]));
  expect(view.container.querySelector("pre")?.textContent).toContain("{}");
  expect(view.container.querySelector(".chat-work-ok")).not.toBeNull();
  view.rerender(strip([call("<script>bad JSON", false), result(true)]));
  expect(view.container.querySelector("pre")?.textContent).toContain("<script>bad JSON");
  expect(view.container.querySelector("script")).toBeNull();
  expect(view.container.textContent).toContain("Permission refused");
  const aborted = applyFilePage(
    emptyTranscript(),
    { start: 0, messages: [{ role: "assistant", stopReason: "aborted", content: [{ type: "toolCall", id: "c1", name: "write", args: {} }] }] },
    "initial",
  ).entries;
  view.rerender(<ChatWorkStrip entries={aborted} live={false} defaultOpen collapseWhenDone={false} stepOpen={() => true} />);
  expect(view.container.textContent).toContain("Aborted");
  expect(view.container.querySelector(".lucide-check")).toBeNull();
  expect(view.container.querySelector(".chat-work.live")).toBeNull();
  view.unmount();
});

it("pairs reordered outcomes by ID, folds live/stored output once, and preserves unknown results", () => {
  const messages: VinculumMessage[] = [
    {
      ...call({}, false),
      content: [
        { type: "toolCall", id: "c1", name: "write", arguments: { path: "one.ts" } },
        { type: "toolCall", id: "c2", name: "write", arguments: { path: "two.ts" } },
      ],
    },
    { ...result(), id: "live2", toolCallId: "c2", streaming: true, content: [{ type: "text", text: "stale live output" }] },
    { ...result(true), id: "end2", toolCallId: "c2", content: [{ type: "text", text: "two failed" }] },
    { ...result(), content: [{ type: "text", text: "one succeeded" }] },
    { ...result(true), id: "orphan", toolCallId: "unknown", content: [{ type: "text", text: "unmatched failure" }] },
  ];
  const view = render(strip(messages));
  const rows = view.container.querySelectorAll(".chat-step");
  expect(rows).toHaveLength(3);
  expect(rows[0].textContent).toContain("one succeeded");
  expect(rows[0].textContent).not.toContain("two failed");
  expect(rows[1].textContent).toContain("two failed");
  expect(rows[2].textContent).toContain("unmatched failure");
  expect(view.container.textContent).not.toContain("stale live output");
  expect(view.container.textContent).toContain("2 failed");
  view.unmount();
});

it("keeps command and generic details, uses Working for mixed live work, and supports expansion", () => {
  const messages: VinculumMessage[] = [
    { ...call({ command: "echo hello" }), content: [{ type: "thinking", thinking: "plan" }, ...(call({ command: "echo hello" }).content as object[])] },
  ];
  const view = render(strip(messages));
  expect(view.container.querySelector(".chat-work-live")?.textContent).toBe("Working");
  expect(view.container.textContent).toContain("Generating arguments · $ echo hello");
  const summary = view.container.querySelector(".chat-work-line") as HTMLButtonElement;
  fireEvent.click(summary);
  expect(summary.getAttribute("aria-expanded")).toBe("false");
  expect(view.container.querySelector(".chat-steps")).toBeNull();
  fireEvent.click(summary);
  expect(summary.getAttribute("aria-expanded")).toBe("true");
  view.rerender(strip([call({ query: "hello" })]));
  expect(view.container.textContent).toContain('{"query":"hello"}');
  view.unmount();
});

it("does not create a second step from ID-less live output or drop a result that preceded its call", () => {
  const view = render(strip([call({}, false), { ...result(), id: "live", toolCallId: undefined, streaming: true }, { ...result(), toolCallId: undefined }]));
  expect(view.container.querySelectorAll(".chat-step")).toHaveLength(1);
  expect(view.container.querySelectorAll("pre")).toHaveLength(1);
  view.rerender(strip([result(true), call({}, false)]));
  expect(view.container.querySelectorAll(".chat-step")).toHaveLength(2);
  expect(view.container.textContent).toContain("Permission refused");
  expect(view.container.textContent).toContain("Result unavailable");
  view.unmount();
});

it.each([undefined, "", "   ", {}])("omits only empty generation detail (%j)", (args) => {
  const view = render(strip([call(args)]));
  expect(view.container.querySelector("pre")).toBeNull();
  expect(view.container.querySelector(".chat-step-text")?.textContent).toBe("Generating arguments");
  view.unmount();
});

it.each([[], "{", { query: "hello" }])("retains non-object or nonempty generation detail (%j)", (args) => {
  const view = render(strip([call(args)]));
  expect(view.container.querySelector("pre")?.textContent).toBe(typeof args === "string" ? args : JSON.stringify(args));
  view.unmount();
});
