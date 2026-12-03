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

test("the live test sends a request through pi with the key, the max-tokens field and a tool, and reports a refusal", async () => {
  const seen: Array<{ auth: string | null; body: Record<string, unknown> }> = [];
  const server = Bun.serve({
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as Record<string, unknown>;
      seen.push({ auth: request.headers.get("authorization"), body });
      if (body.model === "missing") return Response.json({ error: { message: "model not found" } }, { status: 404 });
      const chunk = { id: "x", object: "chat.completion.chunk", created: 0, model: body.model, choices: [{ index: 0, delta: { role: "assistant", content: "OK" }, finish_reason: "stop" }] };
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
    },
  });
  try {
    const text = `local:\n  baseUrl: http://127.0.0.1:${server.port}/v1\n  apiKey: k-live\n  compat:\n    maxTokensField: max_tokens\n  models: [org/good, missing]\n`;
    const results = await testCustom(checkCustom(text, new Set()).providers, 10_000);
    expect(results.map((r) => [r.model, r.ok])).toEqual([["org/good", true], ["missing", false]]);
    expect(results[1]?.detail).toContain("model not found");
    expect(seen[0]?.auth).toBe("Bearer k-live");
    expect(seen[0]?.body.max_tokens).toBe(64);
    expect((seen[0]?.body.tools as unknown[]).length).toBe(1);
    // A blank key still reaches the endpoint: pi sends nothing at all without one.
    const keyless = `local:\n  baseUrl: http://127.0.0.1:${server.port}/v1\n  apiKey: ""\n  models: [org/good]\n`;
    expect((await testCustom(checkCustom(keyless, new Set()).providers, 10_000)).map((r) => r.ok)).toEqual([true]);
  } finally {
    server.stop(true);
  }
});
