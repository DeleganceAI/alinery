import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { daemonTransport } from "../daemon/transport";
import { fakeBoard } from "../test/boardHooks";
import { navReady, requireNav } from "../test/nav";
import { sessionDaemon } from "../test/sessionDaemon";
import { taskAction } from "../test/taskMenu";
import type { BoardNav, BoardTask, SessionListItem, TaskActivitySummary } from "../types";
import { useHotkeys } from "../useHotkeys";
import { flattenTaskRows, TaskList } from "./TaskList";

let daemon = sessionDaemon();
vi.mock("../daemon/transport", () => ({ daemonTransport: vi.fn() }));
// The real lookup, unless a test answers for it.
const listTaskPullRequests = vi.hoisted(() => vi.fn());
vi.mock("../sync/git", async (actual) => {
  const real = await actual<typeof import("../sync/git")>();
  listTaskPullRequests.mockImplementation(real.listTaskPullRequests);
  return { ...real, listTaskPullRequests };
});
vi.mock("../sync/board", async (actual) => (await import("../test/boardHooks")).boardHooks(await actual()));
vi.mock("../ipc", async () => (await import("../test/mockIpc")).mockIpc());

function task(slugOrOverrides: string | Partial<BoardTask> = "a-task", taskOverrides: Partial<BoardTask> = {}): BoardTask {
  const slug = typeof slugOrOverrides === "string" ? slugOrOverrides : "a-task";
  const overrides = typeof slugOrOverrides === "string" ? taskOverrides : slugOrOverrides;
  return {
    name: slug === "a-task" ? "A task" : slug.toUpperCase(),
    slug,
    requested_slug: slug,
    parent_task: "",
    active_subtask: "",
    branch: slug,
    worktree: `/worktrees/${slug}`,
    has_worktree: true,
    created: 1,
    archived: false,
    pr_url: "",
    linear_id: "",
    github_issue: "",
    playbook: "superdevelop",
    auto_advance: [],
    draft: false,
    repo_path: "/r",
    session_count: 2,
    playbook_title: "SuperDevelop",
    playbook_steps: [],
    updated: 1,
    current_phase: "tdd",
    current_step_title: "TDD",
    latest_session_title: "TDD",
    latest_session_column_key: "implementation",
    current_column_key: "implementation",
    current_column_title: "Implementation",
    ...overrides,
  };
}

const summary = (overrides: Partial<TaskActivitySummary> = {}): TaskActivitySummary => ({
  status: "waiting_for_input",
  active_session: {
    id: "older-design",
    worktree: "/w/a-task",
    phase: "design",
    harness: "vinculum",
    model: "",
    playbook: "superdevelop",
    generic: false,
    step_title: "Design",
  },
  ...overrides,
});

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

beforeEach(() => {
  window.localStorage.clear();
  fakeBoard.reset();
  daemon = sessionDaemon();
  vi.mocked(daemonTransport).mockImplementation((repo) => daemon.transport(repo));
});

afterEach(async () => {
  cleanup();
  // Mount starts the existing TaskDetail preload; this suite owns its completion
  // even when a test unmounts before the dependency graph finishes evaluating.
  await import("./TaskDetail");
  await vi.dynamicImportSettled();
  window.localStorage.clear();
  fakeBoard.reset();
  vi.clearAllMocks();
});

describe("Task List duplicate selection", () => {
  it("passes the repository-qualified highlighted row and renders no row action", async () => {
    fakeBoard.set({
      tasks: [task("same", { name: "First", repo_path: "/repo-a", worktree: "/repo-a/same" }), task("same", { name: "Second", repo_path: "/repo-b", worktree: "/repo-b/same" })],
    });
    const onDuplicate = vi.fn();
    let nav: BoardNav | null = null;
    render(
      <TaskList
        scopeKey="test"
        knownRepos={["/r", "/repo-a", "/repo-b"]}
        configuredHosts={{}}
        hostStates={{}}
        repos={["/repo-a", "/repo-b"]}
        allRepos
        onOpen={() => {}}
        onDuplicate={onDuplicate}
        onOpenActiveSession={() => {}}
        onOpenSession={() => {}}
        registerNav={(next) => {
          if (next) nav = next;
        }}
        onCreate={() => {}}
      />,
    );
    // Wait for BOTH rows, not just the first. The nav handle closes over the rows it was built
    // with, so acting while the second repository's task is still loading duplicates against a
    // one-row list and reports the wrong repo_path. Also wait for a selected row: nav can register
    // on the empty first paint (selectedTask null), and under suite load that handle can still be
    // the one navReady returns if we do not wait for selection to land.
    await waitFor(() => {
      expect(screen.getByText("First")).toBeDefined();
      expect(screen.getByText("Second")).toBeDefined();
      expect(document.querySelector("tr.sel")).toBeTruthy();
    });

    await navReady(() => nav);
    act(() => requireNav(nav).duplicateSelected());
    await waitFor(() => expect(onDuplicate).toHaveBeenLastCalledWith(expect.objectContaining({ slug: "same", repo_path: "/repo-a" })));

    act(() => requireNav(nav).moveRow(1));
    act(() => requireNav(nav).duplicateSelected());
    await waitFor(() => expect(onDuplicate).toHaveBeenLastCalledWith(expect.objectContaining({ slug: "same", repo_path: "/repo-b" })));
    expect(screen.queryByTitle(/Duplicate task/i)).toBeNull();
  });
});

describe("selected row reveal", () => {
  const props = {
    scopeKey: "test",
    knownRepos: ["/r"],
    configuredHosts: {},
    hostStates: {},
    repos: ["/r"],
    allRepos: false,
    onOpen: vi.fn(),
    onDuplicate: vi.fn(),
    onOpenActiveSession: vi.fn(),
    onOpenSession: vi.fn(),
    onCreate: vi.fn(),
  };
  let scrolled: { element: HTMLElement; options: ScrollIntoViewOptions | boolean | undefined }[];
  beforeEach(() => {
    scrolled = [];
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value: function (this: HTMLElement, options?: ScrollIntoViewOptions | boolean) {
        scrolled.push({ element: this, options });
      },
    });
  });
  afterEach(() => {
    delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
  });
  const expectReveal = (row: Element | null) => {
    expect(row).not.toBeNull();
    expect(document.querySelector("tr.sel")).toBe(row);
    expect(scrolled).toHaveLength(1);
    expect(scrolled[0].element).toBe(row);
    expect(scrolled[0].options).toEqual({ block: "nearest" });
    scrolled.length = 0;
  };
  it("reveals each newly selected task across both tables and its nested session without moving DOM focus", async () => {
    fakeBoard.set({ tasks: [task("a"), task("b"), task("c")], sessions: [session({ task_slug: "a", name: "Nested session" })] });
    let nav: BoardNav | null = null;
    render(
      <TaskList
        {...props}
        registerNav={(next) => {
          nav = next;
        }}
      />,
    );
    fireEvent.click(taskAction("A", "Pin"));
    fireEvent.click(screen.getByRole("button", { name: "Show Sessions" }));
    await screen.findByText("Nested session");
    const search = screen.getByRole("searchbox");
    search.focus();
    scrolled.length = 0;
    act(() => requireNav(nav).moveRow(1));
    expectReveal(screen.getByText("Nested session").closest("tr"));
    expect(document.activeElement).toBe(search);
    act(() => requireNav(nav).moveRow(1));
    expectReveal(screen.getByText("B").closest("tr"));
    act(() => requireNav(nav).moveRow(1));
    expectReveal(screen.getByText("C").closest("tr"));
    act(() => requireNav(nav).moveRow(-3));
    expectReveal(
      within(screen.getByRole("rowgroup", { name: "Pinned task families" }))
        .getByText("A")
        .closest("tr"),
    );
    expect(document.activeElement).toBe(search);
    act(() => fakeBoard.set({ activity: { "/r:a": summary() } }));
    fireEvent.click(screen.getByRole("button", { name: "Sort by Name" }));
    expect(scrolled).toEqual([]);
    expect(document.activeElement).toBe(search);
  });
  it.each(["pin", "unpin"])("reveals the resolved %s destination when the selected identity moves sections", (operation) => {
    fakeBoard.set({ tasks: [...Array.from({ length: 80 }, (_, i) => task(`ordinary-${i}`)), task("zed", { name: "Zed" })] });
    if (operation === "unpin")
      window.localStorage.setItem(
        "alinery:task-list:pins",
        JSON.stringify({ version: 1, roots: [{ repoKey: "/r", taskSlug: "zed", recognition: { taskName: "Zed", repositoryName: "r", serverLabel: "This computer" } }] }),
      );
    render(<TaskList {...props} registerNav={() => {}} />);
    const source = screen.getByRole("button", { name: "Zed actions" });
    act(() => source.focus()); // Focusing the nested control already selects this exact task.
    const selectedKey = source.closest<HTMLElement>("tr")?.dataset.rowKey;
    const scroller = document.querySelector<HTMLElement>(".task-collection-scroll");
    expect(scroller).not.toBeNull();
    if (scroller) scroller.scrollTop = 1000;
    scrolled.length = 0;
    fireEvent.click(taskAction("Zed", operation === "pin" ? "Pin" : "Unpin"));
    const destination = within(screen.getByRole("rowgroup", { name: operation === "pin" ? "Pinned task families" : "Ordinary tasks" })).getByRole("button", {
      name: "Zed actions",
    });
    expect(destination).not.toBe(source);
    expect(document.activeElement).toBe(destination);
    expect(destination.closest<HTMLElement>("tr")?.dataset.rowKey).toBe(selectedKey);
    expect(document.querySelector("tr.sel")).toBe(destination.closest("tr"));
    expect(scrolled).toEqual([{ element: destination, options: { block: "nearest" } }]);
  });
  it("reveals initial selection when rows arrive after mount", () => {
    fakeBoard.set({ ready: false });
    render(<TaskList {...props} registerNav={() => {}} />);
    expect(document.querySelector("tr.sel")).toBeNull();
    expect(scrolled).toEqual([]);
    act(() => fakeBoard.set({ ready: true, tasks: [task("late")] }));
    expectReveal(screen.getByText("LATE").closest("tr"));
  });
});

