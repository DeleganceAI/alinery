import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { HotkeyBar } from "./HotkeyBar";
import { MAC_USER_AGENT, WINDOWS_USER_AGENT, withUserAgent } from "./test/userAgent";
import type { DaemonStatus } from "./types";

vi.mock("./ipc", async () => (await import("./test/mockIpc")).mockIpc());

const daemon: DaemonStatus = {
  reachable: false,
  mode: "local",
  alive: 0,
  busy: 0,
  waiting_for_input: 0,
  waiting_for_approval: 0,
  idle: 0,
  unknown: 0,
  exited: 0,
  total: 0,
  extra_lanes: 0,
  stale_lanes: 0,
  repo: "",
  build_drift: false,
  conflict: null,
  repo_busy: false,
  host_guard_warning: false,
};

describe("HotkeyBar runtime status", () => {
  it("keeps the footer identity minimal and exposes power-user status", () => {
    const html = renderToStaticMarkup(<HotkeyBar view="list" daemon={daemon} />);
    expect(html).toContain(">Alinery</span>");
    expect(html).toContain('class="live down"');
    expect(html).toContain("Daemon");
    expect(html).not.toContain("<details");
    expect(html).not.toContain("<summary");
    expect(html).not.toContain("Alinery Dev");
  });

  it("prints the running app version next to the identity", () => {
    const html = renderToStaticMarkup(<HotkeyBar view="list" daemon={daemon} version="0.11.0" />);
    expect(html).toContain('class="footer-version"');
    expect(html).toContain("v0.11.0");
  });

  it("omits the version block until the version has loaded", () => {
    const html = renderToStaticMarkup(<HotkeyBar view="list" daemon={daemon} />);
    expect(html).not.toContain("footer-version");
  });

  it("hides keyboard hints before a repository is selected", () => {
    const html = renderToStaticMarkup(<HotkeyBar view="list" daemon={daemon} showHints={false} />);
    expect(html).not.toContain('class="keys"');
    expect(html).not.toContain("Search");
  });
});

describe("HotkeyBar view hints", () => {
  it("shows Home navigation and work shortcuts without task actions", () => {
    const restore = withUserAgent(MAC_USER_AGENT);
    try {
      const html = renderToStaticMarkup(<HotkeyBar view="home" daemon={daemon} />);
      for (const hint of ["⌘K</b>Search", "⌘N</b>Create", "j / k</b>Down/up", "tab</b>Work", "↵</b>Open"]) expect(html).toContain(hint);
      expect(html).not.toContain("Archive");
      expect(html).not.toContain("Duplicate");
    } finally {
      restore();
    }
  });

  it("shows the active Grid view's assigned shortcut", () => {
    const html = renderToStaticMarkup(<HotkeyBar view="grid" daemon={daemon} gridViewName="Triage" gridViewShortcut="⌘5" />);
    expect(html).toContain("⌘5");
    expect(html).toContain("Triage");
    expect(html).not.toContain("</b>Grid");
  });

  it("advertises only the assigned view shortcut ranges", () => {
    const restore = withUserAgent(MAC_USER_AGENT);
    try {
      const html = renderToStaticMarkup(<HotkeyBar view="settings" daemon={daemon} />);
      expect(html).toContain("⌘1–6, 8–9");
    } finally {
      restore();
    }
  });

  it("names the platform's own command key instead of ⌘", () => {
    const restore = withUserAgent(WINDOWS_USER_AGENT);
    try {
      const html = renderToStaticMarkup(<HotkeyBar view="list" daemon={daemon} />);
      expect(html).toContain("CtrlD");
      expect(html).not.toContain("⌘");
    } finally {
      restore();
    }
  });
});

describe("HotkeyBar duplicate task hints", () => {
  it.each(["list", "task"])("advertises Command+D in the %s context", (view) => {
    const restore = withUserAgent(MAC_USER_AGENT);
    try {
      const html = renderToStaticMarkup(<HotkeyBar view={view} daemon={daemon} />);
      expect(html).toContain("⌘D");
      expect(html).toContain("Duplicate");
    } finally {
      restore();
    }
  });

  it.each(["settings", "sessions", "create", "createSession", "session", "reviewHandoff"])("does not advertise duplicate in the %s context", (view) => {
    const html = renderToStaticMarkup(<HotkeyBar view={view} daemon={daemon} />);
    expect(html).not.toContain("⌘D");
    expect(html).not.toContain("Duplicate");
  });
});
