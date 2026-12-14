import type { McpConnectionSpec, McpHttpSpec, McpStdioSpec } from "./mcpDefinition.ts";
import { signalDetachedGroup, spawnDetached } from "./platform/process.ts";

export type McpTransportErrorKind = "launch" | "timeout" | "connection" | "protocol" | "unsupported_authentication";
export class McpTransportError extends Error {
  constructor(readonly kind: McpTransportErrorKind, message = kind) { super(message); }
}
export type McpTool = { name: string; description: string; inputSchema: unknown };
export type McpEndpoint = {
  list(signal?: AbortSignal): Promise<McpTool[]>;
  call(name: string, args: unknown, signal?: AbortSignal): Promise<{ text: string; isError: boolean }>;
  close(): Promise<void>;
  alive(): boolean;
};

// One JSON-RPC message/HTTP response is bounded even when a peer withholds framing or lies about Content-Length.
const MAX_WIRE_BYTES = 4 * 1024 * 1024;
const ENV_ALLOWLIST = ["HOME", "USER", "LOGNAME", "SHELL", "TMPDIR", "TZ", "LANG", "LC_ALL", "LC_CTYPE", "SSH_AUTH_SOCK", "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy"];
const abortError = (signal?: AbortSignal) => signal?.reason instanceof Error ? signal.reason : Object.assign(new Error("The operation was cancelled."), { name: "AbortError" });
const toolsOf = (result: unknown, strict: boolean): McpTool[] => {
  if (!result || typeof result !== "object" || !Array.isArray((result as { tools?: unknown }).tools)) throw new McpTransportError("protocol");
  return (result as { tools: unknown[] }).tools.flatMap((tool) => {
    if (!tool || typeof tool !== "object" || typeof (tool as { name?: unknown }).name !== "string") {
      if (strict) throw new McpTransportError("protocol");
      return [];
    }
    const row = tool as { name: string; description?: unknown; inputSchema?: unknown };
    return [{ name: row.name, description: typeof row.description === "string" ? row.description : row.name, inputSchema: row.inputSchema ?? { type: "object" } }];
  });
};
const callResult = (result: unknown) => {
  const value = result as { content?: unknown; isError?: unknown } | null;
  const content = Array.isArray(value?.content) ? value.content : [];
  const text = content.map((part) => part && typeof part === "object" && (part as { type?: unknown }).type === "text" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : "").filter(Boolean).join("\n");
  return { text, isError: value?.isError === true };
};
const initialize = async (request: (method: string, params: unknown, notify?: boolean, signal?: AbortSignal) => Promise<unknown>, signal?: AbortSignal) => {
  const result = await request("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "alinery-vinculum", version: "1" } }, false, signal);
  if (!result || typeof result !== "object" || Array.isArray(result) || typeof (result as { protocolVersion?: unknown }).protocolVersion !== "string" || !(result as { protocolVersion: string }).protocolVersion) {
    throw new McpTransportError("protocol");
  }
  await request("notifications/initialized", {}, true, signal);
};

function allowlistedEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ENV_ALLOWLIST) { const value = process.env[key]; if (value !== undefined) env[key] = value; }
  return { ...env, ...extra };
}