describe("flattenTaskRows", () => {
  it("produces deterministic pre-order rows for arbitrary nesting", () => {
    const rows = flattenTaskRows([
      task("c", { parent_task: "b", created: 3 }),
      task("other", { created: 4 }),
      task("a", { active_subtask: "b", created: 1 }),
      task("b", { parent_task: "a", active_subtask: "c", created: 2 }),
    ]);

    expect(rows.map((row) => [row.task.slug, row.depth])).toEqual([
      ["a", 0],
      ["b", 1],
      ["c", 2],
      ["other", 0],
    ]);
  });

  it("isolates identical slugs and parent pointers by repository", () => {
    const rows = flattenTaskRows([
      task("parent", { repo_path: "/repo-b", created: 1 }),
      task("child", { repo_path: "/repo-a", parent_task: "parent", created: 2 }),
      task("parent", { repo_path: "/repo-a", created: 1 }),
      task("child", { repo_path: "/repo-b", parent_task: "parent", created: 2 }),
    ]);

    expect(rows.map((row) => `${row.task.repo_path}:${row.task.slug}:${row.depth}`)).toEqual(["/repo-a:parent:0", "/repo-a:child:1", "/repo-b:parent:0", "/repo-b:child:1"]);
  });

  it("keeps a child reachable when its parent is not in the visible set", () => {
    const rows = flattenTaskRows([task("child", { parent_task: "filtered-parent" })]);
    expect(rows).toMatchObject([{ task: { slug: "child" }, depth: 0, parentHidden: true }]);
  });
});

describe("Task List relationship projection", () => {
  it("renders nested rows and moves keyboard selection over the flattened order", async () => {
    fakeBoard.set({ tasks: [task("child", { parent_task: "parent", created: 2 }), task("parent", { active_subtask: "child", created: 1 })] });
    const onOpen = vi.fn();
    let nav: BoardNav | null = null;
    render(
      <TaskList
        scopeKey="test"
        knownRepos={["/r", "/repo-a", "/repo-b"]}
        configuredHosts={{}}
        hostStates={{}}
        repos={["/r"]}
        allRepos={false}
        onOpen={onOpen}
        onDuplicate={() => {}}
        onOpenActiveSession={() => {}}
        onOpenSession={() => {}}
        onCreate={() => {}}
        registerNav={(next) => {
          if (next) nav = next;
        }}
      />,
    );
    await screen.findByText("PARENT");
    const names = [...document.querySelectorAll(".task-name-text")].map((node) => node.textContent);
    expect(names).toEqual(["PARENT", "CHILD"]);
    expect(document.querySelectorAll(".task-name-cell.nested")).toHaveLength(1);

    await navReady(() => nav);
    await act(async () => requireNav(nav).moveRow(1));
    await act(async () => requireNav(nav).openSelected());
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ slug: "child" }));
  });

  it("includes archived child history alongside active tasks and can hide it again", async () => {
    fakeBoard.set({ tasks: [task("parent", { created: 1 }), task("child", { parent_task: "parent", archived: true, created: 2 })] });
    render(
      <TaskList
        scopeKey="test"
        knownRepos={["/r", "/repo-a", "/repo-b"]}
        configuredHosts={{}}
        hostStates={{}}
        repos={["/r"]}
        allRepos={false}
        onOpen={() => {}}
        onDuplicate={() => {}}
        onOpenActiveSession={() => {}}
        onOpenSession={() => {}}
        onCreate={() => {}}
        registerNav={() => {}}
      />,
    );
    await screen.findByText("PARENT");
    expect(screen.queryByText("CHILD")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Include archived" }));
    await screen.findByText("CHILD");
    expect([...document.querySelectorAll(".task-name-text")].map((node) => node.textContent)).toEqual(["PARENT", "CHILD"]);
    expect(screen.getByRole("button", { name: "Include archived", pressed: true })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Include archived" }));
    await waitFor(() => expect(screen.queryByText("CHILD")).toBeNull());
    expect(screen.getByText("PARENT")).toBeDefined();
    expect(screen.getByRole("button", { name: "Include archived", pressed: false })).toBeDefined();
  });

  it("marks a visible child whose parent is filtered out", async () => {
    fakeBoard.set({ tasks: [task("child", { parent_task: "filtered-parent" })] });
    render(
      <TaskList
        scopeKey="test"
        knownRepos={["/r", "/repo-a", "/repo-b"]}
        configuredHosts={{}}
        hostStates={{}}
        repos={["/r"]}
        allRepos={false}
        onOpen={() => {}}
        onDuplicate={() => {}}
        onOpenActiveSession={() => {}}
        onOpenSession={() => {}}
        onCreate={() => {}}
        registerNav={() => {}}
      />,
    );
    await screen.findByText("CHILD");
    expect(screen.getByText("Child of filtered-parent")).toBeDefined();
  });

  it("shows a repo without a daemon connection as its banner and no rows", async () => {
    fakeBoard.set({ tasks: [task()], down: ["/r"] });
    render(
      <TaskList
        scopeKey="test"
        knownRepos={["/r", "/repo-a", "/repo-b"]}
        configuredHosts={{}}
        hostStates={{}}
        repos={["/r"]}
        allRepos={false}
        onOpen={() => {}}
        onDuplicate={() => {}}
        onOpenActiveSession={() => {}}
        onOpenSession={() => {}}
        onCreate={() => {}}
        registerNav={() => {}}
      />,
    );
    await screen.findByText("r: no daemon connection");
    expect(document.querySelectorAll(".task-name-text")).toHaveLength(0);
    expect(screen.queryByTestId("grid-starter-gate")).toBeNull();
  });
});

