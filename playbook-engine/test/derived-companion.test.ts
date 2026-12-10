/**
 * The derived-companion hold (issue #307): a base artifact and the artifact
 * derived from it, bound into one execution, must be in a producer/consumer
 * relation. In the window between a new evidence ledger and the draft
 * synthesized from it, the stale draft never pairs with the new ledger; the
 * step waits for the draft derived from its exact ledger, and exactly one
 * continuation decision follows. Mirrors RCA §2b and the design's T1–T5.
 */
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';
import type { Launch } from '../src/harness.ts';
import { schedule } from '../src/schedule.ts';
import { apply, type Event, type Occurrence, stateFromJson } from '../src/state.ts';
import { complete, FakeHarness, type FakeSession } from './fake-harness.ts';
import { byStep, openEngine, playbook, settle, step, taskDir, writeText } from './helpers.ts';

/** The wave fixture of RCA §2b: the material link of the bundled academic survey. */
const wavePlaybook = () =>
  playbook([
    step('consolidate-evidence', { inputs: [{ path: 'review-brief.md', mode: 'single' }, { path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'survey-evidence.md' }] }),
    step('draft-survey', { inputs: [{ path: 'review-brief.md', mode: 'single' }, { path: 'survey-evidence.md', mode: 'single' }], outputs: [{ path: 'survey-draft.md' }] }),
    step('continue-review', {
      inputs: [
        { path: 'review-brief.md', mode: 'single' },
        { path: 'survey-evidence.md', mode: 'single' },
        { path: 'survey-draft.md', mode: 'single' },
      ],
      outputs: [{ path: 'ticket.md' }, { path: 'review-stopping-report.md' }],
    }),
    step('plan-search', { inputs: [{ path: 'review-brief.md', mode: 'single' }, { path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'search-plan.md' }] }),
  ]);

type OccState = { seeds: Occurrence[]; executions: Map<string, { id: string; receipt: Occurrence[] | null; inputs: Record<string, string[]> }> };
const occurrencesOf = (state: OccState): Occurrence[] => [...state.seeds, ...[...state.executions.values()].flatMap((e) => e.receipt ?? [])];

/** Producer-granular lineage: does the companion's producer descend from the base's producer? */
function descends(state: OccState, baseOcc: string, compOcc: string): boolean {
  const byId = new Map(occurrencesOf(state).map((o) => [o.id, o]));
  const baseProducer = byId.get(baseOcc)?.producer ?? null;
  const compProducer = byId.get(compOcc)?.producer ?? null;
  if (baseProducer === null || baseProducer === compProducer) return true;
  if (!compProducer) return false;
  const stack = [compProducer];
  const seen = new Set<string>();
  while (stack.length) {
    const id = stack.pop()!;
    if (id === baseProducer) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const iid of Object.values(state.executions.get(id)?.inputs ?? {}).flat()) {
      const p = byId.get(iid)?.producer ?? null;
      if (p && !seen.has(p)) stack.push(p);
    }
  }
  return false;
}

function assertDerivedCompanions(state: OccState, base: string, companion: string): void {
  for (const e of state.executions.values()) {
    if (!(base in e.inputs) || !(companion in e.inputs)) continue;
    assert.ok(descends(state, e.inputs[base][0], e.inputs[companion][0]), `${e.id}: ${companion} does not descend from ${base}`);
  }
}

async function until(cond: () => boolean, maxTicks = 400): Promise<void> {
  for (let i = 0; i < maxTicks && !cond(); i++) {
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
  }
  assert.ok(cond(), 'condition never became true');
}

/** Drive the engine while waiting for a condition: each round ticks, then lets harness scripts run. */
async function untilTick(engine: { tick: () => Promise<void> }, cond: () => boolean, maxTicks = 400): Promise<void> {
  for (let i = 0; i < maxTicks && !cond(); i++) {
    await engine.tick();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
  }
  assert.ok(cond(), 'condition never became true');
}

const seedPair = (d: ReturnType<typeof taskDir>) => {
  writeText(join(d.root, 'review-brief.md'), 'the fixed brief');
  writeText(join(d.root, 'ticket.md'), 'the task');
  return [
    { role: 'review-brief.md', path: join(d.root, 'review-brief.md') },
    { role: 'ticket.md', path: join(d.root, 'ticket.md') },
  ];
};

