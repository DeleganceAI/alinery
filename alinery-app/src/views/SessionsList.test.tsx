import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { daemonTransport } from "../daemon/transport";
import { EMPTY_STATE_ART } from "../emptyStateArt";
import { fakeBoard } from "../test/boardHooks";
import { mockIpc } from "../test/mockIpc";
import { navReady, requireNav } from "../test/nav";
import { sessionDaemon } from "../test/sessionDaemon";
import type { BoardNav, BoardTask, SessionListItem, SessionObservation } from "../types";
import { SessionsList } from "./SessionsList";

let sessionItems: SessionListItem[] = [];
const setSessions = (rows: SessionListItem[]) => {
  sessionItems = rows;
  fakeBoard.set({ sessions: rows });
};
const KNOWN = ["/r", "/other", "/a", "/b", "/foreign"];
let currentNav: BoardNav | null = null;
let daemon = sessionDaemon();
vi.mock("../daemon/transport", () => ({ daemonTransport: vi.fn() }));
// Test shorthand: the sessions the fake daemon holds, keyed "<repo>:<task slug>:<id>".
function showObservations(map: Record<string, SessionObservation>) {
  for (const [key, observation] of Object.entries(map)) {
    const [repo, slug, id] = key.split(":");
    daemon.show(repo, slug, id, observation);
  }
}
const mocks = vi.hoisted(() => ({
  renameSession: vi.fn(),
  notifySessionAttention: vi.fn(),
}));

vi.mock("../sync/board", async (actual) => (await import("../test/boardHooks")).boardHooks(await actual()));
vi.mock("../sync/sessions", async (actual) => ({ ...(await actual<typeof import("../sync/sessions")>()), renameSession: mocks.renameSession }));
vi.mock("../ipc", () =>
  mockIpc({
    notifySessionAttention: mocks.notifySessionAttention,
  }),
);

beforeEach(() => {
  vi.stubGlobal("localStorage", { getItem: vi.fn(() => null), setItem: vi.fn() });
  Element.prototype.scrollIntoView = vi.fn();
  setSessions([]);
  currentNav = null;
  fakeBoard.reset();
  daemon = sessionDaemon();
  vi.mocked(daemonTransport).mockImplementation((repo) => daemon.transport(repo));
  mocks.renameSession.mockReset().mockResolvedValue({ name: "Committed name", source: "user" });
  mocks.notifySessionAttention.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  fakeBoard.set({ tasks: [] });
  setSessions([]);
  vi.clearAllMocks();
  currentNav = null;
  vi.unstubAllGlobals();
});

const task = (over: Partial<BoardTask>): BoardTask =>
  ({
    name: "A task",
    slug: "a-task",
    requested_slug: "a-task",
    branch: "a-task",
    worktree: "/w/a-task",
    has_worktree: true,
    created: 1,
    archived: false,
    pr_url: "",
    linear_id: "",
    github_issue: "",
    playbook: "superdevelop",
    draft: false,
    auto_advance: [],
    repo_path: "/r",
    session_count: 0,
    playbook_title: "SuperDevelop",
    playbook_steps: [],
    updated: 1,
    current_phase: "design",
    current_step_title: "Design",
    current_column_key: "research-design",
    current_column_title: "Research & Design",
    ...over,
  }) as BoardTask;

const session = (over: Partial<SessionListItem> = {}): SessionListItem =>
  ({
    id: "s1",
    worktree: "/w/a-task",
    created: 1,
    archived: false,
    phase: "design",
    harness: "vinculum",
    model: "",
    playbook: "superdevelop",
    generic: false,
    harness_resume_token: "",
    semantic: {},
    task_slug: "a-task",
    task_name: "A task",
    task_worktree: "/w/a-task",
    repo_path: "/r",
    playbook_title: "SuperDevelop",
    step_title: "Design",
    is_playbook_step: true,
    ...over,
  }) as SessionListItem;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const busyObservation = {
  lifecycle: { state: "live" },
  state: {
    process: { state: "alive" },
    agent: { state: "busy" },
    playbook: { state: "in_progress" },
    adapter: "vinculum",
    message_adapter: "unsupported",
    compactions: [],
    compactionFailure: null,
  },
  checkpoint: {},
} satisfies SessionObservation;