describe("TaskList empty", () => {
  it("creates from the picked goal and offers the guide", async () => {
    const onCreate = vi.fn();
    const onReplayOnboarding = vi.fn();
    render(
      <TaskList
        scopeKey="test"
        knownRepos={["/r", "/repo-a", "/repo-b"]}
        configuredHosts={{}}
        hostStates={{}}
        repos={["/r"]}
        allRepos={false}
        onOpen={() => {}}
        onDuplicate={() => {}}
        onOpenActiveSession={() => {}}
        onOpenSession={() => {}}
        registerNav={() => {}}
        onCreate={onCreate}
        onReplayOnboarding={onReplayOnboarding}
      />,
    );
    const deck = within(await screen.findByTestId("grid-starter-gate"));
    expect(deck.getByRole("heading", { name: "What do you want to accomplish?" })).toBeTruthy();
    fireEvent.click(deck.getByRole("button", { name: /^Fix a bug/ }));
    expect(onCreate).toHaveBeenLastCalledWith({ scope: "bundled", key: "bug-hunting" }, expect.objectContaining({ name: "Fix a bug" }));
    fireEvent.click(deck.getByRole("button", { name: /^Make a PowerPoint/ }));
    expect(onCreate).toHaveBeenLastCalledWith({ scope: "bundled", key: "generic-session" }, expect.objectContaining({ name: "Make a PowerPoint" }));
    expect(deck.queryByRole("button", { name: "New task" })).toBeNull();
    expect(deck.getByRole("link", { name: "Browse the Playbook Library" })).toBeDefined();
    fireEvent.click(deck.getByRole("button", { name: "How playbooks work" }));
    expect(onReplayOnboarding).toHaveBeenCalledTimes(1);
  });

  it("shows only the highest-priority session status and opens the selected active session", async () => {
    const row = task();
    fakeBoard.set({ tasks: [row] });
    fakeBoard.set({ activity: { "/r:a-task": summary() } });
    const onOpen = vi.fn();
    const onOpenActiveSession = vi.fn();
    const onOpenSession = vi.fn();
    render(
      <TaskList
        scopeKey="test"
        knownRepos={["/r", "/repo-a", "/repo-b"]}
        configuredHosts={{}}
        hostStates={{}}
        repos={["/r"]}
        allRepos={false}
        onOpen={onOpen}
        onDuplicate={() => {}}
        onOpenActiveSession={onOpenActiveSession}
        onOpenSession={onOpenSession}
        registerNav={() => {}}
        onCreate={() => {}}
      />,
    );

    const activeButton = await screen.findByRole("button", { name: "Design" });
    const table = within(screen.getByRole("table"));
    expect(table.queryByLabelText("Running")).toBeNull();
    expect(table.getAllByLabelText("Needs input")).toHaveLength(1);

    fireEvent.click(activeButton);
    await waitFor(() => expect(onOpenActiveSession).toHaveBeenCalledWith(row, summary().active_session));
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("renders an em dash when no session is active", async () => {
    fakeBoard.set({ tasks: [task()] });
    fakeBoard.set({ activity: { "/r:a-task": summary({ status: null, active_session: null }) } });
    const { container } = render(
      <TaskList
        scopeKey="test"
        knownRepos={["/r", "/repo-a", "/repo-b"]}
        configuredHosts={{}}
        hostStates={{}}
        repos={["/r"]}
        allRepos={false}
        onOpen={() => {}}
        onDuplicate={() => {}}
        onOpenActiveSession={() => {}}
        onOpenSession={() => {}}
        registerNav={() => {}}
        onCreate={() => {}}
      />,
    );
    await screen.findByText("A task");
    expect(container.querySelector("tbody tr td:nth-child(3)")?.textContent).toBe("—");
  });
});

describe("Task List column sorting", () => {
  const names = () => [...document.querySelectorAll(".task-name-text")].map((node) => node.textContent);

  it("keeps tied Updated rows and selection stable across reordered polls, but follows real activity", async () => {
    vi.useFakeTimers();
    const epoch = 1_700_000_000;
    vi.setSystemTime(epoch * 1000);
    try {
      window.localStorage.setItem("alinery:task-list:sort", JSON.stringify({ field: "updated", direction: "desc" }));
      const alpha = task("alpha", { created: epoch - 120, updated: epoch - 60 });
      const beta = task("beta", { created: epoch - 120, updated: epoch - 60 });
      fakeBoard.set({ tasks: [beta, alpha] });
      let nav: BoardNav | null = null;
      const onOpen = vi.fn();
      render(
        <TaskList
          scopeKey="test"
          knownRepos={["/r", "/repo-a", "/repo-b"]}
          configuredHosts={{}}
          hostStates={{}}
          repos={["/r"]}
          allRepos={false}
          onOpen={onOpen}
          onDuplicate={() => {}}
          onOpenActiveSession={() => {}}
          onOpenSession={() => {}}
          onCreate={() => {}}
          registerNav={(next) => {
            nav = next;
          }}
        />,
      );
      await navReady(() => nav);
      expect(names()).toEqual(["ALPHA", "BETA"]);
      fireEvent.click(screen.getByText("BETA"));
      for (const tasks of [
        [alpha, beta],
        [beta, alpha],
      ]) {
        fakeBoard.set({ tasks: tasks });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(30_000);
        });
        expect(names()).toEqual(["ALPHA", "BETA"]);
        expect(document.querySelector("tr.sel .task-name-text")?.textContent).toBe("BETA");
      }
      expect([...document.querySelectorAll(".task-col-updated.age-cell")].map((cell) => cell.textContent)).toEqual(["2m", "2m"]);

      fakeBoard.set({ tasks: [alpha, { ...beta, updated: epoch + 60 }] });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_000);
      });
      expect(names()).toEqual(["BETA", "ALPHA"]);
      act(() => requireNav(nav).openSelected());
      expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ slug: "beta" }));
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });

  it("restores the selected column and direction after leaving and remounting the task list", async () => {
    fakeBoard.set({ tasks: [task("alpha", { created: 1, session_count: 2 }), task("beta", { created: 2, session_count: 10 })] });
    const list = (
      <TaskList
        scopeKey="test"
        knownRepos={["/r", "/repo-a", "/repo-b"]}
        configuredHosts={{}}
        hostStates={{}}
        repos={["/r"]}
        allRepos={false}
        onOpen={() => {}}
        onDuplicate={() => {}}
        onOpenActiveSession={() => {}}
        onOpenSession={() => {}}
        registerNav={() => {}}
        onCreate={() => {}}
      />
    );
    const { rerender } = render(list);
    await screen.findByText("ALPHA");
    fireEvent.click(screen.getByRole("button", { name: "Sort by Sessions" }));
    expect(names()).toEqual(["BETA", "ALPHA"]);

    rerender(<div>Settings</div>);
    rerender(list);
    await screen.findByText("ALPHA");
    expect(names()).toEqual(["BETA", "ALPHA"]);
    expect(screen.getByRole("button", { name: "Sort by Sessions" }).closest("th")?.getAttribute("aria-sort")).toBe("descending");

    fireEvent.click(screen.getByRole("button", { name: "Sort by Sessions" }));
    rerender(<div>Playbooks</div>);
    rerender(list);
    await screen.findByText("ALPHA");
    expect(names()).toEqual(["ALPHA", "BETA"]);
    expect(screen.getByRole("button", { name: "Sort by Sessions" }).closest("th")?.getAttribute("aria-sort")).toBe("ascending");
  });

  it.each([null, JSON.stringify({ field: "removed-column", direction: "desc" })])("shows recently updated tasks first without a valid saved sort (%s)", async (saved) => {
    if (saved !== null) window.localStorage.setItem("alinery:task-list:sort", saved);
    fakeBoard.set({ tasks: [task("alpha", { created: 1, updated: 30 }), task("beta", { created: 2, updated: 20 }), task("legacy", { created: 25, updated: 0 })] });
    render(
      <TaskList
        scopeKey="test"
        knownRepos={["/r", "/repo-a", "/repo-b"]}
        configuredHosts={{}}
        hostStates={{}}
        repos={["/r"]}
        allRepos={false}
        onOpen={() => {}}
        onDuplicate={() => {}}
        onOpenActiveSession={() => {}}
        onOpenSession={() => {}}
        registerNav={() => {}}
        onCreate={() => {}}
      />,
    );
    await screen.findByText("ALPHA");
    expect(names()).toEqual(["ALPHA", "LEGACY", "BETA"]);
    expect(screen.getByRole("button", { name: "Sort by Updated" }).closest("th")?.getAttribute("aria-sort")).toBe("descending");
    fireEvent.click(screen.getByRole("button", { name: "Sort by Created" }));
    expect(names()).toEqual(["LEGACY", "BETA", "ALPHA"]);
  });

  it("sorts every column in both directions using displayed values, numeric counts, and missing activity last", async () => {
    fakeBoard.set({
      tasks: [
        task("zulu", { name: "Zulu", created: 10, updated: 0, session_count: 2, playbook_title: "Charlie" }),
        task("alpha", { name: "Alpha", created: 20, updated: 5, session_count: 10, playbook_title: "", playbook: "Alpha" }),
        task("beta", { name: "Beta", created: 30, updated: 15, session_count: 1, playbook_title: "Bravo" }),
      ],
    });
    fakeBoard.set({
      activity: {
        "/r:zulu": summary({ status: "running" }),
        "/r:alpha": summary({
          status: "failed",
          active_session: { id: "build", worktree: "/w/alpha", phase: "build", harness: "vinculum", model: "", playbook: "superdevelop", generic: false, step_title: "Build" },
        }),
      },
    });
    const onOpen = vi.fn();
    render(
      <TaskList
        scopeKey="test"
        knownRepos={["/r", "/repo-a", "/repo-b"]}
        configuredHosts={{}}
        hostStates={{}}
        repos={["/r"]}
        allRepos={false}
        onOpen={onOpen}
        onDuplicate={() => {}}
        onOpenActiveSession={() => {}}
        onOpenSession={() => {}}
        registerNav={() => {}}
        onCreate={() => {}}
      />,
    );
    await screen.findByRole("button", { name: "Build" });

    const cases = [
      { label: "Name", direction: "ascending", first: ["Alpha", "Beta", "Zulu"], second: ["Zulu", "Beta", "Alpha"] },
      { label: "Playbook", direction: "ascending", first: ["Alpha", "Beta", "Zulu"], second: ["Zulu", "Beta", "Alpha"] },
      { label: "Active session", direction: "ascending", first: ["Alpha", "Zulu", "Beta"], second: ["Zulu", "Alpha", "Beta"] },
      { label: "Status", direction: "ascending", first: ["Alpha", "Zulu", "Beta"], second: ["Zulu", "Alpha", "Beta"] },
      { label: "Sessions", direction: "descending", first: ["Alpha", "Zulu", "Beta"], second: ["Beta", "Zulu", "Alpha"] },
      { label: "Created", direction: "descending", first: ["Beta", "Alpha", "Zulu"], second: ["Zulu", "Alpha", "Beta"] },
      { label: "Updated", direction: "descending", first: ["Beta", "Zulu", "Alpha"], second: ["Alpha", "Zulu", "Beta"] },
    ];
    for (const { label, direction, first, second } of cases) {
      const header = screen.getByRole("button", { name: `Sort by ${label}` });
      fireEvent.click(header);
      expect(names()).toEqual(first);
      expect(header.closest("th")?.getAttribute("aria-sort")).toBe(direction);
      expect(document.querySelectorAll("th[aria-sort]")).toHaveLength(1);
      fireEvent.click(header);
      expect(names()).toEqual(second);
      expect(header.closest("th")?.getAttribute("aria-sort")).toBe(direction === "ascending" ? "descending" : "ascending");
    }
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("sorts siblings within their parents and preserves selection and sorted navigation after reload", async () => {
    fakeBoard.set({
      tasks: [
        task("zulu", { created: 1 }),
        task("child-10", { parent_task: "zulu", created: 2 }),
        task("child-2", { parent_task: "zulu", created: 3 }),
        task("alpha", { created: 4 }),
        task("archived", { parent_task: "zulu", archived: true, created: 5 }),
      ],
    });
    let nav: BoardNav | null = null;
    const onOpen = vi.fn();
    render(
      <TaskList
        scopeKey="test"
        knownRepos={["/r", "/repo-a", "/repo-b"]}
        configuredHosts={{}}
        hostStates={{}}
        repos={["/r"]}
        allRepos={false}
        onOpen={onOpen}
        onDuplicate={() => {}}
        onOpenActiveSession={() => {}}
        onOpenSession={() => {}}
        registerNav={(next) => {
          if (next) nav = next;
        }}
        onCreate={() => {}}
      />,
    );
    await screen.findByText("ZULU");
    await navReady(() => nav);
    fireEvent.click(screen.getByRole("button", { name: "Sort by Name" }));
    expect(names()).toEqual(["ALPHA", "ZULU", "CHILD-2", "CHILD-10"]);
    act(() => requireNav(nav).openSelected());
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ slug: "zulu" }));
    act(() => requireNav(nav).moveRow(1));
    act(() => requireNav(nav).openSelected());
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ slug: "child-2" }));

    fireEvent.click(screen.getByRole("button", { name: "Include archived" }));
    await screen.findByText("ARCHIVED");
    expect(names()).toEqual(["ALPHA", "ZULU", "ARCHIVED", "CHILD-2", "CHILD-10"]);
    act(() => requireNav(nav).openSelected());
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ slug: "child-2" }));
    fireEvent.click(screen.getByRole("button", { name: "Sort by Name" }));
    expect(names()).toEqual(["ZULU", "CHILD-10", "CHILD-2", "ARCHIVED", "ALPHA"]);
    act(() => requireNav(nav).moveRow(-1));
    act(() => requireNav(nav).openSelected());
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ slug: "child-10" }));
  });
});

