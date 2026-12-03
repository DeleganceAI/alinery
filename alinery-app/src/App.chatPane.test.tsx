// The Chat tab and ⌘1 both call switchTop("chat"). Chat stays mounted, so that path has to close a task opened beside the thread.
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APPEARANCE } from "./appearance";
import { daemonTransport } from "./daemon/transport";
import { fakeChat } from "./test/chatHooks";
import { mockIpc } from "./test/mockIpc";
import { sessionDaemon } from "./test/sessionDaemon";
import type { AppConfig, ChatThread, SessionMeta } from "./types";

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

const mocks = vi.hoisted(() => ({
  readAppConfig: vi.fn(),
  listChatRepos: vi.fn(async () => ["/repo"]),
  liveDrawerShellsNow: vi.fn(async () => []),
}));

vi.mock("./sync/chat", async (actual) => ({
  ...(await import("./test/chatHooks")).chatHooks(await actual()),
  liveDrawerShellsNow: mocks.liveDrawerShellsNow,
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
vi.mock("./views/TaskList", () => ({ TaskList: () => <div data-testid="task-list" /> }));
vi.mock("./views/TaskDetail", () => ({
  TaskDetail: ({ slug, pane }: { slug: string; pane?: unknown }) => (
    <div data-testid="beside-task" data-pane={pane ? "yes" : "no"}>
      {slug}
    </div>
  ),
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
const pressChatShortcut = () => fireEvent.keyDown(document.body, { key: "1", metaKey: true });

function expectPaneOpen() {
  const root = screen.getByTestId("chat-view");
  expect(root.dataset.task).toBe("on");
  expect(root.dataset.rail).toBe("closed");
  expect(screen.queryByTestId("chat-rail")).toBeNull();
  expect(screen.getByRole("region", { name: "Task" })).toBeTruthy();
  expect(screen.getByTestId("beside-task").textContent).toBe("beside-pane");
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

async function renderChat() {
  fakeChat.set([thread("s-beside"), thread("s-other")]);
  daemon.setTranscript("s-beside", BESIDE_TASK);
  mocks.readAppConfig.mockResolvedValue(appConfig);
  const { default: App } = await import("./App");
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: threadRow("s-beside") }));
  await screen.findByRole("button", { name: "View here" });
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
  it("hides Threads for the pane, and the Chat tab and ⌘1 each put the list and the conversation back", async () => {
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