test('T1 window regression: the stale draft never pairs with the new ledger, then exactly one (ledger, draft)', async () => {
  const dir = taskDir();
  // Hold draft-survey launches after the first until released. Wave 2's ledger then publishes first.
  const held = new Set<string>();
  const released = new Map<string, () => void>();
  const harness = new FakeHarness(async (launch: Launch, session: FakeSession) => {
    if (launch.step === 'draft-survey' && holdGate.shouldHold(launch.executionId)) {
      held.add(launch.executionId);
      await new Promise<void>((r) => released.set(launch.executionId, r));
      session.status = { kind: 'running' };
    }
    // Conclude after the second continuation so the wave loop terminates.
    if (launch.step === 'continue-review' && byStep(engine, 'continue-review').length > 1) {
      writeText(launch.outputs['review-stopping-report.md'], 'stop');
    } else {
      for (const [role, path] of Object.entries(launch.outputs)) if (!role.includes('*')) writeText(path, `x ${launch.executionId}`);
    }
    await complete(launch, session);
  });
  const holdGate = { shouldHold: (_id: string) => false };
  const engine = openEngine(wavePlaybook(), harness, dir);
  engine.seed(seedPair(dir));

  // Wave 1 completes: ledger A, draft A, one (A, A) continuation.
  await untilTick(engine, () => byStep(engine, 'continue-review').length === 1 && byStep(engine, 'continue-review')[0].status === 'done');
  const [crA] = byStep(engine, 'continue-review');
  const ledgerAId = crA.inputs['survey-evidence.md'][0];
  const draftAId = crA.inputs['survey-draft.md'][0];

  // Turn on the hold before wave 2's draft is launched, so its ledger lands first (the ticket's step 2).
  let heldDraft: string | null = null;
  holdGate.shouldHold = (id) => {
    if (heldDraft) return false;
    heldDraft = id;
    return true;
  };
  await untilTick(engine, () => heldDraft !== null && byStep(engine, 'consolidate-evidence').length >= 2);
  const draftB = engine.state.executions.get(heldDraft!)!;
  const ledgerBId = draftB.inputs['survey-evidence.md'][0];
  assert.notEqual(ledgerBId, ledgerAId);
  assert.equal(byStep(engine, 'continue-review').length, 1, 'no stale (ledger B, draft A) pairing in the window');
  const blocked = engine.diagnose().blocked;
  assert.ok(blocked.some((b) => b.step === 'continue-review' && b.selector === 'survey-draft.md' && b.reason.includes('draft-survey')), `visible waiting condition names the draft writer: ${JSON.stringify(blocked)}`);

  for (const release of released.values()) release();
  await settle(engine);
  const crs = byStep(engine, 'continue-review');
  assert.equal(crs.length, 2, 'exactly one continuation decision for ledger B');
  const crB = crs.find((c) => c.inputs['survey-evidence.md'][0] === ledgerBId)!;
  assert.notEqual(crB.inputs['survey-draft.md'][0], draftAId, 'ledger B bound its derived draft');
  assert.ok(descends(engine.state, ledgerBId, crB.inputs['survey-draft.md'][0]));
  assertDerivedCompanions(engine.state, 'survey-evidence.md', 'survey-draft.md');
  assert.equal(byStep(engine, 'plan-search').length, 2, 'one planner per continuation ticket');
});

