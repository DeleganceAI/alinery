import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { afterEach, expect, test } from "bun:test";
import { createAstEditTool } from "./astEdit.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function rig(name: string, source: string) {
  const cwd = mkdtempSync(join(tmpdir(), "ast-edit-"));
  dirs.push(cwd);
  writeFileSync(join(cwd, name), source);
  const env = new NodeExecutionEnv({ cwd });
  return { cwd, path: join(cwd, name), api: { env } };
}

const tool = createAstEditTool();

const languages = [
  { ext: "ts", source: "export function greet() { return 1; }\n", symbol: "greet", replace: "export function greet() { return 2; }\n", expect: "return 2", comment: "// inserted\n" },
  { ext: "tsx", source: "export function greet() { return <a/>; }\n", symbol: "greet", replace: "export function greet() { return <b/>; }\n", expect: "<b/>", comment: "// inserted\n" },
  { ext: "js", source: "export function greet() { return 1; }\n", symbol: "greet", replace: "export function greet() { return 2; }\n", expect: "return 2", comment: "// inserted\n" },
  { ext: "rs", source: "fn greet() {}\n", symbol: "greet", replace: "fn greet() { let _n = 2; }\n", expect: "_n", comment: "// inserted\n" },
  { ext: "py", source: "def greet():\n    return 1\n", symbol: "greet", replace: "def greet():\n    return 2\n", expect: "return 2", comment: "# inserted\n" },
  { ext: "go", source: "func Greet() {}\n", symbol: "Greet", replace: "func Greet() {}\n", expect: "func Greet()", comment: "// inserted\n" },
] as const;

test("each op works on each of the six languages", async () => {
  for (const language of languages) {
    for (const op of ["replace_symbol", "insert_before_symbol", "insert_after_symbol", "delete_symbol"] as const) {
      const name = `a.${language.ext}`;
      const source = language.source;
      const { path, api } = rig(name, source);
      const text = op === "replace_symbol" ? language.replace : op === "delete_symbol" ? undefined : language.comment;
      const result = await tool.execute({ path: name, op, symbol: language.symbol, ...(text !== undefined ? { text } : {}) }, api, BACKGROUND_CONTEXT);
      const written = readFileSync(path, "utf8");
      expect(result.isError, `${language.ext} ${op} ${result.output[0]?.text}`).toBeUndefined();
      expect(result.details?.diff).toBeTypeOf("string");
      expect(result.details?.patch).toBeTypeOf("string");
      if (op === "replace_symbol") expect(written).toContain(language.expect);
      if (op === "insert_before_symbol") expect(written.startsWith(language.comment)).toBe(true);
      if (op === "insert_after_symbol") expect(written).toContain(language.comment);
      if (op === "delete_symbol") {
        expect(written).not.toContain(language.symbol === "Greet" ? "func Greet" : "greet");
        expect(result.output[0]?.text).toBe(`deleted ${language.symbol}`);
      } else {
        expect(result.output[0]?.text).toContain(` ${language.symbol}  L`);
      }
    }
  }
});

test("zero matches and more than one match write nothing and list ranges", async () => {
  const source = "function greet() { return 1; }\nfunction other() { return 2; }\nfunction greet() { return 3; }\n";
  const missing = rig("a.ts", source);
  const none = await tool.execute({ path: "a.ts", op: "delete_symbol", symbol: "missing" }, missing.api, BACKGROUND_CONTEXT);
  expect(none.isError).toBe(true);
  expect(none.output[0]?.text).toBe("no match for missing");
  expect(none.details).toBeUndefined();
  expect(readFileSync(missing.path, "utf8")).toBe(source);

  const many = rig("b.ts", source);
  const ambiguous = await tool.execute({ path: "b.ts", op: "delete_symbol", symbol: "greet" }, many.api, BACKGROUND_CONTEXT);
  expect(ambiguous.isError).toBe(true);
  expect(ambiguous.output[0]?.text).toBe("ambiguous symbol greet\ngreet L1-L1\ngreet L3-L3");
  expect(readFileSync(many.path, "utf8")).toBe(source);

  const picked = rig("c.ts", source);
  const second = await tool.execute({ path: "c.ts", op: "replace_symbol", symbol: "greet#2", text: "function greet() { return 9; }" }, picked.api, BACKGROUND_CONTEXT);
  expect(second.isError).toBeUndefined();
  expect(readFileSync(picked.path, "utf8")).toBe("function greet() { return 1; }\nfunction other() { return 2; }\nfunction greet() { return 9; }\n");
});

