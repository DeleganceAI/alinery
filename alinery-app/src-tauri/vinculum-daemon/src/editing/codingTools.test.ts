import { readFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createBashTool, createEditTool, createReadTool } from "@earendil-works/pi-durable/tools";
import { afterEach, expect, test } from "bun:test";
import { codingTools } from "./codingTools.ts";
import { createHashlineEditTool } from "./hashlineEdit.ts";
import { createHashlineReadTool } from "./hashlineRead.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("replace mode keeps today's read and edit schemas and the same edit round trip", async () => {
  const tools = codingTools("replace");
  const read = createReadTool();
  const edit = createEditTool();
  expect(tools.read.name).toBe("read");
  expect(tools.edit.name).toBe("edit");
  expect(JSON.stringify(tools.read.parameters)).toBe(JSON.stringify(read.parameters));
  expect(JSON.stringify(tools.edit.parameters)).toBe(JSON.stringify(edit.parameters));
  const cwd = mkdtempSync(join(tmpdir(), "coding-tools-"));
  dirs.push(cwd);
  const env = new NodeExecutionEnv({ cwd });
  const api = { env };
  const args = { path: "a.txt", edits: [{ oldText: "hello", newText: "world" }] };
  await env.writeFile(join(cwd, "a.txt"), "hello\n", BACKGROUND_CONTEXT);
  await tools.edit.execute(args, api, BACKGROUND_CONTEXT);
  const viaTools = readFileSync(join(cwd, "a.txt"), "utf8");
  await env.writeFile(join(cwd, "b.txt"), "hello\n", BACKGROUND_CONTEXT);
  await edit.execute({ path: "b.txt", edits: [{ oldText: "hello", newText: "world" }] }, api, BACKGROUND_CONTEXT);
  expect(viaTools).toBe(readFileSync(join(cwd, "b.txt"), "utf8"));
  expect(viaTools).toBe("world\n");
});

test("hashline mode installs hashline read and edit under the same names", () => {
  const tools = codingTools("hashline");
  const replace = codingTools("replace");
  expect(tools.read.name).toBe("read");
  expect(tools.edit.name).toBe("edit");
  expect(JSON.stringify(tools.read.parameters)).toBe(JSON.stringify(createHashlineReadTool().parameters));
  expect(JSON.stringify(tools.edit.parameters)).toBe(JSON.stringify(createHashlineEditTool().parameters));
  expect(JSON.stringify(tools.edit.parameters)).not.toBe(JSON.stringify(replace.edit.parameters));
});

test("outline and ast_edit are present in both modes", () => {
  for (const editor of ["replace", "hashline"] as const) {
    const tools = codingTools(editor);
    expect(tools.outline.name).toBe("outline");
    expect(tools.astEdit.name).toBe("ast_edit");
  }
});

test("write and bash stay the built-in factories in codingExtension", () => {
  expect(createBashTool().name).toBe("bash");
  const source = readFileSync(new URL("../main.ts", import.meta.url), "utf8");
  expect(source).toContain("createBashTool()");
  expect(source).toContain("xd://alinery_phase_complete");
  expect(source).toContain("The playbook prompt adds `i` beside path and content.");
});
