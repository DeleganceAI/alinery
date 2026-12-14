// Production daemon, BlobService, turn control and pinned runtime; only inference is a loopback fixture.
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { BlobService } from "alinery-proto/alinery/v1/blobs_pb";
import { SessionService, type TranscriptItem } from "alinery-proto/alinery/v1/sessions_pb";
import { ROLLOUT_IMAGE_FIXTURES } from "../../../../shared/rolloutImageFixtures.ts";
import { firstFrame, heldProvider, type ModelMessage, startedTask, waitForSession, writeInference } from "../mcpServer/busySession.testutil.ts";
import { type DaemonConnection, newMeta } from "../mcpServer/client.ts";
import { startDaemon } from "../mcpServer/daemonFixture.testutil.ts";
import { buildFixture } from "../mcpServer/fixtureRepo.testutil.ts";

const caption = "Compare these rollout fixtures.";
const queuedCaption = `${caption} Queued follow-up.`;
const hasCaption = (item: TranscriptItem, text: string) => item.role === "user" && item.content.some((p) => p.kind.case === "text" && p.kind.value === text);
const namedImages = (item: TranscriptItem) => item.content.flatMap((p) => p.kind.case === "image" ? [{ name: p.kind.value.name, mimeType: p.kind.value.mimeType }] : []);
function lastUser(request: ModelMessage[]) { return request.filter((m) => m.role === "user").at(-1); }
function assertProviderInput(request: ModelMessage[], text: string) {
  const content = lastUser(request)?.content;
  expect(Array.isArray(content)).toBe(true);
  if (!Array.isArray(content)) throw new Error("missing new user parts");
  expect(content.filter((p) => p.type === "text").map((p) => p.text)).toEqual([text]);
  const images = content.filter((p) => p.type === "image_url");
  expect(images).toHaveLength(4);
  for (let i = 0; i < images.length; i++) {
    const match = /^data:([^;]+);base64,(.+)$/.exec(images[i].image_url?.url ?? "");
    expect(match?.[1]).toBe(ROLLOUT_IMAGE_FIXTURES[i].mimeType);
    expect(Buffer.from(match?.[2] ?? "", "base64")).toEqual(Buffer.from(ROLLOUT_IMAGE_FIXTURES[i].base64, "base64"));
  }
}
async function upload(connection: DaemonConnection, taskSlug: string, name: string, bytes: Uint8Array) {
  const blobs = connection.api(BlobService);
  const begin = await blobs.beginUpload({ meta: newMeta(), target: { target: { case: "attachment", value: { taskSlug, name } } },
    size: BigInt(bytes.length), sha256: createHash("sha256").update(bytes).digest("hex") });
  for (let offset = 0; offset < bytes.length; offset += begin.chunkSize) {
    await blobs.uploadChunk({ uploadId: begin.uploadId, offset: BigInt(offset), data: bytes.subarray(offset, offset + begin.chunkSize) });
  }
  const committed = await blobs.commitUpload({ uploadId: begin.uploadId });
  const target = committed.ref?.target;
  if (target?.case !== "attachment") throw new Error("wrong stored scope");
  expect(target.value.taskSlug).toBe(taskSlug);
  const parts: Uint8Array[] = [];
  for await (const part of blobs.readBlob({ ref: committed.ref })) parts.push(part.data);
  const read = Buffer.concat(parts);
  expect(read).toEqual(Buffer.from(bytes));
  return { name: target.value.name, bytes: read };
}

