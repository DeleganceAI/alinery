import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fsTestHooks } from "../platform/fs.ts";
import { DomainError, tryLockExclusive } from "../platform/lock.ts";
import { addMcpServer, mcpConfigTestHooks, removeMcpServer, scanMcpSources } from "./mcpConfig.ts";
import type { McpServerDefinition } from "../mcpDefinition.ts";

let dir = "";
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "mcp-config-")); delete mcpConfigTestHooks.beforeRename; delete fsTestHooks.afterRename; });
afterEach(() => { delete mcpConfigTestHooks.beforeRename; delete fsTestHooks.afterRename; rmSync(dir, { recursive: true, force: true }); });
const draft = (name = "server"): McpServerDefinition => ({ name, enabled: true, transport: "stdio", command: "run", args: ["one"], env: { TOKEN: "secret" } });
const path = (file = "mcp.json") => join(dir, file);
const write = (text: string | Uint8Array, file = "mcp.json") => writeFileSync(path(file), text);
const failure = async (fn: () => Promise<unknown>) => { try { await fn(); throw new Error("expected refusal"); } catch (e) { if (e instanceof DomainError) return e; throw e; } };
const code = async (fn: () => Promise<unknown>) => (await failure(fn)).code;

describe("strict MCP source parsing", () => {
  it("creates the exact owner-only file and preserves stored shape", async () => {
    expect(await addMcpServer(dir, { ...draft(" named "), enabled: false, cwd: "" })).toBe("named");
    expect(readFileSync(path(), "utf8")).toBe('{\n  "mcpServers": {\n    "named": {"command":"run","args":["one"],"env":{"TOKEN":"secret"},"enabled":false}\n  }\n}\n');
    expect(readFileSync(path()).length).toBeGreaterThan(50);
    expect((await import("node:fs")).statSync(path()).mode & 0o777).toBe(0o600);
  });
  it("adds to populated, empty, and missing-envelope documents without reserializing", async () => {
    write('{\r\n "other" : [1, {"x":"brace"}], "mcpServers" : {"old":{"command":"x","unknown":true}}\r\n}');
    await addMcpServer(dir, draft("nél"));
    expect(readFileSync(path(), "utf8")).toBe('{\r\n "other" : [1, {"x":"brace"}], "mcpServers" : {"old":{"command":"x","unknown":true},"nél":{"command":"run","args":["one"],"env":{"TOKEN":"secret"}}}\r\n}');
    write('{"keep": 1, "mcpServers":{}}'); await addMcpServer(dir, draft());
    expect(readFileSync(path(), "utf8")).toBe('{"keep": 1, "mcpServers":{"server":{"command":"run","args":["one"],"env":{"TOKEN":"secret"}}}}');
    write('{"keep": 1}'); await addMcpServer(dir, draft());
    expect(readFileSync(path(), "utf8")).toBe('{"keep": 1,"mcpServers":{"server":{"command":"run","args":["one"],"env":{"TOKEN":"secret"}}}}');
  });
  it("removes sole, first, middle, and last members with only required byte spans", async () => {
    for (const [target, expected] of [
      ["a", '{ "mcpServers" : {"b":2 , "c":3} }'],
      ["b", '{ "mcpServers" : {"a":1 , "c":3} }'],
      ["c", '{ "mcpServers" : {"a":1 ,"b":2} }'],
    ] as const) {
      write('{ "mcpServers" : {"a":1 ,"b":2 , "c":3} }');
      await removeMcpServer(dir, target);
      expect(readFileSync(path(), "utf8")).toBe(expected);
    }
    write('{\n\t"mcpServers": {\n "only": {"x":1}\n\t}\n}'); await removeMcpServer(dir, "only");
    expect(readFileSync(path(), "utf8")).toBe('{\n\t"mcpServers": {\n \n\t}\n}');
  });
  it("reports physical primary, dotfile, conflict, and fail-closed unknown rows", async () => {
    write('{"mcpServers":{"same":{},"main":{}}}'); write('{"mcpServers":{"same":{},"side":{}}}', ".mcp.json");
    expect(scanMcpSources(dir)).toEqual({ items: [
      { name: "same", source: path(), path: path(), mcpSource: "conflict" }, { name: "main", source: path(), path: path(), mcpSource: "primary" },
      { name: "same", source: path(".mcp.json"), path: path(".mcp.json"), mcpSource: "conflict" }, { name: "side", source: path(".mcp.json"), path: path(".mcp.json"), mcpSource: "dotfile" },
    ], errors: [] });
    write('{"mcpServers":', ".mcp.json");
    expect(scanMcpSources(dir).items.every((row) => row.mcpSource === "unknown")).toBe(true);
  });
  it("refuses nonstandard, malformed, duplicate, BOM, invalid UTF-8, oversized and wrong-shaped input without writes", async () => {
    const bad: (string | Uint8Array)[] = ['{"mcpServers":{},"mcpServers":{}}', '{"mcpServers":[]}', '[1]', '{"mcpServers":{},}', '{/*x*/}', '\ufeff{}', '{"x":01}', new Uint8Array([0xff]), `${JSON.stringify({ x: "a".repeat(1024 * 1024) })}`];
    for (const value of bad) {
      write(value); const original = readFileSync(path());
      const refusal = await code(() => addMcpServer(dir, draft()));
      if (refusal !== "failed_precondition") console.log("accepted invalid fixture", value);
      expect(refusal).toBe("failed_precondition");
      expect(readFileSync(path()).equals(original)).toBe(true);
    }
  });
  it("accepts an expansion at the byte ceiling but refuses one byte beyond without replacing the source", async () => {
    const definition = draft();
    const stored = { command: "run", args: ["one"], env: { TOKEN: "secret" } };
    const insertion = `,"server":${JSON.stringify(stored)}`.length;
    const suffix = `{"mcpServers":{"padding":""}}`.length;
    const padding = 1024 * 1024 - suffix - insertion;
    const fits = `{"mcpServers":{"padding":"${'a'.repeat(padding)}"}}`;
    write(fits);
    expect(Buffer.byteLength(fits, "utf8") + insertion).toBe(1024 * 1024);
    expect(await addMcpServer(dir, definition)).toBe("server");
    expect(readFileSync(path()).length).toBe(1024 * 1024);
    expect(scanMcpSources(dir).items.map((item) => item.name)).toEqual(["padding", "server"]);

    const tooLarge = `{"mcpServers":{"padding":"${'a'.repeat(padding + 1)}"}}`;
    write(tooLarge);
    const before = readFileSync(path());
    const refusal = await failure(() => addMcpServer(dir, definition));
    expect(refusal.code).toBe("failed_precondition");
    expect(refusal.message).toContain("exceed 1 MiB");
    expect(readFileSync(path()).equals(before)).toBe(true);
    expect(scanMcpSources(dir).items.map((item) => item.name)).toEqual(["padding"]);
  });
  it("counts multibyte UTF-8 bytes rather than JavaScript string length for the output ceiling", async () => {
    // Each 'é' is two bytes; a source under LIMIT by characters can still be at LIMIT by bytes.
    const multibyte = '{"mcpServers":{"padding":"' + 'é'.repeat((1024 * 1024 - 40) / 2) + '"}}';
    expect(multibyte.length).toBeLessThan(1024 * 1024);
    expect(Buffer.byteLength(multibyte, "utf8")).toBeLessThanOrEqual(1024 * 1024);
    write(multibyte);
    const before = readFileSync(path());
    const refusal = await failure(() => addMcpServer(dir, draft()));
    expect(refusal.code).toBe("failed_precondition");
    expect(readFileSync(path()).equals(before)).toBe(true);
    expect(scanMcpSources(dir).items.map((item) => item.name)).toEqual(["padding"]);
  });
  it("rejects collisions, reserved names, conflicted remove, vanished remove, and symlinks", async () => {
    write('{"mcpServers":{"same":{}}}'); write('{"mcpServers":{}}', ".mcp.json");
    expect(await code(() => addMcpServer(dir, draft("same")))).toBe("already_exists");
    expect(await code(() => addMcpServer(dir, draft("alinery")))).toBe("invalid_argument");
    expect(await code(() => removeMcpServer(dir, "alinery"))).toBe("invalid_argument");
    expect(await code(() => removeMcpServer(dir, "missing"))).toBe("not_found");
    write('{"mcpServers":{"same":{}}}', ".mcp.json");
    expect(await code(() => removeMcpServer(dir, "same"))).toBe("failed_precondition");
    rmSync(path()); symlinkSync(path(".mcp.json"), path());
    expect(await code(() => addMcpServer(dir, draft("new")))).toBe("failed_precondition");
  });
  it("refuses absent targets replaced by symlinks or non-regular files in the final callback", async () => {
    for (const file of ["mcp.json", ".mcp.json"]) {
      for (const kind of ["symlink", "directory"] as const) {
        rmSync(path(), { force: true }); rmSync(path(".mcp.json"), { recursive: true, force: true });
        mcpConfigTestHooks.beforeRename = () => {
          if (kind === "symlink") symlinkSync(file === "mcp.json" ? path(".mcp.json") : path(), path(file));
          else mkdirSync(path(file));
        };
        const error = await failure(() => addMcpServer(dir, draft()));
        expect(error.code).toBe("aborted");
        if (kind === "symlink") expect(lstatSync(path(file)).isSymbolicLink()).toBe(true);
        else expect(lstatSync(path(file)).isDirectory()).toBe(true);
        if (file === ".mcp.json") expect(existsSync(path())).toBe(false);
        delete mcpConfigTestHooks.beforeRename;
        rmSync(path(file), { recursive: true, force: true });
      }
    }
  });
  it("sanitizes setup and lock failures, preserves contention, and releases an acquired lock", async () => {
    const blocked = join(dir, "not-a-directory");
    writeFileSync(blocked, "secret internal setup text");
    for (const operation of [() => addMcpServer(blocked, draft()), () => removeMcpServer(blocked, "server")]) {
      const error = await failure(() => operation());
      expect(error.code).toBe("internal");
      expect(error.message).toBe("The MCP configuration could not be written. No change was made.");
      expect(error.message).not.toContain(blocked);
      expect(error.message).not.toContain("secret internal setup text");
    }
    const held = tryLockExclusive(path(".mcp-json.lock"));
    expect(held).not.toBeNull();
    try {
      expect(await code(() => addMcpServer(dir, draft()))).toBe("aborted");
      expect(await code(() => removeMcpServer(dir, "server"))).toBe("aborted");
    } finally { held?.release(); }
    write('{"mcpServers":{}}');
    mcpConfigTestHooks.beforeRename = () => { throw new Error("raw internal after lock"); };
    const refused = await failure(() => addMcpServer(dir, draft()));
    expect(refused.code).toBe("internal");
    expect(refused.message).not.toContain("raw internal after lock");
    expect(readFileSync(path(), "utf8")).toBe('{"mcpServers":{}}');
    delete mcpConfigTestHooks.beforeRename;
    await addMcpServer(dir, draft());
  });
  it("reports post-rename durability failures as uncertain after Add and Remove commit bytes", async () => {
    write('{"mcpServers":{}}');
    fsTestHooks.afterRename = () => { throw new Error("secret path and raw sync failure"); };
    const added = await failure(() => addMcpServer(dir, draft()));
    expect(added.code).toBe("unconfirmed");
    expect(added.message).toContain("may already exist");
    expect(added.message).not.toContain("secret path");
    expect(JSON.parse(readFileSync(path(), "utf8")).mcpServers.server).toBeDefined();
    delete fsTestHooks.afterRename;
    fsTestHooks.afterRename = () => { throw new Error("secret remove sync failure"); };
    const removed = await failure(() => removeMcpServer(dir, "server"));
    expect(removed.code).toBe("unconfirmed");
    expect(removed.message).toContain("may already be removed");
    expect(removed.message).not.toContain("secret remove");
    expect(JSON.parse(readFileSync(path(), "utf8"))).toEqual({ mcpServers: {} });
  });
  it("persists a literal __proto__ map entry as an own JSON member", async () => {
    await addMcpServer(dir, { ...draft(), env: Object.fromEntries([["__proto__", "literal"], ["ordinary", "kept"]]) });
    const stored = JSON.parse(readFileSync(path(), "utf8"));
    expect(Object.hasOwn(stored.mcpServers.server.env, "__proto__")).toBe(true);
    expect(stored.mcpServers.server.env["__proto__"]).toBe("literal");
    expect(stored.mcpServers.server.env.ordinary).toBe("kept");
  });
  it("preserves existing mode and aborts byte changes in the final callback without committing", async () => {
    write('{"mcpServers":{}}'); chmodSync(path(), 0o640);
    mcpConfigTestHooks.beforeRename = () => write('{"mcpServers":{"external":{}}}');
    expect(await code(() => addMcpServer(dir, draft()))).toBe("aborted");
    expect(readFileSync(path(), "utf8")).toBe('{"mcpServers":{"external":{}}}');
    expect(readdirSync(dir).filter((name) => name.includes(".tmp."))).toEqual([]);
    delete mcpConfigTestHooks.beforeRename;
    await addMcpServer(dir, draft());
    expect((await import("node:fs")).statSync(path()).mode & 0o777).toBe(0o640);
  });
});
