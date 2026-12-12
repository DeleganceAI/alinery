/**
 * Rollout search: run one playbook every way it can go, on the real scheduler,
 * and report what happened.
 *
 * A rollout is decided by two things the playbook does not fix: which running
 * step finishes next, and which of its permitted outputs it publishes. `explore`
 * tries every choice of both, up to a bound, and looks at each state it reaches.
 * Nothing here launches an agent or touches the filesystem: it drives
 * `schedule` and `apply` only, so what it reports is what the engine would bind.
 *
 * Every step of the search is handed to `onEvent`, in order, so the search can
 * be replayed (and later animated) up to the exact step where a finding appears.
 *
 * Bounds. A loop has no last pass, so the search stops a rollout at
 * `maxExecutions`, and stops altogether at `maxStates` (`truncated`). It
 * deepens in rounds, so when it runs out it has still tried every short
 * rollout (`completeTo`). A clean report means "nothing found within these
 * bounds", not a proof.
 */
import { collectionInput, matches, type Playbook, type Step } from './playbook.ts';
import { schedule } from './schedule.ts';
import { apply, available, type Execution, type Occurrence, occurrences, type State, stateFromJson, stateToJson } from './state.ts';

export interface TraceOptions {
  /** Roles present before any step runs. */
  seeds?: string[];
  /** A rollout stops when it has this many executions. */
  maxExecutions?: number;
  /** The whole search stops after this many distinct states. */
  maxStates?: number;
  /** How many members a wildcard output may publish. */
  members?: number[];
  onEvent?: (event: TraceEvent) => void;
}

/** One step of the search, in the order it happened. `depth` is the number of finished executions on the current path. */
export type TraceEvent =
  /** The search deepens in rounds: each one allows longer rollouts and starts again from the seeds. */
  | { t: 'round'; depth: 0; maxExecutions: number }
  | { t: 'start'; depth: number; id: string; step: string; inputs: Record<string, string[]> }
  | { t: 'finish'; depth: number; id: string; step: string; published: string[] }
  | { t: 'end'; depth: number; reason: 'ended' | 'bound' | 'seen' }
  | { t: 'finding'; depth: number; finding: Finding }
  | { t: 'back'; depth: number };

export type FindingKind =
  /** A step ran with a copy of a file although a newer copy, made from that run's own other inputs, came later. */
  | 'stale'
  /** A rollout ended with a step that had a file for every input, one of them new, and never started. */
  | 'stuck'
  /** The engine could not choose between copies and bound nothing. */
  | 'ambiguity'
  /** A rollout ended with a step holding a new input and missing another. Normal for a branch not taken. */
  | 'waiting'
  /** The step starts in no rollout. Reported only when every rollout was tried to its end. */
  | 'never-runs';

export interface Finding {
  kind: FindingKind;
  step: string;
  detail: string;
  /** The first case found, with the exact executions and copies. */
  example?: string;
  /** The finishes that lead to it: `step -> published roles`. Empty for `never-runs`. */
  path: string[];
}

export interface TraceReport {
  states: number;
  rollouts: number;
  /** Rollouts cut off at `maxExecutions`. */
  bounded: number;
  /** The search ran out of `maxStates` before finishing its last round. */
  truncated: boolean;
  /** Every rollout of up to this many executions was tried. */
  completeTo: number;
  findings: Finding[];
  /** Steps the bounded search did not get to. Not a finding: a longer search may reach them. */
  unreached?: string[];
}

const clone = (state: State): State => stateFromJson(structuredClone(stateToJson(state)));

/** The sets of outputs a finished execution of `step` may publish. */
function outputChoices(step: Step, members: number[]): string[][] {
  const exact = step.outputs.filter((o) => !o.path.includes('*'));
  const required = exact.filter((o) => o.required).map((o) => o.path);
  const optional = exact.filter((o) => !o.required).map((o) => o.path);
  let subsets: string[][];
  if (optional.length <= 4) {
    subsets = Array.from({ length: 1 << optional.length }, (_, mask) => optional.filter((_, i) => mask & (1 << i)));
  } else {
    // ponytail: 2^n subsets is too many past four outputs, so try all, all but one, and one alone.
    // That still shows a partly renewed set; enumerate every subset if a bug hides in a two-missing case.
    subsets = [optional, ...optional.map((skip) => optional.filter((o) => o !== skip)), ...optional.map((only) => [only])];
  }
  let choices = subsets.map((s) => [...required, ...s]);
  for (const family of step.outputs.filter((o) => o.path.includes('*'))) {
    choices = choices.flatMap((c) => members.map((n) => [...c, ...Array.from({ length: n }, (_, i) => family.path.replaceAll('*', String(i + 1)))]));
  }
  // An accepted execution publishes at least one artifact.
  return choices.filter((c) => c.length > 0);
}

