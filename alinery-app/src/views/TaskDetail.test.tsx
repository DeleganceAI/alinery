import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APPEARANCE } from "../appearance";
import { daemonTransport } from "../daemon/transport";
import { SessionLineage } from "../SessionLineage";
import { PRIORITY_SESSION_SORT } from "../sessionAttention";
import { ExecutionConflict } from "../sync/execution";
import { fakeArtifacts } from "../test/artifactHooks";
import { fakeBoard } from "../test/boardHooks";
import { fakeExecution } from "../test/executionFeed";
import { mockIpc } from "../test/mockIpc";
import { navReady, requireNav } from "../test/nav";
import { sessionDaemon } from "../test/sessionDaemon";
import type {
  AgentState,
  ArtifactOccurrence,
  ArtifactTreeNode,
  BoardNav,
  BoardTask,
  ExecutionAvailability,
  SessionDisplayMeta,
  SessionMeta,
  SessionObservation,
  SessionState,
  SubtaskManagerState,
  Task,
  TaskActivitySummary,
} from "../types";
import { executionRecord, executionReply, partiallyPublishedExecution } from "./executionTestFixture";
import { defaultSessionsWidth, lastSideTab, shortWorktreePath, TaskDetail, type TaskSessionTarget } from "./TaskDetail";

let daemon = sessionDaemon();
vi.mock("../daemon/transport", () => ({ daemonTransport: vi.fn() }));
const explicitStatuses = new Set<string>();
// `sessionStatuses.mockResolvedValue({ id: observation })` states what the fake daemon says about those sessions.
const sessionStatuses = {
  mockResolvedValue(map: Record<string, SessionObservation>) {
    for (const [id, o] of Object.entries(map)) {
      explicitStatuses.add(id);
      daemon.showId(id, o);
    }
    return sessionStatuses;
  },
};
const scenario = vi.hoisted(() => ({
  task: {} as Task,
  relatedTasks: [] as Task[],
  state: {} as SubtaskManagerState,
  sessions: [] as SessionDisplayMeta[],
  childActivity: {
    status: null,
    active_session: null,
  } as TaskActivitySummary,
  childBoardTask: {} as BoardTask,
  managerObservation: null as SessionObservation | null,
}));

const ipcSpies = vi.hoisted(() => ({
  startSubtaskManager: vi.fn(),
  discardSubtask: vi.fn(),
  createSessionForRepo: vi.fn(),
  restoreTaskForRepo: vi.fn(),
  archiveSessionForRepo: vi.fn(),
  sessionAbort: vi.fn(),
  renameSession: vi.fn(),
  renameTask: vi.fn(),
  setAutoApproveAllForRepo: vi.fn(),
}));

const mocks = vi.hoisted(() => ({
  listWorktreeFiles: vi.fn(async () => ({ paths: [] as string[], truncated: false })),
  worktreeLog: vi.fn(),
  worktreeDiff: vi.fn(),
  subtaskState: vi.fn(),
  getTaskExecution: vi.fn(),
  worktreeExists: vi.fn(),
  markSessionNotificationRead: vi.fn(),
}));

const confirmSpies = vi.hoisted(() => ({
  confirmDanger: vi.fn(),
}));
vi.mock("../confirm", () => confirmSpies);

const toastSpies = vi.hoisted(() => ({
  toast: vi.fn(),
}));
vi.mock("../toast", () => toastSpies);

vi.mock("../sync/tasks", async (actual) => ({
  ...(await actual<typeof import("../sync/tasks")>()),
  worktreeExists: mocks.worktreeExists,
  restoreTaskForRepo: ipcSpies.restoreTaskForRepo,
  renameTask: ipcSpies.renameTask,
  setAutoApproveAllForRepo: ipcSpies.setAutoApproveAllForRepo,
}));
vi.mock("../sync/git", async (actual) => ({
  ...(await actual<typeof import("../sync/git")>()),
  listWorktreeFilesForRepo: mocks.listWorktreeFiles,
  worktreeLogForRepo: mocks.worktreeLog,
  worktreeDiffForRepo: mocks.worktreeDiff,
}));
vi.mock("../sync/artifacts", async (actual) => (await import("../test/artifactHooks")).artifactHooks(await actual()));
// A PDF, office file or image tab is CanvasFiles' FileView (its own tests); here only which blob it is handed.
vi.mock("./CanvasFiles", async (actual) => ({
  ...(await actual<typeof import("./CanvasFiles")>()),
  FileView: ({ name, ref, review }: { name: string; ref: { target: { case: string; value: { path: string } } }; review?: import("../ArtifactMarkdown").CommentReview }) => (
    <>
      <p data-testid="file-view">
        {name} {ref.target.case}:{ref.target.value.path}
      </p>
      {review && (
        <button
          type="button"
          onClick={() => review.onAddComment?.({ anchor_id: "page:2", anchor_kind: "page", anchor_label: "Page 2", anchor_excerpt: "Results", line_start: 0, line_end: 0 })}
        >
          Comment on page 2 ({review.comments.length})
        </button>
      )}
    </>
  ),
}));
vi.mock("../sync/board", async (actual) => (await import("../test/boardHooks")).boardHooks(await actual()));
vi.mock("../sync/execution", async (actual) => (await import("../test/executionFeed")).executionHooks(await actual()));
vi.mock("../sync/sessions", async (actual) => ({
  ...(await actual<typeof import("../sync/sessions")>()),
  createSession: ipcSpies.createSessionForRepo,
  archiveSession: ipcSpies.archiveSessionForRepo,
  renameSession: ipcSpies.renameSession,
  markSessionNotificationRead: mocks.markSessionNotificationRead,
  abortSession: ipcSpies.sessionAbort,
}));
vi.mock("../ipc", () =>
  mockIpc({
    getTaskExecution: mocks.getTaskExecution,
  }),
);
vi.mock("../sync/subtasks", () => ({
  subtaskState: mocks.subtaskState,
  startSubtaskManager: ipcSpies.startSubtaskManager,
  discardSubtask: ipcSpies.discardSubtask,
}));

const parentTask: Task = {
  name: "Parent",
  slug: "parent",
  requested_slug: "parent",
  parent_task: "",
  active_subtask: "",
  branch: "parent",
  worktree: "/worktrees/parent",
  has_worktree: true,
  created: 1,
  archived: false,
  pr_url: "",
  linear_id: "",
  github_issue: "",
  playbook: "superdevelop",
  auto_advance: [],
  draft: false,
};

const childSummary = {
  name: "Child",
  slug: "child",
  branch: "child",
  worktree: "/worktrees/child",
  has_worktree: true,
  playbook: "superdevelop",
  archived: false,
  draft: false,
};

const childBoardTask: BoardTask = {
  ...parentTask,
  name: childSummary.name,
  slug: childSummary.slug,
  requested_slug: childSummary.slug,
  parent_task: parentTask.slug,
  branch: childSummary.branch,
  worktree: childSummary.worktree,
  playbook: childSummary.playbook,
  repo_path: "/repo",
  session_count: 1,
  playbook_title: "Review",
  playbook_steps: [],
  updated: 10,
  current_phase: "review-context",
  current_step_title: "Review Context",
  latest_session_title: "Review Context",
  latest_session_column_key: "review",
  current_column_key: "review",
  current_column_title: "Review",
};

const manager: SessionMeta = {
  id: "manager-1",
  worktree: "/worktrees/parent",
  created: 10,
  archived: false,
  phase: "",
  harness: "claude",
  model: "sonnet",
  playbook: "",
  generic: true,
  subtask_manager: true,
  subtask_slug: "",
  harness_resume_token: "",
};

function state(overrides: Partial<SubtaskManagerState> = {}): SubtaskManagerState {
  return {
    task: parentTask,
    parent_task: null,
    active_subtask: null,
    parent_manager_session: null,
    parent_manager_owner_task_slug: "",
    manager_session: null,
    manager_owner_task_slug: "parent",
    can_start: true,
    can_recover: false,
    disabled_reason: "",
    ...overrides,
  };
}

const task = (over: Partial<Task> = {}): Task =>
  ({
    name: "A Task",
    slug: "a-task",
    requested_slug: "a-task",
    branch: "a-task-branch",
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
    ...over,
  }) as Task;

const session = (over: Partial<SessionMeta> = {}): SessionMeta =>
  ({
    id: "s1",
    worktree: "/w/a-task",
    created: 1,
    archived: false,
    phase: "research",
    harness: "claude",
    model: "",
    playbook: "superdevelop",
    generic: false,
    harness_resume_token: "",
    ...over,
  }) as SessionMeta;

const observation = (agent: "busy" | "idle"): SessionObservation => ({
  lifecycle: { state: "live" },
  state: {
    process: { state: "alive" },
    agent: { state: agent },
    playbook: { state: "in_progress" },
    adapter: "vinculum",
    message_adapter: "unsupported",
    compactions: [],
    compactionFailure: null,
  },
  checkpoint: {},
});

let lastBoard = "";
// A test that states nothing about the task leaves the streams unanswered, so the view shows its seed.
let streamsSilent = false;

