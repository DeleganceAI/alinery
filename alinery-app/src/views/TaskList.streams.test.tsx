// Collection transitions through real replicas and fake Connect streams; no board/model mock.
import { create } from "@bufbuild/protobuf";
import type { Transport } from "@connectrpc/connect";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { type Entity, SessionSchema } from "alinery-proto/alinery/v1/entities_pb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { daemonTransport } from "../daemon/transport";
import * as ipc from "../ipc";
import { acquireScope, REPO_SCOPE } from "../sync/hooks";
import { daemonHarness, entity, scriptedSync, snapshot, untilAborted } from "../test/daemonHarness";
import { taskEntity } from "../test/sessionDaemon";
import { taskAction } from "../test/taskMenu";
import type { BoardNav } from "../types";
import { TaskList } from "./TaskList";
import { type PinnedRootPreference, pinIdentity, TASK_PINS_STORAGE_KEY } from "./taskListPins";

// Hold the first mount's real preload across unmount to exercise teardown ownership.
const preload = vi.hoisted(() => ({ started: false, complete: false, block: Promise.resolve(), release: () => {} }));
vi.mock("./TaskDetail", async (actual) => {
  preload.started = true;
  await preload.block;
  const detail = await actual();
  preload.complete = true;
  return detail;
});

vi.mock("../daemon/transport", () => ({ daemonTransport: vi.fn() }));
vi.mock("../ipc", async () => (await import("../test/mockIpc")).mockIpc());

