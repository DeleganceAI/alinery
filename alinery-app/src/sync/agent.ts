// The host's agent directory: model roles, the customization inventory, skill install and delete, and the prompt
// for an outside AI. The directory is the daemon's on every host, so a repository on another machine shows and edits that machine's.
// Which daemon: the repository a call names; Add/Remove/Test custom MCP operations require that explicit key. Only the
// daemon-selected primary user file is mutated, and probes never refresh the hub. Finder and the skill picker alone stay local.
import { createClient } from "@connectrpc/connect";
import { AgentService, McpProbeErrorKind, McpSource } from "alinery-proto/alinery/v1/agent_pb";
import { daemonTransport } from "../daemon/transport";
import * as ipc from "../ipc";
import { isRemoteRepo } from "../remoteRepo";
import type { McpProbeFailureKind, McpProbeResult, McpServerDefinition, SkillInstall, VinculumCustomizations, VinculumDaemonCustomizations, VinculumMcpSource } from "../types";
import { agentHost, call } from "./hostCall";
import { newMutationMeta } from "./mutation";
import { upload } from "./tasks";

export { agentHost };

const agent = (host: string) => createClient(AgentService, daemonTransport(host));

/** True when the directory is on this machine, so the Finder can show it. */
export const agentDirIsLocal = (host: string) => !isRemoteRepo(host);

export async function readModelRoles(repo?: string): Promise<Record<string, string>> {
  const host = await agentHost(repo);
  return { ...(await call(() => agent(host).readModelRoles({}))).roles };
}

/** Replaces the whole set (roles left out are removed) and returns what the daemon stored. */
export async function writeModelRoles(roles: Record<string, string>, repo?: string): Promise<Record<string, string>> {
  const host = await agentHost(repo);
  return { ...(await call(() => agent(host).writeModelRoles({ meta: newMutationMeta(), roles }))).roles };
}

export async function readCustomizations(repo?: string): Promise<VinculumCustomizations> {
  const host = await agentHost(repo);
  const reply = await call(() => agent(host).readCustomizations({}));
  return {
    items: reply.items.map((item) => ({
      name: item.name,
      kind: item.kind,
      source: item.source,
      path: item.path ?? null,
      ...(item.mcpSource === undefined || item.mcpSource === McpSource.UNSPECIFIED ? {} : { mcpSource: sourceName(item.mcpSource) }),
      ...(item.offered === undefined ? {} : { offered: item.offered }),
      ...(item.included === undefined ? {} : { included: item.included }),
      ...(item.enabled === undefined ? {} : { enabled: item.enabled }),
    })),
    errors: reply.errors,
    // A daemon from before included skills sends no limit.
    ...(reply.skillLimit ? { skills: { on: reply.skillsOn, limit: reply.skillLimit, catalogChars: reply.skillCatalogChars, removed: reply.removedIncluded } } : {}),
  };
}

const sourceName = (source: McpSource): VinculumMcpSource =>
  source === McpSource.PRIMARY ? "primary" : source === McpSource.DOTFILE ? "dotfile" : source === McpSource.CONFLICT ? "conflict" : "unknown";

const wireDefinition = (server: McpServerDefinition) => ({
  name: server.name,
  enabled: server.enabled,
  transport:
    server.transport === "stdio"
      ? { case: "stdio" as const, value: { command: server.command, args: server.args, ...(server.cwd === undefined ? {} : { cwd: server.cwd }), env: server.env } }
      : { case: "http" as const, value: { url: server.url, headers: server.headers } },
});

export async function addMcpServer(server: McpServerDefinition, repo: string, meta = newMutationMeta()): Promise<string> {
  const host = await agentHost(repo);
  const request = { meta, server: wireDefinition(server) };
  return (await agent(host).addMcpServer(request)).name;
}

