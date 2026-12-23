// App is imported inside each case so hoisted mocks are initialized first.
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APPEARANCE } from "./appearance";
import * as taskMutationGuard from "./taskMutationGuard";
import { mockIpc } from "./test/mockIpc";
import type { AppConfig, SessionMeta } from "./types";

type DrawerTab = { id: string; ordinal: number; cwd: string };
type RecordedDrawer = {
  open?: boolean;
  tabs?: DrawerTab[];
  activeId?: string | null;
  onSelect?: (id: string) => void;
  creating?: boolean;
  onClose?: (id: string) => void;
  onNew?: () => void;
  onKillAll?: () => void;
  onTabExited?: (id: string) => void;
  chatCwd?: string;
};

const appConfig: AppConfig = {
  active_repo: "/repo",
  known_repos: ["/repo", "/other"],
  local_onboarded: true,
  appearance: DEFAULT_APPEARANCE,
};

/** The same install with the Chat tab on: its view reports the focused thread's directory to the drawer. */
const chatAppConfig: AppConfig = {
  ...appConfig,
  global: {
    custom_system_prompt: "",
    notifications: {
      enabled: true,
      sound: false,
      bounce: false,
      banner: true,
      dock_badge: true,
      dock_badge_input_waits: true,
      dock_badge_approval_waits: true,
      dock_badge_failures: true,
      dock_badge_completions: true,
    },
    github: { token: "" },
    defaults: { harness: "claude", model: "", playbook: { scope: "bundled", key: "superdevelop" }, draft_autosave: true },
    backup: { destination: "", enabled: false, retention: 5, trigger_pre_archive: false, trigger_post_artifact_change: false, trigger_post_push_commit: false },
    harnesses: { harness: [] },
    model_favorites: {},
    telemetry: { enabled: false, prompted: true, install_id: "", endpoint: "" },
    updates: { check_enabled: false },
    experiments: { show_chat: true },
  },
};

const drawerRecords = vi.hoisted(() => ({ current: [] as RecordedDrawer[] }));

const mocks = vi.hoisted(() => ({
  createDrawerTerminal: vi.fn(),
  liveDrawerShellsNow: vi.fn(async (_repo: string): Promise<SessionMeta[]> => []),
  killSession: vi.fn(async (_repo: string, _id: string, _slug: string) => {}),
  observationNow: vi.fn(),
  setActiveRepo: vi.fn(),
  removeRepo: vi.fn(),
  liveSessionsNow: vi.fn(async (_repo: string) => 0),
  readAppConfig: vi.fn(),
  confirmDanger: vi.fn(async () => true),
  toast: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  onCloseRequested: vi.fn(async () => () => {}),
}));

