import { describe, expect, it } from "bun:test";
import { mcpConnectionFromRecord, mcpProbeSpec, normalizeMcpDefinition, storedMcpDefinition, type McpServerDefinition } from "./mcpDefinition.ts";

const stdio = (extra: Partial<McpServerDefinition> = {}): McpServerDefinition => ({ name: " demo ", enabled: true, transport: "stdio", command: " cmd ", args: ["", "b"], cwd: "", env: { TOKEN: " literal " }, ...extra });

describe("canonical MCP definitions", () => {
  it("trims only names and preserves literal connection values", () => {
    expect(normalizeMcpDefinition(stdio())).toEqual({ name: "demo", enabled: true, transport: "stdio", command: " cmd ", args: ["", "b"], cwd: "", env: { TOKEN: " literal " } });
    expect(storedMcpDefinition(stdio())).toEqual({ command: " cmd ", args: ["", "b"], env: { TOKEN: " literal " } });
    expect(storedMcpDefinition(stdio({ enabled: false, cwd: "sub dir" }))).toEqual({ command: " cmd ", args: ["", "b"], cwd: "sub dir", env: { TOKEN: " literal " }, enabled: false });
    expect(storedMcpDefinition({ name: "web", enabled: false, transport: "http", url: " https://host/x ", headers: { Authorization: "secret" } })).toEqual({ url: " https://host/x ", headers: { Authorization: "secret" }, enabled: false });
  });
  it("round-trips literal __proto__ environment and header entries as own properties", () => {
    const env = Object.fromEntries([["__proto__", "environment"], ["ordinary", "kept"]]);
    const normalized = normalizeMcpDefinition(stdio({ env }));
    expect(normalized.transport === "stdio" && normalized.env["__proto__"]).toBe("environment");
    const stored = storedMcpDefinition(stdio({ env }));
    expect("env" in stored && Object.hasOwn(stored.env, "__proto__")).toBe(true);
    expect("env" in stored && stored.env.ordinary).toBe("kept");
    const headers = Object.fromEntries([["__proto__", "header"]]);
    const http = storedMcpDefinition({ name: "web", enabled: true, transport: "http", url: "http://localhost", headers });
    expect("headers" in http && http.headers["__proto__"]).toBe("header");
  });
  it("rejects blank, reserved, incomplete and malformed fields with fixed messages", () => {
    for (const draft of [stdio({ name: " " }), stdio({ name: "alinery" }), stdio({ command: "" }), stdio({ env: { " ": "x" } }), { name: "x", enabled: true, transport: "http", url: "", headers: {} } as McpServerDefinition]) {
      expect(() => normalizeMcpDefinition(draft)).toThrow();
    }
    expect(() => normalizeMcpDefinition(stdio({ name: "secret" }))).not.toThrow("secret");
  });
  it("adapts persisted records with HTTP precedence and repository cwd rules", () => {
    expect(mcpConnectionFromRecord({ url: "http://x", command: "ignored", headers: { a: 1, b: "2" } }, "/repo")).toEqual({ kind: "http", url: "http://x", headers: { b: "2" } });
    expect(mcpConnectionFromRecord({ command: "x", args: ["a", 2], env: { A: "b", N: 2 } }, "/repo")).toEqual({ kind: "stdio", command: "x", args: ["a"], cwd: "/repo", env: { A: "b" } });
    expect(mcpConnectionFromRecord({ command: "x", cwd: "child" }, "/repo")).toMatchObject({ cwd: "/repo/child" });
    expect(mcpConnectionFromRecord({ command: "x", cwd: "/tmp" }, "/repo")).toMatchObject({ cwd: "/tmp" });
    expect(mcpConnectionFromRecord({}, "/repo")).toBeNull();
    expect(mcpProbeSpec(stdio({ cwd: "child" }), "/repo")).toMatchObject({ cwd: "/repo/child" });
  });
});
