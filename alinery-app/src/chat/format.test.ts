import { describe, expect, it, vi } from "vitest";
import { formatChatStamp, formatCompactionReason, formatTinyTime } from "./format";

const at = Date.parse("2026-09-05T12:11:00Z");

describe("formatChatStamp", () => {
  it("formats date and time together by default", () => {
    expect(formatChatStamp(at)).toMatch(/Sep 5 \d{2}:\d{2}/);
    expect(formatTinyTime(at)).toBe(formatChatStamp(at, { date: true, time: true }));
  });

  it("can show date or time alone, or neither", () => {
    expect(formatChatStamp(at, { date: true, time: false })).toBe("Sep 5");
    expect(formatChatStamp(at, { date: false, time: true })).toMatch(/^\d{2}:\d{2}$/);
    expect(formatChatStamp(at, { date: false, time: false })).toBe("");
  });

  it("does not construct a DateTimeFormat per stamp", () => {
    const spy = vi.spyOn(Intl, "DateTimeFormat");
    formatChatStamp(at);
    formatChatStamp(at, { date: false, time: true });
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

it("says why the context was compacted, and shows a reason it does not know as it is", () => {
  expect(["manual", "threshold", "overflow", "later"].map(formatCompactionReason)).toEqual(["on request", "automatic", "context was full", "later"]);
});
