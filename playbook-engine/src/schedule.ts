/**
 * The scheduler: a pure function from (playbook, state) to the executions that
 * may now be reserved. This is the transition relation → of the paper made
 * concrete: which operations have an admissible input set available.
 *
 * It decides only eligibility. Capacity, coding exclusivity and launching are
 * the engine's job. Nothing here reads the filesystem or the clock.
 *
 * Binding rule
 * ------------
 * The paper describes companion inputs by outcome: a request must bind the
 * review it was derived from, not the newest review. We get that from
 * provenance alone, using which executions read which occurrences:
 *
 *   1. A candidate for a slot is an available occurrence matching it, or for
 *      a `complete` slot a closed nonempty collection.
 *   2. The trigger is the most downstream candidate: nothing in another slot
 *      descends from it. For a step with a collection input only the
 *      collection triggers; `single` slots are companions.
 *   3. For each companion slot, candidates downstream of the trigger are
 *      excluded (they are their own triggers). If any remaining candidate is
 *      upstream of the trigger or shares its producer, only those count.
 *   4. A candidate is shadowed by another of the same role that descends from
 *      it: a newer loop pass supersedes the pass it grew from.
 *   5. Zero candidates: wait. More than one: record an ambiguity and bind
 *      nothing. Exactly one: bind, unless it is unrelated to the trigger and
 *      does not itself resolve back to this trigger alone, which would join two
 *      independent families by position.
 *   6. A binding already recorded is never reserved twice.
 *   7. A base artifact and the artifact derived from it, bound into one
 *      execution, must be in a producer/consumer relation. For two `single`
 *      slots where the playbook derives the second role from the first
 *      (some step reads the first and publishes the second, and not the
 *      reverse), the bound occurrences must descend-produce: the companion's
 *      producer derived from the base's producer, or they share it, or the
 *      base is a seed. A pair that fails is a generation mismatch and the
 *      binding is never reserved: it waits for the derived companion, or
 *      surfaces a visible blocked condition when none will come. It never
 *      falls back to the stale companion — that is the duplicate-wave defect
 *      of issue #307 (a new evidence ledger paired with the previous pass's
 *      draft).
 *
 * Cost
 * ----
 * Two things keep a tick proportional to new work rather than to history.
 * A trigger that already has a bound execution is final (its binding paired
 * every derived companion that could still arrive, or none was obtainable and
 * nothing was reserved, so no occurrence upstream of it can change its pairing)
 * and is skipped before any resolution. And "is execution P upstream of Q" is
 * one bit test against Q's ancestor bitset, built once per execution and kept
 * in a SchedulerCache across ticks. Shadow checks look at the next candidate
 * first, so in a loop each superseded pass is dismissed by its successor in
 * one test. The derived-companion pair check and its in-flight hold reuse the
 * same O(1) bitsets, and the hold scans only unfinished work (the working set),
 * never history. None of this changes a result; an empty cache recomputes the
 * same answers.
 */
import { collectionInput, type Input, matches, overlaps, type Playbook, type Step } from './playbook.ts';
import { type Ambiguity, available, isDone, type Occurrence, occurrences, type State } from './state.ts';

export interface Reservation {
  step: string;
  inputs: Record<string, string[]>;
  depth: number;
  origin: string | null;
}

/** A `complete` collection that exists but may not be consumed yet, and why. For people, not for the engine. */
export interface Blocked {
  step: string;
  selector: string;
  reason: string;
}

export interface Schedule {
  reservations: Reservation[];
  ambiguities: Ambiguity[];
  blocked: Blocked[];
}

/** Role selectors r2 derived from r1: some step reads r1 and publishes r2. Direct (one-step) derivation. */
function derivesFrom(pb: Playbook, r1: string, r2: string): boolean {
  return pb.steps.some((s) => s.outputs.some((o) => overlaps(o.path, r2)) && s.inputs.some((i) => overlaps(i.path, r1)));
}

/**
 * Derived facts that never change once an execution is reserved. Safe to keep
 * for the life of an engine and safe to throw away: it only saves work.
 */
export class SchedulerCache {
  /** Execution id → dense index in reservation order. Ancestors always have smaller indices. */
  readonly index = new Map<string, number>();
  /** Execution id → bitset over indices of its ancestors, itself included. Memory is E²/16 bytes in the worst case. */
  readonly ancestors = new Map<string, Uint32Array>();
}

