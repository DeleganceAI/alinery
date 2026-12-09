import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APPEARANCE } from "../appearance";
import { mockIpc } from "../test/mockIpc";
import { effectiveOf, fakeSettings, pickScope } from "../test/settingsHooks";
import { Toast } from "../toast";
import type { GlobalSettings, RemoteSettingsSyncFailure } from "../types";
import type { McpStatus } from "../useMcpStatus";

const baseGlobal: GlobalSettings = {
  custom_system_prompt: "Saved system text\n",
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
  github: { token: "keep-token-unrelated" },
  defaults: { harness: "claude", model: "model-a", playbook: { scope: "bundled", key: "superdevelop" }, draft_autosave: true },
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
  telemetry: { enabled: true, prompted: true, install_id: "", endpoint: "https://telemetry.alinery.ai" },
  updates: { check_enabled: true },
};

const mocks = vi.hoisted(() => ({
  writeGlobalSettings: vi.fn(),
  confirmDiscardSettingsDraft: vi.fn(),
  onGlobalSettingsRemoteSync: vi.fn(),
}));
let savedGlobal = structuredClone(baseGlobal);
let remoteSyncHandler: ((failures: RemoteSettingsSyncFailure[]) => void) | undefined;

vi.mock("../ipc", () =>
  mockIpc({
    readGlobalSettings: async () => savedGlobal,
    writeGlobalSettings: mocks.writeGlobalSettings,
    onGlobalSettingsRemoteSync: mocks.onGlobalSettingsRemoteSync,
  }),
);
vi.mock("../confirm", () => ({ confirmDanger: vi.fn(async () => true) }));
vi.mock("./settingsDraftGuard", async (actual) => ({
  ...(await actual<typeof import("./settingsDraftGuard")>()),
  confirmDiscardSettingsDraft: mocks.confirmDiscardSettingsDraft,
}));
vi.mock("../sync/settings", async (actual) => (await import("../test/settingsHooks")).settingsHooks(await actual()));

import { Settings } from "./Settings";

const mcp: McpStatus = { binary_path: "", host_args: [] };
const explanation =
  "Prepended to chat and playbook agents and sent to model providers on local repositories and configured connected SSH hosts. Takes effect on the next turn. Do not enter secrets. Clear the text and Save to disable it for future turns; clearing does not erase past session records. Closing the window or quitting the app discards an unsaved custom prompt draft.";

function renderPrompt(onSettingsDraftChange = vi.fn(), remoteHostLabels?: Record<string, string>) {
  const utils = render(
    <>
      <Settings
        mcp={mcp}
        activeRepo="/repo"
        knownRepos={["/repo", "/other"]}
        appearance={DEFAULT_APPEARANCE}
        onAppearanceChange={() => {}}
        onNotificationsChange={() => {}}
        onCustomSystemPromptDirtyChange={onSettingsDraftChange}
        remoteHostLabels={remoteHostLabels}
        initialSection="agents.systemPrompt"
      />
      <Toast />
    </>,
  );
  return { ...utils, onSettingsDraftChange };
}

function promptInput(): HTMLTextAreaElement {
  return screen.getByLabelText("Custom system prompt") as HTMLTextAreaElement;
}

function saveButton(): HTMLButtonElement {
  return screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
}

beforeEach(() => {
  savedGlobal = structuredClone(baseGlobal);
  remoteSyncHandler = undefined;
  mocks.writeGlobalSettings.mockReset().mockImplementation(async (next: GlobalSettings) => {
    savedGlobal = next;
    return next;
  });
  mocks.confirmDiscardSettingsDraft.mockReset().mockResolvedValue(false);
  mocks.onGlobalSettingsRemoteSync.mockReset().mockImplementation((handler: (failures: RemoteSettingsSyncFailure[]) => void) => {
    remoteSyncHandler = handler;
    return () => {};
  });
  fakeSettings.reset();
  fakeSettings.serve("/repo", (overrides) => effectiveOf(baseGlobal, overrides));
  fakeSettings.serve("/other", (overrides) => effectiveOf(baseGlobal, overrides));
});

afterEach(cleanup);