describe("SessionsList empty", () => {
  it("renders a catalog plate on the major empty surface", async () => {
    const { container } = render(
      <SessionsList knownRepos={KNOWN} allRepos={false} activeRepo="/r" onOpen={() => {}} registerNav={() => {}} onCreateSession={() => {}} onCreateTask={() => {}} />,
    );
    await screen.findByText("No sessions yet.");
    const img = container.querySelector("img.empty-state-art");
    expect(img).not.toBeNull();
    expect(EMPTY_STATE_ART).toContain(img?.getAttribute("src"));
    expect(container.querySelector(".list-empty")).not.toBeNull();
  });

  it("offers New task when the only tasks are archived", async () => {
    fakeBoard.set({ tasks: [task({ name: "Old spike", slug: "old-spike", archived: true })] });
    render(<SessionsList knownRepos={KNOWN} allRepos={false} activeRepo="/r" onOpen={() => {}} registerNav={() => {}} onCreateSession={() => {}} onCreateTask={() => {}} />);

    expect(await screen.findByRole("button", { name: "New task" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "New session" })).toBeNull();
  });

  it("offers New session when a live task exists", async () => {
    fakeBoard.set({ tasks: [task({ name: "Live", slug: "live" })] });
    render(<SessionsList knownRepos={KNOWN} allRepos={false} activeRepo="/r" onOpen={() => {}} registerNav={() => {}} onCreateSession={() => {}} onCreateTask={() => {}} />);

    expect(await screen.findByRole("button", { name: "New session" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "New task" })).toBeNull();
  });
});

const renderedNames = (container: HTMLElement) => [...container.querySelectorAll(".list > .row .rtt")].map((node) => node.textContent);

describe("SessionsList repository scope", () => {
  it("shows only the active repository's sessions after switching repositories", async () => {
    setSessions([session({ id: "a1", repo_path: "/a", task_name: "Repository A" }), session({ id: "b1", repo_path: "/b", task_name: "Repository B" })]);
    const props = { allRepos: false, onOpen: vi.fn(), registerNav: vi.fn(), onCreateSession: vi.fn(), onCreateTask: vi.fn() };
    const { rerender } = render(<SessionsList knownRepos={KNOWN} {...props} activeRepo="/a" />);
    await screen.findByText("Repository A");
    rerender(<SessionsList knownRepos={KNOWN} {...props} activeRepo="/b" />);
    await screen.findByText("Repository B");
    expect(screen.queryByText("Repository A")).toBeNull();
  });
});

describe("SessionsList without identifiers", () => {
  it("opens the correct same-label session without exposing IDs or losing resumed state", async () => {
    const original = session({ id: "opaque-original", created: 10 });
    const resumed = session({ id: "opaque-resumed", created: 20, resume_of: original.id });
    setSessions([original, resumed]);
    const onOpen = vi.fn();
    const { container } = render(
      <SessionsList knownRepos={KNOWN} allRepos={false} activeRepo="/r" onOpen={onOpen} registerNav={() => {}} onCreateSession={() => {}} onCreateTask={() => {}} />,
    );
    await screen.findByText("Resumed");
    const list = container.querySelector(".list") as HTMLElement;
    for (const item of sessionItems) {
      expect(list.textContent).not.toContain(item.id);
      expect(list.querySelector(`[title*="${item.id}"], [aria-label*="${item.id}"]`)).toBeNull();
    }
    const rows = [...list.querySelectorAll<HTMLElement>(".session-list-row")];
    expect(within(rows[1]).getByText("Resumed")).toBeDefined();
    for (const row of rows) expect(row.textContent).not.toContain("a-task");
    fireEvent.click(rows[0]);
    expect(onOpen).toHaveBeenLastCalledWith(resumed);
    fireEvent.keyDown(rows[1], { key: "Enter" });
    expect(onOpen).toHaveBeenLastCalledWith(original);
    fireEvent.keyDown(rows[0], { key: " " });
    expect(onOpen).toHaveBeenLastCalledWith(resumed);
  });
});

