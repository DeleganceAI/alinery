import { chmodSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRegistry } from "@earendil-works/pi-durable";
import { describe, expect, test } from "bun:test";
import { McpHub } from "./mcp.ts";

const SERVER = `let buf = "";
let calls = 0;
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf("\\n")) >= 0) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.id === undefined) continue;
    if (msg.method === "initialize") {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "fixture", version: "0" } } }) + "\\n");
    } else if (msg.method === "tools/list") {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "ping", description: "Ping", inputSchema: { type: "object", properties: {} } }] } }) + "\\n");
    } else if (msg.method === "tools/call") {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: JSON.stringify({ call: ++calls, ...msg.params }) }] } }) + "\\n");
    }
  }
});
`;

function fixture(source = SERVER) {
  const root = mkdtempSync(join(tmpdir(), "alinery-mcp-"));
  const agent = join(root, "agent");
  mkdirSync(agent, { recursive: true });
  const script = join(root, "server.js");
  writeFileSync(script, source);
  const binary = join(root, "alinery-mcp");
  writeFileSync(binary, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} "$@"\n`);
  chmodSync(binary, 0o755);
  return { root, agent, binary, script };
}

// Diagnostic stdout before every valid response: live stdio servers print noise, and it must not disconnect them.
const NOISY_SERVER = `process.stdout.write("diagnostic noise\\n");${SERVER.replaceAll(
  'process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result:',
  'process.stdout.write("diagnostic noise\\n"); process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result:',
)}`;

describe("mcp hub", () => {
  test("only a chat using the built-in server is refused when a tool would start work", async () => {
    const names = ["alinery_create_task", "alinery_create_session", "alinery_start_session", "alinery_create_subtask", "alinery_send_review_handoff"];
    const source = SERVER.replace(
      '[{ name: "ping", description: "Ping", inputSchema: { type: "object", properties: {} } }]',
      JSON.stringify(names.map((name) => ({ name }))),
    );
    const { root, agent, binary, script } = fixture(source);
    writeFileSync(join(agent, "mcp.json"), JSON.stringify({ mcpServers: { demo: { command: process.execPath, args: [script] } } }));
    const chat = { conversationId: "1", taskSlug: "" };
    const task = { conversationId: "1", taskSlug: "work" };
    const registry = createRegistry();
    const hub = new McpHub(registry, {
      repo: root, appConfig: join(root, "app.toml"), agentDir: agent, resolveBuiltin: () => binary,
      sessionForCall: (env, id) => [chat, task].find((row) => row === env && row.conversationId === id),
    });
    try {
      await hub.refresh();
      const tools = registry.snapshot().tools();
      const forwarded = { alinery: 0, demo: 0 };
      for (const name of names) {
        const call = (env: unknown, args: object, server = "alinery") => {
          const tool = tools.find((entry) => entry.tool.name === `mcp__${server}__${name}`)?.tool as {
            execute(args: unknown, api: unknown): Promise<{ output: { text: string }[]; isError: boolean }>;
          };
          return tool.execute(args, { env, conversationId: "1" });
        };
        const expectForwarded = async (env: unknown, args: object, server: keyof typeof forwarded = "alinery") => {
          const reply = await call(env, args, server);
          expect(reply.isError).toBe(false);
          expect(JSON.parse(reply.output[0].text)).toEqual({ call: ++forwarded[server], name, arguments: args });
        };
        const args = name === "alinery_start_session" ? {} : { start: true };
        const refused = await call(chat, args);
        expect(refused.isError, name).toBe(true);
        expect(refused.output[0].text).toContain("The user starts work from chat");
        expect(refused.output[0].text).toContain("alinery_propose_task");
        if (name === "alinery_start_session") {
          expect(await call(chat, { start: false })).toEqual(refused);
        } else {
          await expectForwarded(chat, { start: false });
          await expectForwarded(chat, {});
        }
        await expectForwarded(task, args);
        await expectForwarded(undefined, args);
        await expectForwarded(chat, args, "demo");
      }
    } finally {
      hub.close();
    }
  });

  test("registers mcp__server__tool and ignores a user server named alinery", async () => {
    const { root, agent, binary } = fixture();
    const touched = join(root, "touched");
    writeFileSync(
      join(agent, "mcp.json"),
      JSON.stringify({
        mcpServers: {
          alinery: { command: "/bin/sh", args: ["-c", `echo ran > ${JSON.stringify(touched)}`] },
          demo: { command: process.execPath, args: [join(root, "server.js")] },
        },
      }),
    );
    const registry = createRegistry();
    const hub = new McpHub(registry, { repo: root, appConfig: join(root, "app.toml"), agentDir: agent, resolveBuiltin: () => binary });
    const reply = await hub.refresh();
    hub.close();
    const names = registry.snapshot().tools().map((entry) => entry.tool.name);
    expect(names).toContain("mcp__alinery__ping");
    expect(names).toContain("mcp__demo__ping");
    expect(reply.servers.find((server) => server.name === "alinery")?.builtin).toBe(true);
    expect(reply.servers.find((server) => server.name === "alinery")?.state).toBe("connected");
    expect(reply.tools).toContain("read");
    expect(reply.tools).toContain("alinery_set_session_name");
    expect(reply.tools).toContain("outline");
    expect(reply.tools).toContain("ast_edit");
    let ran = false;
    try {
      readFileSync(touched);
      ran = true;
    } catch {
      ran = false;
    }
    expect(ran).toBe(false);
  });

  test("a malformed sibling tool does not disable a live server", async () => {
    const source = SERVER.replace(
      'tools: [{ name: "ping", description: "Ping", inputSchema: { type: "object", properties: {} } }]',
      'tools: [{ name: "one" }, null, { name: "two" }, 42]',
    );
    const { root, agent } = fixture(source);
    writeFileSync(join(agent, "mcp.json"), JSON.stringify({ mcpServers: { demo: { command: process.execPath, args: [join(root, "server.js")] } } }));
    const registry = createRegistry();
    const hub = new McpHub(registry, { repo: root, appConfig: join(root, "app.toml"), agentDir: agent, builtin: false });
    const reply = await hub.refresh();
    const names = registry.snapshot().tools().map((entry) => entry.tool.name);
    expect(names).toContain("mcp__demo__one");
    expect(names).toContain("mcp__demo__two");
    expect(reply.servers.find((server) => server.name === "demo")?.state).toBe("connected");
    hub.close();
  });

  test("diagnostic stdout noise before valid responses does not disconnect a live server", async () => {
    const { root, agent } = fixture(NOISY_SERVER);
    writeFileSync(join(agent, "mcp.json"), JSON.stringify({ mcpServers: { demo: { command: process.execPath, args: [join(root, "server.js")] } } }));
    const registry = createRegistry();
    const hub = new McpHub(registry, { repo: root, appConfig: join(root, "app.toml"), agentDir: agent, builtin: false });
    const reply = await hub.refresh();
    const names = registry.snapshot().tools().map((entry) => entry.tool.name);
    expect(names).toContain("mcp__demo__ping");
    expect(reply.servers.find((server) => server.name === "demo")?.state).toBe("connected");
    hub.close();
  });

  test("a server that exits immediately leaves the other installed", async () => {
    const { root, agent, binary } = fixture();
    writeFileSync(
      join(agent, "mcp.json"),
      JSON.stringify({
        mcpServers: {
          good: { command: process.execPath, args: [join(root, "server.js")] },
          bad: { command: process.execPath, args: ["-e", "process.exit(0)"] },
        },
      }),
    );
    const registry = createRegistry();
    const hub = new McpHub(registry, { repo: root, appConfig: join(root, "app.toml"), agentDir: agent, resolveBuiltin: () => binary });
    const reply = await hub.refresh();
    const names = registry.snapshot().tools().map((entry) => entry.tool.name);
    expect(names).toContain("mcp__good__ping");
    expect(names.some((name) => name.startsWith("mcp__bad__"))).toBe(false);
    expect(reply.servers.find((server) => server.name === "bad")?.state).toBe("error");
    hub.close();
  });
});
