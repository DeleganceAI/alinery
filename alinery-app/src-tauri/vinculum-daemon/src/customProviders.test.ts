import { expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels } from "@earendil-works/pi-ai/models";
import { OpenAICompletionsCompatSchema, OpenAIResponsesCompatSchema } from "@earendil-works/pi-ai/providers/compat-schema";
import { CUSTOM_ENDPOINT_AGENT_INSTRUCTIONS, CUSTOM_ENDPOINT_REFERENCE, CUSTOM_ENDPOINT_STARTER } from "../../../src/customEndpointExample.ts";
import { checkCustom, openCustomProviders, testCustom } from "./customProviders.ts";

const noop = { setProvider() {}, deleteProvider() {} };

// The block from an OMP models.yml, pasted as is.
const OMP = `phdeepinfra:
    baseUrl: "https://api.deepinfra.com/v1/openai"
    api: openai-completions
    apiKey: sk-test
    authHeader: true
    compat:
      maxTokensField: max_tokens
    models:
      - id: deepseek-ai/DeepSeek-V4-Pro-0813
        contextWindow: 1000000
        maxTokens: 32000
        supportsTools: true
      - id: deepseek-ai/DeepSeek-V4.1-Flash-1017
        contextWindow: 1000000
        maxTokens: 32000
        supportsTools: true
        input: [text, image]
`;

test("an OMP provider block reads with no problem, slashes in model ids included", () => {
  const { providers, problems } = checkCustom(OMP, new Set());
  // The block sets no reasoning, so each model is warned that it gets no thinking levels.
  expect(problems.map((p) => [p.path, p.error])).toEqual([
    ["phdeepinfra.models[0].reasoning", false],
    ["phdeepinfra.models[1].reasoning", false],
  ]);
  expect(providers).toEqual([
    {
      id: "phdeepinfra",
      baseUrl: "https://api.deepinfra.com/v1/openai",
      api: "openai-completions",
      apiKey: "sk-test",
      authHeader: true,
      compat: { maxTokensField: "max_tokens" },
      models: [
        { id: "deepseek-ai/DeepSeek-V4-Pro-0813", contextWindow: 1000000, maxTokens: 32000, supportsTools: true },
        { id: "deepseek-ai/DeepSeek-V4.1-Flash-1017", contextWindow: 1000000, maxTokens: 32000, supportsTools: true, input: ["text", "image"] },
      ],
    },
  ]);
  // A whole pi models.json, JSON included, reads the same way.
  expect(checkCustom(JSON.stringify({ providers: { local: { baseUrl: "http://127.0.0.1:11434/v1", models: [{ id: "llama", contextWindow: 8000, maxTokens: 2000, reasoning: false }] } } }), new Set()).problems).toEqual([
    { path: "local.apiKey", message: "no key: fine for a local server that needs none; a hosted endpoint will refuse the request", error: false },
  ]);
});

test("the editor's reference reads with no problem once its key is filled in, and the starter's only problem is the key", () => {
  expect(checkCustom(CUSTOM_ENDPOINT_REFERENCE.replace("<your key>", "sk-x"), new Set()).problems).toEqual([]);
  expect(checkCustom(CUSTOM_ENDPOINT_STARTER, new Set()).problems).toEqual([{ path: "my-endpoint.apiKey", message: "replace <your key> with your key", error: true }]);
});

