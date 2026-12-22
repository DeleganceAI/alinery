// The Chat tab and ⌘2 both call switchTop("chat"). Chat stays mounted, so that path has to close a task opened beside the thread.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APPEARANCE } from "./appearance";
import { daemonTransport } from "./daemon/transport";
import { fakeChat } from "./test/chatHooks";
import { mockIpc } from "./test/mockIpc";
import { sessionDaemon } from "./test/sessionDaemon";
import type { AppConfig, ChatThread, SessionMeta, TargetedCreateResult } from "./types";

vi.mock("./daemon/transport", () => ({ daemonTransport: vi.fn() }));
let daemon = sessionDaemon();

const appConfig: AppConfig = {
  active_repo: "/repo",
  known_repos: ["/repo"],
  local_onboarded: true,
  appearance: DEFAULT_APPEARANCE,
};

const BESIDE_TASK = {
  messages: [
    { id: "u", role: "user", content: [{ type: "text", text: "keep this thread" }] },
    {
      id: "a1",
      role: "assistant",
      content: [{ type: "toolCall", id: "c1", name: "mcp__alinery__alinery_create_task", arguments: { repo: "/repo", name: "Beside pane" } }],
    },
    {
      id: "r1",
      role: "toolResult",
      toolName: "mcp__alinery__alinery_create_task",
      toolCallId: "c1",
      content: [{ type: "text", text: '{"slug":"beside-pane"}' }],
    },
  ],
};

const PROPOSED_TASK = {
  messages: [
    {
      id: "proposal",
      role: "assistant",
      content: [
        {
          type: "toolCall",
          id: "offer",
          name: "alinery_propose_task",
          arguments: { name: "Proposed task", description: "Build it.", playbook: { scope: "bundled", key: "superdevelop" } },
        },
      ],
    },
    { id: "reply", role: "toolResult", toolName: "alinery_propose_task", toolCallId: "offer", content: [{ type: "text", text: "Shown to the user" }] },
  ],
};

const mocks = vi.hoisted(() => ({
  readAppConfig: vi.fn(),
  markSessionNotificationRead: vi.fn(async () => {}),
  listChatRepos: vi.fn(async () => ["/repo"]),
  liveDrawerShellsNow: vi.fn(async () => []),
}));

vi.mock("./sync/chat", async (actual) => ({
  ...(await import("./test/chatHooks")).chatHooks(await actual()),
  liveDrawerShellsNow: mocks.liveDrawerShellsNow,
}));
vi.mock("./sync/sessions", async (actual) => ({
  ...(await actual<typeof import("./sync/sessions")>()),
  markSessionNotificationRead: mocks.markSessionNotificationRead,
}));
vi.mock("./sync/board", async (actual) => (await import("./test/boardHooks")).boardHooks(await actual()));
vi.mock("./sync/execution", async (importOriginal) => ({ ...(await importOriginal<typeof import("./sync/execution")>()), useCheckInHits: () => {} }));
vi.mock("./ipc", () =>
  mockIpc({
    getVersion: async () => "0.19.1",
    getName: async () => "Alinery",
    readAppConfig: mocks.readAppConfig,
    listChatRepos: mocks.listChatRepos,
    setDockBadgeCount: async () => {},
    getCurrentWindow: (() => ({ onCloseRequested: async () => () => {}, destroy: vi.fn() })) as never,
    getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }) as never,
  }),
);
vi.mock("./telemetry-consent", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./telemetry-consent")>();
  return { ...actual, shouldAskTelemetryConsent: () => false };
});
vi.mock("./useDaemonStatus", () => ({
  useDaemonStatus: () => ({ reachable: true, repo_busy: false, conflict: null, refresh: () => {}, host_guard_warning: false }),
}));
vi.mock("./useMcpStatus", () => ({ useMcpStatus: () => ({ binary_path: "", host_args: [] }) }));
vi.mock("./WindowChrome", () => ({ ResizeHandles: () => null, WindowControls: () => null, useWindowFullscreen: () => false }));
vi.mock("./TerminalDrawer", () => ({ DRAWER_DEFAULT_WIDTH: 400, clampDrawerWidth: (value: number) => value, TerminalDrawer: () => null }));
vi.mock("./TeamCommentsNotice", () => ({ TeamCommentsNotice: () => null }));
vi.mock("./DaemonConflictBanner", () => ({ DaemonConflictBanner: () => null, RepoBusyBanner: () => null, HostGuardWarning: () => null }));
vi.mock("./HotkeyBar", () => ({ HotkeyBar: () => null }));
vi.mock("./views/Grid", () => ({ Grid: () => null }));
vi.mock("./views/HomeView", () => ({ HomeView: () => null }));
vi.mock("./views/TaskList", () => ({ TaskList: () => <div data-testid="task-list" /> }));
vi.mock("./views/TaskDetail", () => ({
  TaskDetail: ({ slug, pane, onBack }: { slug: string; pane?: unknown; onBack: () => void }) => (
    <div data-testid="beside-task" data-pane={pane ? "yes" : "no"}>
      <span>{slug}</span>
      <button type="button" onClick={onBack}>
        Back from task
      </button>
    </div>
  ),
}));

