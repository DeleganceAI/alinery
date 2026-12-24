import { expect, test } from "vitest";
import { playbookFixPrompt } from "./playbookLibrary";
import { describeFailure, describeWarning, isFailure, isWarning, layoutSessions, replay, simulate, staleParts } from "./playbookSimulation";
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

test("advisory warnings stay separate from blocking failures and format plain-English fix hints", () => {
  const funnel: NormalizedStep[] = [
    {
      ...step("plan-wave", ["ticket.md"], ["candidates/*.md"]),
      title: "Plan Wave",
    },
    {
      ...step("eval", [], ["evaluations/eval.md"]),
      title: "Evaluate Source",
      inputs: [{ path: "candidates/*.md", mode: "each" }],
    },
    {
      ...step("synth", [], ["review.md"]),
      title: "Synthesize Wave",
      inputs: [{ path: "evaluations/*.md", mode: "complete" }],
    },
  ];
  const sim = simulate(funnel);
  expect(sim.failures).toEqual([]);
  expect(sim.stops).toEqual([]);
  expect(sim.warnings.map((w) => [w.kind, w.step])).toEqual([
    ["dropped-seed", "synth"],
    ["opaque-triage-funnel", "plan-wave"],
    ["no-empty-fanout-exit", "plan-wave"],
  ]);
  expect(sim.events.some((event) => isWarning(event))).toBe(true);

  const titles: Record<string, string> = { "plan-wave": "Plan Wave", eval: "Evaluate Source", synth: "Synthesize Wave" };
  const titleOf = (k: string) => titles[k] ?? k;
  const dropped = describeWarning(sim.warnings[0], titleOf);
  expect(dropped).toContain('The terminal step "Synthesize Wave" writes final output review.md without ticket.md in its inputs');
  expect(dropped).toContain("consider adding ticket.md as a single input");
  const opaque = describeWarning(sim.warnings[1], titleOf);
  expect(opaque).toContain('"Plan Wave" fans out via candidates/*.md into "Synthesize Wave" without passing a triage/exclusion manifest');
  const emptyExit = describeWarning(sim.warnings[2], titleOf);
  expect(emptyExit).toContain('"Plan Wave" fans out via candidates/*.md, but when it emits zero members');

  const split: NormalizedStep[] = [step("design", ["ticket.md"], ["brief.md", "notes.md"]), step("assemble", ["ticket.md", "notes.md"], ["survey.md"])];
  const splitSim = simulate(split);
  expect(splitSim.failures).toEqual([]);
  expect(splitSim.warnings.map((w) => [w.kind, w.step])).toEqual([["split-leaf-output", "design"]]);
  expect(describeWarning(splitSim.warnings[0], (k) => k.toUpperCase())).toContain(
    'The intermediate step "DESIGN" writes unconsumed brief.md alongside separate terminal output survey.md',
  );
});