export function explore(pb: Playbook, options: TraceOptions = {}): TraceReport {
  const { seeds = ['ticket.md'], maxExecutions = 24, maxStates = 20000, members = [0, 1, 2], onEvent } = options;
  const report: TraceReport = { states: 0, rollouts: 0, bounded: 0, truncated: false, completeTo: 0, findings: [] };
  const steps = new Map(pb.steps.map((s) => [s.key, s]));
  const ran = new Set<string>();
  const reported = new Set<string>();
  let seen = new Set<string>();
  let limit = 0;
  /** A binding always gets the same execution id, so two orders that reach the same state compare equal. */
  const ids = new Map<string, string>();
  const perStep = new Map<string, number>();

  const find: Find = (depth, path, kind, step, detail, example) => {
    const key = `${kind}|${step}|${detail}`;
    if (reported.has(key)) return;
    reported.add(key);
    const finding = { kind, step, detail, ...(example ? { example } : {}), path: [...path] };
    report.findings.push(finding);
    onEvent?.({ t: 'finding', depth, finding });
  };

  /** Reserve everything the scheduler offers, as the engine does on a tick. */
  const reserve = (state: State, depth: number, path: string[]) => {
    for (;;) {
      const offered = schedule(pb, state);
      for (const a of offered.ambiguities) find(depth, path, 'ambiguity', a.step, `cannot choose a ${a.slot}`, `${a.candidates.join(', ')} for ${a.trigger}`);
      if (!offered.reservations.length) return;
      for (const r of offered.reservations) {
        const binding = `${r.step}|${JSON.stringify(Object.entries(r.inputs).sort())}`;
        let id = ids.get(binding);
        if (!id) {
          const n = (perStep.get(r.step) ?? 0) + 1;
          perStep.set(r.step, n);
          id = `${r.step}#${n}`;
          ids.set(binding, id);
        }
        apply(state, { t: 'reserved', execution: { id, step: r.step, depth: r.depth, inputs: r.inputs, outDir: `/${id}`, origin: r.origin, automatic: true } });
        ran.add(r.step);
        onEvent?.({ t: 'start', depth, id, step: r.step, inputs: r.inputs });
      }
    }
  };

  const visit = (state: State, depth: number, path: string[]) => {
    if (report.truncated) return;
    reserve(state, depth, path);
    const execs = [...state.executions.values()];
    const key = execs
      .map((e) => `${e.id}:${e.status}:${(e.receipt ?? []).map((o) => o.role).join(',')}`)
      .sort()
      .join(';');
    if (seen.has(key)) return onEvent?.({ t: 'end', depth, reason: 'seen' });
    seen.add(key);
    if (++report.states > maxStates) {
      report.truncated = true;
      return;
    }
    stale(state, depth, path, find);
    const running = execs.filter((e) => e.status === 'reserved');
    const bound = execs.length >= limit;
    if (!running.length || bound) {
      report.rollouts++;
      if (bound) report.bounded++;
      else ended(pb, state, depth, path, find);
      return onEvent?.({ t: 'end', depth, reason: bound ? 'bound' : 'ended' });
    }
    for (const e of running) {
      for (const published of outputChoices(steps.get(e.step)!, members)) {
        const next = clone(state);
        apply(next, { t: 'accepted', execId: e.id, published: published.map((role) => ({ id: `${e.id}/${role}`, role, path: `/${e.id}/${role}`, producer: e.id })) });
        apply(next, { t: 'exited', execId: e.id });
        onEvent?.({ t: 'finish', depth: depth + 1, id: e.id, step: e.step, published });
        visit(next, depth + 1, [...path, `${e.id} -> ${published.join(', ')}`]);
        onEvent?.({ t: 'back', depth });
      }
    }
  };

  for (limit = Math.min(8, maxExecutions); ; limit = Math.min(limit + 4, maxExecutions)) {
    seen = new Set();
    Object.assign(report, { states: 0, rollouts: 0, bounded: 0 });
    onEvent?.({ t: 'round', depth: 0, maxExecutions: limit });
    const start = stateFromJson({ seeds: [], executions: [], ambiguities: [] });
    apply(start, { t: 'seeded', occurrences: seeds.map((role) => ({ id: `seed/${role}`, role, path: `/seed/${role}`, producer: null })) });
    visit(start, 0, []);
    if (report.truncated) break;
    report.completeTo = limit;
    // No rollout reached the limit, so a higher one finds nothing new.
    if (limit >= maxExecutions || !report.bounded) break;
  }
  const unreached = pb.steps.filter((step) => !ran.has(step.key)).map((step) => step.key);
  // Only a search that tried every rollout to its end can say a step never runs.
  if (!report.truncated && !report.bounded) for (const step of unreached) find(0, [], 'never-runs', step, 'starts in no rollout');
  else report.unreached = unreached;
  return report;
}

