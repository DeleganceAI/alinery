import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "bun:test";
import { Engine } from "playbook-engine/src/engine.ts";
import type { Harness, Launch, SessionId, SessionStatus } from "playbook-engine/src/harness.ts";
import type { Playbook } from "playbook-engine/src/playbook.ts";
import { PhaseBarrier } from "./phaseBarrier.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function writeArtifact(path: string, content: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

test("concurrent [write/bash, alinery_phase_complete] on a wildcard fan-out step captures every wildcard output", async () => {
  // Reproduces issue #461: required exact output already exists from an earlier turn;
  // in the final turn the model emits parallel [bash/write writing wildcard members, alinery_phase_complete].
  const root = mkdtempSync(join(tmpdir(), "phase-barrier-"));
  dirs.push(root);
  const artifactsDir = join(root, "artifacts");
  const historyDir = join(root, "history");
  mkdirSync(artifactsDir, { recursive: true });
  mkdirSync(historyDir, { recursive: true });

  const pb: Playbook = {
    key: "fanout-race",
    title: "Fan-Out Race",
    description: "Reproduces parallel write + alinery_phase_complete.",
    defaultModel: "",
    defaultHarness: "vinculum",
    steps: [
      {
        key: "propose-solutions",
        title: "Propose Solutions",
        short: "propose",
        inputs: [{ path: "ticket.md", mode: "single" }],
        outputs: [
          { path: "solution-options.md", required: true },
          { path: "architecture-requests/*.md" },
        ],
        model: "",
        harness: "",
        isCodingStep: false,
        autoAdvanceDefault: true,
        prompt: "Propose options.",
      },
      {
        key: "design-architecture",
        title: "Design Architecture",
        short: "design",
        inputs: [{ path: "architecture-requests/*.md", mode: "each" }],
        outputs: [{ path: "architecture.md" }],
        model: "",
        harness: "",
        isCodingStep: false,
        autoAdvanceDefault: true,
        prompt: "Design.",
      },
    ],
  };

  const launches: Launch[] = [];
  const statuses = new Map<SessionId, SessionStatus>();
  let nextId = 0;
  const harness: Harness = {
    async start(launch: Launch) {
      const id = `s${++nextId}`;
      launches.push(launch);
      statuses.set(id, { kind: "running" });
      return id;
    },
    async resume(id: SessionId) {
      statuses.set(id, { kind: "running" });
      return id;
    },
    async status(id: SessionId) {
      return statuses.get(id) ?? { kind: "exited", exitCode: 0 };
    },
    async stop(id: SessionId) {
      statuses.set(id, { kind: "exited", exitCode: 0 });
    },
    async send() {},
  };

  const engine = Engine.open({
    playbook: pb,
    harness,
    cwd: root,
    artifactsDir,
    historyDir,
    load: () => undefined,
    save: () => {},
    maxLiveSessions: 10,
  });

  const ticketPath = join(root, "ticket.md");
  writeArtifact(ticketPath, "Design three architectures.");
  engine.seed([{ role: "ticket.md", path: ticketPath }]);
  await engine.tick();

  expect(launches).toHaveLength(1);
  const proposeLaunch = launches[0];
  const conversationId = "conv-propose";

  // Earlier turn already wrote the required exact output.
  writeArtifact(proposeLaunch.outputs["solution-options.md"], "# Options\nSOL-A, SOL-B, SOL-C\n");

  const barrier = new PhaseBarrier({ initialYieldMs: 25, settlePollMs: 10 });
  const wildcardPattern = proposeLaunch.outputs["architecture-requests/*.md"];

  // Same assistant turn: sibling mutating tool writes 3 wildcard fan-out files asynchronously
  // while `alinery_phase_complete` fires concurrently (even slightly ahead of the write registering).
  const [writeDone, completionReply] = await Promise.all([
    (async () => {
      // Simulate sibling tool starting a few ms after alinery_phase_complete entered execute().
      await new Promise((r) => setTimeout(r, 8));
      return barrier.track(conversationId, async () => {
        await new Promise((r) => setTimeout(r, 40));
        for (const name of ["SOL-A", "SOL-B", "SOL-C"]) {
          writeArtifact(wildcardPattern.replace("*", name), `# ${name}\nSpec.\n`);
        }
        return "wrote 3 fanout files";
      });
    })(),
    (async () => {
      await barrier.waitForMutating(conversationId);
      return proposeLaunch.requestCompletion();
    })(),
  ]);

  expect(writeDone).toBe("wrote 3 fanout files");
  expect(completionReply.kind).toBe("accepted");
  if (completionReply.kind !== "accepted") throw new Error("expected accepted");

  expect(completionReply.published).toHaveLength(4);
  const receiptRoles = (engine.state.executions.get(proposeLaunch.executionId)?.receipt ?? []).map((o) => o.role).sort();
  expect(receiptRoles).toEqual([
    "architecture-requests/SOL-A.md",
    "architecture-requests/SOL-B.md",
    "architecture-requests/SOL-C.md",
    "solution-options.md",
  ]);

  // Tick scheduler after confirmed stop -> all 3 downstream `design-architecture` workers launch.
  await engine.tick();
  await engine.tick();
  const designLaunches = launches.filter((l) => l.step === "design-architecture");
  expect(designLaunches).toHaveLength(3);
  expect(barrier.pendingCount(conversationId)).toBe(0);
});

