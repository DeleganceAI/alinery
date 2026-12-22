import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  APPEARANCE_EVENT,
  ARTIFACT_FONT_MAX,
  ARTIFACT_FONT_MIN,
  ARTIFACT_VIEWER_MAX_SCREEN_FRACTION,
  ARTIFACT_VIEWER_WIDTH_DEFAULT,
  ARTIFACT_VIEWER_WIDTH_MAX,
  ARTIFACT_VIEWER_WIDTH_MIN,
  accentTokens,
  applyAppearance,
  clampArtifactViewerWidth,
  contrastRatio,
  DEFAULT_ACCENT_COLOR,
  DEFAULT_APPEARANCE,
  normalizeAppearance,
  normalizeChatView,
  resolvedTheme,
  TERMINAL_FONT_MAX,
  TERMINAL_FONT_MIN,
  UI_SCALE_STEPS,
} from "./appearance";
import type { AppearancePrefs } from "./types";

const prefs = (over: Partial<AppearancePrefs> = {}): AppearancePrefs => ({ ...DEFAULT_APPEARANCE, ...over });

describe("normalizeAppearance", () => {
  it("defaults older startup preferences to Chat and preserves valid choices", () => {
    expect(normalizeAppearance(prefs({ startup_view: undefined })).startup_view).toBe("chat");
    expect(normalizeAppearance(prefs({ startup_view: "sessions" })).startup_view).toBe("sessions");
    expect(normalizeAppearance(prefs({ home_token_rate: undefined })).home_token_rate).toBe(true);
    expect(normalizeAppearance(prefs({ home_token_rate: false })).home_token_rate).toBe(false);
    expect(normalizeAppearance(prefs({ startup_view: "grid:custom" })).startup_view).toBe("grid:custom");
    expect(normalizeAppearance({ ...prefs(), startup_view: "invalid" } as unknown as AppearancePrefs).startup_view).toBe("chat");
  });

  it("snaps ui_scale to the nearest allowed step", () => {
    expect(normalizeAppearance(prefs({ ui_scale: 1.1 })).ui_scale).toBe(1.125);
    expect(normalizeAppearance(prefs({ ui_scale: 0.9 })).ui_scale).toBe(0.875);
    expect(normalizeAppearance(prefs({ ui_scale: 999 })).ui_scale).toBe(UI_SCALE_STEPS[UI_SCALE_STEPS.length - 1]);
    expect(normalizeAppearance(prefs({ ui_scale: -5 })).ui_scale).toBe(UI_SCALE_STEPS[0]);
  });

  it("leaves an exact scale step alone", () => {
    for (const step of UI_SCALE_STEPS) expect(normalizeAppearance(prefs({ ui_scale: step })).ui_scale).toBe(step);
  });

  it("clamps font sizes into range and rounds them", () => {
    expect(normalizeAppearance(prefs({ terminal_font_size: 2 })).terminal_font_size).toBe(TERMINAL_FONT_MIN);
    expect(normalizeAppearance(prefs({ terminal_font_size: 999 })).terminal_font_size).toBe(TERMINAL_FONT_MAX);
    expect(normalizeAppearance(prefs({ terminal_font_size: 12.6 })).terminal_font_size).toBe(13);
    expect(normalizeAppearance(prefs({ artifact_font_size: 0 })).artifact_font_size).toBe(ARTIFACT_FONT_MIN);
    expect(normalizeAppearance(prefs({ artifact_font_size: 500 })).artifact_font_size).toBe(ARTIFACT_FONT_MAX);
  });

  it("clamps artifact viewer width into range and rounds it", () => {
    expect(normalizeAppearance(prefs({ artifact_viewer_width: 100 })).artifact_viewer_width).toBe(ARTIFACT_VIEWER_WIDTH_MIN);
    expect(normalizeAppearance(prefs({ artifact_viewer_width: 9999 })).artifact_viewer_width).toBe(ARTIFACT_VIEWER_WIDTH_MAX);
    expect(normalizeAppearance(prefs({ artifact_viewer_width: 480.6 })).artifact_viewer_width).toBe(481);
  });

  it("falls back to defaults for non-finite numbers", () => {
    expect(normalizeAppearance(prefs({ ui_scale: Number.NaN })).ui_scale).toBe(DEFAULT_APPEARANCE.ui_scale);
    expect(normalizeAppearance(prefs({ terminal_font_size: Number.NaN })).terminal_font_size).toBe(DEFAULT_APPEARANCE.terminal_font_size);
    expect(normalizeAppearance(prefs({ artifact_font_size: Number.POSITIVE_INFINITY })).artifact_font_size).toBe(DEFAULT_APPEARANCE.artifact_font_size);
    expect(normalizeAppearance(prefs({ artifact_viewer_width: Number.NaN })).artifact_viewer_width).toBe(ARTIFACT_VIEWER_WIDTH_DEFAULT);
    expect(normalizeAppearance({ ...prefs(), artifact_viewer_width: undefined }).artifact_viewer_width).toBe(ARTIFACT_VIEWER_WIDTH_DEFAULT);
  });

  it("normalizes a valid accent and rejects invalid values", () => {
    expect(normalizeAppearance(prefs({ accent_color: "  #5566BF " })).accent_color).toBe("#5566bf");
    expect(normalizeAppearance(prefs({ accent_color: "blue" })).accent_color).toBe(DEFAULT_APPEARANCE.accent_color);
  });

  it("preserves valid custom accent colors", () => {
    expect(normalizeAppearance(prefs({ accent_color: "#38459D" })).accent_color).toBe("#38459d");
    expect(normalizeAppearance(prefs({ accent_color: "#5566BF" })).accent_color).toBe("#5566bf");
  });

  it("drops legacy preset colors instead of reviving a third theme", () => {
    const legacy = { ...prefs({ mode: "light" }), colors: { primary: "#ff00ff" } } as AppearancePrefs;
    expect(normalizeAppearance(legacy)).toEqual(prefs({ mode: "light", ava_chat: normalizeChatView({}) }));
    expect(normalizeAppearance(legacy)).not.toHaveProperty("colors");
  });

  it("gives an absent or null ava_chat the Chat defaults", () => {
    expect(normalizeAppearance(prefs()).ava_chat).toEqual(normalizeChatView({}));
    expect(normalizeAppearance({ ...prefs(), ava_chat: null } as unknown as AppearancePrefs).ava_chat).toEqual(normalizeChatView({}));
  });

  it("round-trips a saved ava_chat without touching the flat chat_* fields", () => {
    const ava_chat = normalizeChatView({ chat_show_thinking: true, chat_show_meta: false, chat_rail_density: "dense", chat_max_width: "600", chat_font_size: 18 });
    const normalized = normalizeAppearance(prefs({ chat_max_width: "1200", chat_font_size: 12, ava_chat }));
    expect(normalized.ava_chat).toEqual(ava_chat);
    expect(normalized.chat_max_width).toBe("1200");
    expect(normalized.chat_font_size).toBe(12);
    expect(normalized.chat_show_thinking).toBe(false);
    expect(normalizeAppearance(normalized)).toEqual(normalized);
  });

  it("coerces junk inside ava_chat without letting it leak into the flat fields", () => {
    const junk = { chat_show_thinking: "yes", chat_show_meta: "no", chat_rail_density: "huge", chat_max_width: "9999", chat_font_size: Number.NaN, chat_rail_font_size: 999 };
    const normalized = normalizeAppearance(prefs({ ava_chat: junk as unknown as AppearancePrefs["ava_chat"] }));
    expect(normalized.ava_chat).toEqual({ ...normalizeChatView({}), chat_rail_font_size: 22 });
    expect(normalized.chat_show_meta).toBe(true);
    expect(normalized.chat_rail_font_size).toBe(DEFAULT_APPEARANCE.chat_rail_font_size);
  });

  it("is idempotent", () => {
    const once = normalizeAppearance(prefs({ ui_scale: 1.1, terminal_font_size: 99 }));
    expect(normalizeAppearance(once)).toEqual(once);
  });
});

