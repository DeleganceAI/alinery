import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import { fauxAssistantMessage, fauxProvider, type FauxResponseFactory } from "@earendil-works/pi-ai/providers/faux";
import { createRegistry, Harness } from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { ChatService } from "alinery-proto/alinery/v1/chat_pb";
import { SessionService } from "alinery-proto/alinery/v1/sessions_pb";
import { SyncService } from "alinery-proto/alinery/v1/sync_pb";
import { TaskService } from "alinery-proto/alinery/v1/tasks_pb";
import { CHAT_TITLE_PROMPT } from "./naming.ts";
import { harnessCompaction } from "./compaction.ts";
import { currentCustomPrompt, customPromptExtension } from "./customPrompt.ts";
import { DaemonConnection, newMeta } from "./mcpServer/client.ts";
import { SECRET, startDaemon } from "./mcpServer/daemonFixture.testutil.ts";
import { buildFixture, PLAYBOOK } from "./mcpServer/fixtureRepo.testutil.ts";
import { waitForSession } from "./mcpServer/busySession.testutil.ts";

type ModelMessage = { role: string; content: string | Array<{ type: string; text?: string }> | null };
type Captured = { messages: ModelMessage[]; tools: string[]; system: string; title: boolean };

const text = (message: ModelMessage | undefined) =>
  !message ? "" : Array.isArray(message.content) ? message.content.map((part) => part.text ?? "").join("") : message.content ?? "";
const users = (request: Captured) => request.messages.filter((message) => message.role === "user").map(text);

function modelReply(content: string): Response {
  const chunk = (delta: object, finishReason: string | null) =>
    `data: ${JSON.stringify({ id: "response", model: "custom", choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
  return new Response(chunk({ role: "assistant", content }, null) + chunk({}, "stop") + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
}

async function waitForLength<T>(rows: T[], length: number, label: string) {
  const end = Date.now() + 15_000;
  while (rows.length < length) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${label} ${length}; saw ${rows.length}`);
    await Bun.sleep(20);
  }
}