describe("Task List age refresh", () => {
  it("ages Created and Updated through unchanged polls without changing their timestamps", async () => {
    const epoch = 1_700_000_000;
    vi.useFakeTimers();
    vi.setSystemTime(epoch * 1000);
    try {
      // Only the minute tick may run on the fake clock, not the pull request column's refresh.
      window.localStorage.setItem("alinery:task-list:hidden-columns", '["pr"]');
      fakeBoard.set({ tasks: [task({ created: epoch, updated: epoch })] });
      const onOpen = vi.fn();
      let nav: BoardNav | null = null;
      render(
        <TaskList
          scopeKey="test"
          knownRepos={["/r", "/repo-a", "/repo-b"]}
          configuredHosts={{}}
          hostStates={{}}
          repos={["/r"]}
          allRepos={false}
          onOpen={onOpen}
          onDuplicate={() => {}}
          onOpenActiveSession={() => {}}
          onOpenSession={() => {}}
          onCreate={() => {}}
          registerNav={(next) => {
            nav = next;
          }}
        />,
      );
      await navReady(() => nav);
      const row = screen.getByText("A task").closest("tr");
      const ages = () => [...(row?.querySelectorAll(".age-cell") ?? [])].map((cell) => cell.textContent);
      const absolute = new Date(epoch * 1000).toLocaleString();
      expect(ages()).toEqual(["now", "now"]);
      expect([...(row?.querySelectorAll(".age-cell") ?? [])].map((cell) => cell.getAttribute("title"))).toEqual([absolute, absolute]);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(59_000);
      });
      expect(ages()).toEqual(["now", "now"]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect.soft(ages()).toEqual(["1m", "1m"]);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect.soft(ages()).toEqual(["2m", "2m"]);
      expect([...(row?.querySelectorAll(".age-cell") ?? [])].map((cell) => cell.getAttribute("title"))).toEqual([absolute, absolute]);
      act(() => requireNav(nav).openSelected());
      expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ repo_path: "/r", slug: "a-task", created: epoch, updated: epoch }));
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });
});

