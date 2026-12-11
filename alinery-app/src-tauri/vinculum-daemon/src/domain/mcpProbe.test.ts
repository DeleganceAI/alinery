import { describe, expect, it } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { probeMcpConnection } from "./mcpProbe.ts";
import type { McpServerDefinition } from "../mcpDefinition.ts";
import { processAlive } from "../platform/process.ts";

const repo = mkdtempSync(join(tmpdir(), "mcp-probe-"));
const script = writeFixture(mkdtempSync(join(tmpdir(), "mcp-probe-script-")), "server.js", `let b="";process.stdin.on("data",c=>{b+=c;let n;while((n=b.indexOf("\\n"))>=0){const m=JSON.parse(b.slice(0,n));b=b.slice(n+1);if(m.id===undefined)continue;const result=m.method==="initialize"?{protocolVersion:"2025-03-26"}:{tools:[{name:"one"},{name:"two.full"}]};process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,result})+"\\n")}});`);
function writeFixture(dir: string, name: string, text: string) { const path = join(dir, name); writeFileSync(path, text); return path; }
const stdio = (enabled = true): McpServerDefinition => ({ name: "probe", enabled, transport: "stdio", command: process.execPath, args: [script], env: { SENTINEL: "secret-value" } });

describe("isolated MCP probes", () => {
  it("lists full tool names for enabled and disabled stdio drafts without writing configuration", async () => {
    const before = readdirSync(repo);
    for (const enabled of [true, false]) expect(await probeMcpConnection(stdio(enabled), repo)).toEqual({ kind: "connected", tools: ["one", "two.full"] });
    expect(readdirSync(repo)).toEqual(before);
  });
  it("supports HTTP and categorizes authentication, connection, and protocol failures without leaking sentinels", async () => {
    const server = Bun.serve({ port: 0, fetch: async (request) => {
      const message = await request.json() as { id?: number; method: string };
      if (new URL(request.url).pathname === "/auth") return new Response("sentinel-body", { status: 403 });
      const path = new URL(request.url).pathname;
      const result = message.method === "initialize" ? (path === "/bad-init" ? {} : { protocolVersion: "2025-03-26" }) : path === "/bad" ? { nope: true } : { tools: [{ name: "web" }] };
      return Response.json({ jsonrpc: "2.0", id: message.id, result });
    } });
    const base = `http://127.0.0.1:${server.port}`;
    const http = (path = "/"): McpServerDefinition => ({ name: "web", enabled: false, transport: "http", url: `${base}${path}`, headers: { Authorization: "sentinel-header" } });
    expect(await probeMcpConnection(http(), repo)).toEqual({ kind: "connected", tools: ["web"] });
    for (const [path, failure] of [["/auth", "unsupported_authentication"], ["/bad", "protocol"], ["/bad-init", "protocol"]] as const) {
      const result = await probeMcpConnection(http(path), repo);
      expect(result).toMatchObject({ kind: "failed", failure });
      expect(JSON.stringify(result)).not.toContain("sentinel-header"); expect(JSON.stringify(result)).not.toContain("sentinel-body");
    }
    server.stop(true);
    expect(await probeMcpConnection(http(), repo)).toMatchObject({ kind: "failed", failure: "connection" });
  });
  it("rejects malformed stdio initialize responses without reporting Connected", async () => {
    const malformed = writeFixture(mkdtempSync(join(tmpdir(), "mcp-probe-init-")), "bad.js", `let b="";process.stdin.on("data",c=>{b+=c;let n;while((n=b.indexOf("\\n"))>=0){const m=JSON.parse(b.slice(0,n));b=b.slice(n+1);if(m.id===undefined)continue;process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,result:m.method==="initialize"?{}:{tools:[]}})+"\\n")}});`);
    const result = await probeMcpConnection({ ...stdio(), args: [malformed] }, repo);
    expect(result).toMatchObject({ kind: "failed", failure: "protocol" });
    expect(result.kind).not.toBe("connected");
  });
  it("passes literal __proto__ environment and header entries to probe transports", async () => {
    const environment = writeFixture(mkdtempSync(join(tmpdir(), "mcp-probe-env-")), "env.js", `let b="";process.stdin.on("data",c=>{b+=c;let n;while((n=b.indexOf("\\n"))>=0){const m=JSON.parse(b.slice(0,n));b=b.slice(n+1);if(m.id===undefined)continue;const result=m.method==="initialize"?{protocolVersion:"2025-03-26"}:{tools:[{name:process.env["__proto__"]}]};process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,result})+"\\n")}});`);
    expect(await probeMcpConnection({ ...stdio(), args: [environment], env: Object.fromEntries([["__proto__", "literal-env"]]) }, repo)).toEqual({ kind: "connected", tools: ["literal-env"] });
    const server = Bun.serve({ port: 0, fetch: async (request) => {
      const message = await request.json() as { id?: number; method: string };
      const result = message.method === "initialize" ? { protocolVersion: "2025-03-26" } : { tools: [{ name: request.headers.get("__proto__") }] };
      return Response.json({ jsonrpc: "2.0", id: message.id, result });
    } });
    const response = await probeMcpConnection({ name: "web", enabled: true, transport: "http", url: `http://127.0.0.1:${server.port}`, headers: Object.fromEntries([["__proto__", "literal-header"]]) }, repo);
    server.stop(true);
    expect(response).toEqual({ kind: "connected", tools: ["literal-header"] });
  });
  it("cleans up a spawned descendant when a hanging probe times out", async () => {
    const fixtureDir = mkdtempSync(join(tmpdir(), "mcp-probe-child-"));
    const pidPath = join(fixtureDir, "pid");
    const hanging = writeFixture(fixtureDir, "child.js", `const {spawn}=require("node:child_process");const fs=require("node:fs");const child=spawn("sh",["-c","trap '' TERM; sleep 30"],{stdio:"ignore"});fs.writeFileSync(process.env.PID_PATH,String(child.pid));process.stdin.on("data",()=>{});`);
    const result = await probeMcpConnection({ ...stdio(), args: [hanging], env: { PID_PATH: pidPath } }, repo, undefined, { overallTimeoutMs: 100 });
    expect(result).toMatchObject({ kind: "failed", failure: "timeout" });
    const descendant = Number(readFileSync(pidPath, "utf8"));
    for (let attempt = 0; attempt < 30 && processAlive(descendant); attempt++) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(processAlive(descendant)).toBe(false);
  });
  it("categorizes launch and timeout, always finalizes, and propagates caller cancellation", async () => {
    const launch = await probeMcpConnection({ ...stdio(), command: "/definitely/not/a/program", env: { SECRET: "sentinel" } }, repo);
    expect(launch).toMatchObject({ kind: "failed", failure: "launch" }); expect(JSON.stringify(launch)).not.toContain("sentinel");
    const hanging = writeFixture(mkdtempSync(join(tmpdir(), "mcp-probe-hang-")), "hang.js", `process.stdin.on("data",()=>{});`);
    expect(await probeMcpConnection({ ...stdio(), args: [hanging] }, repo, undefined, { overallTimeoutMs: 30 })).toMatchObject({ kind: "failed", failure: "timeout" });
    const controller = new AbortController(); controller.abort();
    await expect(probeMcpConnection(stdio(), repo, controller.signal)).rejects.toThrow();
  });
});