describe("custom system prompt editor", () => {
  // Every test here carries an explicit 60_000 ms timeout: a slow runner overruns vitest's 5 s
  // default mid-test and fails an otherwise healthy run (scripts/check.sh gives the daemon suite
  // 30 s for the same reason). A full-suite run under machine load stretched these tests up to
  // ~20x, which overran a 20 s budget; 60 s covers that stretch.
  it("places the deep-linked section between Providers and Playbooks and marks its rail anchor", async () => {
    renderPrompt();
    await waitFor(() => expect(promptInput().value).toBe("Saved system text\n"));
    const agents = document.querySelector<HTMLElement>('[data-group="agents"]');
    if (!agents) throw new Error("Agents settings group is missing");
    const anchors = [...agents.querySelectorAll<HTMLElement>("[data-anchor]")].map((element) => element.dataset.anchor);
    expect(anchors.indexOf("agents.providers")).toBeLessThan(anchors.indexOf("agents.systemPrompt"));
    expect(anchors.indexOf("agents.systemPrompt")).toBeLessThan(anchors.indexOf("agents.playbooks"));
    expect(screen.getByRole("button", { name: "Custom system prompt" }).getAttribute("aria-current")).toBe("location");
  }, 60_000);

  it("renders the exact explanation in global scope, the full plan repeated, saves multiline text exactly, and preserves unrelated fields", async () => {
    const { onSettingsDraftChange } = renderPrompt();
    await waitFor(() => expect(promptInput().value).toBe("Saved system text\n"));
    expect(screen.getByText(explanation)).toBeTruthy();
    expect(saveButton().disabled).toBe(true);
    const draft = "  First line\nSecond line\n\nEnd  ";
    fireEvent.change(promptInput(), { target: { value: draft } });
    expect(promptInput().value).toBe(draft);
    expect(mocks.writeGlobalSettings).not.toHaveBeenCalled();
    expect(onSettingsDraftChange).toHaveBeenLastCalledWith(true);
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.writeGlobalSettings).toHaveBeenCalledTimes(1));
    const saved = mocks.writeGlobalSettings.mock.calls[0][0] as GlobalSettings;
    expect(saved.custom_system_prompt).toBe(draft);
    expect({ ...saved, custom_system_prompt: "" }).toEqual({ ...baseGlobal, custom_system_prompt: "" });
    await waitFor(() => expect(onSettingsDraftChange).toHaveBeenLastCalledWith(false));
    expect(saveButton().disabled).toBe(true);
  }, 60_000);

  it("shows the global explanation in repository scope and sends the same global save payload", async () => {
    renderPrompt();
    await waitFor(() => expect(promptInput().value).toBe("Saved system text\n"));
    await pickScope("/repo");
    expect(screen.getByText(explanation)).toBeTruthy();
    expect(screen.getByText("This value is global and Save applies to every repository.")).toBeTruthy();
    fireEvent.change(promptInput(), { target: { value: "repository-scope draft\n\n" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.writeGlobalSettings).toHaveBeenCalledWith(expect.objectContaining({ custom_system_prompt: "repository-scope draft\n\n" })));
    await waitFor(() => expect(saveButton().disabled).toBe(true));
  }, 60_000);

  it("does not trim whitespace for validation, allows clearing, and rejects over-length text without autosaving", async () => {
    renderPrompt();
    await waitFor(() => expect(promptInput().value).toBe("Saved system text\n"));
    fireEvent.change(promptInput(), { target: { value: " " } });
    expect(saveButton().disabled).toBe(false);
    fireEvent.change(promptInput(), { target: { value: "x".repeat(20_001) } });
    expect(screen.getByText("20001 / 20000")).toBeTruthy();
    expect(screen.getByText("The custom system prompt must be no more than 20,000 characters.").getAttribute("role")).toBe("alert");
    expect(saveButton().disabled).toBe(true);
    expect(mocks.writeGlobalSettings).not.toHaveBeenCalled();
    const exactLimit = "x".repeat(20_000);
    fireEvent.change(promptInput(), { target: { value: exactLimit } });
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.writeGlobalSettings).toHaveBeenCalledTimes(1));
    expect(mocks.writeGlobalSettings.mock.calls[0][0].custom_system_prompt).toBe(exactLimit);
    await waitFor(() => expect(saveButton().disabled).toBe(true));
    fireEvent.change(promptInput(), { target: { value: "" } });
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.writeGlobalSettings).toHaveBeenCalledTimes(2));
    expect(mocks.writeGlobalSettings).toHaveBeenLastCalledWith(expect.objectContaining({ custom_system_prompt: "" }));
  }, 60_000);

  it("counts characters, not UTF-16 code units: an exact 20,000-character astral draft saves and 20,001 is refused", async () => {
    renderPrompt();
    await waitFor(() => expect(promptInput().value).toBe("Saved system text\n"));
    // 19,999 BMP characters plus one astral character is 20,000 characters but 20,001 UTF-16 code units.
    const exactLimit = "x".repeat(19_999) + "🙂";
    fireEvent.change(promptInput(), { target: { value: exactLimit } });
    expect(screen.getByText("20000 / 20000")).toBeTruthy();
    expect(screen.getByText("20000 of 20,000 characters")).toBeTruthy();
    expect(screen.queryByText("The custom system prompt must be no more than 20,000 characters.")).toBeNull();
    expect(saveButton().disabled).toBe(false);
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.writeGlobalSettings).toHaveBeenCalledTimes(1));
    expect(mocks.writeGlobalSettings.mock.calls[0][0].custom_system_prompt).toBe(exactLimit);
    await waitFor(() => expect(saveButton().disabled).toBe(true));

    fireEvent.change(promptInput(), { target: { value: `${exactLimit}🙂` } });
    expect(screen.getByText("20001 / 20000")).toBeTruthy();
    expect(screen.getByText("20001 of 20,000 characters")).toBeTruthy();
    expect(screen.getByText("The custom system prompt must be no more than 20,000 characters.").getAttribute("role")).toBe("alert");
    expect(saveButton().disabled).toBe(true);
    expect(promptInput().value).toBe(`${exactLimit}🙂`);
    expect(mocks.writeGlobalSettings).toHaveBeenCalledTimes(1);
  }, 60_000);

  it("leaves a failed save's draft untouched and keeps navigation protection enabled", async () => {
    mocks.writeGlobalSettings.mockRejectedValueOnce(new Error("local write failed"));
    const { onSettingsDraftChange } = renderPrompt();
    await waitFor(() => expect(promptInput().value).toBe("Saved system text\n"));
    fireEvent.change(promptInput(), { target: { value: "do not lose this draft" } });
    fireEvent.click(saveButton());
    expect(await screen.findByText(/Couldn't save settings: Error: local write failed/)).toBeTruthy();
    expect(promptInput().value).toBe("do not lose this draft");
    expect(onSettingsDraftChange).toHaveBeenLastCalledWith(true);
    expect(saveButton().disabled).toBe(false);
    expect(mocks.writeGlobalSettings).toHaveBeenCalledTimes(1);
  }, 60_000);

  it("preserves newer typing through a deferred successful Save and can save it next", async () => {
    let resolveSave: ((saved: GlobalSettings) => void) | undefined;
    mocks.writeGlobalSettings.mockImplementationOnce(
      (next: GlobalSettings) =>
        new Promise<GlobalSettings>((resolve) => {
          resolveSave = resolve;
          savedGlobal = next;
        }),
    );
    const { onSettingsDraftChange } = renderPrompt();
    await waitFor(() => expect(promptInput().value).toBe("Saved system text\n"));
    fireEvent.change(promptInput(), { target: { value: "first submitted draft" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.writeGlobalSettings).toHaveBeenCalledTimes(1));
    fireEvent.change(promptInput(), { target: { value: "newer unsaved typing" } });
    resolveSave?.(structuredClone(savedGlobal));
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    expect(promptInput().value).toBe("newer unsaved typing");
    expect(onSettingsDraftChange).toHaveBeenLastCalledWith(true);

    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.writeGlobalSettings).toHaveBeenCalledTimes(2));
    expect(mocks.writeGlobalSettings.mock.calls[1][0].custom_system_prompt).toBe("newer unsaved typing");
    await waitFor(() => expect(onSettingsDraftChange).toHaveBeenLastCalledWith(false));
    expect(promptInput().value).toBe("newer unsaved typing");
  }, 60_000);

  it("stays dirty during a pending Save, protects scope navigation, and retains the draft after rejection", async () => {
    let rejectSave: ((error: Error) => void) | undefined;
    mocks.writeGlobalSettings.mockImplementationOnce(
      () =>
        new Promise<GlobalSettings>((_resolve, reject) => {
          rejectSave = reject;
        }),
    );
    const { onSettingsDraftChange } = renderPrompt();
    await waitFor(() => expect(promptInput().value).toBe("Saved system text\n"));
    fireEvent.change(promptInput(), { target: { value: "pending exact draft" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.writeGlobalSettings).toHaveBeenCalledTimes(1));
    expect(onSettingsDraftChange).toHaveBeenLastCalledWith(true);

    fireEvent.change(screen.getByLabelText("Editing"), { target: { value: "/repo" } });
    await waitFor(() => expect(mocks.confirmDiscardSettingsDraft).toHaveBeenCalledTimes(1));
    expect((screen.getByLabelText("Editing") as HTMLSelectElement).value).toBe("");
    expect(promptInput().value).toBe("pending exact draft");

    rejectSave?.(new Error("deferred local failure"));
    expect(await screen.findByText(/Couldn't save settings: Error: deferred local failure/)).toBeTruthy();
    expect(promptInput().value).toBe("pending exact draft");
    expect(onSettingsDraftChange).toHaveBeenLastCalledWith(true);
    expect(saveButton().disabled).toBe(false);
  }, 60_000);

  it("rebases a queued unrelated write around a rejected prompt Save", async () => {
    let rejectSave: ((error: Error) => void) | undefined;
    mocks.writeGlobalSettings.mockImplementationOnce(
      () =>
        new Promise<GlobalSettings>((_resolve, reject) => {
          rejectSave = reject;
        }),
    );
    const { onSettingsDraftChange } = renderPrompt();
    await waitFor(() => expect(promptInput().value).toBe("Saved system text\n"));
    fireEvent.change(promptInput(), { target: { value: "rejected prompt B" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.writeGlobalSettings).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("checkbox", { name: "Check for updates" }));
    rejectSave?.(new Error("prompt write rejected"));

    await waitFor(() => expect(mocks.writeGlobalSettings).toHaveBeenCalledTimes(2));
    const queued = mocks.writeGlobalSettings.mock.calls[1][0] as GlobalSettings;
    expect(queued.custom_system_prompt).toBe("Saved system text\n");
    expect(queued.updates.check_enabled).toBe(false);
    await waitFor(() => expect(savedGlobal.updates.check_enabled).toBe(false));
    expect(savedGlobal.custom_system_prompt).toBe("Saved system text\n");
    expect(promptInput().value).toBe("rejected prompt B");
    expect(onSettingsDraftChange).toHaveBeenLastCalledWith(true);
  }, 60_000);

  it("keeps a successful prompt Save in a queued unrelated write", async () => {
    let resolveSave: ((saved: GlobalSettings) => void) | undefined;
    mocks.writeGlobalSettings.mockImplementationOnce(
      (next: GlobalSettings) =>
        new Promise<GlobalSettings>((resolve) => {
          resolveSave = resolve;
          savedGlobal = next;
        }),
    );
    const { onSettingsDraftChange } = renderPrompt();
    await waitFor(() => expect(promptInput().value).toBe("Saved system text\n"));
    fireEvent.change(promptInput(), { target: { value: "durable prompt B" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.writeGlobalSettings).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("checkbox", { name: "Check for updates" }));
    const first = mocks.writeGlobalSettings.mock.calls[0][0] as GlobalSettings;
    resolveSave?.(first);

    await waitFor(() => expect(mocks.writeGlobalSettings).toHaveBeenCalledTimes(2));
    const queued = mocks.writeGlobalSettings.mock.calls[1][0] as GlobalSettings;
    expect(queued.custom_system_prompt).toBe("durable prompt B");
    expect(queued.updates.check_enabled).toBe(false);
    await waitFor(() => expect(savedGlobal.updates.check_enabled).toBe(false));
    expect(savedGlobal.custom_system_prompt).toBe("durable prompt B");
    expect(promptInput().value).toBe("durable prompt B");
    expect(onSettingsDraftChange).toHaveBeenLastCalledWith(false);
  }, 60_000);

  it("does not let a failed older Save overwrite newer editing", async () => {
    let rejectSave: ((error: Error) => void) | undefined;
    mocks.writeGlobalSettings.mockImplementationOnce(
      () =>
        new Promise<GlobalSettings>((_resolve, reject) => {
          rejectSave = reject;
        }),
    );
    const { onSettingsDraftChange } = renderPrompt();
    await waitFor(() => expect(promptInput().value).toBe("Saved system text\n"));
    fireEvent.change(promptInput(), { target: { value: "older request" } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(mocks.writeGlobalSettings).toHaveBeenCalledTimes(1));
    fireEvent.change(promptInput(), { target: { value: "newer editing" } });
    rejectSave?.(new Error("older request failed"));
    expect(await screen.findByText(/older request failed/)).toBeTruthy();
    expect(promptInput().value).toBe("newer editing");
    expect(onSettingsDraftChange).toHaveBeenLastCalledWith(true);
  }, 60_000);

  it("retains the draft through unrelated global saves and changes drafted only by the textarea", async () => {
    const { onSettingsDraftChange } = renderPrompt();
    await waitFor(() => expect(promptInput().value).toBe("Saved system text\n"));
    fireEvent.change(promptInput(), { target: { value: "private working draft" } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Check for updates" }));
    await waitFor(() => expect(mocks.writeGlobalSettings).toHaveBeenCalledTimes(1));
    expect(mocks.writeGlobalSettings.mock.calls[0][0].custom_system_prompt).toBe("Saved system text\n");
    expect(promptInput().value).toBe("private working draft");
    expect(onSettingsDraftChange).toHaveBeenLastCalledWith(true);
  }, 60_000);

  it("shows terminal host failures under their configured labels, falling back to host ids, without diagnostics, then clears them on a successful sync event", async () => {
    renderPrompt(vi.fn(), { builder: "MPB LEAH", remote: "Workshop Mac" });
    await waitFor(() => expect(remoteSyncHandler).toBeDefined());
    act(() =>
      remoteSyncHandler?.([
        { host_id: "builder", error: "private diagnostic" },
        { host_id: "remote", error: "second private diagnostic" },
        { host_id: "unlabeled", error: "third private diagnostic" },
      ]),
    );
    expect(screen.getByText("Couldn’t update 3 configured SSH hosts: MPB LEAH, Workshop Mac, unlabeled. Local settings were saved.")).toBeTruthy();
    expect(screen.queryByText("second private diagnostic")).toBeNull();
    expect(screen.getByText("These hosts will update when reconnected.")).toBeTruthy();
    expect(screen.queryByText("private diagnostic")).toBeNull();
    act(() => remoteSyncHandler?.([]));
    expect(screen.queryByText("These hosts will update when reconnected.")).toBeNull();
  }, 60_000);

  it("keeps the scope and draft on cancel, does not write, and resets only after an accepted scope change", async () => {
    renderPrompt();
    await waitFor(() => expect(promptInput().value).toBe("Saved system text\n"));
    fireEvent.change(promptInput(), { target: { value: "draft to protect" } });
    fireEvent.change(screen.getByLabelText("Editing"), { target: { value: "/repo" } });
    await waitFor(() => expect(mocks.confirmDiscardSettingsDraft).toHaveBeenCalledTimes(1));
    expect((screen.getByLabelText("Editing") as HTMLSelectElement).value).toBe("");
    expect(promptInput().value).toBe("draft to protect");
    expect(mocks.writeGlobalSettings).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("Search settings"), { target: { value: "custom system" } });
    fireEvent.change(screen.getByLabelText("Search settings"), { target: { value: "" } });
    expect(promptInput().value).toBe("draft to protect");
    mocks.confirmDiscardSettingsDraft.mockResolvedValueOnce(true);
    fireEvent.change(screen.getByLabelText("Editing"), { target: { value: "/repo" } });
    await waitFor(() => expect((screen.getByLabelText("Editing") as HTMLSelectElement).value).toBe("/repo"));
    await waitFor(() => expect(promptInput().value).toBe("Saved system text\n"));
    expect(mocks.writeGlobalSettings).not.toHaveBeenCalled();
  }, 60_000);
});