describe("Task List filters", () => {
  const names = () => [...document.querySelectorAll(".task-name-text")].map((node) => node.textContent);
  const selectedName = () => document.querySelector("tr.sel .task-name-text")?.textContent;

  it("keeps parent context and every keyboard action on visible rows while searching", async () => {
    fakeBoard.set({
      tasks: [
        task("parent", { name: "Payments epic", created: 1 }),
        task("child", { name: "Fix refund rounding", parent_task: "parent", branch: "fix-refunds", created: 2 }),
        task("other", { name: "Docs refresh", playbook_title: "Writing", created: 3 }),
      ],
    });
    const onOpen = vi.fn();
    const onDuplicate = vi.fn();
    let nav: BoardNav | null = null;
    render(
      <TaskList
        scopeKey="test"
        knownRepos={["/r", "/repo-a", "/repo-b"]}
        configuredHosts={{}}
        hostStates={{}}
        repos={["/r"]}
        allRepos={false}
        onOpen={onOpen}
        onDuplicate={onDuplicate}
        onOpenActiveSession={() => {}}
        onOpenSession={() => {}}
        onCreate={() => {}}
        registerNav={(next) => {
          if (next) nav = next;
        }}
      />,
    );
    await screen.findByText("Payments epic");
    await navReady(() => nav);
    expect(selectedName()).toBe("Payments epic");

    const search = screen.getByRole("searchbox", { name: "Search tasks" });
    // Nothing is pinned here, so the toolbar says "tasks" and has no pinned-versus-ordinary sentence to show.
    expect(screen.queryByText(/apply to ordinary tasks/)).toBeNull();
    expect(document.querySelector(".collection-count")?.textContent).toMatch(/^\d+ tasks$/);
    expect(screen.getByRole("button", { name: "Include archived" }).title).toBe("Show archived tasks and archived sessions.");
    fireEvent.change(search, { target: { value: "REFUNDS" } });
    expect(names()).toEqual(["Fix refund rounding"]);
    expect(screen.getByText("Child of Payments epic")).toBeDefined();
    expect(selectedName()).toBe("Fix refund rounding");

    act(() => requireNav(nav).moveRow(-1));
    act(() => requireNav(nav).moveRow(1));
    act(() => requireNav(nav).openSelected());
    expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ slug: "child" }));
    act(() => requireNav(nav).duplicateSelected());
    expect(onDuplicate).toHaveBeenLastCalledWith(expect.objectContaining({ slug: "child" }));
    act(() => requireNav(nav).archiveSelected());
    expect(screen.getByRole("alertdialog", { name: "Archive task" }).textContent).toContain("Fix refund rounding");
    fireEvent.click(screen.getByText("Cancel"));
    fireEvent.click(taskAction("Fix refund rounding", "Archive"));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alertdialog", { name: "Archive task" }).textContent).toContain("Fix refund rounding");
    fireEvent.click(screen.getByText("Cancel"));

    fireEvent.change(search, { target: { value: "writing" } });
    expect(names()).toEqual(["Docs refresh"]);
    expect(selectedName()).toBe("Docs refresh");

    fireEvent.change(search, { target: { value: "no such task" } });
    expect(names()).toEqual([]);
    expect(screen.getByText("No tasks match these filters.")).toBeDefined();
    expect(screen.queryByTestId("grid-starter-gate")).toBeNull();
    onOpen.mockClear();
    onDuplicate.mockClear();
    act(() => {
      requireNav(nav).openSelected();
      requireNav(nav).duplicateSelected();
      requireNav(nav).archiveSelected();
    });
    expect(onOpen).not.toHaveBeenCalled();
    expect(onDuplicate).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(search).toHaveProperty("value", "");
    expect(names()).toEqual(["Payments epic", "Fix refund rounding", "Docs refresh"]);
    expect(document.querySelectorAll(".task-name-cell.nested")).toHaveLength(1);
    expect(screen.queryByText(/^Child of/)).toBeNull();
    expect(selectedName()).toBe("Docs refresh");
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });

  it("filters by status and playbook and keeps filters and selection through polls", async () => {
    vi.useFakeTimers();
    try {
      fakeBoard.set({
        tasks: [task("alpha", { created: 1 }), task("beta", { created: 2 }), task("gamma", { created: 3, playbook_title: "Hotfix" }), task("unknown", { created: 5 })],
      });
      fakeBoard.set({
        activity: {
          "/r:alpha": summary({ status: "running" }),
          "/r:beta": summary({ status: null, active_session: null }),
          "/r:gamma": summary({ status: null, active_session: null }),
        },
      });
      const onOpen = vi.fn();
      let nav: BoardNav | null = null;
      render(
        <TaskList
          scopeKey="test"
          knownRepos={["/r", "/repo-a", "/repo-b"]}
          configuredHosts={{}}
          hostStates={{}}
          repos={["/r"]}
          allRepos={false}
          onOpen={onOpen}
          onDuplicate={() => {}}
          onOpenActiveSession={() => {}}
          onOpenSession={() => {}}
          onCreate={() => {}}
          registerNav={(next) => {
            nav = next;
          }}
        />,
      );
      await navReady(() => nav);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(screen.getByLabelText("Running")).toBeDefined();

      const status = screen.getByRole("combobox", { name: "Status" });
      const playbook = screen.getByRole("combobox", { name: "Playbook" });
      fireEvent.change(status, { target: { value: "none" } });
      expect(names()).toEqual(["BETA", "GAMMA"]);
      fireEvent.change(playbook, { target: { value: "Hotfix" } });
      expect(names()).toEqual(["GAMMA"]);
      fireEvent.change(playbook, { target: { value: "" } });
      expect(names()).toEqual(["BETA", "GAMMA"]);
      fireEvent.click(screen.getByText("GAMMA"));

      fakeBoard.set({
        tasks: [task("gamma", { created: 3, playbook_title: "Hotfix" }), task("delta", { created: 4 }), task("alpha", { created: 1 }), task("beta", { created: 2 })],
        activity: {
          "/r:alpha": summary({ status: "running" }),
          "/r:beta": summary({ status: null, active_session: null }),
          "/r:gamma": summary({ status: null, active_session: null }),
          "/r:delta": summary({ status: null, active_session: null }),
        },
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3_000);
      });
      expect(status).toHaveProperty("value", "none");
      expect(names()).toEqual(["BETA", "GAMMA", "DELTA"]);
      expect(selectedName()).toBe("GAMMA");

      act(() => requireNav(nav).moveRow(-5));
      act(() => requireNav(nav).openSelected());
      expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ slug: "beta" }));
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });
});