describe("SessionsList attention order", () => {
  it("renders an older running session above a newer settled row without changing backend order", async () => {
    setSessions([
      session({
        id: "newer-tdd",
        task_name: "Newer task",
        created: 20,
        phase: "tdd",
        step_title: "TDD",
        semantic: { phase_completed_at: 20 },
        notification_read_at: 20,
      }),
      session({ id: "older-design", task_name: "Older task", created: 10 }),
    ]);
    showObservations({
      "/r:a-task:older-design": busyObservation,
      "/r:a-task:newer-tdd": {
        lifecycle: { state: "exited", code: 0 },
        state: null,
        checkpoint: { phase_completed_at: 20 },
      },
    });
    const originalIds = sessionItems.map((row) => row.id);
    const { container } = render(
      <SessionsList knownRepos={KNOWN} allRepos={false} activeRepo="/r" onOpen={() => {}} registerNav={() => {}} onCreateSession={() => {}} onCreateTask={() => {}} />,
    );

    await waitFor(() => {
      expect(renderedNames(container)).toEqual(["...", "Newer task"]);
    });
    expect(sessionItems.map((row) => row.id)).toEqual(originalIds);
  });

  it("keeps only an unacknowledged exit in the failure attention tier", async () => {
    setSessions([
      session({ id: "acknowledged", task_name: "Acknowledged task", created: 10, ended_at: 90, exit_code: 143, exit_notification_read_at: 90 }),
      session({ id: "inactive", task_name: "Inactive task", created: 20 }),
      session({ id: "unacknowledged", task_name: "Unacknowledged task", created: 5, ended_at: 100, exit_code: 143 }),
    ]);
    const exited = (code: number): SessionObservation => ({
      lifecycle: { state: "exited", code },
      state: null,
      checkpoint: {},
    });
    showObservations({
      "/r:a-task:acknowledged": exited(143),
      "/r:a-task:unacknowledged": exited(143),
    });

    const { container } = render(
      <SessionsList knownRepos={KNOWN} allRepos={false} activeRepo="/r" onOpen={() => {}} registerNav={() => {}} onCreateSession={() => {}} onCreateTask={() => {}} />,
    );

    await waitFor(() => {
      expect(renderedNames(container)).toEqual(["Unacknowledged task", "Inactive task", "Acknowledged task"]);
    });
    const unacknowledgedRow = screen.getByText("Unacknowledged task").closest(".row") as HTMLElement;
    const acknowledgedRow = screen.getByText("Acknowledged task").closest(".row") as HTMLElement;
    // The failure is a chip that says so: the glyph alone left the word to a tooltip.
    const failed = within(unacknowledgedRow).getByRole("img", { name: "Failed: process exited with code 143" });
    expect(failed.textContent).toBe("Failed");
    expect(failed.classList.contains("statusdot-chip")).toBe(true);
    expect(within(acknowledgedRow).queryByRole("img", { name: /Failed/ })).toBeNull();
    expect(within(acknowledgedRow).getByText("Exited")).toBeDefined();
  });

  it("keeps selection on the same session through a live reorder and navigates rendered order", async () => {
    vi.useFakeTimers();
    setSessions([session({ id: "selected-newer", task_name: "Selected task", created: 20 }), session({ id: "active-older", task_name: "Active task", created: 10 })]);
    const { container } = render(
      <SessionsList
        knownRepos={KNOWN}
        allRepos={false}
        activeRepo="/r"
        onOpen={() => {}}
        registerNav={(nav) => {
          currentNav = nav;
        }}
        onCreateSession={() => {}}
        onCreateTask={() => {}}
      />,
    );
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelector(".row.sel .rtt")?.textContent).toBe("Selected task");

    showObservations({ "/r:a-task:active-older": busyObservation });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(renderedNames(container)).toEqual(["...", "Selected task"]);
    expect(container.querySelector(".row.sel .rtt")?.textContent).toBe("Selected task");

    await navReady(() => currentNav);
    act(() => requireNav(currentNav).moveRow(-1));
    expect(container.querySelector(".row.sel .rtt")?.textContent).toBe("...");
    vi.useRealTimers();
  });
});