describe("normalizeChatView", () => {
  const chatKeys = (source: object) =>
    Object.keys(source)
      .filter((key) => key.startsWith("chat_"))
      .sort();

  it("defaults an empty object to the chat_* defaults and nothing else", () => {
    const view = normalizeChatView({});
    expect(chatKeys(view)).toEqual(chatKeys(DEFAULT_APPEARANCE));
    expect(Object.keys(view).sort()).toEqual(chatKeys(view));
    for (const key of chatKeys(view)) expect(view[key as keyof typeof view]).toBe(DEFAULT_APPEARANCE[key as keyof AppearancePrefs]);
  });

  it("keeps valid values", () => {
    const valid = {
      chat_show_thinking: true,
      chat_expand_thinking: true,
      chat_show_tools: true,
      chat_expand_tools: true,
      chat_show_harness: false,
      chat_show_turn_markers: true,
      chat_show_subagent_rows: false,
      chat_show_subagent_drawer: false,
      chat_auto_collapse_thinking: false,
      chat_auto_compaction: false,
      chat_compaction_basis: "tokens",
      chat_compaction_percent: 40,
      chat_compaction_tokens: 50_000,
      chat_auto_scroll: false,
      chat_rail_density: "comfortable",
      chat_font_size: 18,
      chat_rail_font_size: 15,
      chat_show_meta: false,
      chat_show_composer_hints: false,
      chat_max_width: "none",
      chat_show_date: false,
      chat_show_time: false,
      chat_show_actor_labels: false,
      chat_show_agent_bubbles: false,
      chat_show_block_copy_buttons: false,
      chat_show_copy_buttons: false,
    } as const;
    expect(normalizeChatView(valid)).toEqual(valid);
  });

  it("falls back to defaults for junk values", () => {
    const junk = {
      chat_show_thinking: "yes",
      chat_show_harness: "no",
      chat_rail_density: "huge",
      chat_max_width: "9999",
      chat_font_size: Number.NaN,
      chat_rail_font_size: "big",
    } as unknown as Partial<AppearancePrefs>;
    expect(normalizeChatView(junk)).toEqual(normalizeChatView({}));
  });

  it("clamps the compaction limit", () => {
    expect(normalizeChatView({ chat_compaction_basis: "tokens", chat_compaction_percent: 0, chat_compaction_tokens: 99_000_000 })).toMatchObject({
      chat_compaction_basis: "tokens",
      chat_compaction_percent: 1,
      chat_compaction_tokens: 10_000_000,
    });
    expect(normalizeChatView({ chat_compaction_basis: "loud" as "percent" })).toMatchObject({ chat_compaction_basis: "percent", chat_compaction_percent: 80 });
  });

  it("clamps out-of-range font sizes", () => {
    expect(normalizeChatView({ chat_font_size: 2, chat_rail_font_size: 2 })).toMatchObject({ chat_font_size: 10, chat_rail_font_size: 10 });
    expect(normalizeChatView({ chat_font_size: 99, chat_rail_font_size: 99 })).toMatchObject({ chat_font_size: 22, chat_rail_font_size: 22 });
  });

  it("drops non-chat fields when handed a whole AppearancePrefs", () => {
    expect(chatKeys(normalizeChatView(prefs({ mode: "dark", ui_scale: 1.5 })))).toEqual(Object.keys(normalizeChatView({})).sort());
    expect(normalizeChatView(prefs({ mode: "dark", ui_scale: 1.5 }))).not.toHaveProperty("mode");
  });
});

