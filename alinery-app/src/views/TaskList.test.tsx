import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { daemonTransport } from "../daemon/transport";
import { CURATED_PLAYBOOK_ARCHETYPES } from "../onboarding";
import { fakeBoard } from "../test/boardHooks";
import { navReady, requireNav } from "../test/nav";
import { sessionDaemon } from "../test/sessionDaemon";
import type { BoardNav, BoardTask, SessionListItem, TaskActivitySummary } from "../types";
import { flattenTaskRows, TaskList } from "./TaskList";

let daemon = sessionDaemon();
vi.mock("../daemon/transport", () => ({ daemonTransport: vi.fn() }));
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

afterEach(() => {
  cleanup();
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
  it("creates from the selected playbook or preset and offers the guide", async () => {
    const onCreate = vi.fn();
    const onReplayOnboarding = vi.fn();
    render(
      <TaskList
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
    expect(deck.getByRole("radio", { name: "SuperDevelop" })).toHaveProperty("checked", true);
    expect(deck.getAllByRole("radio")).toHaveLength(4);
    fireEvent.click(deck.getByRole("radio", { name: "Bug Hunting" }));
    fireEvent.click(deck.getByRole("button", { name: "Use playbook: Bug Hunting" }));
    expect(onCreate).toHaveBeenLastCalledWith({ scope: "bundled", key: "bug-hunting" });
    fireEvent.click(deck.getByRole("button", { name: "Try starter preset" }));
    expect(onCreate).toHaveBeenLastCalledWith({ scope: "bundled", key: "bug-hunting" }, CURATED_PLAYBOOK_ARCHETYPES[1].starterPreset);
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
      expect([...document.querySelectorAll(".age-cell:last-child")].map((cell) => cell.textContent)).toEqual(["2m", "2m"]);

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
      fakeBoard.set({ tasks: [task({ created: epoch, updated: epoch })] });
      const onOpen = vi.fn();
      let nav: BoardNav | null = null;
      render(
        <TaskList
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
