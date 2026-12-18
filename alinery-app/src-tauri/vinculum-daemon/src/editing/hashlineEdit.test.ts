import { readFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { afterEach, expect, test } from "bun:test";
import { formatLine, lineTag } from "./hashline.ts";
import { createHashlineEditTool } from "./hashlineEdit.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function rig() {
  const cwd = mkdtempSync(join(tmpdir(), "hashline-edit-"));
  dirs.push(cwd);
  const env = new NodeExecutionEnv({ cwd });
  return { cwd, env, api: { env }, ctx: BACKGROUND_CONTEXT };
}

function anchor(line: number, text: string): string {
  return `${line}#${lineTag(text)}`;
}

async function edit(raw: { path: string; edits: unknown }, api: { env: NodeExecutionEnv }) {
  const tool = createHashlineEditTool();
  const prepared = tool.prepareArguments ? tool.prepareArguments(raw) : raw;
  return tool.execute(prepared as { path: string; edits: never[] }, api, BACKGROUND_CONTEXT);
}

async function write(env: NodeExecutionEnv, path: string, content: string) {
  const result = await env.writeFile(path, content, BACKGROUND_CONTEXT);
  if (!result.ok) throw result.error;
}

test("replace, insert including 0, delete, and an omitted end apply", async () => {
  const { cwd, env, api } = rig();
  const path = join(cwd, "a.txt");
  await write(env, path, "a\nb\nc\nd");
  const replaced = await edit({ path, edits: [{ op: "replace", start: anchor(2, "b"), text: "B\n" }] }, api);
  expect(readFileSync(path, "utf8")).toBe("a\nB\nc\nd");
  expect(replaced.isError).toBeUndefined();
  await edit({ path, edits: [{ op: "insert_after", at: "0", text: "Z\n" }] }, api);
  expect(readFileSync(path, "utf8")).toBe("Z\na\nB\nc\nd");
  await edit({ path, edits: [{ op: "delete", start: anchor(4, "c") }] }, api);
  expect(readFileSync(path, "utf8")).toBe("Z\na\nB\nd");
  await edit({ path, edits: [{ op: "replace", start: anchor(1, "Z"), end: anchor(2, "a"), text: "Q\n" }] }, api);
  expect(readFileSync(path, "utf8")).toBe("Q\nB\nd");
});

test("edits as a JSON string and as a single edit object are accepted", async () => {
  const { cwd, env, api } = rig();
  const path = join(cwd, "a.txt");
  await write(env, path, "a\nb");
  await edit({ path, edits: JSON.stringify([{ op: "replace", start: anchor(1, "a"), text: "A\n" }]) }, api);
  expect(readFileSync(path, "utf8")).toBe("A\nb");
  await edit({ path, edits: { op: "replace", start: anchor(2, "b"), text: "B" } }, api);
  expect(readFileSync(path, "utf8")).toBe("A\nB");
});

test("a stale anchor writes nothing and does not require a prior read", async () => {
  const { cwd, env, api } = rig();
  const path = join(cwd, "a.txt");
  await write(env, path, "one\ntwo\nthree");
  const result = await edit({ path, edits: [{ op: "replace", start: "2#000", text: "nope\n" }] }, api);
  expect(result.isError).toBe(true);
  expect(result.details).toBeUndefined();
  expect(result.output[0]?.text).toContain("2#000");
  expect(result.output[0]?.text).toContain(formatLine(1, "one"));
  expect(result.output[0]?.text).toContain(formatLine(2, "two"));
  expect(result.output[0]?.text).toContain(formatLine(3, "three"));
  expect(readFileSync(path, "utf8")).toBe("one\ntwo\nthree");
});

