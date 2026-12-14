import { describe, expect, it } from "vitest";
import { applyFilePage, emptyTranscript } from "../chatTranscript";
import { decodeVinculumPage } from "./vinculumFile";

function page(header: Record<string, number>, rows: string[]): ArrayBuffer {
  const body = rows.length > 0 ? `${rows.join("\n")}\n` : "";
  const bytes = new TextEncoder().encode(`${JSON.stringify(header)}\n${body}`);
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

const message = (id: string, role: string, text: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ type: "message", id, message: { role, content: [{ type: "text", text }], ...extra } });

describe("decodeVinculumPage", () => {
  it("reads the header and carries each row's id onto its message", () => {
    const buffer = page({ start: 512, end: 900, length: 4096 }, [message("a1", "user", "hello"), message("a2", "assistant", "hi")]);
    const decoded = decodeVinculumPage(buffer);
    expect({ start: decoded.start, end: decoded.end, length: decoded.length }).toEqual({ start: 512, end: 900, length: 4096 });
    expect(decoded.messages.map((m) => m.rowId)).toEqual(["a1", "a2"]);
    expect(decoded.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
  });

  it("keeps toolResult metadata so tool output can render", () => {
    const row = JSON.stringify({
      type: "message",
      id: "t1",
      message: { role: "toolResult", toolName: "bash", toolCallId: "call-9", isError: true, content: [{ type: "text", text: "boom" }] },
    });
    const [result] = decodeVinculumPage(page({ start: 0, end: 10, length: 10 }, [row])).messages;
    expect(result).toMatchObject({ role: "toolResult", toolName: "bash", toolCallId: "call-9", isError: true, rowId: "t1" });
  });

  it("keeps a legacy assistant's partial reply and read-only failure reason, including failures before any text", () => {
    const rows = [
      message("partial", "assistant", "Here is the first part", { stopReason: "error", errorMessage: "Provider disconnected" }),
      message("empty", "assistant", "", { content: [], stopReason: "error", errorMessage: "Model unavailable" }),
      message("aborted", "assistant", "", { content: [], stopReason: "aborted", errorMessage: "Stopped by user" }),
    ];
    const journal = decodeVinculumPage(page({ start: 0, end: 1000, length: 1000 }, rows));
    const { entries } = applyFilePage(emptyTranscript(), journal, "initial");
    expect(entries).toMatchObject([
      { type: "text", text: "Here is the first part" },
      { type: "error", text: "Provider disconnected", failedEntryId: undefined },
      { type: "error", text: "Model unavailable", failedEntryId: undefined },
    ]);
  });

  it("ignores rows that are not conversation", () => {
    const rows = [
      JSON.stringify({ type: "title", title: "", pad: " ".repeat(8) }),
      JSON.stringify({ type: "session", id: "s", version: 3 }),
      JSON.stringify({ type: "custom", customType: "tool_execution_start", data: {} }),
      JSON.stringify({ type: "compaction", firstKeptEntryId: "x" }),
      message("keep", "user", "only this"),
    ];
    expect(decodeVinculumPage(page({ start: 0, end: 1, length: 1 }, rows)).messages.map((m) => m.rowId)).toEqual(["keep"]);
  });

  it("honours Vinculum's own display:false marker", () => {
    const hidden = JSON.stringify({ type: "message", id: "h", display: false, message: { role: "assistant", content: [{ type: "text", text: "internal" }] } });
    expect(decodeVinculumPage(page({ start: 0, end: 1, length: 1 }, [hidden, message("shown", "user", "x")])).messages.map((m) => m.rowId)).toEqual(["shown"]);
  });

  // A journal row carries only the model message — never the input's entry kind, which lives on the stored
  // entry the live transcript reads. So a note's history row degrades exactly as a wrap-up nudge's always has:
  // an ordinary unmarked row [P1]. The fixture pins that graceful case.
  it("maps a journal row with no entry kind as an unmarked message", () => {
    const row = message("n1", "user", "I've set this step to continue automatically.");
    const [mapped] = decodeVinculumPage(page({ start: 0, end: 1, length: 1 }, [row])).messages;
    expect(mapped).toMatchObject({ role: "user", rowId: "n1" });
    expect(mapped && "stepModeNote" in mapped ? mapped.stepModeNote : undefined).toBeUndefined();
  });

  // A row over Bun's 64 KiB stream buffer can be split across write(2) calls, so a read taken
  // while Vinculum is writing can see a torn final row. One dropped row is recoverable; throwing away
  // the page is not.
  it("drops a torn trailing row instead of failing the page", () => {
    const bytes = new TextEncoder().encode(`${JSON.stringify({ start: 0, end: 1, length: 1 })}\n${message("good", "user", "kept")}\n{"type":"mess`);
    const decoded = decodeVinculumPage(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    expect(decoded.messages.map((m) => m.rowId)).toEqual(["good"]);
  });

  it("returns an empty page for a session with no journal", () => {
    expect(decodeVinculumPage(page({ start: 0, end: 0, length: 0 }, [])).messages).toEqual([]);
  });
});
