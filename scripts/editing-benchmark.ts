// Deterministic edit-tool benchmark. Does not call a model. Not part of scripts/check.sh.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "../alinery-app/src-tauri/vinculum-daemon/node_modules/@earendil-works/chord/dist/context/index.js";
import { estimateContextTokens } from "../alinery-app/src-tauri/vinculum-daemon/node_modules/@earendil-works/pi-ai/dist/utils/estimate.js";
import { NodeExecutionEnv } from "../alinery-app/src-tauri/vinculum-daemon/node_modules/@earendil-works/pi-durable/dist/env/node.js";
import { codingTools } from "../alinery-app/src-tauri/vinculum-daemon/src/editing/codingTools.ts";
import { lineTag } from "../alinery-app/src-tauri/vinculum-daemon/src/editing/hashline.ts";

type Operation = {
  name: string;
  line: number;
  tag?: string;
  oldText: string;
  newText: string;
  hashline: { op: "replace" | "insert_after" | "delete"; text?: string };
};

type Tasks = { formula: string; sizes: number[]; operations: Operation[] };

const tasks = JSON.parse(readFileSync(join(import.meta.dir, "editing-benchmark-tasks.json"), "utf8")) as Tasks;

function generated(size: number): string {
  let text = "";
  for (let i = 1; i <= size; i++) text += `line ${i}\n`;
  return text;
}

function hashlineEdit(op: Operation): Record<string, unknown> {
  const tag = op.name === "stale" ? (op.tag ?? "000") : lineTag(`line ${op.line}`);
  const anchor = `${op.line}#${tag}`;
  if (op.hashline.op === "insert_after") return { op: "insert_after", at: anchor, text: op.hashline.text ?? "" };
  if (op.hashline.op === "delete") return { op: "delete", start: anchor };
  return { op: "replace", start: anchor, text: op.hashline.text ?? "" };
}

function argumentsFor(mode: "replace" | "hashline", op: Operation): Record<string, unknown> {
  if (mode === "replace") return { path: "bench.txt", edits: [{ oldText: op.oldText, newText: op.newText }] };
  return { path: "bench.txt", edits: [hashlineEdit(op)] };
}

function tokensOf(args: Record<string, unknown>): number {
  return estimateContextTokens([{ role: "user", content: [{ type: "text", text: JSON.stringify(args) }] }]).tokens;
}

async function runMode(mode: "replace" | "hashline", size: number, source: string): Promise<void> {
  const tools = codingTools(mode);
  let failed = 0;
  let tokenSum = 0;
  let succeeded = 0;
  for (const op of tasks.operations) {
    const dir = mkdtempSync(join(tmpdir(), "editing-benchmark-"));
    const args = argumentsFor(mode, op);
    try {
      writeFileSync(join(dir, "bench.txt"), source);
      const env = new NodeExecutionEnv({ cwd: dir });
      const result = await tools.edit.execute(args as never, { env }, BACKGROUND_CONTEXT);
      if (result.isError) failed += 1;
      else {
        succeeded += 1;
        tokenSum += tokensOf(args);
      }
    } catch {
      failed += 1;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  const total = tasks.operations.length;
  const rate = failed / total;
  const perEdit = succeeded === 0 ? 0 : tokenSum / succeeded;
  console.log(`size=${size} mode=${mode} failed_edit_rate=${rate} argument_tokens_per_successful_edit=${perEdit} tool_calls=${total}`);
}

for (const size of tasks.sizes) {
  const source = generated(size);
  if (source.split("\n").length - 1 !== size) throw new Error(`size ${size} did not generate ${size} lines`);
  await runMode("replace", size, source);
  await runMode("hashline", size, source);
}
