import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APPEARANCE } from "../appearance";
import { mockIpc } from "../test/mockIpc";
import { effectiveOf, fakeSettings } from "../test/settingsHooks";
import type { GlobalSettings } from "../types";
import type { McpStatus } from "../useMcpStatus";

const agentMocks = vi.hoisted(() => ({
  readCustomizations: vi.fn(),
  readMcpStatus: vi.fn(),
  customizationPrompt: vi.fn(),
  agentHost: vi.fn(),
  agentDirIsLocal: vi.fn(),
  addMcpServer: vi.fn(),
  removeMcpServer: vi.fn(),
  testMcpConnection: vi.fn(),
  installSkill: vi.fn(),
  deleteSkill: vi.fn(),
  setSkillEnabled: vi.fn(),
  restoreIncludedSkills: vi.fn(),
}));
vi.mock("../sync/agent", () => agentMocks);
const machineMcpStatus = vi.hoisted(() => vi.fn());
vi.mock("../sync/mcp", async (actual) => {
  const real = await actual<typeof import("../sync/mcp")>();
  machineMcpStatus.mockImplementation(async () => ({ state: real.McpState.OK }));
  return { ...real, machineMcpStatus };
});

const globalSettings: GlobalSettings = {
  custom_system_prompt: "",
  notifications: {
    enabled: false,
    sound: false,
    bounce: false,
    banner: false,
    dock_badge: true,
    dock_badge_input_waits: true,
    dock_badge_approval_waits: true,
    dock_badge_failures: true,
    dock_badge_completions: true,
  },

  github: { token: "" },
  defaults: { harness: "claude", model: "", playbook: { scope: "bundled", key: "superdevelop" }, draft_autosave: false },
  backup: {
    destination: "",
    enabled: false,
    retention: 5,
    trigger_pre_archive: false,
    trigger_post_artifact_change: false,
    trigger_post_push_commit: false,
  },
  harnesses: { harness: [] },
  model_favorites: {},
  telemetry: { enabled: true, prompted: false, install_id: "", endpoint: "https://telemetry.alinery.ai" },
  updates: { check_enabled: true },
};

vi.mock("../ipc", () => mockIpc({ readGlobalSettings: async () => globalSettings }));

vi.mock("../sync/settings", async (actual) => (await import("../test/settingsHooks")).settingsHooks(await actual()));

import { Settings } from "./Settings";

beforeEach(() => {
  fakeSettings.reset();
  agentMocks.readCustomizations.mockResolvedValue({ items: [], errors: [] });
  agentMocks.readMcpStatus.mockResolvedValue({ tools: ["read"], servers: [{ name: "alinery", builtin: true, state: "connected" }] });
  agentMocks.customizationPrompt.mockResolvedValue("safe instructions");
  agentMocks.agentHost.mockResolvedValue("/r");
  agentMocks.agentDirIsLocal.mockReturnValue(true);
  for (const repo of ["/r", "/Users/dev/code/my-repo", "/Users/dev/code/other-repo"]) fakeSettings.serve(repo, (overrides) => effectiveOf(globalSettings, overrides));
});

const NOT_READY: McpStatus = { binary_path: "", host_args: [] };

const READY: McpStatus = {
  binary_path: "/Applications/Alinery.app/Contents/MacOS/alinery-vinculum-daemon",
  host_args: ["--mcp", "--bridge", "--app-config", "/Users/dev/app.toml"],
};

const readout = () => document.querySelector('[data-group="mcp"] .settings-readout');

const renderMcp = (mcp: McpStatus) =>
  render(
    <Settings mcp={mcp} activeRepo="/r" knownRepos={["/r"]} appearance={DEFAULT_APPEARANCE} onAppearanceChange={() => {}} onNotificationsChange={() => {}} initialSection="mcp" />,
  );

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const MISSING = "alinery-vinculum-daemon binary not found next to the app — rebuild.";

describe("MCP settings", () => {
  // The config block is copy-paste bait: whatever it renders is what a user drops into their host. Until the binary is known it must
  // show a placeholder and refuse to copy, or the host silently gets a config pointing at nothing.
  it("shows a placeholder binary path and blocks Copy config until the binary is known, saying why outside Advanced", async () => {
    renderMcp(NOT_READY);
    const config = await screen.findByText(/mcpServers/);
    expect(config.textContent).toContain("/path/to/alinery-vinculum-daemon");
    expect((screen.getByRole("button", { name: "Copy config" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText("Binary ready")).toBe(null);
    // The missing binary has its warning row; the title adds no status of its own.
    await waitFor(() => expect(machineMcpStatus).toHaveBeenCalled());
    await act(async () => {});
    expect(readout()).toBe(null);
    expect(screen.getAllByText(MISSING).filter((el) => !el.closest("details"))).toHaveLength(1);
    expect(document.querySelector("details")?.open).toBe(false);
  });

  it("shows the bridge config with the real binary once it is known, and points to the Runtime panel for the rest", async () => {
    renderMcp(READY);
    const config = await screen.findByText(/mcpServers/);
    expect(config.textContent).toContain(READY.binary_path);
    expect(config.textContent).toContain("--bridge");
    expect(config.textContent).not.toContain("/path/to/");
    expect((screen.getByRole("button", { name: "Copy config" }) as HTMLButtonElement).disabled).toBe(false);
    await waitFor(() => expect(readout()?.textContent).toBe("Running"));
    expect(screen.queryByText(MISSING)).toBe(null);
    expect(screen.getByText(/Updates → Runtime/)).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: /App-managed server/ })).toBe(null);
  });
});

it("keeps the custom servers list in the MCP section and opens/closes external Add once without changing Host config", async () => {
  renderMcp(READY);
  const before = (await screen.findByText(/mcpServers/)).textContent;
  // The servers list moved out of the Providers panel: it renders in this section beside the Host config.
  const list = await screen.findByRole("list", { name: "MCP servers" });
  expect(list.closest("#custom-mcp-servers-list")).not.toBeNull();
  const opener = screen.getAllByRole("button", { name: "Add MCP", hidden: true }).find((button) => button.classList.contains("primary"));
  if (!opener) throw new Error("external Add opener not found");
  fireEvent.click(opener);
  const dialog = await screen.findByRole("dialog", { name: "Add MCP server" });
  expect(screen.getAllByRole("dialog", { name: "Add MCP server" })).toHaveLength(1);
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Add MCP server" })).toBeNull());
  expect(screen.getByText(/mcpServers/).textContent).toBe(before);
  await waitFor(() => expect(document.activeElement).toBe(opener));
  expect(screen.getByRole("button", { name: "Copy config" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Manage custom servers" }));
  await waitFor(() => expect(document.activeElement).toBe(document.getElementById("custom-mcp-servers-list")));
});
