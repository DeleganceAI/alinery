import { expect, it } from "vitest";
import { homeBoard, homeDocuments, homeRuns, recentChats } from "./homeModel";
import { sessionListItemKey } from "./sessionAttention";
import type { AgentState, BoardTask, ChatThread, SessionListItem, SessionObservation } from "./types";
import { executionRecord, executionReply } from "./views/executionTestFixture";

const task = (slug: string, updated = 1, repo_path = "/r") => ({ slug, name: slug, updated, repo_path }) as BoardTask;
const session = (id: string, task_slug = "t"): SessionListItem => ({
  id,
  task_slug,
  repo_path: "/r",
  task_name: task_slug,
  task_worktree: "/w",
  worktree: "/w",
  created: 1,
  archived: false,
  phase: "worker",
  harness: "vinculum",
  model: "",
  playbook: "retained",
  playbook_title: "Retained",
  step_title: "Worker",
  is_playbook_step: true,
  generic: false,
  harness_resume_token: "",
});
const live = (agent: AgentState): SessionObservation => ({
  lifecycle: { state: "live" },
  checkpoint: {},
  state: { process: { state: "alive" }, agent, playbook: { state: "in_progress" }, adapter: "vinculum", message_adapter: "unsupported", compactions: [], compactionFailure: null },
});

it("keeps parallel requests and work on one task row, excluding the asking steps from working", () => {
  const input = session("ask");
  const approval = session("approve");
  const busy = session("busy");
  const records = [input, approval, busy].map(({ id }) => executionRecord({ id, owner_session_id: id }));
  const result = homeRuns([task("t")], () => executionReply(records).state, [input, approval, busy], {
    [sessionListItemKey(input)]: live({ state: "waiting_for_input", correlation_id: "q" }),
    [sessionListItemKey(approval)]: live({ state: "waiting_for_approval", correlation_id: "a" }),
    [sessionListItemKey(busy)]: live({ state: "busy" }),
  });
  expect(result.running).toEqual([]);
  expect(result.needsYou).toEqual([
    {
      task: task("t"),
      asks: [
        { reason: "waiting_for_input", session: input, execution: records[0] },
        { reason: "waiting_for_approval", session: approval, execution: records[1] },
      ],
      working: [records[2]],
    },
  ]);
});

it("asks once per session for its most urgent reason, and once for the run's check-in", () => {
  const stuck = session("stuck");
  const failed = { ...session("failed"), exit_code: 1 };
  const state = executionReply([
    executionRecord({ id: "gate", ready: { revision: 1, endpoint: true, destinations: [], roles: [] } }),
    executionRecord({ id: "idle", owner_session_id: stuck.id, permission: { kind: "automatic" }, nudges_spent: true }),
    executionRecord({ id: "lost", owner_session_id: failed.id, lifecycle: "failed" }),
  ]).state;
  state.paused = true;
  state.check_in_hit = "tokens";
  const result = homeRuns([task("t")], () => state, [stuck, failed], { [sessionListItemKey(stuck)]: live({ state: "idle" }) });
  // The failed session is a failed exit and a failed step at once: still one ask.
  expect(result.needsYou[0].asks.map((ask) => [ask.reason, ask.session?.id, ask.execution?.id])).toEqual([
    ["failure", "failed", "lost"],
    ["review", undefined, "gate"],
    ["out_of_reminders", "stuck", "idle"],
    ["check_in", undefined, undefined],
  ]);
  expect(result.running).toEqual([]);
});

it("orders live requests before newer failures and newest first within a reason, including auxiliary sessions", () => {
  const items = ["old", "error", "new"].map((slug) => ({ ...session("aux", slug), generic: true, is_playbook_step: false }));
  const ask = live({ state: "waiting_for_input", correlation_id: "q" });
  const { needsYou } = homeRuns([task("old"), task("error", 3), task("new", 2)], () => undefined, items, {
    [sessionListItemKey(items[0])]: ask,
    [sessionListItemKey(items[1])]: live({ state: "errored", correlation_id: "e", reason: "failed" }),
    [sessionListItemKey(items[2])]: ask,
  });
  expect(needsYou.map((row) => row.task.slug)).toEqual(["new", "old", "error"]);
});