describe("clampArtifactViewerWidth", () => {
  it("keeps the default inside a typical window", () => {
    expect(clampArtifactViewerWidth(ARTIFACT_VIEWER_WIDTH_DEFAULT, 1440)).toBe(ARTIFACT_VIEWER_WIDTH_DEFAULT);
  });

  it("caps at 60 percent of the window", () => {
    expect(clampArtifactViewerWidth(800, 1000)).toBe(600);
  });

  it("never goes below the minimum pane width", () => {
    expect(clampArtifactViewerWidth(10, 1440)).toBe(ARTIFACT_VIEWER_WIDTH_MIN);
  });

  it("does not apply a viewport cap when no screen width is known", () => {
    expect(clampArtifactViewerWidth(ARTIFACT_VIEWER_WIDTH_MAX, Number.POSITIVE_INFINITY)).toBe(ARTIFACT_VIEWER_WIDTH_MAX);
  });
});

describe("artifact pane CSS tokens", () => {
  const css = readFileSync("src/theme.css", "utf8");
  const root = css.slice(css.indexOf(":root {"), css.indexOf(':root[data-theme="light"]'));
  const token = (name: string): string => {
    const match = root.match(new RegExp(`--${name}: ([^;]+);`));
    if (!match) throw new Error(`--${name} not found in :root`);
    return match[1].trim();
  };

  it("matches the JS min width and screen fraction", () => {
    expect(token("artifact-pane-min")).toBe(`${ARTIFACT_VIEWER_WIDTH_MIN}px`);
    expect(token("artifact-pane-max-fraction")).toBe(`${ARTIFACT_VIEWER_MAX_SCREEN_FRACTION * 100}vw`);
  });
});

