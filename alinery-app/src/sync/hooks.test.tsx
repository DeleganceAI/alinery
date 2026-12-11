import { create } from "@bufbuild/protobuf";
import type { Transport } from "@connectrpc/connect";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { DaemonStatusSchema } from "alinery-proto/alinery/v1/entities_pb";
import { afterEach, expect, it, vi } from "vitest";
import { daemonTransport } from "../daemon/transport";
import { daemonHarness, entity, put, scriptedSync, snapshot, untilAborted } from "../test/daemonHarness";
import { acquireScope, liveSessionsNow, REPO_SCOPE, useEntities, useKeyedScopes, useScope } from "./hooks";

vi.mock("../daemon/transport", () => ({ daemonTransport: vi.fn() }));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const status = (n: number) => entity("daemon/_/status", { case: "daemonStatus", value: create(DaemonStatusSchema, { liveSessions: n }) });
function daemon(opened: { n: number; closed: number }, rows = [status(2)]) {
  const h = scriptedSync(async function* (_req, _call, signal) {
    opened.n += 1;
    signal.addEventListener("abort", () => (opened.closed += 1), { once: true }); // the client cancelled the call
    yield snapshot(rows, 1);
    await untilAborted(signal);
  });
  vi.mocked(daemonTransport).mockReturnValue(daemonHarness({ sync: h.sync }).transport as Transport);
}

it("two views share one stream, and the stream closes when the last one unmounts", async () => {
  const opened = { n: 0, closed: 0 };
  daemon(opened);
  const a = renderHook(() => useScope("/r", REPO_SCOPE));
  const b = renderHook(() => useScope("/r", REPO_SCOPE));
  await waitFor(() => expect(a.result.current).not.toBeNull());
  expect(b.result.current).toBe(a.result.current);
  const rows = renderHook(() => useEntities(a.result.current));
  await waitFor(() => expect(rows.result.current.map((e) => e.key)).toEqual(["daemon/_/status"]));
  a.unmount();
  await new Promise((r) => setTimeout(r, 30));
  expect(opened.closed).toBe(0);
  b.unmount();
  await waitFor(() => expect(opened.closed).toBe(1));
  expect(opened.n).toBe(1);
});

it("liveSessionsNow reads the count once the snapshot lands, then lets go of the stream", async () => {
  const opened = { n: 0, closed: 0 };
  daemon(opened);
  expect(await liveSessionsNow("/r")).toBe(2);
  await waitFor(() => expect(opened.closed).toBe(1));
});

it("liveSessionsNow answers 0 when the daemon never answers", async () => {
  vi.mocked(daemonTransport).mockReturnValue(
    daemonHarness({
      sync: scriptedSync(async function* () {
        await new Promise(() => {});
      }).sync,
    }).transport as Transport,
  );
  expect(await liveSessionsNow("/r", 50)).toBe(0);
});

it("liveSessionsNow answers 0 at once when the stream fails, without waiting out the timeout", async () => {
  vi.mocked(daemonTransport).mockReturnValue(
    daemonHarness({
      // biome-ignore lint/correctness/useYield: a stream that fails before its first frame
      sync: scriptedSync(async function* () {
        throw new Error("no daemon");
      }).sync,
    }).transport as Transport,
  );
  const started = Date.now();
  expect(await liveSessionsNow("/r", 5000)).toBe(0);
  expect(Date.now() - started).toBeLessThan(1000);
});

it("release is idempotent", async () => {
  const opened = { n: 0, closed: 0 };
  daemon(opened);
  const one = acquireScope("/r", REPO_SCOPE);
  const two = acquireScope("/r", REPO_SCOPE);
  one.release();
  one.release();
  await new Promise((r) => setTimeout(r, 30));
  expect(opened.closed).toBe(0);
  two.release();
  await waitFor(() => expect(opened.closed).toBe(1));
});

it("keyed leases retain exact replicas across replacement/reorder and filter removals during render", async () => {
  const opened = { n: 0, closed: 0 };
  daemon(opened);
  const { useKeyedScopes } = await import("./hooks");
  const history: string[][] = [];
  const hook = renderHook(
    ({ repos }) => {
      const entries = useKeyedScopes(repos.map((repo) => ({ repo, scope: REPO_SCOPE })));
      history.push(entries.map((e) => e.repo));
      return entries;
    },
    { initialProps: { repos: ["A", "B"] } },
  );
  await waitFor(() => expect(hook.result.current.every((e) => e.replica.ready)).toBe(true));
  const b = hook.result.current.find((e) => e.repo === "B")?.replica;
  hook.rerender({ repos: ["B", "C"] });
  expect(hook.result.current.find((e) => e.repo === "B")?.replica).toBe(b);
  await waitFor(() => expect(opened.n).toBe(3));
  expect(history.slice(2).some((entries) => entries.includes("A") && entries.includes("C"))).toBe(false);
  hook.rerender({ repos: ["C", "B", "B"] });
  expect(hook.result.current.find((e) => e.repo === "B")?.replica).toBe(b);
  expect(opened.n).toBe(3);
  hook.unmount();
  await waitFor(() => expect(opened.closed).toBe(3));
});

it("keyed leases clean up Strict Mode and disabled readers without leaking shared owners", async () => {
  const { StrictMode } = await import("react");
  const { useKeyedScopes } = await import("./hooks");
  const opened = { n: 0, closed: 0 };
  daemon(opened);
  const owner = acquireScope("/strict", REPO_SCOPE);
  const hook = renderHook(({ enabled }) => useKeyedScopes([{ repo: "/strict", scope: REPO_SCOPE }], enabled), { initialProps: { enabled: true }, wrapper: StrictMode });
  await waitFor(() => expect(hook.result.current[0]?.replica.ready).toBe(true));
  expect(hook.result.current[0]?.replica).toBe(owner.replica);
  hook.rerender({ enabled: false });
  expect(hook.result.current).toEqual([]);
  expect(opened.closed).toBe(0);
  hook.unmount();
  owner.release();
  await waitFor(() => expect(opened.closed).toBe(opened.n));
});

it("keyed content notifications return a new tagged array without replacing leases or listeners", async () => {
  const opened = { n: 0, closed: 0 };
  daemon(opened);
  const owner = acquireScope("/versioned", REPO_SCOPE);
  try {
    await waitFor(() => expect(owner.replica.ready).toBe(true));
    const original = owner.replica.listen;
    const listen = vi.spyOn(owner.replica, "listen").mockImplementation((fn) => vi.fn(original(fn)));
    let renders = 0;
    const hook = renderHook(() => {
      renders++;
      return useKeyedScopes([{ repo: "/versioned", scope: REPO_SCOPE }]);
    });
    const previous = hook.result.current;
    const before = renders;
    act(() => owner.replica.apply(put(status(7), 2)));
    expect(renders - before).toBe(1);
    expect(hook.result.current).not.toBe(previous);
    expect(hook.result.current[0].replica).toBe(previous[0].replica);
    expect(hook.result.current[0].repo).toBe("/versioned");
    expect(listen).toHaveBeenCalledTimes(1);
    expect(opened.n).toBe(1);
    hook.unmount();
    expect(listen.mock.results[0].value).toHaveBeenCalledTimes(1);
    expect(opened.closed).toBe(0);
  } finally {
    owner.release();
  }
  await waitFor(() => expect(opened.closed).toBe(1));
});
