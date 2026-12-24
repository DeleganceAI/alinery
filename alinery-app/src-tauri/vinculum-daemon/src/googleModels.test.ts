// Regression coverage for the pi-ai Gemini 4 backport. No real key or paid API request is used.
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type, type Context } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { credentialPath, openCredentialStore } from "./credentials.ts";
import { openProviderRuntime } from "./runtime.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function runtime() {
  const dir = mkdtempSync(join(tmpdir(), "alinery-google-models-"));
  dirs.push(dir);
  const config = join(dir, "app.toml");
  return { ...openProviderRuntime(config), credentials: openCredentialStore(credentialPath(config)) };
}

const googleIds = ["gemini-4-carbon", "gemini-4-hydrogen", "gemini-4-neon", "gemini-helium"];
const vertexIds = googleIds.filter((id) => id !== "gemini-helium");

test("current Gemini models resolve in the real registry and only appear for a connected provider", async () => {
  const { models, catalog, credentials } = runtime();
  expect((await catalog()).models.filter((model) => model.provider === "google")).toEqual([]);
  for (const [provider, ids] of [
    ["google", googleIds],
    ["google-vertex", vertexIds],
  ] as const) {
    for (const id of ids) {
      const model = models.getModel(provider, id);
      expect(model).toMatchObject({
        id,
        provider,
        api: provider === "google" ? "google-generative-ai" : "google-vertex",
        reasoning: true,
        input: ["text", "image"],
        contextWindow: 1_048_576,
      });
      expect(model?.cost.output).toBeGreaterThan(0);
      expect(models.getModels(provider).filter((row) => row.id === id)).toHaveLength(1);
    }
    await credentials.modify(provider, async () => ({ type: "api_key", key: "offline-test-key" }));
    for (const id of ids) expect((await catalog()).models).toContainEqual({ provider, id });
    await credentials.delete(provider);
    expect((await catalog()).models.filter((model) => model.provider === provider)).toEqual([]);
  }
  expect(models.getModel("google", "gemini-4-neon")).toMatchObject({
    maxTokens: 65_536,
    cost: { input: 3, output: 15, cacheRead: 0.15 },
    thinkingLevelMap: { low: "low", medium: "medium", high: "high", xhigh: "xhigh", off: null },
  });
});

test("Gemini 4 sends supported thinking levels through the real SDK, including XHIGH and Helium", async () => {
  const { models, credentials } = runtime();
  await credentials.modify("google", async () => ({ type: "api_key", key: "offline-test-key" }));
  await credentials.modify("google-vertex", async () => ({ type: "api_key", key: "offline-test-key" }));
  const seen: Array<{ path: string; body: { generationConfig: { thinkingConfig: { thinkingLevel?: string; thinkingBudget?: number }; maxOutputTokens: number } } }> = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      seen.push({ path: new URL(request.url).pathname, body: await request.json() });
      const chunk = { candidates: [{ content: { role: "model", parts: [{ text: "ok" }] }, finishReason: "STOP" }] };
      return new Response(`data: ${JSON.stringify(chunk)}\n\n`, { headers: { "content-type": "text/event-stream" } });
    },
  });
  try {
    for (const [provider, ids] of [
      ["google", googleIds],
      ["google-vertex", vertexIds],
    ] as const) {
      for (const id of ids) {
        const original = models.getModel(provider, id);
        if (!original) throw new Error(`Missing ${provider}/${id}`);
        const model = { ...original, baseUrl: `http://127.0.0.1:${server.port}` };
        const levels = id === "gemini-4-carbon" ? (["low", "medium", "high"] as const) : (["low", "medium", "high", "xhigh"] as const);
        for (const reasoning of levels) {
          const result = await models
            .streamSimple(model, normalizeContext({ messages: [{ role: "user", content: "hello", timestamp: 1 }] }), { reasoning, maxTokens: 128 })
            .result();
          expect(result.errorMessage).toBeUndefined();
          expect(result.content).toContainEqual({ type: "text", text: "ok" });
          const request = seen.at(-1);
          expect(request?.path).toContain(`${id}:streamGenerateContent`);
          expect(request?.body.generationConfig.thinkingConfig).toMatchObject({ thinkingLevel: reasoning.toUpperCase() });
          expect(request?.body.generationConfig.thinkingConfig.thinkingBudget).toBeUndefined();
          expect(request?.body.generationConfig.maxOutputTokens).toBe(128);
        }
      }
    }
    expect(seen).toHaveLength(26);
  } finally {
    server.stop(true);
  }
});

test("Neon and unversioned Helium preserve function-call IDs and signatures across a tool round", async () => {
  const { models, credentials } = runtime();
  await credentials.modify("google", async () => ({ type: "api_key", key: "offline-test-key" }));
  type Body = {
    contents: Array<{ role: string; parts: Array<{ functionCall?: { id?: string }; functionResponse?: { id?: string }; thoughtSignature?: string }> }>;
    toolConfig: { functionCallingConfig: { mode: string } };
  };
  const seen: Body[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      seen.push(await request.json());
      const parts = seen.length % 2 === 1 ? [{ functionCall: { id: "lookup_1", name: "lookup", args: { path: "README.md" } }, thoughtSignature: "AQID" }] : [{ text: "done" }];
      const chunk = { candidates: [{ content: { role: "model", parts }, finishReason: "STOP" }] };
      return new Response(`data: ${JSON.stringify(chunk)}\n\n`, { headers: { "content-type": "text/event-stream" } });
    },
  });
  try {
    for (const id of ["gemini-4-neon", "gemini-helium"]) {
      const original = models.getModel("google", id);
      if (!original) throw new Error(`Missing ${id}`);
      const model = { ...original, baseUrl: `http://127.0.0.1:${server.port}` };
      const context: Context = {
        tools: [{ name: "lookup", description: "Read a file", parameters: Type.Object({ path: Type.String() }), constrainedSampling: { type: "json_schema", strict: "require" } }],
        messages: [{ role: "user", content: "read README.md", timestamp: 1 }],
      };
      const first = await models.streamSimple(model, normalizeContext(context), { reasoning: "xhigh" }).result();
      expect(first.errorMessage).toBeUndefined();
      expect(first.stopReason).toBe("toolUse");
      expect(first.content).toContainEqual({ type: "toolCall", id: "lookup_1", name: "lookup", arguments: { path: "README.md" }, thoughtSignature: "AQID" });
      context.messages.push(first, {
        role: "toolResult",
        toolCallId: "lookup_1",
        toolName: "lookup",
        content: [{ type: "text", text: "file contents" }],
        isError: false,
        timestamp: 2,
      });
      const last = await models.streamSimple(model, normalizeContext(context), { reasoning: "xhigh" }).result();
      expect(last.errorMessage).toBeUndefined();
      expect(last.stopReason).toBe("stop");
      const replay = seen.at(-1);
      const parts = replay?.contents.flatMap((content) => content.parts);
      expect(parts).toContainEqual({ functionCall: { id: "lookup_1", name: "lookup", args: { path: "README.md" } }, thoughtSignature: "AQID" });
      expect(parts?.find((part) => part.functionResponse)?.functionResponse?.id).toBe("lookup_1");
      expect(replay?.toolConfig.functionCallingConfig.mode).toBe("VALIDATED");
    }
  } finally {
    server.stop(true);
  }
});