test("the agent instructions name every compat key pi reads, and every thinking format", () => {
  const listed = new Set([...CUSTOM_ENDPOINT_AGENT_INSTRUCTIONS.matchAll(/^- (\w+) \(/gm)].map((match) => match[1]));
  const responsesOnly = /only these apply: ([^\n]*)/.exec(CUSTOM_ENDPOINT_AGENT_INSTRUCTIONS)?.[1] ?? "";
  for (const key of Object.keys(OpenAICompletionsCompatSchema.properties)) expect(listed.has(key) ? key : `missing ${key}`).toBe(key);
  for (const key of Object.keys(OpenAIResponsesCompatSchema.properties)) expect(listed.has(key) || responsesOnly.includes(key) ? key : `missing ${key}`).toBe(key);
  const formats = (OpenAICompletionsCompatSchema.properties.thinkingFormat as { anyOf: { const: string }[] }).anyOf.map((option) => option.const);
  for (const format of formats) expect(CUSTOM_ENDPOINT_AGENT_INSTRUCTIONS).toContain(`\`${format}\``);
  expect(CUSTOM_ENDPOINT_AGENT_INSTRUCTIONS).toContain(CUSTOM_ENDPOINT_REFERENCE);
});

test("each problem names its field, errors apart from warnings", () => {
  const text = `openai:
  baseUrl: ftp://x
  apiKey: <key>
  colour: blue
  compat:
    maxTokensField: max_tok
    madeUp: true
  models:
    - id: a b
      maxTokens: 9000
      contextWindow: 4000
      supportsTools: false
`;
  const { problems } = checkCustom(text, new Set(["openai"]));
  const byPath = Object.fromEntries(problems.map((p) => [p.path, [p.error, p.message]]));
  expect(byPath.openai).toEqual([true, "openai is a built-in provider; pick another id"]);
  expect(byPath["openai.baseUrl"]?.[0]).toBe(true);
  expect(byPath["openai.apiKey"]).toEqual([true, "replace <key> with your key"]);
  expect(byPath["openai.colour"]?.[0]).toBe(false);
  expect(byPath["openai.compat.maxTokensField"]).toEqual([true, "must be one of max_completion_tokens, max_tokens"]);
  expect(byPath["openai.compat.madeUp"]?.[0]).toBe(false);
  expect(byPath["openai.models[0].id"]).toEqual([true, "cannot contain spaces"]);
  expect(byPath["openai.models[0].maxTokens"]).toEqual([true, "is larger than contextWindow"]);
  expect(byPath["openai.models[0].supportsTools"]?.[0]).toBe(true);
  expect(checkCustom("a:\n  b: [1, 2\n", new Set()).problems[0]).toMatchObject({ path: "", error: true });
});

test("<saved> keeps the stored key, renaming drops the old id, and two daemons saving different providers keep both", () => {
  const path = join(mkdtempSync(join(tmpdir(), "alinery-custom-")), "custom-providers.json");
  const first = openCustomProviders(path);
  const second = openCustomProviders(path);
  first.save("a:\n  baseUrl: http://127.0.0.1:1/v1\n  apiKey: k-a\n  models: [m]\n", new Set(), noop);
  second.save("b:\n  baseUrl: http://127.0.0.1:2/v1\n  models: [m]\n", new Set(), noop);
  expect(openCustomProviders(path).list().map((row) => row.id).sort()).toEqual(["a", "b"]);
  const shown = openCustomProviders(path).publicList().find((row) => row.id === "a")!;
  expect(shown.config).not.toContain("k-a");
  first.save(shown.config.replace("a:", "c:").replace("<saved>", "k-c"), new Set(), noop, "a");
  first.save(first.publicList().find((row) => row.id === "c")!.config, new Set(), noop);
  expect(openCustomProviders(path).list().map((row) => [row.id, row.apiKey]).sort()).toEqual([["b", undefined], ["c", "k-c"]]);
  expect(() => first.save("d:\n  baseUrl: http://x/v1\n  apiKey: <saved>\n  models: [m]\n", new Set(), noop)).toThrow("no key is saved for d");
});

test("a reader instance that never saved reconciles another writer's save, edit and remove from the shared file", async () => {
  const path = join(mkdtempSync(join(tmpdir(), "alinery-custom-")), "custom-providers.json");
  const writer = openCustomProviders(path);
  const reader = openCustomProviders(path); // neither saves nor removes; before the fix it served its startup snapshot forever
  const registry = createModels();
  reader.register(registry);

  writer.save("a:\n  baseUrl: http://127.0.0.1:1/v1\n  apiKey: k-a\n  models: [m1, m2]\n", new Set(), noop);
  reader.refresh(registry);
  expect(registry.getModels("a").map((m) => m.id)).toEqual(["m1", "m2"]);
  expect((await registry.getAvailable()).some((m) => m.provider === "a")).toBe(true);

  // An edit replaces the registration: a changed model set never accumulates.
  writer.save("a:\n  baseUrl: http://127.0.0.1:1/v1\n  apiKey: k-a\n  models: [m2, m3]\n", new Set(), noop);
  reader.refresh(registry);
  expect(registry.getModels("a").map((m) => m.id)).toEqual(["m2", "m3"]);
  expect(registry.getProviders().map((p) => p.id)).toEqual(["a"]);

  // A second provider, then its removal by the writer, leaves the reader's registry too.
  writer.save("b:\n  baseUrl: http://127.0.0.1:2/v1\n  apiKey: k-b\n  models: [n]\n", new Set(), noop);
  reader.refresh(registry);
  expect(registry.getProviders().map((p) => p.id).sort()).toEqual(["a", "b"]);
  writer.remove("b", noop);
  reader.refresh(registry);
  expect(registry.getProviders().map((p) => p.id)).toEqual(["a"]);
  expect([...new Set((await registry.getAvailable()).map((m) => m.provider))]).toEqual(["a"]); // one entry per model

  // The reader's served lists agree with its registry.
  expect(reader.list().map((row) => row.id)).toEqual(["a"]);
  expect(reader.publicList().map((row) => row.id)).toEqual(["a"]);
});

test("a refresh adopts only a parsed file: unreadable or missing keeps the last rows, a parsed empty array clears", () => {
  const path = join(mkdtempSync(join(tmpdir(), "alinery-custom-")), "custom-providers.json");
  const store = openCustomProviders(path);
  const calls: string[] = [];
  const registry = {
    setProvider(p: { id: string }) {
      calls.push(`set:${p.id}`);
    },
    deleteProvider(id: string) {
      calls.push(`delete:${id}`);
    },
  };
  store.save("a:\n  baseUrl: http://127.0.0.1:1/v1\n  apiKey: k\n  models: [m]\n", new Set(), registry);
  writeFileSync(path, "{not json");
  store.refresh(registry);
  expect(store.list().map((row) => row.id)).toEqual(["a"]);
  rmSync(path);
  store.refresh(registry);
  expect(store.list().map((row) => row.id)).toEqual(["a"]);
  writeFileSync(path, "[]");
  store.refresh(registry);
  expect(store.list()).toEqual([]);
  expect(calls).toEqual(["set:a", "delete:a"]);
});

test("a file of older rows, model ids as plain strings, still loads", () => {
  const path = join(mkdtempSync(join(tmpdir(), "alinery-custom-")), "custom-providers.json");
  writeFileSync(path, JSON.stringify([{ id: "local", name: "Local", baseUrl: "http://127.0.0.1:11434/v1", apiKey: "k", models: ["llama"] }]));
  expect(openCustomProviders(path).publicList()).toMatchObject([{ id: "local", name: "Local", hasKey: true, models: ["llama"] }]);
});

test("the live test checks model ids against GET /v1/models, sends the key, and does not post a completion", async () => {
  const seen: Array<{ method: string; path: string; auth: string | null; body: string; title: string | null }> = [];
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const body = await request.text();
      seen.push({ method: request.method, path: url.pathname, auth: request.headers.get("authorization"), body, title: request.headers.get("x-title") });
      if (request.method !== "GET" || !url.pathname.endsWith("/models")) return new Response("unexpected", { status: 500 });
      return Response.json({ object: "list", data: [{ id: "org/good", object: "model", owned_by: "test" }, { id: "other", object: "model" }] });
    },
  });
  try {
    const root = `http://127.0.0.1:${server.port}`;
    const text = `local:\n  baseUrl: ${root}/v1\n  apiKey: k-live\n  headers:\n    X-Title: Alinery\n  compat:\n    maxTokensField: max_tokens\n  models: [org/good, missing]\n`;
    const results = await testCustom(checkCustom(text, new Set()).providers, 10_000);
    expect(results.map((r) => [r.model, r.ok])).toEqual([["org/good", true], ["missing", false]]);
    expect(results[1]?.detail).toContain("not in the endpoint's model list");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: "GET", path: "/v1/models", auth: "Bearer k-live", body: "", title: "Alinery" });

    // A blank key still reaches the endpoint. pi will not call with no key at all, so the header is Bearer none.
    const keyless = `local:\n  baseUrl: ${root}/v1\n  apiKey: ""\n  models: [org/good]\n`;
    expect((await testCustom(checkCustom(keyless, new Set()).providers, 10_000)).map((r) => r.ok)).toEqual([true]);
    expect(seen[1]).toMatchObject({ method: "GET", path: "/v1/models", auth: "Bearer none", body: "" });

    // A root that already has a path keeps it. /v1 is not appended again, and openai-responses uses the same list URL.
    const rooted = `local:\n  baseUrl: ${root}/v1/openai\n  api: openai-responses\n  apiKey: k-live\n  models: [org/good]\n`;
    expect((await testCustom(checkCustom(rooted, new Set()).providers, 10_000)).map((r) => r.ok)).toEqual([true]);
    expect(seen[2]?.path).toBe("/v1/openai/models");

    const both = `one:\n  baseUrl: ${root}/v1\n  apiKey: k-one\n  models: [org/good]\ntwo:\n  baseUrl: ${root}/v1\n  apiKey: k-two\n  models: [missing]\n`;
    const paired = await testCustom(checkCustom(both, new Set()).providers, 10_000);
    expect(paired.map((r) => [r.provider, r.model, r.ok])).toEqual([["one", "org/good", true], ["two", "missing", false]]);
    expect(seen.slice(3).map((row) => row.auth).sort()).toEqual(["Bearer k-one", "Bearer k-two"]);
    expect(seen.every((row) => row.method === "GET" && row.body === "" && row.path.endsWith("/models") && !row.path.includes("/v1/v1"))).toBe(true);
  } finally {
    server.stop(true);
  }
});

