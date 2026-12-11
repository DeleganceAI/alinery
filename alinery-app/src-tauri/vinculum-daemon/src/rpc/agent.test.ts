// AgentService: the host's agent directory through the RPC. The directory is the one beside the app config the daemon was
// started with; the file logic is `domain/agentDir.test.ts`. Here: the wire, the staged upload, the dedupe and the capability.
import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { dirname, join } from "node:path";
import { Code, ConnectError, createClient } from "@connectrpc/connect";
import { createGrpcTransport } from "@connectrpc/connect-node";
import { AgentService } from "alinery-proto/alinery/v1/agent_pb";
import { BlobStore } from "../domain/blobs.ts";
import { JobRunner } from "../jobs/runner.ts";
import { Store } from "../sync/store.ts";
import { serveRpc } from "./server.ts";
import { tryLockExclusive } from "../platform/lock.ts";
import { AGENT_RPCS } from "./auth.ts";

const SECRET = "ab".repeat(32);
const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
});

async function start() {
  const dir = mkdtempSync("/tmp/rpc-agent-");
  const repo = join(dir, "repo");
  mkdirSync(join(repo, ".alinery"), { recursive: true });
  const appConfig = join(dir, "config", "app.toml");
  mkdirSync(join(dir, "config"), { recursive: true });
  writeFileSync(appConfig, "");
  const agentDir = join(dir, "config/vinculum/config/agent");
  const store = new Store({ coalesceMs: 1 });
  const blobs = new BlobStore(repo);
  const socketPath = join(dir, "rpc.sock");
  const net = await serveRpc({
    socketPath,
    secret: Buffer.from(SECRET),
    hostExecutable: process.execPath,
    info: { protocol: 35, buildId: "b", repoRoot: repo, appConfigIdentity: "i" },
    lifecycle: { stop: () => 0, exit: () => {} },
    store,
    jobs: new JobRunner(store),
    storageScan: { mode: "error" } as never,
    transcripts: async () => undefined,
    agent: { appConfig, repo, blobs, mcp: { refresh: async () => ({ tools: ["read", "bash"], servers: [{ name: "docs", builtin: false, state: "error", error: "could not start" }, { name: "alinery", builtin: true, state: "connected" }] }) } },
  });
  cleanup.push(() => {
    net.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const transport = createGrpcTransport({ baseUrl: "http://daemon", nodeOptions: { createConnection: () => connect(socketPath) } as never, interceptors: [(next) => (req) => (req.header.set("authorization", `Bearer ${SECRET}`), next(req))] });
  let n = 0;
  const meta = () => ({ clientId: "c1", mutationId: `m${++n}` });
  const stage = async (name: string, text: string) => {
    const bytes = new TextEncoder().encode(text);
    const begun = blobs.begin({ kind: "staged", name }, bytes.length, createHash("sha256").update(bytes).digest("hex"));
    blobs.chunk(begun.uploadId, 0, bytes);
    await blobs.commit(begun.uploadId);
    return begun.uploadId;
  };
  return { agentDir, appConfig, blobs, svc: createClient(AgentService, transport), meta, stage };
}

test("model roles are written to and read from the host's agent directory, and default is the Settings default, never stored", async () => {
  const t = await start();
  expect((await t.svc.readModelRoles({})).roles).toEqual({ default: "" });
  writeFileSync(t.appConfig, '[global.defaults]\nharness = "vinculum"\nmodel = "s/default"\n');
  const written = await t.svc.writeModelRoles({ meta: t.meta(), roles: { default: "p/m", planner: "q/n" } });
  expect(written.roles).toEqual({ planner: "q/n", default: "s/default" });
  expect(readFileSync(join(t.agentDir, "config.yml"), "utf8")).toBe("modelRoles:\n  planner: q/n\n");
  const read = await t.svc.readModelRoles({});
  expect([read.roles, read.agentDir]).toEqual([{ planner: "q/n", default: "s/default" }, t.agentDir]);
  await t.svc.writeModelRoles({ meta: t.meta(), roles: {} });
  expect((await t.svc.readModelRoles({})).roles).toEqual({ default: "s/default" });
});

test("a staged skill installs, shows in the inventory, asks before replacing, and deletes", async () => {
  const t = await start();
  const md = (body: string) => `---\nname: demo-skill\ndescription: Does the demo\n---\n${body}\n`;
  const first = await t.svc.installSkill({ meta: t.meta(), uploadId: await t.stage("demo.md", md("one")), fileName: "demo.md", replace: false });
  expect([first.name, first.exists]).toEqual(["demo-skill", false]);
  const inv = await t.svc.readCustomizations({});
  expect(inv.items.map((i) => [i.kind, i.name, i.offered])).toEqual([["Skill", "demo-skill", true]]);
  expect(inv.agentDir).toBe(t.agentDir);
  const pending = await t.svc.installSkill({ meta: t.meta(), uploadId: await t.stage("demo.md", md("two")), fileName: "demo.md", replace: false });
  expect(pending.exists).toBe(true);
  expect(readFileSync(join(t.agentDir, "skills/demo-skill/SKILL.md"), "utf8")).toContain("one");
  await t.svc.installSkill({ meta: t.meta(), uploadId: await t.stage("demo.md", md("two")), fileName: "demo.md", replace: true });
  expect(readFileSync(join(t.agentDir, "skills/demo-skill/SKILL.md"), "utf8")).toContain("two");
  await t.svc.deleteSkill({ meta: t.meta(), name: "demo-skill" });
  expect(existsSync(join(t.agentDir, "skills/demo-skill"))).toBe(false);
});

test("a skill the daemon was never given, or one that is refused, is an error and releases the upload", async () => {
  const t = await start();
  const missing = ConnectError.from(await t.svc.installSkill({ meta: t.meta(), uploadId: "nope", fileName: "x.md", replace: false }).then(() => null, (e) => e));
  expect(missing.code).toBe(Code.InvalidArgument);
  const id = await t.stage("bad.md", "no frontmatter");
  const refused = ConnectError.from(await t.svc.installSkill({ meta: t.meta(), uploadId: id, fileName: "bad.md", replace: false }).then(() => null, (e) => e));
  expect(refused.code).toBe(Code.InvalidArgument);
  expect(refused.rawMessage).toContain("frontmatter");
  expect(t.blobs.staged(id)).toBeUndefined();
  const gone = ConnectError.from(await t.svc.deleteSkill({ meta: t.meta(), name: "absent" }).then(() => null, (e) => e));
  expect(gone.rawMessage).toContain("not installed");
});

test("a retried skill install is answered once", async () => {
  const t = await start();
  const id = await t.stage("demo.md", "---\nname: once-skill\ndescription: Once\n---\nx\n");
  const m = t.meta();
  const a = await t.svc.installSkill({ meta: m, uploadId: id, fileName: "demo.md", replace: false });
  const b = await t.svc.installSkill({ meta: m, uploadId: id, fileName: "demo.md", replace: false });
  expect([a.exists, b.exists]).toEqual([false, false]);
});

test("the prompt names this host's agent directory", async () => {
  const t = await start();
  const { prompt } = await t.svc.customizationPrompt({});
  expect(prompt).toContain(`'${t.agentDir}'`);
});

test("the MCP hub's state reads back with each server's connection and a failure's fixed text", async () => {
  const t = await start();
  const status = await t.svc.readMcpStatus({});
  expect(status.tools).toEqual(["read", "bash"]);
  expect(status.servers.map((s) => [s.name, s.builtin, s.state, s.error])).toEqual([
    ["docs", false, "error", "could not start"],
    ["alinery", true, "connected", undefined],
  ]);
});

test("custom MCP add, inventory source, deduped remove, and direct safeguards use the host directory", async () => {
  const t = await start();
  const server = { name: " docs ", enabled: false, transport: { case: "stdio" as const, value: { command: "safe-command", args: ["", "two"], env: { TOKEN: "secret-value" } } } };
  const meta = t.meta();
  const a = await t.svc.addMcpServer({ meta, server });
  const retry = await t.svc.addMcpServer({ meta, server });
  expect([a.name, retry.name]).toEqual(["docs", "docs"]);
  expect(JSON.parse(readFileSync(join(t.agentDir, "mcp.json"), "utf8"))).toEqual({ mcpServers: { docs: { command: "safe-command", args: ["", "two"], enabled: false, env: { TOKEN: "secret-value" } } } });
  expect((await t.svc.readCustomizations({})).items.find((row) => row.name === "docs")?.mcpSource).toBe(1);
  writeFileSync(join(t.agentDir, ".mcp.json"), JSON.stringify({ mcpServers: { docs: { command: "sibling-secret" }, side: { url: "secret-url" } } }));
  const sources = (await t.svc.readCustomizations({})).items.filter((row) => row.kind === "MCP server");
  expect(sources.map((row) => [row.name, row.mcpSource])).toEqual([["docs", 3], ["docs", 3], ["side", 2]]);
  const conflict = ConnectError.from(await t.svc.removeMcpServer({ meta: t.meta(), name: "docs" }).then(() => null, (error) => error));
  expect(conflict.code).toBe(Code.FailedPrecondition);
  expect(conflict.rawMessage).not.toContain("sibling-secret");
  const reserved = ConnectError.from(await t.svc.removeMcpServer({ meta: t.meta(), name: "alinery" }).then(() => null, (error) => error));
  expect(reserved.code).toBe(Code.InvalidArgument);
  rmSync(join(t.agentDir, ".mcp.json"));
  const removal = t.meta(); await t.svc.removeMcpServer({ meta: removal, name: "docs" }); await t.svc.removeMcpServer({ meta: removal, name: "docs" });
  expect(JSON.parse(readFileSync(join(t.agentDir, "mcp.json"), "utf8"))).toEqual({ mcpServers: {} });
  expect((await t.svc.readCustomizations({})).items.some((row) => row.name === "docs")).toBe(false);
  const missing = ConnectError.from(await t.svc.removeMcpServer({ meta: t.meta(), name: "docs" }).then(() => null, (error) => error));
  expect(missing.code).toBe(Code.NotFound);
  expect(existsSync(join(t.agentDir, "mcp.json"))).toBe(true);
});

test("MCP setup and lock failures return fixed safe errors and preserve contention semantics", async () => {
  const t = await start();
  mkdirSync(dirname(t.agentDir), { recursive: true });
  writeFileSync(t.agentDir, "sentinel internal setup failure");
  const server = { name: "new", enabled: true, transport: { case: "stdio" as const, value: { command: "run", args: [], env: {} } } };
  for (const operation of [() => t.svc.addMcpServer({ meta: t.meta(), server }), () => t.svc.removeMcpServer({ meta: t.meta(), name: "new" })]) {
    const error = ConnectError.from(await operation().then(() => null, (cause) => cause));
    expect(error.code).toBe(Code.Internal);
    expect(error.rawMessage).toBe("The MCP configuration could not be written. No change was made.");
    expect(error.rawMessage).not.toContain(t.agentDir);
    expect(error.rawMessage).not.toContain("sentinel internal setup failure");
  }
  rmSync(t.agentDir);
  mkdirSync(t.agentDir, { recursive: true });
  const held = tryLockExclusive(join(t.agentDir, ".mcp-json.lock"));
  expect(held).not.toBeNull();
  try {
    const add = ConnectError.from(await t.svc.addMcpServer({ meta: t.meta(), server }).then(() => null, (cause) => cause));
    const remove = ConnectError.from(await t.svc.removeMcpServer({ meta: t.meta(), name: "new" }).then(() => null, (cause) => cause));
    expect(add.code).toBe(Code.Aborted);
    expect(remove.code).toBe(Code.Aborted);
  } finally { held?.release(); }
});

test("ACT-only probes have a bounded per-daemon cap and release capacity after cancellation", async () => {
  const t = await start();
  expect([...AGENT_RPCS.keys()].filter((route) => /AgentService\/(AddMcpServer|RemoveMcpServer|TestMcpConnection)$/.test(route))).toEqual([]);
  mkdirSync(t.agentDir, { recursive: true });
  const script = join(t.agentDir, "busy-probe.js");
  const starts = join(t.agentDir, "starts.txt");
  writeFileSync(script, `const fs=require("node:fs");fs.appendFileSync(process.env.START_LOG,String(process.pid)+"\\n");process.stdin.on("data",()=>{});`);
  const server = { name: "probe", enabled: true, transport: { case: "stdio" as const, value: { command: process.execPath, args: [script], cwd: t.agentDir, env: { START_LOG: starts } } } };
  const controllers = Array.from({ length: 4 }, () => new AbortController());
  const pending = controllers.map((controller) => t.svc.testMcpConnection({ server }, { signal: controller.signal }).then(() => null, (error) => error));
  try {
    for (let attempt = 0; attempt < 100 && (!existsSync(starts) || readFileSync(starts, "utf8").trim().split("\n").filter(Boolean).length < 4); attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(readFileSync(starts, "utf8").trim().split("\n").filter(Boolean)).toHaveLength(4);
    const limited = ConnectError.from(await t.svc.testMcpConnection({ server }).then(() => null, (error) => error));
    expect(limited.code).toBe(Code.ResourceExhausted);
    expect(limited.rawMessage).toBe("Too many MCP probes are already running. Wait for one to finish, then retry.");
  } finally {
    for (const controller of controllers) controller.abort();
    await Promise.all(pending);
  }
  const valid = join(t.agentDir, "valid-probe.js");
  writeFileSync(valid, `let b="";process.stdin.on("data",c=>{b+=c;let n;while((n=b.indexOf("\\n"))>=0){const m=JSON.parse(b.slice(0,n));b=b.slice(n+1);if(m.id===undefined)continue;process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,result:m.method==="initialize"?{protocolVersion:"2025-03-26"}:{tools:[]}})+"\\n")}});`);
  let after: Awaited<ReturnType<typeof t.svc.testMcpConnection>> | undefined;
  for (let attempt = 0; attempt < 100 && !after; attempt++) {
    const result = await t.svc.testMcpConnection({ server: { ...server, transport: { case: "stdio", value: { ...server.transport.value, args: [valid] } } } }).then(
      (response) => ({ response }),
      (error) => ({ error: ConnectError.from(error) }),
    );
    if ("response" in result) after = result.response;
    else {
      expect(result.error.code).toBe(Code.ResourceExhausted);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  expect(after?.outcome.case).toBe("connected");
});

test("an AgentService probe returns every tool without refreshing the hub or saving", async () => {
  const t = await start();
  mkdirSync(t.agentDir, { recursive: true });
  const script = join(t.agentDir, "probe.js");
  writeFileSync(script, `let b="";process.stdin.on("data",c=>{b+=c;let n;while((n=b.indexOf("\\n"))>=0){const m=JSON.parse(b.slice(0,n));b=b.slice(n+1);if(m.id===undefined)continue;process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:m.id,result:m.method==="initialize"?{protocolVersion:"2025-03-26"}:{tools:[{name:"one"},{name:"two.full"}]}})+"\\n")}});`);
  const response = await t.svc.testMcpConnection({ server: { name: "probe", enabled: false, transport: { case: "stdio", value: { command: process.execPath, args: [script], cwd: t.agentDir, env: { SECRET: "sentinel-probe" } } } } });
  expect(response.outcome.case).toBe("connected");
  expect(response.outcome.case === "connected" ? response.outcome.value.tools : []).toEqual(["one", "two.full"]);
  expect(existsSync(join(t.agentDir, "mcp.json"))).toBe(false);
  expect(JSON.stringify(response)).not.toContain("sentinel-probe");
});