/** Puts the scenario on the fake streams: the task and its relatives, the child's board row and activity, and the session rows. */
function syncBoard() {
  if (streamsSilent) return;
  // A listed session the test gave no status reads as never started (or as the manager scenario says).
  for (const row of scenario.sessions ?? [])
    if (!explicitStatuses.has(row.id)) daemon.showId(row.id, scenario.managerObservation ?? { lifecycle: { state: "never_started" }, state: null, checkpoint: {} });
  const next = {
    ready: true,
    anyRepoTasks: [scenario.task, ...scenario.relatedTasks] as never,
    tasks: [scenario.childBoardTask] as never,
    anyActivity: scenario.childActivity,
    taskSessions: scenario.sessions,
  };
  // A stream that has nothing new sends nothing, so an unchanged scenario leaves the views' rows as they are.
  const key = JSON.stringify(next);
  if (key === lastBoard) return;
  lastBoard = key;
  fakeBoard.set(next);
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  lastSideTab.clear();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  scenario.task = { ...parentTask };
  scenario.relatedTasks = [];
  scenario.state = state();
  scenario.sessions = [];
  scenario.childActivity = {
    status: null,
    active_session: null,
  };
  scenario.childBoardTask = { ...childBoardTask };
  scenario.managerObservation = null;
  explicitStatuses.clear();
  vi.stubGlobal("localStorage", {
    // Most cases assert on the expanded header and on one pane; the compact header and the two-pane default have
    // their own cases.
    getItem: vi.fn((key: string) => (key === "alinery.taskHeaderOpen" ? "1" : key === "alinery.taskTwoPane" ? "0" : null)),
    setItem: vi.fn(),
  });
  // Starting and recovering are one call; `recover` binds the new manager to the active child.
  ipcSpies.startSubtaskManager.mockReset().mockImplementation(async (_repo: string, _slug: string, recover?: boolean) => ({
    session: recover ? { ...manager, subtask_slug: "child" } : { ...manager },
    execution: null,
    start: "started",
  }));
  ipcSpies.restoreTaskForRepo.mockReset().mockResolvedValue(undefined);
  ipcSpies.archiveSessionForRepo.mockReset();
  ipcSpies.sessionAbort.mockReset().mockResolvedValue(undefined);
  ipcSpies.renameSession.mockReset().mockImplementation(async ({ sessionId, name }: { sessionId: string; name: string }) => {
    scenario.sessions = scenario.sessions.map((item) => (item.id === sessionId ? { ...item, name, name_source: "user" } : item));
    syncBoard();
    return { name, source: "user" };
  });
  ipcSpies.setAutoApproveAllForRepo.mockReset();
  ipcSpies.renameTask.mockReset().mockImplementation(async (_repo: string, childSlug: string, name: string) => {
    const updated = { ...(scenario.relatedTasks.find((item) => item.slug === childSlug) ?? scenario.task), name };
    if (scenario.task.slug === childSlug) scenario.task = updated;
    if (scenario.childBoardTask.slug === childSlug) scenario.childBoardTask = { ...scenario.childBoardTask, ...updated };
    scenario.relatedTasks = scenario.relatedTasks.map((item) => (item.slug === childSlug ? updated : item));
    scenario.state = {
      ...scenario.state,
      active_subtask: scenario.state.active_subtask?.slug === childSlug ? { ...scenario.state.active_subtask, name } : scenario.state.active_subtask,
    };
    syncBoard();
    return updated;
  });
  ipcSpies.discardSubtask.mockImplementation(async () => {
    const child = scenario.state.active_subtask;
    scenario.task = { ...scenario.task, active_subtask: "" };
    scenario.state = state();
    if (child) {
      scenario.relatedTasks = [
        {
          ...childBoardTask,
          ...child,
          parent_task: scenario.task.slug,
          archived: true,
          subtask_outcome: "killed",
        },
      ];
      scenario.sessions = scenario.sessions.map((session) => (session.subtask_manager ? { ...session, ended_at: 20, exit_code: -15 } : session));
    } else {
      scenario.sessions = [];
    }
    syncBoard();
  });
  confirmSpies.confirmDanger.mockResolvedValue(true);
  // The daemon's stream carries what the scenario holds; a poll is where a test's change reaches the view.
  mocks.subtaskState.mockReset().mockImplementation(async () => {
    syncBoard();
    return scenario.state;
  });
  mocks.getTaskExecution.mockReset().mockResolvedValue(executionReply([]));
  fakeExecution.reset();
  fakeArtifacts.reset();
  fakeArtifacts.readArtifact.mockResolvedValue("");
  daemon = sessionDaemon();
  vi.mocked(daemonTransport).mockImplementation((repo) => daemon.transport(repo));
  mocks.worktreeExists.mockReset().mockResolvedValue(true);
  mocks.markSessionNotificationRead.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  fakeBoard.reset();
  lastBoard = "";
  streamsSilent = false;
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** A session opens as a tab of the task: `onOpenSession` records each tab the first time it renders (an open of a tab
 * already open only shows it); every open, repeated or not, acknowledges the session. */
function sessionTabSpy() {
  const onOpenSession = vi.fn();
  const opened = new Set<string>();
  const renderSession = (t: TaskSessionTarget) => {
    if (!opened.has(`${t.taskSlug}:${t.id}`)) {
      opened.add(`${t.taskSlug}:${t.id}`);
      onOpenSession(t.taskSlug, t.id, t.cwd, t.phase, t.harness, t.model, t.playbook, t.generic, ...(t.intent ? [t.intent] : []));
    }
    return <section aria-label={`Conversation ${t.id}`} />;
  };
  return { onOpenSession, renderSession };
}
const lastAcknowledged = () => mocks.markSessionNotificationRead.mock.lastCall?.[2];

async function renderDetail(slug = "parent", sessionView: "controls" | "graph" = "controls", artifact?: string) {
  syncBoard();
  const { onOpenSession, renderSession } = sessionTabSpy();
  const onOpenRelatedTask = vi.fn();
  const onNewSession = vi.fn();
  render(
    <TaskDetail
      slug={slug}
      repoPath="/repo"
      artifact={artifact}
      onBack={() => {}}
      renderSession={renderSession}
      onOpenRelatedTask={onOpenRelatedTask}
      onNewSession={onNewSession}
      onDuplicate={() => {}}
      duplicating={false}
      registerNav={() => {}}
      appearance={DEFAULT_APPEARANCE}
      onAppearanceChange={() => {}}
    />,
  );
  await screen.findByRole("heading", { name: scenario.task.name });
  if (sessionView === "controls") fireEvent.click(screen.getByRole("button", { name: "Show list view" }));
  return { onOpenSession, onOpenRelatedTask, onNewSession };
}

describe("beside a chat", () => {
  it("opens as the rollout with Full view and Close, and does not change the task page's remembered layout", async () => {
    syncBoard();
    const onFullView = vi.fn();
    const onBack = vi.fn();
    render(
      <TaskDetail
        slug="parent"
        repoPath="/repo"
        pane={{ onFullView }}
        onBack={onBack}
        renderSession={sessionTabSpy().renderSession}
        onOpenRelatedTask={() => {}}
        onNewSession={() => {}}
        onDuplicate={() => {}}
        duplicating={false}
        registerNav={() => {}}
        appearance={DEFAULT_APPEARANCE}
        onAppearanceChange={() => {}}
      />,
    );
    await screen.findByRole("heading", { name: scenario.task.name });
    expect(screen.getByRole("button", { name: "Show rollout view" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByRole("button", { name: /Back/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show list view" }));
    expect(localStorage.getItem("alinery.taskSessionView")).not.toBe("list");
    fireEvent.click(screen.getByRole("button", { name: /Full view/ }));
    fireEvent.click(screen.getByRole("button", { name: /Close/ }));
    expect(onFullView).toHaveBeenCalledOnce();
    expect(onBack).toHaveBeenCalledOnce();
  });
});

describe("task run graph", () => {
  it("centers the open artifact between its producing and consuming sessions from either direction", async () => {
    const source = { ...session({ id: "define", phase: "define", harness: "vinculum" }), name: "Define" };
    const next = { ...session({ id: "write", phase: "write", harness: "vinculum" }), name: "Draft" };
    const produced = executionRecord({ id: "definition", owner_session_id: source.id, lifecycle: "completed", shutdown_confirmed: true });
    const resultPath = "1-roll-1/roll.md";
    const paths = ["spec.md", resultPath];
    const consumed = executionRecord({
      id: "draft",
      owner_session_id: next.id,
      parent_execution_ids: [produced.id],
      candidate: { ...executionRecord().candidate, inputs: { "roll.md": [resultPath] } },
    });
    const run = executionReply([produced, consumed]);
    const occurrence = run.state.occurrences?.["input-a"] as ArtifactOccurrence;
    run.state.occurrences = Object.fromEntries(
      paths.map((path) => [path, { ...occurrence, id: path, producer_execution_id: produced.id, logical_path: path, relative_path: path, selector: path }]),
    );
    scenario.sessions = [source, next];
    mocks.getTaskExecution.mockResolvedValue(run);
    fakeArtifacts.set(parentTask.slug, {
      items: paths.map((name) => ({ name, playbook_step: source.phase, session_id: source.id, handoffs: [] })),
      tree: [
        { id: "spec", label: "spec.md", kind: "owned", source: "owned", owner_task_slug: parentTask.slug, children: [] },
        {
          id: "round",
          label: "1-roll-1",
          kind: "subtask_folder",
          source: "owned",
          owner_task_slug: parentTask.slug,
          children: [{ id: "roll-file", label: "roll.md", kind: "owned", source: "owned", owner_task_slug: parentTask.slug, children: [] }],
        },
      ],
    });
    fakeArtifacts.readArtifact.mockImplementation(async (_repo, _slug, name) => `# Contents of ${name}`);
    const stored = new Map([["alinery.taskTwoPane", "0"]]);
    vi.mocked(localStorage.getItem).mockImplementation((key) => stored.get(key) ?? null);
    vi.mocked(localStorage.setItem).mockImplementation((key, value) => {
      stored.set(key, value);
    });
    renderSeededDetail({
      initialTask: parentTask,
      slug: parentTask.slug,
      repoPath: "/repo",
      renderSession: (target, { active, onOpenSession, onOpenPath }) => (
        <section aria-label={`Conversation ${target.id}`} data-active={active}>
          <input aria-label="Message draft" />
          <SessionLineage
            id={target.id}
            name={target.id === source.id ? source.name : next.name}
            phase={target.phase}
            sessions={scenario.sessions}
            executionView={run}
            observations={{}}
            error=""
            artifactPaths={paths}
            readableArtifactPaths={paths}
            onOpenSession={(s) => onOpenSession(s, "attach")}
            onOpenArtifact={(path) => onOpenPath(`artifact:${path}`)}
          />
        </section>
      ),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Open session Define" }));
    const original = await screen.findByRole("region", { name: "Conversation define" });
    expect(original.dataset.active).toBe("true");
    fireEvent.change(within(original).getByRole("textbox"), { target: { value: "a note for later" } });
    const lineage = () => within(screen.getByRole("region", { name: "Session lineage" }));
    const slot = (index: number) => {
      const flow = lineage().getByRole("group", { name: /Session neighborhood|File handoff/ });
      const slots = flow.querySelectorAll<HTMLElement>(":scope > div");
      expect(slots).toHaveLength(5);
      return within(slots[index]);
    };
    const tabs = within(screen.getByRole("group", { name: "Open files" }));
    fireEvent.click(lineage().getByRole("button", { name: /Session Navigator/ }));
    for (const path of paths) {
      expect(slot(2).getByText("Define").closest("[aria-current='step']")).toBeTruthy();
      const filename = path.slice(path.lastIndexOf("/") + 1);
      fireEvent.click(slot(3).getByRole("button", { name: filename }));
      expect(await screen.findByRole("heading", { name: `Contents of ${path}` })).toBeDefined();
      expect(tabs.getByRole("button", { name: filename }).getAttribute("aria-pressed")).toBe("true");
      expect(slot(2).getByTitle(path).getAttribute("aria-current")).toBe("page");
      const producer = slot(1).getByRole("button", { name: /Define/ });
      expect(producer.getAttribute("aria-current")).toBeNull();
      if (path === "spec.md") {
        expect(lineage().queryByRole("button", { name: "Draft" })).toBeNull();
        fireEvent.click(producer);
      }
    }
    expect(original.dataset.active).toBe("false");
    fireEvent.click(slot(3).getByRole("button", { name: /Draft/ }));

    const draft = await screen.findByRole("region", { name: "Conversation write" });
    expect(draft.dataset.active).toBe("true");
    expect(original.dataset.active).toBe("false");
    expect(original.closest("[hidden]")).toBeTruthy();
    expect(mocks.markSessionNotificationRead).toHaveBeenLastCalledWith("/repo", parentTask.slug, next.id);
    expect(slot(2).getByText("Draft").closest("[aria-current='step']")).toBeTruthy();
    fireEvent.click(slot(1).getByRole("button", { name: "roll.md" }));
    expect(await screen.findByRole("heading", { name: `Contents of ${resultPath}` })).toBeDefined();
    expect(slot(2).getByTitle(resultPath).getAttribute("aria-current")).toBe("page");
    expect(slot(3).getByRole("button", { name: /Draft/ }).getAttribute("aria-current")).toBeNull();
    expect(
      slot(1)
        .getByRole("button", { name: /Define/ })
        .getAttribute("aria-current"),
    ).toBeNull();
    fireEvent.click(tabs.getByRole("button", { name: "Sessions" }));
    expect(screen.queryByRole("region", { name: "Session lineage" })).toBeNull();
    fireEvent.click(tabs.getByRole("button", { name: "spec.md" }));
    expect(await screen.findByRole("heading", { name: "Contents of spec.md" })).toBeDefined();
    expect(lineage().getByTitle("spec.md").getAttribute("aria-current")).toBe("page");
    fireEvent.click(lineage().getByRole("button", { name: /Session Navigator/, expanded: true }));
    fireEvent.click(tabs.getByRole("button", { name: "Define" }));
    expect(original.dataset.active).toBe("true");
    expect(draft.dataset.active).toBe("false");
    expect(within(original).getByRole("textbox")).toHaveProperty("value", "a note for later");
    expect(within(original).getByRole("button", { name: /Session Navigator/, expanded: false })).toBeDefined();
  });

  it.each([true, false])("preserves attention when switching graph/list with live observations: %s", async (observed) => {
    scenario.sessions = [
      { ...session({ id: "unread" }), name: "Unread work", semantic: { phase_completed_at: 100 } },
      { ...session({ id: "failed" }), name: "Failed work", ended_at: 100, exit_code: 2 },
      { ...session({ id: "acknowledged" }), name: "Acknowledged failure", ended_at: 100, exit_code: 2, exit_notification_read_at: 100 },
      { ...session({ id: "prior" }), name: "Prior attempt" },
    ];
    mocks.getTaskExecution.mockResolvedValue(executionReply([executionRecord({ owner_session_id: "replacement", previous_session_ids: ["prior"] })]));
    sessionStatuses.mockResolvedValue(
      observed
        ? {
            unread: observation("idle"),
            failed: { lifecycle: { state: "exited", code: 2 }, state: null, checkpoint: {} },
            acknowledged: { lifecycle: { state: "exited", code: 2 }, state: null, checkpoint: {} },
            prior: observation("idle"),
          }
        : {},
    );
    await renderDetail("parent", "graph");
    const assertAttention = () => {
      expect(screen.getByRole("img", { name: "Unread completion" })).toBeDefined();
      expect(screen.getAllByRole("img", { name: "Failed: process exited with code 2" })).toHaveLength(1);
      if (observed) expect(screen.getByTitle(/newer session owns completion/)).toBeDefined();
    };
    await waitFor(assertAttention);
    fireEvent.click(screen.getByRole("button", { name: "Show list view" }));
    await waitFor(assertAttention);
    fireEvent.click(screen.getByRole("button", { name: "Show graph view" }));
    await waitFor(assertAttention);
  });

  it("defaults to actual sessions and opens the exact session and consumed artifact occurrence", async () => {
    const producer = { ...session({ id: "producer", phase: "worker" }), name: "Investigate the fault" };
    const consumer = { ...session({ id: "consumer", phase: "worker", created: 20 }), name: "Apply the finding" };
    const produced = executionRecord({
      id: "produced",
      owner_session_id: producer.id,
      lifecycle: "completed",
      receipt_id: "accepted",
      shutdown_confirmed: true,
      candidate: { ...executionRecord().candidate, inputs: {} },
      outputs: [{ selector: "result.md", relative_path: "research/2-result-99.md", discriminator: 99 }],
    });
    const consumed = executionRecord({
      id: "consumed",
      owner_session_id: consumer.id,
      candidate: { ...executionRecord().candidate, inputs: { "result.md": ["accepted-result"] } },
      parent_execution_ids: [produced.id],
      outputs: [],
    });
    const retained = executionReply([produced, consumed]);
    retained.definition.step.push({ ...retained.definition.step[0], key: "never-run", title: "Unexecuted review" });
    retained.definition.section_order.push("never-run");
    retained.state.occurrences = {
      "accepted-result": {
        ...(retained.state.occurrences?.["input-a"] as ArtifactOccurrence),
        id: "accepted-result",
        producer_execution_id: produced.id,
        selector: "result.md",
        logical_path: "result.md",
        relative_path: "research/2-result-10.md",
        depth: 2,
        discriminator: 10,
      },
    };
    scenario.sessions = [producer, consumer];
    mocks.getTaskExecution.mockResolvedValue(retained);
    fakeArtifacts.readArtifact.mockResolvedValue("# Accepted finding\n\nRead the recorded occurrence, not the assigned output path.");
    vi.mocked(localStorage.getItem).mockImplementation((key) => (key === "alinery.sessionNavigatorExpanded" ? "true" : key === "alinery.taskTwoPane" ? "0" : null));

    const { onOpenSession } = await renderDetail("parent", "graph");
    const graph = within(screen.getByRole("region", { name: "Task run graph" }));
    await graph.findByRole("button", { name: `Open session ${consumer.name}` });
    expect(graph.getAllByRole("button", { name: /^Open session / })).toHaveLength(2);
    expect(graph.queryByText("Unexecuted review")).toBeNull();
    expect(graph.queryByRole("button", { name: /research\/2-result-99\.md/ })).toBeNull();
    expect(screen.queryByRole("row", { name: /^Open session / })).toBeNull();

    fireEvent.click(graph.getByRole("button", { name: `Open session ${consumer.name}` }));
    expect(onOpenSession).toHaveBeenCalledExactlyOnceWith(
      "parent",
      consumer.id,
      consumer.worktree,
      consumer.phase,
      consumer.harness,
      consumer.model,
      consumer.playbook,
      consumer.generic,
      "attach",
    );

    // The session opened as a tab; back on the Sessions tab, the graph opens an artifact.
    fireEvent.click(within(screen.getByRole("group", { name: "Open files" })).getByRole("button", { name: "Sessions" }));
    // The artifact scan intentionally has no entry: persisted occurrence provenance is enough.
    fireEvent.click(graph.getByRole("button", { name: /research\/2-result-10\.md/ }));
    expect(await screen.findByRole("heading", { name: "Accepted finding" })).toBeDefined();
    const fileNavigator = within(screen.getByRole("region", { name: "Session lineage" }));
    expect(fileNavigator.getByTitle("research/2-result-10.md").getAttribute("aria-current")).toBe("page");
    expect(fileNavigator.getByRole("button", { name: producer.name }).getAttribute("aria-current")).toBeNull();
    expect(fileNavigator.getByRole("button", { name: new RegExp(consumer.name) }).getAttribute("aria-current")).toBeNull();
    expect(fakeArtifacts.readArtifact).toHaveBeenCalledExactlyOnceWith("/repo", "parent", "research/2-result-10.md");
    const fileTabs = within(screen.getByRole("group", { name: "Open files" }));
    expect(fileTabs.getByRole("button", { name: "2-result-10.md" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(fileTabs.getByRole("button", { name: "Sessions" }));

    fireEvent.click(screen.getByRole("button", { name: "Show list view" }));
    const consumerRow = screen.getByText(consumer.name, { selector: "td *" }).closest("tr") as HTMLTableRowElement;
    expect(within(consumerRow).getByRole("button", { name: "Rename session" })).toBeDefined();
    expect(screen.queryByRole("region", { name: "Task run graph" })).toBeNull();
    const showGraph = screen.getByRole("button", { name: "Show graph view" });
    fireEvent.click(showGraph);
    expect(screen.getByRole("region", { name: "Task run graph" })).toBeDefined();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("remembers the chosen view across different task mounts", async () => {
    const stored = new Map([
      ["alinery.taskSessionView", "invalid"],
      ["alinery.taskTwoPane", "0"],
    ]);
    vi.mocked(localStorage.getItem).mockImplementation((key) => stored.get(key) ?? null);
    vi.mocked(localStorage.setItem).mockImplementation((key, value) => {
      stored.set(key, value);
    });
    await renderDetail("parent", "graph");
    expect(screen.getByRole("region", { name: "Task run graph" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Show list view" }));
    expect(screen.getByRole("table")).toBeDefined();
    cleanup();

    scenario.task = { ...parentTask, slug: "other", name: "Other task" };
    await renderDetail("other", "graph");
    expect(screen.queryByRole("region", { name: "Task run graph" })).toBeNull();
    expect(screen.getByRole("table")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Show graph view" }));
    cleanup();

    scenario.task = { ...parentTask, slug: "third", name: "Third task" };
    await renderDetail("third", "graph");
    expect(screen.getByRole("region", { name: "Task run graph" })).toBeDefined();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("defaults to graph and still switches views when preference storage fails", async () => {
    vi.mocked(localStorage.getItem).mockImplementation(() => {
      throw new Error("Storage unavailable");
    });
    vi.mocked(localStorage.setItem).mockImplementation(() => {
      throw new Error("Storage unavailable");
    });
    await renderDetail("parent", "graph");
    expect(screen.getByRole("region", { name: "Task run graph" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Show list view" }));
    expect(screen.getByRole("table")).toBeDefined();
  });
});

describe("session work names", () => {
  it("opens the exact named session even when several sessions share a step", async () => {
    const named = [
      { ...session({ id: "cache", created: 10 }), name: "Repair cache eviction", name_source: "user" as const },
      { ...session({ id: "csv", created: 20 }), name: "Import <CSV>", name_source: "auto" as const },
    ];
    scenario.sessions = named;
    const { onOpenSession } = await renderDetail();
    await screen.findAllByText("superdevelop · research");

    for (const item of named) {
      const cell = screen.getByText(item.name).closest("td") as HTMLTableCellElement;
      const row = cell.closest("tr") as HTMLTableRowElement;
      expect(within(row).getByText("superdevelop · research")).toBeDefined();
      fireEvent.click(cell);
      expect(onOpenSession.mock.lastCall?.[1]).toBe(item.id);
      fireEvent.keyDown(row, { key: "Enter" });
      expect(lastAcknowledged()).toBe(item.id);
    }
  });

  it("opens a session as a tab of the task, in place of the session list, and closing it returns to the list", async () => {
    scenario.sessions = [{ ...session({ id: "cache", created: 10 }), name: "Repair cache eviction", name_source: "user" as const }];
    await renderDetail();
    fireEvent.click((await screen.findByText("Repair cache eviction")).closest("td") as HTMLTableCellElement);
    const tabs = within(screen.getByRole("group", { name: "Open files" }));
    expect(tabs.getByRole("button", { name: "Repair cache eviction", pressed: true })).toBeDefined();
    expect(screen.getByRole("region", { name: "Conversation cache" })).toBeDefined();
    expect(screen.queryByRole("heading", { name: "Sessions" })).toBeNull();
    expect(mocks.markSessionNotificationRead).toHaveBeenCalledWith("/repo", "parent", "cache");

    fireEvent.click(tabs.getByRole("button", { name: "Close cache" }));
    expect(screen.queryByRole("region", { name: "Conversation cache" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Sessions" })).toBeDefined();
  });

  it("keeps a manager work name distinct from its current child name when relationship metadata is raw", async () => {
    const rawManager = { ...manager, subtask_slug: "child" };
    scenario.state = state({ active_subtask: childSummary, manager_session: rawManager });
    const namedManager = { ...rawManager, name: "Coordinate cache repair", name_source: "auto" as const };
    scenario.sessions = [namedManager];
    const { onOpenRelatedTask, onOpenSession } = await renderDetail();
    const openManager = await screen.findByRole("button", { name: "Open manager session" });
    const row = openManager.closest("tr") as HTMLTableRowElement;
    const child = within(row).getByText("Child");

    expect(within(row).getByText("Coordinate cache repair")).toBeDefined();
    expect(within(row).getByText("Sub-task manager")).toBeDefined();
    fireEvent.click(child);
    expect(onOpenRelatedTask).toHaveBeenLastCalledWith("child");
    fireEvent.click(within(row).getByRole("button", { name: "Open manager session" }));
    expect(onOpenSession.mock.lastCall?.[1]).toBe(rawManager.id);
  });

  it("shows a waiting ellipsis for a live unnamed Vinculum session and still opens rename", async () => {
    scenario.sessions = [session({ id: "waiting", harness: "vinculum" })];
    sessionStatuses.mockResolvedValue({ waiting: observation("busy") });
    await renderDetail();
    expect(await screen.findByRole("status", { name: "Waiting for session name" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Rename session" }));
    expect(screen.queryByRole("status", { name: "Waiting for session name" })).toBeNull();
    expect(screen.getByRole("textbox", { name: "Session name" })).toBeDefined();
  });

  it("replaces the name animation with a dash when a live agent becomes idle", async () => {
    vi.useFakeTimers();
    scenario.sessions = [session({ id: "waiting", harness: "vinculum" })];
    sessionStatuses.mockResolvedValue({ waiting: observation("busy") });
    const rendered = renderDetail();
    await vi.waitFor(() => expect(screen.getByRole("status", { name: "Waiting for session name" })).toBeDefined());
    await rendered;
    expect(screen.getByRole("status", { name: "Waiting for session name" })).toBeDefined();

    sessionStatuses.mockResolvedValue({ waiting: observation("idle") });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(screen.queryByRole("status", { name: "Waiting for session name" })).toBeNull();
    expect(document.querySelector(".session-name-cell .editable-name-text")?.textContent).toBe("—");
    fireEvent.click(screen.getByRole("button", { name: "Rename session" }));
    expect(screen.getByRole("textbox", { name: "Session name" })).toBeDefined();
  });

  it("keeps a static placeholder when an unnamed session is not waiting for a name", async () => {
    scenario.sessions = [session({ id: "terminal", harness: "no-harness" }), session({ id: "stopped", harness: "vinculum" })];
    sessionStatuses.mockResolvedValue({
      terminal: observation("busy"),
      stopped: { lifecycle: { state: "exited", code: 0 }, state: null, checkpoint: {} },
    });
    await renderDetail();
    await screen.findAllByRole("button", { name: "Rename session" });
    expect(screen.queryByRole("status", { name: "Waiting for session name" })).toBeNull();
  });
});

describe("retained name editing", () => {
  it("keeps session and child names distinct with the correct rename actions", async () => {
    scenario.relatedTasks = [
      { ...childBoardTask, slug: "finished", name: "Finished child", archived: true, subtask_outcome: "merged" },
      { ...childBoardTask, slug: "managerless", name: "Managerless child", archived: true, subtask_outcome: "killed" },
    ];
    scenario.sessions = [
      { ...session({ id: "ordinary" }), name: "Ordinary work" },
      { ...session({ id: "terminal", generic: true, harness: "terminal" }), name: "Terminal work" },
      { ...manager, id: "finished-manager", subtask_slug: "finished", archived: true, name: "Historical coordination" },
    ];
    scenario.state = state({ active_subtask: childSummary, can_recover: true, can_start: false });
    await renderDetail();
    fireEvent.click(screen.getByLabelText("Show archived"));
    await screen.findByText("Historical coordination");
    for (const [name, type] of [
      ["Ordinary work", "superdevelop · research"],
      ["Terminal work", "Auxiliary"],
      ["Historical coordination", "Sub-task manager"],
      ["Managerless child", "Sub-task history"],
      ["Child", "Manager unavailable"],
    ]) {
      const cell = screen
        .getAllByText(name)
        .find((node) => node.closest("td"))
        ?.closest("td") as HTMLTableCellElement;
      const row = cell.closest("tr") as HTMLTableRowElement;
      expect(within(row).getByText(type)).toBeDefined();
      if (name === "Managerless child" || name === "Child") {
        expect(within(row).queryByRole("button", { name: "Rename session" })).toBeNull();
        expect(within(row).getByRole("button", { name: "Rename task" })).toBeDefined();
      }
    }
  });

  it("retained_session_rename_is_independent_of_execution", async () => {
    scenario.sessions = [
      session({ id: "live" }),
      session({ id: "terminal", harness: "terminal", generic: true }),
      session({ id: "never" }),
      session({ id: "exited", ended_at: 20 }),
      session({ id: "history", archived: true }),
    ];
    const { onOpenSession, onNewSession } = await renderDetail();
    fireEvent.click(screen.getByLabelText("Show archived"));
    await screen.findAllByRole("button", { name: "Rename session" });
    for (const trigger of screen.getAllByRole("button", { name: "Rename session" })) {
      const row = trigger.closest("tr") as HTMLTableRowElement;
      const nameCell = trigger.closest("td") as HTMLTableCellElement;
      fireEvent.click(trigger);
      const input = within(nameCell).getByRole("textbox", { name: "Session name" });
      fireEvent.change(input, { target: { value: "Shared purpose" } });
      fireEvent.keyDown(input, { key: "Enter" });
      fireEvent.click(trigger);
      await waitFor(() => expect(within(row).queryByRole("textbox")).toBeNull());
      expect(document.activeElement).toBe(within(nameCell).getByRole("group", { name: "Session name" }));
      expect(within(row).getByText("Shared purpose")).toBeDefined();
    }
    expect(new Set(ipcSpies.renameSession.mock.calls.map(([args]) => args.sessionId))).toEqual(new Set(["live", "terminal", "never", "exited", "history"]));
    expect(onOpenSession).not.toHaveBeenCalled();
    expect(onNewSession).not.toHaveBeenCalled();
    expect(ipcSpies.createSessionForRepo).not.toHaveBeenCalled();
    ipcSpies.renameSession.mockRejectedValueOnce(new Error("Name storage busy"));
    const row = screen.getAllByRole("button", { name: "Rename session" })[0].closest("tr") as HTMLTableRowElement;
    fireEvent.click(within(row).getByRole("button", { name: "Rename session" }));
    fireEvent.change(within(row).getByRole("textbox"), { target: { value: "Rejected draft" } });
    fireEvent.click(within(row).getByRole("button", { name: "Save" }));
    expect(await within(row).findByText(/Name storage busy/)).toBeDefined();
    expect(within(row).getByText("Shared purpose")).toBeDefined();
    expect((within(row).getByRole("textbox") as HTMLInputElement).value).toBe("Rejected draft");
  });

  it("opens only the selected child editor after manager recovery", async () => {
    const previous = { ...manager, id: "previous", subtask_slug: "child", ended_at: 20, name: "Previous manager" };
    const current = { ...manager, id: "current", subtask_slug: "child", name: "Current manager" };
    scenario.sessions = [previous, current];
    scenario.relatedTasks = [childBoardTask];
    scenario.state = state({ active_subtask: childSummary, manager_session: current });
    await renderDetail();
    const oldRow = (await screen.findByText("Previous manager")).closest("tr") as HTMLTableRowElement;
    const newRow = screen.getByText("Current manager").closest("tr") as HTMLTableRowElement;
    fireEvent.click(within(oldRow).getByRole("button", { name: "Rename task" }));
    expect(screen.getAllByRole("textbox", { name: "Task name" })).toHaveLength(1);
    expect(within(newRow).queryByRole("textbox")).toBeNull();
    const input = within(oldRow).getByRole("textbox", { name: "Task name" });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "Corrected child purpose" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    expect(ipcSpies.renameTask).toHaveBeenCalledTimes(1);
    expect(ipcSpies.renameTask).toHaveBeenCalledWith("/repo", "child", "Corrected child purpose");
  });

  it("keeps a reopened editor draft when an earlier save of the same session finishes", async () => {
    scenario.sessions = [
      { ...session({ id: "a" }), name: "Session A" },
      { ...session({ id: "b" }), name: "Session B" },
    ];
    const pending = deferred<{ name: string; source: "user" }>();
    ipcSpies.renameSession.mockReturnValueOnce(pending.promise);
    await renderDetail();
    const a = (await screen.findByText("Session A")).closest("tr") as HTMLTableRowElement;
    const b = screen.getByText("Session B").closest("tr") as HTMLTableRowElement;
    fireEvent.click(within(a).getByRole("button", { name: "Rename session" }));
    fireEvent.change(within(a).getByRole("textbox"), { target: { value: "First committed name" } });
    fireEvent.keyDown(within(a).getByRole("textbox"), { key: "Enter" });
    fireEvent.click(within(b).getByRole("button", { name: "Rename session" }));
    fireEvent.click(within(a).getByRole("button", { name: "Rename session" }));
    const reopened = within(a).getByRole("textbox") as HTMLInputElement;
    fireEvent.change(reopened, { target: { value: "New unsaved draft" } });
    await act(async () => {
      scenario.sessions = scenario.sessions.map((item) => (item.id === "a" ? { ...item, name: "First committed name" } : item));
      pending.resolve({ name: "First committed name", source: "user" });
    });
    expect(within(a).getByRole("textbox")).toBe(reopened);
    expect(reopened.value).toBe("New unsaved draft");
    expect(document.activeElement).toBe(reopened);
  });

  it("child_rename_updates_parent_history_heading_and_current_links", async () => {
    scenario.relatedTasks = [{ ...childBoardTask, archived: true, subtask_outcome: "merged" }];
    await renderDetail();
    const row = (await screen.findByRole("button", { name: "Open task" })).closest("tr") as HTMLTableRowElement;
    fireEvent.click(within(row).getByRole("button", { name: "Rename task" }));
    fireEvent.change(within(row).getByRole("textbox", { name: "Task name" }), { target: { value: "A retained child purpose longer than forty characters" } });
    fireEvent.click(within(row).getByRole("button", { name: "Save" }));
    expect(await within(row).findByText("A retained child purpose longer than forty characters")).toBeDefined();
    expect(ipcSpies.renameTask).toHaveBeenCalledWith("/repo", "child", "A retained child purpose longer than forty characters");
    cleanup();
    scenario.task = { ...scenario.relatedTasks[0] };
    scenario.state = state({ task: scenario.task, parent_task: { ...parentTask, name: "Current parent purpose" } });
    await renderDetail("child");
    fireEvent.click(screen.getByRole("button", { name: "Rename task" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Task name" }), { target: { value: "Revised child purpose" } });
    fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
    expect(await screen.findByRole("heading", { name: "Revised child purpose" })).toBeDefined();
    expect(screen.getByRole("button", { name: /Current parent purpose/ })).toBeDefined();
  });

  it("keeps a retained manager editable when its child record is unavailable", async () => {
    scenario.sessions = [{ ...manager, archived: true, ended_at: 20, subtask_slug: "removed-child", name: "Retained coordination" }];
    await renderDetail();
    fireEvent.click(screen.getByLabelText("Show archived"));
    const row = (await screen.findByText("Retained coordination")).closest("tr") as HTMLTableRowElement;
    expect(within(row).getByText("removed-child")).toBeDefined();
    expect(within(row).queryByRole("button", { name: "Rename task" })).toBeNull();
    fireEvent.click(within(row).getByRole("button", { name: "Rename session" }));
    fireEvent.change(within(row).getByRole("textbox"), { target: { value: "Preserved manager purpose" } });
    fireEvent.keyDown(within(row).getByRole("textbox"), { key: "Enter" });
    expect(await within(row).findByText("Preserved manager purpose")).toBeDefined();
  });

  it("a child rename shows at once and the stream's later name replaces it", async () => {
    vi.useFakeTimers();
    const oldChild = { ...childBoardTask, name: "Old child purpose" };
    scenario.relatedTasks = [oldChild];
    scenario.task = { ...parentTask, related_tasks: [{ repo_path: "/repo", slug: "child", name: "Snapshot child" }] };
    scenario.state = state({ task: scenario.task, active_subtask: oldChild, manager_session: manager });
    scenario.sessions = [{ ...manager, name: "Manager purpose" }];
    scenario.childBoardTask = oldChild;
    renderSeededDetail({ slug: "parent", repoPath: "/repo", initialTask: scenario.task });
    fireEvent.click(screen.getByRole("button", { name: "Show list view" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const row = screen.getByRole("button", { name: "Open manager session" }).closest("tr") as HTMLTableRowElement;
    fireEvent.click(within(row).getByRole("button", { name: "Rename task" }));
    fireEvent.change(within(row).getByRole("textbox"), { target: { value: "Committed child purpose" } });
    await act(async () => {
      fireEvent.keyDown(within(row).getByRole("textbox"), { key: "Enter" });
    });
    expect(within(row).getByText("Committed child purpose")).toBeDefined();
    expect(within(row).queryByText("Old child purpose")).toBeNull();
    expect(screen.getByRole("button", { name: "Open Committed child purpose" })).toBeDefined();
    expect(within(row).getByText("Manager purpose")).toBeDefined();
    scenario.childBoardTask = { ...oldChild, name: "External child purpose" };
    scenario.relatedTasks = [scenario.childBoardTask];
    scenario.state = { ...scenario.state, active_subtask: scenario.childBoardTask };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(within(row).getByText("External child purpose")).toBeDefined();
    expect(screen.getByRole("button", { name: "Open External child purpose" })).toBeDefined();
  });
});

describe("task session archive pending feedback", () => {
  it("keeps the session pending until IPC settles and exposes errors before retry", async () => {
    scenario.sessions = [session({ id: "archive-me" })];
    const pending = deferred<void>();
    ipcSpies.archiveSessionForRepo.mockReturnValue(pending.promise);
    await renderDetail();
    const button = await screen.findByRole("button", { name: "Archive" });
    act(() => {
      fireEvent.click(button);
      fireEvent.click(button);
    });
    expect((screen.getByRole("button", { name: "Archiving session…" }) as HTMLButtonElement).disabled).toBe(true);
    expect(ipcSpies.archiveSessionForRepo).toHaveBeenCalledTimes(1);
    expect(ipcSpies.archiveSessionForRepo).toHaveBeenCalledWith("/repo", "parent", "archive-me");
    await act(async () => pending.reject(new Error("daemon timed out")));
    expect(screen.getByText("Couldn't archive the session.")).toBeDefined();
    expect(screen.getByText("Error: daemon timed out")).toBeDefined();
    expect((screen.getByRole("button", { name: "Archive" }) as HTMLButtonElement).disabled).toBe(false);

    const retry = deferred<void>();
    ipcSpies.archiveSessionForRepo.mockReturnValue(retry.promise);
    fireEvent.click(screen.getByRole("button", { name: "Archive" }));
    expect(ipcSpies.archiveSessionForRepo).toHaveBeenCalledTimes(2);
    scenario.sessions = [session({ id: "archive-me", archived: true })];
    await act(async () => retry.resolve());
    expect(screen.queryByText("archive-me")).toBeNull();
    expect(screen.queryByRole("button", { name: "Archiving session…" })).toBeNull();
  });
});

describe("task session row Stop", () => {
  it("aborts the current turn without opening or archiving the session, guards repeats, and allows retry", async () => {
    scenario.sessions = [session({ id: "stop-me", harness: "vinculum" })];
    sessionStatuses.mockResolvedValue({ "stop-me": { ...observation("busy"), transport: "rpc" } });
    const pending = deferred<void>();
    ipcSpies.sessionAbort.mockReturnValueOnce(pending.promise);
    const { onOpenSession } = await renderDetail();
    const stop = await screen.findByRole("button", { name: "Stop" });
    await waitFor(() => expect((stop as HTMLButtonElement).disabled).toBe(false));
    act(() => {
      fireEvent.click(stop);
      fireEvent.click(stop);
    });
    expect(ipcSpies.sessionAbort).toHaveBeenCalledTimes(1);
    expect(ipcSpies.sessionAbort).toHaveBeenCalledWith("/repo", "stop-me");
    expect(onOpenSession).not.toHaveBeenCalled();
    expect(ipcSpies.archiveSessionForRepo).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "Stopping…" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => pending.reject(new Error("abort delivery failed")));
    expect(screen.getByText(/abort delivery failed/)).toBeDefined();
    sessionStatuses.mockResolvedValue({ "stop-me": { ...observation("idle"), transport: "rpc" } });
    fireEvent.click(screen.getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(ipcSpies.sessionAbort).toHaveBeenCalledTimes(2));
    await waitFor(() => expect((screen.getByRole("button", { name: "Stop" }) as HTMLButtonElement).disabled).toBe(true));
    expect(screen.getByRole("button", { name: "Kill session" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Archive" })).toBeDefined();
  });

  it("matches chat availability for input, approval, idle, exited, and terminal sessions", async () => {
    const rows = [
      { id: "input", agent: "waiting_for_input", transport: "rpc", live: true },
      { id: "approval", agent: "waiting_for_approval", transport: "rpc", live: true },
      { id: "idle", agent: "idle", transport: "rpc", live: true },
      { id: "exited", agent: "busy", transport: "rpc", live: false },
      { id: "terminal", agent: "busy", transport: "pty", live: true },
    ] as const;
    scenario.sessions = rows.map(({ id }) => ({ ...session({ id, harness: "vinculum" }), name: id }));
    sessionStatuses.mockResolvedValue(
      Object.fromEntries(
        rows.map(({ id, agent, transport, live }): [string, SessionObservation] => {
          const obs = observation("busy");
          // A daemon that still holds an exited session reports its process as exited.
          return [
            id,
            {
              ...obs,
              transport,
              lifecycle: live ? obs.lifecycle : { state: "live_exited" },
              state: { ...obs.state, process: live ? { state: "alive" } : { state: "exited", code: 0 }, agent: { state: agent } as AgentState } as SessionState,
            },
          ];
        }),
      ),
    );
    await renderDetail();
    for (const { id } of rows) {
      const row = (await screen.findByText(id)).closest("tr") as HTMLTableRowElement;
      await waitFor(() => expect((within(row).getByRole("button", { name: "Stop" }) as HTMLButtonElement).disabled).toBe(id !== "input"));
    }
  });
});

it("switches the saved task playbook between its list and graph-only canvas while the owner is offline", async () => {
  const retained = executionReply();
  retained.live = { status: "offline", detail: "Owner socket unavailable" };
  retained.state.enabled_steps = ["worker"];
  mocks.getTaskExecution.mockResolvedValue(retained);
  await renderDetail();
  fireEvent.click(within(screen.getByRole("group", { name: "Task side panel" })).getByRole("button", { name: "Playbook" }));
  const modes = within(screen.getByRole("group", { name: "Task playbook view" }));
  expect(modes.getByRole("button", { name: "List" }).getAttribute("aria-pressed")).toBe("true");
  expect(await screen.findByLabelText("Retained worker: 1 active sessions")).toBeTruthy();
  expect(screen.getByText("Automatic")).toBeTruthy();

  fireEvent.click(modes.getByRole("button", { name: "Graph" }));
  fireEvent.click(screen.getByRole("button", { name: "Highlight Retained worker" }));
  expect(screen.getByRole("button", { name: "Highlight Retained worker" }).getAttribute("aria-pressed")).toBe("true");
  expect(screen.getByRole("region", { name: "Dependency graph canvas" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Retained worker definition" })).toBeNull();
  expect(screen.queryByRole("separator", { name: "Resize graph and description" })).toBeNull();
  expect(screen.queryByLabelText("Retained worker: 1 active sessions")).toBeNull();

  const sideTabs = within(screen.getByRole("group", { name: "Task side panel" }));
  fireEvent.click(sideTabs.getByRole("button", { name: "Files" }));
  fireEvent.click(sideTabs.getByRole("button", { name: "Playbook" }));
  expect(screen.getByRole("button", { name: "Graph" }).getAttribute("aria-pressed")).toBe("true");

  fireEvent.click(screen.getByRole("button", { name: "List" }));
  expect(screen.getByLabelText("Retained worker: 1 active sessions")).toBeTruthy();
  expect(screen.getByText("Automatic")).toBeTruthy();
});

describe("compact task header", () => {
  it("shows branch, worktree and Archive until expanded, then remembers the choice", async () => {
    const stored = new Map<string, string>();
    vi.mocked(localStorage.getItem).mockImplementation((key) => stored.get(key) ?? null);
    vi.mocked(localStorage.setItem).mockImplementation((key, value) => {
      stored.set(key, value);
    });
    await renderDetail();
    const info = within(screen.getByRole("region", { name: "Task information" }));
    expect(info.getByText("Branch")).toBeDefined();
    expect(info.getByText("Worktree")).toBeDefined();
    expect(info.getByRole("button", { name: "Archive task" })).toBeDefined();
    expect(info.queryByRole("button", { name: "Auto Approval All" })).toBeNull();
    expect(info.queryByText("PR URL")).toBeNull();

    fireEvent.click(info.getByRole("button", { name: "Show task details" }));
    expect(info.getByRole("button", { name: "Auto Approval All" })).toBeDefined();
    expect(info.getByText("PR URL")).toBeDefined();
    expect(info.getAllByRole("button", { name: "Archive task" })).toHaveLength(1);
    expect(stored.get("alinery.taskHeaderOpen")).toBe("1");
  });

  it("shortens a worktree path to its .alinery part", () => {
    expect(shortWorktreePath("/Users/me/repo/.alinery/worktrees/fix")).toBe(".alinery/worktrees/fix");
    expect(shortWorktreePath("/elsewhere/fix")).toBe("/elsewhere/fix");
  });
});

describe("removed distill surfaces", () => {
  it("keeps a historical session visible without offering Distill or a Wiki tab", async () => {
    scenario.sessions = [session({ id: "historical", phase: "distill-to-wiki" })];
    await renderDetail();
    expect(screen.getByRole("button", { name: "Files" }).getAttribute("aria-pressed")).toBe("true");

    expect(screen.getByText(/distill-to-wiki/)).toBeDefined();
    expect(screen.queryByRole("button", { name: "Distill" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Wiki" })).toBeNull();
    expect(ipcSpies.createSessionForRepo).not.toHaveBeenCalled();
  });
});

describe("Task Detail sub-task manager projection", () => {
  it("keeps Start visible with the backend reason and leaves New session usable", async () => {
    scenario.state = state({
      active_subtask: childSummary,
      manager_session: { ...manager, subtask_slug: "child" },
      can_start: false,
      disabled_reason: "Finish the active sub-task before starting another",
    });
    scenario.sessions = [{ ...manager, subtask_slug: "child" }];

    const { onNewSession } = await renderDetail();
    const start = screen.getByRole("button", { name: "Start sub-task" });
    expect((start as HTMLButtonElement).disabled).toBe(true);
    expect(start.getAttribute("title")).toBe("Finish the active sub-task before starting another");
    const reason = screen.getByText("Finish the active sub-task before starting another");
    expect(start.getAttribute("aria-describedby")).toBe(reason.id);
    expect(reason.closest(".task-session-controls")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "New session" }));
    expect(onNewSession).toHaveBeenCalledOnce();
  });

  it("labels running ordinary and manager sessions without requiring hover", async () => {
    scenario.state = state({ manager_session: manager });
    scenario.sessions = [manager, { ...session({ id: "ordinary" }), name: "Review changes" }];
    scenario.managerObservation = observation("busy");

    await renderDetail();

    const managerRow = screen.getByRole("button", { name: "Open manager session" }).closest("tr") as HTMLTableRowElement;
    const ordinaryRow = screen.getByRole("row", { name: "Open session superdevelop · research" });
    expect(within(managerRow).getByText("Running")).toBeDefined();
    expect(within(ordinaryRow).getByText("Running")).toBeDefined();
  });

  it("starts exactly one parent-owned manager and attaches without spawning it again", async () => {
    const { onOpenSession } = await renderDetail();
    fireEvent.click(screen.getByRole("button", { name: "Start sub-task" }));

    await waitFor(() => expect(ipcSpies.startSubtaskManager).toHaveBeenCalledOnce());
    expect(ipcSpies.startSubtaskManager).toHaveBeenCalledWith("/repo", "parent");
    expect(onOpenSession).toHaveBeenCalledWith("parent", "manager-1", "/worktrees/parent", "", "claude", "sonnet", "", true, "attach");
  });

  it("projects an unbound manager once as Sub-task setup instead of a Generic session", async () => {
    scenario.state = state({ manager_session: manager, can_start: false, disabled_reason: "A sub-task setup manager already exists" });
    scenario.sessions = [manager];
    const { onOpenSession } = await renderDetail();

    const setup = await screen.findByText("Sub-task setup");
    expect(screen.queryByText("Generic")).toBeNull();
    fireEvent.click(setup.closest("button") as HTMLButtonElement);
    expect(onOpenSession).toHaveBeenCalledWith("parent", "manager-1", "/worktrees/parent", "", "claude", "sonnet", "", true, "attach");
  });

  it("quiets an acknowledged failed sub-task manager row", async () => {
    let failedManager = { ...manager, started_at: 10, ended_at: 20, exit_code: 143 };
    scenario.state = state({ manager_session: failedManager, can_start: false, disabled_reason: "A sub-task setup manager already exists" });
    scenario.sessions = [failedManager];
    scenario.managerObservation = {
      lifecycle: { state: "exited", code: 143 },
      state: {
        process: { state: "exited", code: 143 },
        agent: { state: "idle" },
        playbook: { state: "failed", reason: "Process exited" },
        adapter: "vinculum",
        message_adapter: "unsupported",
        compactions: [],
        compactionFailure: null,
      },
      checkpoint: {},
    };
    mocks.markSessionNotificationRead.mockImplementation(async (_repoPath: string, _taskSlug: string, id: string) => {
      if (id !== failedManager.id) return;
      failedManager = { ...failedManager, exit_notification_read_at: 20 };
      scenario.sessions = [failedManager];
      scenario.state = { ...scenario.state, manager_session: failedManager };
    });

    await renderDetail();

    const row = screen.getByText("Sub-task setup").closest("tr") as HTMLTableRowElement;
    expect(row.querySelector(".statusdot-failed")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Acknowledge exited sessions" }));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Acknowledge exited sessions" })).toBeNull());
    expect(row.querySelector(".statusdot-failed")).toBeNull();
  });

  it.each([
    ["finished" as const, "FINISHED"],
    ["merged" as const, "MERGED"],
  ])("keeps a %s child as a task row backed by its manager session", async (outcome, outcomeLabel) => {
    scenario.relatedTasks = [
      {
        ...parentTask,
        name: "Child",
        slug: "child",
        requested_slug: "child",
        parent_task: "parent",
        branch: "child",
        worktree: "/worktrees/child",
        created: 2,
        archived: true,
        subtask_outcome: outcome,
      },
    ];
    scenario.sessions = [{ ...manager, subtask_slug: "child" }];
    const { onOpenSession, onOpenRelatedTask } = await renderDetail();

    const childLabel = await screen.findByText("Child", { selector: "span" });
    const childRow = childLabel.closest("tr") as HTMLTableRowElement;
    expect(screen.getByText(outcomeLabel)).toBeDefined();
    expect(screen.queryByText("manager-1")).toBeNull();
    expect(within(childRow).queryByRole("button", { name: "Kill sub-task" })).toBeNull();

    fireEvent.click(childLabel.closest("button") as HTMLButtonElement);
    expect(onOpenRelatedTask).toHaveBeenCalledWith("child");
    fireEvent.click(within(childRow).getByRole("button", { name: "Open manager session" }));
    expect(onOpenSession).toHaveBeenCalledWith("parent", "manager-1", "/worktrees/parent", "", "claude", "sonnet", "", true, "attach");
  });

  it.each(["merged", "finished", "killed"] as const)("warns that a %s child's still-open session may be stale", async (outcome) => {
    scenario.task = {
      ...parentTask,
      name: "Child",
      slug: "child",
      requested_slug: "child",
      parent_task: "parent",
      branch: "child",
      worktree: "/worktrees/child",
      archived: true,
      subtask_outcome: outcome,
    };
    scenario.relatedTasks = [{ ...parentTask }];
    scenario.state = state({
      task: { ...childSummary, archived: true, subtask_outcome: outcome },
      parent_task: parentTask,
      can_start: false,
      disabled_reason: "Archived tasks cannot start sub-tasks",
    });
    scenario.sessions = [session({ id: "still-live", worktree: "/worktrees/child" })];
    const { onOpenSession } = await renderDetail("child");

    expect(
      screen.getByText(
        `Finalized into Parent as ${outcome.toUpperCase()}. Any open session may be stale. Changes after finalization are not included in the parent snapshot or integrated result.`,
      ),
    ).toBeDefined();
    const sessionRow = screen.getByRole("row", { name: "Open session superdevelop · research" });
    expect(within(sessionRow).queryByRole("button", { name: "Open" })).toBeNull();
    fireEvent.click(sessionRow);
    expect(onOpenSession).toHaveBeenCalledWith("child", "still-live", "/worktrees/child", "research", "claude", "", "superdevelop", false);
    fireEvent.keyDown(sessionRow, { key: "Enter" });
    expect(mocks.markSessionNotificationRead).toHaveBeenCalledTimes(2);
    expect(onOpenSession).toHaveBeenCalledTimes(1);
  });

  it("keeps a finalized child in its manager session's existing list position", async () => {
    scenario.relatedTasks = [
      {
        ...parentTask,
        name: "Child",
        slug: "child",
        requested_slug: "child",
        parent_task: "parent",
        branch: "child",
        worktree: "/worktrees/child",
        created: 20,
        archived: true,
        subtask_outcome: "finished",
      },
    ];
    const ordinarySession = (id: string, created: number): SessionMeta => ({
      ...manager,
      id,
      created,
      generic: false,
      phase: created === 30 ? "build" : "research",
      playbook: "superdevelop",
      subtask_manager: false,
      subtask_slug: "",
    });
    scenario.sessions = [ordinarySession("older-session", 10), { ...manager, id: "child-manager", created: 20, subtask_slug: "child" }, ordinarySession("newer-session", 30)];

    await renderDetail();
    const newerRow = screen.getByRole("row", { name: "Open session superdevelop · build" });
    const childRow = screen.getByText("Child", { selector: "span" }).closest("tr") as HTMLTableRowElement;
    const olderRow = screen.getByRole("row", { name: "Open session superdevelop · research" });
    expect([...(newerRow.parentElement?.children ?? [])]).toEqual([newerRow, childRow, olderRow]);
  });

  it("hard-deletes an unusable setup manager after explicit confirmation", async () => {
    scenario.state = state({ manager_session: manager, can_start: false, disabled_reason: "A sub-task setup manager already exists" });
    scenario.sessions = [manager];
    await renderDetail();

    fireEvent.click(screen.getByRole("button", { name: "Discard setup" }));

    await waitFor(() =>
      expect(confirmSpies.confirmDanger).toHaveBeenCalledWith(
        "Discard sub-task setup?",
        "This will kill and permanently delete the Sub-task setup manager session.",
        "Discard setup",
      ),
    );
    await waitFor(() => expect(ipcSpies.discardSubtask).toHaveBeenCalledWith("/repo", "parent", "manager-1"));
    await waitFor(() => expect(screen.queryByText("Sub-task setup")).toBeNull());
    expect((screen.getByRole("button", { name: "Start sub-task" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("keeps setup state when destructive confirmation is declined", async () => {
    confirmSpies.confirmDanger.mockResolvedValue(false);
    scenario.state = state({ manager_session: manager, can_start: false, disabled_reason: "A sub-task setup manager already exists" });
    scenario.sessions = [manager];
    await renderDetail();

    fireEvent.click(screen.getByRole("button", { name: "Discard setup" }));

    await waitFor(() => expect(confirmSpies.confirmDanger).toHaveBeenCalledOnce());
    expect(ipcSpies.discardSubtask).not.toHaveBeenCalled();
    expect(screen.getByText("Sub-task setup")).toBeDefined();
  });

  it("kills a bound child and keeps its task and manager as historical records", async () => {
    scenario.task = { ...parentTask, active_subtask: "child" };
    scenario.state = state({
      active_subtask: childSummary,
      manager_session: { ...manager, subtask_slug: "child" },
      can_start: false,
      disabled_reason: "Finish child",
    });
    scenario.sessions = [{ ...manager, subtask_slug: "child" }];
    const { onOpenRelatedTask } = await renderDetail();

    fireEvent.click(screen.getByRole("button", { name: "Kill sub-task" }));

    await waitFor(() =>
      expect(confirmSpies.confirmDanger).toHaveBeenCalledWith(
        "Kill Child?",
        "This will stop every live session in Child and its active nested sub-tasks. Their task records, sessions, artifacts, worktrees, and branches will remain available as killed history.",
        "Kill sub-task",
      ),
    );
    await waitFor(() => expect(ipcSpies.discardSubtask).toHaveBeenCalledWith("/repo", "parent", "manager-1"));
    const childLabel = await screen.findByText("Child", { selector: "span" });
    const childRow = childLabel.closest("tr") as HTMLTableRowElement;
    expect(within(childRow).getByText("KILLED")).toBeDefined();
    expect(within(childRow).queryByRole("button", { name: "Kill sub-task" })).toBeNull();
    expect(within(childRow).getByRole("button", { name: "Open manager session" })).toBeDefined();
    fireEvent.click(childLabel.closest("button") as HTMLButtonElement);
    expect(onOpenRelatedTask).toHaveBeenCalledWith("child");
  });
  it("routes a child row to the child and its nested action to the parent-owned manager", async () => {
    scenario.state = state({ active_subtask: childSummary, manager_session: { ...manager, subtask_slug: "child" }, can_start: false, disabled_reason: "Finish child" });
    scenario.sessions = [{ ...manager, subtask_slug: "child" }];
    const { onOpenSession, onOpenRelatedTask } = await renderDetail();

    const childLabel = await screen.findByText("Child", { selector: "span" });
    fireEvent.click(childLabel.closest("button") as HTMLButtonElement);
    expect(onOpenRelatedTask).toHaveBeenCalledWith("child");
    expect(onOpenSession).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Open manager session" }));
    expect(onOpenSession).toHaveBeenCalledWith("parent", "manager-1", "/worktrees/parent", "", "claude", "sonnet", "", true, "attach");
    expect(onOpenRelatedTask).toHaveBeenCalledOnce();
  });

  it("shows the manager status and the child's nested playbook status", async () => {
    scenario.state = state({
      active_subtask: childSummary,
      manager_session: { ...manager, subtask_slug: "child" },
      can_start: false,
      disabled_reason: "Finish child",
    });
    scenario.sessions = [{ ...manager, subtask_slug: "child" }];
    scenario.managerObservation = {
      lifecycle: { state: "live" },
      state: {
        process: { state: "alive" },
        agent: { state: "idle" },
        playbook: { state: "in_progress" },
        adapter: "vinculum",
        message_adapter: "vinculum_bracketed_paste",
        compactions: [],
        compactionFailure: null,
      },
      checkpoint: {},
    };
    scenario.childActivity = { ...scenario.childActivity, status: "running" };

    await renderDetail();

    expect(await screen.findByTitle("Agent turn complete — idle")).toBeDefined();
    expect(screen.getByTitle("Child playbook: Review · Review Context. Status: Running")).toBeDefined();
    expect(screen.getByTitle("Highest-priority session is running")).toBeDefined();
  });

  it("shows the immediate parent only as a breadcrumb, not a child session row", async () => {
    scenario.task = { ...parentTask, name: "Child", slug: "child", parent_task: "parent", branch: "child", worktree: "/worktrees/child" };
    scenario.state = state({
      task: childSummary,
      parent_task: parentTask,
      parent_manager_session: { ...manager, subtask_slug: "child" },
      parent_manager_owner_task_slug: "parent",
      manager_owner_task_slug: "child",
    });
    const { onOpenSession, onOpenRelatedTask } = await renderDetail("child");

    expect(screen.getByText("No sessions yet.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Open manager session" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "← Parent task · Parent" }));
    expect(onOpenRelatedTask).toHaveBeenCalledWith("parent");
    expect(onOpenSession).not.toHaveBeenCalled();
    expect((screen.getByRole("button", { name: "Start sub-task" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("offers recovery on the active child row without starting a replacement on render", async () => {
    const unavailableManager = { ...manager, subtask_slug: "child", started_at: 10, ended_at: 20, exit_code: 0 };
    scenario.state = state({
      active_subtask: childSummary,
      manager_session: unavailableManager,
      can_start: false,
      can_recover: true,
      disabled_reason: "Finish child",
    });
    scenario.sessions = [unavailableManager, session({ id: "unrelated", created: 1 })];
    const { onOpenSession } = await renderDetail();
    expect(ipcSpies.startSubtaskManager).not.toHaveBeenCalled();

    const childRow = screen.getByText("Child", { selector: "span" }).closest("tr") as HTMLTableRowElement;
    expect(within(childRow).getByText("Manager unavailable")).toBeDefined();
    const replace = within(childRow).getByRole("button", { name: "Replace manager session" });
    expect(screen.getAllByRole("button", { name: "Replace manager session" })).toHaveLength(1);
    fireEvent.click(replace);
    await waitFor(() => expect(ipcSpies.startSubtaskManager).toHaveBeenCalledWith("/repo", "parent", true));
    expect(onOpenSession).toHaveBeenCalledWith("parent", "manager-1", "/worktrees/parent", "", "claude", "sonnet", "", true, "attach");
  });

  it("kills an active child without a manager and keeps a task-backed history row", async () => {
    scenario.task = { ...parentTask, active_subtask: "child" };
    scenario.state = state({ active_subtask: childSummary, can_start: false, can_recover: true, disabled_reason: "Finish child" });
    const { onOpenRelatedTask } = await renderDetail();

    fireEvent.click(screen.getByRole("button", { name: "Kill sub-task" }));

    await waitFor(() => expect(ipcSpies.discardSubtask).toHaveBeenCalledWith("/repo", "parent", ""));
    expect(ipcSpies.startSubtaskManager).not.toHaveBeenCalled();
    const childLabel = await screen.findByText("Child", { selector: "span" });
    const childRow = childLabel.closest("tr") as HTMLTableRowElement;
    expect(within(childRow).getByText("KILLED")).toBeDefined();
    expect(within(childRow).getByText("Sub-task history")).toBeDefined();
    expect(within(childRow).queryByRole("button", { name: "Open manager session" })).toBeNull();
    fireEvent.click(childLabel.closest("button") as HTMLButtonElement);
    expect(onOpenRelatedTask).toHaveBeenCalledWith("child");
  });

  it("refreshes relationship pointers and manager rows during polling", async () => {
    vi.useFakeTimers();
    const renderPromise = renderDetail();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await vi.waitFor(() => expect(screen.getByRole("heading", { name: "Parent" })).toBeDefined());
    await renderPromise;
    expect(screen.queryByText("Child", { selector: "span" })).toBeNull();

    scenario.task = { ...parentTask, active_subtask: "child" };
    scenario.state = state({ active_subtask: childSummary, manager_session: { ...manager, subtask_slug: "child" }, can_start: false, disabled_reason: "Finish child" });
    scenario.sessions = [{ ...manager, subtask_slug: "child" }];
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    await vi.waitFor(() => expect(screen.getByText("Child", { selector: "span" })).toBeDefined());

    expect(screen.getByText("Child", { selector: "span" })).toBeDefined();
    expect((screen.getByRole("button", { name: "Start sub-task" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

const noop = () => {};

function renderSeededDetail(props: Partial<Parameters<typeof TaskDetail>[0]> = {}) {
  // A test that stated nothing about the task has its streams not yet answering, so the seed shows.
  streamsSilent = scenario.task.slug !== (props.slug ?? "a-task");
  if (streamsSilent) fakeBoard.set({ ready: false });
  else syncBoard();
  return render(
    <TaskDetail
      slug={props.slug ?? "a-task"}
      repoPath="/r"
      initialTask={props.initialTask}
      onBack={noop}
      renderSession={() => null}
      onNewSession={noop}
      onOpenRelatedTask={noop}
      onDuplicate={noop}
      duplicating={false}
      registerNav={noop}
      appearance={DEFAULT_APPEARANCE}
      onAppearanceChange={noop}
      {...props}
    />,
  );
}

describe("TaskDetail seeds from initialTask before any ipc call resolves", () => {
  it("shows the header, branch and worktree synchronously", () => {
    const fixture = task();
    renderSeededDetail({ initialTask: fixture });
    // Load-bearing: no `await`/`waitFor`/`act` between render and this assertion.
    expect(screen.getByText(fixture.name)).toBeDefined();
    expect(screen.getByText(fixture.branch)).toBeDefined();
    expect(screen.getByText(fixture.worktree)).toBeDefined();
  });

  it("seeds PR URL from initialTask.pr_url", () => {
    const fixture = task({ pr_url: "https://github.com/x/y/pull/1" });
    renderSeededDetail({ initialTask: fixture });
    expect(screen.getByText(fixture.pr_url)).toBeDefined();
  });

  it("renders the existing slug-only shell when initialTask is omitted", () => {
    renderSeededDetail({ slug: "no-seed-task" });
    expect(screen.getByText("no-seed-task")).toBeDefined();
  });
});

describe("archived task recovery action", () => {
  it("shows Restore task instead of Archive task for an archived top-level task", () => {
    renderSeededDetail({
      initialTask: task({ archived: true, parent_task: "" }),
    });

    expect(screen.getByRole("button", { name: "Restore task" })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Archive task" })).toBeNull();
  });

  it.each(["merged", ""] as const)("explains why an archived child with outcome %j cannot be restored", (subtaskOutcome) => {
    renderSeededDetail({
      initialTask: task({
        archived: true,
        parent_task: "parent",
        subtask_outcome: subtaskOutcome,
      }),
    });

    const restore = screen.getByRole("button", { name: "Restore task" }) as HTMLButtonElement;
    expect(restore.disabled).toBe(true);
    expect(restore.title).toBe("Sub-tasks cannot be restored.");
    expect(screen.getByText("Sub-tasks cannot be restored.")).toBeDefined();
    expect(screen.queryByRole("button", { name: "Archive task" })).toBeNull();
  });

  it("sends the displayed repository and slug immediately", async () => {
    const pending = deferred<void>();
    const fixture = task({ archived: true, parent_task: "" });
    scenario.task = fixture;
    scenario.state = state({ task: fixture });
    ipcSpies.restoreTaskForRepo.mockReturnValue(pending.promise);
    renderSeededDetail({ repoPath: "/repo-b", slug: fixture.slug, initialTask: fixture });

    fireEvent.click(screen.getByRole("button", { name: "Restore task" }));

    expect(ipcSpies.restoreTaskForRepo).toHaveBeenCalledOnce();
    expect(ipcSpies.restoreTaskForRepo).toHaveBeenCalledWith("/repo-b", fixture.slug);
    expect(confirmSpies.confirmDanger).not.toHaveBeenCalled();
    const button = screen.getByRole("button", { name: "Restoring…" });
    expect((button as HTMLButtonElement).disabled).toBe(true);

    await act(async () => {
      pending.resolve();
      await pending.promise;
    });
  });

  it("keeps Task Detail mounted and resumes active controls after restore", async () => {
    const fixture = task({ archived: true, parent_task: "" });
    const onBack = vi.fn();
    const onNewSession = vi.fn();
    scenario.task = fixture;
    scenario.state = state({ task: fixture });
    ipcSpies.restoreTaskForRepo.mockImplementation(async () => {
      scenario.task = { ...scenario.task, archived: false };
    });
    renderSeededDetail({ repoPath: "/repo-b", slug: fixture.slug, initialTask: fixture, onBack, onNewSession });

    fireEvent.click(screen.getByRole("button", { name: "Restore task" }));

    await screen.findByRole("button", { name: "Archive task" });
    expect(screen.getByRole("button", { name: "New session" })).toBeDefined();
    expect(screen.getByText(fixture.branch)).toBeDefined();
    expect(toastSpies.toast).toHaveBeenCalledOnce();
    expect(toastSpies.toast).toHaveBeenCalledWith("Task restored", "success");
    expect(onBack).not.toHaveBeenCalled();
  });

  it("keeps post-restore sub-task controls when an older archived response completes", async () => {
    const fixture = task({ archived: true, parent_task: "" });
    const staleState = deferred<SubtaskManagerState>();
    const activeReason = "A sub-task manager is already active";
    const restoredState = state({
      task: { ...fixture, archived: false },
      can_start: false,
      disabled_reason: activeReason,
    });
    scenario.task = fixture;
    scenario.state = state({
      task: fixture,
      can_start: false,
      disabled_reason: "Archived tasks cannot start sub-tasks",
    });
    mocks.subtaskState
      .mockReset()
      .mockImplementationOnce(() => staleState.promise)
      .mockResolvedValueOnce(restoredState);
    ipcSpies.restoreTaskForRepo.mockImplementation(async () => {
      scenario.task = { ...scenario.task, archived: false };
    });
    renderSeededDetail({ slug: fixture.slug, initialTask: fixture });

    fireEvent.click(screen.getByRole("button", { name: "Restore task" }));

    await waitFor(() => expect(mocks.subtaskState).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(activeReason)).toBeDefined();
    const startButton = screen.getByRole("button", { name: "Start sub-task" }) as HTMLButtonElement;
    expect(startButton.disabled).toBe(true);
    expect(startButton.title).toBe(activeReason);

    await act(async () => {
      staleState.resolve(scenario.state);
      await staleState.promise;
    });

    expect(screen.getByText(activeReason)).toBeDefined();
    expect(screen.queryByText("Archived tasks cannot start sub-tasks")).toBeNull();
  });

  it("keeps archived state and persistent backend detail after failure", async () => {
    const fixture = task({ archived: true, parent_task: "" });
    scenario.task = fixture;
    scenario.state = state({ task: fixture });
    ipcSpies.restoreTaskForRepo.mockRejectedValue(new Error("disk full"));
    renderSeededDetail({ initialTask: fixture });

    fireEvent.click(screen.getByRole("button", { name: "Restore task" }));

    expect(await screen.findByText("Couldn't restore the task.")).toBeDefined();
    expect(screen.getByText(/disk full/)).toBeDefined();
    expect(screen.getByRole("button", { name: "Restore task" })).toBeDefined();
    expect(toastSpies.toast).not.toHaveBeenCalled();
  });

  it("guides continuation through a related task when the worktree was removed", async () => {
    const fixture = task({ archived: true, parent_task: "", has_worktree: true, worktree: "" });
    scenario.task = fixture;
    scenario.state = state({ task: fixture });
    ipcSpies.restoreTaskForRepo.mockImplementation(async () => {
      scenario.task = { ...scenario.task, archived: false };
    });
    renderSeededDetail({ initialTask: fixture });

    expect(screen.getByText("Task archived; worktree removed. Restoring keeps it available for history and related-task links, but new sessions remain disabled.")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Restore task" }));

    await screen.findByRole("button", { name: "Archive task" });
    expect(screen.queryByRole("button", { name: "New session" })).toBeNull();
    expect(screen.getByText("Worktree removed — new sessions are disabled. Create a new task, tag this one as related, and continue the work there.")).toBeDefined();
  });
});

describe("keying by slug", () => {
  it("remounts on slug change instead of keeping the previous task's rows", () => {
    streamsSilent = true;
    fakeBoard.set({ ready: false });
    const taskA = task({ slug: "a", name: "Task A", branch: "branch-a" });
    const taskB = task({ slug: "b", name: "Task B", branch: "branch-b" });
    const { rerender } = render(
      <TaskDetail
        key="task:a"
        slug="a"
        repoPath="/r"
        initialTask={taskA}
        onBack={noop}
        renderSession={() => null}
        onNewSession={noop}
        onOpenRelatedTask={noop}
        onDuplicate={noop}
        duplicating={false}
        registerNav={noop}
        appearance={DEFAULT_APPEARANCE}
        onAppearanceChange={noop}
      />,
    );
    expect(screen.getByText("Task A")).toBeDefined();

    // Simulates what App.tsx does at the render site: a fresh `key` forces a fresh mount.
    rerender(
      <TaskDetail
        key="task:b"
        slug="b"
        repoPath="/r"
        initialTask={taskB}
        onBack={noop}
        renderSession={() => null}
        onNewSession={noop}
        onOpenRelatedTask={noop}
        onDuplicate={noop}
        duplicating={false}
        registerNav={noop}
        appearance={DEFAULT_APPEARANCE}
        onAppearanceChange={noop}
      />,
    );
    expect(screen.queryByText("Task A")).toBeNull();
    expect(screen.getByText("Task B")).toBeDefined();
  });
});

describe("the side tab", () => {
  it("is where the task was left when the page opens again, and Run for a task just created", () => {
    const fixture = task();
    scenario.task = fixture;
    const first = renderSeededDetail({ initialTask: fixture });
    expect(screen.getByRole("button", { name: "Files" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    first.unmount();
    renderSeededDetail({ initialTask: fixture });
    expect(screen.getByRole("button", { name: "History" }).getAttribute("aria-pressed")).toBe("true");
    cleanup();
    lastSideTab.clear();
    renderSeededDetail({ initialTask: fixture, created: true });
    expect(screen.getByRole("button", { name: "Run" }).getAttribute("aria-pressed")).toBe("true");
  });
});

describe("authoritative task execution", () => {
  it("distinguishes accepted outputs from omissions and counts only this execution's wildcard publications", async () => {
    const fixture = task();
    scenario.task = fixture;
    mocks.getTaskExecution.mockResolvedValue(partiallyPublishedExecution());
    renderSeededDetail({ initialTask: fixture });
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    const execution = within(await screen.findByRole("article", { name: "Execution execution-a" }));
    fireEvent.click(execution.getByText("Inputs and outputs"));
    const outputs = within(execution.getByRole("list", { name: "Execution outputs" }));
    expect(outputs.getByText("resolution-options.md").closest("li")?.textContent).toContain("· accepted");
    expect(outputs.getByText("selected-fix.md").closest("li")?.textContent).toContain("· not published");
    expect(outputs.getByText("papers/*.md").closest("li")?.textContent).toContain("· 2 accepted");
    expect(outputs.getByText("notes/*.md").closest("li")?.textContent).toContain("· 0 accepted");
    expect(outputs.getByText("papers/2-a-12.md")).toBeDefined();
    expect(outputs.getByText("papers/2-b-12.md")).toBeDefined();
    expect(outputs.queryByText("notes/2-other-21.md")).toBeNull();
  });

  it("shows concurrent primary work without newer auxiliary sessions changing progress", async () => {
    const fixture = task();
    scenario.task = fixture;
    mocks.getTaskExecution.mockResolvedValue(
      executionReply([
        executionRecord(),
        executionRecord({ id: "execution-b", owner_session_id: "owner-b", lifecycle: "finishing", receipt_id: "accepted-b" }),
        executionRecord({ id: "execution-old", owner_session_id: "owner-old", lifecycle: "completed", receipt_id: "accepted-old", shutdown_confirmed: true }),
      ]),
    );
    scenario.sessions = [
      session({ id: "auxiliary-newest", created: 100, generic: true, phase: "" }),
      session({ id: "owner-b", created: 3 }),
      session({ id: "owner-a", created: 2 }),
    ];
    renderSeededDetail({ initialTask: fixture });
    fireEvent.click(screen.getByRole("button", { name: "Show list view" }));
    expect(screen.queryByRole("region", { name: "Task executions" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    expect(await screen.findByText(/2 active executions \/ 3 slots/)).toBeDefined();
    expect(within(screen.getByRole("article", { name: "Execution execution-b" })).getByText("finishing")).toBeDefined();
    expect(within(screen.getByRole("article", { name: "Execution execution-old" })).getByText("completed")).toBeDefined();
    expect(screen.getByText("Auxiliary")).toBeDefined();
    expect(screen.queryByText("superdevelop")).toBeNull();
    fireEvent.click(within(screen.getByRole("group", { name: "Task side panel" })).getByRole("button", { name: "Playbook" }));
    expect(screen.queryByRole("region", { name: "Task executions" })).toBeNull();
    expect(screen.getByText("Auxiliary")).toBeDefined();
  });

  it("grants the displayed execution owner without granting a replacement after stale ownership", async () => {
    const fixture = task();
    scenario.task = fixture;
    mocks.getTaskExecution.mockResolvedValue(executionReply([executionRecord({ ready: { revision: 3, endpoint: true, destinations: [], roles: ["result.md"] } })]));
    fakeExecution.continueReviewed.mockRejectedValue(new ExecutionConflict("owner changed"));
    renderSeededDetail({ initialTask: fixture });
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    fireEvent.click(await screen.findByRole("button", { name: "Finish step" }));
    await waitFor(() => expect(fakeExecution.continueReviewed).toHaveBeenCalledWith("/r", "a-task", "execution-a", "owner-a", 3));
    await waitFor(() => expect(within(screen.getByRole("alert")).getByText("owner changed")).toBeDefined());
    expect((screen.getByRole("button", { name: "Finish step" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("offers a reviewed step in History after its owner finishes the active turn", async () => {
    const fixture = task();
    scenario.task = fixture;
    scenario.sessions = [session({ id: "owner-a", harness: "vinculum" })];
    sessionStatuses.mockResolvedValue({ "owner-a": observation("busy") });
    const ready = { revision: 2, endpoint: false, destinations: ["worker"], roles: ["result.md"] };
    mocks.getTaskExecution.mockResolvedValue(executionReply([executionRecord({ ready })]));
    renderSeededDetail({ initialTask: fixture });
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    const entry = within(await screen.findByRole("article", { name: "Execution execution-a" }));
    const label = "Continue to Retained worker";
    await waitFor(() => expect(entry.queryByRole("button", { name: label })).toBeNull());

    await act(async () => {
      sessionStatuses.mockResolvedValue({ "owner-a": observation("idle") });
    });
    fireEvent.click(await entry.findByRole("button", { name: label }));
    expect(fakeExecution.continueReviewed).toHaveBeenCalledExactlyOnceWith("/r", "a-task", "execution-a", "owner-a", 2);
  });

  it("shows the online daemon's refusal and keeps a ready execution readable in History", async () => {
    const fixture = task();
    scenario.task = fixture;
    const retained = executionReply([executionRecord({ ready: { revision: 3, endpoint: true, destinations: [], roles: ["result.md"] } })]);
    const reason = "This execution belongs to another app configuration.";
    retained.state.engine_unavailable = reason;
    mocks.getTaskExecution.mockResolvedValue(retained);
    renderSeededDetail({ initialTask: fixture });
    fireEvent.click(screen.getByRole("button", { name: "History" }));

    expect(await screen.findByText(reason)).toBeDefined();
    const history = within(screen.getByRole("article", { name: "Execution execution-a" }));
    fireEvent.click(history.getByText("Inputs and outputs"));
    expect(history.getByText("research/2-result-10.md")).toBeDefined();
    const finish = history.getByRole("button", { name: "Finish step" });
    expect(finish).toHaveProperty("disabled", true);
    fireEvent.click(finish);
    expect(fakeExecution.continueReviewed).not.toHaveBeenCalled();
  });

  it("retains saved execution details while live authority changes and only grants completion after recovery", async () => {
    vi.useFakeTimers();
    const fixture = task();
    const ready = { revision: 3, endpoint: true, destinations: [], roles: ["result.md"] };
    const retained = executionReply([executionRecord({ ready })]);
    let live: ExecutionAvailability = { status: "offline", detail: "Daemon socket disconnected" };
    let corrupt = false;
    scenario.task = fixture;
    mocks.getTaskExecution.mockImplementation(async () => {
      if (corrupt) throw new Error("Invalid execution.json");
      return { ...retained, live };
    });
    renderSeededDetail({ initialTask: fixture });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(within(screen.getByRole("group", { name: "Task side panel" })).getByRole("button", { name: "Playbook" }));
    expect(screen.getByRole("group", { name: "Task playbook view" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    const completion = () => screen.getByRole("button", { name: /Finish step|Continuing…/ }) as HTMLButtonElement;
    const assignments = within(screen.getByRole("article", { name: "Execution execution-a" }));
    fireEvent.click(assignments.getByText("Inputs and outputs"));
    expect(assignments.getByText("research/1-request-2.md")).toBeDefined();
    expect(completion().disabled).toBe(true);
    fireEvent.click(completion());
    expect(fakeExecution.continueReviewed).not.toHaveBeenCalled();
    expect((screen.getByText("Daemon socket disconnected").closest("details") as HTMLDetailsElement).open).toBe(false);

    live = { status: "foreign_owner", detail: "Different app configuration owns this lane" };
    await act(async () => {
      fakeExecution.refresh();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(completion().disabled).toBe(true);
    fireEvent.click(completion());
    expect(fakeExecution.continueReviewed).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
    expect((screen.getByText(live.detail).closest("details") as HTMLDetailsElement).open).toBe(false);
    expect(assignments.getByText("research/2-result-10.md")).toBeDefined();

    live = { status: "available" };
    await act(async () => {
      fakeExecution.refresh();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(completion().disabled).toBe(false);
    expect(screen.queryByText("Different app configuration owns this lane")).toBeNull();
    await act(async () => {
      fireEvent.click(completion());
    });
    expect(fakeExecution.continueReviewed).toHaveBeenCalledExactlyOnceWith("/r", "a-task", "execution-a", "owner-a", 3);

    corrupt = true;
    await act(async () => {
      fakeExecution.refresh();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(within(screen.getByRole("alert")).getByText("Error: Invalid execution.json")).toBeDefined();
    expect(completion().disabled).toBe(true);
    expect(assignments.getByText("research/1-request-2.md")).toBeDefined();
    fireEvent.click(completion());
    expect(fakeExecution.continueReviewed).toHaveBeenCalledTimes(1);

    corrupt = false;
    ready.revision++;
    await act(async () => {
      fakeExecution.refresh();
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(completion().disabled).toBe(false);
  });

  it("shows queued interrupted and accepted-but-live state with exact assignments and creation failure", async () => {
    const fixture = task();
    const retained = executionReply([
      executionRecord({ lifecycle: "queued", start_requested: false }),
      executionRecord({ id: "queued-a", owner_session_id: "queued-owner-a", lifecycle: "queued", start_requested: true }),
      executionRecord({ id: "queued-b", owner_session_id: "queued-owner-b", lifecycle: "queued", start_requested: true }),
      executionRecord({ id: "uncertain", lifecycle: "interrupted", owner_session_id: "owner-uncertain", error: "Process disposition unknown" }),
      executionRecord({ id: "finishing", lifecycle: "finishing", receipt_id: "accepted", owner_session_id: "owner-finishing" }),
    ]);
    retained.state.creation = "partial";
    retained.state.creation_error = "One root could not launch";
    scenario.task = fixture;
    mocks.getTaskExecution.mockResolvedValue(retained);
    renderSeededDetail({ initialTask: fixture });
    fireEvent.click(screen.getByRole("button", { name: "History" }));
    expect(await screen.findByText("One root could not launch")).toBeDefined();
    expect(screen.getByRole("status", { name: "Queued sessions" }).textContent).toBe("2 queued");
    const queued = within(screen.getByRole("article", { name: "Execution execution-a" }));
    expect(queued.getByText("Held until explicitly started")).toBeDefined();
    fireEvent.click(queued.getByText("Inputs and outputs"));
    expect(queued.getByText("research/1-request-2.md")).toBeDefined();
    expect(queued.getByText("research/2-result-10.md")).toBeDefined();
    expect(screen.getByText("Process disposition unknown")).toBeDefined();
    expect(screen.getByText("Outputs accepted; waiting for confirmed session shutdown.")).toBeDefined();
    expect(screen.queryByRole("button", { name: /Allow this session/ })).toBeNull();
  });
});

describe("Task Detail auto approval", () => {
  it("turns every locked step automatic while on and restores the devised steps when off", async () => {
    scenario.task = { ...parentTask, engine_version: 2 };
    const retained = executionReply();
    retained.state.enabled_steps = [];
    mocks.getTaskExecution.mockResolvedValue(retained);
    await renderDetail();
    fireEvent.click(within(screen.getByRole("group", { name: "Task side panel" })).getByRole("button", { name: "Playbook" }));
    const toggle = screen.getByRole("button", { name: "Auto Approval All" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(toggle.classList.contains("ghost")).toBe(true);
    expect(toggle.classList.contains("auto-approve")).toBe(true);
    expect(toggle.classList.contains("on")).toBe(false);
    expect(screen.queryByText("Automatic")).toBeNull();

    ipcSpies.setAutoApproveAllForRepo.mockImplementation(async (_repo, _slug, enabled) => {
      mocks.getTaskExecution.mockResolvedValue({ ...retained, state: { ...retained.state, auto_approve_all: enabled } });
      fakeExecution.refresh();
      return { ...scenario.task, auto_approve_all: enabled };
    });
    fireEvent.click(toggle);
    await waitFor(() => expect(ipcSpies.setAutoApproveAllForRepo).toHaveBeenCalledWith("/repo", "parent", true));
    await waitFor(() => expect(screen.getByRole("button", { name: "Auto Approval All" }).getAttribute("aria-pressed")).toBe("true"));
    expect(screen.getByRole("button", { name: "Auto Approval All" }).classList.contains("on")).toBe(true);
    expect(screen.getByText("Automatic")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Auto Approval All" }));
    await waitFor(() => expect(ipcSpies.setAutoApproveAllForRepo).toHaveBeenCalledWith("/repo", "parent", false));
    await waitFor(() => expect(screen.getByRole("button", { name: "Auto Approval All" }).getAttribute("aria-pressed")).toBe("false"));
    expect(screen.queryByText("Automatic")).toBeNull();
  });

  it("displays the task setting until a healthy execution snapshot arrives, even before the first run", async () => {
    scenario.task = { ...parentTask, engine_version: 2, auto_approve_all: true };
    const pending = deferred<ReturnType<typeof executionReply>>();
    mocks.getTaskExecution.mockReturnValue(pending.promise);
    await renderDetail();
    const toggle = screen.getByRole("button", { name: "Auto Approval All", pressed: true });
    expect(toggle).toHaveProperty("disabled", true);
    fireEvent.click(toggle);
    expect(ipcSpies.setAutoApproveAllForRepo).not.toHaveBeenCalled();

    const ready = executionReply([]);
    ready.state.auto_approve_all = false;
    await act(async () => pending.resolve(ready));
    expect(screen.getByRole("button", { name: "Auto Approval All", pressed: false })).toHaveProperty("disabled", false);
  });

  it.each([{ history_only: true }, { engine_unavailable: "Another Alinery daemon owns this task." }])("disables Auto Approval All for an online task with %j", async (status) => {
    scenario.task = { ...parentTask, engine_version: 2, auto_approve_all: false };
    const retained = executionReply();
    mocks.getTaskExecution.mockResolvedValue({ ...retained, state: { ...retained.state, auto_approve_all: true, ...status } });
    await renderDetail();
    const toggle = await screen.findByRole("button", { name: "Auto Approval All", pressed: true });
    expect(toggle).toHaveProperty("disabled", true);
    fireEvent.click(toggle);
    expect(ipcSpies.setAutoApproveAllForRepo).not.toHaveBeenCalled();
  });

  it("keeps Auto Approval All off for an archived task", async () => {
    scenario.task = { ...parentTask, engine_version: 2, archived: true };
    await renderDetail();
    expect((screen.getByRole("button", { name: "Auto Approval All" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("Task Detail duplicate action", () => {
  it("routes both button and nav duplication through the loaded task", async () => {
    const source = task({
      name: "Archived source",
      slug: "source",
      requested_slug: "source",
      branch: "source",
      worktree: "",
      archived: true,
    });
    scenario.task = source;
    const onDuplicate = vi.fn();
    let nav: BoardNav | null = null;
    const rendered = renderSeededDetail({
      slug: source.slug,
      onDuplicate,
      duplicating: false,
      registerNav: (next: BoardNav | null) => {
        if (next) nav = next;
      },
    });
    const button = await screen.findByTitle("Duplicate task (⌘D)");

    expect(button.textContent).toContain("Duplicate Task · ⌘D");
    expect((button as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(button);
    expect(onDuplicate).toHaveBeenLastCalledWith(source);

    await navReady(() => nav);
    act(() => requireNav(nav).duplicateSelected());
    expect(onDuplicate).toHaveBeenCalledTimes(2);
    expect(onDuplicate).toHaveBeenLastCalledWith(source);

    rendered.rerender(
      <TaskDetail
        slug={source.slug}
        repoPath="/r"
        onBack={noop}
        renderSession={() => null}
        onNewSession={noop}
        onOpenRelatedTask={noop}
        onDuplicate={onDuplicate}
        duplicating
        registerNav={(next: BoardNav | null) => {
          if (next) nav = next;
        }}
        appearance={DEFAULT_APPEARANCE}
        onAppearanceChange={noop}
      />,
    );
    await waitFor(() => expect((screen.getByTitle("Duplicate task (⌘D)") as HTMLButtonElement).disabled).toBe(true));
    expect(screen.getByTitle("Duplicate task (⌘D)").textContent).toContain("Duplicating…");
  });
});

const renderedSessionSteps = (container: HTMLElement) =>
  [...container.querySelectorAll(".task-session-table tbody .session-step-cell > :first-child")].map((node) => node.textContent);

describe("session list without identifiers", () => {
  it.each([
    { agent: "idle", endpoint: true, accepted: false, label: "Needs review" },
    { agent: "idle", endpoint: false, accepted: false, label: "Needs review" },
    { agent: "idle", endpoint: true, accepted: true, label: "Finishing step…" },
    { agent: "busy", endpoint: true, accepted: false, label: "Running" },
    { agent: "idle", endpoint: null, accepted: false, label: "Needs a nudge" },
  ] as const)("shows $label in the status column without a second lifecycle badge", async ({ agent, endpoint, accepted, label }) => {
    const fixture = task();
    scenario.task = fixture;
    scenario.sessions = [session({ id: "owner-a", harness: "vinculum" })];
    const live = observation(agent);
    if (live.state && endpoint !== null) live.state.playbook = { state: "ready_to_advance" };
    sessionStatuses.mockResolvedValue({ "owner-a": live });
    const execution = executionRecord(
      accepted
        ? { lifecycle: "finishing", receipt_id: "receipt" }
        : { ready: endpoint === null ? undefined : { revision: 3, endpoint, destinations: endpoint ? [] : ["draft"], roles: ["result.md"] } },
    );
    mocks.getTaskExecution.mockResolvedValue(executionReply([execution]));
    renderSeededDetail({ initialTask: fixture });
    fireEvent.click(screen.getByRole("button", { name: "Show list view" }));
    const row = await screen.findByRole("row", { name: "Open session Retained playbook · Retained worker" });
    await waitFor(() => expect(row.querySelector(".status-col")?.textContent).toBe(label));
    expect(row.querySelector(".session-step-cell .pill")).toBeNull();
  });

  it("keeps same-step sessions independently openable and preserves archived history and resumed state", async () => {
    const fixture = task();
    const archived = session({ id: "opaque-archived", archived: true, created: 10 });
    const resumed = session({ id: "opaque-resumed", resume_of: archived.id, created: 20 });
    const newest = session({ id: "opaque-newest", created: 30 });
    scenario.task = fixture;
    scenario.sessions = [archived, resumed, newest];
    sessionStatuses.mockResolvedValue({});
    const { onOpenSession, renderSession } = sessionTabSpy();
    const { container } = renderSeededDetail({ initialTask: fixture, renderSession });
    fireEvent.click(screen.getByRole("button", { name: "Show list view" }));

    fireEvent.click(screen.getByRole("checkbox", { name: "Show archived" }));
    const history = await screen.findByRole("button", { name: "View history" });
    const table = container.querySelector(".task-session-table") as HTMLTableElement;
    expect(within(table).queryByRole("columnheader", { name: "Session" })).toBeNull();
    for (const row of [archived, resumed, newest]) {
      expect(table.textContent).not.toContain(row.id);
      expect(table.querySelector(`[title*="${row.id}"], [aria-label*="${row.id}"]`)).toBeNull();
    }
    const archivedRow = history.closest("tr") as HTMLTableRowElement;
    expect(within(archivedRow).getByText("Archived")).toBeDefined();
    expect(within(archivedRow).getByText("Resumed")).toBeDefined();
    expect(archivedRow.hasAttribute("tabindex")).toBe(false);

    const openable = within(table).getAllByRole("row", { name: "Open session superdevelop · research" });
    fireEvent.click(openable[0]);
    expect(lastAcknowledged()).toBe(newest.id);
    fireEvent.keyDown(openable[1], { key: "Enter" });
    expect(lastAcknowledged()).toBe(resumed.id);
    fireEvent.keyDown(openable[0], { key: " " });
    expect(lastAcknowledged()).toBe(newest.id);
    fireEvent.click(history);
    expect(onOpenSession).toHaveBeenLastCalledWith(
      "a-task",
      archived.id,
      archived.worktree,
      archived.phase,
      archived.harness,
      archived.model,
      archived.playbook,
      archived.generic,
      "history",
    );
  });
});

describe("attention-first session order", () => {
  it("renders an older running session above a newer settled session from one status batch", async () => {
    const fixture = task();
    const backendRows = Object.freeze([
      session({
        id: "newer-tdd",
        created: 20,
        phase: "tdd",
        semantic: { phase_completed_at: 20 },
        notification_read_at: 20,
      }),
      session({ id: "older-design", created: 10, phase: "design" }),
    ]);
    scenario.task = fixture;
    scenario.sessions = [...backendRows];
    sessionStatuses.mockResolvedValue({
      "older-design": observation("busy"),
      "newer-tdd": { ...observation("idle"), lifecycle: { state: "exited", code: 0 }, state: null },
    });
    const { container } = renderSeededDetail({ initialTask: fixture, sessionSort: PRIORITY_SESSION_SORT, onSessionSortChange: noop });
    fireEvent.click(screen.getByRole("button", { name: "Show list view" }));

    await waitFor(() => {
      expect(renderedSessionSteps(container)).toEqual([...backendRows].reverse().map((row) => `${row.playbook} · ${row.phase}`));
    });
    expect(backendRows.map((row) => row.id)).toEqual(["newer-tdd", "older-design"]);
  });

  it("marks the exact session whose accepted completion is unread", async () => {
    const fixture = task();
    const unread = session({ id: "unread-design", created: 20, phase: "design", semantic: { phase_completed_at: 100 } });
    const acknowledged = session({
      id: "read-tdd",
      created: 10,
      phase: "tdd",
      semantic: { phase_completed_at: 90 },
      notification_read_at: 90,
    });
    scenario.task = fixture;
    scenario.sessions = [unread, acknowledged];
    sessionStatuses.mockResolvedValue({
      "unread-design": {
        lifecycle: { state: "exited", code: 0 },
        state: null,
        checkpoint: { phase_completed_at: 100 },
      },
      "read-tdd": {
        lifecycle: { state: "exited", code: 0 },
        state: null,
        checkpoint: { phase_completed_at: 90 },
      },
    });

    renderSeededDetail({ initialTask: fixture });
    fireEvent.click(screen.getByRole("button", { name: "Show list view" }));

    const unreadRow = await screen.findByRole("row", { name: new RegExp(`${unread.phase}$`) });
    const acknowledgedRow = screen.getByRole("row", { name: new RegExp(`${acknowledged.phase}$`) });
    expect(within(unreadRow).getByRole("img", { name: "Unread completion" })).toBeDefined();
    expect(within(acknowledgedRow).queryByRole("img", { name: "Unread completion" })).toBeNull();
  });

  it("offers acknowledgment only for unacknowledged exits and mutes them after acknowledgment", async () => {
    const fixture = task();
    let stopped = session({ id: "stopped-generic", created: 20, generic: true, phase: "", ended_at: 100, exit_code: 143 });
    const idle = session({ id: "current-structure", created: 30, phase: "structure" });
    scenario.task = fixture;
    scenario.sessions = [idle, stopped];
    mocks.markSessionNotificationRead.mockImplementation(async (_repoPath: string, _taskSlug: string, id: string) => {
      if (id !== stopped.id) return;
      stopped = { ...stopped, exit_notification_read_at: 100 };
      scenario.sessions = [idle, stopped];
      syncBoard();
    });
    sessionStatuses.mockResolvedValue({
      "stopped-generic": {
        lifecycle: { state: "exited", code: 143 },
        state: null,
        checkpoint: {},
      },
      "current-structure": observation("idle"),
    });

    const { container } = renderSeededDetail({ initialTask: fixture });
    fireEvent.click(screen.getByRole("button", { name: "Show list view" }));

    await screen.findByRole("img", { name: "Failed: process exited with code 143" });
    const rows = container.querySelectorAll(".task-session-table tbody tr");
    // Opening the exited session would acknowledge it; open the idle one, then return to the list.
    fireEvent.click(rows[1]);
    expect(lastAcknowledged()).toBe(idle.id);
    fireEvent.click(within(screen.getByRole("group", { name: "Open files" })).getByRole("button", { name: "Sessions" }));
    const acknowledge = screen.getByRole("button", { name: "Acknowledge exited sessions" });
    const stoppedRow = screen.getByRole("img", { name: "Failed: process exited with code 143" }).closest("tr") as HTMLTableRowElement;
    expect(within(stoppedRow).getByRole("img", { name: "Failed: process exited with code 143" })).toBeDefined();

    fireEvent.click(acknowledge);

    await waitFor(() => expect(mocks.markSessionNotificationRead).toHaveBeenCalledWith("/r", "a-task", "stopped-generic"));
    await waitFor(() => expect(screen.queryByRole("button", { name: "Acknowledge exited sessions" })).toBeNull());
    expect(within(stoppedRow).queryByRole("img", { name: /Failed/ })).toBeNull();
    expect(stoppedRow.querySelector(".status-col")?.textContent).toBe("Exited");
  });
});

describe("session time columns and sorting", () => {
  it("sorts Started newest-first then oldest-first, keeps missing last, and restores Priority", async () => {
    const fixture = task();
    const backendRows = Object.freeze([
      session({ id: "missing", phase: "clarify", created: 30, started_at: null }),
      session({ id: "older", phase: "design", created: 20, started_at: 100 }),
      session({ id: "newer", phase: "build", created: 10, started_at: 200 }),
    ]);
    scenario.task = fixture;
    scenario.sessions = [...backendRows];
    sessionStatuses.mockResolvedValue({});
    const { container } = renderSeededDetail({ initialTask: fixture });
    fireEvent.click(screen.getByRole("button", { name: "Show list view" }));
    await waitFor(() => expect(renderedSessionSteps(container)).toEqual(["superdevelop · build", "superdevelop · design", "superdevelop · clarify"]));
    const updated = screen.getByText(/^Updated/, { selector: ".session-sort-header" });
    expect(updated.closest("th")?.getAttribute("aria-sort")).toBe("descending");
    expect(updated.textContent?.trim()).toBe("Updated ↓");

    const started = screen.getByText("Started", { selector: ".session-sort-header" });
    fireEvent.click(started);
    await waitFor(() => expect(started.closest("th")?.getAttribute("aria-sort")).toBe("descending"));
    expect(renderedSessionSteps(container)).toEqual(["superdevelop · build", "superdevelop · design", "superdevelop · clarify"]);
    expect(started.textContent?.trim()).toBe("Started ↓");
    expect(container.querySelectorAll(".task-session-table tbody tr")[0].querySelector('[title^="Started "]')).not.toBeNull();

    fireEvent.click(started);
    await waitFor(() => expect(renderedSessionSteps(container)).toEqual(["superdevelop · design", "superdevelop · build", "superdevelop · clarify"]));
    expect(started.closest("th")?.getAttribute("aria-sort")).toBe("ascending");
    expect(started.textContent?.trim()).toBe("Started ↑");

    const priority = screen.getByRole("button", { name: "Priority" });
    fireEvent.click(priority);
    await waitFor(() => expect(renderedSessionSteps(container)).toEqual(["superdevelop · clarify", "superdevelop · design", "superdevelop · build"]));
    expect(priority.getAttribute("aria-pressed")).toBe("true");
    expect(started.closest("th")?.getAttribute("aria-sort")).toBeNull();
    expect(started.textContent?.trim()).toBe("Started");
  });

  it("keeps Updated active while a metadata poll moves a row", async () => {
    vi.useFakeTimers();
    const fixture = task();
    let rows = [session({ id: "a", phase: "design", created: 20, status_changed_at: 100 }), session({ id: "b", phase: "build", created: 10, status_changed_at: 200 })];
    scenario.task = fixture;
    scenario.sessions = rows;
    sessionStatuses.mockResolvedValue({});
    const { container } = renderSeededDetail({ initialTask: fixture });
    fireEvent.click(screen.getByRole("button", { name: "Show list view" }));
    await vi.waitFor(() => expect(renderedSessionSteps(container)).toEqual(["superdevelop · build", "superdevelop · design"]));
    const updated = screen.getByText(/^Updated/, { selector: ".session-sort-header" });
    expect(updated.closest("th")?.getAttribute("aria-sort")).toBe("descending");
    expect(updated.textContent?.trim()).toBe("Updated ↓");
    expect(screen.getByRole("button", { name: "Priority" }).getAttribute("aria-pressed")).toBe("false");

    rows = [{ ...rows[0], status_changed_at: 300 }, rows[1]];
    scenario.sessions = rows;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    await vi.waitFor(() => expect(renderedSessionSteps(container)).toEqual(["superdevelop · design", "superdevelop · build"]));
    expect(updated.closest("th")?.getAttribute("aria-sort")).toBe("descending");
    expect(screen.getByRole("button", { name: "Priority" }).getAttribute("aria-pressed")).toBe("false");

    fireEvent.click(updated);
    expect(renderedSessionSteps(container)).toEqual(["superdevelop · build", "superdevelop · design"]);
    expect(updated.closest("th")?.getAttribute("aria-sort")).toBe("ascending");
    expect(updated.textContent?.trim()).toBe("Updated ↑");
  });

  it("accepts StaleSource failure-class transitions without leaving Updated sort", async () => {
    vi.useFakeTimers();
    const fixture = task();
    const rows = [session({ id: "target", phase: "design", created: 10, status_changed_at: 100 }), session({ id: "other", phase: "build", created: 20, status_changed_at: 200 })];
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
    scenario.task = fixture;
    scenario.sessions = rows;
    sessionStatuses.mockResolvedValue({ target: targetObservation });

    const { container } = renderSeededDetail({ initialTask: fixture });
    fireEvent.click(screen.getByRole("button", { name: "Show list view" }));
    await vi.waitFor(() => expect(renderedSessionSteps(container)).toEqual(["superdevelop · build", "superdevelop · design"]));
    await vi.waitFor(() => expect(screen.getByText("Stale")).toBeDefined());

    targetObservation = failedObservation("boom");
    sessionStatuses.mockResolvedValue({ target: targetObservation });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    await vi.waitFor(() => expect(screen.getByText("Failed")).toBeDefined());
    expect(renderedSessionSteps(container)).toEqual(["superdevelop · build", "superdevelop · design"]);
    const updated = screen.getByText(/^Updated/, { selector: ".session-sort-header" });
    expect(updated.closest("th")?.getAttribute("aria-sort")).toBe("descending");
    expect(screen.getByRole("button", { name: "Priority" }).getAttribute("aria-pressed")).toBe("false");

    targetObservation = failedObservation("StaleSource");
    sessionStatuses.mockResolvedValue({ target: targetObservation });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    await vi.waitFor(() => expect(screen.getByText("Stale")).toBeDefined());
    expect(screen.queryByText("Failed")).toBeNull();
    expect(renderedSessionSteps(container)).toEqual(["superdevelop · build", "superdevelop · design"]);
    expect(updated.closest("th")?.getAttribute("aria-sort")).toBe("descending");
    expect(screen.getByRole("button", { name: "Priority" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("sorts session-backed managers while keeping managerless task history last", async () => {
    scenario.relatedTasks = [
      {
        ...parentTask,
        name: "History child",
        slug: "history-child",
        parent_task: "parent",
        archived: true,
        subtask_outcome: "finished",
      },
    ];
    const currentManager = { ...manager, started_at: 200, status_changed_at: 200 };
    scenario.state = state({ manager_session: currentManager });
    scenario.sessions = [session({ id: "ordinary", started_at: 100, status_changed_at: 100 }), currentManager];
    await renderDetail();
    fireEvent.click(screen.getByText("Started", { selector: ".session-sort-header" }));

    await waitFor(() => expect(document.querySelectorAll(".task-session-table tbody tr")).toHaveLength(3));
    const rows = [...document.querySelectorAll(".task-session-table tbody tr")];
    expect(rows[0].textContent).toContain("Sub-task setup");
    expect(rows[1].textContent).toContain("superdevelop · research");
    expect(rows[2].textContent).toContain("History child");
  });
});

describe("the empty-sessions state", () => {
  it("never renders before the sessions stream has a snapshot, and appears once it does", async () => {
    const fixture = task();
    scenario.task = fixture;
    sessionStatuses.mockResolvedValue({});

    scenario.sessions = null as never; // the stream has no snapshot yet
    renderSeededDetail({ initialTask: fixture });
    // Do not show an empty graph before the first snapshot.
    expect(screen.queryByText("No sessions yet.")).toBeNull();

    scenario.sessions = [];
    act(() => syncBoard());
    await waitFor(() => expect(screen.getByText("No sessions yet.")).toBeDefined());
  });
});

describe("main pane file tabs", () => {
  it("opens artifacts as tabs beside Sessions, each with its own mode and review state", async () => {
    const owned = (label: string): ArtifactTreeNode => ({ id: `node-${label}`, kind: "owned", label, owner_task_slug: "parent", source: "owned", children: [] });
    const item = (name: string) => ({ name, modified_at_ms: null, playbook_step: "research", session_id: "s1", handoffs: [], attachment: false });
    fakeArtifacts.set("parent", {
      items: [item("a.md"), item("b.md")] as never,
      tree: [owned("a.md"), owned("b.md")],
      pending: [{ artifact: "b.md", review: "01-review.md" }] as never,
    });
    fakeArtifacts.readArtifact.mockImplementation(async (_repo: string, _slug: string, name: string) => `# Heading ${name}`);
    await renderDetail();
    const files = within(document.querySelector("aside.artifactpane") as HTMLElement);
    const tabs = within(screen.getByRole("group", { name: "Open files" }));

    // A double click keeps the tab; the second click of one carries detail 2.
    fireEvent.click(await files.findByRole("button", { name: /^a\.md/ }), { detail: 2 });
    expect(await screen.findByRole("heading", { name: "Heading a.md" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Raw" }));
    expect(screen.queryByText("Sent, not revised yet")).toBeNull();

    fireEvent.click(files.getByRole("button", { name: /^b\.md/ }));
    expect(await screen.findByRole("heading", { name: "Heading b.md" })).toBeDefined();
    expect(screen.getByTitle("01-review.md sent. The artifact has not changed yet.").textContent).toBe("Sent, not revised yet");

    fireEvent.click(tabs.getByRole("button", { name: "a.md" }));
    expect(await screen.findByText("# Heading a.md")).toBeDefined();
    expect(screen.queryByText("Sent, not revised yet")).toBeNull();

    // Closing the active first tab falls back to Sessions; the sessions pane shows again.
    fireEvent.click(tabs.getByRole("button", { name: "Close a.md" }));
    expect(tabs.getByRole("button", { name: "Sessions" }).getAttribute("aria-pressed")).toBe("true");
    expect(tabs.queryByRole("button", { name: "a.md" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Sessions" })).toBeDefined();
    fireEvent.click(tabs.getByRole("button", { name: "Close b.md" }));
    expect(tabs.queryByRole("button", { name: "b.md" })).toBeNull();
  });
  it("lands on the file it was opened for, once, and stays on Sessions when that file is gone", async () => {
    const file = (name: string) => ({ name, modified_at_ms: 1, playbook_step: "research", session_id: "s1", handoffs: [], attachment: false });
    const rows = {
      items: [file("a.md"), file("b.md")] as never,
      tree: ["a.md", "b.md"].map((label) => ({ id: `node-${label}`, kind: "owned", label, owner_task_slug: "parent", source: "owned", children: [] })) as never,
    };
    fakeArtifacts.set("parent", rows);
    fakeArtifacts.readArtifact.mockImplementation(async (_repo: string, _slug: string, name: string) => `# Heading ${name}`);
    await renderDetail("parent", "graph", "b.md");
    expect(await screen.findByRole("heading", { name: "Heading b.md" })).toBeDefined();
    const tabs = within(screen.getByRole("group", { name: "Open files" }));
    fireEvent.click(tabs.getByRole("button", { name: "Close b.md" }));
    act(() => fakeArtifacts.set("parent", { ...rows, items: [file("a.md"), { ...file("b.md"), modified_at_ms: 2 }] as never }));
    expect(tabs.queryByRole("button", { name: "b.md" })).toBeNull();
    cleanup();
    await renderDetail("parent", "graph", "gone.md");
    expect(
      within(screen.getByRole("group", { name: "Open files" }))
        .getByRole("button", { name: "Sessions" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });
  it("opens a first file beside Sessions when the reader has not chosen one pane", async () => {
    vi.mocked(localStorage.getItem).mockImplementation(() => null);
    fakeArtifacts.set("parent", {
      items: [{ name: "a.md", modified_at_ms: null, playbook_step: "research", session_id: "s1", handoffs: [], attachment: false }] as never,
      tree: [{ id: "node-a.md", kind: "owned", label: "a.md", owner_task_slug: "parent", source: "owned", children: [] }],
    });
    fakeArtifacts.readArtifact.mockImplementation(async (_repo: string, _slug: string, name: string) => `# Heading ${name}`);
    await renderDetail();
    fireEvent.click(await within(document.querySelector("aside.artifactpane") as HTMLElement).findByRole("button", { name: /^a\.md/ }), { detail: 2 });
    expect(await screen.findByRole("heading", { name: "Heading a.md" })).toBeDefined();
    expect((document.querySelector(".task-sessions-tab") as HTMLElement).hidden).toBe(false);
    expect(document.querySelector(".detailmain.two-pane")).not.toBeNull();
  });

  it("with two panes, shows Sessions beside the open file, on either side, in any sessions view", async () => {
    const owned = (label: string): ArtifactTreeNode => ({ id: `node-${label}`, kind: "owned", label, owner_task_slug: "parent", source: "owned", children: [] });
    fakeArtifacts.set("parent", {
      items: [{ name: "a.md", modified_at_ms: null, playbook_step: "research", session_id: "s1", handoffs: [], attachment: false }] as never,
      tree: [owned("a.md")],
    });
    fakeArtifacts.readArtifact.mockImplementation(async (_repo: string, _slug: string, name: string) => `# Heading ${name}`);
    await renderDetail();
    const files = within(document.querySelector("aside.artifactpane") as HTMLElement);
    const sessionsTab = document.querySelector(".task-sessions-tab") as HTMLElement;
    const main = document.querySelector(".detailmain") as HTMLElement;

    // One pane: an open file takes the pane, and Sessions is a tab to go back to.
    fireEvent.click(await files.findByRole("button", { name: /^a\.md/ }), { detail: 2 });
    expect(await screen.findByRole("heading", { name: "Heading a.md" })).toBeDefined();
    expect(sessionsTab.hidden).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Two panes" }));
    expect(sessionsTab.hidden).toBe(false);
    expect(main.classList.contains("two-pane")).toBe(true);
    expect(document.querySelector(".detailmain.two-pane > .task-artifact-view")).not.toBeNull();
    // The files strip has no Sessions tab to fall back to; Sessions has its own strip.
    expect(within(screen.getByRole("group", { name: "Open files" })).queryByRole("button", { name: "Sessions" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Move Sessions to the other side" }));
    expect(main.classList.contains("sessions-right")).toBe(true);

    // Rollout is only a way to read the sessions pane: it does not change the panes.
    fireEvent.click(screen.getByRole("button", { name: "Show rollout view" }));
    expect(screen.getByRole("button", { name: "Show rollout view" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Show graph view" }).getAttribute("aria-pressed")).toBe("false");
    expect(sessionsTab.hidden).toBe(false);

    // Closing the last file gives Sessions the whole pane again.
    fireEvent.click(within(screen.getByRole("group", { name: "Open files" })).getByRole("button", { name: "Close a.md" }));
    expect(main.classList.contains("two-pane")).toBe(false);
    // The choices are stored: put them back for the tests after this one.
    fireEvent.click(screen.getByRole("button", { name: "Two panes" }));
    fireEvent.click(screen.getByRole("button", { name: "Show graph view" }));
  });
  it("a single click opens a temporary tab the next one replaces, and clicking it in the strip keeps it", async () => {
    const owned = (label: string): ArtifactTreeNode => ({ id: `node-${label}`, kind: "owned", label, owner_task_slug: "parent", source: "owned", children: [] });
    const item = (name: string) => ({ name, modified_at_ms: null, playbook_step: "research", session_id: "s1", handoffs: [], attachment: false });
    fakeArtifacts.set("parent", { items: [item("a.md"), item("b.md"), item("c.md")] as never, tree: [owned("a.md"), owned("b.md"), owned("c.md")] });
    fakeArtifacts.readArtifact.mockImplementation(async (_repo: string, _slug: string, name: string) => `# Heading ${name}`);
    await renderDetail();
    const files = within(document.querySelector("aside.artifactpane") as HTMLElement);
    const tabs = within(screen.getByRole("group", { name: "Open files" }));
    const tab = (name: string) => tabs.queryByRole("button", { name });

    fireEvent.click(await files.findByRole("button", { name: /^a\.md/ }), { detail: 1 });
    expect(tab("a.md")?.closest(".task-main-tab")?.classList.contains("temp")).toBe(true);
    fireEvent.click(files.getByRole("button", { name: /^b\.md/ }), { detail: 1 });
    expect(await screen.findByRole("heading", { name: "Heading b.md" })).toBeDefined();
    expect(tab("a.md")).toBeNull();

    fireEvent.click(tab("b.md") as HTMLElement);
    expect(tab("b.md")?.closest(".task-main-tab")?.classList.contains("temp")).toBe(false);
    fireEvent.click(files.getByRole("button", { name: /^c\.md/ }), { detail: 1 });
    expect(tab("b.md")).toBeDefined();
    expect(tab("c.md")?.closest(".task-main-tab")?.classList.contains("temp")).toBe(true);
  });
});

describe("git tab", () => {
  it("lists the branch's commits and opens one as a diff tab without reading it as an artifact", async () => {
    scenario.sessions = [session({ id: "owner-a", phase: "worker", harness: "vinculum" })];
    mocks.getTaskExecution.mockResolvedValue(executionReply());
    mocks.worktreeLog.mockResolvedValue({
      commits: [{ oid: "b".repeat(40), subject: "Fix src/a.ts", author: "t", time_ms: 0 }],
      base: "main",
      truncated: false,
      staged: 0,
      uncommitted: 0,
    });
    mocks.worktreeDiff.mockResolvedValue({ patch: "diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new\n", truncated: false });
    await renderDetail();
    fireEvent.click(within(screen.getByRole("group", { name: "Task side panel" })).getByRole("button", { name: "Git" }));
    fireEvent.click(await screen.findByRole("button", { name: /Fix src\/a\.ts/ }), { detail: 2 });

    const tabs = within(screen.getByRole("group", { name: "Open files" }));
    // The tab names the commit, not the tail of a path in its subject.
    expect(tabs.getByRole("button", { name: "bbbbbbb Fix src/a.ts" }).getAttribute("aria-pressed")).toBe("true");
    expect(await screen.findByRole("region", { name: "src/a.ts" })).toBeDefined();
    expect(screen.getByRole("button", { name: /Session Navigator/ })).toBeDefined();
    expect(mocks.worktreeDiff).toHaveBeenCalledWith("/repo", "parent", { kind: "commit", oid: "b".repeat(40) });
    expect(fakeArtifacts.readArtifact).not.toHaveBeenCalledWith("/repo", "parent", "bbbbbbb Fix src/a.ts");
  });
});

describe("repository files", () => {
  it("lists the worktree under the artifacts and opens files as tabs: markdown previews, code shows as text", async () => {
    scenario.sessions = [session({ id: "owner-a", phase: "worker", harness: "vinculum" })];
    const run = executionReply();
    if (!run.state.occurrences) throw new Error("Missing fixture input");
    run.state.occurrences["input-a"].relative_path = "README.md";
    mocks.getTaskExecution.mockResolvedValue(run);
    mocks.listWorktreeFiles.mockResolvedValueOnce({ paths: ["README.md", "src/main.ts"], truncated: false });
    fakeArtifacts.worktreeTexts = { "README.md": "# Read me", "src/main.ts": "export const x = 1;" };
    vi.mocked(localStorage.getItem).mockImplementation((key) => (key === "alinery.sessionNavigatorExpanded" ? "true" : key === "alinery.taskTwoPane" ? "0" : null));
    await renderDetail();
    const repo = within(await screen.findByRole("region", { name: "Repository files" }));
    expect(mocks.listWorktreeFiles).toHaveBeenCalledWith("/repo", "parent");

    fireEvent.click(await repo.findByRole("button", { name: "README.md" }), { detail: 2 });
    expect(await screen.findByRole("heading", { name: "Read me" })).toBeDefined();
    const navigator = within(screen.getByRole("region", { name: "Session lineage" }));
    expect(navigator.getByTitle("README.md").getAttribute("aria-current")).toBe("page");
    const consumers = navigator.getByRole("heading", { name: "Used by" }).parentElement;
    expect(consumers?.querySelector("button")).toBeNull();
    expect(fakeArtifacts.readWorktree).toHaveBeenCalledWith("/repo", "parent", "README.md");
    expect(fakeArtifacts.readArtifact).not.toHaveBeenCalledWith("/repo", "parent", "README.md");

    fireEvent.click(repo.getByText("src/"));
    fireEvent.click(await repo.findByRole("button", { name: "main.ts" }));
    expect((await screen.findByText("const")).className).toBe("hljs-keyword");
    expect(document.querySelector(".codeview-code")?.textContent).toBe("export const x = 1;");
    expect(screen.getByRole("button", { name: /Session Navigator/ })).toBeDefined();
    expect(screen.queryByRole("button", { name: "Preview" })).toBeNull();

    const tabs = within(screen.getByRole("group", { name: "Open files" }));
    expect(tabs.getByRole("button", { name: "README.md" })).toBeDefined();
    expect(tabs.getByRole("button", { name: "main.ts" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("collapses every open folder at once", async () => {
    mocks.listWorktreeFiles.mockResolvedValueOnce({ paths: ["src/lib/a.ts", "src/main.ts"], truncated: false });
    await renderDetail();
    const repo = within(await screen.findByRole("region", { name: "Repository files" }));
    fireEvent.click(await repo.findByText("src/"));
    fireEvent.click(await repo.findByText("lib/"));
    expect(await repo.findByRole("button", { name: "a.ts" })).toBeDefined();
    fireEvent.click(repo.getByRole("button", { name: "Collapse all folders" }));
    expect(repo.queryByRole("button", { name: "main.ts" })).toBeNull();
    fireEvent.click(repo.getByText("src/"));
    expect(await repo.findByRole("button", { name: "main.ts" })).toBeDefined();
    expect(repo.queryByRole("button", { name: "a.ts" })).toBeNull();
  });

  it("comments on a worktree markdown file under its repo: target, and not on code", async () => {
    mocks.listWorktreeFiles.mockResolvedValueOnce({ paths: ["docs/plan.md", "main.ts"], truncated: false });
    fakeArtifacts.worktreeTexts = { "docs/plan.md": "# Plan\n\nShip it.\n", "main.ts": "export {};" };
    fakeArtifacts.set("parent", { pending: [{ artifact: "repo:docs/plan.md", review: "repo:docs/plan.review-001.md" }] as never });
    await renderDetail();
    const repo = within(await screen.findByRole("region", { name: "Repository files" }));
    fireEvent.click(await repo.findByText("docs/"));
    fireEvent.click(await repo.findByRole("button", { name: "plan.md" }));
    expect(await screen.findByTitle("repo:docs/plan.review-001.md sent. The artifact has not changed yet.")).toBeDefined();
    fireEvent.keyDown(await screen.findByText("Ship it."), { key: "Enter" });
    fireEvent.change(await screen.findByPlaceholderText("Add a comment for the next phase..."), { target: { value: "Which release?" } });
    fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
    await waitFor(() => expect(fakeArtifacts.addComment).toHaveBeenCalledWith(expect.objectContaining({ artifact: "repo:docs/plan.md", body: "Which release?" })));
    // The tree row says the file has a comment not sent yet.
    expect(await repo.findByLabelText("1 unsent comment")).toBeDefined();

    fireEvent.click(repo.getByRole("button", { name: "main.ts" }));
    fireEvent.click(await screen.findByText("export"));
    expect(screen.queryByPlaceholderText("Add a comment for the next phase...")).toBeNull();
  });

  it("names the size of a file it won't show", async () => {
    mocks.listWorktreeFiles.mockResolvedValueOnce({ paths: ["big.log"], truncated: false });
    const { FileNotShown } = await import("../sync/artifacts");
    fakeArtifacts.readWorktree.mockRejectedValueOnce(new FileNotShown("Too large to show (3.0 MB)."));
    await renderDetail();
    fireEvent.click(await within(await screen.findByRole("region", { name: "Repository files" })).findByRole("button", { name: "big.log" }));
    expect(await screen.findByText("Too large to show (3.0 MB).")).toBeDefined();
    expect(screen.queryByText("Couldn't show the file.")).toBeNull();
  });

  it("previews a PDF or office file from the worktree instead of reading it as text", async () => {
    mocks.listWorktreeFiles.mockResolvedValueOnce({ paths: ["deck.pptx"], truncated: false });
    await renderDetail();
    fireEvent.click(await within(await screen.findByRole("region", { name: "Repository files" })).findByRole("button", { name: "deck.pptx" }));
    expect((await screen.findByTestId("file-view")).textContent).toBe("deck.pptx worktreeFile:deck.pptx");
    expect(fakeArtifacts.readWorktree).not.toHaveBeenCalledWith("/repo", "parent", "deck.pptx");
  });

  it("comments on a worktree PDF's pages under its repo: target, and not on another previewed file", async () => {
    mocks.listWorktreeFiles.mockResolvedValueOnce({ paths: ["deck.pptx", "paper.pdf"], truncated: false });
    await renderDetail();
    const repo = within(await screen.findByRole("region", { name: "Repository files" }));
    fireEvent.click(await repo.findByRole("button", { name: "paper.pdf" }));
    fireEvent.click(await screen.findByRole("button", { name: "Comment on page 2 (0)" }));
    fireEvent.change(await screen.findByPlaceholderText("Add a comment for the next phase..."), { target: { value: "Cite this." } });
    fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
    await waitFor(() => expect(fakeArtifacts.addComment).toHaveBeenCalledWith(expect.objectContaining({ artifact: "repo:paper.pdf", anchorId: "page:2", body: "Cite this." })));
    expect(await screen.findByRole("button", { name: "Comment on page 2 (1)" })).toBeDefined();
    // A drawn page has no raw form to switch to.
    expect(screen.queryByRole("button", { name: "Raw" })).toBeNull();

    fireEvent.click(repo.getByRole("button", { name: "deck.pptx" }));
    await waitFor(() => expect(screen.getByTestId("file-view").textContent).toBe("deck.pptx worktreeFile:deck.pptx"));
    expect(screen.queryByRole("button", { name: /Comment on page/ })).toBeNull();
  });

  it("filters the tree by name", async () => {
    mocks.listWorktreeFiles.mockResolvedValueOnce({ paths: ["docs/guide.md", "src/main.ts"], truncated: false });
    await renderDetail();
    const repo = within(await screen.findByRole("region", { name: "Repository files" }));
    await repo.findByText("docs/");
    fireEvent.change(repo.getByRole("searchbox", { name: "Filter repository files" }), { target: { value: "guide" } });
    expect(repo.getByRole("button", { name: "docs/guide.md" })).toBeDefined();
    expect(repo.queryByText("src/")).toBeNull();
  });
});

describe("artifact preview images", () => {
  it("resolves a nested snapshot artifact's relative image through the snapshot's attachment node", async () => {
    const node = (id: string, kind: ArtifactTreeNode["kind"], label: string, children: ArtifactTreeNode[] = []): ArtifactTreeNode => ({
      id,
      kind,
      label,
      owner_task_slug: "child",
      source: "snapshot",
      children,
    });
    fakeArtifacts.set("parent", {
      tree: [
        node("snapshot", "subtask_folder", "child", [
          node("snapshot-attachments", "subtask_folder", "Attachments", [node("snapshot-shot", "attachment", "shot.png")]),
          node("snapshot-research", "subtask_folder", "research", [node("snapshot-findings", "referenced", "findings.md")]),
        ]),
      ],
    });
    fakeArtifacts.nodeTexts["snapshot-findings"] = "![shot](../attachments/shot.png)";
    await renderDetail();

    fireEvent.click(await screen.findByRole("button", { name: /findings\.md/ }));

    await waitFor(() => expect(fakeArtifacts.readBytes).toHaveBeenCalledWith("/repo", "parent", "snapshot-shot"));
    expect(fakeArtifacts.readNode).toHaveBeenCalledWith("/repo", "parent", "snapshot-findings");
  });
});

it("starts Sessions narrower in a window that could not also give an open document its room", () => {
  // 560px beside a 360px file list leaves a document 760px only from a 1680px window up.
  expect(defaultSessionsWidth(1920, 360)).toBe(560);
  expect(defaultSessionsWidth(1680, 360)).toBe(560);
  expect(defaultSessionsWidth(1600, 360)).toBe(480);
  expect(defaultSessionsWidth(1440, 360)).toBe(320);
  // Never under the floor the divider itself holds.
  expect(defaultSessionsWidth(900, 360)).toBe(320);
});
