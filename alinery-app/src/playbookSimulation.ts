// The Debug view's model: run the engine's rollout search on a playbook, and rebuild what one rollout looked like at any
// point of the search. A rollout is one task going through the playbook; a session is one run of one step inside it.
import type { Playbook } from "playbook-engine/src/playbook.ts";
import { explore, type Finding, type TraceEvent, type TraceReport } from "playbook-engine/src/trace.ts";
import type { NormalizedStep } from "./types";

export type SessionStart = Extract<TraceEvent, { t: "start" }>;
export type SessionFinish = Extract<TraceEvent, { t: "finish" }>;
export type Simulation = {
  events: TraceEvent[];
  report: TraceReport;
  failures: Finding[];
  /** Non-blocking advisory topology warnings (separate from blocking `failures`). */
  warnings: Finding[];
  /** Positions just after each failure, in order. */
  stops: number[];
};

const FAILURE = new Set(["stale", "stuck", "ambiguity"]);
const WARNING = new Set(["dropped-seed", "opaque-triage-funnel", "no-empty-fanout-exit", "split-leaf-output"]);
export const isFailure = (event: TraceEvent | null): event is Extract<TraceEvent, { t: "finding" }> => event?.t === "finding" && FAILURE.has(event.finding.kind);
export const isWarning = (event: TraceEvent | null): event is Extract<TraceEvent, { t: "finding" }> => event?.t === "finding" && WARNING.has(event.finding.kind);

export function simulate(steps: NormalizedStep[]): Simulation {
  const events: TraceEvent[] = [];
  // ponytail: runs on the main thread. Under a second for the largest bundled playbook at these bounds; a worker if the bounds grow.
  const report = explore({ key: "", title: "", description: "", defaultModel: "", defaultHarness: "", steps } as unknown as Playbook, {
    maxStates: 1500,
    members: [0, 1],
    onEvent: (event) => events.push(event),
  });
  const stops = events.flatMap((event, index) => (isFailure(event) ? [index + 1] : []));
  return {
    events,
    report,
    failures: report.findings.filter((finding) => FAILURE.has(finding.kind)),
    warnings: report.findings.filter((finding) => WARNING.has(finding.kind)),
    stops,
  };
}

export type Replay = { started: SessionStart[]; done: Map<string, SessionFinish>; limit: number; rollouts: number; last: TraceEvent | null };

/** The rollout on screen after the first `at` events. ponytail: replays from the start each time, which is fast enough
 *  for a few thousand events; keep a running state if searches get much longer. */
export function replay(events: TraceEvent[], at: number): Replay {
  let started: SessionStart[] = [];
  let done: SessionFinish[] = [];
  let snaps: { started: SessionStart[]; done: SessionFinish[] }[] = [];
  let limit = 0;
  let rollouts = 0;
  for (const event of events.slice(0, at)) {
    if (event.t === "round") {
      started = [];
      done = [];
      snaps = [];
      limit = event.maxExecutions;
      rollouts = 0;
    } else if (event.t === "start") started = [...started, event];
    else if (event.t === "finish") {
      // What the rollout looked like before this session finished: where the search comes back to.
      snaps[event.depth - 1] = { started, done };
      done = [...done, event];
    } else if (event.t === "back") {
      const before = snaps[event.depth];
      if (before) ({ started, done } = before);
    } else if (event.t === "end" && event.reason !== "seen") rollouts++;
  }
  return { started, done: new Map(done.map((event) => [event.id, event])), limit, rollouts, last: at > 0 ? events[at - 1] : null };
}

/** `seed/ticket.md` -> `seed`; `draft#2/draft.md` -> `draft#2`. */
export const writer = (occurrence: string) => (occurrence.startsWith("seed/") ? "seed" : occurrence.slice(0, occurrence.indexOf("/")));
export const fileOf = (occurrence: string) => occurrence.slice(occurrence.indexOf("/") + 1);

/** Where each session sits: its step's row, in the column of the sessions it read from, or one further right when it
 *  read from a later step (a new pass of a loop). `nth` counts a step's sessions within this rollout. */
