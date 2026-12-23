import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Context } from "@earendil-works/chord/context";
import { Type } from "@earendil-works/pi-ai";
import { defineTool } from "@earendil-works/pi-durable";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { requireEnv } from "../../node_modules/@earendil-works/pi-durable/dist/tools/env.js";
import { resolveReadToolPath } from "../../node_modules/@earendil-works/pi-durable/dist/tools/path-utils.js";
import { DEFAULT_MAX_BYTES, formatSize } from "../../node_modules/@earendil-works/pi-durable/dist/truncate.js";
import { formatOutline, languageOf, markdownSymbols, parseSource, type SourceLanguage } from "./symbols.ts";

const UNSUPPORTED = "unsupported language; use read";

export async function outlineText(env: ExecutionEnv, path: string, depth: number | undefined, context: Context): Promise<{ text: string; isError?: boolean }> {
  const language = languageOf(path);
  if (!language) return { text: UNSUPPORTED, isError: true };
  let absolute: string;
  try {
    absolute = await resolveReadToolPath(env, path, context);
  } catch (error) {
    return { text: error instanceof Error ? error.message : String(error), isError: true };
  }
  const info = await env.fileInfo(absolute, context);
  if (!info.ok) return { text: info.error.message, isError: true };
  if (info.value.size > DEFAULT_MAX_BYTES) return { text: `file is over the ${formatSize(DEFAULT_MAX_BYTES)} limit; use read`, isError: true };
  const read = await env.readTextFile(absolute, context);
  if (!read.ok) return { text: read.error.message, isError: true };
  return render(language, read.value, depth ?? 2);
}

async function render(language: SourceLanguage, source: string, depth: number): Promise<{ text: string; isError?: boolean }> {
  if (language === "markdown") return { text: formatOutline(markdownSymbols(source), depth) };
  try {
    const parsed = await parseSource(language, source);
    return { text: formatOutline(parsed.symbols, depth) };
  } catch (error) {
    return { text: error instanceof Error ? error.message : String(error), isError: true };
  }
}

export function createOutlineTool() {
  return defineTool({
    name: "outline",
    description:
      'List the declarations in a source file. path is the file. depth defaults to 2 and keeps symbols at most that many levels deep (top-level is 1; a markdown heading uses its ATX level). Each line is "<kind> <name>  L<start>-L<end>", declarations only. name is the dotted path, which ast_edit\'s symbol copies. An unsupported extension is an error, not a guess. A file over the read byte limit is an error.',
    parameters: Type.Object({
      path: Type.String(),
      depth: Type.Optional(Type.Number()),
    }),
    async execute(args, api, context) {
      const result = await outlineText(requireEnv(api), args.path, args.depth, context);
      return {
        output: result.text ? [{ type: "text" as const, text: result.text }] : [],
        ...(result.isError ? { isError: true as const } : {}),
      };
    },
  });
}

/** Same outline the tool calls. Prints the text and returns 0, or the error and 1. */
export async function outlineSelfCheck(path: string): Promise<number> {
  const env = new NodeExecutionEnv({ cwd: process.cwd() });
  const result = await outlineText(env, path, undefined, BACKGROUND_CONTEXT);
  console.log(result.text);
  return result.isError ? 1 : 0;
}
