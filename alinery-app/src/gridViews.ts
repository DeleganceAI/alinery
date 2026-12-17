import type { GlobalSettings, GridViewDefinition } from "./types";
import { commandKeyLabel } from "./useHotkeys";

export const MAX_GRID_VIEWS = 3;
export const DEFAULT_GRID_VIEW_ID = "default-kanban-plus";
export const DEFAULT_GRID_VIEWS: readonly GridViewDefinition[] = [{ id: DEFAULT_GRID_VIEW_ID, name: "Canvas", slot: 1 }];

export function normalizeGridViews(views: readonly GridViewDefinition[] | null | undefined): GridViewDefinition[] {
  const ids = new Set<string>();
  const names = new Set<string>();
  const normalized: GridViewDefinition[] = [];
  const candidates = [...(views ?? [])];
  const canvasTaken = candidates.some((view) => view.name.trim().toLowerCase() === "canvas");
  const completeSlots = new Set(candidates.map((view) => view.slot)).size === candidates.length && candidates.every((view) => view.slot > 0 && view.slot <= candidates.length);
  if (completeSlots) candidates.sort((a, b) => a.slot - b.slot);

  for (const view of candidates) {
    const id = view.id.trim();
    const savedName = view.name.trim();
    const name = id === DEFAULT_GRID_VIEW_ID && savedName === "Kanban+" && !canvasTaken ? "Canvas" : savedName;
    const nameKey = name.toLowerCase();
    if (!id || !name || ids.has(id) || names.has(nameKey)) continue;
    ids.add(id);
    names.add(nameKey);
    normalized.push({ id, name, slot: normalized.length + 1 });
    if (normalized.length === MAX_GRID_VIEWS) break;
  }

  return normalized.length > 0 ? normalized : DEFAULT_GRID_VIEWS.map((view) => ({ ...view }));
}

/** The Grid views the top bar shows: none unless the Canvas experiment is on. */
export function shownGridViews(global?: Pick<GlobalSettings, "experiments" | "grid_views">): GridViewDefinition[] {
  return global?.experiments?.show_canvas ? normalizeGridViews(global.grid_views) : [];
}

/** Top-bar shortcut digits run left to right: Chat is ⌘1, then Grid view 1 is ⌘2, view 2 ⌘3, view 3 ⌘4.
 *  Tasks takes the digit after the last Grid view (`trailingTabDigit`), and ⌘8 / ⌘9 stay Notifications and
 *  Settings. Sessions has no tab; the command palette still opens it. */
export function gridViewShortcutDigit(index: number): number {
  return index + 2;
}

/** The digit of a top-bar tab. `gridCount` is how many Grid views are shown; Chat leads, and Tasks follows
 *  the Grid views. */
export function trailingTabDigit(gridCount: number, tab: "tasks" | "chat"): number {
  return tab === "chat" ? 1 : gridCount + 2;
}

export function gridViewShortcut(index: number): string {
  return `${commandKeyLabel()}${gridViewShortcutDigit(index)}`;
}

export function createGridViewId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return `grid-${crypto.randomUUID()}`;
  return `grid-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function nextGridViewName(views: readonly GridViewDefinition[]): string {
  const names = new Set(views.map((view) => view.name.trim().toLowerCase()));
  for (let number = 2; ; number += 1) {
    const candidate = `Grid view ${number}`;
    if (!names.has(candidate.toLowerCase())) return candidate;
  }
}

export function withGridViewSlots(views: readonly GridViewDefinition[]): GridViewDefinition[] {
  return views.map((view, index) => ({ ...view, slot: index + 1 }));
}

type GridTopLevelRoute = { kind: "grid"; gridViewId: string };

/** Fall back to the first Canvas when a saved view is removed. */
export function resolveGridTopLevelRoute(route: GridTopLevelRoute, gridViews: readonly GridViewDefinition[]): GridTopLevelRoute {
  const firstGridViewId = gridViews[0]?.id ?? DEFAULT_GRID_VIEW_ID;
  if (gridViews.some((view) => view.id === route.gridViewId) === false) return { kind: "grid", gridViewId: firstGridViewId };
  return route;
}
