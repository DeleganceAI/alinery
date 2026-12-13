// AgentService: the host's agent directory. The directory is the one beside the app config this daemon was
// started with, so a remote repository's host has its own, and a session on that host loads that one. The scans and writes are
// `domain/agentDir.ts`; guarded MCP edits and one-shot probes live in focused domain modules. Writes are serialized
// with each other, while Test uses ACT plus caller cancellation and never refreshes or registers the live hub.
// ACT is the deliberate trust boundary for unsaved local/SSH execution and network access; a daemon-local
// fail-fast cap in domain/mcpProbe.ts bounds concurrent probes, and AGENT credentials remain excluded.
import { Capability } from "alinery-proto/alinery/v1/admin_pb";
import { Code, type ServiceImpl } from "@connectrpc/connect";
import { McpProbeErrorKind, McpSource, type AgentService, type McpServerDefinition as WireMcpServerDefinition } from "alinery-proto/alinery/v1/agent_pb";
import {
  customizationPrompt,
  customizationsFromDir,
  deleteSkill,
  installSkill,
  readModelRoles,
  removeIncludedSkill,
  restoreIncludedSkills,
  setSkillEnabled,
  writeModelRoles,
} from "../domain/agentDir.ts";
import type { BlobStore } from "../domain/blobs.ts";
import { addMcpServer as addMcpDefinition, removeMcpServer as removeMcpDefinition } from "../domain/mcpConfig.ts";
import { probeMcpConnection } from "../domain/mcpProbe.ts";
import type { McpServerDefinition } from "../mcpDefinition.ts";
import { OFFICE_TOOLS, whichOn } from "../agentShell.ts";
import { readLaunchModel } from "../sessionControls.ts";
import { vinculumAgentDir } from "../skills.ts";
import type { Dedupe } from "../sync/dedupe.ts";
import type { Store } from "../sync/store.ts";
import { requireCapability } from "./auth.ts";
import { domain, fail, metaOf } from "./errors.ts";
import { DomainError } from "../platform/lock.ts";

function draftOf(server: WireMcpServerDefinition | undefined): McpServerDefinition {
  if (!server) throw new DomainError("invalid_argument", "An MCP server definition is required.");
  const base = { name: server.name, enabled: server.enabled };
  if (server.transport.case === "stdio") return { ...base, transport: "stdio", command: server.transport.value.command, args: [...server.transport.value.args], ...(server.transport.value.cwd === undefined ? {} : { cwd: server.transport.value.cwd }), env: { ...server.transport.value.env } };
  if (server.transport.case === "http") return { ...base, transport: "http", url: server.transport.value.url, headers: { ...server.transport.value.headers } };
  throw new DomainError("invalid_argument", "Choose exactly one MCP transport.");
}

export type AgentDeps = {
  appConfig: string;
  /** The repository this daemon serves: the `default` role is its Settings default model. */
  repo?: string;
  blobs: BlobStore;
  /** The live MCP-hub state: the built-in tools and each server connection (`McpHub.refresh`). */
  mcp?: { refresh(): Promise<{ tools: string[]; servers: { name: string; builtin: boolean; state: string; error?: string }[] }> };
  /** The agent shell's PATH and its bundled Python, if any (`agentShell.ts`). */
  shell?: { path: string; python?: string };
  /** The runtime's included skills (`agentShell.runtimePart("skills")`); undefined when this daemon has none. */
  includedSkills?: string;
};

