import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APPEARANCE, normalizeChatView } from "../appearance";
import { mockIpc } from "../test/mockIpc";
import { fakeSettings, pickScope } from "../test/settingsHooks";
import type { AppearancePrefs, GlobalSettings, RepoOverrides, ScopedSettings } from "../types";
import type { McpStatus } from "../useMcpStatus";

const baseGlobal: GlobalSettings = {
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
  defaults: { harness: "vinculum", model: "", playbook: { scope: "bundled", key: "superdevelop" }, draft_autosave: false },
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
  // The Chat settings section only exists while the experimental Chat tab is on.
  experiments: { show_chat: true },
};

// A repo scope on top of `global`: `overrides` is what the repo file holds, and each field's provenance follows it.
function scopedFor(global: GlobalSettings, overrides: RepoOverrides): ScopedSettings {
  const thinking = overrides.defaults.thinking;
  const editor = overrides.defaults.editor;
  return {
    global,
    overrides,
    effective: {
      notifications: global.notifications,
      github: global.github,
      defaults: { ...global.defaults, thinking: thinking ?? global.defaults.thinking, editor: editor ?? global.defaults.editor },
      provenance: {
        github_token: "global",
        defaults: {
          harness: "global",
          model: "global",
          thinking: thinking == null ? "global" : "repository",
          editor: editor == null ? "global" : "repository",
          playbook: "global",
          draft_autosave: "global",
        },
      },
      backup: global.backup,
      telemetry: global.telemetry,
    },
  };
}

const mocks = vi.hoisted(() => ({
  writeGlobalSettings: vi.fn(),
  readGlobalSettings: vi.fn(),
  writeAppearance: vi.fn(),
  confirmDanger: vi.fn(),
  askConfirm: vi.fn(),
}));

vi.mock("../ipc", () =>
  mockIpc({
    readGlobalSettings: mocks.readGlobalSettings,
    writeGlobalSettings: mocks.writeGlobalSettings,
    getVersion: async () => "0.0.0",
    writeAppearance: mocks.writeAppearance,
  }),
);

vi.mock("../sync/settings", async (actual) => (await import("../test/settingsHooks")).settingsHooks(await actual()));
vi.mock("../sync/hooks", () => ({ useLiveSessionsByRepo: () => ({}) }));
vi.mock("../sync/storage", () => ({ useBackupBusy: () => false }));
vi.mock("../confirm", () => ({ confirmDanger: mocks.confirmDanger, askConfirm: mocks.askConfirm }));

vi.mock("./ProviderSetupDialog", () => ({
  ProviderSetupDialog: ({ onPick, onClose }: { onPick?: (model: string) => void; onClose: () => void }) => (
    <div>
      <button type="button" onClick={() => onPick?.("openai/gpt-5")}>
        Pick GPT-5
      </button>
      <button type="button" onClick={onClose}>
        Close picker
      </button>
    </div>
  ),
}));

import { Settings } from "./Settings";

const mcp: McpStatus = { binary_path: "", host_args: [] };

const ANCHOR = { harness: "agents", sessionsView: "views.sessions", chat: "views.chat" } as const;

function renderSection(section: keyof typeof ANCHOR, appearance: AppearancePrefs = DEFAULT_APPEARANCE) {
  render(
    <Settings
      mcp={mcp}
      activeRepo="/r"
      knownRepos={["/r"]}
      appearance={appearance}
      onAppearanceChange={() => {}}
      onNotificationsChange={() => {}}
      initialSection={ANCHOR[section]}
    />,
  );
}

// Every group renders on one page, so Session chat and Chat view both hold the same controls: query inside one.
async function partOf(section: keyof typeof ANCHOR) {
  const find = () => document.querySelector<HTMLElement>(`[data-anchor="${ANCHOR[section]}"]`);
  await waitFor(() => expect(find()).not.toBeNull());
  return within(find() as HTMLElement);
}

const renderHarnessSection = () => renderSection("harness");

function lastSavedAppearance(): AppearancePrefs {
  return mocks.writeAppearance.mock.calls[mocks.writeAppearance.mock.calls.length - 1]?.[0];
}

