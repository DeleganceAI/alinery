import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APPEARANCE } from "../appearance";
import { mockIpc } from "../test/mockIpc";
import { effectiveOf, fakeSettings } from "../test/settingsHooks";
import type { GlobalSettings } from "../types";
import type { McpStatus } from "../useMcpStatus";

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
  telemetry: { enabled: true, prompted: false, install_id: "", endpoint: "https://telemetry.alinery.ai" },
  updates: { check_enabled: true },
  model_favorites: {},
  experiments: { show_original_kanban: true },
};

vi.mock("../ipc", () =>
  mockIpc({
    readGlobalSettings: async () => globalSettings,
    writeGlobalSettings: vi.fn(async (next: GlobalSettings) => next),
  }),
);

vi.mock("../sync/settings", async (actual) => (await import("../test/settingsHooks")).settingsHooks(await actual()));

import * as ipc from "../ipc";
import { Settings } from "./Settings";

const mcp: McpStatus = { binary_path: "", host_args: [] };

beforeEach(() => {
  fakeSettings.reset();
  fakeSettings.serve("/r", (overrides) => effectiveOf(globalSettings, overrides));
});

afterEach(() => {
  cleanup();
  vi.mocked(ipc.writeGlobalSettings).mockClear();
});

describe("Settings experimental features", () => {
  it("keeps Canvas off until opted in, and leaves the Kanban flag alone", async () => {
    render(
      <Settings
        mcp={mcp}
        activeRepo="/r"
        knownRepos={["/r"]}
        appearance={DEFAULT_APPEARANCE}
        onAppearanceChange={() => {}}
        onGlobalSettingsChange={() => {}}
        onNotificationsChange={() => {}}
        initialSection="appearance"
      />,
    );

    const checkbox = (await screen.findByRole("checkbox", { name: /^Canvas/ })) as HTMLInputElement;
    expect(checkbox.checked).toBe(false);
    expect(screen.queryByRole("checkbox", { name: /^Chat/ })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: /Original Kanban/ })).toBeNull();
    fireEvent.click(checkbox);

    await waitFor(() => expect(ipc.writeGlobalSettings).toHaveBeenCalled());
    const saved = vi.mocked(ipc.writeGlobalSettings).mock.calls[0][0] as GlobalSettings;
    expect(saved.experiments?.show_canvas).toBe(true);
    expect(saved.experiments?.show_original_kanban).toBe(true);
  });

  it("always shows the Chat settings section, and Grid views only while Canvas is on", async () => {
    render(
      <Settings
        mcp={mcp}
        activeRepo="/r"
        knownRepos={["/r"]}
        appearance={DEFAULT_APPEARANCE}
        onAppearanceChange={() => {}}
        onGlobalSettingsChange={() => {}}
        onNotificationsChange={() => {}}
        initialSection="views.chat"
      />,
    );

    // Canvas is off by default: the Chat view part is there, the Grid views part is not.
    const checkbox = (await screen.findByRole("checkbox", { name: /^Canvas/ })) as HTMLInputElement;
    expect(screen.getByRole("button", { name: "Chat view" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Grid views" })).toBeNull();
    fireEvent.click(checkbox);
    expect(await screen.findByRole("button", { name: "Grid views" })).toBeTruthy();
  });

  it("does not offer a Grok API key or a daemon toggle", async () => {
    render(
      <Settings
        mcp={mcp}
        activeRepo="/r"
        knownRepos={["/r"]}
        appearance={DEFAULT_APPEARANCE}
        onAppearanceChange={() => {}}
        onGlobalSettingsChange={() => {}}
        onNotificationsChange={() => {}}
        initialSection="system.experimental"
      />,
    );

    expect(await screen.findByRole("checkbox", { name: /^Canvas/ })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: /PI durable/ })).toBeNull();
    expect(screen.queryByLabelText("Grok API key")).toBeNull();
  });
});
