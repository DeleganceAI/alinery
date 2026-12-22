import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { inputForHosted, installAlineryProvider, refreshHostedProviders, resolveModel, thinkingForHosted } from "./provider.ts";
import { credentialPath, openCredentialStore } from "./credentials.ts";
import { openProviderRuntime, vinculumAuthContext } from "./runtime.ts";

test("an old alinery grok id is xAI and a real provider prefix is kept", async () => {
  const models = { getAvailable: async () => { throw new Error("explicit choices must not be replaced"); } };
  expect(await resolveModel(models, "alinery/grok-4.7")).toEqual({ provider: "xai", modelId: "grok-4.7" });
  expect(await resolveModel(models, "anthropic/claude-sonnet")).toEqual({ provider: "anthropic", modelId: "claude-sonnet" });
  expect(await resolveModel(models, "openrouter/anthropic/claude")).toEqual({ provider: "openrouter", modelId: "anthropic/claude" });
});

test("a blank model prefers authenticated hosted models", async () => {
  const dir = join(tmpdir(), `alinery-resolve-${crypto.randomUUID()}`);
  mkdirSync(join(dir, "instances", "one"), { recursive: true });
  writeFileSync(
    join(dir, "inference.json"),
    JSON.stringify({ token: "t", expires_at: 1, catalog: { base_url: "https://inference.example/v1", models: [{ id: "DeepSeek-V4.1-Flash", name: "DeepSeek", context_window: 1, max_tokens: 1 }] } }),
  );
  const appConfig = join(dir, "instances", "one", "config.toml");
  expect(await resolveModel(openProviderRuntime(appConfig).models, "")).toEqual({ provider: "alinery", modelId: "DeepSeek-V4.1-Flash" });
});

test("a blank model only uses connected providers, including after credentials change", async () => {
  const dir = join(tmpdir(), `alinery-default-${crypto.randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  const appConfig = join(dir, "app.toml");
  const credentials = openCredentialStore(credentialPath(appConfig));
  const runtime = openProviderRuntime(appConfig);
  const previous = process.env.XAI_API_KEY;
  delete process.env.XAI_API_KEY;
  try {
    expect(await resolveModel(runtime.models, "")).toBeNull();
    await credentials.modify("anthropic", async () => ({ type: "api_key", key: "claude-only" }));
    const resolved = await resolveModel(runtime.models, "  ");
    expect(resolved?.provider).toBe("anthropic");
    expect((await runtime.catalog()).models).toContainEqual({ provider: resolved?.provider, id: resolved?.modelId });
    await credentials.delete("anthropic");
    expect(await resolveModel(runtime.models, "")).toBeNull();
    await credentials.modify("anthropic", async () => ({ type: "oauth", access: "claude-access", refresh: "claude-refresh", expires: Date.now() + 60_000 }));
    expect((await resolveModel(runtime.models, ""))?.provider).toBe("anthropic");
    await credentials.delete("anthropic");
    process.env.XAI_API_KEY = "grok-connected";
    expect((await resolveModel(runtime.models, ""))?.provider).toBe("xai");
    await credentials.modify("anthropic", async () => ({ type: "api_key", key: "claude-too" }));
    expect((await resolveModel(runtime.models, ""))?.provider).toBe("xai");
  } finally {
    if (previous === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = previous;
  }
});

test("a hosted catalog without a token cannot become the default", async () => {
  const dir = join(tmpdir(), `alinery-no-token-${crypto.randomUUID()}`);
  mkdirSync(dir, { recursive: true });
  const appConfig = join(dir, "app.toml");
  writeFileSync(join(dir, "inference.json"), JSON.stringify({ token: "", catalog: { models: [{ id: "DeepSeek-V4.1-Flash" }] } }));
  await openCredentialStore(credentialPath(appConfig)).modify("anthropic", async () => ({ type: "api_key", key: "claude-only" }));
  expect((await resolveModel(openProviderRuntime(appConfig).models, ""))?.provider).not.toBe("alinery");
});

test("hosted thinking becomes the Pi map, and a model without it does not think", () => {
  const flash = {
    off: "none",
    minimal: null,
    low: "low",
    medium: null,
    high: "high",
    xhigh: null,
    max: "max",
  };
  expect(thinkingForHosted({ reasoning: true, levels: flash })).toEqual({ reasoning: true, thinkingLevelMap: flash });
  expect(thinkingForHosted({ reasoning: true, levels: { off: "  ", high: "high" } }).thinkingLevelMap).toMatchObject({ off: null, high: "high", low: null });
  expect(thinkingForHosted(undefined)).toEqual({ reasoning: false });
  expect(thinkingForHosted({ reasoning: false, levels: flash })).toEqual({ reasoning: false });
});

test("provider auth cannot see a shell key", async () => {
  const previous = process.env.ANTHROPIC_API_KEY;
  const previousGrok = process.env.XAI_API_KEY;
  process.env.ANTHROPIC_API_KEY = "from-the-shell";
  process.env.XAI_API_KEY = "injected";
  try {
    const auth = vinculumAuthContext();
    expect(await auth.env("ANTHROPIC_API_KEY")).toBeUndefined();
    expect(await auth.env("XAI_API_KEY")).toBe("injected");
  } finally {
    if (previous === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = previous;
    if (previousGrok === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = previousGrok;
  }
});

test("a hosted model reads images only when the catalog says so", () => {
  expect(inputForHosted(["text", "image"])).toEqual(["text", "image"]);
  expect(inputForHosted(undefined)).toEqual(["text"]);
  expect(inputForHosted(["text"])).toEqual(["text"]);
  expect(inputForHosted("image")).toEqual(["text"]);
});

test("a team's models appear once its key lands, without a daemon restart", () => {
  const dir = join(tmpdir(), `alinery-pots-${crypto.randomUUID()}`);
  mkdirSync(join(dir, "instances", "one"), { recursive: true });
  const catalog = { base_url: "https://inference.example/v1", models: [{ id: "DeepSeek-V4.1-Flash", name: "DeepSeek", context_window: 1, max_tokens: 1 }] };
  const inference = join(dir, "inference.json");
  writeFileSync(inference, JSON.stringify({ token: "", expires_at: 1, catalog }));
  const registered = new Set<string>();
  installAlineryProvider({ setProvider: (provider) => void registered.add(provider.id) }, join(dir, "instances", "one", "config.toml"));
  expect([...registered]).toEqual(["alinery"]);
  writeFileSync(inference, JSON.stringify({ token: "", expires_at: 1, catalog, pots: { "team-1": { token: "inf_team", expires_at: 2 } } }));
  refreshHostedProviders();
  expect(registered.has("alinery:team-1")).toBe(true);
});
