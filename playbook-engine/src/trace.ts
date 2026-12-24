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
import { collectionInput, matches, overlaps, type Playbook, type Step } from './playbook.ts';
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
  | 'never-runs'
  /** A terminal step at hop depth >= 2 writes a final deliverable without the seed (`ticket.md`) in its inputs. */
  | 'dropped-seed'
  /** A planner fans out via `[each]` into `[complete]` synthesis without passing a companion manifest/ledger into synthesis. */
  | 'opaque-triage-funnel'
  /** A wildcard producer emitting 0 members leaves a rollout with no terminal deliverable. */
  | 'no-empty-fanout-exit'
  /** A mid-graph step writes an unconsumed sibling deliverable leaf alongside a separate terminal artifact. */
  | 'split-leaf-output';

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
    choices = choices.flatMap((c) => members.map((n) => [...c, ...Array.from({ length: n }, (_, i) => family.path.replace(/\*/g, String(i + 1)))]));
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
  let minDepth = new Map<string, number>();
  let stoppingSteps = new Set<string>();
  let observedZeroMember = new Set<string>();
  let zeroMemberReachedTerminal = new Set<string>();
  let limit = 0;
  /** A binding always gets the same execution id, so two orders that reach the same state compare equal. */
  const ids = new Map<string, string>();
  const perStep = new Map<string, number>();

  const isConsumedRole = (role: string) => pb.steps.some((s) => s.inputs.some((i) => overlaps(i.path, role)));
  const unconsumedOutputsOf = (step: Step) => step.outputs.filter((o) => !isConsumedRole(o.path));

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
        minDepth.set(r.step, Math.min(minDepth.get(r.step) ?? Infinity, r.depth));
        onEvent?.({ t: 'start', depth, id, step: r.step, inputs: r.inputs });
      }
    }
  };

  const recordEndedRollout = (state: State) => {
    const anc = ancestry(state);
    const allOccs = occurrences(state);
    const terminalOccs = allOccs.filter((o) => o.producer !== null && !isConsumedRole(o.role));
    for (const e of state.executions.values()) {
      const receipt = e.receipt ?? [];
      if (!receipt.length) continue;
      const publishedUnconsumed = receipt.some((o) => !isConsumedRole(o.role));
      const publishedConsumed = receipt.some((o) => isConsumedRole(o.role));
      if (publishedUnconsumed && !publishedConsumed) stoppingSteps.add(e.step);

      const step = steps.get(e.step);
      if (!step) continue;
      for (const out of step.outputs) {
        if (!out.path.includes('*')) continue;
        if (receipt.some((o) => matches(out.path, o.role))) continue;
        const pair = `${e.step}|${out.path}`;
        observedZeroMember.add(pair);
        if (terminalOccs.some((o) => o.producer === e.id || (o.producer !== null && anc(o.producer).has(e.id)))) {
          zeroMemberReachedTerminal.add(pair);
        }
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
      else {
        recordEndedRollout(state);
        ended(pb, state, depth, path, find);
      }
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
    minDepth = new Map();
    stoppingSteps = new Set();
    observedZeroMember = new Set();
    zeroMemberReachedTerminal = new Set();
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
  checkTopology(pb, seeds, members, ran, minDepth, stoppingSteps, observedZeroMember, zeroMemberReachedTerminal, isConsumedRole, unconsumedOutputsOf, find);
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

/**
 * Post-exploration advisory topology checks (issue #463): zero extra state-space cost.
 * Surfaces non-blocking warnings for recurring structural failure modes:
 *   1. `dropped-seed`: terminal step at hop depth >= 2 omits `ticket.md` (or seed) from its inputs.
 *   2. `opaque-triage-funnel`: planner wildcard -> `[each]` -> `[complete]` synthesis without a companion manifest.
 *   3. `no-empty-fanout-exit`: wildcard producer emitting 0 members leaves a rollout with no terminal deliverable.
 *   4. `split-leaf-output`: non-terminal mid-graph step writes an unconsumed sibling artifact alongside a separate terminal output.
 */
function checkTopology(
  pb: Playbook,
  seeds: string[],
  members: number[],
  ran: Set<string>,
  minDepth: Map<string, number>,
  stoppingSteps: Set<string>,
  observedZeroMember: Set<string>,
  zeroMemberReachedTerminal: Set<string>,
  isConsumedRole: (role: string) => boolean,
  unconsumedOutputsOf: (step: Step) => Step['outputs'],
  find: Find,
) {
  const seedLabel = seeds[0] ?? 'ticket.md';
  const consumersOf = (role: string) => pb.steps.filter((s) => s.inputs.some((i) => overlaps(i.path, role)));

  /** Steps reachable from starting outputs without stepping through `exclude` (optional). */
  const reachableFromRoles = (roles: string[], exclude?: string): Set<string> => {
    const reached = new Set<string>();
    const stack: Step[] = [];
    for (const role of roles) {
      for (const consumer of consumersOf(role)) {
        if (consumer.key !== exclude && !reached.has(consumer.key)) {
          reached.add(consumer.key);
          stack.push(consumer);
        }
      }
    }
    while (stack.length) {
      const current = stack.pop()!;
      for (const out of current.outputs) {
        for (const next of consumersOf(out.path)) {
          if (next.key !== exclude && !reached.has(next.key)) {
            reached.add(next.key);
            stack.push(next);
          }
        }
      }
    }
    return reached;
  };

  /** Static minimum hop depth from seeds, used as fallback when `explore()` truncated before reaching a deep step. */
  const staticDepth = new Map<string, number>();
  const seedSet = new Set(seeds);
  for (let changed = true; changed; ) {
    changed = false;
    for (const s of pb.steps) {
      let depth: number | undefined;
      if (!s.inputs.length || s.inputs.every((i) => [...seedSet].some((seed) => matches(i.path, seed)))) {
        depth = 1;
      } else {
        let maxParent = 0;
        let allResolved = true;
        for (const inp of s.inputs) {
          if ([...seedSet].some((seed) => matches(inp.path, seed))) continue;
          const producerDepths = pb.steps
            .filter((p) => p.key !== s.key && p.outputs.some((o) => overlaps(o.path, inp.path)))
            .map((p) => staticDepth.get(p.key))
            .filter((d): d is number => d !== undefined);
          if (!producerDepths.length) {
            allResolved = false;
            break;
          }
          maxParent = Math.max(maxParent, Math.min(...producerDepths));
        }
        if (allResolved) depth = maxParent + 1;
      }
      if (depth !== undefined && depth < (staticDepth.get(s.key) ?? Infinity)) {
        staticDepth.set(s.key, depth);
        changed = true;
      }
    }
  }

  // 1. `dropped-seed`: terminal step at hop depth >= 2 writes a final deliverable without a seed in its inputs.
  for (const s of pb.steps) {
    const unconsumed = unconsumedOutputsOf(s).filter((o) => !o.path.includes('*'));
    if (!unconsumed.length) continue;
    const hasConsumed = s.outputs.some((o) => isConsumedRole(o.path));
    const isTerminal = !hasConsumed || stoppingSteps.has(s.key);
    if (!isTerminal) continue;
    const depth = minDepth.get(s.key) ?? staticDepth.get(s.key);
    if (depth === undefined || depth < 2) continue;
    const readsSeed = s.inputs.some((i) => seeds.some((seed) => matches(i.path, seed)));
    if (!readsSeed) {
      const files = unconsumed.map((o) => o.path).join(', ');
      find(0, [], 'dropped-seed', s.key, `writes ${files} at hop depth ${depth} without ${seedLabel} in its inputs`, `hop depth ${depth} from ${seedLabel}`);
    }
  }

  // 2. `opaque-triage-funnel`: planner P -> wildcard W -> E [each] -> W2 -> S [complete] without companion manifest from P into S.
  for (const planner of pb.steps) {
    const exactManifests = planner.outputs.filter((o) => !o.path.includes('*')).map((o) => o.path);
    for (const wild of planner.outputs.filter((o) => o.path.includes('*'))) {
      const workers = pb.steps.filter((e) => e.inputs.some((i) => i.mode === 'each' && overlaps(i.path, wild.path)));
      for (const worker of workers) {
        for (const workerOut of worker.outputs) {
          const synths = pb.steps.filter((s) => s.inputs.some((i) => i.mode === 'complete' && overlaps(i.path, workerOut.path)));
          for (const synth of synths) {
            const manifestReachesSynth =
              exactManifests.length > 0 &&
              (synth.inputs.some((i) => i.mode === 'single' && exactManifests.some((m) => overlaps(i.path, m))) ||
                reachableFromRoles(exactManifests, worker.key).has(synth.key));
            if (!manifestReachesSynth) {
              find(
                0,
                [],
                'opaque-triage-funnel',
                planner.key,
                `fans out via ${wild.path} into ${synth.key} without passing a triage/exclusion manifest`,
                `${planner.key} -> ${worker.key} [each ${wild.path}] -> ${synth.key}`,
              );
            }
          }
        }
      }
    }
  }

  // 3. `no-empty-fanout-exit`: wildcard producer emitting 0 members leaves a rollout with no terminal deliverable.
  if (members.includes(0)) {
    for (const producer of pb.steps) {
      if (!ran.has(producer.key)) continue;
      const hasExactOutput = producer.outputs.some((o) => !o.path.includes('*'));
      for (const wild of producer.outputs.filter((o) => o.path.includes('*'))) {
        const hasFanoutConsumer = pb.steps.some((s) => s.inputs.some((i) => i.mode !== 'single' && overlaps(i.path, wild.path)));
        if (!hasFanoutConsumer) continue;
        const pair = `${producer.key}|${wild.path}`;
        const hasExit = hasExactOutput && (!observedZeroMember.has(pair) || zeroMemberReachedTerminal.has(pair));
        if (!hasExit) {
          find(
            0,
            [],
            'no-empty-fanout-exit',
            producer.key,
            `fans out via ${wild.path} with no empty-fanout exit reaching a terminal deliverable`,
            `0 members of ${wild.path} leaves no terminal output`,
          );
        }
      }
    }
  }

  // 4. `split-leaf-output`: mid-graph step writes an unconsumed sibling deliverable leaf alongside a separate terminal artifact.
  for (const mid of pb.steps) {
    const unconsumed = unconsumedOutputsOf(mid);
    if (!unconsumed.length) continue;
    const consumedExact = mid.outputs.filter((o) => !o.path.includes('*') && isConsumedRole(o.path));
    if (!consumedExact.length) continue;
    const downstream = reachableFromRoles(consumedExact.map((o) => o.path));
    // A step in a loop whose consumed output cycles back to itself uses its unconsumed output as the loop's stopping report.
    if (downstream.has(mid.key)) continue;
    const unconsumedPaths = new Set(unconsumed.map((o) => o.path));
    const separateTerminals = [...downstream]
      .filter((key) => key !== mid.key)
      .flatMap((key) => {
        const step = pb.steps.find((s) => s.key === key)!;
        return unconsumedOutputsOf(step)
          .filter((o) => !o.path.includes('*') && !unconsumedPaths.has(o.path))
          .map((o) => o.path);
      });
    const uniqueTerminals = [...new Set(separateTerminals)];
    if (uniqueTerminals.length) {
      find(
        0,
        [],
        'split-leaf-output',
        mid.key,
        `writes unconsumed ${unconsumed.map((o) => o.path).join(', ')} alongside separate terminal output ${uniqueTerminals.join(', ')}`,
        `${mid.key} leaves ${unconsumed.map((o) => o.path).join(', ')} unconsumed while downstream writes ${uniqueTerminals.join(', ')}`,
      );
    }
  }
}
