// Manual prompts for the editing benchmark. Does not call a model and is not a CI result.
import { readFileSync } from "node:fs";
import { join } from "node:path";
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

if (process.env.ALINERY_EDITING_BENCHMARK_LIVE !== "1") {
  console.log("Usage: ALINERY_EDITING_BENCHMARK_LIVE=1 bun scripts/editing-benchmark-live.ts");
  console.log("Prints the editing-benchmark task prompts for a person to send to a model.");
  console.log("Does not call a model. Not a CI result.");
  process.exit(0);
}

for (const size of tasks.sizes) {
  for (const mode of ["replace", "hashline"] as const) {
    console.log(`# size=${size} mode=${mode}`);
    console.log(`File bench.txt has exactly ${size} lines. Each line is \`line \${i}\` with a trailing newline, i from 1 to ${size}. Apply these four edit calls, one at a time, each against a fresh copy of that file.`);
    for (const op of tasks.operations) {
      if (mode === "replace") {
        console.log(`- ${op.name}: edit path=bench.txt oldText=${JSON.stringify(op.oldText)} newText=${JSON.stringify(op.newText)}`);
      } else {
        const tag = op.name === "stale" ? (op.tag ?? "000") : lineTag(`line ${op.line}`);
        const anchor = `${op.line}#${tag}`;
        const text = op.hashline.text === undefined ? "" : ` text=${JSON.stringify(op.hashline.text)}`;
        const at = op.hashline.op === "insert_after" ? `at=${anchor}` : `start=${anchor}`;
        console.log(`- ${op.name}: edit path=bench.txt op=${op.hashline.op} ${at}${text}`);
      }
    }
    console.log("");
  }
}
