import { describe, expect, it } from "vitest";
import { DEFAULT_GRID_VIEW_ID } from "./gridViews";
import { resolveStartupView, startupViewOptions } from "./startupView";

describe("startup view", () => {
  it.each([undefined, "", "unknown", "grid:", "grid:deleted"])("opens Chat for missing or unavailable preference %s", (saved) => {
    expect(resolveStartupView(saved)).toEqual({ kind: "chat" });
  });

  it("opens the configured canvas by ID after renaming or reordering it", () => {
    const global = {
      experiments: { show_canvas: true },
      grid_views: [
        { id: "other", name: "Other", slot: 1 },
        { id: "work", name: "Renamed canvas", slot: 2 },
      ],
    };
    expect(resolveStartupView("grid:work", global)).toEqual({ kind: "grid", gridViewId: "work" });
    expect(startupViewOptions(global)).toContainEqual({ value: "grid:work", label: "Renamed canvas", view: { kind: "grid", gridViewId: "work" } });
    expect(resolveStartupView(`grid:${DEFAULT_GRID_VIEW_ID}`, { experiments: { show_canvas: true } })).toEqual({ kind: "grid", gridViewId: DEFAULT_GRID_VIEW_ID });
  });

  it("offers no Canvas until the Canvas experiment is on", () => {
    expect(startupViewOptions().some((option) => option.value.startsWith("grid:"))).toBe(false);
    expect(resolveStartupView(`grid:${DEFAULT_GRID_VIEW_ID}`)).toEqual({ kind: "chat" });
    expect(resolveStartupView(`grid:${DEFAULT_GRID_VIEW_ID}`, { experiments: { show_canvas: false } })).toEqual({ kind: "chat" });
  });

  it("opens Chat without a flag, and never the retired Kanban tab", () => {
    expect(resolveStartupView("chat")).toEqual({ kind: "chat" });
    expect(resolveStartupView("chat", { experiments: { show_chat: false } })).toEqual({ kind: "chat" });
    expect(resolveStartupView("kanban")).toEqual({ kind: "chat" });
    expect(resolveStartupView("kanban", { experiments: { show_original_kanban: true } })).toEqual({ kind: "chat" });
    expect(startupViewOptions({ experiments: { show_original_kanban: true } }).map((option) => option.value)).not.toContain("kanban");
    expect(resolveStartupView("kanban", { experiments: { show_original_kanban: false } })).toEqual({ kind: "chat" });
  });

  it.each(["home", "list", "sessions", "notifications", "playbooks", "settings"])("opens the selected %s view", (kind) => {
    expect(resolveStartupView(kind)).toEqual({ kind });
  });
});
