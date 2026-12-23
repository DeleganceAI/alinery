import { describe, expect, it } from "vitest";
import {
  DEFAULT_GRID_VIEW_ID,
  gridViewShortcut,
  MAX_GRID_VIEWS,
  nextGridViewName,
  normalizeGridViews,
  resolveGridTopLevelRoute,
  trailingTabDigit,
  withGridViewSlots,
} from "./gridViews";
import { MAC_USER_AGENT, WINDOWS_USER_AGENT, withUserAgent } from "./test/userAgent";
import { commandKeyLabel } from "./useHotkeys";

describe("Grid view definitions", () => {
  it("seeds exactly one Canvas view for missing or invalid settings", () => {
    expect(normalizeGridViews(undefined)).toEqual([{ id: DEFAULT_GRID_VIEW_ID, name: "Canvas", slot: 1 }]);
    expect(normalizeGridViews([{ id: "", name: "  ", slot: 0 }])).toEqual([{ id: DEFAULT_GRID_VIEW_ID, name: "Canvas", slot: 1 }]);
  });

  it("migrates only the built-in default label and preserves custom labels", () => {
    expect(
      normalizeGridViews([
        { id: DEFAULT_GRID_VIEW_ID, name: "Kanban+", slot: 1 },
        { id: "custom", name: "Roadmap", slot: 2 },
      ]),
    ).toEqual([
      { id: DEFAULT_GRID_VIEW_ID, name: "Canvas", slot: 1 },
      { id: "custom", name: "Roadmap", slot: 2 },
    ]);
    expect(normalizeGridViews([{ id: DEFAULT_GRID_VIEW_ID, name: "My board", slot: 1 }])).toEqual([{ id: DEFAULT_GRID_VIEW_ID, name: "My board", slot: 1 }]);
    expect(normalizeGridViews([{ id: "custom", name: "Kanban+", slot: 1 }])).toEqual([{ id: "custom", name: "Kanban+", slot: 1 }]);
  });

  it.each([
    [
      { id: DEFAULT_GRID_VIEW_ID, name: "Kanban+", slot: 1 },
      { id: "custom", name: "Canvas", slot: 2 },
    ],
    [
      { id: "custom", name: "canvas", slot: 1 },
      { id: DEFAULT_GRID_VIEW_ID, name: "Kanban+", slot: 2 },
    ],
  ])("preserves both saved views when the new default label would collide (%#)", (...views) => {
    expect(normalizeGridViews(views)).toEqual(views);
  });

  it("sorts explicit slots, trims labels, removes duplicates, and caps at three", () => {
    const normalized = normalizeGridViews([
      { id: "third", name: " Third ", slot: 3 },
      { id: "first", name: "First", slot: 1 },
      { id: "second", name: "Second", slot: 2 },
      { id: "fourth", name: "Fourth", slot: 4 },
      { id: "duplicate", name: "first", slot: 5 },
    ]);

    expect(normalized).toEqual([
      { id: "first", name: "First", slot: 1 },
      { id: "second", name: "Second", slot: 2 },
      { id: "third", name: "Third", slot: 3 },
    ]);
    expect(normalized).toHaveLength(MAX_GRID_VIEWS);
  });

  it("reassigns slots on reorder without changing IDs and chooses a neutral new label", () => {
    const views = [
      { id: "b", name: "Planning", slot: 2 },
      { id: "a", name: "Canvas", slot: 1 },
    ];
    expect(withGridViewSlots(views)).toEqual([
      { id: "b", name: "Planning", slot: 1 },
      { id: "a", name: "Canvas", slot: 2 },
    ]);
    expect(nextGridViewName(views)).toBe("Grid view 2");
  });

  it("puts Home and Chat first, numbers Grid views ⌘3 / ⌘4 / ⌘5, then Tasks", () => {
    const restore = withUserAgent(MAC_USER_AGENT);
    try {
      expect([0, 1, 2].map(gridViewShortcut)).toEqual(["⌘3", "⌘4", "⌘5"]);
    } finally {
      restore();
    }
    expect(trailingTabDigit(0, "home")).toBe(1);
    expect(trailingTabDigit(3, "home")).toBe(1);
    expect(trailingTabDigit(0, "chat")).toBe(2);
    expect(trailingTabDigit(3, "chat")).toBe(2);
    expect(trailingTabDigit(0, "tasks")).toBe(3);
    expect(trailingTabDigit(1, "tasks")).toBe(4);
    expect(trailingTabDigit(3, "tasks")).toBe(6);
  });

  it("numbers the slots with the platform's own command key", () => {
    const restore = withUserAgent(WINDOWS_USER_AGENT);
    try {
      expect(commandKeyLabel()).toBe("Ctrl");
      expect(gridViewShortcut(0)).toBe("Ctrl3");
    } finally {
      restore();
    }
  });

  it("falls back safely for stale Grid IDs", () => {
    const views = [{ id: "first", name: "First", slot: 1 }];
    expect(resolveGridTopLevelRoute({ kind: "grid", gridViewId: "deleted" }, views)).toEqual({ kind: "grid", gridViewId: "first" });
    expect(resolveGridTopLevelRoute({ kind: "grid", gridViewId: "first" }, views)).toEqual({ kind: "grid", gridViewId: "first" });
  });
});
