import { describe, expect, it } from "vitest";
import { matchSettings, SETTINGS_GROUPS, visibleGroups } from "./settingsIndex";

const shown = (query: string, groups = SETTINGS_GROUPS) => [...(matchSettings(groups, query) ?? [])];

describe("matchSettings", () => {
  it("is off for a blank query", () => {
    expect(matchSettings(SETTINGS_GROUPS, "   ")).toBeNull();
  });

  it("places the custom system prompt between Providers and Playbooks and finds its keywords", () => {
    const agents = SETTINGS_GROUPS.find((group) => group.key === "agents");
    if (!agents) throw new Error("Agents settings group is missing");
    expect(agents.globalOnly).toBeUndefined();
    expect(agents.parts.map((part) => part.id)).toEqual(["agents.defaults", "agents.providers", "agents.systemPrompt", "agents.playbooks", "agents.requirements"]);
    expect(agents.parts[2]).toMatchObject({ label: "Custom system prompt" });
    expect(shown("prepend persona")).toEqual(["agents", "agents.systemPrompt"]);
  });

  it("finds a group by a word its label does not say", () => {
    expect(shown("dark mode")).toEqual(["appearance"]);
  });

  it("keeps only the matching part, with its group", () => {
    expect(shown("backup")).toEqual(["data", "data.backup"]);
  });

  it("keeps every part of a group matched by its own name", () => {
    expect(shown("system")).toEqual(expect.arrayContaining(["system", "system.updates", "system.sessions", "system.misc", "system.experimental"]));
  });

  it("needs every word, in any order and case, across a part and its group", () => {
    expect(shown("thread canvas")).toEqual(["system", "system.experimental"]);
    expect(shown("thread github")).toEqual([]);
  });

  it("always offers the Chat view part, and the Grid views part only while Canvas is on", () => {
    expect(shown("chat view", visibleGroups(false))).toContain("views.chat");
    expect(shown("chat view", visibleGroups(true))).toContain("views.chat");
    expect(visibleGroups(false).flatMap((group) => group.parts.map((part) => part.id))).not.toContain("views.grid");
    expect(visibleGroups(true).flatMap((group) => group.parts.map((part) => part.id))).toContain("views.grid");
  });
});