vi.mock("./sync/board", async (actual) => (await import("./test/boardHooks")).boardHooks(await actual()));
vi.mock("./sync/chat", async (actual) => ({
  ...(await actual<typeof import("./sync/chat")>()),
  liveDrawerShellsNow: mocks.liveDrawerShellsNow,
}));
vi.mock("./sync/sessions", async (actual) => ({
  ...(await actual<typeof import("./sync/sessions")>()),
  killSession: mocks.killSession,
  createDrawerTerminal: mocks.createDrawerTerminal,
}));
vi.mock("./ipc", () =>
  mockIpc({
    getVersion: async () => "0.19.1",
    getName: async () => "Alinery Test",
    readAppConfig: mocks.readAppConfig,
    setActiveRepo: mocks.setActiveRepo,
    removeRepo: mocks.removeRepo,
    getCurrentWindow: (() => ({ onCloseRequested: mocks.onCloseRequested, destroy: vi.fn() })) as never,
    getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }) as never,
  }),
);
vi.mock("./toast", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./toast")>();
  return {
    ...actual,
    toast: Object.assign(mocks.toast, {
      success: mocks.toastSuccess,
      error: mocks.toastError,
      info: vi.fn(),
    }),
  };
});
vi.mock("./confirm", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./confirm")>();
  return { ...actual, confirmDanger: mocks.confirmDanger };
});
vi.mock("./telemetry-consent", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./telemetry-consent")>();
  return { ...actual, shouldAskTelemetryConsent: () => false };
});
vi.mock("./TerminalDrawer", () => ({
  DRAWER_DEFAULT_WIDTH: 360,
  clampDrawerWidth: (value: number) => value,
  TerminalDrawer: (props: RecordedDrawer) => {
    drawerRecords.current.push(props);
    return null;
  },
}));
vi.mock("./sync/hooks", () => ({ liveSessionsNow: mocks.liveSessionsNow }));
vi.mock("./sync/execution", async (importOriginal) => ({ ...(await importOriginal<typeof import("./sync/execution")>()), useCheckInHits: () => {} }));
vi.mock("./sync/sessionObservation", async (importOriginal) => ({ ...(await importOriginal<typeof import("./sync/sessionObservation")>()), observationNow: mocks.observationNow }));
vi.mock("./TeamCommentsNotice", () => ({ TeamCommentsNotice: () => null }));
vi.mock("./BackgroundFX", () => ({ BackgroundFX: () => null }));
vi.mock("./Boot", () => ({ Boot: () => null }));
vi.mock("./HotkeyBar", () => ({ HotkeyBar: () => null }));
vi.mock("./DaemonConflictBanner", () => ({ DaemonConflictBanner: () => null, RepoBusyBanner: () => null, HostGuardWarning: () => null }));
vi.mock("./WindowChrome", () => ({ ResizeHandles: () => null, WindowControls: () => null, useWindowFullscreen: () => false }));
vi.mock("./useDaemonStatus", () => ({ useDaemonStatus: () => ({ repo_busy: false, conflict: null, refresh: () => {} }) }));
vi.mock("./useMcpStatus", () => ({ useMcpStatus: () => ({}) }));
vi.mock("./views/Grid", () => ({ Grid: () => null }));
// Only the report matters here: which thread the view has focused is its own business (ChatView.test.tsx).
vi.mock("./views/ChatView", () => ({
  ChatView: ({ onFocusedCwdChange }: { onFocusedCwdChange?: (cwd: string) => void }) => (
    <button type="button" onClick={() => onFocusedCwdChange?.("/repo/.alinery/chat-worktrees/s-wt")}>
      Focus a chat thread
    </button>
  ),
}));

function meta(id: string, worktree = "/repo"): SessionMeta {
  return {
    id,
    worktree,
    created: 0,
    archived: false,
    phase: "",
    harness: "no-harness",
    model: "",
    playbook: "",
    generic: true,
    harness_resume_token: "",
  };
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (reason?: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function pressBackquote(shift = false) {
  fireEvent.keyDown(document.body, { key: "`", code: "Backquote", metaKey: true, shiftKey: shift });
}
function latestDrawer(): RecordedDrawer {
  const records = drawerRecords.current;
  const last = records[records.length - 1];
  expect(last, "TerminalDrawer was not mounted").toBeTruthy();
  return last as RecordedDrawer;
}

async function renderApp(config: AppConfig = appConfig) {
  drawerRecords.current = [];
  mocks.readAppConfig.mockResolvedValue(config);
  const { default: App } = await import("./App");
  render(<App />);
  if (config.active_repo) await screen.findByRole("button", { name: "Repository" });
  else await screen.findByRole("heading", { name: "Where should Alinery work?" });
}

// A cleared drawer is unmounted, so its last recorded props are stale; the shortcut only
// creates a fresh shell when no handle remains.
async function expectDrawerCleared() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  const before = mocks.createDrawerTerminal.mock.calls.length;
  mocks.createDrawerTerminal.mockResolvedValueOnce(meta("fresh"));
  pressBackquote();
  await waitFor(() => expect(mocks.createDrawerTerminal).toHaveBeenCalledTimes(before + 1));
}

async function openFirst(id = "s-1", worktree = "/repo") {
  mocks.createDrawerTerminal.mockResolvedValueOnce(meta(id, worktree));
  pressBackquote();
  await waitFor(() => expect(mocks.createDrawerTerminal).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(drawerRecords.current.length).toBeGreaterThan(0));
  return latestDrawer();
}

function requireFn(value: unknown, name: string): (...args: string[]) => void {
  expect(value, `App must pass ${name}`).toEqual(expect.any(Function));
  return value as (...args: string[]) => void;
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
  drawerRecords.current = [];
  mocks.createDrawerTerminal.mockReset();
  mocks.liveDrawerShellsNow.mockReset().mockResolvedValue([]);
  mocks.killSession.mockReset().mockResolvedValue(undefined);
  mocks.observationNow.mockReset().mockRejectedValue(new Error("no status"));
  mocks.setActiveRepo.mockReset().mockImplementation(async (path: string) => ({ ...appConfig, active_repo: path }));
  mocks.removeRepo.mockReset().mockResolvedValue({ ...appConfig, active_repo: "", known_repos: ["/other"] });
  mocks.liveSessionsNow.mockReset().mockResolvedValue(0);
  mocks.readAppConfig.mockReset().mockResolvedValue(appConfig);
  mocks.confirmDanger.mockReset().mockResolvedValue(true);
  mocks.toast.mockReset();
  mocks.toastError.mockReset();
  mocks.onCloseRequested.mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  taskMutationGuard.release();
});

