import type { Context } from "@earendil-works/chord/context";
import { Type } from "@earendil-works/pi-ai";
import { defineTool } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { detectLineEnding, generateDiffString, generateUnifiedPatch, normalizeToLF, restoreLineEndings, stripBom } from "../../node_modules/@earendil-works/pi-durable/dist/tools/edit-diff.js";
import { requireEnv } from "../../node_modules/@earendil-works/pi-durable/dist/tools/env.js";
// These dist files are not on the package export map, and a copied queue would not serialise with the built-in edit and write.
import { withFileMutationQueue } from "../../node_modules/@earendil-works/pi-durable/dist/tools/file-mutation-queue.js";
import { resolveToolPath } from "../../node_modules/@earendil-works/pi-durable/dist/tools/path-utils.js";
import { formatLine, lineTag, parseAnchor, splitLines } from "./hashline.ts";

const parameters = Type.Object({
  path: Type.String({ description: "Path to the file to edit (relative or absolute)" }),
  edits: Type.Array(
    Type.Union([
      Type.Object({
        op: Type.Literal("replace"),
        start: Type.String({ description: "First line anchor n#h, inclusive" }),
        end: Type.Optional(Type.String({ description: "Last line anchor n#h, inclusive. Defaults to start." })),
        text: Type.String({ description: "Replacement text with LF line endings. Empty text deletes the range." }),
      }),
      Type.Object({
        op: Type.Literal("insert_after"),
        at: Type.String({ description: 'Line anchor n#h, or "0" to insert at the top' }),
        text: Type.String({ description: "Text to insert, with LF line endings. No newline is added beyond what text contains." }),
      }),
      Type.Object({
        op: Type.Literal("delete"),
        start: Type.String({ description: "First line anchor n#h, inclusive" }),
        end: Type.Optional(Type.String({ description: "Last line anchor n#h, inclusive. Defaults to start." })),
      }),
    ]),
    { description: "replace, insert_after, or delete operations. Every anchor is checked against the file before anything is written." },
  ),
});

type Edit =
  | { op: "replace"; start: string; end?: string; text: string }
  | { op: "insert_after"; at: string; text: string }
  | { op: "delete"; start: string; end?: string };

type Op = { kind: "range"; start: number; end: number; text: string } | { kind: "insert"; at: number; text: string };
type Span = { kind: "range"; start: number; end: number } | { kind: "insert"; at: number };
type Bad = { anchor: string; kind: "parse" | "range" | "mismatch" | "order"; line?: number };
type ToolError = { output: [{ type: "text"; text: string }]; isError: true };

const EMPTY_EDITS = "Edit tool input is invalid. edits must contain at least one replacement.";
const OVERLAP = "edits overlap; nothing was written.";

function isEditObject(value: unknown): value is Edit {
  return !!value && typeof value === "object" && !Array.isArray(value) && typeof (value as { op?: unknown }).op === "string";
}

function prepareEditArguments(input: unknown): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const args = { ...(input as Record<string, unknown>) };
  if (typeof args.edits === "string") {
    try {
      const parsed = JSON.parse(args.edits) as unknown;
      if (Array.isArray(parsed)) args.edits = parsed;
      else if (isEditObject(parsed)) args.edits = [parsed];
    } catch {
      // A failed parse leaves the value for validation to reject.
    }
  } else if (isEditObject(args.edits)) {
    args.edits = [args.edits];
  }
  return args;
}

function lineRanges(content: string): { start: number; end: number }[] {
  const lines = splitLines(content);
  const ranges: { start: number; end: number }[] = [];
  let offset = 0;
  for (let i = 0; i < lines.length; i++) {
    const text = lines[i] ?? "";
    let end = offset + text.length;
    if (i < lines.length - 1 || (end < content.length && content[end] === "\n")) end += 1;
    ranges.push({ start: offset, end });
    offset = end;
  }
  return ranges;
}

function taggedWindow(lines: string[], from: number, to: number): string {
  const start = Math.max(1, from);
  const end = Math.min(lines.length, to);
  if (end < start) return "";
  return lines.slice(start - 1, end).map((text, index) => formatLine(start + index, text)).join("\n");
}

