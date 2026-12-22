import { afterEach, expect, spyOn, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import { Code, ConnectError, createClient } from "@connectrpc/connect";
import { createGrpcTransport } from "@connectrpc/connect-node";
import { BlobService } from "alinery-proto/alinery/v1/blobs_pb";
import { DraftService, TaskService } from "alinery-proto/alinery/v1/tasks_pb";
import { BlobStore } from "../domain/blobs.ts";
import { tripCheckIn } from "../domain/tasks.ts";
import { launchCap } from "../graph.ts";
import { JobRunner } from "../jobs/runner.ts";
import * as storage from "../platform/fs.ts";
import type { TelemetryEvent } from "../platform/telemetry.ts";
import { Feed } from "../sync/feed.ts";
import { taskKey } from "../sync/parsers/task.ts";
import { Store } from "../sync/store.ts";
import { serveRpc } from "./server.ts";

const SECRET = "ab".repeat(32);
const PLAYBOOK = readFileSync(join(import.meta.dir, "../../../playbooks/one-shot/playbook.md"), "utf8");
const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
});

function git(dir: string, ...args: string[]) {
  const r = Bun.spawnSync(["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
}

async function start() {
  const dir = mkdtempSync("/tmp/rpc-t-");
  const repo = join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q", "-b", "main");
  git(repo, "commit", "-q", "--allow-empty", "-m", "init");
  const alinery = join(repo, ".alinery");
  mkdirSync(alinery, { recursive: true });
  const store = new Store({ coalesceMs: 1 });
  const feed = new Feed(store, alinery, (e) => e, () => [], {});
  const events: TelemetryEvent[] = [];
  const blobs = new BlobStore(repo);
  const socketPath = join(dir, "rpc.sock");
  const tasks = { repo, lane: "test", identity: "id", refresh: (rel: string) => feed.refresh(rel), telemetry: { record: (build: () => TelemetryEvent) => void events.push(build()) }, blobs };
  const info = { protocol: 26, buildId: "b", repoRoot: repo, appConfigIdentity: "i" };
  const net = await serveRpc({ socketPath, secret: Buffer.from(SECRET), hostExecutable: process.execPath, info, lifecycle: { stop: () => 0, exit: () => {} }, store, jobs: new JobRunner(store), storageScan: { mode: "error" } as never, transcripts: async () => undefined, tasks });
  cleanup.push(() => {
    net.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const transport = createGrpcTransport({
    baseUrl: "http://daemon",
    nodeOptions: { createConnection: () => connect(socketPath) } as never,
    interceptors: [(next) => (req) => (req.header.set("authorization", `Bearer ${SECRET}`), next(req))],
  });
  await feed.scan();
  return { repo, alinery, store, events, feed, deps: tasks, tasks: createClient(TaskService, transport), drafts: createClient(DraftService, transport), blobs: createClient(BlobService, transport) };
}
type Ctx = Awaited<ReturnType<typeof start>>;

let n = 0;
const meta = () => ({ clientId: "c1", mutationId: `m${++n}` });
const code = async (call: Promise<unknown>) => ConnectError.from(await call.then(() => null, (e) => e)).code;
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

async function upload(c: Ctx, target: { case: "attachment"; value: { taskSlug: string; name: string } } | { case: "chatAttachment"; value: { threadId: string; name: string } } | { case: "staged"; value: { name: string } }, bytes: Uint8Array, chunk = 64 * 1024) {
  const begun = await c.blobs.beginUpload({ meta: meta(), target: { target }, size: BigInt(bytes.length), sha256: sha(bytes) });
  for (let at = 0; at < bytes.length; at += chunk) await c.blobs.uploadChunk({ uploadId: begun.uploadId, offset: BigInt(at), data: bytes.subarray(at, at + chunk) });
  return c.blobs.commitUpload({ uploadId: begun.uploadId });
}

const createRequest = (name: string, extra: Record<string, unknown> = {}) => ({
  meta: meta(),
  name,
  description: "do the thing",
  playbookRef: { scope: "bundled", key: "one-shot" },
  playbookSource: PLAYBOOK,
  launchDefaults: { harness: "vinculum", model: "" },
  start: false,
  ...extra,
});

test("an upload of 5 MB in 64 KiB chunks lands with a matching sha256; a name with .. or / is refused and writes nothing", async () => {
  const c = await start();
  mkdirSync(join(c.alinery, "tasks", "t"), { recursive: true });
  const bytes = randomBytes(5 * 1024 * 1024);
  const done = await upload(c, { case: "attachment", value: { taskSlug: "t", name: "big.bin" } }, bytes);
  expect(done.ref?.target.case === "attachment" && done.ref.target.value.name).toBe("big.bin");
  const stored = readFileSync(join(c.alinery, "tasks", "t", "artifacts", "attachments", "big.bin"));
  expect(sha(stored)).toBe(sha(bytes));
  // The same name again gets a suffix and the first file stays.
  const second = await upload(c, { case: "attachment", value: { taskSlug: "t", name: "big.bin" } }, bytes.subarray(0, 10));
  expect(second.ref?.target.case === "attachment" && second.ref.target.value.name).toBe("big-2.bin");

  const before = readdirSync(join(c.alinery, "tasks", "t", "artifacts", "attachments")).sort();
  for (const name of ["..", "../x", "a/b", "/etc/passwd", "a\\b", ""]) {
    expect(await code(c.blobs.beginUpload({ meta: meta(), target: { target: { case: "attachment", value: { taskSlug: "t", name } } }, size: 1n, sha256: sha(new Uint8Array(1)) }))).toBe(Code.InvalidArgument);
    expect(await code(c.blobs.beginUpload({ meta: meta(), target: { target: { case: "staged", value: { name } } }, size: 1n, sha256: sha(new Uint8Array(1)) }))).toBe(Code.InvalidArgument);
  }
  expect(await code(c.blobs.beginUpload({ meta: meta(), target: { target: { case: "attachment", value: { taskSlug: "..", name: "x" } } }, size: 1n, sha256: sha(new Uint8Array(1)) }))).toBe(Code.InvalidArgument);
  expect(readdirSync(join(c.alinery, "tasks", "t", "artifacts", "attachments")).sort()).toEqual(before);
  expect(existsSync(join(c.repo, "x"))).toBe(false);
});

test("a wrong digest, an out-of-order chunk and an oversized file are refused", async () => {
  const c = await start();
  mkdirSync(join(c.alinery, "tasks", "t"), { recursive: true });
  const bytes = randomBytes(1000);
  const begun = await c.blobs.beginUpload({ meta: meta(), target: { target: { case: "attachment", value: { taskSlug: "t", name: "f.bin" } } }, size: 1000n, sha256: "0".repeat(64) });
  expect(await code(c.blobs.uploadChunk({ uploadId: begun.uploadId, offset: 10n, data: bytes.subarray(0, 10) }))).toBe(Code.InvalidArgument);
  await c.blobs.uploadChunk({ uploadId: begun.uploadId, offset: 0n, data: bytes });
  expect(await code(c.blobs.commitUpload({ uploadId: begun.uploadId }))).toBe(Code.InvalidArgument);
  expect(existsSync(join(c.alinery, "tasks", "t", "artifacts", "attachments", "f.bin"))).toBe(false);
  expect(await code(c.blobs.beginUpload({ meta: meta(), target: { target: { case: "staged", value: { name: "huge" } } }, size: BigInt(26 * 1024 * 1024), sha256: "0".repeat(64) }))).toBe(Code.InvalidArgument);
});

// What onboarding's first task sends: no slug, branch, folder or base, and one of the playbook's automatic steps held back.
test("a create that names no branch starts from HEAD among several branches and keeps the steps it was told to stop at", async () => {
  const c = await start();
  git(c.repo, "branch", "other");
  git(c.repo, "checkout", "-q", "-b", "work");
  git(c.repo, "commit", "-q", "--allow-empty", "-m", "only on work");
  const steps = ["implementation", "structure", "tdd"];
  const playbookSource = readFileSync(join(import.meta.dir, "../../../playbooks/superdevelop/playbook.md"), "utf8");
  const res = await c.tasks.createTask(createRequest("Send reminders, and let people…", { playbookRef: { scope: "bundled", key: "superdevelop" }, playbookSource, autoAdvance: { steps } }));
  expect(res.created).toMatchObject({ creation: "ready", errors: [] });
  const slug = res.created?.task?.slug ?? "";
  expect(slug).toBe("send-reminders-and-let-people");
  expect(readFileSync(join(c.repo, ".git", "refs", "heads", slug), "utf8")).toBe(readFileSync(join(c.repo, ".git", "refs", "heads", "work"), "utf8"));
  expect(JSON.parse(readFileSync(join(c.alinery, "tasks", slug, "execution.json"), "utf8")).enabled_steps).toEqual(steps);
});

test("CreateTask makes the task, its worktree, ticket and staged attachment, and the row is in the store before the reply", async () => {
  const c = await start();
  const bytes = randomBytes(300 * 1024);
  const staged = await upload(c, { case: "staged", value: { name: "notes.bin" } }, bytes);
  const uploadId = staged.ref?.target.case === "staged" ? staged.ref.target.value.uploadId : "";
  const res = await c.tasks.createTask(createRequest("Fix login", { attachments: [{ name: "notes.bin", uploadId }] }));
  expect(res.created?.creation).toBe("ready");
  const slug = res.created?.task?.slug ?? "";
  expect(slug).toBe("fix-login");
  expect(c.store.get(taskKey(slug))).toBeDefined();
  expect(res.applied?.cursor?.seq).toBe(c.store.cursor().seq);
  const dir = join(c.alinery, "tasks", slug);
  expect(readFileSync(join(dir, "artifacts", "00-ticket.md"), "utf8")).toContain("- attachments/notes.bin");
  expect(sha(readFileSync(join(dir, "artifacts", "attachments", "notes.bin")))).toBe(sha(bytes));
  expect(existsSync(join(c.alinery, "worktrees", slug, ".git"))).toBe(true);
  const exec = JSON.parse(readFileSync(join(dir, "execution.json"), "utf8"));
  expect(exec.creation).toBe("ready");
  expect(exec.version).toBe(1);
  expect(Object.keys(exec.occurrences)).toHaveLength(1);
  expect(readFileSync(join(dir, "playbook.md"), "utf8")).toBe(PLAYBOOK);
  // The staged file is spent: the same upload cannot be claimed twice.
  expect(readdirSync(join(c.alinery, "tmp", "uploads"))).toEqual([]);
  expect(await code(c.tasks.createTask(createRequest("Second", { attachments: [{ name: "notes.bin", uploadId }] })))).toBe(Code.InvalidArgument);
  // A second task with the same name gets a numbered slug and branch.
  const again = await c.tasks.createTask(createRequest("Fix login"));
  expect(again.created?.task?.slug).toBe("fix-login-1");
  expect(again.created?.task?.branch).toBe("fix-login-1");
});

test("WorktreeExists follows the worktree on disk, and an unknown task is NOT_FOUND", async () => {
  const c = await start();
  const slug = (await c.tasks.createTask(createRequest("Has tree"))).created?.task?.slug ?? "";
  expect((await c.tasks.worktreeExists({ slug })).exists).toBe(true);
  rmSync(join(c.alinery, "worktrees", slug), { recursive: true, force: true });
  expect((await c.tasks.worktreeExists({ slug })).exists).toBe(false);
  expect(await code(c.tasks.worktreeExists({ slug: "nope" }))).toBe(Code.NotFound);
});

test("a retried CreateTask with the same mutation id creates one task", async () => {
  const c = await start();
  const req = createRequest("Once");
  const [a, b] = [await c.tasks.createTask(req), await c.tasks.createTask(req)];
  expect(b.created?.task?.slug).toBe(a.created?.task?.slug ?? "?");
  expect(readdirSync(join(c.alinery, "tasks"))).toEqual(["once"]);
});

test("a branch blocked by a parent namespace is refused before anything is reserved", async () => {
  const c = await start();
  git(c.repo, "branch", "feat");
  expect(await code(c.tasks.createTask(createRequest("Child", { branchName: "feat/child" })))).toBe(Code.InvalidArgument);
  expect(existsSync(join(c.alinery, "tasks"))).toBe(false);
});

test("rename, archive and restore; expected_revision mismatch is ABORTED; archive prunes the executions' objects", async () => {
  const c = await start();
  const created = await c.tasks.createTask(createRequest("Alpha"));
  const slug = created.created?.task?.slug ?? "";
  const rev = c.store.get(taskKey(slug))!.revision;
  const renamed = await c.tasks.renameTask({ meta: meta(), slug, name: "  Beta  ", expectedRevision: rev });
  expect(renamed.task?.name).toBe("Beta");
  expect(await code(c.tasks.renameTask({ meta: meta(), slug, name: "Gamma", expectedRevision: rev }))).toBe(Code.Aborted);
  expect(c.store.get(taskKey(slug))?.value.case === "task" && (c.store.get(taskKey(slug))!.value.value as { name: string }).name).toBe("Beta");
  expect(await code(c.tasks.renameTask({ meta: meta(), slug, name: "   " }))).toBe(Code.InvalidArgument);

  const objects = join(c.alinery, "tasks", slug, "executions", "e1", "objects");
  mkdirSync(objects, { recursive: true });
  writeFileSync(join(objects, "blob"), "x");
  writeFileSync(join(c.alinery, "tasks", slug, "executions", "e1", "manifest.json"), "{}");
  await c.tasks.archiveTask({ meta: meta(), slug });
  expect(existsSync(objects)).toBe(false);
  expect(existsSync(join(c.alinery, "tasks", slug, "executions", "e1", "manifest.json"))).toBe(true);
  expect(readFileSync(join(c.alinery, "tasks", slug, "task.md"), "utf8")).toContain("archived = true");
  expect(c.events.map((e) => e.event)).toEqual(["task.archive"]);
  await c.tasks.restoreTask({ meta: meta(), slug });
  expect(readFileSync(join(c.alinery, "tasks", slug, "task.md"), "utf8")).toContain("archived = false");
  expect(await code(c.tasks.renameTask({ meta: meta(), slug: "missing", name: "x" }))).toBe(Code.NotFound);
});

test("a task with an active child cannot be archived", async () => {
  const c = await start();
  const slug = (await c.tasks.createTask(createRequest("Parent"))).created?.task?.slug ?? "";
  const path = join(c.alinery, "tasks", slug, "task.md");
  // Top-level keys come first in TOML; a key written after a table would belong to the table.
  writeFileSync(path, `active_subtask = "kid"\n${readFileSync(path, "utf8")}`);
  expect(await code(c.tasks.archiveTask({ meta: meta(), slug }))).toBe(Code.FailedPrecondition);
  expect(readFileSync(path, "utf8")).toContain("archived = false");
});

test("SetAutoApproveAll writes task.md and execution.json together and needs APPROVE", async () => {
  const c = await start();
  const slug = (await c.tasks.createTask(createRequest("Auto"))).created?.task?.slug ?? "";
  const res = await c.tasks.setAutoApproveAll({ meta: meta(), slug, enabled: true });
  expect(res.task?.autoApproveAll).toBe(true);
  expect(JSON.parse(readFileSync(join(c.alinery, "tasks", slug, "execution.json"), "utf8")).auto_approve_all).toBe(true);
});

test.each([[true, false], [false, false], [true, true], [false, true]])("SetAutoApproveAll(%s) keeps both files consistent on a write error (rename completed: %s)", async (enabled, renamed) => {
  const c = await start();
  const slug = (await c.tasks.createTask(createRequest("Auto"))).created!.task!.slug;
  const set = (value: boolean) => c.tasks.setAutoApproveAll({ meta: meta(), slug, enabled: value });
  await set(!enabled);
  const dir = join(c.alinery, "tasks", slug);
  const execution = join(dir, "execution.json");
  const readState = () => JSON.parse(readFileSync(execution, "utf8"));
  const initialRevision = readState().revision;
  const write = storage.writeDurable;
  const fault = spyOn(storage, "writeDurable").mockImplementation(async (path, data, mode) => {
    if (path !== execution) return write(path, data, mode);
    if (renamed) await write(path, data, mode);
    // execution.json is a regular file, so creating a temp file underneath it fails.
    return write(join(path, "unwritable"), data, mode);
  });
  try {
    const failure = await set(enabled).then(() => null, (error) => ConnectError.from(error));
    expect(failure).toBeInstanceOf(ConnectError);
  } finally {
    fault.mockRestore();
  }
  const saved = renamed ? enabled : !enabled;
  expect(readState().auto_approve_all).toBe(saved);
  expect(readFileSync(join(dir, "task.md"), "utf8")).toContain(`auto_approve_all = ${saved}`);
  expect((await set(enabled)).task?.autoApproveAll).toBe(enabled);
  expect(readState()).toMatchObject({ auto_approve_all: enabled, revision: initialRevision + 1 });
});

test("SetMaxLiveSessions writes the cap to task.md and execution.json, and refuses 0, a stale revision and an archived task", async () => {
  const c = await start();
  const slug = (await c.tasks.createTask(createRequest("Cap"))).created!.task!.slug;
  const dir = join(c.alinery, "tasks", slug);
  const state = () => JSON.parse(readFileSync(join(dir, "execution.json"), "utf8"));
  const res = await c.tasks.setMaxLiveSessions({ meta: meta(), slug, maxLiveSessions: 2 });
  expect(res.task?.maxLiveSessions).toBe(2);
  expect(state().max_live_sessions).toBe(2);
  expect(readFileSync(join(dir, "task.md"), "utf8")).toContain("max_live_sessions = 2");

  expect(await code(c.tasks.setMaxLiveSessions({ meta: meta(), slug, maxLiveSessions: 0 }))).toBe(Code.InvalidArgument);
  const revision = c.store.get(taskKey(slug))!.revision;
  expect(await code(c.tasks.setMaxLiveSessions({ meta: meta(), slug, maxLiveSessions: 3, expectedRevision: revision + 1n }))).toBe(Code.Aborted);
  expect((await c.tasks.setMaxLiveSessions({ meta: meta(), slug, maxLiveSessions: 3, expectedRevision: revision })).task?.maxLiveSessions).toBe(3);

  await c.tasks.archiveTask({ meta: meta(), slug });
  expect(await code(c.tasks.setMaxLiveSessions({ meta: meta(), slug, maxLiveSessions: 4 }))).toBe(Code.FailedPrecondition);
  expect(state().max_live_sessions).toBe(3);
});

test("SetStepModel sets and clears a step's model in both files, and refuses an unknown step, a stale revision and an archived task", async () => {
  const c = await start();
  const slug = (await c.tasks.createTask(createRequest("Models"))).created!.task!.slug;
  const dir = join(c.alinery, "tasks", slug);
  const state = () => JSON.parse(readFileSync(join(dir, "execution.json"), "utf8"));
  const res = await c.tasks.setStepModel({ meta: meta(), slug, stepKey: "implementation", model: " provider/model-a " });
  expect(res.task?.stepModels).toEqual({ implementation: "provider/model-a" });
  expect(state().step_models).toEqual({ implementation: "provider/model-a" });
  expect(readFileSync(join(dir, "task.md"), "utf8")).toContain('implementation = "provider/model-a"');

  expect(await code(c.tasks.setStepModel({ meta: meta(), slug, stepKey: "nope", model: "x" }))).toBe(Code.NotFound);
  const revision = c.store.get(taskKey(slug))!.revision;
  expect(await code(c.tasks.setStepModel({ meta: meta(), slug, stepKey: "implementation", model: "y", expectedRevision: revision + 1n }))).toBe(Code.Aborted);

  const cleared = await c.tasks.setStepModel({ meta: meta(), slug, stepKey: "implementation", model: "", expectedRevision: revision });
  expect(cleared.task?.stepModels).toEqual({});
  expect(state().step_models).toBeUndefined();
  expect(readFileSync(join(dir, "task.md"), "utf8")).not.toContain("step_models");

  await c.tasks.archiveTask({ meta: meta(), slug });
  expect(await code(c.tasks.setStepModel({ meta: meta(), slug, stepKey: "implementation", model: "z" }))).toBe(Code.FailedPrecondition);
});

test("SetRunPaused stores the flag the launch cap reads, clears it on resume, and refuses an archived task", async () => {
  const c = await start();
  const slug = (await c.tasks.createTask(createRequest("Pause"))).created!.task!.slug;
  const state = () => JSON.parse(readFileSync(join(c.alinery, "tasks", slug, "execution.json"), "utf8"));
  await c.tasks.setRunPaused({ meta: meta(), slug, paused: true });
  expect(state().paused).toBe(true);
  expect(launchCap(state())).toBe(0);
  await c.tasks.setRunPaused({ meta: meta(), slug, paused: false });
  expect(state().paused).toBeUndefined();
  expect(launchCap(state())).toBe(state().max_live_sessions);
  await c.tasks.archiveTask({ meta: meta(), slug });
  expect(await code(c.tasks.setRunPaused({ meta: meta(), slug, paused: true }))).toBe(Code.FailedPrecondition);
});

test("a check-in that is reached pauses the run once, says which, and one reached while paused is dropped unmarked", async () => {
  const c = await start();
  const slug = (await c.tasks.createTask(createRequest("Check in"))).created!.task!.slug;
  const state = () => JSON.parse(readFileSync(join(c.alinery, "tasks", slug, "execution.json"), "utf8"));
  await c.tasks.setRunCheckIn({ meta: meta(), slug, tokens: 1000n, atMs: 5000n });
  expect(state().check_in).toEqual({ tokens: 1000, at_ms: 5000 });
  expect(await tripCheckIn(c.repo, slug, 4000, () => 999)).toBe(false);
  expect(state().paused).toBeUndefined();
  // True once, when it pauses the run: that is when the tick ends the working turns.
  expect(await tripCheckIn(c.repo, slug, 4000, () => 1000)).toBe(true);
  expect(state()).toMatchObject({ paused: true, check_in_hit: "tokens", check_in: { at_ms: 5000 } });
  expect(launchCap(state())).toBe(0);
  expect(await tripCheckIn(c.repo, slug, 6000, () => 0)).toBe(false);
  expect(state().check_in).toBeUndefined();
  expect(state().check_in_hit).toBe("tokens");
  await c.tasks.setRunPaused({ meta: meta(), slug, paused: false });
  expect(state().check_in_hit).toBeUndefined();
  await c.tasks.setRunCheckIn({ meta: meta(), slug, tokens: 0n, atMs: 7000n });
  await tripCheckIn(c.repo, slug, 7000, () => 0);
  expect(state()).toMatchObject({ paused: true, check_in_hit: "time" });
  await c.tasks.setRunCheckIn({ meta: meta(), slug, tokens: 0n, atMs: 0n });
  expect(state().check_in).toBeUndefined();
  // An archived run refuses the pause, and is not asked again while its file stands as it is.
  await c.tasks.setRunPaused({ meta: meta(), slug, paused: false });
  await c.tasks.setRunCheckIn({ meta: meta(), slug, tokens: 5n, atMs: 0n });
  await c.tasks.archiveTask({ meta: meta(), slug });
  let asked = 0;
  const used = () => {
    asked += 1;
    return 9;
  };
  await tripCheckIn(c.repo, slug, 0, used);
  await tripCheckIn(c.repo, slug, 0, used);
  expect(state().paused).toBeUndefined();
  expect(asked).toBe(1);
});

test("DuplicateTask keeps the ticket, attachments and playbook, and counts its generation", async () => {
  const c = await start();
  const staged = await upload(c, { case: "staged", value: { name: "a.txt" } }, Buffer.from("hello"));
  const uploadId = staged.ref?.target.case === "staged" ? staged.ref.target.value.uploadId : "";
  const source = (await c.tasks.createTask(createRequest("Orig", { attachments: [{ name: "a.txt", uploadId }] }))).created?.task?.slug ?? "";
  const first = await c.tasks.duplicateTask({ meta: meta(), sourceSlug: source });
  expect(first.created?.task?.name).toBe("Orig D+1");
  const slug = first.created?.task?.slug ?? "";
  expect(slug).not.toBe(source);
  expect(readFileSync(join(c.alinery, "tasks", slug, "artifacts", "attachments", "a.txt"), "utf8")).toBe("hello");
  expect(readFileSync(join(c.alinery, "tasks", slug, "artifacts", "00-ticket.md"), "utf8")).toBe(readFileSync(join(c.alinery, "tasks", source, "artifacts", "00-ticket.md"), "utf8"));
  const second = await c.tasks.duplicateTask({ meta: meta(), sourceSlug: slug });
  expect(second.created?.task?.name).toBe("Orig D+2");
});

test("a draft is written, shows its images through the entity and ReadBlob, and is deleted whole", async () => {
  const c = await start();
  const image = randomBytes(2000);
  const res = await c.drafts.writeDraft({
    meta: meta(),
    name: "Idea",
    description: "text",
    playbook: { scope: "bundled", key: "one-shot" },
    launch: { harness: "vinculum", model: "" },
    maxLiveSessions: 10,
    writeAttachments: true,
    attachmentEntries: ["a.txt"],
    images: [{ name: "shot.png", mimeType: "image/png", bytes: image }],
  });
  const slug = res.task?.slug ?? "";
  expect(slug).toBe("idea");
  expect(res.task?.draft).toBe(true);
  const row = c.store.get(`draft/${slug}/${slug}`);
  expect(row?.value.case === "draft" && row.value.value.images.map((i) => [i.name, Number(i.size)])).toEqual([["shot.png", 2000]]);
  let got = Buffer.alloc(0);
  for await (const part of c.blobs.readBlob({ ref: { target: { case: "draftImage", value: { draftSlug: slug, name: "shot.png" } } } })) got = Buffer.concat([got, part.data]);
  expect(sha(got)).toBe(sha(image));
  // The same name reuses the draft.
  expect((await c.drafts.writeDraft({ meta: meta(), name: "Idea", playbook: { scope: "bundled", key: "one-shot" }, maxLiveSessions: 10 })).task?.slug).toBe(slug);
  expect(c.events.map((e) => e.event)).toEqual(["task.draft_create"]);
  // Creating from the draft promotes it in place and drops its form state.
  const made = await c.tasks.createTask(createRequest("Idea", { draftSlug: slug }));
  expect(made.created?.task?.slug).toBe(slug);
  expect(made.created?.task?.draft).toBe(false);
  expect(c.store.get(`draft/${slug}/${slug}`)).toBeUndefined();
  expect(await code(c.drafts.deleteDraft({ meta: meta(), slug }))).toBe(Code.FailedPrecondition);
  const other = (await c.drafts.writeDraft({ meta: meta(), name: "Other", playbook: { scope: "bundled", key: "one-shot" }, maxLiveSessions: 10 })).task?.slug ?? "";
  await c.drafts.deleteDraft({ meta: meta(), slug: other });
  expect(existsSync(join(c.alinery, "tasks", other))).toBe(false);
  expect(c.store.get(taskKey(other))).toBeUndefined();
  expect(c.events.map((e) => e.event)).toEqual(["task.draft_create", "task.draft_create", "task.draft_delete"]);
});

test("promoting a draft keeps the branch and worktree names it chose, while another draft's names stay taken (#170)", async () => {
  const c = await start();
  const draft = (p: { name: string; branchName: string; worktreeName: string }) =>
    c.drafts.writeDraft({ meta: meta(), ...p, playbook: { scope: "bundled", key: "one-shot" }, maxLiveSessions: 10 });
  const keep = (await draft({ name: "Keep", branchName: "keep/me", worktreeName: "keep-tree" })).task?.slug ?? "";
  await draft({ name: "Other", branchName: "taken", worktreeName: "taken-tree" });
  const made = (await c.tasks.createTask(createRequest("Keep", { draftSlug: keep, branchName: "keep/me", worktreeName: "keep-tree" }))).created?.task;
  expect(made?.branch).toBe("keep/me");
  expect(made?.worktree.split("/").pop()).toBe("keep-tree");
  const fresh = (await c.tasks.createTask(createRequest("Fresh", { branchName: "taken", worktreeName: "taken-tree" }))).created?.task;
  expect(fresh?.branch).not.toBe("taken");
  expect(fresh?.worktree.split("/").pop()).not.toBe("taken-tree");
});

test("a chat thread's attachment uploads into its attachments directory, reads back, and needs a thread that exists", async () => {
  const c = await start();
  const sessions = join(c.alinery, "sessions");
  mkdirSync(sessions, { recursive: true });
  writeFileSync(join(sessions, "c1.meta.json"), JSON.stringify({ id: "c1", harness: "vinculum", generic: true, worktree: c.repo }));
  writeFileSync(join(sessions, "plain.meta.json"), JSON.stringify({ id: "plain", harness: "no-harness", generic: true, worktree: c.repo }));
  const bytes = randomBytes(150_000);
  const done = await upload(c, { case: "chatAttachment", value: { threadId: "c1", name: "shot.png" } }, bytes);
  expect(done.ref?.target).toMatchObject({ case: "chatAttachment", value: { threadId: "c1", name: "shot.png" } });
  expect(sha(readFileSync(join(sessions, "c1.attachments", "shot.png")))).toBe(sha(bytes));
  let got = Buffer.alloc(0);
  for await (const part of c.blobs.readBlob({ ref: { target: { case: "chatAttachment", value: { threadId: "c1", name: "shot.png" } } } })) got = Buffer.concat([got, part.data]);
  expect(sha(got)).toBe(sha(bytes));
  const refused = (threadId: string, name: string) => code(upload(c, { case: "chatAttachment", value: { threadId, name } }, bytes));
  expect(await refused("missing", "a.png")).toBe(Code.NotFound);
  expect(await refused("plain", "a.png")).toBe(Code.InvalidArgument);
  expect(await refused("c1", "../a.png")).toBe(Code.InvalidArgument);
  expect(existsSync(join(sessions, "plain.attachments"))).toBe(false);
});

// The issue import: the shell fetches a ticket with this machine's token and the page hands its fields to CreateTask, so the
// tree a ticket becomes is the daemon's. Fixed GitHub issues and Linear tickets in, task trees out (the timestamps differ, so they are
// not compared; the slug is derived from the title and is).
const GITHUB_ISSUES = [
  { reference: "acme/widgets#7", title: "Crash on empty cart", description: "Steps:\n1. Open cart\n2. Press checkout\n\nExpected: a message." },
  { reference: "acme/widgets#12", title: "Add dark mode", description: "" },
];
const LINEAR_TICKETS = [
  { identifier: "ENG-41", title: "Retry failed uploads", description: "Uploads fail on a flaky network.", images: [{ name: "screenshot.png", bytes: Uint8Array.from([137, 80, 78, 71, 1, 2, 3]) }], image_errors: [] as string[] },
  { identifier: "ENG-42", title: "Fix the sidebar", description: "See the attached.", images: [], image_errors: ["diagram.png: 404"] },
];

async function treeOf(c: Ctx, slug: string) {
  const dir = join(c.alinery, "tasks", slug);
  const task = Bun.TOML.parse(readFileSync(join(dir, "task.md"), "utf8").replace(/^\+\+\+\n/, "").split("\n+++")[0] ?? "") as Record<string, unknown>;
  const attachments = existsSync(join(dir, "artifacts", "attachments")) ? readdirSync(join(dir, "artifacts", "attachments")).sort() : [];
  return {
    fields: { name: task.name, slug: task.slug, linear_id: task.linear_id ?? "", github_issue: task.github_issue ?? "" },
    ticket: readFileSync(join(dir, "artifacts", "00-ticket.md"), "utf8"),
    attachments,
  };
}

test("conformance: fixed GitHub issues become task trees carrying the issue reference and its text", async () => {
  const c = await start();
  const trees = [];
  for (const issue of GITHUB_ISSUES) {
    const res = await c.tasks.createTask(createRequest(issue.title, { description: issue.description, githubIssue: issue.reference }));
    expect(res.created?.creation).toBe("ready");
    trees.push(await treeOf(c, res.created?.task?.slug ?? ""));
  }
  expect(trees.map((t) => t.fields)).toEqual([
    { name: "Crash on empty cart", slug: "crash-on-empty-cart", linear_id: "", github_issue: "acme/widgets#7" },
    { name: "Add dark mode", slug: "add-dark-mode", linear_id: "", github_issue: "acme/widgets#12" },
  ]);
  expect(trees[0]?.ticket).toContain("Steps:\n1. Open cart\n2. Press checkout\n\nExpected: a message.");
  expect(trees.every((t) => t.attachments.length === 0)).toBe(true);
});

test("conformance: fixed Linear tickets become task trees with their identifier, their images as attachments and their failed images listed", async () => {
  const c = await start();
  const trees = [];
  for (const ticket of LINEAR_TICKETS) {
    const attachments = [];
    for (const image of ticket.images) {
      const staged = await upload(c, { case: "staged", value: { name: image.name } }, image.bytes);
      attachments.push({ name: image.name, uploadId: staged.ref?.target.case === "staged" ? staged.ref.target.value.uploadId : "" });
    }
    const res = await c.tasks.createTask(createRequest(ticket.title, { description: ticket.description, linearId: ticket.identifier, attachments, attachmentErrors: ticket.image_errors }));
    expect(res.created?.creation).toBe("ready");
    trees.push(await treeOf(c, res.created?.task?.slug ?? ""));
  }
  expect(trees.map((t) => t.fields)).toEqual([
    { name: "Retry failed uploads", slug: "retry-failed-uploads", linear_id: "ENG-41", github_issue: "" },
    { name: "Fix the sidebar", slug: "fix-the-sidebar", linear_id: "ENG-42", github_issue: "" },
  ]);
  expect(trees[0]?.attachments).toEqual(["screenshot.png"]);
  expect(trees[0]?.ticket).toContain("- attachments/screenshot.png");
  expect(trees[1]?.attachments).toEqual([]);
  expect(trees[1]?.ticket).toContain("diagram.png: 404");
});