async function waitForCount<T>(rows: T[], match: (row: T) => boolean, count: number, label: string) {
  const end = Date.now() + 15_000;
  while (rows.filter(match).length < count) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${label} ${count}; saw ${rows.filter(match).length}`);
    await Bun.sleep(20);
  }
}

/** Receiving the unique automatic name means the title side request and titleInFlight have settled. */
async function waitForChatTitle(connection: DaemonConnection, id: string, name: string) {
  const scope = { kind: { case: "chat" as const, value: {} } };
  const abort = AbortSignal.timeout(10_000);
  for await (const { frame } of connection.api(SyncService).subscribe({ scope }, { signal: abort })) {
    const rows = frame.case === "snapshot" ? frame.value.entities : frame.case === "delta" ? frame.value.changes.flatMap((change) => (change.op.case === "put" ? [change.op.value] : [])) : [];
    for (const row of rows) {
      if (row.value.case === "session" && row.value.value.id === id && row.value.value.name === name) return;
    }
  }
  throw new Error(`chat ${id} closed before receiving title ${name}`);
}

function writePrompt(appConfig: string, base: string, value: string | undefined) {
  writeFileSync(appConfig, value === undefined ? base : `${base}[global]\ncustom_system_prompt = ${JSON.stringify(value)}\n`);
}

test("real chat and task requests prepend the fresh prompt without changing messages, tools, clearing, or auxiliary calls", async () => {
  const fx = await buildFixture();
  const base = `active_repo = ${JSON.stringify(fx.repo)}\nknown_repos = [${JSON.stringify(fx.repo)}]\n`;
  const requirements = "Fixture repository requirements: keep this exact text.";
  mkdirSync(join(fx.repo, "specs"));
  writeFileSync(join(fx.repo, "specs", "requirements.md"), requirements);
  expect(Bun.spawnSync(["git", "-C", fx.repo, "add", "specs/requirements.md"]).exitCode).toBe(0);
  expect(Bun.spawnSync(["git", "-C", fx.repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "requirements"]).exitCode).toBe(0);
  const main: Captured[] = [];
  const auxiliary: Captured[] = [];
  let titleReplies = 0;
  const provider = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const body = (await request.json()) as { messages: ModelMessage[]; tools?: Array<{ function?: { name?: string }; name?: string }> };
      const system = text(body.messages.find((message) => message.role === "system"));
      const title = body.messages.some((message) => message.role === "user" && text(message) === CHAT_TITLE_PROMPT);
      const tools = (body.tools ?? []).map((tool) => tool.function?.name ?? tool.name ?? "");
      const captured = { messages: body.messages, tools, system, title };
      (body.tools?.length && !title ? main : auxiliary).push(captured);
      return modelReply(title ? `Fixture title ${++titleReplies}` : "Fixture response");
    },
  });
  let daemon: Awaited<ReturnType<typeof startDaemon>> | undefined;
  try {
    writeFileSync(join(dirname(fx.appConfig), "inference.json"), JSON.stringify({
      token: "fixture-only",
      expires_at: Math.floor(Date.now() / 1000) + 120,
      catalog: { base_url: `http://127.0.0.1:${provider.port}/v1`, models: [{ id: "custom", name: "Custom", context_window: 64_000, max_tokens: 512 }] },
    }));
    daemon = await startDaemon(fx);
    const connection = new DaemonConnection({ socket: daemon.socket, token: SECRET }, daemon.context().protocol);
    const tasks = connection.api(TaskService);
    const sessions = connection.api(SessionService);
    const chats = connection.api(ChatService);

    const thread = await chats.createChatThread({ meta: newMeta(), model: "alinery/custom", createWorktree: false });
    const threadId = thread.started!.session!["id"] as string;
    const created = await tasks.createTask({
      meta: newMeta(), name: "Custom prompt test", description: "Check the seeded task.",
      playbookRef: { scope: "bundled", key: "one-shot" }, playbookSource: PLAYBOOK,
      launchDefaults: { harness: "vinculum", model: "alinery/custom" }, start: true,
    });
    const taskSlug = created.created!.task!.slug;
    await waitForLength(main, 1, "baseline task request");
    const taskSession = await waitForSession(connection, taskSlug, "idle");
    const sessionId = taskSession.id;
    await chats.promptChatThread({ meta: newMeta(), threadId, text: "chat baseline" });
    await waitForLength(main, 2, "baseline chat request");

    // Settle the no-custom title attempt before any filler turns: a captured request alone
    // would not prove that titleInFlight had cleared and a later attempt could be scheduled.
    await waitForCount(auxiliary, (request) => request.title, 1, "baseline chat-title request");
    await waitForChatTitle(connection, threadId, "Fixture title 1");
    const baselineTitle = auxiliary.filter((request) => request.title)[0]!;

    const stored = "  First line\nsecond  \n  third line  ";
    writePrompt(fx.appConfig, base, stored);
    expect(currentCustomPrompt(fx.appConfig)).toBe(stored.trim());
    await sessions.promptSession({ meta: newMeta(), sessionId, text: "task custom" });
    await chats.promptChatThread({ meta: newMeta(), threadId, text: "chat custom" });
    await waitForLength(main, 4, "custom requests");

    // A fresh applicable session must read an already-active setting on its first request.
    const freshThread = await chats.createChatThread({ meta: newMeta(), model: "alinery/custom", createWorktree: false });
    const freshThreadId = freshThread.started!.session!["id"] as string;
    await chats.promptChatThread({ meta: newMeta(), threadId: freshThreadId, text: "fresh chat custom" });
    await waitForLength(main, 5, "fresh-session custom request");
    await waitForCount(auxiliary, (request) => request.title, 2, "fresh chat-title request");
    await waitForChatTitle(connection, freshThreadId, "Fixture title 2");
    const freshTitle = auxiliary.filter((request) => request.title)[1]!;

    writePrompt(fx.appConfig, base, "");
    await sessions.promptSession({ meta: newMeta(), sessionId, text: "task cleared" });
    await chats.promptChatThread({ meta: newMeta(), threadId, text: "chat cleared" });
    await waitForLength(main, 7, "cleared requests");
    writeFileSync(fx.appConfig, "this is not valid TOML");
    await sessions.promptSession({ meta: newMeta(), sessionId, text: "task malformed" });
    await chats.promptChatThread({ meta: newMeta(), threadId, text: "chat malformed" });
    await waitForLength(main, 9, "malformed fallback requests");
    await waitForSession(connection, taskSlug, "idle");

    // Locate each flow by its unchanged seed/user text; title and compaction calls have no tools.
    const taskRequests = main.filter((request) => users(request)[0]?.startsWith("## Execution contract"));
    const chatRequests = main.filter((request) => users(request).some((value) => value === "chat baseline"));
    expect(taskRequests).toHaveLength(4);
    expect(chatRequests).toHaveLength(4);
    const taskBaseline = taskRequests[0]!;
    const chatBaseline = chatRequests[0]!;
    for (const [requests, baseline] of [[taskRequests, taskBaseline], [chatRequests, chatBaseline]] as const) {
      const custom = requests[1]!;
      const prefix = `${stored.trim()}\n\n`;
      expect(custom.system.startsWith(prefix)).toBe(true);
      expect(custom.system.slice(prefix.length)).toBe(baseline.system);
      expect(custom.system).not.toContain("<custom-system-prompt>");
      expect(requests[2]!.system).toBe(baseline.system);
      expect(requests[3]!.system).toBe(baseline.system);
      expect(custom.tools).toEqual(baseline.tools);
      expect(requests[2]!.tools).toEqual(baseline.tools);
      expect(requests[3]!.tools).toEqual(baseline.tools);
      expect(users(custom).slice(0, users(baseline).length)).toEqual(users(baseline));
    }
    expect(users(taskBaseline).join("\n")).toContain(requirements);
    expect(users(taskRequests[1]).at(-1)).toBe("task custom");
    expect(users(chatRequests[1])).toEqual(["chat baseline", "chat custom"]);
    const prefix = `${stored.trim()}\n\n`;
    const freshCustom = main.find((request) => users(request).some((value) => value === "fresh chat custom"))!;
    expect(freshCustom.system.startsWith(prefix)).toBe(true);
    expect(freshCustom.system.slice(prefix.length)).toBe(chatBaseline.system);
    expect(freshCustom.system).not.toContain("<custom-system-prompt>");
    expect(freshCustom.tools).toEqual(chatBaseline.tools);
    expect(users(freshCustom)).toEqual(["fresh chat custom"]);
    expect(freshTitle.system).toBe(baselineTitle.system);
    expect(freshTitle.system).not.toContain(stored.trim());

    // Restore a valid active value and schedule the tenth-turn title only after both earlier
    // title attempts completed. Identify this exact captured request in the exclusion assertion.
    writePrompt(fx.appConfig, base, stored);
    const priorTitles = auxiliary.filter((request) => request.title).length;
    for (let index = 5; index <= 10; index++) {
      await chats.promptChatThread({ meta: newMeta(), threadId, text: `chat title filler ${index}` });
    }
    await waitForLength(main, 15, "ten chat turns before the later title");
    await waitForCount(auxiliary, (request) => request.title, priorTitles + 1, "active-prompt chat-title request");
    await waitForChatTitle(connection, threadId, "Fixture title 3");
    const laterTitle = auxiliary.filter((request) => request.title).at(-1)!;
    expect(laterTitle.system).toBe(baselineTitle.system);
    expect(laterTitle.system).not.toContain(stored.trim());

    // Titling replays stored entries after their active value has moved on. At 20, 30, and
    // 40 user turns, neither the original A text nor a newer B value may leak into the side
    // request, and removing custom sections must preserve the baseline bytes exactly.
    const changed = "Replacement custom B\nwith private current text";
    const transitions = [
      { label: "custom A to custom B", start: 11, active: changed },
      { label: "custom to cleared", start: 21, active: "" },
      { label: "custom to malformed", start: 31, active: undefined },
    ];
    for (const transition of transitions) {
      if (transition.active === undefined) writeFileSync(fx.appConfig, "this is not valid TOML");
      else writePrompt(fx.appConfig, base, transition.active);
      const priorMain = main.length;
      const priorTitleCount = auxiliary.filter((request) => request.title).length;
      for (let index = transition.start; index < transition.start + 10; index++) {
        await chats.promptChatThread({ meta: newMeta(), threadId, text: `${transition.label} filler ${index}` });
      }
      await waitForLength(main, priorMain + 10, `${transition.label} main requests`);
      await waitForCount(auxiliary, (request) => request.title, priorTitleCount + 1, `${transition.label} title request`);
      await waitForChatTitle(connection, threadId, `Fixture title ${priorTitleCount + 1}`);
      const historicalTitle = auxiliary.filter((request) => request.title).at(-1)!;
      expect(historicalTitle.system).toBe(baselineTitle.system);
      expect(JSON.stringify(historicalTitle.messages)).not.toContain(stored.trim());
      expect(JSON.stringify(historicalTitle.messages)).not.toContain(changed);
    }
  } finally {
    await daemon?.stop();
    provider.stop(true);
    rmSync(fx.root, { recursive: true, force: true });
  }
}, 120_000);


