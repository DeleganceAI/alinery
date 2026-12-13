// The Debug view's model: run the engine's rollout search on a playbook, and rebuild what one rollout looked like at any
// point of the search. A rollout is one task going through the playbook; a session is one run of one step inside it.
import type { Playbook } from "playbook-engine/src/playbook.ts";
import { explore, type Finding, type TraceEvent, type TraceReport } from "playbook-engine/src/trace.ts";
import type { NormalizedStep } from "./types";

export type SessionStart = Extract<TraceEvent, { t: "start" }>;
export type SessionFinish = Extract<TraceEvent, { t: "finish" }>;
export type Simulation = { events: TraceEvent[]; report: TraceReport; failures: Finding[] /** Positions just after each failure, in order. */; stops: number[] };

const FAILURE = new Set(["stale", "stuck", "ambiguity"]);
export const isFailure = (event: TraceEvent | null): event is Extract<TraceEvent, { t: "finding" }> => event?.t === "finding" && FAILURE.has(event.finding.kind);

export function simulate(steps: NormalizedStep[]): Simulation {
  const events: TraceEvent[] = [];
  // ponytail: runs on the main thread. Under a second for the largest bundled playbook at these bounds; a worker if the bounds grow.
  const report = explore({ key: "", title: "", description: "", defaultModel: "", defaultHarness: "", steps } as unknown as Playbook, {
    maxStates: 1500,
    members: [0, 1],
    onEvent: (event) => events.push(event),
  });
  const stops = events.flatMap((event, index) => (isFailure(event) ? [index + 1] : []));
  return { events, report, failures: report.findings.filter((finding) => FAILURE.has(finding.kind)), stops };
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