describe("SessionsList time sorting and presentation", () => {
  it("sorts both time fields in both directions, includes archived rows, and restores Priority", async () => {
    setSessions([
      session({ id: "missing", task_name: "Untimed task", created: 0, started_at: null, status_changed_at: null }),
      session({ id: "newer", task_name: "Newer task", created: 20, started_at: 200, status_changed_at: 400 }),
      session({ id: "older-busy", task_name: "Busy task", created: 10, started_at: 100, status_changed_at: 300 }),
      session({ id: "archived", task_name: "Archived task", created: 40, archived: true, started_at: 300, status_changed_at: 500 }),
    ]);
    showObservations({ "/r:a-task:older-busy": busyObservation });
    const { container } = render(
      <SessionsList knownRepos={KNOWN} allRepos={false} activeRepo="/r" onOpen={() => {}} registerNav={() => {}} onCreateSession={() => {}} onCreateTask={() => {}} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Include archived", pressed: false }));
    await waitFor(() => expect(renderedNames(container)).toEqual(["...", "Newer task", "Untimed task", "Archived task"]));
    expect(screen.getByRole("button", { name: "Priority" }).getAttribute("aria-pressed")).toBe("true");

    const started = screen.getByRole("button", { name: /^Started:/ });
    fireEvent.click(started);
    expect(renderedNames(container)).toEqual(["Archived task", "Newer task", "...", "Untimed task"]);
    expect(started.getAttribute("aria-label")).toContain("newest first");
    fireEvent.click(started);
    expect(renderedNames(container)).toEqual(["...", "Newer task", "Archived task", "Untimed task"]);
    expect(started.getAttribute("aria-label")).toContain("oldest first");

    const updated = screen.getByRole("button", { name: /^Updated:/ });
    fireEvent.click(updated);
    expect(renderedNames(container)).toEqual(["Archived task", "Newer task", "...", "Untimed task"]);
    fireEvent.click(updated);
    expect(renderedNames(container)).toEqual(["...", "Newer task", "Archived task", "Untimed task"]);

    fireEvent.click(screen.getByRole("button", { name: "Priority" }));
    expect(renderedNames(container)).toEqual(["...", "Newer task", "Untimed task", "Archived task"]);
  });

  it("accepts StaleSource failure-class transitions without leaving Updated sort", async () => {
    vi.useFakeTimers();
    setSessions([
      session({ id: "target", name: "Target session", task_name: "Target task", created: 10, status_changed_at: 100 }),
      session({ id: "other", task_name: "Other task", created: 20, status_changed_at: 200 }),
    ]);
    const targetKey = "/r:a-task:target";
    const failedObservation = (reason: string): SessionObservation => ({
      lifecycle: { state: "live" },
      state: {
        process: { state: "alive" },
        agent: { state: "idle" },
        playbook: { state: "failed", reason },
        adapter: "vinculum",
        message_adapter: "unsupported",
        compactions: [],
        compactionFailure: null,
      },
      checkpoint: {},
    });
    let targetObservation = failedObservation("StaleSource");
    showObservations({ [targetKey]: targetObservation });

    const { container } = render(
      <SessionsList knownRepos={KNOWN} allRepos={false} activeRepo="/r" onOpen={() => {}} registerNav={() => {}} onCreateSession={() => {}} onCreateTask={() => {}} />,
    );
    await vi.waitFor(() => expect(renderedNames(container)).toEqual(["Other task", "Target session"]));
    await vi.waitFor(() => expect(screen.getByText("Stale")).toBeDefined());

    targetObservation = failedObservation("boom");
    showObservations({ [targetKey]: targetObservation });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    await vi.waitFor(() => expect(renderedNames(container)).toEqual(["Target session", "Other task"]));
    expect(within(container.querySelector(".sessions-list") as HTMLElement).getByText("Failed")).toBeDefined();

    const updated = screen.getByRole("button", { name: /^Updated:/ });
    fireEvent.click(updated);
    expect(renderedNames(container)).toEqual(["Other task", "Target session"]);

    targetObservation = failedObservation("StaleSource");
    showObservations({ [targetKey]: targetObservation });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    await vi.waitFor(() => expect(screen.getByText("Stale")).toBeDefined());
    expect(within(container.querySelector(".sessions-list") as HTMLElement).queryByText("Failed")).toBeNull();
    expect(renderedNames(container)).toEqual(["Other task", "Target session"]);
    expect(updated.getAttribute("aria-pressed")).toBe("true");
    expect(updated.getAttribute("aria-label")).toContain("newest first");
  });

  it("keeps repository-qualified selection through an Updated metadata reorder and follows rendered keyboard order", async () => {
    vi.useFakeTimers();
    setSessions([
      session({ id: "selected", task_name: "Selected task", created: 20, status_changed_at: 100 }),
      session({ id: "other", task_name: "Other task", created: 10, status_changed_at: 200 }),
    ]);
    const { container } = render(
      <SessionsList
        knownRepos={KNOWN}
        allRepos={false}
        activeRepo="/r"
        onOpen={() => {}}
        registerNav={(nav) => {
          currentNav = nav;
        }}
        onCreateSession={() => {}}
        onCreateTask={() => {}}
      />,
    );
    await vi.waitFor(() => expect(renderedNames(container)).toEqual(["Selected task", "Other task"]));
    fireEvent.click(screen.getByRole("button", { name: /^Updated:/ }));
    expect(renderedNames(container)).toEqual(["Other task", "Selected task"]);
    expect(container.querySelector(".row.sel .rtt")?.textContent).toBe("Selected task");

    setSessions([{ ...sessionItems[0], status_changed_at: 300 }, sessionItems[1]]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    await vi.waitFor(() => expect(renderedNames(container)).toEqual(["Selected task", "Other task"]));
    expect(container.querySelector(".row.sel .rtt")?.textContent).toBe("Selected task");
    expect(screen.getByRole("button", { name: /^Updated:/ }).getAttribute("aria-label")).toContain("newest first");

    await navReady(() => currentNav);
    act(() => requireNav(currentNav).moveRow(1));
    expect(container.querySelector(".row.sel .rtt")?.textContent).toBe("Other task");
  });

  it("keeps both exact timestamp descriptions in the time column and advances them from one surface clock", async () => {
    vi.useFakeTimers();
    const now = 1_700_000_120;
    vi.setSystemTime(now * 1000);
    setSessions([
      session({ id: "timed", task_name: "Timed task", created: 2, started_at: now - 60, status_changed_at: now - 3600 }),
      session({ id: "also-timed", task_name: "Other task", created: 1, started_at: now - 120, status_changed_at: now - 7200 }),
    ]);
    const { container } = render(
      <SessionsList knownRepos={KNOWN} allRepos={false} activeRepo="/r" onOpen={() => {}} registerNav={() => {}} onCreateSession={() => {}} onCreateTask={() => {}} />,
    );
    await vi.waitFor(() => expect(renderedNames(container)).toEqual(["Timed task", "Other task"]));
    const row = screen.getByText("Timed task").closest(".row") as HTMLElement;
    const times = [...row.querySelectorAll(".session-row-times time")];
    expect(times[0].textContent).toContain("1m");
    expect(times[0].getAttribute("title")).toContain(`Started ${new Date((now - 60) * 1000).toLocaleString()}`);
    expect(times[1].getAttribute("title")).toContain(`Status changed ${new Date((now - 3600) * 1000).toLocaleString()}`);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(times[0].textContent).toContain("2m");
  });
});

describe("session work names", () => {
  it("shows a waiting ellipsis for a live unnamed Vinculum session and keeps the task name", async () => {
    setSessions([session({ id: "waiting", task_name: "Waiting task" }), session({ id: "terminal", harness: "no-harness", task_name: "Terminal task" })]);
    showObservations({
      "/r:a-task:waiting": busyObservation,
      "/r:a-task:terminal": busyObservation,
    });
    const { container } = render(
      <SessionsList knownRepos={KNOWN} allRepos={false} activeRepo="/r" onOpen={() => {}} registerNav={() => {}} onCreateSession={() => {}} onCreateTask={() => {}} />,
    );
    expect(await screen.findByRole("status", { name: "Waiting for session name" })).toBeDefined();
    const waiting = screen.getByText("Waiting task").closest(".row") as HTMLElement;
    expect(waiting.querySelector(".rtt")?.textContent).toBe("...");
    expect(screen.getByText("Terminal task").closest(".rtt")?.textContent).toBe("Terminal task");
    expect(renderedNames(container)).toEqual(["...", "Terminal task"]);
    fireEvent.click(within(waiting).getByRole("button", { name: "Rename session" }));
    expect(screen.getByRole("textbox", { name: "Session name" })).toBeDefined();
  });

  it("rename_keeps_repo_qualified_selection_through_stream_updates", async () => {
    vi.useFakeTimers();
    const original = session({ created: 20, name: "Original name", subtask_manager: true, subtask_slug: "child", subtask_name: "Current child" });
    const foreign = session({ repo_path: "/other", name: "Foreign name" });
    setSessions([original, foreign]);
    const onOpen = vi.fn();
    const { container } = render(
      <SessionsList knownRepos={KNOWN} allRepos activeRepo="/r" onOpen={onOpen} registerNav={() => {}} onCreateSession={() => {}} onCreateTask={() => {}} />,
    );
    await act(async () => {});
    expect(screen.getByText("Original name")).toBeDefined();
    expect(screen.getByText("Current child")).toBeDefined();
    expect(container.querySelector(".row.sel .rtt")?.textContent).toBe("Original name");
    const row = screen.getByText("Original name").closest(".row") as HTMLElement;
    fireEvent.click(within(row).getByRole("button", { name: "Rename session" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Session name" }), { target: { value: "Committed name" } });
    setSessions([{ ...original, name: "Committed name", name_source: "user" }, foreign]);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Session name" }), { key: "Enter" });
    await act(async () => {});
    expect(mocks.renameSession).toHaveBeenCalledWith({ repoPath: "/r", taskSlug: "a-task", sessionId: "s1", name: "Committed name" });
    expect(onOpen).not.toHaveBeenCalled();
    expect(container.querySelector(".row.sel .rtt")?.textContent).toBe("Committed name");
    expect(screen.getByText("Foreign name")).toBeDefined();
    act(() => setSessions([{ ...original, name: "External name" }, foreign]));
    expect(screen.getByText("External name")).toBeDefined();
    fireEvent.click(screen.getByText("Foreign name"));
    expect(onOpen).toHaveBeenLastCalledWith(foreign);
  });

  it("keeps an archived session editable and retains its draft after a failed save", async () => {
    const archived = session({ name: "Retained work", archived: true });
    setSessions([archived]);
    mocks.renameSession.mockRejectedValueOnce(new Error("Naming file is busy"));
    const onOpen = vi.fn();
    render(<SessionsList knownRepos={KNOWN} allRepos={false} activeRepo="/r" onOpen={onOpen} registerNav={() => {}} onCreateSession={() => {}} onCreateTask={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Include archived", pressed: false }));
    fireEvent.click(await screen.findByRole("button", { name: "Rename session" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Session name" }), { target: { value: "Committed name" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Session name" }), { key: "Enter" });
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "Naming file is busy");
    expect(screen.getByText("Retained work")).toBeDefined();
    expect(screen.getByRole("textbox", { name: "Session name" })).toHaveProperty("value", "Committed name");
    setSessions([{ ...archived, name: "Committed name" }]);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Committed name");
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("ignores previous repo save failures without closing the current editor", async () => {
    const original = session({ name: "Repo A work" });
    const other = session({ repo_path: "/other", name: "Repo B work" });
    setSessions([original, other]);
    const props = { allRepos: false, onOpen: vi.fn(), registerNav: vi.fn(), onCreateSession: vi.fn(), onCreateTask: vi.fn() };
    const { rerender } = render(<SessionsList knownRepos={KNOWN} {...props} activeRepo="/r" />);
    fireEvent.click(await screen.findByRole("button", { name: "Rename session" }));
    const pendingSave = deferred<never>();
    mocks.renameSession.mockReturnValueOnce(pendingSave.promise);
    fireEvent.change(screen.getByRole("textbox", { name: "Session name" }), { target: { value: "Late A work" } });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Session name" }), { key: "Enter" });
    rerender(<SessionsList knownRepos={KNOWN} {...props} activeRepo="/other" />);
    await screen.findByText("Repo B work");
    fireEvent.click(screen.getByRole("button", { name: "Rename session" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Session name" }), { target: { value: "B draft" } });
    await act(async () => {
      pendingSave.reject(new Error("Old repo error"));
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Session name" })).toHaveProperty("value", "B draft");
    expect(screen.queryByText("Repo A work")).toBeNull();
  });

  it("keeps another row draft and focus when a previous row save commits", async () => {
    const first = session({ id: "first", name: "First work" });
    const second = session({ id: "second", name: "Second work" });
    setSessions([first, second]);
    const pending = deferred<{ name: string; source: "user" }>();
    mocks.renameSession.mockReturnValueOnce(pending.promise);
    render(<SessionsList knownRepos={KNOWN} allRepos={false} activeRepo="/r" onOpen={vi.fn()} registerNav={vi.fn()} onCreateSession={vi.fn()} onCreateTask={vi.fn()} />);
    const firstRow = (await screen.findByText("First work")).closest(".row") as HTMLElement;
    const secondRow = screen.getByText("Second work").closest(".row") as HTMLElement;
    fireEvent.click(within(firstRow).getByRole("button", { name: "Rename session" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Session name" }), { target: { value: "Committed first" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(within(secondRow).getByRole("button", { name: "Rename session" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Session name" }), { target: { value: "Unsubmitted second draft" } });
    setSessions([{ ...first, name: "Committed first" }, second]);
    await act(async () => {
      pending.resolve({ name: "Committed first", source: "user" });
    });
    expect(screen.getByText("Committed first")).toBeDefined();
    expect(within(secondRow).getByRole("textbox", { name: "Session name" })).toHaveProperty("value", "Unsubmitted second draft");
    expect(document.activeElement).toBe(within(secondRow).getByRole("textbox", { name: "Session name" }));
    expect(mocks.renameSession).toHaveBeenCalledTimes(1);
  });
});

describe("SessionsList filtering", () => {
  it.each([
    { filter: "running", reason: "idle" },
    { filter: "waiting", reason: "waiting_for_input" },
    { filter: "search", reason: "waiting_for_approval" },
  ] as const)("delivers attention exactly once when $filter hides one side of a transition", async ({ filter, reason }) => {
    vi.useFakeTimers();
    setSessions([session({ name: "Agent work" })]);
    showObservations({ "/r:a-task:s1": busyObservation });
    const { container } = render(
      <SessionsList knownRepos={KNOWN} allRepos={false} activeRepo="/r" onOpen={vi.fn()} registerNav={vi.fn()} onCreateSession={vi.fn()} onCreateTask={vi.fn()} />,
    );
    await act(async () => {});
    expect(renderedNames(container)).toEqual(["Agent work"]);
    expect(mocks.notifySessionAttention).not.toHaveBeenCalled();
    if (filter === "search") {
      fireEvent.change(screen.getByLabelText("Search sessions"), { target: { value: "unrelated" } });
    } else {
      fireEvent.change(screen.getByLabelText("Status"), { target: { value: filter } });
    }
    showObservations({
      "/r:a-task:s1": {
        ...busyObservation,
        state: { ...busyObservation.state, agent: reason === "idle" ? { state: reason } : { state: reason, correlation_id: "pending-prompt" } },
      },
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(renderedNames(container)).toEqual(filter === "waiting" ? ["Agent work"] : []);
    expect(mocks.notifySessionAttention).toHaveBeenCalledExactlyOnceWith(
      `session — ${{ idle: "idle, needs you", waiting_for_input: "waiting for your input", waiting_for_approval: "waiting for your approval" }[reason]}`,
    );
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(renderedNames(container)).toEqual(["Agent work"]);
    expect(mocks.notifySessionAttention).toHaveBeenCalledTimes(1);
  });

  it("searches names, task context, step, and model, and keeps no matches distinct from no sessions", async () => {
    setSessions([
      session({ id: "named", name: "Refactor parser", task_name: "Parser task", created: 30 }),
      session({ id: "review", task_name: "Review task", created: 20, phase: "prepare-review", step_title: "Prepare review" }),
      session({ id: "model", task_name: "Model task", created: 10, phase: "build", step_title: "Build", model: "anthropic/claude-sonnet" }),
    ]);
    const { container } = render(
      <SessionsList knownRepos={KNOWN} allRepos={false} activeRepo="/r" onOpen={() => {}} registerNav={() => {}} onCreateSession={() => {}} onCreateTask={() => {}} />,
    );
    await waitFor(() => expect(renderedNames(container)).toEqual(["Refactor parser", "Review task", "Model task"]));
    const search = screen.getByLabelText("Search sessions");

    fireEvent.change(search, { target: { value: "parser" } });
    expect(renderedNames(container)).toEqual(["Refactor parser"]);
    fireEvent.change(search, { target: { value: "prepare REVIEW" } });
    expect(renderedNames(container)).toEqual(["Review task"]);
    fireEvent.change(search, { target: { value: "sonnet" } });
    expect(renderedNames(container)).toEqual(["Model task"]);

    fireEvent.change(search, { target: { value: "nothing like this" } });
    expect(renderedNames(container)).toEqual([]);
    const noMatches = container.querySelector(".sessions-no-matches") as HTMLElement;
    expect(noMatches).not.toBeNull();
    expect(screen.queryByText("No sessions yet.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(renderedNames(container)).toEqual(["Refactor parser", "Review task", "Model task"]);
    expect(search).toHaveProperty("value", "");
    expect(container.querySelector(".sessions-no-matches")).toBeNull();
  });

  it("groups status from observations and never files an unobserved session as Not started", async () => {
    setSessions([
      session({ id: "unobserved", task_name: "Unobserved task", created: 30, phase: "a" }),
      session({ id: "never", task_name: "Never task", created: 20, phase: "b" }),
      session({ id: "busy", name: "Busy work", created: 10, phase: "c" }),
    ]);
    showObservations({
      "/r:a-task:never": { lifecycle: { state: "never_started" }, state: null, checkpoint: {} },
      "/r:a-task:busy": busyObservation,
    });
    const { container } = render(
      <SessionsList knownRepos={KNOWN} allRepos={false} activeRepo="/r" onOpen={() => {}} registerNav={() => {}} onCreateSession={() => {}} onCreateTask={() => {}} />,
    );
    const status = screen.getByLabelText("Status");

    fireEvent.change(status, { target: { value: "not_started" } });
    await waitFor(() => expect(renderedNames(container)).toEqual(["Never task"]));
    fireEvent.change(status, { target: { value: "unknown" } });
    expect(renderedNames(container)).toEqual(["Unobserved task"]);
    fireEvent.change(status, { target: { value: "running" } });
    expect(renderedNames(container)).toEqual(["Busy work"]);
    expect(within(status).queryByRole("option", { name: "Archived" })).toBeNull();
  });

  it("includes archived sessions alongside active work and clears an archived-only filter when inclusion is disabled", async () => {
    setSessions([session({ id: "active", name: "Current work" }), session({ id: "archived", name: "Archived work", archived: true })]);
    const { container } = render(
      <SessionsList knownRepos={KNOWN} allRepos={false} activeRepo="/r" onOpen={() => {}} registerNav={() => {}} onCreateSession={() => {}} onCreateTask={() => {}} />,
    );
    await waitFor(() => expect(renderedNames(container)).toEqual(["Current work"]));

    fireEvent.click(screen.getByRole("button", { name: "Include archived", pressed: false }));
    await waitFor(() => expect(renderedNames(container)).toEqual(["Current work", "Archived work"]));
    const status = screen.getByLabelText("Status");
    fireEvent.change(status, { target: { value: "archived" } });
    expect(renderedNames(container)).toEqual(["Archived work"]);

    fireEvent.click(screen.getByRole("button", { name: "Include archived", pressed: true }));
    await waitFor(() => expect(renderedNames(container)).toEqual(["Current work"]));
    expect(status).toHaveProperty("value", "all");
    expect(within(status).queryByRole("option", { name: "Archived" })).toBeNull();
  });

  it("keeps keyboard selection and open on visible rows through filtering and polling", async () => {
    vi.useFakeTimers();
    const alpha = session({ id: "alpha", name: "Alpha work", created: 30 });
    const beta = session({ id: "beta", name: "Beta work", created: 20 });
    const gamma = session({ id: "gamma", name: "Gamma notes", created: 10 });
    setSessions([alpha, beta, gamma]);
    const onOpen = vi.fn();
    const { container } = render(
      <SessionsList
        knownRepos={KNOWN}
        allRepos={false}
        activeRepo="/r"
        onOpen={onOpen}
        registerNav={(nav) => {
          currentNav = nav;
        }}
        onCreateSession={() => {}}
        onCreateTask={() => {}}
      />,
    );
    await vi.waitFor(() => expect(renderedNames(container)).toEqual(["Alpha work", "Beta work", "Gamma notes"]));
    await navReady(() => currentNav);
    act(() => requireNav(currentNav).moveRow(1));
    const selectedName = () => container.querySelector(".row.sel .rtt")?.textContent;
    expect(selectedName()).toBe("Beta work");

    const search = screen.getByLabelText("Search sessions");
    fireEvent.change(search, { target: { value: "work" } });
    expect(renderedNames(container)).toEqual(["Alpha work", "Beta work"]);
    expect(selectedName()).toBe("Beta work");

    setSessions([alpha, { ...beta, created: 40 }, gamma]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    await vi.waitFor(() => expect(renderedNames(container)).toEqual(["Beta work", "Alpha work"]));
    expect(selectedName()).toBe("Beta work");

    act(() => requireNav(currentNav).moveRow(1));
    act(() => requireNav(currentNav).moveRow(1));
    expect(selectedName()).toBe("Alpha work");
    act(() => requireNav(currentNav).openSelected());
    expect(onOpen).toHaveBeenLastCalledWith(alpha);

    fireEvent.change(search, { target: { value: "gamma" } });
    expect(selectedName()).toBe("Gamma notes");
    act(() => requireNav(currentNav).openSelected());
    expect(onOpen).toHaveBeenLastCalledWith(gamma);

    fireEvent.change(search, { target: { value: "" } });
    expect(renderedNames(container)).toEqual(["Beta work", "Alpha work", "Gamma notes"]);
    expect(selectedName()).toBe("Gamma notes");
  });
});