test("immediate and held-turn queued text plus images reach the selected runtime/provider with full bytes and later named transcript", async () => {
  const fx = await buildFixture();
  // Initial target and non-recipient task turns finish before request 2, the immediate image turn.
  const provider = heldProvider({ holdRequest: 2 });
  let daemon: Awaited<ReturnType<typeof startDaemon>> | undefined;
  try {
    writeInference(fx.appConfig, provider.port, { images: true });
    daemon = await startDaemon(fx);
    const { connection, taskSlug } = await startedTask(daemon);
    const target = await waitForSession(connection, taskSlug, "idle");
    const controlTask = await startedTask(daemon);
    const control = await waitForSession(connection, controlTask.taskSlug, "idle");
    const controlBefore = await firstFrame(connection, controlTask.taskSlug, control.id);
    expect(control.id).not.toBe(target.id);
    expect(provider.requests).toHaveLength(2);
    await upload(connection, taskSlug, ROLLOUT_IMAGE_FIXTURES[0].name, new Uint8Array([0]));
    const images = [];
    for (const f of ROLLOUT_IMAGE_FIXTURES) {
      const stored = await upload(connection, taskSlug, f.name, Buffer.from(f.base64, "base64"));
      images.push({ ...stored, mimeType: f.mimeType });
    }
    expect(images.map((i) => i.name)).toEqual(["rollout-a-2.png", "rollout-b.jpg", "rollout-c.gif", "rollout-d.webp"]);
    const expectedNames = images.map(({ name, mimeType }) => ({ name, mimeType }));
    const sessions = connection.api(SessionService);
    const placed = await sessions.promptSession({ meta: newMeta(), sessionId: target.id, text: caption, images });
    expect(placed.status).toBe("placed");
    expect(placed.submissionId).not.toBe("");
    // The per-test deadline bounds provider receipt; no fixed sleep is used to infer delivery.
    await provider.received;
    assertProviderInput(provider.requests[2], caption);
    const queued = await sessions.promptSession({ meta: newMeta(), sessionId: target.id, text: queuedCaption, images });
    expect(queued.status).toBe("queued");
    expect(queued.submissionId).not.toBe("");
    const waiting = await firstFrame(connection, taskSlug, target.id);
    expect(waiting.queued?.items).toHaveLength(1);
    expect(waiting.queued?.items[0]).toMatchObject({ id: queued.submissionId, text: queuedCaption, mode: "followUp", images: expectedNames });
    expect(waiting.items.some((item) => hasCaption(item, queuedCaption))).toBe(false);
    expect(provider.requests).toHaveLength(3);
    expect(provider.requests.some((request) => JSON.stringify(lastUser(request)).includes(queuedCaption))).toBe(false);
    const immediate = waiting.items.find((item) => hasCaption(item, caption));
    expect(immediate).toBeDefined();
    if (!immediate) throw new Error("immediate user message not delivered");
    expect(namedImages(immediate)).toEqual(expectedNames);
    // Metadata-only projections have no bytes, while the provider comparison above does.
    expect(JSON.stringify(waiting.queued)).not.toContain(ROLLOUT_IMAGE_FIXTURES[0].base64);
    provider.release();
    let delivered = false;
    for await (const frame of sessions.watchTranscript({ session: { taskSlug, id: target.id } }, { signal: AbortSignal.timeout(15_000) })) {
      const item = frame.items.find((item) => hasCaption(item, queuedCaption));
      if (item) {
        expect(namedImages(item)).toEqual(expectedNames);
        delivered = true;
        break;
      }
    }
    expect(delivered).toBe(true);
    await waitForSession(connection, taskSlug, "idle");
    expect(provider.requests).toHaveLength(4);
    assertProviderInput(provider.requests[3], queuedCaption);
    const after = await firstFrame(connection, taskSlug, target.id);
    expect(after.queued?.items ?? []).toHaveLength(0);
    expect(after.items.filter((item) => hasCaption(item, caption))).toHaveLength(1);
    expect(after.items.filter((item) => hasCaption(item, queuedCaption))).toHaveLength(1);
    expect((await firstFrame(connection, controlTask.taskSlug, control.id)).items).toEqual(controlBefore.items);
  } finally {
    provider.release();
    await daemon?.stop();
    provider.stop();
    rmSync(fx.root, { recursive: true, force: true });
  }
}, 60_000);
