import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Type, type TSchema } from "@earendil-works/pi-ai";
import { defineExtension, defineTool } from "@earendil-works/pi-durable";
import { mcpConnectionFromRecord } from "./mcpDefinition.ts";
import type { McpConnectionSpec } from "./mcpDefinition.ts";
import { McpTransportError, openMcpEndpoint, type McpEndpoint, type McpTool } from "./mcpTransport.ts";
import { selfCommand } from "./platform/process.ts";

export const BUILTIN_TOOLS = ["read", "write", "edit", "bash", "alinery_phase_complete", "alinery_set_session_name", "alinery_render_page", "alinery_ask_user", "outline", "ast_edit"];
const COULD_NOT_START = "could not start";
const OAUTH = "OAuth is not supported";
const COULD_NOT_LIST = "could not list tools";
const BAD_DEFINITION = "an MCP server definition must be an object";

export type McpServerReport = { name: string; builtin: boolean; state: "connected" | "disabled" | "error"; error?: string };
export type CustomizationsReply = { tools: string[]; servers: McpServerReport[] };
type InstalledExtension = ReturnType<typeof defineExtension>;
type ToolRegistry = { install(extension: InstalledExtension): void; uninstall(extension: InstalledExtension): void };
type Desired = { name: string; builtin: boolean; state: "disabled" | "error" | "start"; error?: string; spec?: McpConnectionSpec; key: string };
type Live = { key: string; extension: InstalledExtension; endpoint: McpEndpoint; report: McpServerReport };

export function selfMcpCommand(): { command: string; args: string[] } {
  const [command, ...args] = selfCommand("--mcp"); return { command, args };
}

/** Registry reconciliation stays here. The shared endpoint module never installs tools or knows a hub. */
export class McpHub {
  private live = new Map<string, Live>();
  private tail: Promise<CustomizationsReply> = Promise.resolve({ tools: BUILTIN_TOOLS, servers: [] });
  constructor(private readonly registry: ToolRegistry, private readonly options: McpHubOptions) {}
  refresh(): Promise<CustomizationsReply> {
    const run = this.tail.then(() => this.refreshInner(), () => this.refreshInner()); this.tail = run; return run;
  }
  close() { for (const row of this.live.values()) void row.endpoint.close(); this.live.clear(); }
  private async refreshInner(): Promise<CustomizationsReply> {
    const desired = desiredServers(this.options); const keep = new Set<string>();
    for (const server of desired) {
      const current = this.live.get(server.name);
      if (server.state !== "start" || !server.spec) { this.drop(server.name); continue; }
      if (current && current.key === server.key && current.endpoint.alive()) { keep.add(server.name); continue; }
      this.drop(server.name);
      const started = await startServer(server.spec);
      if ("error" in started) { server.state = "error"; server.error = started.error; continue; }
      const extension = mcpExtension(server.name, started.tools, started.endpoint, server.builtin ? this.options.sessionForCall : undefined);
      this.registry.install(extension);
      this.live.set(server.name, { key: server.key, extension, endpoint: started.endpoint, report: { name: server.name, builtin: server.builtin, state: "connected" } });
      keep.add(server.name);
    }
    for (const name of [...this.live.keys()]) if (!keep.has(name)) this.drop(name);
    const servers = desired.map((server) => this.live.get(server.name)?.report ?? { name: server.name, builtin: server.builtin, state: server.state === "start" ? "error" : server.state, error: server.error });
    return { tools: BUILTIN_TOOLS, servers };
  }
  private drop(name: string) {
    const row = this.live.get(name); if (!row) return;
    void row.endpoint.close(); this.registry.uninstall(row.extension); this.live.delete(name);
  }
}