describe("Task List nested sessions", () => {
  const sessionRows = () => [...document.querySelectorAll<HTMLElement>("tbody tr.task-session-row")];
  const sessionTitles = () => [...document.querySelectorAll(".task-session-title")].map((node) => node.textContent);
  const rowIsSession = () => [...document.querySelectorAll("tbody tr")].map((row) => row.classList.contains("task-session-row"));

  it("offers Show Sessions off by default and nests each task's sessions under it only while on", async () => {
    fakeBoard.set({
      tasks: [task("first", { name: "First", created: 1 }), task("second", { name: "Second", created: 2 })],
      sessions: [
        session({ id: "older", task_slug: "first", name: "Design the flow", created: 10, status_changed_at: 10 }),
        session({ id: "newer", task_slug: "first", name: "Build the flow", created: 20, status_changed_at: 20 }),
        session({ id: "third", task_slug: "second", name: "Ship the flow", created: 30, status_changed_at: 30 }),
      ],
    });
    render(
      <TaskList
        scopeKey="test"
        knownRepos={["/r", "/repo-a", "/repo-b"]}
        configuredHosts={{}}
        hostStates={{}}
        repos={["/r"]}
        allRepos={false}
        onOpen={() => {}}
        onDuplicate={() => {}}
        onOpenActiveSession={() => {}}
        onOpenSession={() => {}}
        registerNav={() => {}}
        onCreate={() => {}}
      />,
    );
    await screen.findByText("First");
    const toggle = screen.getByRole("button", { name: "Show Sessions", pressed: false });
    expect(sessionRows()).toHaveLength(0);

    fireEvent.click(toggle);
    await waitFor(() => expect(sessionRows()).toHaveLength(3));
    expect(screen.getByRole("button", { name: "Show Sessions", pressed: true })).toBeDefined();
    // Each task's sessions sit right under its own row, newest update first.
    expect(sessionTitles()).toEqual(["Build the flow", "Design the flow", "Ship the flow"]);
    expect(rowIsSession()).toEqual([false, true, true, false, true]);
    const cellHeaders = (row: Element | null) =>
      [...(row?.children ?? [])].map((cell, index) => [cell.getAttribute("headers"), index === 0 ? "name" : [...cell.classList].find((name) => name.startsWith("task-col-"))]);
    const taskHeaders = cellHeaders(document.querySelector("tbody tr:not(.task-session-row)"));
    for (const row of sessionRows()) expect(cellHeaders(row)).toEqual(taskHeaders);

    fireEvent.click(screen.getByRole("button", { name: "Show Sessions" }));
    await waitFor(() => expect(sessionRows()).toHaveLength(0));
    expect(screen.getByRole("button", { name: "Show Sessions", pressed: false })).toBeDefined();
    expect(screen.getByText("First")).toBeDefined();
  });

  it("opens a session from its row and still opens the task from its row", async () => {
    fakeBoard.set({
      tasks: [task("first", { name: "First", created: 1 }), task("second", { name: "Second", created: 2 })],
      sessions: [session({ id: "s1", task_slug: "first", name: "Design the flow" })],
    });
    const onOpen = vi.fn();
    const onOpenSession = vi.fn();
    render(
      <TaskList
        scopeKey="test"
        knownRepos={["/r", "/repo-a", "/repo-b"]}
        configuredHosts={{}}
        hostStates={{}}
        repos={["/r"]}
        allRepos={false}
        onOpen={onOpen}
        onDuplicate={() => {}}
        onOpenActiveSession={() => {}}
        onOpenSession={onOpenSession}
        registerNav={() => {}}
        onCreate={() => {}}
      />,
    );
    await screen.findByText("First");
    fireEvent.click(screen.getByRole("button", { name: "Show Sessions" }));
    await screen.findByText("Design the flow");

    fireEvent.click(screen.getByText("Design the flow"));
    await waitFor(() => expect(onOpenSession).toHaveBeenCalledWith(expect.objectContaining({ id: "s1", repo_path: "/r", task_slug: "first" })));
    expect(onOpen).not.toHaveBeenCalled();

    fireEvent.click(screen.getByText("First"));
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ slug: "first" })));
    expect(onOpenSession).toHaveBeenCalledTimes(1);
  });

  it("follows Include archived for archived sessions and keeps them unopenable", async () => {
    fakeBoard.set({
      tasks: [task("first", { name: "First", created: 1 }), task("done", { name: "Done", archived: true, created: 2 })],
      sessions: [
        session({ id: "live", task_slug: "first", name: "Keep me" }),
        session({ id: "old", task_slug: "first", name: "Old attempt", archived: true }),
        session({ id: "done-1", task_slug: "done", name: "Archived task work" }),
      ],
    });
    const onOpen = vi.fn();
    const onOpenSession = vi.fn();
    render(
      <TaskList
        scopeKey="test"
        knownRepos={["/r", "/repo-a", "/repo-b"]}
        configuredHosts={{}}
        hostStates={{}}
        repos={["/r"]}
        allRepos={false}
        onOpen={onOpen}
        onDuplicate={() => {}}
        onOpenActiveSession={() => {}}
        onOpenSession={onOpenSession}
        registerNav={() => {}}
        onCreate={() => {}}
      />,
    );
    await screen.findByText("First");
    fireEvent.click(screen.getByRole("button", { name: "Show Sessions" }));
    await screen.findByText("Keep me");
    expect(screen.queryByText("Old attempt")).toBeNull();
    expect(screen.queryByText("Done")).toBeNull();
    expect(screen.queryByText("Archived task work")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Include archived" }));
    await screen.findByText("Old attempt");
    await screen.findByText("Archived task work");
    fireEvent.click(screen.getByText("Old attempt"));
    expect(onOpenSession).not.toHaveBeenCalled();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("leaves a task with no visible sessions without a placeholder row", async () => {
    fakeBoard.set({
      tasks: [task("first", { name: "First", created: 1 }), task("bare", { name: "Bare", created: 2 })],
      sessions: [session({ id: "s1", task_slug: "first", name: "Design the flow" })],
    });
    render(
      <TaskList
        scopeKey="test"
        knownRepos={["/r", "/repo-a", "/repo-b"]}
        configuredHosts={{}}
        hostStates={{}}
        repos={["/r"]}
        allRepos={false}
        onOpen={() => {}}
        onDuplicate={() => {}}
        onOpenActiveSession={() => {}}
        onOpenSession={() => {}}
        registerNav={() => {}}
        onCreate={() => {}}
      />,
    );
    await screen.findByText("First");
    fireEvent.click(screen.getByRole("button", { name: "Show Sessions" }));
    await screen.findByText("Design the flow");
    expect(sessionRows()).toHaveLength(1);
    expect(rowIsSession()).toEqual([false, true, false]);
    expect(screen.queryByText(/no sessions/i)).toBeNull();
  });

  it("shows the step title as the row's primary text while a session name is pending", async () => {
    fakeBoard.set({
      tasks: [task("first", { name: "First", created: 1 })],
      sessions: [session({ id: "s1", task_slug: "first", name: null, step_title: "Investigate", phase: "investigate" })],
    });
    render(
      <TaskList
        scopeKey="test"
        knownRepos={["/r", "/repo-a", "/repo-b"]}
        configuredHosts={{}}
        hostStates={{}}
        repos={["/r"]}
        allRepos={false}
        onOpen={() => {}}
        onDuplicate={() => {}}
        onOpenActiveSession={() => {}}
        onOpenSession={() => {}}
        registerNav={() => {}}
        onCreate={() => {}}
      />,
    );
    await screen.findByText("First");
    fireEvent.click(screen.getByRole("button", { name: "Show Sessions" }));
    await waitFor(() => expect(sessionTitles()).toEqual(["Investigate"]));
  });

  it("moves keyboard selection through nested rows and opens the selected session with Enter or space", async () => {
    fakeBoard.set({
      tasks: [task("first", { name: "First", created: 1 }), task("second", { name: "Second", created: 2 })],
      sessions: [session({ id: "s1", task_slug: "first", name: "Design the flow" }), session({ id: "s2", task_slug: "second", name: "Ship the flow" })],
    });
    const onOpen = vi.fn();
    const onOpenSession = vi.fn();
    let nav: BoardNav | null = null;
    render(
      <TaskList
        scopeKey="test"
        knownRepos={["/r", "/repo-a", "/repo-b"]}
        configuredHosts={{}}
        hostStates={{}}
        repos={["/r"]}
        allRepos={false}
        onOpen={onOpen}
        onDuplicate={() => {}}
        onOpenActiveSession={() => {}}
        onOpenSession={onOpenSession}
        registerNav={(next) => {
          if (next) nav = next;
        }}
        onCreate={() => {}}
      />,
    );
    await screen.findByText("First");
    fireEvent.click(screen.getByRole("button", { name: "Show Sessions" }));
    await screen.findByText("Design the flow");
    await navReady(() => nav);

    // j/k and the arrows walk task and session rows in visible order.
    act(() => requireNav(nav).moveRow(1));
    expect(document.querySelector("tr.sel .task-session-title")?.textContent).toBe("Design the flow");
    const selectedRow = document.querySelector<HTMLElement>("tr.sel");
    expect(selectedRow).not.toBeNull();
    if (selectedRow) fireEvent.keyDown(selectedRow, { key: "Enter" });
    await waitFor(() => expect(onOpenSession).toHaveBeenCalledWith(expect.objectContaining({ id: "s1", task_slug: "first" })));
    expect(onOpen).not.toHaveBeenCalled();

    if (selectedRow) fireEvent.keyDown(selectedRow, { key: " " });
    await waitFor(() => expect(onOpenSession).toHaveBeenCalledTimes(2));
    expect(onOpen).not.toHaveBeenCalled();

    // Enter through the nav action (the app's key binding) opens the session too.
    act(() => requireNav(nav).openSelected());
    await waitFor(() => expect(onOpenSession).toHaveBeenCalledTimes(3));

    act(() => requireNav(nav).moveRow(1));
    expect(document.querySelector("tr.sel .task-name-text")?.textContent).toBe("Second");
    act(() => requireNav(nav).openSelected());
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ slug: "second" })));
  });

  it("keeps a task and shows the matching sessions when search matches a session", async () => {
    fakeBoard.set({
      tasks: [task("first", { name: "Payments epic", created: 1 }), task("other", { name: "Docs refresh", created: 2 })],
      sessions: [
        session({ id: "s1", task_slug: "first", name: "Fix the login flake", step_title: "Build", created: 1 }),
        session({ id: "s2", task_slug: "first", name: "Refactor the cache", step_title: "TDD", created: 2 }),
      ],
    });
    render(
      <TaskList
        scopeKey="test"
        knownRepos={["/r", "/repo-a", "/repo-b"]}
        configuredHosts={{}}
        hostStates={{}}
        repos={["/r"]}
        allRepos={false}
        onOpen={() => {}}
        onDuplicate={() => {}}
        onOpenActiveSession={() => {}}
        onOpenSession={() => {}}
        registerNav={() => {}}
        onCreate={() => {}}
      />,
    );
    await screen.findByText("Payments epic");
    fireEvent.click(screen.getByRole("button", { name: "Show Sessions" }));
    await screen.findByText("Fix the login flake");

    const search = screen.getByRole("searchbox", { name: "Search tasks" });
    fireEvent.change(search, { target: { value: "login" } });
    expect([...document.querySelectorAll(".task-name-text")].map((node) => node.textContent)).toEqual(["Payments epic"]);
    expect(sessionTitles()).toEqual(["Fix the login flake"]);
    expect(screen.queryByText("Refactor the cache")).toBeNull();
    expect(screen.queryByText("Docs refresh")).toBeNull();

    // A step-title match keeps the parent the same way.
    fireEvent.change(search, { target: { value: "tdd" } });
    await waitFor(() => expect(sessionTitles()).toEqual(["Refactor the cache"]));
    expect([...document.querySelectorAll(".task-name-text")].map((node) => node.textContent)).toEqual(["Payments epic"]);

    // With the toggle off, search stays task-field search and no session rows render.
    fireEvent.click(screen.getByRole("button", { name: "Show Sessions" }));
    fireEvent.change(search, { target: { value: "login" } });
    await waitFor(() => expect(sessionRows()).toHaveLength(0));
    expect(screen.queryByText("Payments epic")).toBeNull();
    expect(screen.getByText("No tasks match these filters.")).toBeDefined();
  });
});

