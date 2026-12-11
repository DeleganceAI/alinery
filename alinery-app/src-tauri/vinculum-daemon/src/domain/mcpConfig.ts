import { lstatSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DurableCompletionError, mkdirOwnerOnly, writeDurableGuarded } from "../platform/fs.ts";
import { DomainError, type LockHandle, waitForLock } from "../platform/lock.ts";
import { MCP_BUILTIN_NAME, normalizeMcpDefinition, storedMcpDefinition, type McpServerDefinition } from "../mcpDefinition.ts";

const LIMIT = 1024 * 1024;
/** Deterministic fault injection for real-filesystem tests; never populated from an RPC. */
export const mcpConfigTestHooks: { beforeRename?: () => void } = {};
const PRIMARY = "mcp.json";
const DOTFILE = ".mcp.json";
export type McpSourceState = "primary" | "dotfile" | "conflict" | "unknown";
export type McpSourceItem = { name: string; source: string; path: string; mcpSource: McpSourceState };

type Member = { key: string; keyStart: number; valueStart: number; valueEnd: number };
type ObjectNode = { open: number; close: number; members: Member[]; byKey: Map<string, Member> };
type Parsed = { root: ObjectNode; servers?: ObjectNode };

class Parser {
  private at = 0;
  constructor(private readonly text: string) {}
  parse(): Parsed {
    if (this.text.startsWith("\uFEFF")) throw new Error("BOM is not supported");
    this.ws();
    const root = this.object();
    this.ws();
    if (this.at !== this.text.length) throw new Error("trailing JSON content");
    const envelope = root.byKey.get("mcpServers");
    let servers: ObjectNode | undefined;
    if (envelope) {
      this.at = envelope.valueStart;
      servers = this.object();
      if (this.at !== envelope.valueEnd) throw new Error("bad envelope span");
    }
    return { root, servers };
  }
  private ws() { while (this.at < this.text.length && /[\u0020\u0009\u000a\u000d]/.test(this.text[this.at] as string)) this.at++; }
  private char(c: string) { if (this.text[this.at] !== c) throw new Error("unexpected JSON token"); this.at++; }
  private value(): { start: number; end: number; object?: ObjectNode } {
    this.ws();
    const start = this.at;
    const c = this.text[this.at];
    let object: ObjectNode | undefined;
    if (c === "{") object = this.object();
    else if (c === "[") this.array();
    else if (c === '"') this.string();
    else if (c === "t") this.literal("true");
    else if (c === "f") this.literal("false");
    else if (c === "n") this.literal("null");
    else this.number();
    return { start, end: this.at, object };
  }
  private object(): ObjectNode {
    this.ws(); const open = this.at; this.char("{"); this.ws();
    const members: Member[] = []; const byKey = new Map<string, Member>();
    if (this.text[this.at] === "}") return { open, close: this.at++, members, byKey };
    for (;;) {
      this.ws(); const keyStart = this.at; const key = this.string();
      if (byKey.has(key)) throw new Error("duplicate object key");
      this.ws(); this.char(":");
      const value = this.value();
      const member = { key, keyStart, valueStart: value.start, valueEnd: value.end };
      members.push(member); byKey.set(key, member);
      this.ws();
      if (this.text[this.at] === "}") return { open, close: this.at++, members, byKey };
      this.char(",");
    }
  }
  private array() {
    this.char("["); this.ws();
    if (this.text[this.at] === "]") { this.at++; return; }
    for (;;) {
      this.value(); this.ws();
      if (this.text[this.at] === "]") { this.at++; return; }
      this.char(",");
    }
  }
  private string(): string {
    const start = this.at; this.char('"');
    for (;;) {
      const c = this.text[this.at];
      if (c === undefined || c === "\n" || c === "\r" || c.charCodeAt(0) < 0x20) throw new Error("bad JSON string");
      if (c === '"') { this.at++; break; }
      if (c === "\\") {
        this.at++; const escape = this.text[this.at++];
        if (!escape || !'"\\/bfnrtu'.includes(escape)) throw new Error("bad JSON escape");
        if (escape === "u") { const hex = this.text.slice(this.at, this.at + 4); if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new Error("bad unicode escape"); this.at += 4; }
      } else this.at++;
    }
    return JSON.parse(this.text.slice(start, this.at)) as string;
  }
  private literal(word: string) { if (this.text.slice(this.at, this.at + word.length) !== word) throw new Error("bad JSON literal"); this.at += word.length; }
  private number() {
    const match = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(this.text.slice(this.at));
    if (!match) throw new Error("bad JSON value");
    this.at += match[0].length;
  }
}