beforeEach(() => {
  mocks.writeGlobalSettings.mockReset().mockImplementation(async (next: GlobalSettings) => next);
  mocks.readGlobalSettings.mockReset().mockResolvedValue(baseGlobal);
  fakeSettings.reset();
  fakeSettings.serve("/r", (overrides) => scopedFor(baseGlobal, overrides).effective);
  vi.stubGlobal("localStorage", {
    getItem: vi.fn(() => null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
    clear: vi.fn(),
  });
  mocks.writeAppearance.mockReset().mockImplementation(async (appearance: typeof DEFAULT_APPEARANCE) => ({ active_repo: "/r", known_repos: ["/r"], appearance }));
  mocks.confirmDanger.mockReset().mockResolvedValue(true);
  mocks.askConfirm.mockReset().mockResolvedValue("update");
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Harness settings model default", () => {
  it("does not offer a leftover claude model as the Vinculum default", async () => {
    mocks.readGlobalSettings.mockResolvedValue({
      ...baseGlobal,
      defaults: { harness: "claude", model: "sonnet", playbook: { scope: "bundled", key: "superdevelop" }, draft_autosave: false },
    });
    renderHarnessSection();
    await waitFor(() => expect((screen.getByLabelText("Model") as HTMLInputElement).value).toBe(""));
  });

  it("stamps defaults.harness as vinculum when a model is picked", async () => {
    mocks.readGlobalSettings.mockResolvedValue({ ...baseGlobal, defaults: { ...baseGlobal.defaults, harness: "claude", model: "sonnet" } });
    renderHarnessSection();
    fireEvent.click(await screen.findByRole("combobox", { name: "Model" }));
    fireEvent.click(await screen.findByRole("button", { name: "Pick GPT-5" }));
    await waitFor(() => expect(mocks.writeGlobalSettings).toHaveBeenCalled());
    const saved = mocks.writeGlobalSettings.mock.calls[mocks.writeGlobalSettings.mock.calls.length - 1][0] as GlobalSettings;
    expect(saved.defaults.harness).toBe("vinculum");
    expect(saved.defaults.model).toBe("openai/gpt-5");
    expect((screen.getByRole("combobox", { name: "Model" }) as HTMLInputElement).value).toBe("openai/gpt-5");
  });

  it("does not write an override merely by opening the picker", async () => {
    renderHarnessSection();
    const trigger = await screen.findByRole("combobox", { name: "Model" });
    fireEvent.click(trigger);
    fireEvent.blur(trigger);
    fireEvent.click(await screen.findByRole("button", { name: "Close picker" }));
    expect(mocks.writeGlobalSettings).not.toHaveBeenCalled();
    expect(fakeSettings.writes).toEqual([]);
  });
});

describe("Harness settings thinking default", () => {
  // By role: in a repo scope the label also holds the badge's "Use global value" button, which label text queries match too.
  const thinkingSelect = async () => {
    const summary = await screen.findByText("Session preferences");
    if (!summary.closest("details")?.open) fireEvent.click(summary);
    return (await screen.findByRole("combobox", { name: /Default thinking level/ })) as HTMLSelectElement;
  };

  it("shows high while the setting is unset", async () => {
    renderHarnessSection();
    const select = await thinkingSelect();
    expect(select.value).toBe("high");
    expect(Array.from(select.options, (option) => option.value)).toEqual(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);
  });

  it("shows high for a stored value the daemon would not launch with", async () => {
    mocks.readGlobalSettings.mockResolvedValue({ ...baseGlobal, defaults: { ...baseGlobal.defaults, thinking: "turbo" } });
    renderHarnessSection();
    expect((await thinkingSelect()).value).toBe("high");
  });

  it("shows a stored valid value", async () => {
    mocks.readGlobalSettings.mockResolvedValue({ ...baseGlobal, defaults: { ...baseGlobal.defaults, thinking: "medium" } });
    renderHarnessSection();
    expect((await thinkingSelect()).value).toBe("medium");
  });

  it("writes a global change as defaults.thinking", async () => {
    renderHarnessSection();
    fireEvent.change(await thinkingSelect(), { target: { value: "low" } });
    await waitFor(() => expect(mocks.writeGlobalSettings).toHaveBeenCalled());
    const saved = mocks.writeGlobalSettings.mock.calls[mocks.writeGlobalSettings.mock.calls.length - 1][0] as GlobalSettings;
    expect(saved.defaults.thinking).toBe("low");
    expect(saved.defaults.model).toBe("");
    expect(fakeSettings.writes).toEqual([]);
  });

  it("writes a repo change as a repository override and labels it", async () => {
    renderHarnessSection();
    await pickScope("/r");
    const field = async () => (await thinkingSelect()).closest(".field") as HTMLElement;
    expect(within(await field()).getByText("Global")).toBeTruthy();
    const shown = fakeSettings.current("/r")?.revision;
    fireEvent.change(await thinkingSelect(), { target: { value: "low" } });
    await waitFor(() => expect(fakeSettings.writes).toHaveLength(1));
    const { repo, overrides, expected } = fakeSettings.writes[0];
    expect(repo).toBe("/r");
    expect(expected).toBe(shown); // the revision the view was showing is sent back, so a write over a newer row is refused
    expect(overrides.defaults.thinking).toBe("low");
    expect(mocks.writeGlobalSettings).not.toHaveBeenCalled();
    await waitFor(async () => expect(within(await field()).getByText(/Repository override/)).toBeTruthy());
    expect((await thinkingSelect()).value).toBe("low");
  });
});

describe("Harness settings read and edit", () => {
  const editorSelect = async () => {
    const summary = await screen.findByText("Session preferences");
    if (!summary.closest("details")?.open) fireEvent.click(summary);
    return (await screen.findByRole("combobox", { name: /Default read and edit/ })) as HTMLSelectElement;
  };

  it("shows exact replacement unless the stored value is hashline", async () => {
    renderHarnessSection();
    const select = await editorSelect();
    expect(select.value).toBe("replace");
    expect(Array.from(select.options, (option) => option.value)).toEqual(["replace", "hashline"]);
  });

  it("shows hashline only for that exact stored value", async () => {
    mocks.readGlobalSettings.mockResolvedValue({ ...baseGlobal, defaults: { ...baseGlobal.defaults, editor: "hashline" } });
    renderHarnessSection();
    expect((await editorSelect()).value).toBe("hashline");
  });

  it("treats any other stored value as exact replacement", async () => {
    mocks.readGlobalSettings.mockResolvedValue({ ...baseGlobal, defaults: { ...baseGlobal.defaults, editor: "anchors" } });
    renderHarnessSection();
    expect((await editorSelect()).value).toBe("replace");
  });

  it("writes a global change as defaults.editor", async () => {
    renderHarnessSection();
    fireEvent.change(await editorSelect(), { target: { value: "hashline" } });
    await waitFor(() => expect(mocks.writeGlobalSettings).toHaveBeenCalled());
    const saved = mocks.writeGlobalSettings.mock.calls[mocks.writeGlobalSettings.mock.calls.length - 1][0] as GlobalSettings;
    expect(saved.defaults.editor).toBe("hashline");
    expect(fakeSettings.writes).toEqual([]);
  });

  it("writes a repo change as a repository override and labels it", async () => {
    renderHarnessSection();
    await pickScope("/r");
    const field = async () => (await editorSelect()).closest(".field") as HTMLElement;
    expect(within(await field()).getByText("Global")).toBeTruthy();
    fireEvent.change(await editorSelect(), { target: { value: "hashline" } });
    await waitFor(() => expect(fakeSettings.writes).toHaveLength(1));
    expect(fakeSettings.writes[0].overrides.defaults.editor).toBe("hashline");
    expect(mocks.writeGlobalSettings).not.toHaveBeenCalled();
    await waitFor(async () => expect(within(await field()).getByText(/Repository override/)).toBeTruthy());
    expect((await editorSelect()).value).toBe("hashline");
  });
});

describe("Sessions view and Chat tabs", () => {
  // Each tab edits its own copy: the Sessions view writes the flat chat_* fields, Chat writes ava_chat.
  const avaChat = normalizeChatView({ chat_max_width: "600", chat_font_size: 18, chat_show_copy_buttons: true });
  const split: AppearancePrefs = { ...DEFAULT_APPEARANCE, chat_max_width: "1200", chat_font_size: 12, chat_show_copy_buttons: true, ava_chat: avaChat };

  it.each(["sessionsView", "chat"] as const)("%s checks labels, reply bubbles, and block copying when preferences are absent", async (section) => {
    const missing = { chat_show_actor_labels: undefined, chat_show_agent_bubbles: undefined, chat_show_block_copy_buttons: undefined };
    renderSection(section, { ...DEFAULT_APPEARANCE, ...missing, ava_chat: missing });
    for (const label of [/Show You \/ Agent labels/, /Show agent reply bubbles/, /Show block copy buttons/]) {
      expect(((await (await partOf(section)).findByLabelText(label)) as HTMLInputElement).checked).toBe(true);
    }
  });

  it.each(["sessionsView", "chat"] as const)("%s preserves unchecked labels, reply bubbles, and block copying", async (section) => {
    const disabled = { chat_show_actor_labels: false, chat_show_agent_bubbles: false, chat_show_block_copy_buttons: false };
    renderSection(section, { ...DEFAULT_APPEARANCE, ...disabled, ava_chat: disabled });
    for (const label of [/Show You \/ Agent labels/, /Show agent reply bubbles/, /Show block copy buttons/]) {
      expect(((await (await partOf(section)).findByLabelText(label)) as HTMLInputElement).checked).toBe(false);
    }
  });

  it("Sessions view persists the copy button toggle into the flat chat_* fields and leaves ava_chat untouched", async () => {
    renderSection("sessionsView", split);
    const toggle = await (await partOf("sessionsView")).findByLabelText(/Show copy buttons/);
    expect((toggle as HTMLInputElement).checked).toBe(true);
    fireEvent.click(toggle);
    await waitFor(() => expect(mocks.writeAppearance).toHaveBeenCalled());
    const saved = lastSavedAppearance();
    expect(saved).toMatchObject({ chat_show_copy_buttons: false, chat_max_width: "1200", chat_font_size: 12 });
    expect(saved.ava_chat).toEqual(avaChat);
  });

  it("Chat renders its own values, not the flat chat_* fields", async () => {
    renderSection("chat", { ...split, chat_show_copy_buttons: false, chat_max_width: "none" });
    expect(((await (await partOf("chat")).findByLabelText(/Show copy buttons/)) as HTMLInputElement).checked).toBe(true);
    expect((await partOf("chat")).getByRole("button", { name: "600px" }).getAttribute("aria-pressed")).toBe("true");
    expect((await partOf("chat")).getByRole("button", { name: "None" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("Chat persists a toggle into ava_chat and leaves the flat chat_* fields untouched", async () => {
    renderSection("chat", split);
    fireEvent.click(await (await partOf("chat")).findByLabelText(/Show copy buttons/));
    await waitFor(() => expect(mocks.writeAppearance).toHaveBeenCalled());
    const saved = lastSavedAppearance();
    expect(saved.ava_chat).toEqual({ ...avaChat, chat_show_copy_buttons: false });
    expect(saved).toMatchObject({ chat_show_copy_buttons: true, chat_max_width: "1200", chat_font_size: 12 });
  });

  it("Chat persists a choice card into ava_chat only", async () => {
    renderSection("chat", split);
    fireEvent.click(await (await partOf("chat")).findByRole("button", { name: "Dense" }));
    await waitFor(() => expect(mocks.writeAppearance).toHaveBeenCalled());
    const saved = lastSavedAppearance();
    expect(saved.ava_chat?.chat_rail_density).toBe("dense");
    expect(saved.chat_rail_density).toBe("normal");
  });

  it("Chat falls back to the defaults when ava_chat was never saved", async () => {
    renderSection("chat", { ...DEFAULT_APPEARANCE, chat_show_copy_buttons: false });
    expect(((await (await partOf("chat")).findByLabelText(/Show copy buttons/)) as HTMLInputElement).checked).toBe(true);
    expect((await partOf("chat")).getByRole("button", { name: "900px" }).getAttribute("aria-pressed")).toBe("true");
  });
});

describe("Auto-compaction limit", () => {
  // The real app feeds the saved appearance back in; a stateless prop would hide the
  // round trip this test is about.
  function LiveSettings({ initial }: { initial: AppearancePrefs }) {
    const [appearance, setAppearance] = useState(initial);
    return (
      <Settings mcp={mcp} activeRepo="/r" knownRepos={["/r"]} appearance={appearance} onAppearanceChange={setAppearance} onNotificationsChange={() => {}} initialSection="agents" />
    );
  }

  // The limit lives under Session defaults, not in the chat view's own settings.
  const defaultsPart = async () => {
    const find = () => document.querySelector<HTMLElement>('[data-anchor="agents.defaults"]');
    await waitFor(() => expect(find()).not.toBeNull());
    return within(find() as HTMLElement);
  };

  const percentField = async () => (await (await defaultsPart()).findByLabelText("Compaction percent of context")) as HTMLInputElement;

  it("retypes 100 to 30 without a keystroke snapping back to the maximum", async () => {
    render(<LiveSettings initial={{ ...DEFAULT_APPEARANCE, chat_compaction_basis: "percent", chat_compaction_percent: 100 }} />);
    const percent = await percentField();
    expect(percent.value).toBe("100");
    act(() => percent.focus());
    // Backspace all the way to empty, then type 30. Nothing may clamp mid-edit: the old
    // behaviour turned the empty field into 1 and "130" into 100 on the second digit.
    for (const text of ["10", "1", "", "3", "30"]) {
      fireEvent.change(percent, { target: { value: text } });
      expect(percent.value).toBe(text);
    }
    act(() => percent.blur());
    await waitFor(() => expect(lastSavedAppearance().chat_compaction_percent).toBe(30));
    expect(percent.value).toBe("30");
  });

  it("clamps a typed 130 to 100 when the field is left, not while typing", async () => {
    render(<LiveSettings initial={{ ...DEFAULT_APPEARANCE, chat_compaction_basis: "percent", chat_compaction_percent: 80 }} />);
    const percent = await percentField();
    act(() => percent.focus());
    fireEvent.change(percent, { target: { value: "130" } });
    expect(percent.value).toBe("130");
    act(() => percent.blur());
    await waitFor(() => expect(lastSavedAppearance().chat_compaction_percent).toBe(100));
    expect(percent.value).toBe("100");
  });

  it("leaves the saved percent alone when the field is emptied", async () => {
    render(<LiveSettings initial={{ ...DEFAULT_APPEARANCE, chat_compaction_basis: "percent", chat_compaction_percent: 40 }} />);
    const percent = await percentField();
    act(() => percent.focus());
    fireEvent.change(percent, { target: { value: "" } });
    act(() => percent.blur());
    expect(percent.value).toBe("40");
    expect(mocks.writeAppearance).not.toHaveBeenCalled();
  });

  it("takes a token ceiling the same way", async () => {
    render(<LiveSettings initial={{ ...DEFAULT_APPEARANCE, chat_compaction_basis: "percent" }} />);
    const part = await defaultsPart();
    fireEvent.click(await part.findByRole("button", { name: "Tokens" }));
    const tokens = (await part.findByLabelText("Compaction token count")) as HTMLInputElement;
    expect(tokens.value).toBe("128000");
    act(() => tokens.focus());
    for (const text of ["12800", "1280", "128", "1280", "1280000"]) {
      fireEvent.change(tokens, { target: { value: text } });
      expect(tokens.value).toBe(text);
    }
    act(() => tokens.blur());
    await waitFor(() => expect(lastSavedAppearance().chat_compaction_tokens).toBe(1_280_000));
  });
});

describe("Harness providers", () => {
  it("does not offer a Vinculum update", async () => {
    renderHarnessSection();
    expect(await screen.findByRole("button", { name: "Providers & accounts" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Update Vinculum" })).toBeNull();
    expect(screen.queryByText(/Update available:/)).toBeNull();
    expect(screen.queryByText(/Installed:/)).toBeNull();
    expect(screen.getByLabelText("Model")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Stop all sessions/ })).toBeTruthy();
  });
});