describe("App terminal drawer tabs", () => {
  it("hands the drawer the focused chat thread's directory", async () => {
    await renderApp(chatAppConfig);
    expect((await openFirst()).chatCwd).toBe("");
    fireEvent.click(screen.getByRole("button", { name: /^Chat\d/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Focus a chat thread" }));
    await waitFor(() => expect(latestDrawer().chatCwd).toBe("/repo/.alinery/chat-worktrees/s-wt"));
  });

  // A drawer shell outlives a normal quit (the daemon keeps the pty), so the next launch puts it back as a tab instead of
  // leaving it as an unreachable live session (#184).
  it("restores the previous launch's live drawer shells as tabs without creating a new shell", async () => {
    mocks.liveDrawerShellsNow.mockResolvedValue([meta("s-old-1", "/repo"), meta("s-old-2", "")]);
    await renderApp();
    pressBackquote();
    await waitFor(() =>
      expect(latestDrawer().tabs).toEqual([
        { id: "s-old-1", ordinal: 1, cwd: "/repo" },
        { id: "s-old-2", ordinal: 2, cwd: "/repo" },
      ]),
    );
    expect(latestDrawer().open).toBe(true);
    expect(latestDrawer().activeId).toBe("s-old-1");
    expect(mocks.liveDrawerShellsNow).toHaveBeenCalledWith("/repo");
    expect(mocks.createDrawerTerminal).not.toHaveBeenCalled();
    // A restored tab is a real drawer tab: closing it kills the shell like any other.
    requireFn(latestDrawer().onClose, "onClose")("s-old-1");
    await waitFor(() => expect(mocks.killSession).toHaveBeenCalledWith("/repo", "s-old-1", ""));
    await waitFor(() => expect(latestDrawer().tabs).toEqual([{ id: "s-old-2", ordinal: 2, cwd: "/repo" }]));
  });

  it("restores once: hide and show keep the tabs, and a new tab continues the ordinal counter", async () => {
    mocks.liveDrawerShellsNow.mockResolvedValue([meta("s-old-1"), meta("s-old-2")]);
    await renderApp();
    pressBackquote();
    await waitFor(() => expect(latestDrawer().tabs?.map((tab) => tab.id)).toEqual(["s-old-1", "s-old-2"]));
    pressBackquote();
    await waitFor(() => expect(latestDrawer().open).toBe(false));
    pressBackquote();
    await waitFor(() => expect(latestDrawer().open).toBe(true));
    expect(mocks.liveDrawerShellsNow).toHaveBeenCalledTimes(1);
    expect(latestDrawer().tabs?.map((tab) => tab.id)).toEqual(["s-old-1", "s-old-2"]);
    mocks.createDrawerTerminal.mockResolvedValueOnce(meta("s-3"));
    requireFn(latestDrawer().onNew, "onNew")();
    await waitFor(() => expect(latestDrawer().tabs?.map((tab) => tab.ordinal)).toEqual([1, 2, 3]));
    expect(latestDrawer().activeId).toBe("s-3");
  });

  it("does not create a terminal when there is no active repo", async () => {
    await renderApp({ ...appConfig, active_repo: "" });
    pressBackquote();
    expect(mocks.createDrawerTerminal).not.toHaveBeenCalled();
  });

  it("opens one ordinal tab from the shortcut and hides without killing", async () => {
    await renderApp();
    const opened = await openFirst("s-1", "/repo");
    expect(opened.open).toBe(true);
    expect(opened.tabs).toEqual([{ id: "s-1", ordinal: 1, cwd: "/repo" }]);
    expect(opened.activeId).toBe("s-1");

    pressBackquote();
    expect(mocks.killSession).not.toHaveBeenCalled();
    await waitFor(() => expect(latestDrawer().open).toBe(false));
    expect(latestDrawer().tabs).toEqual([{ id: "s-1", ordinal: 1, cwd: "/repo" }]);

    pressBackquote();
    expect(mocks.createDrawerTerminal).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(latestDrawer().open).toBe(true));
  });

  it("uses the active repo path when the created meta has an empty worktree", async () => {
    await renderApp();
    const opened = await openFirst("s-empty", "");
    expect(opened.tabs).toEqual([{ id: "s-empty", ordinal: 1, cwd: "/repo" }]);
  });

  it("opens another tab from onNew and selects it", async () => {
    await renderApp();
    const opened = await openFirst();
    expect(opened.onNew).toEqual(expect.any(Function));
    mocks.createDrawerTerminal.mockResolvedValueOnce(meta("s-2"));
    opened.onNew?.();
    await waitFor(() => expect(mocks.createDrawerTerminal).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(latestDrawer().activeId).toBe("s-2"));
    expect(latestDrawer().tabs).toEqual([
      { id: "s-1", ordinal: 1, cwd: "/repo" },
      { id: "s-2", ordinal: 2, cwd: "/repo" },
    ]);
    expect(latestDrawer().open).toBe(true);
  });

  it("ignores a second onNew while the first create is in flight", async () => {
    await renderApp();
    const opened = await openFirst();
    const onNew = requireFn(opened.onNew, "onNew");
    const pending = deferred<SessionMeta>();
    mocks.createDrawerTerminal.mockReturnValueOnce(pending.promise);
    onNew();
    onNew();
    expect(mocks.createDrawerTerminal).toHaveBeenCalledTimes(2);
    pending.resolve(meta("s-2"));
    await waitFor(() => expect(latestDrawer().tabs?.map((tab) => tab.id)).toEqual(["s-1", "s-2"]));
    expect(latestDrawer().tabs?.filter((tab) => tab.id === "s-2")).toHaveLength(1);
  });

  it("toasts a create failure and leaves the tab list unchanged", async () => {
    await renderApp();
    const opened = await openFirst();
    const onNew = requireFn(opened.onNew, "onNew");
    mocks.createDrawerTerminal.mockRejectedValueOnce(new Error("create failed"));
    onNew();
    await waitFor(() => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining("create failed"), "error"));
    expect(latestDrawer().tabs).toEqual([{ id: "s-1", ordinal: 1, cwd: "/repo" }]);
  });

  it("kills only the closed inactive tab and keeps its sibling ordinal", async () => {
    await renderApp();
    const opened = await openFirst();
    const onNew = requireFn(opened.onNew, "onNew");
    mocks.createDrawerTerminal.mockResolvedValueOnce(meta("s-2"));
    onNew();
    await waitFor(() => expect(latestDrawer().tabs).toEqual([expect.objectContaining({ id: "s-1" }), expect.objectContaining({ id: "s-2" })]));
    requireFn(latestDrawer().onClose, "onClose")("s-1");
    await waitFor(() => expect(mocks.killSession).toHaveBeenCalledWith("/repo", "s-1", ""));
    expect(mocks.killSession).not.toHaveBeenCalledWith("/repo", "s-2", "");
    expect(latestDrawer().activeId).toBe("s-2");
    expect(latestDrawer().tabs).toEqual([{ id: "s-2", ordinal: 2, cwd: "/repo" }]);
    expect(latestDrawer().open).toBe(true);
  });

  it("does not renumber survivors and continues the ordinal counter", async () => {
    await renderApp();
    const opened = await openFirst("s-1");
    const onNew = requireFn(opened.onNew, "onNew");
    mocks.createDrawerTerminal.mockResolvedValueOnce(meta("s-2"));
    onNew();
    await waitFor(() => expect(latestDrawer().tabs?.map((tab) => tab.ordinal)).toEqual([1, 2]));
    mocks.createDrawerTerminal.mockResolvedValueOnce(meta("s-3"));
    requireFn(latestDrawer().onNew, "onNew")();
    await waitFor(() => expect(latestDrawer().tabs?.map((tab) => tab.ordinal)).toEqual([1, 2, 3]));
    requireFn(latestDrawer().onClose, "onClose")("s-2");
    await waitFor(() => expect(latestDrawer().tabs?.map((tab) => tab.ordinal)).toEqual([1, 3]));
    mocks.createDrawerTerminal.mockResolvedValueOnce(meta("s-4"));
    requireFn(latestDrawer().onNew, "onNew")();
    await waitFor(() => expect(latestDrawer().tabs?.map((tab) => tab.ordinal)).toEqual([1, 3, 4]));
  });

  it("selects the right neighbor when the active tab closes, and the previous tab when it was last", async () => {
    await renderApp();
    const opened = await openFirst("s-1");
    const onNew = requireFn(opened.onNew, "onNew");
    mocks.createDrawerTerminal.mockResolvedValueOnce(meta("s-2"));
    onNew();
    await waitFor(() => expect(latestDrawer().tabs?.map((tab) => tab.id)).toEqual(["s-1", "s-2"]));
    mocks.createDrawerTerminal.mockResolvedValueOnce(meta("s-3"));
    requireFn(latestDrawer().onNew, "onNew")();
    await waitFor(() => expect(latestDrawer().activeId).toBe("s-3"));
    requireFn(latestDrawer().onSelect, "onSelect")("s-2");
    await waitFor(() => expect(latestDrawer().activeId).toBe("s-2"));
    requireFn(latestDrawer().onClose, "onClose")("s-2");
    await waitFor(() => expect(latestDrawer().activeId).toBe("s-3"));
    expect(mocks.killSession).toHaveBeenCalledWith("/repo", "s-2", "");
    expect(mocks.killSession).not.toHaveBeenCalledWith("/repo", "s-1", "");
    expect(mocks.killSession).not.toHaveBeenCalledWith("/repo", "s-3", "");

    requireFn(latestDrawer().onClose, "onClose")("s-3");
    await waitFor(() => expect(latestDrawer().activeId).toBe("s-1"));
  });

  it("drops the handle when the last tab closes, so the next shortcut creates a fresh shell", async () => {
    await renderApp();
    const opened = await openFirst("s-1");
    requireFn(opened.onClose, "onClose")("s-1");
    await waitFor(() => expect(mocks.killSession).toHaveBeenCalledWith("/repo", "s-1", ""));
    pressBackquote();
    await waitFor(() => expect(mocks.createDrawerTerminal).toHaveBeenCalledTimes(2));
  });

  it("treats one tab exit as a removal of that id, without a kill and not a kill-all", async () => {
    await renderApp();
    const opened = await openFirst("s-1");
    const onNew = requireFn(opened.onNew, "onNew");
    mocks.createDrawerTerminal.mockResolvedValueOnce(meta("s-2"));
    onNew();
    await waitFor(() => expect(latestDrawer().tabs?.map((tab) => tab.id)).toEqual(["s-1", "s-2"]));
    requireFn(latestDrawer().onTabExited, "onTabExited")("s-1");
    await waitFor(() => expect(latestDrawer().tabs?.map((tab) => tab.id)).toEqual(["s-2"]));
    expect(latestDrawer().open).toBe(true);

    requireFn(latestDrawer().onTabExited, "onTabExited")("s-2");
    await expectDrawerCleared();
    expect(mocks.killSession).not.toHaveBeenCalled();
  });

  it("composes two exits reported in the same batch", async () => {
    await renderApp();
    const opened = await openFirst("s-1");
    for (const id of ["s-2", "s-3"]) {
      mocks.createDrawerTerminal.mockResolvedValueOnce(meta(id));
      requireFn(latestDrawer().onNew, "onNew")();
      await waitFor(() => expect(latestDrawer().tabs?.map((tab) => tab.id)).toContain(id));
    }
    const exited = requireFn(opened.onTabExited ?? latestDrawer().onTabExited, "onTabExited");
    act(() => {
      exited("s-1");
      exited("s-2");
    });
    await waitFor(() => expect(latestDrawer().tabs?.map((tab) => tab.id)).toEqual(["s-3"]));
  });

  it("keeps a tab and reports when its kill is rejected and the shell is still live", async () => {
    await renderApp();
    const opened = await openFirst("s-1");
    mocks.killSession.mockRejectedValueOnce(new Error("daemon busy"));
    mocks.observationNow.mockResolvedValue({ lifecycle: { state: "live" }, state: null, checkpoint: {} });
    requireFn(opened.onClose, "onClose")("s-1");
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(expect.stringContaining("terminal 1")));
    expect(latestDrawer().tabs?.map((tab) => tab.id)).toEqual(["s-1"]);
    expect(latestDrawer().open).toBe(true);

    requireFn(latestDrawer().onClose, "onClose")("s-1");
    await expectDrawerCleared();
  });

  it("removes a tab whose kill was rejected but whose shell is observed exited", async () => {
    await renderApp();
    const opened = await openFirst("s-1");
    mocks.killSession.mockRejectedValueOnce(new Error("no such session"));
    mocks.observationNow.mockResolvedValue({ lifecycle: { state: "live_exited" }, state: null, checkpoint: {} });
    requireFn(opened.onClose, "onClose")("s-1");
    await expectDrawerCleared();
    expect(mocks.toastError).not.toHaveBeenCalled();
  });

  it("kill-all removes the tabs that stopped and keeps the ones that did not", async () => {
    await renderApp();
    const opened = await openFirst("s-1");
    mocks.createDrawerTerminal.mockResolvedValueOnce(meta("s-2"));
    requireFn(opened.onNew, "onNew")();
    await waitFor(() => expect(latestDrawer().tabs).toHaveLength(2));
    mocks.killSession.mockImplementation(async (_repo: string, id: string) => {
      if (id === "s-1") throw new Error("daemon busy");
    });
    mocks.observationNow.mockResolvedValue({ lifecycle: { state: "live" }, state: null, checkpoint: {} });
    requireFn(latestDrawer().onKillAll, "onKillAll")();
    await waitFor(() => expect(mocks.toastError).toHaveBeenCalledWith(expect.stringContaining("terminal 1")));
    expect(latestDrawer().tabs?.map((tab) => tab.id)).toEqual(["s-1"]);
    expect(latestDrawer().open).toBe(true);
  });

  it("flags the drawer as creating while an ensure is pending and clears it on failure", async () => {
    await renderApp();
    const opened = await openFirst("s-1");
    const pending = deferred<SessionMeta>();
    mocks.createDrawerTerminal.mockReturnValueOnce(pending.promise);
    requireFn(opened.onNew, "onNew")();
    await waitFor(() => expect(latestDrawer().creating).toBe(true));
    pending.reject(new Error("spawn failed"));
    await waitFor(() => expect(latestDrawer().creating).toBe(false));
    expect(latestDrawer().tabs).toHaveLength(1);
  });

  it("kills every tab from the shortcut and the palette without a confirm", async () => {
    await renderApp();
    const opened = await openFirst("s-1");
    const onNew = requireFn(opened.onNew, "onNew");
    mocks.createDrawerTerminal.mockResolvedValueOnce(meta("s-2"));
    onNew();
    await waitFor(() => expect(latestDrawer().tabs?.map((tab) => tab.id)).toEqual(["s-1", "s-2"]));
    mocks.confirmDanger.mockClear();
    pressBackquote(true);
    await waitFor(() => expect(mocks.killSession).toHaveBeenCalledWith("/repo", "s-1", ""));
    expect(mocks.killSession).toHaveBeenCalledWith("/repo", "s-2", "");
    expect(mocks.confirmDanger).not.toHaveBeenCalled();

    mocks.createDrawerTerminal.mockResolvedValueOnce(meta("s-3"));
    pressBackquote();
    await waitFor(() => expect(latestDrawer().tabs?.[0]?.id).toBe("s-3"));
    mocks.createDrawerTerminal.mockResolvedValueOnce(meta("s-4"));
    requireFn(latestDrawer().onNew, "onNew")();
    await waitFor(() => expect(latestDrawer().tabs).toHaveLength(2));
    mocks.killSession.mockClear();
    mocks.confirmDanger.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.click(await screen.findByText("Kill terminal drawer"));
    await waitFor(() => expect(mocks.killSession).toHaveBeenCalledWith("/repo", "s-3", ""));
    expect(mocks.killSession).toHaveBeenCalledWith("/repo", "s-4", "");
    expect(mocks.confirmDanger).not.toHaveBeenCalled();
  });

  it("stops every drawer shell in the old repo once the switch has succeeded", async () => {
    await renderApp();
    const opened = await openFirst("s-1");
    const onNew = requireFn(opened.onNew, "onNew");
    mocks.createDrawerTerminal.mockResolvedValueOnce(meta("s-2"));
    onNew();
    await waitFor(() => expect(latestDrawer().tabs?.map((tab) => tab.id)).toEqual(["s-1", "s-2"]));
    mocks.setActiveRepo.mockResolvedValueOnce({ ...appConfig, active_repo: "/other" });
    fireEvent.click(screen.getByRole("button", { name: "Repository" }));
    fireEvent.click(screen.getByTitle("/other"));
    await waitFor(() => expect(mocks.setActiveRepo).toHaveBeenCalledWith("/other"));
    await waitFor(() => expect(mocks.killSession).toHaveBeenCalledWith("/repo", "s-1", ""));
    expect(mocks.killSession).toHaveBeenCalledWith("/repo", "s-2", "");
    expect(mocks.killSession.mock.calls.some(([repo]) => repo === "/other")).toBe(false);
    mocks.createDrawerTerminal.mockResolvedValueOnce(meta("s-3"));
    pressBackquote();
    await waitFor(() => expect(mocks.createDrawerTerminal).toHaveBeenCalledTimes(3));
  });

  it("a switch to the same repo stops no drawer shell", async () => {
    await renderApp();
    await openFirst("s-1");
    fireEvent.click(screen.getByRole("button", { name: "Repository" }));
    mocks.setActiveRepo.mockResolvedValueOnce({ ...appConfig, active_repo: "/repo" });
    fireEvent.click(screen.getByTitle("/other"));
    await waitFor(() => expect(mocks.setActiveRepo).toHaveBeenCalledWith("/other"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mocks.killSession).not.toHaveBeenCalled();
  });

  it("keeps tabs when the switch throws or the active repo does not change", async () => {
    await renderApp();
    await openFirst("s-1");
    mocks.setActiveRepo.mockRejectedValueOnce(new Error("open in another Alinery window"));
    fireEvent.click(screen.getByRole("button", { name: "Repository" }));
    fireEvent.click(screen.getByTitle("/other"));
    await waitFor(() => expect(mocks.setActiveRepo).toHaveBeenCalled());
    expect(mocks.killSession).not.toHaveBeenCalled();
    expect(latestDrawer().tabs).toEqual([{ id: "s-1", ordinal: 1, cwd: "/repo" }]);

    mocks.setActiveRepo.mockResolvedValueOnce({ ...appConfig, active_repo: "/repo" });
    fireEvent.click(screen.getByRole("button", { name: "Repository" }));
    fireEvent.click(screen.getByTitle("/other"));
    await waitFor(() => expect(mocks.setActiveRepo).toHaveBeenCalledTimes(2));
    expect(latestDrawer().tabs).toEqual([{ id: "s-1", ordinal: 1, cwd: "/repo" }]);
    expect(latestDrawer().onNew).toEqual(expect.any(Function));
  });

  it("does not switch or clear tabs when the scope becomes all repos", async () => {
    await renderApp();
    await openFirst("s-1");
    fireEvent.click(screen.getByRole("button", { name: "Repository" }));
    fireEvent.click(screen.getByRole("button", { name: "All repos" }));
    expect(mocks.setActiveRepo).not.toHaveBeenCalled();
    expect(latestDrawer().tabs).toEqual([{ id: "s-1", ordinal: 1, cwd: "/repo" }]);
  });

  it("kills an in-flight create that resolves after kill-all", async () => {
    await renderApp();
    const opened = await openFirst("s-1");
    const onNew = requireFn(opened.onNew, "onNew");
    const pending = deferred<SessionMeta>();
    mocks.createDrawerTerminal.mockReturnValueOnce(pending.promise);
    onNew();
    requireFn(opened.onKillAll, "onKillAll")();
    pending.resolve(meta("s-2"));
    await waitFor(() => expect(mocks.killSession).toHaveBeenCalledWith("/repo", "s-1", ""));
    await waitFor(() => {
      expect(mocks.killSession).toHaveBeenCalledWith("/repo", "s-2", "");
    });
    expect(drawerRecords.current.some((props) => props.tabs?.some((tab) => tab.id === "s-2"))).toBe(false);
    mocks.createDrawerTerminal.mockResolvedValueOnce(meta("s-3"));
    pressBackquote();
    await waitFor(() => expect(latestDrawer().tabs?.[0]?.id).toBe("s-3"));
  });

  it("does not insert a tab that resolves after a successful switch", async () => {
    await renderApp();
    const opened = await openFirst("s-1");
    const onNew = requireFn(opened.onNew, "onNew");
    const pending = deferred<SessionMeta>();
    mocks.createDrawerTerminal.mockReturnValueOnce(pending.promise);
    onNew();
    mocks.setActiveRepo.mockResolvedValueOnce({ ...appConfig, active_repo: "/other" });
    fireEvent.click(screen.getByRole("button", { name: "Repository" }));
    fireEvent.click(screen.getByTitle("/other"));
    await waitFor(() => expect(mocks.setActiveRepo).toHaveBeenCalled());
    pending.resolve(meta("s-2"));
    await waitFor(() => expect(mocks.killSession).toHaveBeenCalledWith("/repo", "s-2", ""));
    expect(drawerRecords.current.some((props) => props.tabs?.some((tab) => tab.id === "s-2"))).toBe(false);
  });

  it("kills a tab that resolves while a repo switch is still in flight", async () => {
    await renderApp();
    const opened = await openFirst("s-1");
    const onNew = requireFn(opened.onNew, "onNew");
    const pending = deferred<SessionMeta>();
    const switchPending = deferred<AppConfig>();
    mocks.createDrawerTerminal.mockReturnValueOnce(pending.promise);
    mocks.setActiveRepo.mockReturnValueOnce(switchPending.promise);
    onNew();
    fireEvent.click(screen.getByRole("button", { name: "Repository" }));
    fireEvent.click(screen.getByTitle("/other"));
    await waitFor(() => expect(mocks.setActiveRepo).toHaveBeenCalledWith("/other"));
    pending.resolve(meta("s-2"));
    await Promise.resolve();
    switchPending.resolve({ ...appConfig, active_repo: "/other" });
    await waitFor(() => expect(mocks.killSession).toHaveBeenCalledWith("/repo", "s-2", ""));
    expect(drawerRecords.current.some((props) => props.tabs?.some((tab) => tab.id === "s-2"))).toBe(false);
    // Stopped in the repo it was made in, never in the repo the window switched to.
    expect(mocks.killSession.mock.calls.some(([repo]) => repo === "/other")).toBe(false);
  });

  it("inserts a tab that resolves during a switch that then fails", async () => {
    await renderApp();
    const opened = await openFirst("s-1");
    const onNew = requireFn(opened.onNew, "onNew");
    const pending = deferred<SessionMeta>();
    const switchPending = deferred<AppConfig>();
    mocks.createDrawerTerminal.mockReturnValueOnce(pending.promise);
    mocks.setActiveRepo.mockReturnValueOnce(switchPending.promise);
    onNew();
    fireEvent.click(screen.getByRole("button", { name: "Repository" }));
    fireEvent.click(screen.getByTitle("/other"));
    await waitFor(() => expect(mocks.setActiveRepo).toHaveBeenCalled());
    pending.resolve(meta("s-2"));
    await Promise.resolve();
    switchPending.reject(new Error("open in another Alinery window"));
    await waitFor(() => expect(latestDrawer().tabs?.map((tab) => tab.id)).toEqual(["s-1", "s-2"]));
    expect(mocks.killSession).not.toHaveBeenCalled();
  });

  it("kills drawer tabs before removing the active repo, and does nothing when confirm is denied", async () => {
    await renderApp();
    const opened = await openFirst("s-1");
    const onNew = requireFn(opened.onNew, "onNew");
    mocks.createDrawerTerminal.mockResolvedValueOnce(meta("s-2"));
    onNew();
    await waitFor(() => expect(latestDrawer().tabs?.map((tab) => tab.id)).toEqual(["s-1", "s-2"]));
    mocks.confirmDanger.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole("button", { name: "Repository" }));
    fireEvent.click(screen.getByRole("button", { name: "Close repo" }));
    await waitFor(() => expect(mocks.confirmDanger).toHaveBeenCalled());
    expect(mocks.killSession).not.toHaveBeenCalled();
    expect(mocks.removeRepo).not.toHaveBeenCalled();

    mocks.confirmDanger.mockResolvedValueOnce(true);
    fireEvent.click(screen.getByRole("button", { name: "Repository" }));
    fireEvent.click(screen.getByRole("button", { name: "Close repo" }));
    await waitFor(() => expect(mocks.killSession).toHaveBeenCalledWith("/repo", "s-1", ""));
    expect(mocks.killSession).toHaveBeenCalledWith("/repo", "s-2", "");
    expect(mocks.removeRepo).toHaveBeenCalledWith("/repo");
  });
});