test('T2 same-pass co-reservation: schedule() holds continue-review and offers the draft in the same pass', async () => {
  const dir = taskDir();
  const pb = wavePlaybook();
  const seedOccs: Occurrence[] = [
    { id: 'seed/review-brief.md', role: 'review-brief.md', path: join(dir.root, 'review-brief.md'), producer: null },
    { id: 'seed/ticket.md', role: 'ticket.md', path: join(dir.root, 'ticket.md'), producer: null },
  ];
  const out = (id: string, i: number, role: string): Occurrence => ({ id: `${id}/${role}`, role, path: join(dir.root, 'out', id, `${i}-${role}`), producer: id });
  const resv = (id: string, s: string, inputs: Record<string, string[]>): Event => ({ t: 'reserved', execution: { id, step: s, depth: 1, inputs, outDir: join(dir.root, 'out', id), origin: null, automatic: true } });
  const done = (id: string, published: Occurrence[]): Event[] => [{ t: 'accepted', execId: id, published }, { t: 'exited', execId: id }];

  const events: Event[] = [
    { t: 'seeded', occurrences: seedOccs },
    resv('e1', 'consolidate-evidence', { 'review-brief.md': ['seed/review-brief.md'], 'ticket.md': ['seed/ticket.md'] }),
    ...done('e1', [out('e1', 0, 'survey-evidence.md')]),
    resv('e3', 'draft-survey', { 'review-brief.md': ['seed/review-brief.md'], 'survey-evidence.md': ['e1/survey-evidence.md'] }),
    ...done('e3', [out('e3', 0, 'survey-draft.md')]),
    resv('e4', 'continue-review', { 'review-brief.md': ['seed/review-brief.md'], 'survey-evidence.md': ['e1/survey-evidence.md'], 'survey-draft.md': ['e3/survey-draft.md'] }),
    ...done('e4', [out('e4', 0, 'ticket.md')]),
    resv('e5', 'consolidate-evidence', { 'review-brief.md': ['seed/review-brief.md'], 'ticket.md': ['e4/ticket.md'] }),
    ...done('e5', [out('e5', 0, 'survey-evidence.md')]),
  ];
  const state = stateFromJson({ seeds: [], executions: [], ambiguities: [] });
  for (const ev of events) apply(state, ev);

  const before = schedule(pb, state);
  assert.equal(before.reservations.filter((r) => r.step === 'continue-review').length, 0, 'the stale (ledger B, draft A) binding is not reserved in the same pass');
  assert.equal(before.reservations.filter((r) => r.step === 'draft-survey').length, 1, 'the draft for ledger B is offered in the same pass');
  assert.ok(before.blocked.some((b) => b.step === 'continue-review' && b.selector === 'survey-draft.md'), JSON.stringify(before.blocked));

  apply(state, { t: 'reserved', execution: { id: 'e7', step: 'draft-survey', depth: 1, inputs: { 'review-brief.md': ['seed/review-brief.md'], 'survey-evidence.md': ['e5/survey-evidence.md'] }, outDir: join(dir.root, 'out/e7'), origin: null, automatic: true } });
  apply(state, { t: 'started', execId: 'e7', sessionId: 's7' });
  const live = schedule(pb, state);
  assert.equal(live.reservations.filter((r) => r.step === 'continue-review').length, 0, 'still held while draft B is live');

  apply(state, { t: 'accepted', execId: 'e7', published: [out('e7', 0, 'survey-draft.md')] });
  apply(state, { t: 'exited', execId: 'e7' });
  const after = schedule(pb, state);
  const crs = after.reservations.filter((r) => r.step === 'continue-review');
  assert.equal(crs.length, 1);
  assert.deepEqual(crs[0].inputs['survey-evidence.md'], ['e5/survey-evidence.md']);
  assert.deepEqual(crs[0].inputs['survey-draft.md'], ['e7/survey-draft.md']);
});

