import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import type { Api, Model } from "@earendil-works/pi-ai";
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
    for (const [provider, family] of [["openai", /^gpt-/], ["google", /^gemini-/], ["anthropic", /^claude-/]] as const) {
      await credentials.modify(provider, async () => ({ type: "api_key", key: "only-this-one" }));
      const only = await resolveModel(runtime.models, "");
      expect(only?.provider).toBe(provider);
      expect(only?.modelId).toMatch(family);
      expect(runtime.models.getModel(provider, only?.modelId ?? "")?.contextWindow).toBeGreaterThanOrEqual(200_000);
      await credentials.delete(provider);
    }
    process.env.XAI_API_KEY = "grok-connected";
    expect((await resolveModel(runtime.models, ""))?.provider).toBe("xai");
    await credentials.modify("anthropic", async () => ({ type: "api_key", key: "claude-too" }));
    expect((await resolveModel(runtime.models, ""))?.provider).toBe("xai");
    const catalog = { base_url: "https://inference.example/v1", models: [{ id: "Small", name: "Small 1", context_window: 1, max_tokens: 1 }] };
    writeFileSync(join(dir, "inference.json"), JSON.stringify({ token: "t", expires_at: 1, catalog }));
    expect(await resolveModel(runtime.models, "")).toEqual({ provider: "alinery", modelId: "Small" });
  } finally {
    if (previous === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = previous;
  }
});

// Reads Pi's real lists, so an upgrade that breaks the rule for any provider fails here.
test("every built-in provider's default thinks, has room, and is not a premium, preview or batch model", async () => {
  const { models } = openProviderRuntime(join(tmpdir(), `alinery-builtin-${crypto.randomUUID()}`, "app.toml"));
  const poor: string[] = [];
  for (const { id } of models.getProviders()) {
    const listed = models.getModels(id);
    if (listed.length === 0) continue;
    const resolved = await resolveModel({ getAvailable: async () => listed }, "");
    const model = models.getModel(id, resolved?.modelId ?? "");
    if (!model?.reasoning || model.contextWindow < 100_000 || model.cost.output > 25 || /preview|batch/i.test(model.id)) poor.push(`${id}/${model?.id}`);
  }
  expect(poor).toEqual([]);
});

test("the default is the newest generation, then its strongest, and a list somebody ordered keeps its first", async () => {
  const model = (provider: string, name: string, output: number, more: Partial<Model<Api>> = {}) =>
    ({ id: name, name, provider, reasoning: true, contextWindow: 200_000, cost: { input: 0, output, cacheRead: 0, cacheWrite: 0 }, ...more }) as Model<Api>;
  const list = (provider: string) => [
    model(provider, "GPT-4", 60, { reasoning: false, contextWindow: 8_192 }),
    model(provider, "GPT-5.9 Sol", 20),
    model(provider, "GPT-5.10 Luna", 1),
    model(provider, "GPT-5.10 Sol", 10),
    model(provider, "GPT-5.10 Sol Fast", 20),
    model(provider, "GPT-5.10 Pro", 180),
    model(provider, "GPT-7 Preview", 10),
    model(provider, "GPT-8 Realtime", 10, { contextWindow: 32_000 }),
    model(provider, "GPT OSS 120B", 1),
  ];
  const pick = async (...available: Model<Api>[]) => (await resolveModel({ getAvailable: async () => available }, ""))?.modelId;
  expect(await pick(...list("openai"))).toBe("GPT-5.10 Sol");
  expect(await pick(model("google", "Gemini 4", 10), ...list("openai"))).toBe("Gemini 4"); // the first provider, not the highest number
  expect(await pick(model("google", "Gemma 5", 0), model("google", "Gemini 4", 10))).toBe("Gemini 4"); // a free family has its own numbers
  expect(await pick(model("openai", "GPT-4", 60, { reasoning: false }))).toBe("GPT-4"); // nothing better is still a model
  expect(await pick(...list("my-endpoint"))).toBe("GPT-4");
  expect(await pick(...list("alinery:team-1"))).toBe("GPT-4");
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

test("a hosted model the catalog says nothing about falls back to the known DeepInfra vision models", () => {
  // The live catalog has been omitting `input` entirely; these are the vision-tagged ones.
  for (const id of ["DeepSeek-V4.1-Flash", "Kimi-K3", "Kimi-K3.1-Pro", "Qwen3.8-27B", "gemma-4-31B-it", "GLM-5.3-Flash", "MiMo-V2.6-Pro", "Inkling-2-Mini", "Inkling-2-Small"]) {
    expect(inputForHosted(undefined, id)).toEqual(["text", "image"]);
    expect(inputForHosted(undefined, id.toLowerCase())).toEqual(["text", "image"]);
  }
  expect(inputForHosted(undefined, "GLM-5.3")).toEqual(["text"]);
  expect(inputForHosted(undefined, "DeepSeek-V4-Pro-0813")).toEqual(["text"]);
  expect(inputForHosted(undefined, "NVIDIA-Nemotron-3-Ultra-550B-A55B")).toEqual(["text"]);
  expect(inputForHosted(undefined)).toEqual(["text"]);
  // An explicit catalog value always wins over the fallback.
  expect(inputForHosted(["text"], "Inkling-2-Mini")).toEqual(["text"]);
  expect(inputForHosted(["text", "image"], "GLM-5.3")).toEqual(["text", "image"]);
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