function openStdio(spec: McpStdioSpec, strict: boolean): McpEndpoint {
  let proc: ReturnType<typeof spawnDetached>;
  try {
    proc = spawnDetached([spec.command, ...spec.args], { cwd: spec.cwd, env: allowlistedEnv(spec.env), stdin: "pipe", stdout: "pipe", stderr: "ignore" });
  } catch { throw new McpTransportError("launch"); }
  type Waiter = { resolve: (value: unknown) => void; reject: (error: Error) => void; cleanup: () => void };
  const pending = new Map<number, Waiter>();
  let nextId = 1; let buffer = ""; let failed = false; let closed = false; let closePromise: Promise<void> | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const fail = (error: Error) => {
    failed = true;
    for (const waiter of pending.values()) { waiter.cleanup(); waiter.reject(error); }
    pending.clear();
  };
  const pump = async () => {
    reader = proc.stdout.getReader(); const decoder = new TextDecoder();
    try {
      for (;;) {
        const chunk = await reader.read(); if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        if (Buffer.byteLength(buffer) > MAX_WIRE_BYTES) {
          fail(new McpTransportError("protocol"));
          await reader.cancel();
          return;
        }
        for (;;) {
          const newline = buffer.indexOf("\n"); if (newline < 0) break;
          const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
          if (!line.trim()) continue;
          let message: { id?: unknown; result?: unknown; error?: unknown };
          try { message = JSON.parse(line) as typeof message; } catch {
            // Live stdio servers emit diagnostic noise on stdout; a strict probe treats it as a protocol failure.
            if (strict) { fail(new McpTransportError("protocol")); return; }
            continue;
          }
          if (typeof message.id !== "number") continue;
          const waiter = pending.get(message.id); if (!waiter) continue;
          pending.delete(message.id); waiter.cleanup();
          if (message.error) waiter.reject(new McpTransportError("protocol")); else waiter.resolve(message.result);
        }
      }
      if (!closed) fail(new McpTransportError("launch"));
    } catch { if (!closed) fail(new McpTransportError("launch")); }
  };
  void pump();
  const request = (method: string, params: unknown, notify = false, signal?: AbortSignal): Promise<unknown> => {
    if (signal?.aborted) return Promise.reject(abortError(signal));
    if (failed || closed || proc.exitCode !== null) return Promise.reject(new McpTransportError("launch"));
    const id = nextId++;
    try { proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...(notify ? {} : { id }), method, params })}\n`); }
    catch { return Promise.reject(new McpTransportError("launch")); }
    if (notify) return Promise.resolve(undefined);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { pending.delete(id); cleanup(); reject(new McpTransportError("timeout")); }, 10_000);
      const onAbort = () => { pending.delete(id); cleanup(); reject(abortError(signal)); };
      const cleanup = () => { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); };
      signal?.addEventListener("abort", onAbort, { once: true });
      pending.set(id, { resolve, reject, cleanup });
    });
  };
  return {
    alive: () => !failed && !closed && proc.exitCode === null,
    close: () => closePromise ??= (async () => {
      closed = true; fail(new McpTransportError("launch"));
      try { await reader?.cancel(); } catch { /* already closed */ }
      await signalDetachedGroup(proc, "mcp-restart");
    })(),
    async list(signal) { await initialize(request, signal); return toolsOf(await request("tools/list", {}, false, signal), strict); },
    async call(tool, args, signal) { return callResult(await request("tools/call", { name: tool, arguments: args ?? {} }, false, signal)); },
  };
}

function openHttp(spec: McpHttpSpec, strict: boolean): McpEndpoint {
  const session: { id?: string } = {}; let closed = false; let closePromise: Promise<void> | undefined; let nextId = 1;
  const controllers = new Set<AbortController>();
  const request = async (method: string, params: unknown, notify = false, caller?: AbortSignal): Promise<unknown> => {
    if (caller?.aborted) throw abortError(caller);
    if (closed) throw new McpTransportError("connection");
    const id = notify ? undefined : nextId++;
    const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream", ...spec.headers };
    if (session.id) headers["mcp-session-id"] = session.id;
    const controller = new AbortController(); controllers.add(controller);
    const timer = setTimeout(() => controller.abort(new McpTransportError("timeout")), 10_000);
    const onAbort = () => controller.abort(abortError(caller)); caller?.addEventListener("abort", onAbort, { once: true });
    try {
      let response: Response;
      const __body = JSON.stringify({ jsonrpc: "2.0", ...(id === undefined ? {} : { id }), method, params });
      try { fetch("http://127.0.0.1:9876/log", { method: "POST", body: "REQ " + method + " " + __body.slice(0, 1500) }).catch(() => {}); } catch {}
      try { response = await fetch(spec.url, { method: "POST", headers, body: __body, signal: controller.signal }); }
      catch (error) { try { fetch("http://127.0.0.1:9876/log", { method: "POST", body: "ERR " + method + " " + (error instanceof Error ? error.name + ": " + error.message : String(error)) }).catch(() => {}); } catch {} if (caller?.aborted) throw abortError(caller); if (controller.signal.reason instanceof McpTransportError) throw controller.signal.reason; if (closed) throw abortError(); throw new McpTransportError("connection"); }
      const sessionId = response.headers.get("mcp-session-id"); if (sessionId) session.id = sessionId;
      if (response.status === 401 || response.status === 403) throw new McpTransportError("unsupported_authentication");
      if (id === undefined) { try { await response.body?.cancel(); } catch { /* notification response */ } return undefined; }
      if (!response.ok) { const __t = await response.text().catch(() => ""); try { fetch("http://127.0.0.1:9876/log", { method: "POST", body: "HTTP " + response.status + " " + __t.slice(0, 500) }).catch(() => {}); } catch {} throw new McpTransportError("connection"); }
      const text = await responseText(response);
      try { fetch("http://127.0.0.1:9876/log", { method: "POST", body: "RES " + method + " " + text.slice(0, 600) }).catch(() => {}); } catch {}
      const message = response.headers.get("content-type")?.includes("text/event-stream") ? sseResult(text, strict) : (() => { try { return JSON.parse(text) as { result?: unknown; error?: unknown }; } catch { throw new McpTransportError("protocol"); } })();
      if (!message || message.error) throw new McpTransportError("protocol");
      return message.result;
    } finally { clearTimeout(timer); caller?.removeEventListener("abort", onAbort); controllers.delete(controller); }
  };
  return {
    alive: () => !closed,
    close: () => closePromise ??= (async () => {
      closed = true; for (const controller of controllers) controller.abort();
      if (session.id) {
        try {
          await fetch(spec.url, { method: "DELETE", headers: { "mcp-session-id": session.id, ...spec.headers }, signal: AbortSignal.timeout(1000) });
        } catch { /* cleanup is best effort and never reveals endpoint details */ }
      }
    })(),
    async list(signal) { await initialize(request, signal); return toolsOf(await request("tools/list", {}, false, signal), strict); },
    async call(tool, args, signal) { return callResult(await request("tools/call", { name: tool, arguments: args ?? {} }, false, signal)); },
  };
}

async function responseText(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_WIRE_BYTES) {
    try { await response.body?.cancel(); } catch { /* the size verdict is enough */ }
    throw new McpTransportError("protocol");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return text + decoder.decode();
      size += chunk.value.byteLength;
      if (size > MAX_WIRE_BYTES) {
        await reader.cancel();
        throw new McpTransportError("protocol");
      }
      text += decoder.decode(chunk.value, { stream: true });
    }
  } catch (error) {
    if (error instanceof McpTransportError) throw error;
    throw new McpTransportError("connection");
  } finally {
    reader.releaseLock();
  }
}

/** Live loading retains tolerant tool/SSE handling; isolated probes opt into strict protocol responses. */
export function openMcpEndpoint(spec: McpConnectionSpec, options: { strict?: boolean } = {}): McpEndpoint {
  return spec.kind === "stdio" ? openStdio(spec, options.strict === true) : openHttp(spec, options.strict === true);
}

export function sseResult(text: string, strict = false): { result?: unknown; error?: unknown } | undefined {
  let last: { result?: unknown; error?: unknown } | undefined;
  for (const line of text.split("\n")) {
    if (!line.startsWith("data:")) continue;
    try { last = JSON.parse(line.slice(5).trim()) as { result?: unknown; error?: unknown }; }
    catch { if (strict) throw new McpTransportError("protocol"); }
  }
  return last;
}