test("a batch whose second edit is stale writes nothing", async () => {
  const { cwd, env, api } = rig();
  const path = join(cwd, "a.txt");
  await write(env, path, "one\ntwo\nthree");
  const result = await edit({
    path,
    edits: [
      { op: "replace", start: anchor(1, "one"), text: "ONE\n" },
      { op: "delete", start: "3#000" },
    ],
  }, api);
  expect(result.isError).toBe(true);
  expect(result.output[0]?.text).toContain("3#000");
  expect(readFileSync(path, "utf8")).toBe("one\ntwo\nthree");
});

test("an out-of-range line writes nothing and shows the nearer end", async () => {
  const { cwd, env, api } = rig();
  const path = join(cwd, "a.txt");
  await write(env, path, "one\ntwo\nthree");
  const result = await edit({ path, edits: [{ op: "delete", start: "9#tfp" }] }, api);
  expect(result.isError).toBe(true);
  expect(result.output[0]?.text).toContain("9#tfp");
  expect(result.output[0]?.text).toContain("line out of range");
  expect(result.output[0]?.text).toContain(formatLine(1, "one"));
  expect(result.output[0]?.text).toContain(formatLine(3, "three"));
  expect(readFileSync(path, "utf8")).toBe("one\ntwo\nthree");
});

test("overlap, including an insert inside a replaced range, writes nothing; adjacent ranges apply", async () => {
  const { cwd, env, api } = rig();
  const path = join(cwd, "a.txt");
  await write(env, path, "a\nb\nc\nd");
  const overlap = await edit({
    path,
    edits: [
      { op: "replace", start: anchor(1, "a"), end: anchor(3, "c"), text: "Z\n" },
      { op: "insert_after", at: anchor(2, "b"), text: "Q\n" },
    ],
  }, api);
  expect(overlap.isError).toBe(true);
  expect(overlap.output[0]?.text).toBe("edits overlap; nothing was written.");
  expect(overlap.details).toBeUndefined();
  expect(readFileSync(path, "utf8")).toBe("a\nb\nc\nd");
  const adjacent = await edit({
    path,
    edits: [
      { op: "replace", start: anchor(1, "a"), text: "A\n" },
      { op: "replace", start: anchor(2, "b"), text: "B\n" },
    ],
  }, api);
  expect(adjacent.isError).toBeUndefined();
  expect(readFileSync(path, "utf8")).toBe("A\nB\nc\nd");
});

test("two inserts at one anchor, and an empty edits array, write nothing", async () => {
  const { cwd, env, api } = rig();
  const path = join(cwd, "a.txt");
  await write(env, path, "a\nb");
  const twice = await edit({
    path,
    edits: [
      { op: "insert_after", at: "0", text: "Z\n" },
      { op: "insert_after", at: "0", text: "Y\n" },
    ],
  }, api);
  expect(twice.isError).toBe(true);
  expect(readFileSync(path, "utf8")).toBe("a\nb");
  await expect(edit({ path, edits: [] }, api)).rejects.toThrow("Edit tool input is invalid. edits must contain at least one replacement.");
  expect(readFileSync(path, "utf8")).toBe("a\nb");
});

test("edits apply bottom-up so earlier line numbers stay valid", async () => {
  const { cwd, env, api } = rig();
  const path = join(cwd, "a.txt");
  await write(env, path, "1\n2\n3\n4\n5");
  await edit({
    path,
    edits: [
      { op: "replace", start: anchor(1, "1"), text: "A\nB\n" },
      { op: "replace", start: anchor(4, "4"), text: "D\n" },
    ],
  }, api);
  expect(readFileSync(path, "utf8")).toBe("A\nB\n2\n3\nD\n5");
});

test("BOM is preserved and CRLF is restored from LF text", async () => {
  const { cwd, env, api } = rig();
  const path = join(cwd, "a.txt");
  await write(env, path, "\uFEFFa\r\nb\r\n");
  await edit({ path, edits: [{ op: "replace", start: anchor(1, "a"), text: "A\n" }] }, api);
  expect(readFileSync(path, "utf8")).toBe("\uFEFFA\r\nb\r\n");
});