function formatBads(content: string, bads: Bad[]): string {
  const lines = splitLines(content);
  return bads
    .map((bad) => {
      if (bad.kind === "parse") return `${bad.anchor}: does not parse`;
      if (bad.kind === "order") return `${bad.anchor}: end before start`;
      if (bad.kind === "range") {
        const below = (bad.line ?? 1) < 1;
        const window = below ? lines.slice(0, 3) : lines.slice(Math.max(0, lines.length - 3));
        const start = below ? 1 : Math.max(1, lines.length - window.length + 1);
        const tagged = window.map((text, index) => formatLine(start + index, text)).join("\n");
        return tagged ? `${bad.anchor}: line out of range\n${tagged}` : `${bad.anchor}: line out of range`;
      }
      const line = bad.line ?? 1;
      const tagged = taggedWindow(lines, line - 1, line + 1);
      return tagged ? `${bad.anchor}: hash mismatch\n${tagged}` : `${bad.anchor}: hash mismatch`;
    })
    .join("\n\n");
}

function overlaps(left: Span, right: Span): boolean {
  if (left.kind === "insert" && right.kind === "insert") return left.at === right.at;
  if (left.kind === "range" && right.kind === "range") return left.start <= right.end && right.start <= left.end;
  const insert = left.kind === "insert" ? left : (right as Extract<Span, { kind: "insert" }>);
  const range = left.kind === "range" ? left : (right as Extract<Span, { kind: "range" }>);
  if (insert.at === 0) return false;
  return insert.at >= range.start && insert.at <= range.end;
}

function lineAnchor(content: string, lines: string[], value: string, bads: Bad[]): number | undefined {
  const parsed = parseAnchor(value);
  if (parsed.kind !== "line") {
    bads.push({ anchor: value, kind: "parse" });
    return undefined;
  }
  if (parsed.line < 1 || parsed.line > lines.length) {
    bads.push({ anchor: value, kind: "range", line: parsed.line });
    return undefined;
  }
  if (lineTag(lines[parsed.line - 1] ?? "") !== parsed.tag) {
    bads.push({ anchor: value, kind: "mismatch", line: parsed.line });
    return undefined;
  }
  return parsed.line;
}

function check(content: string, edits: unknown): { error: ToolError } | { ops: Op[] } {
  if (!Array.isArray(edits) || edits.length === 0) throw new Error(EMPTY_EDITS);
  const lines = splitLines(content);
  const bads: Bad[] = [];
  const ops: Op[] = [];
  const spans: Span[] = [];
  for (const edit of edits as Edit[]) {
    if (edit.op === "insert_after") {
      const parsed = parseAnchor(String(edit.at ?? ""));
      if (parsed.kind === "error") bads.push({ anchor: String(edit.at), kind: "parse" });
      else if (parsed.kind === "top") {
        ops.push({ kind: "insert", at: 0, text: edit.text ?? "" });
        spans.push({ kind: "insert", at: 0 });
      } else if (parsed.line < 1 || parsed.line > lines.length) bads.push({ anchor: edit.at, kind: "range", line: parsed.line });
      else if (lineTag(lines[parsed.line - 1] ?? "") !== parsed.tag) bads.push({ anchor: edit.at, kind: "mismatch", line: parsed.line });
      else {
        ops.push({ kind: "insert", at: parsed.line, text: edit.text ?? "" });
        spans.push({ kind: "insert", at: parsed.line });
      }
      continue;
    }
    if (edit.op !== "replace" && edit.op !== "delete") {
      bads.push({ anchor: String((edit as { op?: unknown }).op ?? ""), kind: "parse" });
      continue;
    }
    const endValue = edit.end ?? edit.start;
    const start = lineAnchor(content, lines, edit.start, bads);
    const end = lineAnchor(content, lines, endValue, bads);
    if (start !== undefined && end !== undefined && end < start) {
      bads.push({ anchor: `${edit.start}..${endValue}`, kind: "order" });
      continue;
    }
    if (start === undefined || end === undefined) continue;
    const text = edit.op === "delete" ? "" : (edit.text ?? "");
    ops.push({ kind: "range", start, end, text });
    spans.push({ kind: "range", start, end });
  }
  if (bads.length > 0) return { error: { output: [{ type: "text", text: formatBads(content, bads) }], isError: true } };
  for (let i = 0; i < spans.length; i++) {
    for (let j = i + 1; j < spans.length; j++) {
      if (overlaps(spans[i]!, spans[j]!)) return { error: { output: [{ type: "text", text: OVERLAP }], isError: true } };
    }
  }
  return { ops };
}

function lineAt(content: string, offset: number): number | undefined {
  const lines = splitLines(content);
  if (lines.length === 0) return undefined;
  if (offset >= content.length) return lines.length;
  const ranges = lineRanges(content);
  for (let i = 0; i < ranges.length; i++) {
    const range = ranges[i]!;
    if ((offset >= range.start && offset < range.end) || (offset === range.start && range.start === range.end)) return i + 1;
  }
  return lines.length;
}