vi.mock("./views/SessionView", () => ({
  SessionView: ({ onBack }: { onBack: () => void }) => (
    <button type="button" onClick={onBack}>
      Back from session
    </button>
  ),
}));
vi.mock("./views/CreateTaskPage", () => ({
  CreateTaskPage: ({ initialPreset, initialPlaybook, onCancel, onCreated }: Parameters<typeof import("./views/CreateTaskPage").CreateTaskPage>[0]) => {
    const result: TargetedCreateResult = {
      repoPath: "/repo",
      task: {
        name: initialPreset?.name ?? "New task",
        slug: "proposed-task",
        branch: "proposed-task",
        worktree: "/repo",
        has_worktree: true,
        created: 1,
        archived: false,
        pr_url: "",
        linear_id: "",
        github_issue: "",
        playbook: "superdevelop",
        auto_advance: [],
        draft: false,
      },
      sessions: [meta("created-session")],
      executions: [],
      creation: "ready",
      start: "started",
      errors: [],
      attachment_errors: [],
    };
    return (
      <section aria-label="Task editor">
        <span>{initialPreset?.name}</span>
        <span>{initialPreset?.description}</span>
        <span>{initialPlaybook?.key}</span>
        <button type="button" onClick={onCancel}>
          Cancel editor
        </button>
        <button type="button" onClick={() => void onCreated(result)}>
          Finish task creation
        </button>
        <button type="button" onClick={() => void onCreated({ ...result, selectedSessionId: "created-session" })}>
          Finish and open session
        </button>
      </section>
    );
  },
}));

function meta(id: string): SessionMeta {
  return {
    id,
    worktree: "/repo",
    created: 1,
    archived: false,
    phase: "",
    harness: "vinculum",
    model: "",
    playbook: "",
    generic: true,
    harness_resume_token: "tok",
    ended_at: 2,
  };
}

function thread(id: string): ChatThread {
  return { repo_path: "/repo", session: meta(id), name: null, branch_label: "main", checkout: true };
}

const threadRow = (id: string) => new RegExp(`^Chat ${id}(,|$)`);
const chatTab = () => document.querySelector('button[data-tab="chat"]') as HTMLButtonElement;
const tasksTab = () => document.querySelector('button[data-tab="list"]') as HTMLButtonElement;
const pressChatShortcut = () => fireEvent.keyDown(document.body, { key: "2", metaKey: true });

function expectPaneOpen() {
  const root = screen.getByTestId("chat-view");
  expect(root.dataset.task).toBe("on");
  expect(root.dataset.rail).toBe("closed");
  expect(screen.queryByTestId("chat-rail")).toBeNull();
  expect(screen.getByRole("region", { name: "Task" })).toBeTruthy();
  expect(within(screen.getByTestId("beside-task")).getByText("beside-pane")).toBeTruthy();
  expect(screen.getByTestId("beside-task").dataset.pane).toBe("yes");
}

function expectStandardChat() {
  const root = screen.getByTestId("chat-view");
  expect(root.dataset.task).toBeUndefined();
  expect(root.dataset.rail).toBe("open");
  expect(screen.getByTestId("chat-rail")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Task" })).toBeNull();
  expect((document.querySelector(".chat-main") as HTMLElement).hidden).toBe(false);
  expect(screen.getByRole("heading", { name: "Chat s-beside" })).toBeTruthy();
  expect(screen.getByText("keep this thread")).toBeTruthy();
  const threads = within(screen.getByTestId("chat-rail"));
  expect(threads.getByRole("button", { name: threadRow("s-beside") }).getAttribute("aria-current")).toBe("true");
  expect(threads.getByRole("button", { name: threadRow("s-other") }).getAttribute("aria-current")).toBeNull();
  expect(screen.queryByRole("dialog", { name: "New thread" })).toBeNull();
  expect(chatTab().getAttribute("aria-current")).toBe("page");
}

async function openPaneAndHide() {
  fireEvent.click(screen.getByRole("button", { name: "View here" }));
  // TaskDetail is lazy; the pane section is up before its chunk resolves.
  await screen.findByTestId("beside-task");
  expectPaneOpen();
  fireEvent.click(screen.getByRole("button", { name: "Hide the conversation" }));
  expect((document.querySelector(".chat-main") as HTMLElement).hidden).toBe(true);
}

async function renderChat(proposed = false) {
  fakeChat.set([thread("s-beside"), thread("s-other")]);
  daemon.setTranscript("s-beside", proposed ? PROPOSED_TASK : BESIDE_TASK);
  mocks.readAppConfig.mockResolvedValue(appConfig);
  const { default: App } = await import("./App");
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: threadRow("s-beside") }));
  await screen.findByRole("button", { name: proposed ? "Open in editor" : "View here" });
}