describe("Task List keyboard focus", () => {
  const none = () => {};
  /** The list beside the app's one keydown listener, routed to the list's nav handle the way App routes it. */
  async function renderWithHotkeys({ onOpen = vi.fn(), onOpenSession = vi.fn() } = {}) {
    let nav: BoardNav | null = null;
    function Hotkeys() {
      useHotkeys({
        overlayOpen: false,
        isFullscreen: false,
        board: "list",
        gridCount: 0,
        toggleSearch: none,
        openCreate: none,
        goList: none,
        goGrid: none,
        goHome: none,
        goChat: none,
        goNotifications: none,
        goSettings: none,
        archiveSelected: none,
        duplicateSelected: none,
        openSelected: () => requireNav(nav).openSelected(),
        toggleGlow: none,
        sync: none,
        back: none,
        moveRow: (d) => requireNav(nav).moveRow(d),
        moveCol: none,
        toggleTerminalDrawer: none,
        killTerminalDrawer: none,
        toggleQuickChat: none,
        focusQuickChat: () => false,
      });
      return null;
    }
    render(
      <>
        <Hotkeys />
        <TaskList
          scopeKey="test"
          knownRepos={["/r"]}
          configuredHosts={{}}
          hostStates={{}}
          repos={["/r"]}
          allRepos={false}
          onOpen={onOpen}
          onDuplicate={() => {}}
          onOpenActiveSession={() => {}}
          onOpenSession={onOpenSession}
          registerNav={(next) => {
            if (next) nav = next;
          }}
          onCreate={() => {}}
        />
      </>,
    );
    await screen.findByText("First");
    await navReady(() => nav);
  }
  const rowOf = (text: string) => screen.getByText(text).closest("tr") as HTMLElement;
  const selectedName = () => document.querySelector("tr.sel .task-name-text")?.textContent;
  const press = (key: string) => fireEvent.keyDown(document.activeElement as HTMLElement, { key });

  it("opens the row j or ArrowDown moved to when Enter is pressed on the focused row, task or nested session", async () => {
    fakeBoard.set({
      tasks: [task("first", { name: "First", created: 1 }), task("second", { name: "Second", created: 2 })],
      sessions: [session({ id: "s1", task_slug: "first", name: "Design the flow" })],
    });
    const onOpen = vi.fn();
    const onOpenSession = vi.fn();
    await renderWithHotkeys({ onOpen, onOpenSession });

    act(() => rowOf("First").focus());
    act(() => press("j"));
    expect(document.activeElement).toBe(rowOf("Second"));
    press("Enter");
    await waitFor(() => expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ slug: "second" })));
    expect(onOpen).not.toHaveBeenCalledWith(expect.objectContaining({ slug: "first" }));

    fireEvent.click(screen.getByRole("button", { name: "Show Sessions" }));
    await screen.findByText("Design the flow");
    act(() => rowOf("First").focus());
    act(() => press("ArrowDown"));
    expect(document.activeElement).toBe(rowOf("Design the flow"));
    press("Enter");
    await waitFor(() => expect(onOpenSession).toHaveBeenCalledWith(expect.objectContaining({ id: "s1", task_slug: "first" })));
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("leaves focus on a control outside the rows, or on a row's own control, while j moves the selection", async () => {
    fakeBoard.set({ tasks: [task("first", { name: "First", updated: 3 }), task("second", { name: "Second", updated: 2 }), task("third", { name: "Third", updated: 1 })] });
    await renderWithHotkeys();

    const newTask = screen.getByRole("button", { name: "New task" });
    act(() => newTask.focus());
    expect(selectedName()).toBe("First");
    act(() => press("j"));
    expect(selectedName()).toBe("Second");
    expect(document.activeElement).toBe(newTask);

    // Focusing a pinned family's reorder handle selects its row; j moves on and the handle keeps focus.
    fireEvent.click(taskAction("First", "Pin"));
    const handle = screen.getByRole("button", { name: "Reorder First family" });
    act(() => handle.focus());
    expect(selectedName()).toBe("First");
    act(() => press("j"));
    expect(selectedName()).not.toBe("First");
    expect(document.activeElement).toBe(handle);
  });
});

describe("nested task control keys", () => {
  it("never opens the task for Space on an active-session button", async () => {
    fakeBoard.set({ tasks: [task()], activity: { "/r:a-task": summary() } });
    const onOpen = vi.fn();
    render(
      <TaskList
        scopeKey="test"
        knownRepos={["/r", "/repo-a", "/repo-b"]}
        configuredHosts={{}}
        hostStates={{}}
        repos={["/r"]}
        allRepos={false}
        onOpen={onOpen}
        onDuplicate={() => {}}
        onOpenActiveSession={() => {}}
        onOpenSession={() => {}}
        registerNav={() => {}}
        onCreate={() => {}}
      />,
    );
    const button = await screen.findByRole("button", { name: "Design" });
    fireEvent.keyDown(button, { key: " " });
    expect(onOpen).not.toHaveBeenCalled();
  });
});

describe("personal pinned families", () => {
  const props = {
    scopeKey: "one",
    repos: ["/r"],
    knownRepos: ["/r", "/other"],
    configuredHosts: {},
    hostStates: {},
    allRepos: false,
    onOpen: vi.fn(),
    onDuplicate: vi.fn(),
    onOpenActiveSession: vi.fn(),
    onOpenSession: vi.fn(),
    registerNav: () => {},
    onCreate: () => {},
  };
  it("moves the complete displayed family, carries expansion, ignores ordinary filters and keeps archived descendants", () => {
    fakeBoard.set({
      tasks: [
        task("root"),
        task("child", { parent_task: "root", created: 2 }),
        task("leaf", { parent_task: "child", archived: true, created: 3 }),
        task("orphan", { parent_task: "absent" }),
      ],
    });
    const { rerender } = render(<TaskList {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "ORPHAN actions" }));
    expect(screen.queryByRole("menuitem", { name: "Pin" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "ORPHAN actions" }));
    fireEvent.click(taskAction("ROOT", "Pin"));
    const pinned = screen.getByRole("rowgroup", { name: "Pinned task families" });
    expect([...pinned.querySelectorAll(".task-name-text")].map((n) => n.textContent)).toEqual(["ROOT", "CHILD", "LEAF"]);
    expect(screen.getByRole("button", { name: "ROOT actions" })).toBe(document.activeElement);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "no match" } });
    expect(within(pinned).getByText("LEAF")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Collapse ROOT children" }));
    expect(within(pinned).queryByText("CHILD")).toBeNull();
    rerender(<TaskList {...props} scopeKey="two" repos={["/other"]} />);
    expect(screen.getByRole("searchbox")).toHaveProperty("value", "");
    expect(screen.getByRole("button", { name: "Expand ROOT children" })).toBeDefined();
    expect(screen.queryByTestId("grid-starter-gate")).toBeNull();
    expect(screen.getByText("No ordinary tasks in this repository scope.")).toBeDefined();
    fireEvent.click(taskAction("ROOT", "Unpin"));
    expect(screen.queryByRole("rowgroup", { name: "Pinned task families" })).toBeNull();
  });
  it("cold-restores collapsed and leaves a missing/removed shortcut recognizable and removable", () => {
    window.localStorage.setItem(
      "alinery:task-list:pins",
      JSON.stringify({
        version: 1,
        roots: [{ repoKey: "/removed", taskSlug: "root", recognition: { taskName: "Remember me", repositoryName: "Old repo", serverLabel: "Old server" } }],
      }),
    );
    render(<TaskList {...props} />);
    expect(screen.getByText("Remember me")).toBeDefined();
    expect(screen.getByText("Unavailable")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Reconnect" })).toBeNull();
    expect(screen.queryByTestId("grid-starter-gate")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Unpin Remember me" }));
    expect(screen.queryByRole("rowgroup", { name: "Pinned task families" })).toBeNull();
  });
  it("rechecks visibility at archive confirmation and refuses a no-longer-current target", () => {
    fakeBoard.set({ tasks: [task("root")] });
    let nav: BoardNav | null = null;
    render(
      <TaskList
        {...props}
        registerNav={(next) => {
          nav = next;
        }}
      />,
    );
    act(() => requireNav(nav).archiveSelected());
    expect(screen.getByRole("alertdialog", { name: "Archive task" })).toBeDefined();
    act(() => fakeBoard.set({ down: ["/r"] }));
    fireEvent.click(screen.getByRole("button", { name: /^Archive task$/ }));
    expect(screen.getByText("Archive cancelled: this task is no longer available in the list.")).toBeDefined();
  });
  it("unpins under exclusion into visible navigation rather than keeping a hidden action target", () => {
    fakeBoard.set({ tasks: [task("root"), task("other", { name: "Other visible" })] });
    let nav: BoardNav | null = null;
    const onOpen = vi.fn();
    render(
      <TaskList
        {...props}
        onOpen={onOpen}
        registerNav={(next) => {
          nav = next;
        }}
      />,
    );
    fireEvent.click(taskAction("ROOT", "Pin"));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Other visible" } });
    fireEvent.click(taskAction("ROOT", "Unpin"));
    act(() => requireNav(nav).openSelected());
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ slug: "other" }));
    expect(document.activeElement?.closest("tr")?.textContent).toContain("Other visible");
  });
});