test("authHeader true forces the bearer over a configured Authorization, and false does not drop the key", async () => {
  const seen: Array<string | null> = [];
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      seen.push(request.headers.get("authorization"));
      return Response.json({ data: [{ id: "m" }] });
    },
  });
  try {
    const base = `http://127.0.0.1:${server.port}/v1`;
    const forced = `p:\n  baseUrl: ${base}\n  apiKey: k-live\n  authHeader: true\n  headers:\n    Authorization: Token other\n  models: [m]\n`;
    expect((await testCustom(checkCustom(forced, new Set()).providers, 5_000))[0]?.ok).toBe(true);
    const kept = `p:\n  baseUrl: ${base}\n  apiKey: k-live\n  authHeader: false\n  headers:\n    Authorization: Token other\n  models: [m]\n`;
    expect((await testCustom(checkCustom(kept, new Set()).providers, 5_000))[0]?.ok).toBe(true);
    const plain = `p:\n  baseUrl: ${base}\n  apiKey: k-live\n  authHeader: false\n  models: [m]\n`;
    expect((await testCustom(checkCustom(plain, new Set()).providers, 5_000))[0]?.ok).toBe(true);
    expect(seen).toEqual(["Bearer k-live", "Token other", "Bearer k-live"]);
  } finally {
    server.stop(true);
  }
});

