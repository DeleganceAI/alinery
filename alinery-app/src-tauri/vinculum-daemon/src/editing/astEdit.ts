import type { Context } from "@earendil-works/chord/context";
import { Type } from "@earendil-works/pi-ai";
import { defineTool } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { detectLineEnding, generateDiffString, generateUnifiedPatch, normalizeToLF, restoreLineEndings, stripBom } from "../../node_modules/@earendil-works/pi-durable/dist/tools/edit-diff.js";
import { requireEnv } from "../../node_modules/@earendil-works/pi-durable/dist/tools/env.js";
import { withFileMutationQueue } from "../../node_modules/@earendil-works/pi-durable/dist/tools/file-mutation-queue.js";
import { resolveToolPath } from "../../node_modules/@earendil-works/pi-durable/dist/tools/path-utils.js";
import { formatSymbolLine, languageOf, markdownSymbols, parseSource, type ExtractedSymbol, type SourceLanguage } from "./symbols.ts";

type Op = "replace_symbol" | "insert_before_symbol" | "insert_after_symbol" | "delete_symbol";

const parameters = Type.Object({
  path: Type.String(),
  op: Type.Union([Type.Literal("replace_symbol"), Type.Literal("insert_before_symbol"), Type.Literal("insert_after_symbol"), Type.Literal("delete_symbol")]),
  symbol: Type.String(),
  text: Type.Optional(Type.String()),
});

type Result = {
  output: Array<{ type: "text"; text: string }>;
  isError?: true;
  details?: { diff: string; firstChangedLine?: number; patch: string };
};

function fail(text: string): Result {
  return { output: [{ type: "text", text }], isError: true };
}

function ambiguous(symbol: string, hits: ExtractedSymbol[]): string {
  return [`ambiguous symbol ${symbol}`, ...hits.map((hit) => `${hit.name} L${hit.startLine}-L${hit.endLine}`)].join("\n");
}

function resolveSymbol(symbols: ExtractedSymbol[], symbol: string): { symbol: ExtractedSymbol } | { error: string } {
  const marker = /#(\d+)$/.exec(symbol);
  const path = marker ? symbol.slice(0, marker.index) : symbol;
  const index = marker ? Number(marker[1]) : undefined;
  const hits = symbols.filter((item) => item.name === path);
  if (hits.length === 0) return { error: `no match for ${symbol}` };
  if (index === undefined) return hits.length === 1 ? { symbol: hits[0]! } : { error: ambiguous(symbol, hits) };
  const picked = hits[index - 1];
  return picked ? { symbol: picked } : { error: ambiguous(symbol, hits) };
}

function symbolsOf(language: SourceLanguage, source: string): Promise<{ symbols: ExtractedSymbol[]; hadError: boolean; error?: { line: number; column: number } }> {
  if (language === "markdown") return Promise.resolve({ symbols: markdownSymbols(source), hadError: false });
  return parseSource(language, source);
}

function apply(content: string, op: Op, symbol: ExtractedSymbol, text: string): string {
  const start = symbol.expandedStart;
  const end = symbol.expandedEnd;
  if (op === "insert_before_symbol") return content.slice(0, start) + text + content.slice(start);
  if (op === "insert_after_symbol") return content.slice(0, end) + text + content.slice(end);
  return content.slice(0, start) + (op === "delete_symbol" ? "" : text) + content.slice(end);
}

