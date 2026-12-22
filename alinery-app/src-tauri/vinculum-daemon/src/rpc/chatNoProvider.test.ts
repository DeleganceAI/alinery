// A real daemon with no provider connected: a new chat still opens, so the person can pick a model or sign in from it.
import { expect, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ConnectError } from "@connectrpc/connect";
import { ChatService } from "alinery-proto/alinery/v1/chat_pb";
import { SessionService } from "alinery-proto/alinery/v1/sessions_pb";
import { firstFrame, heldProvider, writeInference } from "../mcpServer/busySession.testutil.ts";
import { DaemonConnection, newMeta } from "../mcpServer/client.ts";
import { SECRET, startDaemon } from "../mcpServer/daemonFixture.testutil.ts";
import { buildFixture } from "../mcpServer/fixtureRepo.testutil.ts";

test("with no provider connected a chat opens without a model, takes one, and runs once a provider is connected", async () => {
  const fx = await buildFixture();
  const meta = (...path: string[]) => JSON.parse(readFileSync(join(fx.repo, ".alinery", ...path), "utf8"));
  const provider = heldProvider();
  provider.release();
  const grok = process.env.XAI_API_KEY;
  delete process.env.XAI_API_KEY; // the daemon inherits it, and it is a connected provider
  let daemon: Awaited<ReturnType<typeof startDaemon>> | undefined;
  try {
    daemon = await startDaemon(fx);
    const connection = new DaemonConnection({ socket: daemon.socket, token: SECRET }, daemon.context().protocol);
    const chats = connection.api(ChatService);
    const open = async () => {
      const { started } = await chats.createChatThread({ meta: newMeta(), model: "", createWorktree: false });
      expect(started).toMatchObject({ start: "started", errors: [] });
      return String(started!.session!.id);
    };

    const waiting = await open();
    expect((await firstFrame(connection, "", waiting)).controls?.model).toBe("");
    const refused = await chats.promptChatThread({ meta: newMeta(), threadId: waiting, text: "hello" }).catch((error) => error);
    expect(ConnectError.from(refused).message).toContain("no model is configured");

    const picked = await open();
    expect((await chats.setChatModel({ meta: newMeta(), threadId: picked, model: "anthropic/claude-opus-5-5" })).controls?.model).toBe("anthropic/claude-opus-5-5");

    // Work that starts on its own has nobody there to pick a model, so it still says why it cannot run.
    const target = { case: "auxiliary" as const, value: { harness: "vinculum", model: "", prompt: "do the work" } };
    const sessions = connection.api(SessionService);
    const work = await sessions.createSession({ meta: newMeta(), taskSlug: fx.slug, target, start: true }).catch((error) => error);
    expect(ConnectError.from(work).message).toContain("no model is configured");
    // A resume sends no prompt. The saved one still makes it work, so it ends instead of sitting open with nothing sent.
    const saved = (await sessions.createSession({ meta: newMeta(), taskSlug: fx.slug, target, start: false })).started!.session!.id;
    await sessions.resumeSession({ meta: newMeta(), session: { taskSlug: fx.slug, id: saved }, intent: "resume" });
    const ended = () => typeof meta("tasks", fx.slug, "sessions", `${saved}.meta.json`).ended_at === "number";
    for (const end = Date.now() + 10_000; !ended() && Date.now() < end; ) await Bun.sleep(50);
    expect(ended()).toBe(true);

    writeInference(fx.appConfig, provider.port!);
    expect((await chats.promptChatThread({ meta: newMeta(), threadId: waiting, text: "hello again" })).status).toBe("placed");
    await provider.received;
    expect((await firstFrame(connection, "", waiting)).controls?.model).toBe("alinery/queued");
    expect(meta("sessions", `${waiting}.meta.json`).model).toBe("alinery/queued");
  } finally {
    if (grok !== undefined) process.env.XAI_API_KEY = grok;
    await daemon?.stop();
    provider.stop();
    rmSync(fx.root, { recursive: true, force: true });
  }
}, 45_000);