type Snapshot =
  | { path: string; state: "absent" }
  | { path: string; state: "invalid"; error: string }
  | { path: string; state: "regular"; bytes: Buffer; text: string; parsed: Parsed; dev: number; ino: number; mode: number };
const precondition = (message: string): never => { throw new DomainError("failed_precondition", message); };
const aborted = (): never => { throw new DomainError("aborted", "MCP configuration changed while the mutation was being prepared. Retry after refreshing."); };

function snapshot(path: string, mutation: boolean): Snapshot {
  try {
    const st = mutation ? lstatSync(path) : statSync(path);
    if (!st.isFile() || (mutation && st.isSymbolicLink())) return { path, state: "invalid", error: "MCP metadata must be a regular file no larger than 1 MiB." };
    if (st.size > LIMIT) return { path, state: "invalid", error: "MCP metadata exceeds 1 MiB." };
    const bytes = readFileSync(path);
    if (bytes.length > LIMIT) return { path, state: "invalid", error: "MCP metadata exceeds 1 MiB." };
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return { path, state: "invalid", error: "MCP metadata must not contain a BOM." };
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const parsed = new Parser(text).parse();
    return { path, state: "regular", bytes, text, parsed, dev: st.dev, ino: st.ino, mode: st.mode };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { path, state: "absent" };
    return { path, state: "invalid", error: "MCP metadata could not be read as strict JSON with a valid envelope." };
  }
}

function readPair(agentDir: string, mutation: boolean): { primary: Snapshot; dotfile: Snapshot } {
  return { primary: snapshot(join(agentDir, PRIMARY), mutation), dotfile: snapshot(join(agentDir, DOTFILE), mutation) };
}
const names = (snap: Snapshot) => (snap.state === "regular" ? snap.parsed.servers?.members.map((member) => member.key) : undefined) ?? [];

export function scanMcpSources(agentDir: string): { items: McpSourceItem[]; errors: string[] } {
  const pair = readPair(agentDir, false);
  const errors: string[] = [];
  const complete = pair.primary.state !== "invalid" && pair.dotfile.state !== "invalid";
  for (const snap of [pair.primary, pair.dotfile]) if (snap.state === "invalid") errors.push(`${snap.path}: MCP metadata is unavailable or invalid; source completeness is unknown.`);
  const primaryNames = new Set(names(pair.primary));
  const dotNames = new Set(names(pair.dotfile));
  const items: McpSourceItem[] = [];
  for (const [snap, own, other, source] of [[pair.primary, primaryNames, dotNames, "primary"], [pair.dotfile, dotNames, primaryNames, "dotfile"]] as const) {
    for (const member of (snap.state === "regular" ? snap.parsed.servers?.members : undefined) ?? []) {
      const name = member.key;
      items.push({ name, source: snap.path, path: snap.path, mcpSource: !complete ? "unknown" : other.has(name) ? "conflict" : source });
      if (snap.state !== "regular" || snap.text[member.valueStart] !== "{") errors.push(`${snap.path}: an MCP server definition must be an object`);
    }
  }
  return { items, errors };
}

function requireComplete(pair: { primary: Snapshot; dotfile: Snapshot }) {
  if (pair.primary.state === "invalid" || pair.dotfile.state === "invalid") precondition("MCP configuration is unreadable or unsafe to edit. Resolve it manually before retrying.");
}
function same(before: Snapshot, after: Snapshot): boolean {
  if (before.state !== after.state) return false;
  if (before.state === "absent" || before.state === "invalid") return true;
  if (after.state !== "regular") return false;
  return before.dev === after.dev && before.ino === after.ino && before.bytes.equals(after.bytes);
}
function verifyUnchanged(agentDir: string, before: { primary: Snapshot; dotfile: Snapshot }) {
  mcpConfigTestHooks.beforeRename?.();
  const after = readPair(agentDir, true);
  if (!same(before.primary, after.primary) || !same(before.dotfile, after.dotfile)) aborted();
}
const memberJson = (name: string, definition: unknown) => `${JSON.stringify(name)}:${JSON.stringify(definition)}`;