beforeEach(() => {
  cleanup();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1200 });
  daemon = sessionDaemon();
  vi.mocked(daemonTransport).mockImplementation((repo) => daemon.transport(repo));
  fakeChat.reset();
  mocks.listChatRepos.mockResolvedValue(["/repo"]);
  mocks.readAppConfig.mockResolvedValue(appConfig);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Chat activation closes a task opened beside the thread", () => {
  it("hides Threads for the pane, and the Chat tab and ⌘2 each put the list and the conversation back", async () => {
    await renderChat();
    await openPaneAndHide();

    fireEvent.click(chatTab());
    expectStandardChat();

    await openPaneAndHide();
    pressChatShortcut();
    expectStandardChat();

    // Coming back from Tasks is the same activation, not a separate close.
    await openPaneAndHide();
    fireEvent.click(tasksTab());
    expect(screen.getByTestId("task-list")).toBeTruthy();
    fireEvent.click(chatTab());
    expectStandardChat();
    expect(screen.queryByTestId("task-list")).toBeNull();
  });

  it("does not clear the selected thread when Chat is activated with no pane", async () => {
    await renderChat();
    const composer = screen.getByLabelText("Message or /command") as HTMLTextAreaElement;
    fireEvent.change(composer, { target: { value: "half a thought" } });
    fireEvent.click(chatTab());
    pressChatShortcut();
    expectStandardChat();
    expect((screen.getByLabelText("Message or /command") as HTMLTextAreaElement).value).toBe("half a thought");
  });

  it("leaves a task opened as its own page until the Chat tab switches away", async () => {
    await renderChat();
    fireEvent.click(screen.getByRole("button", { name: "Open in Tasks" }));
    expect(await screen.findByTestId("beside-task")).toMatchObject({ dataset: { pane: "no" } });
    expect(chatTab().getAttribute("aria-current")).toBeNull();
    expect(screen.queryByRole("region", { name: "Task" })).toBeNull();

    fireEvent.click(chatTab());
    expectStandardChat();
    expect(screen.queryByTestId("beside-task")).toBeNull();
  });
});

describe("Chat proposal task creation navigation", () => {
  it("returns to the conversation when the editor is cancelled", async () => {
    await renderChat(true);
    fireEvent.click(screen.getByRole("button", { name: "Open in editor" }));
    const editor = await screen.findByRole("region", { name: "Task editor" });
    expect(within(editor).getByText("Proposed task")).toBeTruthy();
    expect(within(editor).getByText("Build it.")).toBeTruthy();
    expect(within(editor).getByText("superdevelop")).toBeTruthy();
    fireEvent.click(within(editor).getByRole("button", { name: "Cancel editor" }));
    expect(chatTab().getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("button", { name: "Open in editor" })).toBeTruthy();
  });

  it.each([false, true])("owns the created task in Tasks (open session: %s)", async (openSession) => {
    await renderChat(true);
    fireEvent.click(screen.getByRole("button", { name: "Open in editor" }));
    fireEvent.click(await screen.findByRole("button", { name: openSession ? "Finish and open session" : "Finish task creation" }));
    if (openSession) {
      const back = await screen.findByRole("button", { name: "Back from session" });
      expect(tasksTab().getAttribute("aria-current")).toBe("page");
      expect(chatTab().getAttribute("aria-current")).toBeNull();
      expect(mocks.markSessionNotificationRead).toHaveBeenCalledWith("/repo", "proposed-task", "created-session");
      fireEvent.click(back);
    }
    expect(await screen.findByTestId("beside-task")).toMatchObject({ dataset: { pane: "no" } });
    expect(screen.getByText("proposed-task")).toBeTruthy();
    expect(tasksTab().getAttribute("aria-current")).toBe("page");
    expect(chatTab().getAttribute("aria-current")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back from task" }));
    expect(await screen.findByTestId("task-list")).toBeTruthy();
    fireEvent.click(chatTab());
    expect(screen.getByRole("heading", { name: "Chat s-beside" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open in editor" })).toBeTruthy();
  });
});
