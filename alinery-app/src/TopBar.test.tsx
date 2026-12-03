import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isDevelopmentProductName, TopBar } from "./shared";
import type { AppConfig, UpdateStatus } from "./types";

vi.mock("./WindowChrome", () => ({ WindowControls: () => null }));
vi.mock("./AccountMenu", () => ({
  AccountMenu: ({ onOpenNotifications, onOpenProviders, onOpenSettings }: { onOpenNotifications: () => void; onOpenProviders: () => void; onOpenSettings: () => void }) => (
    <>
      <button type="button" onClick={onOpenNotifications}>
        Account menu notifications
      </button>
      <button type="button" onClick={onOpenProviders}>
        Account menu providers
      </button>
      <button type="button" onClick={onOpenSettings}>
        Account menu
      </button>
    </>
  ),
}));

const appConfig = { active_repo: "/tmp/repo", known_repos: ["/tmp/repo"] } as AppConfig;
const callbacks = {
  onSwitch: vi.fn(),
  onOpenProviders: vi.fn(),
  onSwitchGrid: vi.fn(),
  onSelectRepo: vi.fn(),
  onRemoveRepo: vi.fn(),
  onAddRepo: vi.fn(),
  onBrand: vi.fn(),
  onSearch: vi.fn(),
  onCreate: vi.fn(),
};

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("TopBar navigation", () => {
  const tabLabels = () => Array.from(document.querySelectorAll("nav.tabs .tab")).map((tab) => tab.firstChild?.textContent);

  it("leads with Chat, then every custom grid and Tasks, and has no Sessions or Notifications tab", () => {
    render(
      <TopBar
        active="list"
        scope="active"
        appConfig={appConfig}
        isDev={false}
        gridViews={[
          { id: "planning", name: "Planning", slot: 1 },
          { id: "triage", name: "Triage", slot: 2 },
        ]}
        {...callbacks}
      />,
    );
    expect(tabLabels()).toEqual(["Chat", "Planning", "Triage", "Tasks", "Playbooks"]);
    // Chat is ⌘1; two Grid views take ⌘2 and ⌘3 and push Tasks to ⌘4.
    expect(Array.from(document.querySelectorAll("nav.tabs .k")).map((badge) => badge.textContent)).toEqual(["1", "2", "3", "4"]);
    expect(screen.queryByRole("button", { name: /^Sessions/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Notifications/ })).toBeNull();
  });

  it("always shows the Chat tab first on ⌘1, with Tasks on ⌘2 when there are no Grid views", () => {
    render(<TopBar active="list" scope="active" appConfig={appConfig} isDev={false} {...callbacks} />);
    expect(tabLabels()).toEqual(["Chat", "Tasks", "Playbooks"]);
    expect(Array.from(document.querySelectorAll("nav.tabs .k")).map((badge) => badge.textContent)).toEqual(["1", "2"]);
  });

  it("hides the Team tab unless the account belongs to a team", () => {
    const { unmount } = render(<TopBar active="list" scope="active" appConfig={appConfig} isDev={false} {...callbacks} />);
    expect(tabLabels()).not.toContain("Team");
    unmount();
    render(<TopBar active="list" scope="active" appConfig={appConfig} isDev={false} showTeam {...callbacks} />);
    expect(tabLabels()).toContain("Team");
  });

  it("opens Notifications, the providers dialog and Settings from the account menu", () => {
    render(<TopBar active="list" scope="active" appConfig={appConfig} isDev={false} {...callbacks} />);
    fireEvent.click(screen.getByRole("button", { name: "Account menu notifications" }));
    expect(callbacks.onSwitch).toHaveBeenCalledWith("notifications");
    fireEvent.click(screen.getByRole("button", { name: "Account menu providers" }));
    expect(callbacks.onOpenProviders).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Account menu" }));
    expect(callbacks.onSwitch).toHaveBeenCalledWith("settings");
  });

  it("opens the playbook library from a task destination", () => {
    render(<TopBar active="list" scope="active" appConfig={appConfig} isDev={false} {...callbacks} />);
    fireEvent.click(screen.getByRole("button", { name: "Playbooks" }));
    expect(callbacks.onSwitch).toHaveBeenCalledWith("playbooks");
  });

  it("opens the chosen configured grid rather than the currently active grid", () => {
    render(
      <TopBar
        active="grid"
        activeGridViewId="planning"
        scope="active"
        appConfig={appConfig}
        isDev={false}
        gridViews={[
          { id: "planning", name: "Planning", slot: 1 },
          { id: "triage", name: "Triage", slot: 2 },
        ]}
        {...callbacks}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /Triage/ }));
    expect(callbacks.onSwitchGrid).toHaveBeenCalledWith("triage");
  });

  it("puts the remote button beside add repository, and shows it only when remotes are supported", () => {
    const onAddRemote = vi.fn();
    const { unmount } = render(<TopBar active="list" scope="active" appConfig={appConfig} isDev={false} onAddRemote={onAddRemote} {...callbacks} />);
    const add = screen.getByRole("button", { name: "Add repository" });
    const remote = screen.getByRole("button", { name: "Add remote repository" });
    expect(add.nextElementSibling).toBe(remote);
    fireEvent.click(remote);
    expect(onAddRemote).toHaveBeenCalledOnce();
    expect(callbacks.onAddRepo).not.toHaveBeenCalled();
    unmount();
    render(<TopBar active="list" scope="active" appConfig={appConfig} isDev={false} {...callbacks} />);
    expect(screen.queryByRole("button", { name: "Add remote repository" })).toBeNull();
  });

  it("keeps search and creation independently actionable", () => {
    render(<TopBar active="playbooks" scope="active" appConfig={appConfig} isDev={false} {...callbacks} />);
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(callbacks.onSearch).toHaveBeenCalledOnce();
    expect(callbacks.onCreate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    expect(callbacks.onCreate).toHaveBeenCalledOnce();
  });
});

describe("update actions", () => {
  const update: UpdateStatus = {
    current: "0.10.0",
    available: { version: "0.11.0", url: "", sha256: "", size: 0, protocol_version: 2, published_at: "" },
    checked_at: 1,
  };
  it("offers an application upgrade and no Vinculum update", () => {
    const onUpgrade = vi.fn();
    render(<TopBar active="list" scope="active" appConfig={appConfig} isDev={false} update={update} onUpgrade={onUpgrade} {...callbacks} />);
    expect(screen.queryByRole("button", { name: /Vinculum update/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Upgrade to 0.11.0" }));
    expect(onUpgrade).toHaveBeenCalledOnce();
  });
});

describe("effective product identity", () => {
  it.each([
    ["Alinery Dev", true],
    ["Alinery", false],
    ["", false],
    [null, false],
    [undefined, false],
  ])("classifies %j as development = %s", (name, expected) => {
    expect(isDevelopmentProductName(name)).toBe(expected);
  });
});