test("a failed model-list request or a body that is not a list fails every model of that provider", async () => {
  const seen: string[] = [];
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      seen.push(new URL(request.url).pathname);
      const shape = request.headers.get("x-shape");
      if (shape === "bad") return Response.json({ data: ["m"] });
      if (shape === "denied") return Response.json({ error: { message: "bad key" } }, { status: 401 });
      return Response.json({ data: [{ id: "m" }] });
    },
  });
  try {
    const base = `http://127.0.0.1:${server.port}/v1`;
    const denied = `p:\n  baseUrl: ${base}\n  apiKey: k\n  headers:\n    X-Shape: denied\n  models: [m, n]\n`;
    const refused = await testCustom(checkCustom(denied, new Set()).providers, 5_000);
    expect(refused.map((r) => [r.model, r.ok])).toEqual([["m", false], ["n", false]]);
    expect(refused[0]?.detail).toContain("bad key");
    const malformed = `p:\n  baseUrl: ${base}\n  apiKey: k\n  headers:\n    X-Shape: bad\n  models: [m, n]\n`;
    const unreadable = await testCustom(checkCustom(malformed, new Set()).providers, 5_000);
    expect(unreadable.map((r) => r.ok)).toEqual([false, false]);
    expect(unreadable[0]?.detail).toBe("the endpoint did not return a model list");
    expect(seen).toEqual(["/v1/models", "/v1/models"]);
  } finally {
    server.stop(true);
  }
});

test("the model list request stops at the timeout", async () => {
  const server = Bun.serve({ port: 0, fetch: () => new Promise(() => {}) });
  try {
    const started = Date.now();
    const results = await testCustom([{ id: "slow", baseUrl: `http://127.0.0.1:${server.port}/v1`, models: [{ id: "m" }] }], 200);
    expect(results.map((r) => [r.model, r.ok])).toEqual([["m", false]]);
    expect(Date.now() - started).toBeLessThan(5_000);
  } finally {
    server.stop(true);
  }
});