type Find = (depth: number, path: string[], kind: FindingKind, step: string, detail: string, example?: string) => void;

/** Execution id -> everything it descends from: each occurrence it or an ancestor read, and each execution that made one. */
function ancestry(state: State): (id: string) => Set<string> {
  const producer = new Map(occurrences(state).map((o) => [o.id, o.producer]));
  const memo = new Map<string, Set<string>>();
  const of = (id: string): Set<string> => {
    let set = memo.get(id);
    if (set) return set;
    set = new Set();
    memo.set(id, set);
    for (const occ of Object.values(state.executions.get(id)?.inputs ?? {}).flat()) {
      set.add(occ);
      const p = producer.get(occ);
      if (!p) continue;
      set.add(p);
      for (const a of of(p)) set.add(a);
    }
    return set;
  };
  return of;
}

/**
 * Run X read `old` beside `other`. If a copy of `old`'s role exists that was made from `old`
 * and from `other` (or was published with `other`), and does not come from X's own outputs,
 * then that copy was the one for this pass and X ran on the previous one. "Made from" follows
 * the files that were read, so a copy that only shares a producer's other output does not count.
 */
function stale(state: State, depth: number, path: string[], find: Find) {
  const all = occurrences(state);
  const byId = new Map(all.map((o) => [o.id, o]));
  const anc = ancestry(state);
  for (const x of state.executions.values()) {
    const slots = Object.entries(x.inputs);
    for (const [slot, oldIds] of slots) {
      for (const [otherSlot, otherIds] of slots) {
        if (slot === otherSlot) continue;
        for (const old of oldIds.map((id) => byId.get(id)!)) {
          for (const other of otherIds.map((id) => byId.get(id)!)) {
            // A companion older than `old` (a brief, a plan) says nothing about `old` being out of date.
            if (!other.producer || other.producer === old.producer || (old.producer && anc(old.producer).has(other.id))) continue;
            const newer = all.find((o) => {
              if (o.role !== old.role || o.id === old.id || !o.producer || o.producer === x.id) return false;
              const up = anc(o.producer);
              if (up.has(x.id)) return false;
              return up.has(old.id) && (o.producer === other.producer || up.has(other.id));
            });
            if (newer) find(depth, path, 'stale', x.step, `read an old ${old.role} with a new ${other.role}`, `${x.id} read ${old.id} with ${other.id}, but ${newer.id} was made from ${other.id}`);
          }
        }
      }
    }
  }
}

/** A rollout with nothing running: which steps hold a new input and never started. */
function ended(pb: Playbook, state: State, depth: number, path: string[], find: Find) {
  const avail = available(state);
  const anc = ancestry(state);
  for (const step of pb.steps) {
    const mine = [...state.executions.values()].filter((e: Execution) => e.step === step.key);
    const consumed = new Set(mine.flatMap((e) => Object.values(e.inputs).flat()));
    // An occurrence this step passed over is not new: a later run of the step descends from its producer.
    const isNew = (o: Occurrence) => !consumed.has(o.id) && !mine.some((e) => o.producer && anc(e.id).has(o.producer));
    const collection = collectionInput(step);
    const slots = step.inputs.map((input) => ({ input, have: avail.filter((o) => matches(input.path, o.role)) }));
    // A step with a collection starts on the collection alone; its `single` inputs are companions.
    const triggers = slots.filter((s) => !collection || s.input === collection);
    // A copy belongs with the new one when one was made from the other or one execution published both.
    const related = (x: Occurrence, y: Occurrence) =>
      x.producer === y.producer || (!!y.producer && anc(y.producer).has(x.id)) || (!!x.producer && anc(x.producer).has(y.id));
    for (const { input, have } of triggers) {
      for (const fresh of have.filter(isNew)) {
        const missing = slots.filter((s) => s.input !== input && !s.have.some((o) => related(o, fresh))).map((s) => s.input.path);
        if (missing.length) find(depth, path, 'waiting', step.key, `has a new ${fresh.role}, no ${missing.join(', ')} for it`);
        else find(depth, path, 'stuck', step.key, `has every input for a new ${fresh.role} and never started`, fresh.id);
      }
    }
  }
}