function applyOps(content: string, ops: Op[]): { text: string; touched: number[] } {
  const ranges = lineRanges(content);
  const ordered = ops.map((op, index) => ({ op, index }));
  ordered.sort((a, b) => {
    const ae = a.op.kind === "insert" ? a.op.at : a.op.end;
    const be = b.op.kind === "insert" ? b.op.at : b.op.end;
    return ae === be ? a.index - b.index : be - ae;
  });
  let text = content;
  const marks: { start: number; end: number }[] = [];
  // Edits apply from the end of the file toward the start. A later splice is
  // earlier in the file and shifts every mark already recorded for a higher line.
  const shiftMarks = (at: number, delta: number) => {
    if (delta === 0) return;
    for (const mark of marks) {
      if (mark.start >= at) {
        mark.start += delta;
        mark.end += delta;
      }
    }
  };
  for (const { op } of ordered) {
    if (op.kind === "insert") {
      const offset = op.at === 0 ? 0 : ranges[op.at - 1]!.end;
      text = text.slice(0, offset) + op.text + text.slice(offset);
      shiftMarks(offset, op.text.length);
      marks.push({ start: offset, end: offset + op.text.length });
    } else {
      const start = ranges[op.start - 1]!.start;
      const end = ranges[op.end - 1]!.end;
      text = text.slice(0, start) + op.text + text.slice(end);
      shiftMarks(end, op.text.length - (end - start));
      marks.push({ start, end: start + op.text.length });
    }
  }
  const touched = new Set<number>();
  const next = lineRanges(text);
  for (const mark of marks) {
    if (mark.start === mark.end) {
      const line = lineAt(text, mark.start);
      if (line) touched.add(line);
      continue;
    }
    for (let i = 0; i < next.length; i++) {
      const range = next[i]!;
      if (range.end > mark.start && range.start < mark.end) touched.add(i + 1);
    }
  }
  return { text, touched: [...touched].sort((a, b) => a - b) };
}

function contextBlock(content: string, touched: number[]): string {
  if (touched.length === 0) return "";
  const lines = splitLines(content);
  const from = Math.max(1, touched[0]! - 2);
  const to = Math.min(lines.length, touched[touched.length - 1]! + 2);
  return taggedWindow(lines, from, to);
}

function accessError(path: string, error: { code: string }): Error {
  return new Error(`Could not edit file: ${path}. Error code: ${error.code}.`, { cause: error });
}

async function readForEdit(env: ExecutionEnv, absolutePath: string, path: string, context: Context) {
  const info = await env.fileInfo(absolutePath, context);
  if (!info.ok) throw accessError(path, info.error);
  if (info.value.kind !== "file" && info.value.kind !== "symlink") throw new Error(`Could not edit file: ${path}. Path is not a file.`);
  const read = await env.readTextFile(absolutePath, context);
  if (!read.ok) throw accessError(path, read.error);
  const { bom, text } = stripBom(read.value);
  return { bom, ending: detectLineEnding(text), content: normalizeToLF(text) };
}

export function createHashlineEditTool() {
  return defineTool({
    name: "edit",
    description:
      'Edit a file using hashline anchors from read or edit output. Each edit is replace (start, optional end, text), insert_after (at is n#h or "0", text), or delete (start, optional end). Anchors are never invented. A stale, unparsed, out-of-range, or overlapping edit writes nothing.',
    parameters,
    prepareArguments: prepareEditArguments,
    async execute(args, api, context) {
      const edits = args.edits;
      const env = requireEnv(api);
      const absolutePath = await resolveToolPath(env, args.path, context);
      const first = await readForEdit(env, absolutePath, args.path, context);
      const preview = check(first.content, edits);
      if ("error" in preview) return preview.error;
      return withFileMutationQueue(env, absolutePath, async () => {
        if (context.abortSignal?.aborted) throw new Error("Operation aborted");
        const current = await readForEdit(env, absolutePath, args.path, context);
        const checked = check(current.content, edits);
        if ("error" in checked) return checked.error;
        const { text, touched } = applyOps(current.content, checked.ops);
        if (context.abortSignal?.aborted) throw new Error("Operation aborted");
        const written = await env.writeFile(absolutePath, current.bom + restoreLineEndings(text, current.ending), context);
        if (!written.ok) throw accessError(args.path, written.error);
        const diff = generateDiffString(current.content, text);
        const block = contextBlock(text, touched);
        return {
          output: [{ type: "text" as const, text: `Successfully applied ${edits.length} edit(s) in ${args.path}.\n${block}` }],
          details: {
            diff: diff.diff,
            patch: generateUnifiedPatch(args.path, current.content, text),
            ...(diff.firstChangedLine === undefined ? {} : { firstChangedLine: diff.firstChangedLine }),
          },
        };
      }, context);
    },
  });
}