test("a doc comment or decorator with no blank line is in the replaced range, and a blank line leaves it out", async () => {
  const rows = [
    { ext: "ts", source: "/** doc */\nexport function f() { return 1; }\n", symbol: "f", gone: "/** doc */" },
    { ext: "ts", source: "@dec\nexport function f() { return 1; }\n", symbol: "f", gone: "@dec" },
    { ext: "tsx", source: "/** doc */\nexport function f() { return <a/>; }\n", symbol: "f", gone: "/** doc */" },
    { ext: "tsx", source: "@dec\nexport function f() { return <a/>; }\n", symbol: "f", gone: "@dec" },
    { ext: "js", source: "/** doc */\nexport function f() { return 1; }\n", symbol: "f", gone: "/** doc */" },
    { ext: "js", source: "@dec\nexport function f() { return 1; }\n", symbol: "f", gone: "@dec" },
    { ext: "rs", source: "/// doc\nfn f() {}\n", symbol: "f", gone: "/// doc" },
    { ext: "rs", source: "#[derive(Debug)]\nstruct S {}\n", symbol: "S", gone: "#[derive(Debug)]" },
    { ext: "py", source: "@decorator\ndef f():\n    return 1\n", symbol: "f", gone: "@decorator" },
    { ext: "go", source: "// doc\nfunc F() {}\n", symbol: "F", gone: "// doc" },
  ];
  for (const row of rows) {
    const { path, api } = rig(`a.${row.ext}`, row.source);
    const result = await tool.execute({ path: `a.${row.ext}`, op: "delete_symbol", symbol: row.symbol }, api, BACKGROUND_CONTEXT);
    expect(result.isError, `${row.ext} ${row.gone} ${result.output[0]?.text}`).toBeUndefined();
    expect(readFileSync(path, "utf8")).not.toContain(row.gone);
  }

  const blank = rig("blank.ts", "/** drop */\n\nfunction f() { return 1; }\n");
  const left = await tool.execute({ path: "blank.ts", op: "delete_symbol", symbol: "f" }, blank.api, BACKGROUND_CONTEXT);
  expect(left.isError).toBeUndefined();
  expect(readFileSync(blank.path, "utf8")).toContain("/** drop */");

  const bare = rig("bare.go", "func F() {}\n");
  const neither = await tool.execute({ path: "bare.go", op: "replace_symbol", symbol: "F", text: "func G() {}" }, bare.api, BACKGROUND_CONTEXT);
  expect(neither.isError).toBeUndefined();
  expect(readFileSync(bare.path, "utf8")).toBe("func G() {}\n");
});

test("a parse error in a clean file is not written and names a 1-based line and column", async () => {
  const source = "export function ok() { return 1; }\n";
  const { path, api } = rig("clean.ts", source);
  const result = await tool.execute({ path: "clean.ts", op: "replace_symbol", symbol: "ok", text: "function broken( {\n" }, api, BACKGROUND_CONTEXT);
  expect(result.isError).toBe(true);
  expect(result.output[0]?.text).toBe("parse error at line 1, column 1");
  expect(result.details).toBeUndefined();
  expect(readFileSync(path, "utf8")).toBe(source);
});

test("a file that already has a parse error can still be edited", async () => {
  const source = "function ok() { return 1; }\nfunction broken( {\n";
  const { path, api } = rig("dirty.ts", source);
  const result = await tool.execute({ path: "dirty.ts", op: "replace_symbol", symbol: "ok", text: "function ok() { return 2; }" }, api, BACKGROUND_CONTEXT);
  expect(result.isError).toBeUndefined();
  expect(readFileSync(path, "utf8")).toBe("function ok() { return 2; }\nfunction broken( {\n");
});

test("CRLF stays CRLF", async () => {
  const source = "export function greet() { return 1; }\r\n";
  const { path, api } = rig("crlf.ts", source);
  const result = await tool.execute({ path: "crlf.ts", op: "replace_symbol", symbol: "greet", text: "export function greet() { return 2; }" }, api, BACKGROUND_CONTEXT);
  expect(result.isError).toBeUndefined();
  const written = readFileSync(path, "utf8");
  expect(written).toBe("export function greet() { return 2; }\r\n");
  expect(written.replaceAll("\r\n", "")).not.toContain("\n");
});

test("text is required except for delete, and an unsupported extension writes nothing", async () => {
  const missing = rig("a.ts", "export function greet() { return 1; }\n");
  const required = await tool.execute({ path: "a.ts", op: "replace_symbol", symbol: "greet" }, missing.api, BACKGROUND_CONTEXT);
  expect(required.isError).toBe(true);
  expect(required.output[0]?.text).toBe("text is required");
  expect(readFileSync(missing.path, "utf8")).toContain("return 1");

  const other = rig("page.jsx", "export function greet() { return <a/> }\n");
  const unsupported = await tool.execute({ path: "page.jsx", op: "delete_symbol", symbol: "greet" }, other.api, BACKGROUND_CONTEXT);
  expect(unsupported.isError).toBe(true);
  expect(unsupported.output[0]?.text).toBe("unsupported language; use read");
  expect(readFileSync(other.path, "utf8")).toContain("greet");
});
