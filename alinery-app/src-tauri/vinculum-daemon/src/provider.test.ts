import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { inputForHosted, installAlineryProvider, refreshHostedProviders, resolveModel, thinkingForHosted } from "./provider.ts";
import { vinculumAuthContext } from "./runtime.ts";

test("an old alinery grok id is xAI and a real provider prefix is kept", () => {
  expect(resolveModel("/missing.toml", "alinery/grok-4.7")).toEqual({ provider: "xai", modelId: "grok-4.7" });
  expect(resolveModel("/missing.toml", "anthropic/claude-sonnet")).toEqual({ provider: "anthropic", modelId: "claude-sonnet" });
  expect(resolveModel("/missing.toml", "openrouter/anthropic/claude")).toEqual({ provider: "openrouter", modelId: "anthropic/claude" });
});

test("a blank model prefers the hosted catalog", () => {
  const dir = join(tmpdir(), `alinery-resolve-${crypto.randomUUID()}`);
  mkdirSync(join(dir, "instances", "one"), { recursive: true });
  writeFileSync(
    join(dir, "inference.json"),
    JSON.stringify({ token: "t", expires_at: 1, catalog: { base_url: "https://inference.example/v1", models: [{ id: "DeepSeek-V4.1-Flash", name: "DeepSeek", context_window: 1, max_tokens: 1 }] } }),
  );
  const appConfig = join(dir, "instances", "one", "config.toml");
  expect(resolveModel(appConfig, "")).toEqual({ provider: "alinery", modelId: "DeepSeek-V4.1-Flash" });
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
