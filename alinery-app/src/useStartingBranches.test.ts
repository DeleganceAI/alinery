import { describe, expect, it } from "vitest";
import type { TaskSourceBranches } from "./types";
import { startingBranchChoices } from "./useStartingBranches";

const snapshot = (over: Partial<TaskSourceBranches> = {}): TaskSourceBranches => ({
  branches: [
    { full_ref: "refs/heads/main", name: "main" },
    { full_ref: "refs/heads/release", name: "release" },
  ],
  head: { kind: "branch", full_ref: "refs/heads/main", name: "main" },
  selected: null,
  ...over,
});

const ok = { loading: false, error: "", fresh: true };

describe("the starting-branch choices of a create form", () => {
  it("lists the branches, the current one marked, and a detached HEAD as its commit", () => {
    expect(startingBranchChoices(snapshot(), "refs/heads/main", ok)).toMatchObject({
      options: [
        { value: "refs/heads/main", label: "main — current" },
        { value: "refs/heads/release", label: "release" },
      ],
      ready: true,
      problem: "",
    });
    const detached = snapshot({ head: { kind: "detached", oid: "a".repeat(40) } });
    expect(startingBranchChoices(detached, "a".repeat(40), ok).options).toEqual([
      { value: "refs/heads/main", label: "main" },
      { value: "refs/heads/release", label: "release" },
      { value: "a".repeat(40), label: `Detached HEAD · ${"a".repeat(12)}` },
    ]);
  });

  it("offers a saved detached commit only while it is still available", () => {
    const saved = snapshot({ selected: { base_ref: "b".repeat(40), available: true } });
    expect(startingBranchChoices(saved, "b".repeat(40), ok).options).toContainEqual({ value: "b".repeat(40), label: `Selected detached commit · ${"b".repeat(12)}` });
    const gone = snapshot({ selected: { base_ref: "b".repeat(40), available: false } });
    expect(startingBranchChoices(gone, "refs/heads/main", ok).options).not.toContainEqual(expect.objectContaining({ value: "b".repeat(40) }));
  });

  it("labels a chosen ref that is not an option, and refuses to be ready", () => {
    const unborn = snapshot({ branches: [], head: { kind: "unborn", full_ref: "refs/heads/main", name: "main" } });
    expect(startingBranchChoices(unborn, "refs/heads/main", ok)).toMatchObject({
      unavailableLabel: "main — no commits",
      ready: false,
      problem: "Make an initial commit before creating a task.",
    });
    expect(startingBranchChoices(snapshot(), "refs/heads/gone", ok)).toMatchObject({
      unavailableLabel: "refs/heads/gone — unavailable",
      ready: false,
      problem: "Choose an available committed starting branch.",
    });
    expect(startingBranchChoices(snapshot(), null, ok).problem).toBe("Choose an available committed starting branch.");
    expect(startingBranchChoices(snapshot(), "refs/heads/main", { loading: false, error: "", fresh: false }).ready).toBe(false);
  });

  it("says what is happening while the read runs or fails", () => {
    expect(startingBranchChoices(null, null, { loading: true, error: "", fresh: true }).problem).toBe("Loading starting branches…");
    expect(startingBranchChoices(null, null, { loading: false, error: "Git unavailable", fresh: true }).problem).toBe("Couldn't read starting branches: Git unavailable");
  });
});