function streamFixture() {
  const rows = new Map<string, Entity[]>();
  const cold = new Set<string>();
  const down = new Set<string>();
  const wakeups = new Set<() => void>();
  const opened: { repo: string; scope: string }[] = [];
  const closed: string[] = [];
  const writes: string[] = [];
  const transports = new Map<string, Transport>();
  let seq = 0;
  const wake = () => {
    const waiting = [...wakeups];
    wakeups.clear();
    for (const fn of waiting) fn();
  };
  const transport = (repo: string): Transport => {
    const existing = transports.get(repo);
    if (existing) return existing;
    const base = daemonHarness({
      sync: scriptedSync(async function* (req, _call, signal) {
        const scope = req.scope?.kind;
        opened.push({ repo, scope: scope?.case ?? "" });
        signal.addEventListener("abort", () => closed.push(repo));
        for (;;) {
          if (down.has(repo)) throw new Error("disconnected");
          if (!cold.has(repo)) {
            const selected = (rows.get(repo) ?? []).filter((e) =>
              scope?.case === "repo"
                ? e.value.case === "task"
                : scope?.case === "task"
                  ? e.key.startsWith(`session/${scope.value.slug}/`)
                  : scope?.case === "session"
                    ? e.key === `session/${scope.value.session?.taskSlug}/${scope.value.session?.id}`
                    : false,
            );
            yield snapshot(selected, ++seq);
          }
          await Promise.race([new Promise<void>((resolve) => wakeups.add(resolve)), untilAborted(signal)]);
          if (signal.aborted) return;
        }
      }).sync,
    }).transport;
    const wrapped: Transport = {
      ...base,
      unary: (...args) => {
        // The pull request column asks for its inputs, which is a read.
        if (args[0].name !== "TaskPullRequestInputs") writes.push(args[0].name);
        return base.unary(...args);
      },
    };
    transports.set(repo, wrapped);
    return wrapped;
  };
  return {
    rows,
    cold,
    down,
    opened,
    closed,
    writes,
    transport,
    set: (repo: string, data: Entity[]) => {
      rows.set(repo, data);
      wake();
    },
    disconnect: (repo: string) => {
      down.add(repo);
      wake();
    },
    recover: (repo: string) => {
      down.delete(repo);
      cold.delete(repo);
      wake();
    },
  };
}
const pin = (repoKey: string, taskSlug = "root"): PinnedRootPreference => ({
  repoKey,
  taskSlug,
  recognition: { taskName: `Saved ${taskSlug}`, repositoryName: "Saved repo", serverLabel: "Saved server" },
});
const save = (roots: PinnedRootPreference[]) => window.localStorage.setItem(TASK_PINS_STORAGE_KEY, JSON.stringify({ version: 1, roots }));
const settle = () => act(async () => vi.advanceTimersByTimeAsync(0));
const props = {
  scopeKey: "a",
  allRepos: false,
  configuredHosts: {},
  hostStates: {},
  onOpen: vi.fn(),
  onDuplicate: vi.fn(),
  onOpenSession: vi.fn(),
  onOpenActiveSession: vi.fn(),
  onCreate: () => {},
  registerNav: () => {},
};
let feed = streamFixture();
beforeEach(() => {
  vi.useFakeTimers();
  window.localStorage.clear();
  feed = streamFixture();
  vi.mocked(daemonTransport).mockImplementation(feed.transport);
});
afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  preload.release();
  // The preload is not a replica lease and unmount cannot cancel import(). Join
  // the real transitive graph before resetting mocks or destroying this environment.
  // Await the module itself: dynamicImportSettled alone can miss an async mock factory.
  await import("./TaskDetail");
  await vi.dynamicImportSettled();
  if (preload.started) expect(preload.complete).toBe(true);
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe("Tasks stream boundaries", () => {
  it("owns the real mount preload through teardown even when the list unmounts before it resolves", async () => {
    vi.useRealTimers();
    preload.block = new Promise<void>((resolve) => {
      preload.release = resolve;
    });
    const view = render(<TaskList {...props} knownRepos={[]} repos={[]} />);
    view.unmount();
    await vi.waitFor(() => expect(preload.started).toBe(true));
    expect(preload.complete).toBe(false);
    // afterEach releases the deliberately delayed module and asserts completion.
  });
  it("retains disconnected pinned B through [A,B] to [B,C], cancels drag and never lends A data to C", async () => {
    const A = "/A",
      B = "/B",
      C = "/C";
    const knownRepos = [A, B, C];
    feed.set(A, [taskEntity("ordinary", { name: "A only" })]);
    feed.set(B, [taskEntity("root", { name: "B family" }), taskEntity("child", { parentTask: "root", name: "B child" })]);
    feed.set(C, [taskEntity("other", { name: "C only" })]);
    save([pin(B)]);
    const view = render(<TaskList {...props} knownRepos={knownRepos} repos={[A, B]} />);
    await settle();
    const lease = acquireScope(B, REPO_SCOPE);
    const bReplica = lease.replica;
    lease.release();
    fireEvent.click(screen.getByRole("button", { name: "Expand B family children" }));
    expect(screen.getByText("B child")).toBeDefined();
    const handle = screen.getByRole("button", { name: "Reorder B family family" });
    fireEvent.keyDown(handle, { key: " " });
    feed.disconnect(B);
    await settle();
    expect(screen.getAllByText("Last known — unavailable")).toHaveLength(2);
    const identityHistory: string[][] = [];
    const observer = new MutationObserver(() =>
      identityHistory.push([...document.querySelectorAll<HTMLElement>("[data-row-key]")].map((n) => `${n.dataset.rowKey}:${n.querySelector(".task-name-text")?.textContent}`)),
    );
    observer.observe(document.body, { childList: true, subtree: true, attributes: true });
    view.rerender(<TaskList {...props} scopeKey="b" knownRepos={knownRepos} repos={[B, C]} />);
    await settle();
    observer.disconnect();
    const retained = acquireScope(B, REPO_SCOPE);
    expect(retained.replica).toBe(bReplica);
    retained.release();
    expect(screen.getByText("C only")).toBeDefined();
    expect(screen.queryByText("A only")).toBeNull();
    expect(screen.getByText("B child")).toBeDefined();
    expect(screen.getByText(/B family family reorder cancelled/)).toBeDefined();
    expect(identityHistory.flat().every((s) => !s.startsWith('["/C"') || !s.includes("A only"))).toBe(true);
    fireEvent.click(screen.getByText("B family"));
    expect(props.onOpen).not.toHaveBeenCalled();
    feed.set(C, [taskEntity("other", { name: "Healthy C update" })]);
    await settle();
    expect(screen.getByText("Healthy C update")).toBeDefined();
    expect(feed.writes).toEqual([]);
    expect(ipc.remoteConnect).not.toHaveBeenCalled();
    expect(ipc.setActiveRepo).not.toHaveBeenCalled();
  });
  it("cold restore is recognition only; complete missing/return snapshots and removed paths never retarget or reenroll", async () => {
    const remote = "alinery+ssh://box/path/repo";
    const replacement = "alinery+ssh://box/new/repo";
    feed.cold.add(remote);
    save([pin(remote)]);
    const configuredHosts = { box: { label: "Work box", ssh_args: [] } };
    const view = render(<TaskList {...props} repos={[]} knownRepos={[remote]} configuredHosts={configuredHosts} hostStates={{ box: "reconnecting" }} />);
    await settle();
    expect(screen.getByText("Saved root")).toBeDefined();
    expect(screen.getByText("Unavailable")).toBeDefined();
    const pinned = screen.getByRole("rowgroup", { name: "Pinned task families" });
    expect(pinned.querySelector(".age-cell")).toBeNull();
    expect(within(pinned).getByRole("button", { name: "Reconnect" })).toHaveProperty("disabled", true);
    feed.set(remote, []);
    feed.recover(remote);
    await settle();
    expect(screen.getByText("Task unavailable")).toBeDefined();
    expect(within(pinned).queryByRole("button", { name: "Reconnect" })).toBeNull();
    feed.set(remote, [taskEntity("root", { name: "Returned exact root" })]);
    await settle();
    expect(screen.getByText("Returned exact root")).toBeDefined();
    view.rerender(<TaskList {...props} repos={[]} knownRepos={[replacement]} configuredHosts={{}} />);
    await settle();
    expect(screen.getByText("Returned exact root")).toBeDefined();
    expect(screen.getByText("Unavailable")).toBeDefined();
    expect(feed.opened.some((o) => o.repo === replacement)).toBe(false);
    expect(feed.writes).toEqual([]);
    expect(ipc.remoteConnect).not.toHaveBeenCalled();
  });
  it("archived pinned descendants and sessions are independent of ordinary filters; pin/order make no domain writes", async () => {
    const root = taskEntity("root", { name: "Root", worktree: "/w", board: { sessionCount: 1n, updated: 20n } });
    const child = taskEntity("child", { name: "Archived child", parentTask: "root", archived: true, worktree: "/wc", board: { sessionCount: 2n, updated: 30n } });
    const live = entity("session/child/live", { case: "session", value: create(SessionSchema, { id: "live", name: "Live child session", created: 2n }) });
    const old = entity("session/child/old", { case: "session", value: create(SessionSchema, { id: "old", name: "Old child session", archived: true, created: 1n }) });
    const initial = [root, child, live, old, taskEntity("other", { name: "Other", worktree: "/wo" })];
    const before = JSON.stringify(initial, (_, v) => (typeof v === "bigint" ? String(v) : v));
    feed.set("/r", initial);
    let nav: BoardNav | null = null;
    render(
      <TaskList
        {...props}
        repos={["/r"]}
        knownRepos={["/r"]}
        registerNav={(next) => {
          nav = next;
        }}
      />,
    );
    await settle();
    fireEvent.click(taskAction("Root", "Pin"));
    expect(screen.getByText("Archived child")).toBeDefined();
    fireEvent.click(taskAction("Other", "Pin"));
    const handle = screen.getByRole("button", { name: "Reorder Root family" });
    fireEvent.keyDown(handle, { key: " " });
    fireEvent.keyDown(handle, { key: "ArrowDown" });
    fireEvent.keyDown(handle, { key: " " });
    expect(JSON.parse(window.localStorage.getItem(TASK_PINS_STORAGE_KEY) ?? "null").roots.map((p: PinnedRootPreference) => p.taskSlug)).toEqual(["other", "root"]);
    expect(feed.opened.filter((o) => o.scope === "task")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Show Sessions" }));
    await settle();
    expect(screen.getByText("Live child session")).toBeDefined();
    expect(screen.queryByText("Old child session")).toBeNull();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "no matching session" } });
    expect(screen.getByText("Live child session")).toBeDefined();
    expect(screen.getByText("No ordinary tasks match these filters.")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Include archived" }));
    await settle();
    expect(screen.getByText("Old child session")).toBeDefined();
    if (!nav) throw new Error("navigation missing");
    fireEvent.click(taskAction("Root", "Unpin"));
    expect(screen.queryByText("Root")).toBeNull();
    act(() => nav?.openSelected());
    expect(props.onOpen).not.toHaveBeenCalledWith(expect.objectContaining({ slug: "root" }));
    expect(JSON.stringify(feed.rows.get("/r"), (_, v) => (typeof v === "bigint" ? String(v) : v))).toBe(before);
    expect(feed.writes).toEqual([]);
  });
  it("qualifies identical slugs across hosts and never gives a hidden-parent child an independent toggle", async () => {
    const a = "alinery+ssh://a/work/repo",
      b = "alinery+ssh://b/work/repo";
    feed.set(a, [taskEntity("same", { name: "Root on A" }), taskEntity("orphan", { name: "Orphan", parentTask: "absent" })]);
    feed.set(b, [taskEntity("same", { name: "Root on B" })]);
    render(<TaskList {...props} repos={[a, b]} knownRepos={[a, b]} configuredHosts={{ a: { label: "Box", ssh_args: [] }, b: { label: "Box", ssh_args: [] } }} />);
    await settle();
    fireEvent.click(taskAction("Root on A", "Pin"));
    expect(within(screen.getByRole("rowgroup", { name: "Ordinary tasks" })).getByText("Root on B")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Orphan actions" }));
    expect(screen.queryByRole("menuitem", { name: "Pin" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Orphan actions" }));
    expect(JSON.parse(window.localStorage.getItem(TASK_PINS_STORAGE_KEY) ?? "null").roots.map(pinIdentity)).toEqual([pinIdentity(pin(a, "same"))]);
    expect(feed.writes).toEqual([]);
  });
});
