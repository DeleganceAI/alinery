import { isAbsolute, join } from "node:path";
import { DomainError } from "./platform/lock.ts";

export const MCP_BUILTIN_NAME = "alinery";
export const BAD_MCP_DEFINITION = "an MCP server definition must be an object";

export type McpStdioSpec = { kind: "stdio"; command: string; args: string[]; cwd: string; env: Record<string, string> };
export type McpHttpSpec = { kind: "http"; url: string; headers: Record<string, string> };
export type McpConnectionSpec = McpStdioSpec | McpHttpSpec;
export type StoredMcpStdioDefinition = { command: string; args: string[]; cwd?: string; env: Record<string, string>; enabled?: false };
export type StoredMcpHttpDefinition = { url: string; headers: Record<string, string>; enabled?: false };
export type McpServerDefinition = { name: string; enabled: boolean } & (
  | { transport: "stdio"; command: string; args: string[]; cwd?: string; env: Record<string, string> }
  | { transport: "http"; url: string; headers: Record<string, string> }
);

const refuse = (message: string): never => { throw new DomainError("invalid_argument", message); };
const validMap = (value: Record<string, string>, field: string): Record<string, string> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return refuse(`${field} must be a map of strings.`);
  const entries = Object.entries(value);
  const seen = new Set<string>();
  for (const [key, entry] of entries) {
    if (!key.trim()) return refuse(`${field} keys must not be blank.`);
    if (seen.has(key)) return refuse(`${field} keys must not be duplicated.`);
    if (typeof entry !== "string") return refuse(`${field} values must be strings.`);
    seen.add(key);
  }
  return Object.fromEntries(entries);
};

/** Canonicalize only the additions accepted by the guided editor. Values deliberately remain literal. */
export function normalizeMcpDefinition(input: McpServerDefinition): McpServerDefinition {
  if (!input || typeof input !== "object" || Array.isArray(input)) return refuse("An MCP definition is required.");
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) return refuse("An MCP server needs a name.");
  if (name === MCP_BUILTIN_NAME) return refuse("The name alinery is reserved for the built-in server.");
  if (input.transport !== "stdio" && input.transport !== "http") return refuse("Choose exactly one MCP transport.");
  if (input.transport === "stdio") {
    if (typeof input.command !== "string" || input.command.length === 0) return refuse("A stdio MCP server needs a command.");
    if (!Array.isArray(input.args) || input.args.some((arg) => typeof arg !== "string")) return refuse("MCP arguments must be strings.");
    const cwd = typeof input.cwd === "string" ? input.cwd : undefined;
    return { name, enabled: input.enabled !== false, transport: "stdio", command: input.command, args: [...input.args], ...(cwd === undefined ? {} : { cwd }), env: validMap(input.env, "env") };
  }
  if (typeof input.url !== "string" || input.url.length === 0) return refuse("An HTTP MCP server needs a URL.");
  return { name, enabled: input.enabled !== false, transport: "http", url: input.url, headers: validMap(input.headers, "headers") };
}

export function storedMcpDefinition(input: McpServerDefinition): StoredMcpStdioDefinition | StoredMcpHttpDefinition {
  const value = normalizeMcpDefinition(input);
  if (value.transport === "stdio") {
    return { command: value.command, args: [...value.args], ...(value.cwd ? { cwd: value.cwd } : {}), env: { ...value.env }, ...(value.enabled ? {} : { enabled: false }) };
  }
  return { url: value.url, headers: { ...value.headers }, ...(value.enabled ? {} : { enabled: false }) };
}

const stringMap = (value: unknown): Record<string, string> => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === "string"));
};

/** One adapter for both live loading and an isolated probe: existing persisted records remain permissive. */
export function mcpConnectionFromRecord(record: Record<string, unknown>, repo: string): McpConnectionSpec | null {
  if (!record || typeof record !== "object" || Array.isArray(record)) return null;
  if (typeof record.url === "string" && record.url) return { kind: "http", url: record.url, headers: stringMap(record.headers) };
  if (typeof record.command !== "string" || !record.command) return null;
  const args = Array.isArray(record.args) ? record.args.filter((arg): arg is string => typeof arg === "string") : [];
  const rawCwd = typeof record.cwd === "string" && record.cwd ? record.cwd : repo;
  return { kind: "stdio", command: record.command, args, cwd: isAbsolute(rawCwd) ? rawCwd : join(repo, rawCwd), env: stringMap(record.env) };
}

export function mcpProbeSpec(input: McpServerDefinition, repo: string): McpConnectionSpec {
  const stored = storedMcpDefinition(input);
  const spec = mcpConnectionFromRecord(stored as unknown as Record<string, unknown>, repo);
  if (!spec) throw new DomainError("invalid_argument", "The MCP connection definition is incomplete.");
  return spec;
}