it("separates identical task and session ids across repos, and keeps a run between turns running with nothing working", () => {
  const step = executionRecord();
  const idle = session(step.owner_session_id);
  const other = task("t", 1, "/other");
  const state = executionReply([{ ...step, permission: { kind: "automatic" } }]).state;
  const result = homeRuns([task("t"), other], () => state, [idle], { [sessionListItemKey(idle)]: live({ state: "idle" }) });
  expect(result.needsYou).toEqual([]);
  expect(result.running).toMatchObject([
    { task: task("t"), working: [] },
    { task: other, working: [{ id: step.id }] },
  ]);
});

it("counts a step waiting for capacity as running, but not a held step or a paused run", () => {
  const queued = executionRecord({ lifecycle: "queued", owner_session_id: "" });
  const running = (state: ReturnType<typeof executionReply>["state"]) => homeRuns([task("t")], () => state, [], {}).running.length;
  expect(running(executionReply([queued]).state)).toBe(1);
  expect(running(executionReply([{ ...queued, start_requested: false }]).state)).toBe(0);
  expect(running({ ...executionReply([queued]).state, paused: true })).toBe(0);
});

it("does not ask for a review the engine is about to accept", () => {
  const ready = { revision: 1, endpoint: false, destinations: ["next"], roles: [] };
  const run = (extra: Parameters<typeof executionRecord>[0]) => homeRuns([task("t")], () => executionReply([executionRecord({ ready, ...extra })]).state, [], {});
  expect(run({ permission: { kind: "automatic" } })).toMatchObject({ needsYou: [], running: [{ working: [] }] });
  expect(run({ permission: { kind: "automatic" }, ready: { ...ready, endpoint: true } }).needsYou).toMatchObject([{ asks: [{ reason: "review" }] }]);
  expect(run({}).needsYou).toMatchObject([{ asks: [{ reason: "review" }] }]);
});

it("drops a dismissed error beside the run, but keeps one that holds a step", () => {
  const errored = live({ state: "errored", correlation_id: "e", reason: "failed" });
  const dismissed = { ...session("aux"), notification_suppression: { notice: "failure" as const, occurrence: "e" } };
  const observed = { [sessionListItemKey(dismissed)]: errored };
  expect(homeRuns([task("t")], () => undefined, [dismissed], observed).needsYou).toEqual([]);
  const state = executionReply([executionRecord({ owner_session_id: "aux" })]).state;
  expect(homeRuns([task("t")], () => state, [dismissed], observed).needsYou).toMatchObject([{ asks: [{ reason: "failure" }] }]);
});

it("needs a prompt for an idle locked step, but never calls a busy step out of reminders", () => {
  const locked = session("locked");
  const busy = session("busy");
  const active = executionRecord({ id: "active", owner_session_id: busy.id, permission: { kind: "automatic" }, nudges_spent: true });
  const state = executionReply([executionRecord({ owner_session_id: locked.id }), active]).state;
  const result = homeRuns([task("t")], () => state, [locked, busy], {
    [sessionListItemKey(locked)]: live({ state: "idle" }),
    [sessionListItemKey(busy)]: live({ state: "busy" }),
  });
  expect(result.needsYou).toMatchObject([{ asks: [{ reason: "waiting_for_input", session: { id: "locked" } }], working: [active] }]);
});

it("ignores completed work, superseded failures, archived sessions and a manual pause", () => {
  const state = executionReply([
    executionRecord({ lifecycle: "completed", receipt_id: "done", previous_session_ids: ["first"] }),
    executionRecord({ id: "archived", owner_session_id: "hidden", lifecycle: "failed" }),
  ]).state;
  state.paused = true;
  const items = [
    { ...session("first"), exit_code: 1 },
    { ...session("owner-a"), semantic: { phase_completed_at: 2 } },
    { ...session("hidden"), archived: true, exit_code: 1 },
  ];
  expect(homeRuns([task("t")], () => state, items, {})).toEqual({ needsYou: [], running: [] });
});

it("keeps sparse records from the old runner out of live work and recovery", () => {
  const old = executionRecord({ lifecycle: "failed" });
  Reflect.deleteProperty(old, "previous_session_ids");
  const state = { ...executionReply([old]).state, history_only: true };
  expect(homeRuns([task("t")], () => state, [session(old.owner_session_id)], {})).toEqual({ needsYou: [], running: [] });
});