test("mutating tools in another conversation do not block phase completion", async () => {
  const barrier = new PhaseBarrier({ initialYieldMs: 10, settlePollMs: 5 });
  let releaseOther!: () => void;
  const otherTask = barrier.track(
    "conv-other",
    () =>
      new Promise<void>((resolve) => {
        releaseOther = resolve;
      }),
  );

  const started = Date.now();
  await barrier.waitForMutating("conv-mine");
  const elapsed = Date.now() - started;

  expect(elapsed).toBeLessThan(200);
  expect(barrier.pendingCount("conv-other")).toBe(1);
  expect(barrier.pendingCount("conv-mine")).toBe(0);

  releaseOther();
  await otherTask;
  expect(barrier.pendingCount("conv-other")).toBe(0);
});

test("rejected, synchronously throwing, and timed-out mutating promises never wedge or cause unhandled rejections", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  try {
    const barrier = new PhaseBarrier({ initialYieldMs: 10, settlePollMs: 5, maxWaitMs: 60 });

    // 1. Async rejection: propagates to caller, settles barrier cleanly, no unhandledRejection.
    const rejecting = barrier.track("conv-err", async () => {
      await new Promise((r) => setTimeout(r, 20));
      throw new Error("bash exit 1");
    });
    const waitAfterReject = barrier.waitForMutating("conv-err");
    await expect(rejecting).rejects.toThrow("bash exit 1");
    await waitAfterReject;
    expect(barrier.pendingCount("conv-err")).toBe(0);

    // 2. Synchronous throw: rejected cleanly and leaves nothing pending.
    await expect(
      barrier.track("conv-sync", () => {
        throw new Error("sync boom");
      }),
    ).rejects.toThrow("sync boom");
    expect(barrier.pendingCount("conv-sync")).toBe(0);

    // 3. Long-running tool with maxWaitMs timeout: waitForMutating returns once cap expires without hanging.
    let releaseSlow!: () => void;
    const slow = barrier.track(
      "conv-slow",
      () =>
        new Promise<void>((resolve) => {
          releaseSlow = resolve;
        }),
    );
    const t0 = Date.now();
    await barrier.waitForMutating("conv-slow");
    expect(Date.now() - t0).toBeLessThan(300);
    releaseSlow();
    await slow;
    expect(barrier.pendingCount("conv-slow")).toBe(0);

    // 4. AbortSignal exits wait immediately.
    const ac = new AbortController();
    let releaseAborted!: () => void;
    const hung = barrier.track(
      "conv-abort",
      () =>
        new Promise<void>((resolve) => {
          releaseAborted = resolve;
        }),
    );
    setTimeout(() => ac.abort(new Error("cancelled")), 15);
    await barrier.waitForMutating("conv-abort", ac.signal);
    expect(ac.signal.aborted).toBe(true);
    releaseAborted();
    await hung;
    expect(barrier.pendingCount("conv-abort")).toBe(0);

    await new Promise((r) => setTimeout(r, 20));
    expect(unhandled).toEqual([]);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("main.ts wires all built-in mutating tools and requestPhase through phaseBarrier", () => {
  const source = readFileSync(new URL("../main.ts", import.meta.url), "utf8");
  expect(source).toContain("const phaseBarrier = new PhaseBarrier()");
  expect(source).toContain("phaseBarrier.track(api.conversationId, () => fileWrite.execute(args, api, ctx))");
  expect(source).toContain("phaseBarrier.wrapMutatingTool(tools.edit)");
  expect(source).toContain("phaseBarrier.wrapMutatingTool(createBashTool())");
  expect(source).toContain("phaseBarrier.wrapMutatingTool(tools.astEdit)");
  expect(source).toContain("await phaseBarrier.waitForMutating(api.conversationId, ctx?.abortSignal)");
});
