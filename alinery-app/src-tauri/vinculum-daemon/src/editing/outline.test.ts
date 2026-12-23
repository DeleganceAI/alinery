import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { DEFAULT_MAX_BYTES } from "../../node_modules/@earendil-works/pi-durable/dist/truncate.js";
import { afterEach, expect, test } from "bun:test";
import { createOutlineTool } from "./outline.ts";
import { formatOutline, markdownSymbols } from "./symbols.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function rig() {
  const cwd = mkdtempSync(join(tmpdir(), "outline-"));
  dirs.push(cwd);
  const real = new NodeExecutionEnv({ cwd });
  const calls: string[] = [];
  const env = {
    absolutePath: (path: string, context: unknown) => real.absolutePath(path, context as never),
    exists: (path: string, context: unknown) => real.exists(path, context as never),
    fileInfo: async (path: string, context: unknown) => {
      calls.push("fileInfo");
      return real.fileInfo(path, context as never);
    },
    readTextFile: async (path: string, context: unknown) => {
      calls.push("readTextFile");
      return real.readTextFile(path, context as never);
    },
  };
  return { cwd, env, calls, api: { env } };
}

test("omitting depth matches depth 2, and a level-3 heading is omitted", async () => {
  const { cwd, api } = rig();
  const source = "# Title\n\n## Sub\n\n### Deep\n";
  writeFileSync(join(cwd, "notes.md"), source);
  const tool = createOutlineTool();
  const omitted = await tool.execute({ path: "notes.md" }, api, BACKGROUND_CONTEXT);
  const explicit = await tool.execute({ path: "notes.md", depth: 2 }, api, BACKGROUND_CONTEXT);
  const expected = formatOutline(markdownSymbols(source), 2);
  expect(omitted.output[0]?.text).toBe(expected);
  expect(explicit.output[0]?.text).toBe(expected);
  expect(omitted.output[0]?.text).not.toContain("Deep");
  expect(omitted.isError).toBeUndefined();
});

test("an unsupported extension is not a guess", async () => {
  const { cwd, api } = rig();
  writeFileSync(join(cwd, "page.jsx"), "export function f() { return <a/> }\n");
  const result = await createOutlineTool().execute({ path: "page.jsx" }, api, BACKGROUND_CONTEXT);
  expect(result.isError).toBe(true);
  expect(result.output[0]?.text).toBe("unsupported language; use read");
});

test("a file over the read byte limit is an error and is not read", async () => {
  const { cwd, api, calls } = rig();
  writeFileSync(join(cwd, "big.ts"), "x".repeat(DEFAULT_MAX_BYTES + 1));
  const result = await createOutlineTool().execute({ path: "big.ts" }, api, BACKGROUND_CONTEXT);
  expect(result.isError).toBe(true);
  expect(result.output[0]?.text).toBe("file is over the 50.0KB limit; use read");
  expect(calls).toEqual(["fileInfo"]);
});

test("a source outline is read through fileInfo and readTextFile", async () => {
  const { cwd, api, calls } = rig();
  writeFileSync(join(cwd, "a.ts"), "export function greet() { return 1; }\n");
  const result = await createOutlineTool().execute({ path: "a.ts" }, api, BACKGROUND_CONTEXT);
  expect(result.output[0]?.text).toBe("function greet  L1-L1");
  expect(calls).toEqual(["fileInfo", "readTextFile"]);
});