test('T3 writer failure is visible, never a stale fallback, and resume delivers the pair', async () => {
  const dir = taskDir();
  const holdGate = { shouldHold: (_id: string) => false };
  let crashed = false;
  const harness = new FakeHarness(async (launch: Launch, session: FakeSession) => {
    if (launch.step === 'draft-survey' && holdGate.shouldHold(launch.executionId)) {
      crashed = true;
      throw new Error('draft writer crashed');
    }
    if (launch.step === 'continue-review' && byStep(engine, 'continue-review').length > 1) {
      writeText(launch.outputs['review-stopping-report.md'], 'stop');
    } else {
      for (const [role, path] of Object.entries(launch.outputs)) if (!role.includes('*')) writeText(path, `x ${launch.executionId}`);
    }
    await complete(launch, session);
  });
  const engine = openEngine(wavePlaybook(), harness, dir);
  engine.seed(seedPair(dir));
  await untilTick(engine, () => byStep(engine, 'continue-review').length === 1 && byStep(engine, 'continue-review')[0].status === 'done');

  let failedDraft: string | null = null;
  holdGate.shouldHold = (id) => {
    if (failedDraft) return false;
    failedDraft = id;
    return true;
  };
  await untilTick(engine, () => failedDraft !== null && engine.state.executions.get(failedDraft!)?.status === 'failed');
  const failed = engine.state.executions.get(failedDraft!)!;
  assert.ok(crashed);
  assert.equal(byStep(engine, 'continue-review').length, 1, 'no stale (ledger B, draft A) fallback while the writer is failed');
  const blocked = engine.diagnose().blocked;
  assert.ok(
    blocked.some((b) => b.step === 'continue-review' && b.selector === 'survey-draft.md' && b.reason.includes('draft-survey') && b.reason.includes(failed.id)),
    `the visible condition names the failed writer: ${JSON.stringify(blocked)}`,
  );
  await engine.resume(failed.id);
  await settle(engine);
  const crs = byStep(engine, 'continue-review');
  assert.equal(crs.length, 2, 'exactly one continuation decision for ledger B');
  assertDerivedCompanions(engine.state, 'survey-evidence.md', 'survey-draft.md');
});

test('T4 blast radius: a delayed sibling aggregate never pairs with the previous wave', async () => {
  const dir = taskDir();
  const loop = playbook([
    step('prepare-wave', { inputs: [{ path: 'turn.md', mode: 'single' }, { path: 'resolved.md', mode: 'single' }], outputs: [{ path: 'screening-wave.md' }] }),
    step('aggregate-a', { inputs: [{ path: 'screening-wave.md', mode: 'single' }, { path: 'items.txt', mode: 'single' }], outputs: [{ path: 'title-a-complete.md' }] }),
    step('aggregate-b', { inputs: [{ path: 'screening-wave.md', mode: 'single' }, { path: 'items.txt', mode: 'single' }], outputs: [{ path: 'title-b-complete.md' }] }),
    step('resolve', { inputs: [{ path: 'screening-wave.md', mode: 'single' }, { path: 'title-a-complete.md', mode: 'single' }, { path: 'title-b-complete.md', mode: 'single' }], outputs: [{ path: 'resolved.md' }] }),
  ]);
  const holdGate = { shouldHold: (_id: string) => false };
  const released = new Map<string, () => void>();
  const harness = new FakeHarness(async (launch: Launch, session: FakeSession) => {
    if (launch.step === 'aggregate-b' && holdGate.shouldHold(launch.executionId)) {
      await new Promise<void>((r) => released.set(launch.executionId, r));
      session.status = { kind: 'running' };
    }
    for (const [, path] of Object.entries(launch.outputs)) writeText(path, `x ${launch.executionId}`);
    await complete(launch, session);
  });
  const engine = openEngine(loop, harness, dir);
  writeText(join(dir.root, 'turn.md'), 'wave');
  writeText(join(dir.root, 'items.txt'), 'items');
  writeText(join(dir.root, 'resolved.md'), 'prior');
  engine.seed([
    { role: 'turn.md', path: join(dir.root, 'turn.md') },
    { role: 'items.txt', path: join(dir.root, 'items.txt') },
    { role: 'resolved.md', path: join(dir.root, 'resolved.md') },
  ]);
  await untilTick(engine, () => byStep(engine, 'resolve').length >= 1 && byStep(engine, 'prepare-wave').length >= 2);

  let delayed: string | null = null;
  holdGate.shouldHold = (id) => {
    if (delayed) return false;
    delayed = id;
    return true;
  };
  await untilTick(engine, () => delayed !== null && engine.state.executions.get(delayed!)?.status === 'live');
  const waveOcc = engine.state.executions.get(delayed!)!.inputs['screening-wave.md'][0];
  assert.equal(byStep(engine, 'resolve').filter((r) => r.inputs['screening-wave.md'][0] === waveOcc).length, 0, 'no resolve bound to a previous wave aggregate');
  for (const release of released.values()) release();
  await settle(engine);
  assertDerivedCompanions(engine.state, 'screening-wave.md', 'title-a-complete.md');
  assertDerivedCompanions(engine.state, 'screening-wave.md', 'title-b-complete.md');
});