test("a real compaction-summary request does not render the custom prompt extension", async () => {
  const dir = mkdtempSync(join(tmpdir(), "alinery-custom-compaction-"));
  const appConfig = join(dir, "app.toml");
  const stored = "private custom text\nwith a second line";
  writeFileSync(appConfig, `[global]\ncustom_system_prompt = ${JSON.stringify(stored)}\n`);
  const faux = fauxProvider({ models: [{ id: "faux-1", contextWindow: 200_000, maxTokens: 16_000 }] });
  const models = createModels();
  models.setProvider(faux.provider);
  const summarySystems: string[] = [];
  const factory: FauxResponseFactory = async (input) => {
    const system = JSON.stringify(input.messages.find((message) => message.role === "system")?.content) ?? "";
    if (system.includes("context summarization assistant")) summarySystems.push(system);
    return fauxAssistantMessage("fixture response");
  };
  faux.setResponses(Array.from({ length: 8 }, () => factory));
  const registry = createRegistry();
  registry.install(customPromptExtension(appConfig));
  const harness = await Harness.open(await openNodeSqliteStorage(join(dir, "session.pi.sqlite")), {
    models,
    registry,
    env: () => new NodeExecutionEnv({ cwd: dir }),
    settings: () => ({
      compaction: harnessCompaction({ enabled: true, basis: "percent", percent: 80, tokens: 128_000 }, [
        { provider: faux.provider.id, id: "faux-1", contextWindow: 200_000 },
      ]),
      retry: { enabled: false, maxRetries: 0, baseDelayMs: 1 },
    }),
  }, context);
  try {
    const conversation = await harness.root(context, { agent: { model: { provider: faux.provider.id, modelId: "faux-1" } } });
    for (const label of ["first", "second"]) {
      const sent = await conversation.submit({ type: "input", content: `${label}\n${"word ".repeat(17_500)}` }, context);
      await sent.wait(context);
      await conversation.waitForIdle(context);
    }
    await conversation.compact("summarize exactly", context);
    await waitForLength(summarySystems, 1, "compaction-summary request");
    expect(summarySystems[0]).not.toContain(stored);
  } finally {
    await harness.close(context).catch(() => undefined);
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
