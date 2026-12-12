import { create } from "@bufbuild/protobuf";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { SessionSchema } from "alinery-proto/alinery/v1/entities_pb";
import { afterEach, expect, it, vi } from "vitest";
import { daemonTransport } from "../daemon/transport";
import { cursor, daemonHarness, entity, put, scriptedSync, snapshot, untilAborted } from "../test/daemonHarness";
import { taskEntity } from "../test/sessionDaemon";
import { boardTaskOf, useBoardTask, useRepoBoard, useRepoLink, useRepoTasks, useSessionItems, useSessionItemsForTasks, useTaskActivityMap } from "./board";
import { acquireScope, REPO_SCOPE } from "./hooks";
import { showPendingTask } from "./pendingTasks";

vi.mock("../daemon/transport", () => ({ daemonTransport: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});
it("never labels old A rows as C across repo replacement and retains B's data", async () => {
  const counts: Record<string, number> = {};
  vi.mocked(daemonTransport).mockImplementation(
    (repo) =>
      daemonHarness({
        sync: scriptedSync(async function* (_req, _call, signal) {
          counts[repo] = (counts[repo] ?? 0) + 1;
          yield snapshot([taskEntity(repo, { name: repo, board: { sessionCount: 0n } })], 1);
          await untilAborted(signal);
        }).sync,
      }).transport,
  );
  const history: [string, string][][] = [];
  const hook = renderHook(
    ({ repos }) => {
      const board = useRepoBoard(repos);
      history.push(board.tasks.map((t) => [t.repo_path, t.name]));
      return board;
    },
    { initialProps: { repos: ["A", "B"] } },
  );
  await waitFor(() => expect(hook.result.current.tasks).toHaveLength(2));
  hook.rerender({ repos: ["B", "C"] });
  await waitFor(() => expect(hook.result.current.tasks).toHaveLength(2));
  hook.rerender({ repos: ["C", "B"] });
  expect(counts).toEqual({ A: 1, B: 1, C: 1 });
  expect(history.flat().every(([repo, name]) => repo === name)).toBe(true);
  expect(hook.result.current.tasks.map((t) => t.name).sort()).toEqual(["B", "C"]);
});
it("explicit archived task sessions have independent archive policy, keyed leases and enabled reads", async () => {
  const opens: string[] = [];
  const closed: string[] = [];
  vi.mocked(daemonTransport).mockImplementation(
    (repo) =>
      daemonHarness({
        sync: scriptedSync(async function* (req, _call, signal) {
          const slug = req.scope?.kind.case === "task" ? req.scope.kind.value.slug : "repo";
          const key = `${repo}/${slug}`;
          opens.push(key);
          signal.addEventListener("abort", () => closed.push(key));
          yield snapshot(
            slug === "repo"
              ? [taskEntity("a", { archived: true, worktree: "/w", board: { sessionCount: 2n } })]
              : [
                  entity(`session/${slug}/live`, { case: "session", value: create(SessionSchema, { id: "live" }) }),
                  entity(`session/${slug}/old`, { case: "session", value: create(SessionSchema, { id: "old", archived: true }) }),
                ],
            1,
          );
          await untilAborted(signal);
        }).sync,
      }).transport,
  );
  const board = renderHook(() => useRepoBoard(["/r"]));
  await waitFor(() => expect(board.result.current.tasks).toHaveLength(1));
  const hook = renderHook(({ enabled, includeArchived, tasks }) => useSessionItemsForTasks(tasks, includeArchived, enabled), {
    initialProps: { enabled: false, includeArchived: false, tasks: board.result.current.tasks },
  });
  expect(opens).toEqual(["/r/repo"]);
  hook.rerender({ enabled: true, includeArchived: false, tasks: board.result.current.tasks });
  await waitFor(() => expect(hook.result.current.items.map((s) => s.id)).toEqual(["live"]));
  hook.rerender({ enabled: true, includeArchived: true, tasks: board.result.current.tasks });
  await waitFor(() => expect(hook.result.current.items).toHaveLength(2));
  expect(opens).toEqual(["/r/repo", "/r/a"]);
  const wrapper = renderHook(() => useSessionItems(["/r"], false, true, true));
  await waitFor(() => expect(wrapper.result.current.items).toHaveLength(1));
  act(() => hook.rerender({ enabled: false, includeArchived: false, tasks: [] }));
  expect(closed).toEqual([]);
  wrapper.unmount();
  await waitFor(() => expect(closed).toEqual(["/r/a"]));
});

it("adding/removing explicit task candidates retains unaffected leases and reads no sessions when disabled", async () => {
  const opens: string[] = [];
  const closes: string[] = [];
  vi.mocked(daemonTransport).mockImplementation(
    (repo) =>
      daemonHarness({
        sync: scriptedSync(async function* (req, _call, signal) {
          const slug = req.scope?.kind.case === "task" ? req.scope.kind.value.slug : "repo";
          opens.push(`${repo}/${slug}`);
          signal.addEventListener("abort", () => closes.push(`${repo}/${slug}`));
          yield snapshot(
            slug === "repo"
              ? [taskEntity("a", { board: { sessionCount: 1n } }), taskEntity("b", { board: { sessionCount: 1n } })]
              : [entity(`session/${slug}/s`, { case: "session", value: create(SessionSchema, { id: "s" }) })],
            1,
          );
          await untilAborted(signal);
        }).sync,
      }).transport,
  );
  const board = renderHook(() => useRepoBoard(["/r"]));
  await waitFor(() => expect(board.result.current.tasks).toHaveLength(2));
  const hook = renderHook(({ tasks, enabled }) => useSessionItemsForTasks(tasks, false, enabled), {
    initialProps: { tasks: board.result.current.tasks.slice(0, 1), enabled: true },
  });
  await waitFor(() => expect(hook.result.current.items).toHaveLength(1));
  hook.rerender({ tasks: board.result.current.tasks, enabled: true });
  await waitFor(() => expect(hook.result.current.items).toHaveLength(2));
  expect(opens.filter((s) => s === "/r/a")).toHaveLength(1);
  hook.rerender({ tasks: board.result.current.tasks.slice(0, 1), enabled: true });
  expect(hook.result.current.items.map((s) => s.task_slug)).toEqual(["a"]);
  await waitFor(() => expect(closes).toContain("/r/b"));
  expect(closes).not.toContain("/r/a");
  hook.rerender({ tasks: board.result.current.tasks, enabled: false });
  expect(hook.result.current.items).toEqual([]);
  await waitFor(() => expect(closes).toContain("/r/a"));
});

const keyedReaders = [
  { name: "board", read: () => useRepoBoard(["/single-reader"]), expected: { tasks: [{ name: "Changed" }] } },
  { name: "repository tasks", read: () => useRepoTasks("/single-reader"), expected: [{ name: "Changed" }] },
  { name: "task", read: () => useBoardTask("/single-reader", "a"), expected: { name: "Changed" } },
  { name: "link", read: () => useRepoLink("/single-reader"), expected: { loaded: true, reachable: true, stale: false } },
  { name: "activity", read: () => useTaskActivityMap([{ repoPath: "/single-reader", taskSlug: "a" }]), expected: { "/single-reader:a": { status: "running" } } },
];
it.each(keyedReaders)("$name uses only the keyed content listener and renders once per notification", async ({ read, expected }) => {
  vi.mocked(daemonTransport).mockReturnValue(
    daemonHarness({
      sync: scriptedSync(async function* (_req, _call, signal) {
        yield snapshot([taskEntity("a")], 1);
        await untilAborted(signal);
      }).sync,
    }).transport,
  );
  const owner = acquireScope("/single-reader", REPO_SCOPE);
  try {
    await waitFor(() => expect(owner.replica.ready).toBe(true));
    const original = owner.replica.listen;
    const listen = vi.spyOn(owner.replica, "listen").mockImplementation((fn) => vi.fn(original(fn)));
    let renders = 0;
    const hook = renderHook(() => {
      renders++;
      return read();
    });
    expect(listen).toHaveBeenCalledTimes(1);
    const before = renders;
    const previous = hook.result.current;
    act(() => owner.replica.apply(put(taskEntity("a", { name: "Changed", activity: { status: "running" } }), 2)));
    expect(renders - before).toBe(1);
    expect(hook.result.current).not.toBe(previous);
    expect(hook.result.current).toMatchObject(expected);
    expect(listen).toHaveBeenCalledTimes(1);
    hook.unmount();
    expect(listen.mock.results[0].value).toHaveBeenCalledTimes(1);
  } finally {
    owner.release();
  }
});
it("pending task writes independently refresh the board, repository tasks and single task", async () => {
  const repo = "/pending-readers";
  vi.mocked(daemonTransport).mockReturnValue(
    daemonHarness({
      sync: scriptedSync(async function* (_req, _call, signal) {
        yield snapshot([], 1);
        await untilAborted(signal);
      }).sync,
    }).transport,
  );
  const hook = renderHook(() => ({ board: useRepoBoard([repo]), tasks: useRepoTasks(repo), task: useBoardTask(repo, "pending") }));
  await waitFor(() => expect(hook.result.current.task).toBeNull());
  const pending = boardTaskOf(taskEntity("pending", { name: "Just created" }), repo);
  if (!pending) throw new Error("missing task fixture");
  act(() => showPendingTask(repo, pending, cursor(2)));
  expect(hook.result.current.board.tasks).toEqual([pending]);
  expect(hook.result.current.tasks).toEqual([pending]);
  expect(hook.result.current.task).toEqual(pending);
  const owner = acquireScope(repo, REPO_SCOPE);
  try {
    act(() => owner.replica.apply(snapshot([], 2)));
    expect(hook.result.current.board.tasks).toEqual([]);
    expect(hook.result.current.tasks).toEqual([]);
    expect(hook.result.current.task).toBeNull();
  } finally {
    owner.release();
  }
});
