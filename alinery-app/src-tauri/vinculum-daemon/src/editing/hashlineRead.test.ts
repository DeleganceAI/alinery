import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createReadTool } from "@earendil-works/pi-durable/tools";
import { afterEach, expect, test } from "bun:test";
import { formatLine } from "./hashline.ts";
import { createHashlineReadTool } from "./hashlineRead.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function rig() {
  const cwd = mkdtempSync(join(tmpdir(), "hashline-read-"));
  dirs.push(cwd);
  const env = new NodeExecutionEnv({ cwd });
  const api = { env, agent: async () => ({ model: undefined }), models: { getModel: () => undefined } };
  return { cwd, env, api };
}

const ANCHOR = /[0-9]+#[0-9a-z]{3}\|/;

test("a windowed read keeps absolute file line numbers", async () => {
  const { cwd, api } = rig();
  writeFileSync(join(cwd, "a.txt"), "a\nb\nc\n");
  const tool = createHashlineReadTool();
  const result = await tool.execute({ path: "a.txt", offset: 2, limit: 1 }, api, BACKGROUND_CONTEXT);
  expect(result.output).toEqual([{ type: "text", text: formatLine(2, "b") }]);
  expect(result.output[0]?.text.startsWith("2#")).toBe(true);
});

test("a read past the line limit uses the built-in continuation and does not tag the notice", async () => {
  const { cwd, api } = rig();
  writeFileSync(join(cwd, "big.txt"), Array.from({ length: 2001 }, (_, i) => `row ${i + 1}`).join("\n"));
  const result = await createHashlineReadTool().execute({ path: "big.txt" }, api, BACKGROUND_CONTEXT);
  const notice = result.diagnostics?.find((item) => item.code === "truncated")?.message ?? "";
  expect(notice).toBe("Showing lines 1-2000 of 2001. Use offset=2001 to continue.");
  expect(notice).not.toMatch(ANCHOR);
  expect(result.output[0]?.text.startsWith("1#")).toBe(true);
  expect(result.output[0]?.text).toContain("\n2000#");
  expect(result.output[0]?.text).not.toContain("2001#");
});

test("a read past the byte limit uses the built-in byte continuation and does not tag the notice", async () => {
  const { cwd, api } = rig();
  writeFileSync(join(cwd, "wide.txt"), `${"x".repeat(40_000)}\n${"y".repeat(40_000)}\n`);
  const result = await createHashlineReadTool().execute({ path: "wide.txt" }, api, BACKGROUND_CONTEXT);
  const notice = result.diagnostics?.find((item) => item.code === "truncated")?.message ?? "";
  expect(notice).toContain("(50.0KB limit)");
  expect(notice).toMatch(/^Showing lines 1-\d+ of \d+ \(50\.0KB limit\)\. Use offset=\d+ to continue\.$/);
  expect(notice).not.toMatch(ANCHOR);
});

test("a line over the byte limit keeps the built-in partial-line notice untagged", async () => {
  const { cwd, api } = rig();
  writeFileSync(join(cwd, "huge.txt"), "z".repeat(60_000));
  const result = await createHashlineReadTool().execute({ path: "huge.txt" }, api, BACKGROUND_CONTEXT);
  const notice = result.diagnostics?.[0]?.message ?? "";
  expect(notice).toMatch(/^Line 1 is [\d.]+KB, exceeds the 50\.0KB limit; showing its first [\d.]+KB\. Use bash: sed -n '1p' huge\.txt \| tail -c \+\d+$/);
  expect(notice).not.toMatch(ANCHOR);
  expect(result.output[0]?.text ?? "").not.toMatch(ANCHOR);
});

test("a PNG, a file with a NUL in the first 8KB, and a directory match the built-in read", async () => {
  const { cwd, api } = rig();
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  writeFileSync(join(cwd, "a.png"), png);
  writeFileSync(join(cwd, "bin.dat"), Buffer.from([0x68, 0x69, 0x00, 0x21]));
  mkdirSync(join(cwd, "dir"));
  const hashline = createHashlineReadTool();
  const builtin = createReadTool();
  for (const path of ["a.png", "bin.dat", "dir"]) {
    let ours: unknown;
    let theirs: unknown;
    let ourError = "";
    let theirError = "";
    try {
      ours = await hashline.execute({ path }, api, BACKGROUND_CONTEXT);
    } catch (error) {
      ourError = error instanceof Error ? error.message : String(error);
    }
    try {
      theirs = await builtin.execute({ path }, api, BACKGROUND_CONTEXT);
    } catch (error) {
      theirError = error instanceof Error ? error.message : String(error);
    }
    expect(ourError).toBe(theirError);
    expect(ours).toEqual(theirs);
  }
});

test("the description states the four anchor rules", () => {
  const description = createHashlineReadTool().description;
  expect(description).toContain("Anchors are n#h.");
  expect(description).toContain("They come only from read and edit output.");
  expect(description).toContain("Never invent them.");
  expect(description).toContain("Never copy them into file content.");
});
