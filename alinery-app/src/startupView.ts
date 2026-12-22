import { shownGridViews } from "./gridViews";
import type { GlobalSettings, StartupView, View } from "./types";

const TABS = [
  { value: "home", label: "Home" },
  { value: "list", label: "Task List" },
  { value: "sessions", label: "Sessions" },
  { value: "chat", label: "Chat" },
  { value: "notifications", label: "Notifications" },
  { value: "playbooks", label: "Playbooks" },
  { value: "settings", label: "Settings" },
] as const;

export function normalizeStartupView(value: string | undefined): StartupView {
  const saved = value?.trim() ?? "";
  const tab = TABS.find((tab) => tab.value === saved);
  if (tab) return tab.value;
  if (saved.startsWith("grid:") && saved.slice(5).trim()) return saved as `grid:${string}`;
  return "chat";
}

export function startupViewOptions(global?: Pick<GlobalSettings, "experiments" | "grid_views">): { value: StartupView; label: string; view: View }[] {
  return [
    ...TABS.map((tab) => ({ ...tab, view: { kind: tab.value } })),
    ...shownGridViews(global).map((grid) => ({ value: `grid:${grid.id}` as const, label: grid.name, view: { kind: "grid" as const, gridViewId: grid.id } })),
  ];
}

export function resolveStartupView(value: string | undefined, global?: Pick<GlobalSettings, "experiments" | "grid_views">): View {
  const saved = normalizeStartupView(value);
  return startupViewOptions(global).find((option) => option.value === saved)?.view ?? { kind: "chat" };
}