it("ignores a late check-in after completion but keeps it while a successor is queued", () => {
  const done = executionRecord({ lifecycle: "completed", receipt_id: "done" });
  const queued = executionRecord({ id: "next", lifecycle: "queued", owner_session_id: "" });
  const state = { ...executionReply([done]).state, paused: true, check_in_hit: "time" as const };
  expect(homeRuns([task("t")], () => state, [], {}).needsYou).toEqual([]);
  state.executions = executionReply([done, { ...queued, start_requested: false }]).state.executions;
  expect(homeRuns([task("t")], () => state, [], {}).needsYou).toEqual([]);
  state.executions = executionReply([done, queued]).state.executions;
  expect(homeRuns([task("t")], () => state, [], {}).needsYou).toMatchObject([{ asks: [{ reason: "check_in" }] }]);
});

it("keeps unreadable repos visible, limits tasks to current rows and respects saved root pin order", () => {
  const current = { loaded: true, reachable: true, stale: false, settled: true };
  const repos = {
    "/r": current,
    "/other": current,
    "/loading": { loaded: false, reachable: false, stale: false, settled: false },
    "/down": { ...current, reachable: false, stale: true },
  };
  const tasks = [task("a"), task("b"), task("a", 1, "/other"), task("stale", 1, "/down"), { ...task("draft"), draft: true }, { ...task("old"), archived: true }];
  const pins = ["b", "old", "draft", "a"].map((taskSlug) => ({ taskSlug, repoKey: "/r", recognition: { taskName: "old name", repositoryName: "r", serverLabel: "local" } }));
  const result = homeBoard(["/r", "/loading", "/down", "/pending"], { tasks, repos, loaded: true }, pins);
  expect(result.unreadable).toEqual([
    { repo: "/loading", reason: "loading" },
    { repo: "/down", reason: "not_connected" },
    { repo: "/pending", reason: "loading" },
  ]);
  expect(result.tasks).toEqual([tasks[0], tasks[1]]);
  expect(result.pinned).toEqual([tasks[1], tasks[0]]);
});

it("sorts scoped chats by activity or creation, ignoring pins and leaving rail order intact", () => {
  const chat = (id: string, created: number, extra: Partial<ChatThread["session"]> = {}): ChatThread => ({
    repo_path: "/r",
    name: id,
    branch_label: "",
    checkout: true,
    session: { ...session(id), generic: true, created, ...extra },
  });
  const rail = [
    chat("pin", 2, { pinned: true }),
    chat("old", 5, { archived: true }),
    chat("new", 3),
    chat("active", 1, { activity_at: 4 }),
    { ...chat("other", 6), repo_path: "/other" },
  ];
  expect(recentChats(rail, new Set(["/r"])).map((c) => c.name)).toEqual(["active", "new", "pin"]);
  expect(rail[0].name).toBe("pin");
});

it("lists the newest written documents, without the ones pinned, the agent's comment copies and those still to come", () => {
  const file = (name: string, modified_at_ms: number | null) => ({ name, modified_at_ms, playbook_step: "", session_id: "", handoffs: [] });
  const held = [
    { repo: "/r", slug: "a", items: [file("1-plan.md", 10), file("1-plan.comments.md", 99), file("2-next.md", null)] },
    { repo: "/r", slug: "b", items: [file("1-plan.md", 30), file("notes/data.csv", 20)] },
  ];
  const tasks = [task("a"), task("b")];
  const pin = (taskSlug: string, name: string, repoKey = "/r") => ({ repoKey, taskSlug, name, taskName: `Saved ${taskSlug}` });
  const { pinned, recent } = homeDocuments(tasks, [...tasks, task("archived")], new Set(["/r"]), held, [
    pin("b", "1-plan.md"),
    pin("a", "2-next.md"),
    pin("archived", "old.md"),
    pin("gone", "x.md"),
    pin("a", "1-plan.md", "/down"),
  ]);
  expect(recent.map(({ slug, name }) => `${slug}/${name}`)).toEqual(["b/notes/data.csv", "a/1-plan.md"]);
  // A project that cannot be read says so once for all its work, so its pins are not listed.
  expect(pinned.map(({ slug, name, state, taskName }) => [`${slug}/${name}`, state, taskName])).toEqual([
    ["b/1-plan.md", "ready", "b"],
    ["a/2-next.md", "unavailable", "a"],
    ["archived/old.md", "loading", "archived"],
    ["gone/x.md", "unavailable", "Saved gone"],
  ]);
});
