import { characterEnd } from "@earendil-works/chord/output";
import { Type } from "@earendil-works/pi-ai";
import { defineTool } from "@earendil-works/pi-durable";
import { createReadTool } from "@earendil-works/pi-durable/tools";
import { stripBom } from "../../node_modules/@earendil-works/pi-durable/dist/tools/edit-diff.js";
import { requireEnv } from "../../node_modules/@earendil-works/pi-durable/dist/tools/env.js";
import { detectSupportedImageMimeType } from "../../node_modules/@earendil-works/pi-durable/dist/tools/image.js";
import { resolveReadToolPath } from "../../node_modules/@earendil-works/pi-durable/dist/tools/path-utils.js";
import { DEFAULT_MAX_BYTES, DEFAULT_MAX_LINES, formatSize, truncateHead } from "../../node_modules/@earendil-works/pi-durable/dist/truncate.js";
import { formatLine, splitLines } from "./hashline.ts";

const ANCHOR_RULES = "Anchors are n#h. They come only from read and edit output. Never invent them. Never copy them into file content.";

const parameters = Type.Object({
  path: Type.String({ description: "Path to the file to read (relative or absolute)" }),
  offset: Type.Optional(Type.Number({ description: "Line number to start reading from (1-indexed)" })),
  limit: Type.Optional(Type.Number({ description: "Maximum number of lines to read" })),
});

function sliceIndex(value: number): number {
  return Number.isNaN(value) ? 0 : Math.trunc(value);
}

/** Images, directories, and other non-text files stay on the built-in read tool. */
async function nonText(env: ReturnType<typeof requireEnv>, absolutePath: string, context: Parameters<typeof env.openBinaryReader>[2]): Promise<boolean> {
  const opened = await env.openBinaryReader(absolutePath, undefined, context);
  if (!opened.ok) return true;
  try {
    const info = await opened.value.info(context);
    if (!info.ok) return true;
    const count = Math.min(8192, info.value.size);
    if (count === 0) return false;
    const read = await opened.value.read(0, count, context);
    if (!read.ok) return true;
    const header = read.value.subarray(0, Math.min(32, read.value.length));
    return detectSupportedImageMimeType(header) !== undefined || read.value.includes(0);
  } finally {
    await opened.value.close(context);
  }
}

export function createHashlineReadTool() {
  const builtin = createReadTool();
  return defineTool({
    name: "read",
    description: `${builtin.description} ${ANCHOR_RULES}`,
    parameters,
    async execute(args, api, context) {
      const env = requireEnv(api);
      const absolutePath = await resolveReadToolPath(env, args.path, context);
      if (await nonText(env, absolutePath, context)) return builtin.execute(args, api, context);
      const read = await env.readTextFile(absolutePath, context);
      if (!read.ok) throw read.error;
      const { text } = stripBom(read.value);
      if (text === "") return { output: [] };
      const lines = splitLines(text);
      const totalFileLines = lines.length;
      const startLine = args.offset ? Math.max(0, args.offset - 1) : 0;
      if (startLine >= totalFileLines) {
        throw new Error(`Offset ${args.offset} is beyond end of file (${totalFileLines} lines total)`);
      }
      const sliceStart = sliceIndex(startLine);
      let userLimitedLines: number | undefined;
      let selected: string[];
      if (args.limit === undefined) {
        selected = lines.slice(sliceStart);
      } else {
        const endLine = Math.min(startLine + args.limit, totalFileLines);
        userLimitedLines = endLine - startLine;
        const relativeEnd = sliceIndex(endLine);
        const sliceEnd = relativeEnd < 0 ? Math.max(totalFileLines + relativeEnd, 0) : relativeEnd;
        selected = lines.slice(sliceStart, sliceEnd);
      }
      const startLineDisplay = startLine + 1;
      const truncation = truncateHead(selected.join("\n"), { maxLines: DEFAULT_MAX_LINES, maxBytes: DEFAULT_MAX_BYTES });
      const diagnostics: { severity: string; code?: string; message: string }[] = [];
      let outputText = "";
      if (truncation.firstLineExceedsLimit) {
        const lineBytes = new TextEncoder().encode(selected[0] ?? "");
        const end = characterEnd(lineBytes, DEFAULT_MAX_BYTES);
        outputText = new TextDecoder().decode(lineBytes.subarray(0, end));
        diagnostics.push({
          severity: "warn",
          code: "truncated",
          message: `Line ${startLineDisplay} is ${formatSize(lineBytes.length)}, exceeds the ${formatSize(DEFAULT_MAX_BYTES)} limit; showing its first ${formatSize(end)}. Use bash: sed -n '${startLineDisplay}p' ${args.path} | tail -c +${end + 1}`,
        });
      } else if (truncation.truncated) {
        const kept = selected.slice(0, truncation.outputLines);
        outputText = kept.map((line, index) => formatLine(startLineDisplay + index, line)).join("\n");
        const endLineDisplay = startLineDisplay + truncation.outputLines - 1;
        const nextOffset = endLineDisplay + 1;
        const limitText = truncation.truncatedBy === "lines" ? "" : ` (${formatSize(DEFAULT_MAX_BYTES)} limit)`;
        diagnostics.push({
          severity: "info",
          code: "truncated",
          message: `Showing lines ${startLineDisplay}-${endLineDisplay} of ${totalFileLines}${limitText}. Use offset=${nextOffset} to continue.`,
        });
      } else {
        outputText = selected.map((line, index) => formatLine(startLineDisplay + index, line)).join("\n");
        if (userLimitedLines !== undefined && startLine + userLimitedLines < totalFileLines) {
          const remaining = totalFileLines - (startLine + userLimitedLines);
          const nextOffset = startLine + userLimitedLines + 1;
          diagnostics.push({ severity: "info", message: `${remaining} more lines in file. Use offset=${nextOffset} to continue.` });
        }
      }
      return { output: outputText === "" ? [] : [{ type: "text" as const, text: outputText }], diagnostics };
    },
  });
}
