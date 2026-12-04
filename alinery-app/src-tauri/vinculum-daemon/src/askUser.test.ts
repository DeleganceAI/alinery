import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createAssistantMessageEventStream, type AssistantMessage } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { expect, test } from "bun:test";
import { Attention, askUserExtension } from "./askUser.ts";

test("the agent's alinery_ask_user call stores its questions as an input wait and returns at once", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vinculum-ask-user-"));
  const models = builtinModels();
  const model = models.getModels()[0]!;
  let turn = 0;
  let toolResult = "";
  models.streamSimple = (_model, request) => {
    const stream = createAssistantMessageEventStream();
    const asking = ++turn === 1;
    if (!asking) toolResult = JSON.stringify(request.messages.at(-1));
    const message: AssistantMessage = {
      role: "assistant", provider: model.provider, model: model.id, api: model.api, timestamp: Date.now(),
      content: asking
        ? [{ type: "toolCall", id: "c1", name: "alinery_ask_user", arguments: { questions: [{ question: "Which provider?", options: [{ label: "GitHub", description: "Only GitHub at launch.", recommended: true }, { label: "Both" }] }, { question: "Anything else?" }] } }]
        : [{ type: "text", text: "Waiting for your answers." }],
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: asking ? "toolUse" : "stop",
    };
    stream.push({ type: "done", reason: message.stopReason as "stop", message });
    stream.end();
    return stream;
  };
  const registry = createRegistry();
  registry.install(askUserExtension(() => true).extension);
  const harness = await Harness.open(await openNodeSqliteStorage(join(dir, "s.pi.sqlite")), { models, registry, env: () => new NodeExecutionEnv({ cwd: dir }) }, ctx);
  try {
    const root = await harness.root(ctx, { agent: { model: { provider: model.provider, modelId: model.id } } });
    await root.submit({ type: "input", content: "Plan the sign-in work" }, ctx);
    await root.waitForIdle(ctx);
    const wait = (await harness.snapshot(Attention, root.id, ctx))?.wait;
    expect(wait?.kind).toBe("input");
    expect(wait?.questions).toEqual([
      { question: "Which provider?", options: [{ label: "GitHub", description: "Only GitHub at launch.", recommended: true }, { label: "Both", description: "" }] },
      { question: "Anything else?", options: [] },
    ]);
    expect(turn).toBe(2); // the call did not block the turn
    expect(toolResult).toContain("End your turn now");
  } finally {
    await harness.close(ctx);
  }
});

test("a message that arrives between the queue check and the question's write takes the question back", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vinculum-ask-user-"));
  const models = builtinModels();
  const model = models.getModels()[0]!;
  let turn = 0;
  let toolResult = "";
  models.streamSimple = (_model, request) => {
    const stream = createAssistantMessageEventStream();
    const asking = ++turn === 1;
    if (!asking) toolResult = JSON.stringify(request.messages.at(-1));
    const message: AssistantMessage = {
      role: "assistant", provider: model.provider, model: model.id, api: model.api, timestamp: Date.now(),
      content: asking
        ? [{ type: "toolCall", id: "c1", name: "alinery_ask_user", arguments: { questions: [{ question: "Which provider?", options: [{ label: "GitHub", description: "Only GitHub at launch.", recommended: true }, { label: "Both" }] }, { question: "Anything else?" }] } }]
        : [{ type: "text", text: "Waiting for your answers." }],
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: asking ? "toolUse" : "stop",
    };
    stream.push({ type: "done", reason: message.stopReason as "stop", message });
    stream.end();
    return stream;
  };
  const registry = createRegistry();
  // Empty at the first look, a message waiting at the second: it arrived while the question was being written.
  let looks = 0;
  registry.install(askUserExtension(() => true, async () => ++looks > 1).extension);
  const harness = await Harness.open(await openNodeSqliteStorage(join(dir, "s.pi.sqlite")), { models, registry, env: () => new NodeExecutionEnv({ cwd: dir }) }, ctx);
  try {
    const root = await harness.root(ctx, { agent: { model: { provider: model.provider, modelId: model.id } } });
    await root.submit({ type: "input", content: "Plan the sign-in work" }, ctx);
    await root.waitForIdle(ctx);
    const wait = (await harness.snapshot(Attention, root.id, ctx))?.wait;
    expect(wait).toBeNull();
    expect(looks).toBe(2);
    expect(turn).toBe(2); // the call did not block the turn
    expect(toolResult).toContain("Not shown");
  } finally {
    await harness.close(ctx);
  }
});