/** A candidate binding for one slot: one occurrence, or one closed collection. */
interface Cand {
  key: string;
  ids: string[];
  producers: Set<string | null>;
  /** Non-seed producer ids, and their indices in the cache. */
  pids: string[];
  pidx: number[];
  /** Contains a seed occurrence. Seeds are upstream of everything and never shadow. */
  seed: boolean;
  /** Lazily built union of the producers' ancestor bitsets. */
  anc?: Uint32Array;
  /** A `complete` collection only: the fan-out it gathers. */
  group?: string;
}

type Pick = { kind: 'one'; cand: Cand } | { kind: 'none' } | { kind: 'many'; cands: Cand[] };

/**
 * During a dry run, distinguish a real endpoint from a publication waiting for another contributor.
 * Only holds involving the proposed occurrences affect the assessment.
 */
export interface RoutingTrace {
  contributed: Set<string>;
  waiting: boolean;
  ambiguous: boolean;
}

export function schedule(pb: Playbook, state: State, cache = new SchedulerCache(), trace?: RoutingTrace): Schedule {
  const out: Schedule = { reservations: [], ambiguities: [], blocked: [] };
  const held = (ids: string[], ambiguous = false) => {
    if (!trace || !ids.some((id) => trace.contributed.has(id))) return;
    trace.waiting = true;
    if (ambiguous) trace.ambiguous = true;
  };
  const occs = available(state);
  const byId = new Map(occurrences(state).map((o) => [o.id, o]));
  const exec = (id: string | null) => (id === null ? undefined : state.executions.get(id));
  const stepOf = new Map(pb.steps.map((s) => [s.key, s]));

  // ---- ancestry as bitsets ---------------------------------------------------
  for (const id of state.executions.keys()) if (!cache.index.has(id)) cache.index.set(id, cache.index.size);
  const ancestorBits = (execId: string): Uint32Array => {
    let bits = cache.ancestors.get(execId);
    if (bits) return bits;
    const i = cache.index.get(execId)!;
    bits = new Uint32Array((i >> 5) + 1);
    bits[i >> 5] |= 1 << (i & 31);
    for (const id of Object.values(state.executions.get(execId)!.inputs).flat()) {
      const producer = byId.get(id)?.producer;
      if (!producer) continue;
      const parent = ancestorBits(producer);
      for (let w = 0; w < parent.length; w++) bits[w] |= parent[w];
    }
    cache.ancestors.set(execId, bits);
    return bits;
  };
  const bit = (bits: Uint32Array, i: number): boolean => i >> 5 < bits.length && ((bits[i >> 5] >>> (i & 31)) & 1) === 1;
  /** Ancestors of every producer of a candidate, as one bitset. A single occurrence shares its producer's. */
  const ancOf = (c: Cand): Uint32Array => {
    if (c.anc) return c.anc;
    const sets = c.pids.map(ancestorBits);
    if (sets.length === 1) return (c.anc = sets[0]);
    const union = new Uint32Array(Math.max(0, ...sets.map((s) => s.length)));
    for (const s of sets) for (let w = 0; w < s.length; w++) union[w] |= s[w];
    return (c.anc = union);
  };
  const mk = (key: string, ids: string[]): Cand => {
    const producers = new Set(ids.map((id) => byId.get(id)!.producer));
    const pids = [...producers].filter((p): p is string => p !== null);
    return { key, ids, producers, pids, pidx: pids.map((p) => cache.index.get(p)!), seed: producers.has(null) };
  };

  // ---- derived-companion pairs (issue #307, design §3.2) --------------------
  /** Ordered `single` slot pairs where the second role is derived from the first, one direction only. */
  const derivedPairs = (step: Step): Array<[Input, Input]> => {
    const out: Array<[Input, Input]> = [];
    for (const s1 of step.inputs) {
      if (s1.mode !== 'single') continue;
      for (const s2 of step.inputs) {
        if (s2.mode !== 'single' || s1 === s2) continue;
        if (derivesFrom(pb, s1.path, s2.path) && !derivesFrom(pb, s2.path, s1.path)) out.push([s1, s2]);
      }
    }
    return out;
  };
  /** Bits of every producer of an execution's bound inputs, so we can ask "did this work derive from X?". */
  const lineage = (execId: string): Uint32Array => ancestorBits(execId);
  const producerIdx = (id: string | null): number | null => (id === null ? null : cache.index.get(id) ?? null);
  /** Generation check: the companion occurrence descends from the base, shares its producer, or the base is a seed. */
  const derivedGeneration = (base: Occurrence, comp: Occurrence): boolean => {
    if (base.producer === null || base.producer === comp.producer) return true;
    const ci = producerIdx(comp.producer);
    const bi = producerIdx(base.producer);
    return ci !== null && bi !== null && bit(lineage(comp.producer!), bi);
  };
  /** The generation-mismatched pairs of a prospective binding. */
  const mismatches = (step: Step, inputs: Record<string, string[]>): Array<[Input, Input, Occurrence, Occurrence]> => {
    const bad: Array<[Input, Input, Occurrence, Occurrence]> = [];
    for (const [s1, s2] of derivedPairs(step)) {
      const o1 = byId.get((inputs[s1.path] ?? [])[0] ?? '');
      const o2 = byId.get((inputs[s2.path] ?? [])[0] ?? '');
      if (!o1 || !o2) continue;
      if (!derivedGeneration(o1, o2)) bad.push([s1, s2, o1, o2]);
    }
    return bad;
  };
  /** Lines of a same-pass reservation: ancestors through the producers of the inputs it will read. */
  const reservationLineage = (inputs: Record<string, string[]>): Uint32Array => {
    const pids = [...new Set(Object.values(inputs).flat().map((id) => byId.get(id)?.producer).filter((p): p is string => !!p))];
    const sets = pids.map((p) => lineage(p));
    if (!sets.length) return new Uint32Array(0);
    const union = new Uint32Array(Math.max(...sets.map((s) => s.length)));
    for (const s of sets) for (let w = 0; w < s.length; w++) union[w] |= s[w];
    return union;
  };
  /** Unfinished work (reserved, live, finishing or failed — resumable) plus this pass's reservations, that can publish `role`. */
  const unfinishedForRole = (role: string, samePass: Array<{ step: string; inputs: Record<string, string[]> }>): Array<{ label: string; lineage: Uint32Array; kind: string }> => {
    const out: Array<{ label: string; lineage: Uint32Array; kind: string }> = [];
    for (const e of state.executions.values()) {
      if (isDone(e)) continue;
      const s = stepOf.get(e.step);
      if (!s?.outputs.some((o) => overlaps(o.path, role))) continue;
      out.push({ label: `${e.step} ${e.id} (${e.status})`, lineage: lineage(e.id), kind: e.status });
    }
    for (const r of samePass) {
      const s = stepOf.get(r.step);
      if (!s?.outputs.some((o) => overlaps(o.path, role))) continue;
      out.push({ label: `${r.step} (reserved)`, lineage: reservationLineage(r.inputs), kind: 'reserved' });
    }
    return out;
  };

  /** Does some member of `c` descend from a producer of `of`, without sharing it? */
  const isDownstream = (c: Cand, of: Cand) => of.pidx.some((p) => !c.pidx.includes(p) && bit(ancOf(c), p));
  /** Seeds are upstream of everything. */
  const isUpstreamOrSibling = (c: Cand, of: Cand) => c.seed || c.pidx.some((p) => bit(ancOf(of), p));
  const shadows = (newer: Cand, older: Cand) =>
    newer !== older && (older.seed ? !newer.seed : older.pidx.some((p) => !newer.pidx.includes(p) && bit(ancOf(newer), p)));

  /** Is `e` inside the fan-out rooted at `origin`, however deeply nested? Each root's own origin is the fan-out around it. */
  const inside = (e: { origin: string | null }, origin: string): boolean => {
    for (let o = e.origin; o; o = exec(o)?.origin ?? null) if (o === origin) return true;
    return false;
  };

  // Occurrences an execution read, transitively, without leaving its fan-out.
  // Used only for source coverage of a closing collection; the sources are the
  // fan-out root's own outputs, so nothing upstream of the root can matter.
  const readMemo = new Map<string, Set<string>>();
  const readWithin = (execId: string, origin: string): Set<string> => {
    const memoKey = `${origin} ${execId}`;
    let set = readMemo.get(memoKey);
    if (set) return set;
    set = new Set();
    readMemo.set(memoKey, set);
    for (const id of Object.values(state.executions.get(execId)!.inputs).flat()) {
      set.add(id);
      const producer = exec(byId.get(id)?.producer ?? null);
      if (producer && inside(producer, origin)) for (const x of readWithin(producer.id, origin)) set.add(x);
    }
    return set;
  };

  // ---- what is already bound ---------------------------------------------------
  const groupOf = (m: Occurrence) => exec(m.producer)?.origin ?? m.producer ?? 'seed';
  const collectionKey = (slot: Input, origin: string) => `${slot.path}@${origin}`;
  const bound = new Set<string>();
  const boundTriggers = new Set<string>();
  for (const e of state.executions.values()) {
    bound.add(bindingKey(e.step, e.inputs));
    for (const slot of stepOf.get(e.step)!.inputs) {
      const ids = e.inputs[slot.path];
      if (!ids?.length) continue;
      const key = slot.mode === 'complete' ? collectionKey(slot, groupOf(byId.get(ids[0])!)) : ids[0];
      boundTriggers.add(`${e.step} ${slot.path} ${key}`);
    }
  }
  const isBoundTrigger = (step: Step, slot: Input, key: string) => boundTriggers.has(`${step.key} ${slot.path} ${key}`);
  const reported = new Set(state.ambiguities.map(ambiguityKey));

  const single = (o: Occurrence): Cand => mk(o.id, [o.id]);
  const candMemo = new Map<string, Cand[]>();
  const candidatesFor = (step: Step, slot: Input): Cand[] => {
    const key = `${step.key} ${slot.path}`;
    let cands = candMemo.get(key);
    if (!cands) {
      cands = slot.mode === 'complete' ? closedCollections(step, slot) : occs.filter((o) => matches(slot.path, o.role)).map(single);
      candMemo.set(key, cands);
    }
    return cands;
  };

  /** Rules 3 to 5 for one companion slot, seen from `from`. */
  const pick = (step: Step, slot: Input, from: Cand): Pick => {
    let cands = candidatesFor(step, slot).filter((c) => !isDownstream(c, from));
    const related = cands.filter((c) => isUpstreamOrSibling(c, from));
    if (related.length) cands = related;
    // Scan from the next candidate first: in a loop the next pass shadows this one, so superseded passes drop in one test.
    const all = cands;
    cands = all.filter((c, i) => {
      for (let j = 1; j < all.length; j++) if (shadows(all[(i + j) % all.length], c)) return false;
      return true;
    });
    if (cands.length === 1) return { kind: 'one', cand: cands[0] };
    return cands.length === 0 ? { kind: 'none' } : { kind: 'many', cands };
  };

  for (const step of pb.steps) {
    // A step with no inputs runs exactly once, at the start.
    if (step.inputs.length === 0) {
      if (!bound.has(bindingKey(step.key, {}))) out.reservations.push({ step: step.key, inputs: {}, depth: 1, origin: null });
      continue;
    }

    const collection = collectionInput(step);
    const triggerSlots = collection ? [collection] : step.inputs;
    for (const slot of triggerSlots) {
      const others = step.inputs.filter((i) => i !== slot);
      const triggers = candidatesFor(step, slot);
      // A new companion may arrive before the collection that would trigger its step.
      if (trace && collection && !triggers.length) {
        for (const companion of others) for (const candidate of candidatesFor(step, companion)) held(candidate.ids);
      }
      for (const trigger of triggers) {
        if (isBoundTrigger(step, slot, trigger.key)) continue; // final: see "Cost" above
        if (others.some((k) => candidatesFor(step, k).some((c) => isDownstream(c, trigger)))) continue; // not the most downstream element

        const inputs: Record<string, string[]> = { [slot.path]: trigger.ids };
        let complete = true;
        for (const k of others) {
          const p = pick(step, k, trigger);
          if (p.kind === 'many') {
            const a: Ambiguity = { step: step.key, slot: k.path, trigger: trigger.key, candidates: p.cands.map((c) => c.key) };
            if (!reported.has(ambiguityKey(a))) {
              reported.add(ambiguityKey(a));
              out.ambiguities.push(a);
            }
          }
          if (p.kind !== 'one') {
            if (trace) held([...Object.values(inputs).flat(), ...(p.kind === 'many' ? p.cands.flatMap((c) => c.ids) : [])], p.kind === 'many');
            complete = false;
            break;
          }
          if (!isUpstreamOrSibling(p.cand, trigger)) {
            const back = pick(step, slot, p.cand);
            if (back.kind !== 'one' || back.cand.key !== trigger.key) {
              if (trace) held([...Object.values(inputs).flat(), ...p.cand.ids], true);
              complete = false;
              break;
            }
          }
          inputs[k.path] = p.cand.ids;
        }
        if (!complete) continue;

        // Derived-companion hold (issue #307): never reserve a base with a companion not derived from it.
        const bad = mismatches(step, inputs);
        if (bad.length) {
          const [s1, s2, baseOcc, compOcc] = bad[0];
          const pending = unfinishedForRole(s2.path, out.reservations).filter((w) => {
            const bi = producerIdx(baseOcc.producer);
            return baseOcc.producer === null || (bi !== null && bit(w.lineage, bi));
          });
          const producerLabel = pending.length ? pending.map((w) => w.label).join(', ') : 'no unfinished publisher';
          const reason = pending.length
            ? `waiting for ${producerLabel} — ${s2.path} derived from ${baseOcc.id}`
            : `${s2.path} derived from ${baseOcc.id} will not arrive: ${producerLabel} — awaiting a human; the earlier ${compOcc.id} must not be paired with ${baseOcc.id}`;
          out.blocked.push({ step: step.key, selector: s2.path, reason });
          if (trace) held([...Object.values(inputs).flat()]);
          continue;
        }

        const key = bindingKey(step.key, inputs);
        if (bound.has(key)) continue;
        bound.add(key);
        const depth = 1 + Math.max(0, ...Object.values(inputs).flat().map((id) => exec(byId.get(id)!.producer)?.depth ?? 0));
        out.reservations.push({ step: step.key, inputs, depth, origin: originFor(slot, trigger) });
      }
    }
  }
  return out;

  /** Which fan-out the new execution belongs to: the innermost one. See Execution.origin. */
  function originFor(slot: Input, trigger: Cand): string | null {
    // A merge stands one level out from the fan-out it consumed: outside it, inside the one around it (none for a top-level root).
    if (slot.mode === 'complete') return trigger.group === undefined || trigger.group === 'seed' ? null : (exec(trigger.group)?.origin ?? null);
    const producer = [...trigger.producers][0]; // single and each triggers have exactly one
    // Every family roots its own fan-out, even inside another one: that is what keeps nested collections apart.
    if (slot.mode === 'each') return producer ?? 'seed';
    return exec(producer)?.origin ?? null; // a single input stays in its producer's fan-out
  }

  /**
   * Nonempty collections for a `complete` slot whose every expected
   * contributor has finished. Members are grouped by fan-out origin, so two
   * loop passes never merge into one collection.
   */
  function closedCollections(step: Step, slot: Input): Cand[] {
    const groups = new Map<string, Occurrence[]>();
    for (const m of occs.filter((o) => matches(slot.path, o.role))) {
      const g = groupOf(m);
      groups.set(g, [...(groups.get(g) ?? []), m]);
    }
    const result: Cand[] = [];
    for (const [origin, members] of groups) {
      const cand = mk(collectionKey(slot, origin), members.map((m) => m.id));
      cand.group = origin;
      // Closure is final: a collection bound once stays closed, and its membership cannot grow.
      if (isBoundTrigger(step, slot, cand.key)) {
        result.push(cand);
        continue;
      }
      // Published directly by the root (or seeds): closed as soon as it is available.
      const direct = members.every((m) => !exec(m.producer)?.origin);
      if (!direct) {
        const producingSteps = pb.steps.filter((s) => s.outputs.some((o) => overlaps(o.path, slot.path)));
        const workers = [...state.executions.values()].filter((e) => e.origin === origin && producingSteps.some((s) => s.key === e.step));
        const pending = workers.filter((w) => !isDone(w));
        if (pending.length) {
          if (trace) held(cand.ids);
          out.blocked.push({ step: step.key, selector: slot.path, reason: `waiting for ${pending.map((w) => `${w.step} ${w.id} (${w.status})`).join(', ')}` });
          continue;
        }
        // Every source member that fed this fan-out must be represented by a
        // finished producer. An omitted intermediate does not prune the branch.
        const rootReceipt = origin === 'seed' ? state.seeds : (exec(origin)?.receipt ?? []);
        const feeders = pb.steps.filter((s) => s.inputs.some((i) => i.mode === 'each') && producingSteps.some((p) => reaches(pb, s, p)));
        const sources = rootReceipt.filter((m) => feeders.some((s) => matches(collectionInput(s)!.path, m.role)));
        const uncovered = sources.filter((src) => !workers.some((w) => readWithin(w.id, origin).has(src.id)));
        if (uncovered.length) {
          if (trace) held(cand.ids);
          out.blocked.push({ step: step.key, selector: slot.path, reason: `no ${producingSteps.map((s) => s.key).join('/')} execution represents ${uncovered.map((s) => s.role).join(', ')}` });
          continue;
        }
      }
      result.push(cand);
    }
    return result;
  }
}

/** Static reachability in the playbook graph: can `from`'s outputs lead to `to`'s inputs? */
function reaches(pb: Playbook, from: Step, to: Step, seen = new Set<string>()): boolean {
  if (from === to) return true;
  if (seen.has(from.key)) return false;
  seen.add(from.key);
  return pb.steps.some((next) => from.outputs.some((o) => next.inputs.some((i) => overlaps(o.path, i.path))) && reaches(pb, next, to, seen));
}

function bindingKey(step: string, inputs: Record<string, string[]>): string {
  const slots = Object.keys(inputs)
    .sort()
    .map((k) => [k, [...inputs[k]].sort()]);
  return `${step} ${JSON.stringify(slots)}`;
}

function ambiguityKey(a: Ambiguity): string {
  return `${a.step} ${a.slot} ${a.trigger}`;
}