test("empty replace deletes, and text keeps only the newlines it contains", async () => {
  const { cwd, env, api } = rig();
  const path = join(cwd, "a.txt");
  await write(env, path, "a\nb\nc");
  await edit({ path, edits: [{ op: "replace", start: anchor(2, "b"), text: "" }] }, api);
  expect(readFileSync(path, "utf8")).toBe("a\nc");
  await write(env, path, "a\nb");
  await edit({ path, edits: [{ op: "replace", start: anchor(2, "b"), text: "B" }] }, api);
  expect(readFileSync(path, "utf8")).toBe("a\nB");
  await write(env, path, "a\nb");
  await edit({ path, edits: [{ op: "replace", start: anchor(2, "b"), text: "B\n" }] }, api);
  expect(readFileSync(path, "utf8")).toBe("a\nB\n");
});

test("a 5,000-line edit changes only the anchored line", async () => {
  const { cwd, env, api } = rig();
  const path = join(cwd, "a.txt");
  const lines = Array.from({ length: 5000 }, (_, index) => `L${index + 1}`);
  await write(env, path, lines.join("\n"));
  await edit({ path, edits: [{ op: "replace", start: anchor(2500, "L2500"), text: "MID\n" }] }, api);
  const next = readFileSync(path, "utf8").split("\n");
  expect(next[2498]).toBe("L2499");
  expect(next[2499]).toBe("MID");
  expect(next[2500]).toBe("L2501");
  expect(next).toHaveLength(5000);
});

test("success text, details, and two lines of fresh context", async () => {
  const { cwd, env, api } = rig();
  const path = join(cwd, "a.txt");
  await write(env, path, "1\n2\n3\n4\n5\n6\n7");
  const result = await edit({ path, edits: [{ op: "replace", start: anchor(4, "4"), text: "X\n" }] }, api);
  const lines = [
    formatLine(2, "2"),
    formatLine(3, "3"),
    formatLine(4, "X"),
    formatLine(5, "5"),
    formatLine(6, "6"),
  ];
  expect(result.output[0]?.text).toBe(`Successfully applied 1 edit(s) in ${path}.\n${lines.join("\n")}`);
  expect(result.details?.diff).toContain("X");
  expect(result.details?.patch).toContain("a.txt");
  expect(typeof result.details?.firstChangedLine).toBe("number");
  expect(result.output[0]?.text).not.toContain(formatLine(1, "1"));
  expect(result.output[0]?.text).not.toContain(formatLine(7, "7"));
});

test("a multi-edit success span covers every touched new-file line", async () => {
  const { cwd, env, api } = rig();
  const path = join(cwd, "a.txt");
  const original = Array.from({ length: 30 }, (_, index) => `L${index + 1}`);
  await write(env, path, `${original.join("\n")}\n`);
  const inserted = Array.from({ length: 20 }, (_, index) => `N${index}`);
  const result = await edit({
    path,
    edits: [
      { op: "replace", start: anchor(2, "L2"), text: `${inserted.join("\n")}\n` },
      { op: "replace", start: anchor(25, "L25"), text: "CHANGED\n" },
    ],
  }, api);
  const expected = ["L1", ...inserted, ...original.slice(2, 24), "CHANGED", ...original.slice(25)];
  expect(readFileSync(path, "utf8")).toBe(`${expected.join("\n")}\n`);
  const span = expected.slice(0, 46).map((line, index) => formatLine(index + 1, line));
  expect(result.output[0]?.text).toBe(`Successfully applied 2 edit(s) in ${path}.\n${span.join("\n")}`);
  expect(result.output[0]?.text).toContain(formatLine(2, "N0"));
  expect(result.output[0]?.text).toContain(formatLine(21, "N19"));
  expect(result.output[0]?.text).toContain(formatLine(44, "CHANGED"));
  expect(result.output[0]?.text).not.toContain("|L25");
  expect(result.isError).toBeUndefined();
});