export async function addMcpServer(agentDir: string, input: McpServerDefinition): Promise<string> {
  const normalized = normalizeMcpDefinition(input);
  const definition = storedMcpDefinition(normalized);
  let lock: LockHandle | undefined;
  try {
    mkdirOwnerOnly(agentDir);
    lock = await waitForLock(join(agentDir, ".mcp-json.lock"), 2000);
    if (!lock) throw new DomainError("aborted", "MCP configuration is busy. Retry the add.");
    const before = readPair(agentDir, true);
    if (normalized.name === MCP_BUILTIN_NAME) throw new DomainError("invalid_argument", "The name alinery is reserved for the built-in server.");
    for (const snap of [before.primary, before.dotfile]) {
      if (snap.state === "invalid") precondition("MCP configuration is unreadable or unsafe to edit. Resolve it manually before retrying.");
      if (names(snap).includes(normalized.name)) throw new DomainError("already_exists", `An MCP server named ${normalized.name} already exists.`);
    }
    const target = before.primary;
    let text: string;
    if (target.state === "absent") text = `{\n  "mcpServers": {\n    ${JSON.stringify(normalized.name)}: ${JSON.stringify(definition)}\n  }\n}\n`;
    else {
      if (target.state !== "regular") precondition("MCP configuration is unreadable or unsafe to edit. Resolve it manually before retrying.");
      const parsed = target.parsed;
      const original = target.text;
      const insertion = memberJson(normalized.name, definition);
      if (parsed.servers) {
        const server = parsed.servers;
        text = `${original.slice(0, server.close)}${server.members.length ? "," : ""}${insertion}${original.slice(server.close)}`;
      } else {
        text = `${original.slice(0, parsed.root.close)}${parsed.root.members.length ? "," : ""}"mcpServers":{${insertion}}${original.slice(parsed.root.close)}`;
      }
    }
    // The reader refuses files above LIMIT; refuse the expansion before replacing a readable source.
    if (Buffer.byteLength(text, "utf8") > LIMIT) precondition("The resulting MCP metadata would exceed 1 MiB. No change was made.");
    const mode = target.state === "regular" ? target.mode & 0o777 : 0o600;
    await writeDurableGuarded(target.path, text, mode, () => verifyUnchanged(agentDir, before));
    return normalized.name;
  } catch (error) {
    if (error instanceof DomainError) throw error;
    if (error instanceof DurableCompletionError) throw new DomainError("unconfirmed", "The entry may already exist, but durable completion was not confirmed. Refresh the destination before retrying.");
    throw new DomainError("internal", "The MCP configuration could not be written. No change was made.");
  } finally { lock?.release(); }
}

export async function removeMcpServer(agentDir: string, name: string): Promise<void> {
  if (name === MCP_BUILTIN_NAME) throw new DomainError("invalid_argument", "The built-in alinery server cannot be removed.");
  let lock: LockHandle | undefined;
  try {
    lock = await waitForLock(join(agentDir, ".mcp-json.lock"), 2000);
    if (!lock) throw new DomainError("aborted", "MCP configuration is busy. Retry the removal.");
    const before = readPair(agentDir, true);
    requireComplete(before);
    if (names(before.dotfile).includes(name)) precondition("This MCP server is not exclusively in the primary user file and is read-only here.");
    const primary = before.primary;
    if (primary.state !== "regular") throw new DomainError("not_found", `No primary MCP server named ${name} was found.`);
    const server = primary.parsed.servers;
    const target = server?.byKey.get(name);
    if (!server || !target) throw new DomainError("not_found", `No primary MCP server named ${name} was found.`);
    const index = server.members.indexOf(target);
    const original = primary.text;
    let start: number; let end: number;
    if (server.members.length === 1) { start = target.keyStart; end = target.valueEnd; }
    else if (index === 0) { start = target.keyStart; end = server.members[1]!.keyStart; }
    else { start = server.members[index - 1]!.valueEnd; end = target.valueEnd; }
    const text = `${original.slice(0, start)}${original.slice(end)}`;
    // Ensure the selected spans still form strict JSON before touching the source.
    new Parser(text).parse();
    await writeDurableGuarded(primary.path, text, primary.mode & 0o777, () => verifyUnchanged(agentDir, before));
  } catch (error) {
    if (error instanceof DomainError) throw error;
    if (error instanceof DurableCompletionError) throw new DomainError("unconfirmed", "The entry may already be removed, but durable completion was not confirmed. Refresh the destination before retrying.");
    throw new DomainError("internal", "The MCP configuration could not be written. No change was made.");
  } finally { lock?.release(); }
}