describe("repo switcher floor (#144)", () => {
  const css = readFileSync("src/theme.css", "utf8");
  const start = css.indexOf(".repo-switcher {");
  const rule = css.slice(start, css.indexOf("}", start));

  it("grows with --ui-scale above 1x and holds its 1x value below", () => {
    // The trigger chrome is fixed px; a floor that shrank at 0.75x/0.875x would squeeze the trigger below it and collapse the status dot.
    expect(rule).toMatch(/min-width: calc\(var\(--control-h\) \+ 64px \* max\(1, var\(--ui-scale\)\)\);/);
  });

  it("makes room for both add buttons when Add remote repository is shown", () => {
    const pair = css.slice(css.indexOf(".repo-switcher:has(.repo-add ~ .repo-add) {"));
    expect(pair.slice(0, pair.indexOf("}"))).toMatch(/min-width: calc\(2 \* var\(--control-h\) \+ 64px \* max\(1, var\(--ui-scale\)\)\);/);
  });
});

describe("applyAppearance", () => {
  beforeEach(() => {
    applyAppearance({ ...DEFAULT_APPEARANCE, mode: "dark" });
  });

  it("does not dispatch when only artifact viewer width changes", () => {
    const spy = vi.spyOn(window, "dispatchEvent");
    applyAppearance({ ...DEFAULT_APPEARANCE, mode: "dark", artifact_viewer_width: 480 });
    expect(spy.mock.calls.filter(([ev]) => ev instanceof Event && ev.type === APPEARANCE_EVENT)).toHaveLength(0);
    spy.mockRestore();
  });

  it("dispatches when theme tokens change", () => {
    const spy = vi.spyOn(window, "dispatchEvent");
    applyAppearance({ ...DEFAULT_APPEARANCE, mode: "light" });
    expect(spy.mock.calls.filter(([ev]) => ev instanceof Event && ev.type === APPEARANCE_EVENT).length).toBeGreaterThan(0);
    spy.mockRestore();
  });

  it("dispatches when only the accent changes", () => {
    const spy = vi.spyOn(window, "dispatchEvent");
    applyAppearance({ ...DEFAULT_APPEARANCE, mode: "dark", accent_color: "#e11d48" });
    expect(spy.mock.calls.filter(([ev]) => ev instanceof Event && ev.type === APPEARANCE_EVENT).length).toBeGreaterThan(0);
    spy.mockRestore();
  });

  it("dispatches when only artifact font size changes", () => {
    const spy = vi.spyOn(window, "dispatchEvent");
    applyAppearance({ ...DEFAULT_APPEARANCE, mode: "dark", artifact_font_size: 16 });
    expect(spy.mock.calls.filter(([ev]) => ev instanceof Event && ev.type === APPEARANCE_EVENT).length).toBeGreaterThan(0);
    spy.mockRestore();
  });

  it("clamps chat font size and normalizes rail density", () => {
    expect(normalizeAppearance(prefs({ chat_font_size: 9 })).chat_font_size).toBe(10);
    expect(normalizeAppearance(prefs({ chat_font_size: 30 })).chat_font_size).toBe(22);
    expect(normalizeAppearance(prefs({ chat_rail_density: "dense" })).chat_rail_density).toBe("dense");
    expect(normalizeAppearance(prefs({ chat_rail_density: "normal" })).chat_rail_density).toBe("normal");
    expect(normalizeAppearance(prefs({ chat_rail_density: "comfortable" })).chat_rail_density).toBe("comfortable");
    expect(normalizeAppearance({ ...prefs(), chat_rail_density: "compact" as AppearancePrefs["chat_rail_density"] }).chat_rail_density).toBe("normal");
    expect(normalizeAppearance({ ...prefs(), chat_rail_density: "loud" as AppearancePrefs["chat_rail_density"] }).chat_rail_density).toBe("normal");
    expect(normalizeAppearance(prefs({ chat_rail_font_size: 9 })).chat_rail_font_size).toBe(10);
    expect(normalizeAppearance({ ...prefs(), chat_show_actor_labels: true, chat_show_agent_bubbles: true, chat_show_copy_buttons: true })).toMatchObject({
      chat_show_actor_labels: true,
      chat_show_agent_bubbles: true,
      chat_show_copy_buttons: true,
    });
    // Missing preferences use the defaults without overriding saved false values.
    expect(
      normalizeAppearance({
        ...prefs(),
        chat_show_actor_labels: undefined,
        chat_show_agent_bubbles: undefined,
        chat_show_block_copy_buttons: undefined,
        chat_show_copy_buttons: undefined,
      }),
    ).toMatchObject({
      chat_show_actor_labels: true,
      chat_show_agent_bubbles: true,
      chat_show_block_copy_buttons: true,
      chat_show_copy_buttons: true,
    });
  });

  it("defaults requested journal chrome on when keys are absent", () => {
    expect(
      normalizeAppearance({
        ...prefs(),
        chat_show_thinking: undefined,
        chat_show_tools: undefined,
        chat_show_turn_markers: undefined,
        chat_show_subagent_rows: undefined,
        chat_show_date: undefined,
        chat_show_time: undefined,
      } as AppearancePrefs),
    ).toMatchObject({
      chat_show_thinking: false,
      chat_show_tools: false,
      chat_show_turn_markers: false,
      chat_show_subagent_rows: true,
      chat_show_date: true,
      chat_show_time: true,
      chat_show_harness: true,
      chat_show_subagent_drawer: true,
      chat_rail_density: "normal",
    });
  });

  it("normalizes chat max width and stamp toggles", () => {
    expect(normalizeAppearance(prefs({ chat_max_width: "600" })).chat_max_width).toBe("600");
    expect(normalizeAppearance(prefs({ chat_max_width: "none" })).chat_max_width).toBe("none");
    expect(normalizeAppearance({ ...prefs(), chat_max_width: "loud" as AppearancePrefs["chat_max_width"] }).chat_max_width).toBe("900");
    expect(normalizeAppearance(prefs({ chat_show_date: false, chat_show_time: false }))).toMatchObject({ chat_show_date: false, chat_show_time: false });
    expect(normalizeAppearance({ ...prefs(), chat_show_date: undefined, chat_show_time: undefined })).toMatchObject({ chat_show_date: true, chat_show_time: true });
    expect(normalizeAppearance(prefs({ chat_show_date: true, chat_show_time: true }))).toMatchObject({ chat_show_date: true, chat_show_time: true });
  });

  it("defaults session view to chat", () => {
    expect(normalizeAppearance(prefs()).session_default_view).toBe("chat");
    expect(normalizeAppearance(prefs({ session_default_view: "terminal" })).session_default_view).toBe("terminal");
    expect(normalizeAppearance({ ...prefs(), session_default_view: "loud" as AppearancePrefs["session_default_view"] }).session_default_view).toBe("chat");
  });

  it("does not dispatch when only terminal font size changes", () => {
    const spy = vi.spyOn(window, "dispatchEvent");
    applyAppearance({ ...DEFAULT_APPEARANCE, mode: "dark", terminal_font_size: 18 });
    expect(spy.mock.calls.filter(([ev]) => ev instanceof Event && ev.type === APPEARANCE_EVENT)).toHaveLength(0);
    spy.mockRestore();
  });
});

