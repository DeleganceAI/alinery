import type { McpServerDefinition } from "../types";

export type KeyValueRow = { id: number; key: string; value: string };
export type ArgumentRow = { id: number; value: string };
export type McpDraft = {
  repository: string;
  name: string;
  transport: "stdio" | "http";
  enabled: boolean;
  command: string;
  args: ArgumentRow[];
  cwd: string;
  env: KeyValueRow[];
  url: string;
  headers: KeyValueRow[];
};
export type McpDraftErrors = { name?: string; command?: string; url?: string; env?: Record<number, string>; headers?: Record<number, string> };

export const initialMcpDraft = (repository = ""): McpDraft => ({
  repository,
  name: "",
  transport: "stdio",
  enabled: true,
  command: "",
  args: [],
  cwd: "",
  env: [],
  url: "",
  headers: [],
});
const mapErrors = (rows: KeyValueRow[]) => {
  const errors: Record<number, string> = {};
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row.key.trim()) errors[row.id] = "Key is required.";
    else if (seen.has(row.key)) errors[row.id] = "Keys must be unique.";
    seen.add(row.key);
  }
  return Object.keys(errors).length ? errors : undefined;
};
export function validateMcpDraft(draft: McpDraft, existingNames: Iterable<string> = [], save = true): McpDraftErrors {
  const errors: McpDraftErrors = {};
  const name = draft.name.trim();
  if (!name) errors.name = "Name is required.";
  else if (name === "alinery") errors.name = "The name alinery is reserved for the built-in server.";
  else if (save && [...existingNames].includes(name)) errors.name = "An MCP server with this name already exists on this destination.";
  if (draft.transport === "stdio" && draft.command.length === 0) errors.command = "Command is required.";
  if (draft.transport === "http" && draft.url.length === 0) errors.url = "URL is required.";
  if (draft.transport === "stdio") {
    const env = mapErrors(draft.env);
    if (env) errors.env = env;
  } else {
    const headers = mapErrors(draft.headers);
    if (headers) errors.headers = headers;
  }
  return errors;
}
export const validMcpDraft = (errors: McpDraftErrors) =>
  Object.values(errors).every((value) => value === undefined || (typeof value === "object" && Object.keys(value).length === 0));
const mapOf = (rows: KeyValueRow[]) => Object.fromEntries(rows.map((row) => [row.key, row.value]));
export function toMcpServerDefinition(draft: McpDraft): McpServerDefinition {
  const base = { name: draft.name.trim(), enabled: draft.enabled };
  return draft.transport === "stdio"
    ? { ...base, transport: "stdio", command: draft.command, args: draft.args.map((row) => row.value), ...(draft.cwd ? { cwd: draft.cwd } : {}), env: mapOf(draft.env) }
    : { ...base, transport: "http", url: draft.url, headers: mapOf(draft.headers) };
}
/** Only destination and active connection-defining fields invalidate a prior probe. */
export function mcpConnectionFingerprint(draft: McpDraft): string {
  return JSON.stringify(
    draft.transport === "stdio"
      ? {
          repository: draft.repository,
          transport: draft.transport,
          command: draft.command,
          args: draft.args.map((row) => row.value),
          cwd: draft.cwd,
          env: draft.env.map(({ key, value }) => [key, value]),
        }
      : { repository: draft.repository, transport: draft.transport, url: draft.url, headers: draft.headers.map(({ key, value }) => [key, value]) },
  );
}
export const isMcpDraftDirty = (draft: McpDraft, initialRepository = "") => JSON.stringify(draft) !== JSON.stringify(initialMcpDraft(initialRepository));