export async function removeMcpServer(name: string, repo: string, meta = newMutationMeta()): Promise<void> {
  const host = await agentHost(repo);
  const request = { meta, name };
  await agent(host).removeMcpServer(request);
}

export async function testMcpConnection(server: McpServerDefinition, repo: string, signal?: AbortSignal): Promise<McpProbeResult> {
  const host = await agentHost(repo);
  const reply = await agent(host).testMcpConnection({ server: wireDefinition(server) }, { signal });
  if (reply.outcome.case === "connected") return { kind: "connected", tools: reply.outcome.value.tools };
  if (reply.outcome.case !== "failed") throw new Error("The MCP probe returned no outcome.");
  const kinds: Partial<Record<McpProbeErrorKind, McpProbeFailureKind>> = {
    [McpProbeErrorKind.LAUNCH]: "launch",
    [McpProbeErrorKind.TIMEOUT]: "timeout",
    [McpProbeErrorKind.CONNECTION]: "connection",
    [McpProbeErrorKind.PROTOCOL]: "protocol",
    [McpProbeErrorKind.UNSUPPORTED_AUTHENTICATION]: "unsupported_authentication",
  };
  const failure = kinds[reply.outcome.value.kind];
  if (!failure) throw new Error("The MCP probe returned an unknown outcome.");
  return { kind: "failed", failure, message: reply.outcome.value.message };
}

const baseName = (path: string) => path.split(/[\\/]/).pop() || path;

/** Installs the `.md` or `.zip` at a local path into the host's agent directory. `exists` means nothing was written and `replace` would. */
export async function installSkill(path: string, replace: boolean, repo?: string): Promise<SkillInstall> {
  const host = await agentHost(repo);
  const fileName = baseName(path);
  const bytes = new Uint8Array(await ipc.readLocalFile(path));
  const staged = await upload(host, { kind: "staged" }, fileName, bytes);
  const reply = await call(() => agent(host).installSkill({ meta: newMutationMeta(), uploadId: staged.uploadId, fileName, replace }));
  return { name: reply.name, exists: reply.exists };
}

/** Deletes a skill directory of the agent directory, or with `included` hides an included skill until restored. */
export async function deleteSkill(name: string, repo?: string, included = false): Promise<void> {
  const host = await agentHost(repo);
  await call(() => agent(host).deleteSkill({ meta: newMutationMeta(), name, included }));
}

export async function setSkillEnabled(name: string, enabled: boolean, repo?: string): Promise<void> {
  const host = await agentHost(repo);
  await call(() => agent(host).setSkillEnabled({ meta: newMutationMeta(), name, enabled }));
}

export async function restoreIncludedSkills(repo?: string): Promise<void> {
  const host = await agentHost(repo);
  await call(() => agent(host).restoreIncludedSkills({ meta: newMutationMeta() }));
}

export async function customizationPrompt(repo?: string): Promise<string> {
  const host = await agentHost(repo);
  return (await call(() => agent(host).customizationPrompt({}))).prompt;
}

/** The agent's built-in tools and the state of each MCP server connection, as the host's daemon reports them. */
export async function readMcpStatus(repo?: string): Promise<VinculumDaemonCustomizations> {
  const host = await agentHost(repo);
  const reply = await call(() => agent(host).readMcpStatus({}));
  return { tools: reply.tools, servers: reply.servers.map((s) => ({ name: s.name, builtin: s.builtin, state: s.state, ...(s.error === undefined ? {} : { error: s.error }) })) };
}

export type OfficeTools = { tools: { name: string; path: string }[]; bundledPython: boolean };

/** What the office skills can run on the repository's host, as its daemon finds it on the agent's PATH. */
export async function readOfficeTools(repo?: string): Promise<OfficeTools> {
  const host = await agentHost(repo);
  const reply = await call(() => agent(host).readOfficeTools({}));
  return { tools: reply.tools.map((t) => ({ name: t.name, path: t.path })), bundledPython: reply.bundledPython };
}