export function agentService(d: AgentDeps, dedupe: Dedupe, store: Store): ServiceImpl<typeof AgentService> {
  const agentDir = () => vinculumAgentDir(d.appConfig);
  const applied = () => ({ cursor: store.cursor() });
  // `default` is never stored as a role: it is the Settings default model, shown read-only beside the roles.
  const shownRoles = ({ default: _stored, ...roles }: Record<string, string>) => ({ ...roles, default: d.repo ? readLaunchModel(d.repo, d.appConfig) : "" });
  let tail: Promise<unknown> = Promise.resolve();
  const serialized = <T>(f: () => Promise<T> | T): Promise<T> => {
    const run = tail.catch(() => {}).then(f);
    tail = run;
    return run;
  };
  return {
    readModelRoles: (_req, ctx) => {
      requireCapability(ctx, Capability.VIEW);
      return domain(() => ({ roles: shownRoles(readModelRoles(agentDir())), agentDir: agentDir() }));
    },
    writeModelRoles: (req, ctx) => {
      requireCapability(ctx, Capability.ACT);
      return dedupe.once(metaOf(req.meta), () =>
        domain(() =>
          serialized(() => {
            const { default: _settings, ...roles } = req.roles;
            writeModelRoles(agentDir(), roles);
            return { applied: applied(), roles: shownRoles(roles) };
          }),
        ),
      );
    },
    readCustomizations: (_req, ctx) => {
      requireCapability(ctx, Capability.VIEW);
      return domain(() => {
        const inv = customizationsFromDir(agentDir(), d.includedSkills);
        return {
          items: inv.items.map((i) => ({ ...i, path: i.path ?? undefined, mcpSource: i.mcpSource === "primary" ? McpSource.PRIMARY : i.mcpSource === "dotfile" ? McpSource.DOTFILE : i.mcpSource === "conflict" ? McpSource.CONFLICT : i.mcpSource === "unknown" ? McpSource.UNKNOWN : undefined })),
          errors: inv.errors,
          agentDir: agentDir(),
          skillsOn: inv.skills?.on ?? 0,
          skillLimit: inv.skills?.limit ?? 0,
          skillCatalogChars: inv.skills?.catalogChars ?? 0,
          removedIncluded: inv.skills?.removed ?? [],
        };
      });
    },
    addMcpServer: (req, ctx) => {
      requireCapability(ctx, Capability.ACT);
      return dedupe.once(metaOf(req.meta), () => domain(() => serialized(async () => {
        const name = await addMcpDefinition(agentDir(), draftOf(req.server));
        return { applied: applied(), name };
      })));
    },
    removeMcpServer: (req, ctx) => {
      requireCapability(ctx, Capability.ACT);
      return dedupe.once(metaOf(req.meta), () => domain(() => serialized(async () => {
        await removeMcpDefinition(agentDir(), req.name);
        return { applied: applied() };
      })));
    },
    testMcpConnection: (req, ctx) => {
      requireCapability(ctx, Capability.ACT);
      return domain(async () => {
        if (!d.repo) throw fail(Code.FailedPrecondition, "failed_precondition", "No repository working directory is available for an MCP probe.");
        const result = await probeMcpConnection(draftOf(req.server), d.repo, ctx.signal);
        return result.kind === "connected"
          ? { outcome: { case: "connected" as const, value: { tools: result.tools } } }
          : { outcome: { case: "failed" as const, value: { kind: ({ launch: McpProbeErrorKind.LAUNCH, timeout: McpProbeErrorKind.TIMEOUT, connection: McpProbeErrorKind.CONNECTION, protocol: McpProbeErrorKind.PROTOCOL, unsupported_authentication: McpProbeErrorKind.UNSUPPORTED_AUTHENTICATION } as const)[result.failure], message: result.message } } };
      });
    },
    readMcpStatus: (_req, ctx) => {
      requireCapability(ctx, Capability.VIEW);
      return domain(async () => {
        if (!d.mcp) throw fail(Code.Unimplemented, "unimplemented", "this daemon runs no MCP hub");
        const status = await d.mcp.refresh();
        return { tools: status.tools, servers: status.servers.map((s) => ({ name: s.name, builtin: s.builtin, state: s.state, error: s.error })) };
      });
    },
    readOfficeTools: (_req, ctx) => {
      requireCapability(ctx, Capability.VIEW);
      const path = d.shell?.path ?? process.env.PATH ?? "";
      const tools = OFFICE_TOOLS.map((name) => ({ name, path: whichOn(name, path) ?? "" }));
      const python = tools.find((tool) => tool.name === "python3")?.path ?? "";
      return { tools, bundledPython: !!d.shell?.python && python.startsWith(`${d.shell.python}/`) };
    },
    installSkill: (req, ctx) => {
      requireCapability(ctx, Capability.ACT);
      return dedupe.once(metaOf(req.meta), () =>
        domain(() =>
          serialized(async () => {
            const staged = d.blobs.staged(req.uploadId);
            if (!staged) throw fail(Code.InvalidArgument, "invalid_argument", "the skill was not uploaded");
            try {
              const done = await installSkill(agentDir(), staged.path, req.fileName || staged.name, req.replace);
              return { applied: applied(), ...done };
            } finally {
              d.blobs.release(req.uploadId);
            }
          }),
        ),
      );
    },
    deleteSkill: (req, ctx) => {
      requireCapability(ctx, Capability.ACT);
      return dedupe.once(metaOf(req.meta), () =>
        domain(() =>
          serialized(() => {
            if (req.included) removeIncludedSkill(agentDir(), d.includedSkills, req.name);
            else deleteSkill(agentDir(), req.name);
            return { applied: applied() };
          }),
        ),
      );
    },
    setSkillEnabled: (req, ctx) => {
      requireCapability(ctx, Capability.ACT);
      return dedupe.once(metaOf(req.meta), () =>
        domain(() =>
          serialized(() => {
            setSkillEnabled(agentDir(), d.includedSkills, req.name, req.enabled);
            return { applied: applied() };
          }),
        ),
      );
    },
    restoreIncludedSkills: (req, ctx) => {
      requireCapability(ctx, Capability.ACT);
      return dedupe.once(metaOf(req.meta), () =>
        domain(() =>
          serialized(() => {
            restoreIncludedSkills(agentDir());
            return { applied: applied() };
          }),
        ),
      );
    },
    customizationPrompt: (_req, ctx) => {
      requireCapability(ctx, Capability.VIEW);
      return domain(() => ({ prompt: customizationPrompt(d.appConfig, agentDir()) }));
    },
  };
}
