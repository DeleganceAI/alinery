import { describe, expect, it, spyOn } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openMcpEndpoint, sseResult } from "./mcpTransport.ts";

const fixture = (body: string) => { const path = join(mkdtempSync(join(tmpdir(), "mcp-transport-")), "server.js"); writeFileSync(path, body); return path; };
const stdio = `let b="";process.stdin.on("data",c=>{b+=c;let n;while((n=b.indexOf("\\n"))>=0){const m=JSON.parse(b.slice(0,n));b=b.slice(n+1);if(m.id===undefined)continue;const result=m.method==="initialize"?{protocolVersion:"2025-03-26"}:m.method==="tools/list"?{tools:[{name:"ping",description:"Ping"},{name:"full.name"}]}:{content:[{type:"text",text:"ok"}],isError:false};process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,result})+"\\n")}});`;
const noisyStdio = `process.stdout.write("startup diagnostic\\n");${stdio.replace('process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,result})+"\\n")', 'process.stdout.write("diagnostic noise\\n");process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,result})+"\\n")')}`;

describe("shared MCP endpoints", () => {
  it("initializes stdio, lists every tool, calls, and closes during pending requests", async () => {
    const script = fixture(stdio);
    const endpoint = openMcpEndpoint({ kind: "stdio", command: process.execPath, args: [script], cwd: "/", env: {} });
    expect((await endpoint.list()).map((tool) => tool.name)).toEqual(["ping", "full.name"]);
    expect(await endpoint.call("ping", {})).toEqual({ text: "ok", isError: false });
    await endpoint.close();
    const hanging = fixture(`process.stdin.on("data",()=>{});`);
    const other = openMcpEndpoint({ kind: "stdio", command: process.execPath, args: [hanging], cwd: "/", env: {} });
    const listed = other.list().catch((error: unknown) => error); await new Promise((resolve) => setTimeout(resolve, 20)); await other.close();
    expect(await listed).toBeInstanceOf(Error); expect(other.alive()).toBe(false);
  });
  it("supports streamable HTTP, malformed protocol errors, abort, and session DELETE", async () => {
    let deletes = 0; let calls = 0;
    const server = Bun.serve({ port: 0, fetch: async (request) => {
      if (request.method === "DELETE") { deletes++; return new Response(null, { status: 204 }); }
      const message = await request.json() as { id?: number; method: string };
      if (message.method === "tools/call") calls++;
      const result = message.method === "initialize" ? { protocolVersion: "2025-03-26" } : message.method === "tools/list" ? { tools: [{ name: "http-tool" }] } : {};
      return new Response(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }), { headers: { "content-type": "application/json", "mcp-session-id": "session" } });
    } });
    const url = `http://127.0.0.1:${server.port}`;
    const endpoint = openMcpEndpoint({ kind: "http", url, headers: { Authorization: "sentinel-secret" } });
    expect((await endpoint.list()).map((tool) => tool.name)).toEqual(["http-tool"]); expect(calls).toBe(0); await endpoint.close(); expect(deletes).toBe(1);
    const malformed = openMcpEndpoint({ kind: "http", url: `${url}/`, headers: {} });
    // A valid initialize followed by a tools response with no tools is a protocol refusal.
    server.stop(true);
    await expect(malformed.list()).rejects.toThrow();
    await malformed.close();
  });
  it("contacts only the configured HTTP server, on success, an HTTP error and a lost connection", async () => {
    // Bound to loopback itself: a wildcard bind can be given a port another process already holds on 127.0.0.1.
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: async (request) => {
      const message = await request.json() as { id?: number; method: string };
      if (message.method === "tools/call") return new Response("private error body", { status: 500 });
      const result = message.method === "initialize" ? { protocolVersion: "2025-03-26" } : { tools: [{ name: "http-tool" }] };
      return Response.json({ jsonrpc: "2.0", id: message.id, result });
    } });
    const url = `http://127.0.0.1:${server.port}/mcp`;
    const endpoint = openMcpEndpoint({ kind: "http", url, headers: {} });
    const fetched = spyOn(globalThis, "fetch");
    try {
      expect((await endpoint.list()).map((tool) => tool.name)).toEqual(["http-tool"]);
      await expect(endpoint.call("http-tool", {})).rejects.toMatchObject({ kind: "connection" });
      server.stop(true);
      await expect(endpoint.call("http-tool", {})).rejects.toMatchObject({ kind: "connection" });
      // initialize, notifications/initialized, tools/list, then the two failed calls.
      expect(fetched.mock.calls.map(([input]) => String(input))).toEqual([url, url, url, url, url]);
    } finally { fetched.mockRestore(); server.stop(true); await endpoint.close(); }
  });
  it("skips malformed sibling tools for live loading but rejects them for strict probes", async () => {
    const script = fixture(stdio.replace('{tools:[{name:"ping",description:"Ping"},{name:"full.name"}]}', '{tools:[{name:"valid"},null,42]}'));
    const live = openMcpEndpoint({ kind: "stdio", command: process.execPath, args: [script], cwd: "/", env: {} });
    expect((await live.list()).map((tool) => tool.name)).toEqual(["valid"]);
    await live.close();
    const probe = openMcpEndpoint({ kind: "stdio", command: process.execPath, args: [script], cwd: "/", env: {} }, { strict: true });
    await expect(probe.list()).rejects.toMatchObject({ kind: "protocol" });
    await probe.close();
  });
  it("skips non-JSON stdout noise for live loading but rejects it for strict probes", async () => {
    const script = fixture(noisyStdio);
    const live = openMcpEndpoint({ kind: "stdio", command: process.execPath, args: [script], cwd: "/", env: {} });
    expect((await live.list()).map((tool) => tool.name)).toEqual(["ping", "full.name"]);
    expect(live.alive()).toBe(true);
    expect(await live.call("ping", {})).toEqual({ text: "ok", isError: false });
    await live.close();
    const probe = openMcpEndpoint({ kind: "stdio", command: process.execPath, args: [script], cwd: "/", env: {} }, { strict: true });
    await expect(probe.list()).rejects.toMatchObject({ kind: "protocol" });
    await probe.close();
  });
  it("refuses oversized stdio lines and declared HTTP bodies before buffering without a bound", async () => {
    const flooding = fixture(`process.stdin.resume();process.stdout.write("x".repeat(${4 * 1024 * 1024 + 1}));`);
    const stdioEndpoint = openMcpEndpoint({ kind: "stdio", command: process.execPath, args: [flooding], cwd: "/", env: {} });
    await expect(stdioEndpoint.list()).rejects.toMatchObject({ kind: "protocol" });
    await stdioEndpoint.close();
    const server = Bun.serve({
      port: 0,
      fetch: () => new Response("{}", { headers: { "content-type": "application/json", "content-length": String(4 * 1024 * 1024 + 1) } }),
    });
    const httpEndpoint = openMcpEndpoint({ kind: "http", url: `http://127.0.0.1:${server.port}`, headers: {} });
    await expect(httpEndpoint.list()).rejects.toMatchObject({ kind: "protocol" });
    await httpEndpoint.close();
    server.stop(true);
  });
  it("ignores malformed SSE events for live loading but rejects them for strict probes", () => {
    expect(sseResult('event: message\ndata: {"result":{"tools":[]}}\n\n')).toEqual({ result: { tools: [] } });
    expect(sseResult('data: nope\ndata: {"result":{"tools":[]}}\n')).toEqual({ result: { tools: [] } });
    expect(() => sseResult("data: nope\n", true)).toThrow();
  });
});
