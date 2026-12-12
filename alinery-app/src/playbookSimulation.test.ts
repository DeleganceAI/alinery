import { expect, test } from "vitest";
import { playbookFixPrompt } from "./playbookLibrary";
import { describeFailure, isFailure, layoutSessions, replay, simulate, staleParts } from "./playbookSimulation";
import type { NormalizedStep } from "./types";

const step = (key: string, inputs: string[], outputs: string[]): NormalizedStep => ({
  key,
  title: key.toUpperCase(),
  short: key,
  is_coding_step: false,
  auto_advance_default: true,
  inputs: inputs.map((path) => ({ path, mode: "single" })),
  outputs: outputs.map((path) => ({ path })),
  model: "",
  harness: "",
  prompt: "",
});
/** The loop of issue 307: `decide` reads the evidence and the draft made from it. */
const loop = (decideReads: string[]) => [
  step("gather", ["ticket.md"], ["evidence.md"]),
  step("draft", ["evidence.md"], ["draft.md"]),
  step("decide", decideReads, ["ticket.md", "stop.md"]),
];

test("the simulator finds the stale session, and the replay stops on it with the old copy named", () => {
  const sim = simulate(loop(["evidence.md", "draft.md"]));
  expect(sim.failures.map((f) => [f.kind, f.step])).toEqual([["stale", "decide"]]);
  const state = replay(sim.events, sim.stops[0]);
  expect(isFailure(state.last)).toBe(true);
  const stale = staleParts(sim.failures[0]);
  expect(stale?.old).toBe("draft#1/draft.md");
  // The second pass sits one column to the right of the first, and the stale session is `decide`'s second.
  const { pos, nth } = layoutSessions(state.started, { gather: 1, draft: 2, decide: 3 });
  expect(pos.get("gather#1")).toEqual({ row: 1, col: 0 });
  expect(pos.get(stale?.session ?? "")).toEqual({ row: 3, col: 1 });
  expect(nth.get(stale?.session ?? "")).toBe(2);
  const text = describeFailure(sim.failures[0], (key) => key.toUpperCase());
  expect(text).toContain('The step "DECIDE" read an old draft.md with a new evidence.md.');
  expect(text).toContain('the draft.md that "DRAFT" wrote on an earlier pass');
  expect(playbookFixPrompt("Survey", [text], true)).toContain("simulated runs of this playbook");
});

test("backing up removes the sessions of the choice that was dropped", () => {
  const sim = simulate(loop(["draft.md"]));
  expect(sim.failures).toEqual([]);
  const back = sim.events.findIndex((event) => event.t === "back");
  expect(replay(sim.events, back + 1).started.length).toBeLessThan(replay(sim.events, back).started.length);
  expect(replay(sim.events, 0)).toMatchObject({ started: [], last: null });
});