function successText(op: Op, symbolArg: string, target: ExtractedSymbol, text: string, next: ExtractedSymbol[]): string {
  if (op === "delete_symbol") {
    const after = next.find((item) => item.startIndex >= target.expandedStart);
    const before = [...next].reverse().find((item) => item.endIndex <= target.expandedStart);
    const neighbour = after ?? before;
    return neighbour ? formatSymbolLine(neighbour) : `deleted ${symbolArg}`;
  }
  if (op === "replace_symbol") {
    const end = target.expandedStart + text.length;
    const inside = next.filter((item) => item.startIndex >= target.expandedStart && item.startIndex < end).sort((left, right) => left.depth - right.depth || left.startIndex - right.startIndex);
    const covering = next.filter((item) => item.startIndex <= target.expandedStart && target.expandedStart < item.endIndex).sort((left, right) => left.endIndex - left.startIndex - (right.endIndex - right.startIndex));
    const picked = inside[0] ?? covering[0];
    return picked ? formatSymbolLine(picked) : formatSymbolLine(target);
  }
  const shifted = op === "insert_before_symbol" ? target.startIndex + text.length : target.startIndex;
  const picked = next.find((item) => item.name === target.name && item.startIndex === shifted) ?? next.find((item) => item.startIndex === shifted);
  return picked ? formatSymbolLine(picked) : formatSymbolLine(target);
}

async function readSource(env: ExecutionEnv, absolutePath: string, context: Context): Promise<{ content: string; bom: string; ending: "\n" | "\r\n" } | Result> {
  const info = await env.fileInfo(absolutePath, context);
  if (!info.ok) return fail(info.error.message);
  if (info.value.kind !== "file") return fail(`Not a file: ${absolutePath}`);
  const read = await env.readTextFile(absolutePath, context);
  if (!read.ok) return fail(read.error.message);
  const { bom, text } = stripBom(read.value);
  const ending = detectLineEnding(text);
  return { content: normalizeToLF(text), bom, ending };
}

export function createAstEditTool() {
  return defineTool({
    name: "ast_edit",
    description:
      "Edit one declaration by the dotted path outline prints. op is replace_symbol, insert_before_symbol, insert_after_symbol, or delete_symbol. symbol is that path; add #2 to pick the 2nd match in source order. text is required except for delete_symbol. The range includes an adjacent leading doc comment or decorator with no blank line between. A result that introduces a parse error is not written. Pattern rewrite across files is not this tool; use bash with ast-grep.",
    parameters,
    async execute(args, api, context): Promise<Result> {
      const env = requireEnv(api);
      if (args.op !== "delete_symbol" && args.text === undefined) return fail("text is required");
      const language = languageOf(args.path);
      if (!language) return fail("unsupported language; use read");
      let absolutePath: string;
      try {
        absolutePath = await resolveToolPath(env, args.path, context);
      } catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
      }
      const relativePath = args.path.startsWith("/") || args.path.startsWith("\\") ? await env.relativePath(absolutePath, context) : args.path;
      return withFileMutationQueue(env, absolutePath, async () => {
        const read = await readSource(env, absolutePath, context);
        if ("output" in read) return read;
        let parsed: Awaited<ReturnType<typeof symbolsOf>>;
        try {
          parsed = await symbolsOf(language, read.content);
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
        const resolved = resolveSymbol(parsed.symbols, args.symbol);
        if ("error" in resolved) return fail(resolved.error);
        const text = (args.text ?? "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
        const next = apply(read.content, args.op, resolved.symbol, text);
        let again: Awaited<ReturnType<typeof symbolsOf>>;
        try {
          again = await symbolsOf(language, next);
        } catch (error) {
          return fail(error instanceof Error ? error.message : String(error));
        }
        if (!parsed.hadError && again.hadError) {
          const where = again.error ? ` at line ${again.error.line}, column ${again.error.column}` : "";
          return fail(`parse error${where}`);
        }
        const write = await env.writeFile(absolutePath, read.bom + restoreLineEndings(next, read.ending), context);
        if (!write.ok) return fail(write.error.message);
        const diff = generateDiffString(read.content, next);
        return {
          output: [{ type: "text", text: successText(args.op, args.symbol, resolved.symbol, text, again.symbols) }],
          details: {
            diff: diff.diff,
            patch: generateUnifiedPatch(relativePath, read.content, next),
            ...(diff.firstChangedLine === undefined ? {} : { firstChangedLine: diff.firstChangedLine }),
          },
        };
      }, context);
    },
  });
}