export function layoutSessions(started: SessionStart[], rowOf: Record<string, number>) {
  const pos = new Map([["seed", { row: 0, col: 0 }]]);
  const taken = new Set(["0,0"]);
  const count: Record<string, number> = {};
  const nth = new Map<string, number>();
  for (const session of started) {
    const row = rowOf[session.step] ?? 0;
    let col = 0;
    for (const occurrence of Object.values(session.inputs).flat()) {
      const from = pos.get(writer(occurrence));
      if (from) col = Math.max(col, from.row >= row ? from.col + 1 : from.col);
    }
    while (taken.has(`${row},${col}`)) col++;
    taken.add(`${row},${col}`);
    pos.set(session.id, { row, col });
    count[session.step] = (count[session.step] ?? 0) + 1;
    nth.set(session.id, count[session.step]);
  }
  return { pos, nth };
}

/** A stale finding's example reads "X read A with B, but C was made from B": session X ran on the old copy A, and C is
 *  the copy it should have had. */
export function staleParts(finding: Finding) {
  const match = finding.kind === "stale" ? finding.example?.match(/^(\S+) read (\S+) with (\S+), but (\S+) was/) : null;
  return match ? { session: match[1], old: match[2], other: match[3], newer: match[4] } : null;
}

/** One failure in plain words, for the notice and for the fix prompt. */
export function describeFailure(finding: Finding, titleOf: (stepKey: string) => string): string {
  const head = `The step "${titleOf(finding.step)}" ${finding.detail}.`;
  const stale = staleParts(finding);
  if (!stale) return head;
  const from = writer(stale.old) === "seed" ? "the task" : `"${titleOf(writer(stale.old).split("#")[0])}"`;
  return `${head} It was given the ${fileOf(stale.old)} that ${from} wrote on an earlier pass, together with the ${fileOf(stale.other)} of the current pass. The ${fileOf(stale.newer)} made from that ${fileOf(stale.other)} was written afterwards, and the step then ran a second time.`;
}

/** One non-blocking advisory warning in plain words with a concrete fix hint. */
export function describeWarning(finding: Finding, titleOf: (stepKey: string) => string): string {
  const stepTitle = titleOf(finding.step);
  if (finding.kind === "dropped-seed") {
    const match = finding.detail.match(/^writes (.+) at hop depth (\d+) without (\S+) in its inputs$/);
    if (match) {
      const [, outputs, depth, seed] = match;
      return `The terminal step "${stepTitle}" writes final output ${outputs} without ${seed} in its inputs (separated by ${depth} hops from the task prompt). Exact user output schemas or constraints may be lost in intermediate summaries — consider adding ${seed} as a single input.`;
    }
  }
  if (finding.kind === "opaque-triage-funnel") {
    const match = finding.detail.match(/^fans out via (\S+) into (\S+) without passing a triage\/exclusion manifest$/);
    if (match) {
      const [, wildcard, synthKey] = match;
      const synthTitle = titleOf(synthKey);
      return `"${stepTitle}" fans out via ${wildcard} into "${synthTitle}" without passing a triage/exclusion manifest or running a recall check. Items dropped during triage become invisible to downstream steps — consider emitting a manifest (e.g., triage-log.md) into "${synthTitle}" or adding a coverage audit.`;
    }
  }
  if (finding.kind === "no-empty-fanout-exit") {
    const match = finding.detail.match(/^fans out via (\S+) with no empty-fanout exit reaching a terminal deliverable$/);
    if (match) {
      const [, wildcard] = match;
      return `"${stepTitle}" fans out via ${wildcard}, but when it emits zero members the rollout ends without any terminal deliverable. Consider adding an explicit empty-fanout exit branch (e.g., a finish-empty step) or a terminal summary artifact.`;
    }
  }
  if (finding.kind === "split-leaf-output") {
    const match = finding.detail.match(/^writes unconsumed (.+) alongside separate terminal output (.+)$/);
    if (match) {
      const [, leaf, terminals] = match;
      return `The intermediate step "${stepTitle}" writes unconsumed ${leaf} alongside separate terminal output ${terminals}. Downstream users or agents may receive a fragmented handoff — consider inlining the favored summary into the terminal deliverable or consuming it downstream.`;
    }
  }
  return `The step "${stepTitle}" ${finding.detail}.`;
}
