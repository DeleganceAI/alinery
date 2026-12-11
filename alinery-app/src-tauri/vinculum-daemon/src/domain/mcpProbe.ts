import { mcpProbeSpec, normalizeMcpDefinition, type McpServerDefinition } from "../mcpDefinition.ts";
import { McpTransportError, openMcpEndpoint, type McpEndpoint, type McpTransportErrorKind } from "../mcpTransport.ts";
import { DomainError } from "../platform/lock.ts";

const MAX_ACTIVE_PROBES = 4;
let activeProbes = 0;

export type McpProbeResult = { kind: "connected"; tools: string[] } | { kind: "failed"; failure: Exclude<McpTransportErrorKind, never>; message: string };
const messages: Record<McpTransportErrorKind, string> = {
  launch: "The MCP command could not start. Check the command and working directory on the selected host.",
  timeout: "The MCP server did not respond before the deadline. Check its launch behavior or endpoint availability.",
  connection: "The MCP endpoint could not be reached. Check the endpoint and network on the selected host.",
  protocol: "The MCP server did not return a compatible initialize or tools response. Check its MCP protocol support.",
  unsupported_authentication: "This MCP endpoint requires authentication that Vinculum does not support.",
};

/** One isolated initialize/list transaction. No file, hub, registry, extension or tool call is touched. */
export async function probeMcpConnection(input: McpServerDefinition, repo: string, callerSignal?: AbortSignal, options: { overallTimeoutMs?: number } = {}): Promise<McpProbeResult> {
  const spec = mcpProbeSpec(normalizeMcpDefinition(input), repo);
  if (callerSignal?.aborted) throw callerSignal.reason;
  // Fail fast instead of queueing arbitrary process launches/network calls behind an unbounded daemon-local backlog.
  if (activeProbes >= MAX_ACTIVE_PROBES) throw new DomainError("resource_exhausted", "Too many MCP probes are already running. Wait for one to finish, then retry.");
  activeProbes++;
  let endpoint: McpEndpoint | undefined;
  const overall = new AbortController();
  const onCallerAbort = () => overall.abort(callerSignal?.reason);
  const timer = setTimeout(() => overall.abort(new McpTransportError("timeout")), options.overallTimeoutMs ?? 20_000);
  callerSignal?.addEventListener("abort", onCallerAbort, { once: true });
  try {
    if (callerSignal?.aborted) throw callerSignal.reason;
    endpoint = openMcpEndpoint(spec, { strict: true });
    const tools = await endpoint.list(overall.signal);
    return { kind: "connected", tools: tools.map((tool) => tool.name) };
  } catch (error) {
    if (callerSignal?.aborted) throw error;
    const kind = error instanceof McpTransportError ? error.kind : overall.signal.reason instanceof McpTransportError ? overall.signal.reason.kind : undefined;
    if (kind) return { kind: "failed", failure: kind, message: messages[kind] };
    throw error;
  } finally {
    clearTimeout(timer); callerSignal?.removeEventListener("abort", onCallerAbort);
    try { await endpoint?.close(); } finally { activeProbes--; }
  }
}
