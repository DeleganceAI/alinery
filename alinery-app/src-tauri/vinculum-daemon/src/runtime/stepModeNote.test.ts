// Interlocks: the toggle note is ordinary queued input, so the wrap-up nudge's lifecycle and the
// idle-reminder rule are untouched by it. Beside nudge.test.ts's steer cases.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import { createAssistantMessageEventStream, type AssistantMessage, Type } from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { createRegistry, defineExtension, defineTool, Harness } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { expect, test } from "bun:test";
import { STEP_MODE_CONTINUE_NOTE, STEP_MODE_NOTE_ENTRY, STEP_MODE_WAIT_NOTE } from "../../../../shared/stepModeNotes.ts";
import { WRAP_UP_NUDGE } from "../../../../shared/wrapUpNudge.ts";
import { formatTranscript } from "../transcript.ts";
import { committedTurnMessages } from "./failedTurn.ts";
import { steerWrapUp } from "./nudge.ts";
import { hasSettledAnswer } from "./reviewFollowUp.ts";

const probe = defineTool({
  name: "probe",
  description: "Look at the work.",
  parameters: Type.Object({}),
  execute: async () => ({ output: [{ type: "text", text: "looked" }] }),
});

/** A conversation whose model answers with one tool round and then text. Generation `block` waits for `release`. */
async function fixture(block = 1) {
  const dir = await mkdtemp(join(tmpdir(), "vinculum-step-note-interlock-"));
  const sessions = join(dir, ".alinery", "sessions");
  await mkdir(sessions, { recursive: true });
  await writeFile(join(sessions, "session.meta.json"), JSON.stringify({ id: "session" }));
  const models = builtinModels();
  const model = models.getModels()[0]!;
  const release = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  let turn = 0;
  models.streamSimple = (_model, _request, options) => {
    const stream = createAssistantMessageEventStream();
    const attempt = ++turn;
    const message: AssistantMessage = {
      role: "assistant",
      provider: model.provider,
      model: model.id,
      api: model.api,
      timestamp: Date.now(),
      content: attempt === 1 ? [{ type: "toolCall", id: "c1", name: "probe", arguments: {} }] : [{ type: "text", text: "Carrying on." }],
      usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
      stopReason: attempt === 1 ? "toolUse" : "stop",
    };
    const publish = () => {
      stream.push({ type: "done", reason: message.stopReason as "stop", message });
      stream.end();
    };
    if (attempt === block) {
      started.resolve();
      options?.signal?.addEventListener("abort", () => release.resolve(), { once: true });
      void release.promise.then(publish);
    } else publish();
    return stream;
  };
  const registry = createRegistry();
  registry.install(defineExtension({ name: "probe", tools: [probe] }));
  const harness = await Harness.open(
    await openNodeSqliteStorage(join(sessions, "session.pi.sqlite")),
    { models, registry, env: () => new NodeExecutionEnv({ cwd: dir }), settings: () => ({ retry: { enabled: false } }) },
    ctx,
  );
  const conversation = await harness.root(ctx, { agent: { model: { provider: model.provider, modelId: model.id } } });
  return { dir, harness, conversation, release, started };
}

test("a wrap-up nudge and a toggle note admitted in one turn both land — the nudge at the tool boundary, the note at turn end — and a second nudge is still refused", async () => {
  const { dir, harness, conversation, release, started } = await fixture();
  try {
    const work = await conversation.submit({ type: "input", content: "Do the work." }, ctx);
    const runId = String(work.id);
    await started.promise;
    // Both admitted while the same turn runs.
    await steerWrapUp(conversation, runId, "click", async () => {});
    const note = await conversation.submit({
      type: "input",
      content: STEP_MODE_CONTINUE_NOTE,
      whenBusy: "followUp",
      requestId: `alinery:step-mode-note:m1:session`,
      entry: { kind: STEP_MODE_NOTE_ENTRY, data: { direction: "continue", mutationId: "m1" } },
    }, ctx);
    expect((await note.status(ctx)).status).toBe("queued");
    // The one-nudge-per-turn rule is untouched: the note is input, not a second steer.
    await expect(steerWrapUp(conversation, runId, "second-click", async () => {})).rejects.toThrow("already has a wrap-up nudge");
    release.resolve();
    await conversation.waitForIdle(ctx);
    const rows = formatTranscript(await committedTurnMessages(conversation));
    const token = (row: (typeof rows)[number]) =>
      row.role === "user" ? (row.nudgeDeliveryId ? "nudge" : row.stepModeNote ? "note" : "typed") : row.role === "toolResult" ? "toolResult" : "assistant";
    // The nudge lands at the tool boundary (before the reply it steered); the note lands at turn end, behind it.
    expect(rows.map(token)).toEqual(["typed", "assistant", "toolResult", "nudge", "assistant", "note", "assistant"]);
    const nudge = rows.find((row) => row.role === "user" && row.nudgeDeliveryId);
    expect(nudge?.nudgeDeliveryId).toBe("click");
    expect(nudge?.content).toEqual([{ type: "text", text: WRAP_UP_NUDGE }]);
    const placedNote = rows.find((row) => row.role === "user" && row.stepModeNote);
    expect(placedNote?.stepModeNote).toBe("continue");
    expect(placedNote?.content).toEqual([{ type: "text", text: STEP_MODE_CONTINUE_NOTE }]);
  } finally {
    await harness.close(ctx);
    await rm(dir, { recursive: true, force: true });
  }
});

test("a queued toggle note keeps the session unsettled, so no idle reminder can fire", async () => {
  const { dir, harness, conversation, release, started } = await fixture();
  try {
    await conversation.submit({ type: "input", content: "Do the work." }, ctx);
    await started.promise;
    const settled = () => conversation.commit((tx) => hasSettledAnswer(tx, conversation.id), ctx);
    const note = await conversation.submit({
      type: "input",
      content: STEP_MODE_WAIT_NOTE,
      whenBusy: "followUp",
      requestId: `alinery:step-mode-note:m2:session`,
      entry: { kind: STEP_MODE_NOTE_ENTRY, data: { direction: "wait", mutationId: "m2" } },
    }, ctx);
    expect((await note.status(ctx)).status).toBe("queued");
    // The reminder's eligibility read: queued input is work the agent has not taken, so the session is not settled idle.
    expect(await settled()).toBe(false);
    release.resolve();
    await conversation.waitForIdle(ctx);
    expect(await settled()).toBe(true);
    const rows = formatTranscript(await committedTurnMessages(conversation));
    expect(rows.filter((row) => row.stepModeNote).map((row) => row.stepModeNote)).toEqual(["wait"]);
  } finally {
    await harness.close(ctx);
    await rm(dir, { recursive: true, force: true });
  }
});