describe("accentTokens", () => {
  it("keeps the royal blue base while making it readable in both themes", () => {
    expect(accentTokens(DEFAULT_ACCENT_COLOR, "dark")).toEqual({ base: "#315bff", readable: "#587aff", onAccent: "#0a0a0a" });
    expect(accentTokens(DEFAULT_ACCENT_COLOR, "light")).toEqual({ base: "#315bff", readable: "#315bff", onAccent: "#ffffff" });
  });

  it("darkens a pale custom accent for light surfaces", () => {
    expect(accentTokens("#ffff00", "light").readable).not.toBe("#ffff00");
  });
});

describe("contrast (WCAG AA)", () => {
  // Assert real ratios against the tokens theme.css actually ships; parsing the
  // file keeps appearance.ts's surface list and theme.css from drifting apart.
  // cwd-relative: jsdom rewrites import.meta.url to an http URL
  const css = readFileSync("src/theme.css", "utf8");
  const lightStart = css.indexOf(':root[data-theme="light"]');
  const blocks = {
    dark: css.slice(css.indexOf(":root {"), lightStart),
    light: css.slice(lightStart, css.indexOf("}", lightStart)),
  };
  const themes = ["dark", "light"] as const;
  const surfaces = ["canvas", "surface", "surface-subtle"] as const;
  const token = (theme: (typeof themes)[number], name: string): string => {
    const match = blocks[theme].match(new RegExp(`--${name}: (#[0-9a-f]{6});`));
    if (!match) throw new Error(`--${name} not found in ${theme} tokens`);
    return match[1];
  };
  const rule = (selector: string): string => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
    if (!match) throw new Error(`${selector} rule not found`);
    return match[1];
  };

  it("anchors the contrast helper to known ratios", () => {
    expect(contrastRatio("#ffffff", "#000000")).toBeCloseTo(21, 5);
    expect(contrastRatio("#808080", "#808080")).toBe(1);
  });

  it("derives accents readable on every surface, with a readable label on solid accent", () => {
    for (const theme of themes) {
      for (const base of [DEFAULT_ACCENT_COLOR, "#808080", "#ffff00", "#7c3aed", "#e11d48"]) {
        const { readable, onAccent } = accentTokens(base, theme);
        for (const surface of surfaces) {
          expect(contrastRatio(readable, token(theme, surface)), `${base} (${theme}) vs --${surface}`).toBeGreaterThanOrEqual(4.5);
        }
        expect(contrastRatio(onAccent, readable), `on-accent for ${base} (${theme})`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("keeps the static --accent/--on-accent tokens AA on every surface", () => {
    for (const theme of themes) {
      const accent = token(theme, "accent");
      for (const surface of surfaces) {
        expect(contrastRatio(accent, token(theme, surface)), `--accent (${theme}) vs --${surface}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(contrastRatio(token(theme, "on-accent"), accent), `--on-accent (${theme})`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps agent reply prose AAA on every surface", () => {
    for (const theme of themes) {
      for (const surface of surfaces) {
        expect(contrastRatio(token(theme, "text-reading"), token(theme, surface)), `--text-reading (${theme}) vs --${surface}`).toBeGreaterThanOrEqual(7);
      }
    }
  });

  it("keeps --text-faint AA on hover and inset surfaces", () => {
    for (const theme of themes) {
      for (const surface of surfaces) {
        expect(contrastRatio(token(theme, "text-faint"), token(theme, surface)), `--text-faint (${theme}) vs --${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("keeps standard, danger, and focus roles visible on the app surface", () => {
    for (const theme of themes) {
      const surface = token(theme, "surface");
      const accent = token(theme, "accent");
      const danger = token(theme, "danger");
      const dangerHoverLabel = theme === "light" ? "#ffffff" : token(theme, "on-accent");

      expect(contrastRatio(token(theme, "on-accent"), accent), `standard label (${theme})`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(accent, surface), `standard boundary (${theme})`).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(danger, surface), `danger label and boundary (${theme})`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(dangerHoverLabel, danger), `danger hover label (${theme})`).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(accent, surface), `focus indicator (${theme})`).toBeGreaterThanOrEqual(3);
    }
  });

  it("themes the terminal from the resolved appearance with readable default text", () => {
    for (const theme of themes) {
      const background = token(theme, "terminal-bg");
      const foreground = token(theme, "terminal-fg");

      expect(background, `terminal background (${theme})`).toBe(token(theme, "canvas"));
      expect(foreground, `terminal foreground (${theme})`).toBe(token(theme, "text"));
      expect(contrastRatio(foreground, background), `terminal text (${theme})`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("separates app-surface drawer chrome from the terminal canvas", () => {
    expect(rule(".terminal-drawer")).toMatch(/background:\s*var\(--terminal-bg\);/);
    expect(rule(".terminal-drawer-chrome")).toMatch(/background:\s*var\(--surface\);/);
  });

  // The browser paints a number field's spinner in the page's colour scheme. With none
  // declared it draws the light-mode one, which is black arrows on a dark field.
  it("declares a colour scheme for number fields so the spinner follows the theme", () => {
    // Dark is the default token set in this file, so the light scheme is the override.
    expect(rule('input[type="number"]')).toMatch(/color-scheme:\s*dark;/);
    expect(rule(':root[data-theme="light"] input[type="number"]')).toMatch(/color-scheme:\s*light;/);
  });
});

describe("resolvedTheme", () => {
  it("follows the OS in system mode", () => {
    expect(resolvedTheme(prefs({ mode: "system" }), true)).toBe("dark");
    expect(resolvedTheme(prefs({ mode: "system" }), false)).toBe("light");
  });

  it("lets explicit Light and Dark override the OS", () => {
    expect(resolvedTheme(prefs({ mode: "light" }), true)).toBe("light");
    expect(resolvedTheme(prefs({ mode: "dark" }), false)).toBe("dark");
  });

  it("treats a missing or unknown mode as System", () => {
    expect(normalizeAppearance({ ...prefs(), mode: undefined }).mode).toBe("system");
    expect(normalizeAppearance({ ...prefs(), mode: "neon" as AppearancePrefs["mode"] }).mode).toBe("system");
  });
});