it("persists only one keyboard drop, never previews or cancellation, and blocks registered task actions throughout", () => {
  fakeBoard.set({ tasks: [task("a"), task("b")] });
  let nav: BoardNav | null = null;
  const onOpen = vi.fn();
  const onDuplicate = vi.fn();
  render(
    <TaskList
      scopeKey="test"
      knownRepos={["/r"]}
      configuredHosts={{}}
      hostStates={{}}
      repos={["/r"]}
      allRepos={false}
      onOpen={onOpen}
      onDuplicate={onDuplicate}
      onOpenActiveSession={() => {}}
      onOpenSession={() => {}}
      onCreate={() => {}}
      registerNav={(next) => {
        nav = next;
      }}
    />,
  );
  fireEvent.click(taskAction("A", "Pin"));
  fireEvent.click(taskAction("B", "Pin"));
  // The test setup's storage comes from another jsdom window, so the global Storage.prototype is not its prototype.
  const save = vi.spyOn(Object.getPrototypeOf(window.localStorage), "setItem");
  save.mockClear();
  const handle = screen.getByRole("button", { name: "Reorder A family" });
  fireEvent.keyDown(handle, { key: " " });
  fireEvent.keyDown(handle, { key: "ArrowDown" });
  act(() => {
    requireNav(nav).openSelected();
    requireNav(nav).duplicateSelected();
    requireNav(nav).archiveSelected();
  });
  expect(onOpen).not.toHaveBeenCalled();
  expect(onDuplicate).not.toHaveBeenCalled();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(save).not.toHaveBeenCalled();
  fireEvent.keyDown(handle, { key: "Escape" });
  expect(save).not.toHaveBeenCalled();
  fireEvent.keyDown(handle, { key: " " });
  fireEvent.keyDown(handle, { key: "ArrowDown" });
  fireEvent.keyDown(handle, { key: " " });
  expect(save).toHaveBeenCalledTimes(1);
  expect(JSON.parse(window.localStorage.getItem("alinery:task-list:pins") ?? "null").roots.map((r: { taskSlug: string }) => r.taskSlug)).toEqual(["b", "a"]);
  save.mockRestore();
});

it("renders pinned families above ordinary rows in one table with complete metadata, shared headers and ordinary-only counts", () => {
  fakeBoard.set({ tasks: [task("root"), task("ordinary")] });
  render(
    <TaskList
      scopeKey="test"
      knownRepos={["/r"]}
      configuredHosts={{}}
      hostStates={{}}
      repos={["/r"]}
      allRepos={false}
      onOpen={() => {}}
      onDuplicate={() => {}}
      onOpenActiveSession={() => {}}
      onOpenSession={() => {}}
      onCreate={() => {}}
      registerNav={() => {}}
    />,
  );
  expect(screen.queryByRole("rowgroup", { name: "Pinned task families" })).toBeNull();
  fireEvent.click(taskAction("ROOT", "Pin"));
  const pinned = screen.getByRole("rowgroup", { name: "Pinned task families" });
  const ordinary = screen.getByRole("rowgroup", { name: "Ordinary tasks" });
  const table = screen.getByRole("table", { name: "Tasks" });
  expect(pinned.parentElement).toBe(table);
  expect(ordinary.parentElement).toBe(table);
  expect(pinned.compareDocumentPosition(ordinary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  const ids = [...table.querySelectorAll("th")].map((n) => n.id);
  expect(new Set(ids).size).toBe(11);
  for (const cell of table.querySelectorAll("td")) expect(table.querySelector(`[id="${cell.getAttribute("headers")}"]`)).toBeTruthy();
  expect(pinned.querySelector(".task-compact-meta")?.textContent).toMatch(/Playbook:.*Sessions:.*Created:.*Updated:/);
  expect(pinned.querySelector(".task-compact-location")?.textContent).toContain("Server: This computer");
  expect(screen.getByRole("combobox", { name: "Sort" }).querySelectorAll("option")).toHaveLength(9);
  expect(screen.getByText("1 ordinary task")).toBeDefined();
  expect(screen.getByRole("searchbox", { name: "Search ordinary tasks" })).toBeDefined();
  expect(screen.getByRole("button", { name: "Include archived" }).title).toContain("pinned tasks remain visible");
});
const columnProps = {
  scopeKey: "test",
  knownRepos: ["/r"],
  configuredHosts: {},
  hostStates: {},
  repos: ["/r"],
  allRepos: false,
  onOpen: () => {},
  onDuplicate: () => {},
  onOpenActiveSession: () => {},
  onOpenSession: () => {},
  onCreate: () => {},
  registerNav: () => {},
};
it("links a task's pull request, and Customize hides a column, stops its lookups and remembers the choice", async () => {
  listTaskPullRequests.mockResolvedValueOnce({ "/r:with-pr": { pr: { number: 7, url: "https://example.test/pull/7", state: "merged" }, error: null } });
  fakeBoard.set({ tasks: [task("with-pr")] });
  const view = render(<TaskList {...columnProps} />);
  expect(await screen.findByRole("link", { name: "PR #7 · Merged" })).toBeDefined();
  const table = screen.getByRole("table", { name: "Tasks" });
  expect(table.dataset.hidden).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Customize" }));
  expect(screen.getByRole("checkbox", { name: "Name" })).toHaveProperty("disabled", true);
  fireEvent.click(screen.getByRole("checkbox", { name: "Pull request" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Playbook" }));
  expect(table.dataset.hidden).toBe("pr playbook");
  view.unmount();
  listTaskPullRequests.mockClear();
  fakeBoard.set({ tasks: [task("another")] });
  render(<TaskList {...columnProps} />);
  expect(screen.getByRole("table", { name: "Tasks" }).dataset.hidden).toBe("playbook pr");
  expect(listTaskPullRequests).not.toHaveBeenCalled();
});
it("marks the table when its scope and its pins name one repository, and not when they name two", () => {
  fakeBoard.set({ tasks: [task("here"), task("there", { repo_path: "/other" })], activity: { "/r:here": summary({ status: "waiting_for_input" }) } });
  const view = render(<TaskList {...columnProps} />);
  // The stylesheet drops the Repository and Server columns of a table that carries this mark,
  // its Status column says the state in words beside the glyph, and Customize says why two ticked columns are not showing.
  expect(screen.getByRole("table", { name: "Tasks" }).dataset.oneLocation).toBe("true");
  expect(screen.getByRole("img", { name: "Needs input" }).textContent).toBe("Needs input");
  fireEvent.click(screen.getByRole("button", { name: "Customize" }));
  expect(screen.getByText("Repository and Server show when the list spans more than one repository.")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  // Decided from what the list can show, not from the rows on screen: a search that matches nothing keeps the mark.
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "no such task" } });
  expect(screen.getByRole("table", { name: "Tasks" }).dataset.oneLocation).toBe("true");
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "" } });
  view.rerender(<TaskList {...columnProps} knownRepos={["/r", "/other"]} repos={["/r", "/other"]} allRepos />);
  expect(screen.getByRole("table", { name: "Tasks" }).dataset.oneLocation).toBeUndefined();
  expect(screen.getByRole("img", { name: "Needs input" }).textContent).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "Customize" }));
  expect(screen.queryByText(/show when the list spans more than one repository/)).toBeNull();
  view.unmount();
  // A family pinned from another repository brings a second location into a one-repository scope.
  window.localStorage.setItem(
    "alinery:task-list:pins",
    JSON.stringify({ version: 1, roots: [{ repoKey: "/other", taskSlug: "there", recognition: { taskName: "THERE", repositoryName: "other", serverLabel: "This computer" } }] }),
  );
  render(<TaskList {...columnProps} knownRepos={["/r", "/other"]} />);
  expect(screen.getByRole("table", { name: "Tasks" }).dataset.oneLocation).toBeUndefined();
});
it("says each task state in words when the list has one location", () => {
  const states = [
    ["running", "Running"],
    ["waiting_for_input", "Needs input"],
    ["waiting_for_approval", "Needs approval"],
    ["failed", "Failed"],
    ["completed", "Completed"],
  ] as const;
  fakeBoard.set({ tasks: states.map(([status]) => task(status)), activity: Object.fromEntries(states.map(([status]) => [`/r:${status}`, summary({ status })])) });
  render(<TaskList {...columnProps} />);
  for (const [, word] of states) expect(screen.getByRole("img", { name: word }).textContent).toBe(word);
});
