import { describe, expect, it } from "vitest";
import { initialMcpDraft, isMcpDraftDirty, type McpDraft, mcpConnectionFingerprint, toMcpServerDefinition, validateMcpDraft, validMcpDraft } from "./mcpDraft";

const draft = (): McpDraft => ({
  ...initialMcpDraft("/repo"),
  name: " demo ",
  command: " cmd ",
  cwd: "",
  args: [{ id: 1, value: "" }],
  env: [{ id: 2, key: "KEY", value: " literal " }],
});

describe("MCP drafts", () => {
  it("emits exact literal stdio and HTTP definitions and retains inactive fields", () => {
    const value = draft();
    expect(toMcpServerDefinition(value)).toEqual({ name: "demo", enabled: true, transport: "stdio", command: " cmd ", args: [""], env: { KEY: " literal " } });
    const http = { ...value, name: "web", transport: "http" as const, enabled: false, url: " url ", headers: [{ id: 3, key: "Authorization", value: "secret" }] };
    expect(toMcpServerDefinition(http)).toEqual({ name: "web", enabled: false, transport: "http", url: " url ", headers: { Authorization: "secret" } });
    expect(http.command).toBe(" cmd ");
    expect(http.env[0]?.value).toBe(" literal ");
    expect(toMcpServerDefinition({ ...value, cwd: "relative dir" })).toHaveProperty("cwd", "relative dir");
  });
  it("validates canonical names, all-source save collisions, required fields and exact map keys", () => {
    expect(validateMcpDraft(draft(), ["demo", "alinery"], true).name).toContain("exists");
    expect(validateMcpDraft(draft(), ["demo"], false).name).toBeUndefined();
    expect(validateMcpDraft({ ...draft(), name: "alinery" }).name).toContain("reserved");
    expect(validateMcpDraft({ ...draft(), command: " " }).command).toBeUndefined();
    expect(validateMcpDraft({ ...draft(), command: "" }).command).toBeDefined();
    expect(
      validateMcpDraft({
        ...draft(),
        env: [
          { id: 1, key: " ", value: "" },
          { id: 2, key: "A", value: "" },
          { id: 3, key: "A", value: "" },
        ],
      }).env?.[3],
    ).toContain("unique");
    expect(validMcpDraft(validateMcpDraft(draft(), [], true))).toBe(true);
  });
  it("validates only active map rows while retaining inactive invalid rows", () => {
    const invalidEnv = [
      { id: 1, key: " ", value: "blank" },
      { id: 2, key: "A", value: "first" },
      { id: 3, key: "A", value: "duplicate" },
    ];
    const invalidHeaders = [
      { id: 4, key: " ", value: "blank" },
      { id: 5, key: "X", value: "first" },
      { id: 6, key: "X", value: "duplicate" },
    ];
    const stdioValue = { ...draft(), env: invalidEnv, headers: invalidHeaders };
    expect(validateMcpDraft(stdioValue).headers).toBeUndefined();
    expect(validMcpDraft(validateMcpDraft(stdioValue, [], false))).toBe(false);
    const http = { ...stdioValue, transport: "http" as const, url: "http://localhost" };
    expect(validateMcpDraft(http).env).toBeUndefined();
    expect(validMcpDraft(validateMcpDraft(http))).toBe(false);
    expect(validMcpDraft(validateMcpDraft({ ...http, headers: [] }))).toBe(true);
    expect(toMcpServerDefinition({ ...http, headers: [] })).toEqual({ name: "demo", enabled: true, transport: "http", url: "http://localhost", headers: {} });
    expect(validateMcpDraft({ ...http, env: [] }).headers).toBeDefined();
    expect(validateMcpDraft({ ...http, transport: "stdio", headers: [], env: invalidEnv }).env).toBeDefined();
  });
  it("fingerprints active connection fields and destination but not name or Enabled", () => {
    const value = draft();
    const base = mcpConnectionFingerprint(value);
    expect(mcpConnectionFingerprint({ ...value, name: "other", enabled: false })).toBe(base);
    for (const changed of [
      { ...value, repository: "/other" },
      { ...value, command: "next" },
      { ...value, args: [{ id: 1, value: "x" }] },
      { ...value, cwd: "sub" },
      { ...value, env: [{ id: 2, key: "KEY", value: "next" }] },
    ])
      expect(mcpConnectionFingerprint(changed)).not.toBe(base);
    expect(mcpConnectionFingerprint({ ...value, transport: "http", url: "x" })).not.toBe(base);
  });
  it("tracks dirty destination, active and retained inactive fields from an initial draft", () => {
    const value = draft();
    expect(isMcpDraftDirty(initialMcpDraft("/repo"), "/repo")).toBe(false);
    expect(isMcpDraftDirty({ ...initialMcpDraft("/repo"), repository: "/other" }, "/repo")).toBe(true);
    expect(isMcpDraftDirty({ ...initialMcpDraft("/repo"), transport: "http", url: "inactive-before" }, "/repo")).toBe(true);
    expect(value.name).toBe(" demo ");
  });
});