export type McpHubOptions = {
  repo: string; appConfig: string; agentDir: string; namespace?: string; builtin?: boolean; resolveBuiltin?: () => string | null;
  sessionForCall?: (env: unknown, conversationId: string) => { taskSlug: string } | undefined;
};
function desiredServers(options: McpHubOptions): Desired[] {
  const stand = options.resolveBuiltin?.(); const self = selfMcpCommand(); const command = stand ?? self.command;
  const args = [...(stand ? [] : self.args), "--bridge", "--app-config", options.appConfig, ...(options.namespace ? ["--socket-namespace", options.namespace] : [])];
  const builtin: Desired = { name: "alinery", builtin: true, state: "start", key: `builtin:${command}:${args.join(" ")}`, spec: { kind: "stdio", command, args, cwd: options.repo, env: {} } };
  return [...(options.builtin === false ? [] : [builtin]), ...readUserServers(options.agentDir, options.repo)];
}
function readUserServers(agentDir: string, repo: string): Desired[] {
  const byName = new Map<string, Desired>();
  for (const fileName of ["mcp.json", ".mcp.json"]) {
    const path = join(agentDir, fileName); let parsed: unknown;
    try { if (!existsSync(path)) continue; parsed = JSON.parse(readFileSync(path, "utf8")); } catch { continue; }
    const servers = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as { mcpServers?: unknown }).mcpServers : undefined;
    if (!servers || typeof servers !== "object" || Array.isArray(servers)) continue;
    for (const [name, definition] of Object.entries(servers)) { if (name === "alinery") continue; byName.set(name, userServer(name, definition, repo)); }
  }
  return [...byName.values()];
}
function userServer(name: string, definition: unknown, repo: string): Desired {
  if (!definition || typeof definition !== "object" || Array.isArray(definition)) return { name, builtin: false, state: "error", error: BAD_DEFINITION, key: `${name}:bad` };
  const record = definition as Record<string, unknown>;
  if (record.enabled === false) return { name, builtin: false, state: "disabled", key: `${name}:disabled` };
  if ("oauth" in record) return { name, builtin: false, state: "error", error: OAUTH, key: `${name}:oauth` };
  const spec = mcpConnectionFromRecord(record, repo);
  if (!spec) return { name, builtin: false, state: "error", error: COULD_NOT_START, key: `${name}:empty` };
  return { name, builtin: false, state: "start", spec, key: `${spec.kind}:${name}:${JSON.stringify(spec)}` };
}
async function startServer(spec: McpConnectionSpec): Promise<{ endpoint: McpEndpoint; tools: McpTool[] } | { error: string }> {
  let endpoint: McpEndpoint | undefined;
  try { endpoint = openMcpEndpoint(spec); const tools = await endpoint.list(); return { endpoint, tools }; }
  catch (error) {
    if (endpoint) void endpoint.close();
    if (error instanceof McpTransportError && error.kind === "unsupported_authentication") return { error: OAUTH };
    if (error instanceof McpTransportError && error.kind === "protocol") return { error: COULD_NOT_LIST };
    return { error: COULD_NOT_START };
  }
}
function mcpExtension(name: string, tools: McpTool[], endpoint: McpEndpoint, sessionForCall: McpHubOptions["sessionForCall"]) {
  return defineExtension({ name: `mcp:${name}`, tools: tools.map((tool) => defineTool({
    name: `mcp__${name}__${tool.name}`, description: tool.description || tool.name, parameters: toolParameters(tool.inputSchema),
    execute: async (args, api) => {
      const startsWork = tool.name === "alinery_start_session" || (args as { start?: boolean })?.start === true;
      if (startsWork && sessionForCall?.(api.env, api.conversationId)?.taskSlug === "") {
        return { output: [{ type: "text" as const, text: "The user starts work from chat. Offer new work with alinery_propose_task. For a task that already exists, ask the user to start it from the task." }], isError: true };
      }
      try { const result = await endpoint.call(tool.name, args); return { output: [{ type: "text" as const, text: result.text }], isError: result.isError }; }
      catch { return { output: [{ type: "text" as const, text: "tool call failed" }], isError: true }; }
    },
  })) });
}
function toolParameters(schema: unknown): TSchema {
  if (schema && typeof schema === "object" && !Array.isArray(schema)) { const unsafe = (Type as { Unsafe?: (value: unknown) => TSchema }).Unsafe; if (unsafe) return unsafe(schema); }
  return Type.Object({});
}
