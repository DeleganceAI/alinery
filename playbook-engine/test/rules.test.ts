/**
 * The engine's individual rules, each on the smallest playbook that shows it.
 */
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { inspectOutputs } from '../src/accept.ts';
import type { Launch } from '../src/harness.ts';
import { parsePlaybookMd } from '../src/playbook-md.ts';
import { validatePlaybook } from '../src/playbook.ts';
import { complete, FakeHarness, type FakeSession } from './fake-harness.ts';
import { byStep, openEngine, playbook, settle, step, taskDir, writeText } from './helpers.ts';

/** An agent that writes "x" to every exact output and completes. */
const writeAll = async (launch: Launch, session: FakeSession) => {
  for (const [role, path] of Object.entries(launch.outputs)) if (!role.includes('*')) writeText(path, 'x');
  await complete(launch, session);
};

const seedTicket = (dir: ReturnType<typeof taskDir>) => {
  const path = join(dir.root, 'ticket.md');
  writeText(path, 'the task');
  return [{ role: 'ticket.md', path }];
};

test('validation: wildcard ownership is unique, exact roles may be shared', () => {
  const codes = (steps: ReturnType<typeof step>[]) => validatePlaybook(playbook(steps)).map((d) => d.code);
  assert.deepEqual(codes([step('a', { outputs: [{ path: 'result-*.md' }] }), step('b', { outputs: [{ path: 'result-*.md' }] })]), ['overlapping_outputs']);
  assert.deepEqual(codes([step('a', { outputs: [{ path: 'result-*.md' }] }), step('b', { outputs: [{ path: 'result-summary.md' }] })]), ['overlapping_outputs']);
  assert.deepEqual(codes([step('a', { outputs: [{ path: 'report.md' }] }), step('b', { outputs: [{ path: 'report.md' }] })]), []);
  assert.deepEqual(codes([step('a', { isCodingStep: true, inputs: [{ path: 'req-*.md', mode: 'each' }] })]), ['coding_input']);
  assert.deepEqual(codes([step('a', { inputs: [{ path: 'a-*.md', mode: 'each' }, { path: 'b-*.md', mode: 'complete' }] })]), ['multiple_collections']);
  assert.deepEqual(codes([step('a', { outputs: [{ path: 'attachments/x.md' }] })]), ['invalid_path']);
  assert.deepEqual(codes([step('a', { prompt: 'see {{NOPE}}' })]), ['unknown_prompt_token']);
  assert.deepEqual(codes([step('a', { outputs: [{ path: 'slice-*.md', required: true }] })]), ['required_wildcard']);
});

test('spec playbook parses, including required outputs', () => {
  const text = readFileSync(new URL('../../alinery-app/src-tauri/playbooks/spec/playbook.md', import.meta.url), 'utf8');
  const result = parsePlaybookMd(text);
  assert.equal(result.diagnostics.length, 0, result.diagnostics.map((d) => d.message).join('; '));
  const plan = result.playbook?.steps.find((s) => s.key === 'plan-slices');
  assert.equal(plan?.outputs.find((o) => o.path === 'tasks.md')?.required, true);
  assert.equal(plan?.outputs.find((o) => o.path === 'slice-*.md')?.required, undefined);
});

test('one-shot needs the implementation report and the PR note before it can finish', () => {
  const source = readFileSync(new URL('../../alinery-app/src-tauri/playbooks/one-shot/playbook.md', import.meta.url), 'utf8');
  const { playbook, diagnostics } = parsePlaybookMd(source);
  assert.deepEqual(diagnostics, []);
  const outputs = playbook!.steps[0].outputs;
  for (const [first, second] of [['implementation-report.md', 'pr-note.md'], ['pr-note.md', 'implementation-report.md']]) {
    const dir = taskDir().artifactsDir;
    writeText(join(dir, first), 'Reviewable result');
    assert.deepEqual(inspectOutputs(dir, outputs), { ok: false, problems: [`${second} is required`] });
    writeText(join(dir, second), 'Reviewable result');
    assert.equal(inspectOutputs(dir, outputs).ok, true);
  }
});

test('ambiguity: two unrelated briefs for one request is reported, not guessed', async () => {
  const pb = playbook([
    step('brief-a', { inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'brief.md' }] }),
    step('brief-b', { inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'brief.md' }] }),
    step('request', { inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'request.md' }] }),
    step('design', { inputs: [{ path: 'request.md', mode: 'single' }, { path: 'brief.md', mode: 'single' }], outputs: [{ path: 'design.md' }] }),
  ]);
  const dir = taskDir();
  const engine = openEngine(pb, new FakeHarness(writeAll), dir);
  engine.seed(seedTicket(dir));
  await settle(engine);
  assert.equal(byStep(engine, 'design').length, 0);
  const [a] = engine.diagnose().ambiguities;
  assert.equal(a.step, 'design');
  assert.equal(a.slot, 'brief.md');
  assert.equal(a.candidates.length, 2);
});

test('companions: two requests from one brief make two designs, and the brief does not trigger', async () => {
  const pb = playbook([
    step('brief', { inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'brief.md' }] }),
    step('split', { inputs: [{ path: 'brief.md', mode: 'single' }], outputs: [{ path: 'request-*.md' }] }),
    step('design', { inputs: [{ path: 'request-*.md', mode: 'each' }, { path: 'brief.md', mode: 'single' }], outputs: [{ path: 'design.md' }] }),
  ]);
  const dir = taskDir();
  const engine = openEngine(
    pb,
    new FakeHarness(async (launch, session) => {
      if (launch.step === 'split') for (const n of ['1', '2']) writeText(launch.outputs['request-*.md'].replace('*', n), n);
      else writeText(launch.outputs[launch.step === 'brief' ? 'brief.md' : 'design.md'], 'x');
      await complete(launch, session);
    }),
    dir,
  );
  engine.seed(seedTicket(dir));
  await settle(engine);
  const designs = byStep(engine, 'design');
  assert.equal(designs.length, 2);
  assert.deepEqual(designs.map((d) => d.inputs['brief.md']), [[`${byStep(engine, 'brief')[0].id}/brief.md`], [`${byStep(engine, 'brief')[0].id}/brief.md`]]);
  assert.deepEqual(engine.diagnose().ambiguities, []);
});

test('capacity: at most maxLiveSessions sessions exist at once', async () => {
  const pb = playbook([step('work', { inputs: [{ path: 'item-*.md', mode: 'each' }], outputs: [{ path: 'out.md' }] })]);
  const dir = taskDir();
  let peak = 0;
  const harness = new FakeHarness(async (launch, session) => {
    peak = Math.max(peak, [...harness.sessions.values()].filter((s) => s.status.kind === 'running' || s.status.kind === 'starting').length);
    await writeAll(launch, session);
  });
  const engine = openEngine(pb, harness, dir, { maxLiveSessions: 2 });
  engine.seed(
    ['1', '2', '3', '4', '5'].map((n) => {
      const path = join(dir.root, `item-${n}.md`);
      writeText(path, n);
      return { role: `item-${n}.md`, path };
    }),
  );
  await engine.tick();
  assert.equal([...engine.state.executions.values()].filter((e) => e.status === 'live').length, 2);
  assert.equal([...engine.state.executions.values()].filter((e) => e.status === 'reserved').length, 3);
  await settle(engine);
  assert.equal(byStep(engine, 'work').filter((e) => e.status === 'done').length, 5);
  assert.ok(peak <= 2, `peak ${peak}`);
});

test('coding exclusivity: two ready coding steps run one at a time', async () => {
  const pb = playbook([
    step('fix-a', { isCodingStep: true, inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'a.md' }] }),
    step('fix-b', { isCodingStep: true, inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'b.md' }] }),
    step('note', { inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'n.md' }] }),
  ]);
  const dir = taskDir();
  const engine = openEngine(pb, new FakeHarness(writeAll), dir);
  engine.seed(seedTicket(dir));
  await engine.tick();
  const live = [...engine.state.executions.values()].filter((e) => e.status === 'live').map((e) => e.step);
  assert.deepEqual(live, ['fix-a', 'note']); // fix-b waits; the non-coding step does not
  await settle(engine);
  assert.ok([...engine.state.executions.values()].every((e) => e.status === 'done'));
});

test('human gate: a locked step stays interactive until permitted', async () => {
  const pb = playbook([step('review', { autoAdvanceDefault: false, inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'r.md' }] })]);
  const dir = taskDir();
  const harness = new FakeHarness(writeAll);
  const engine = openEngine(pb, harness, dir);
  engine.seed(seedTicket(dir));
  for (let i = 0; i < 5; i++) {
    await engine.tick();
    await new Promise((r) => setImmediate(r));
  }
  const [review] = byStep(engine, 'review');
  assert.equal(review.status, 'live');
  assert.equal((await harness.status(review.sessionId!)).kind, 'idle');
  assert.ok(review.ready?.endpoint);
  assert.equal((await engine.continueReviewed(review.id, review.sessionId!, review.ready.revision)).kind, 'accepted');
  await settle(engine);
  assert.equal(byStep(engine, 'review')[0].status, 'done');
  assert.deepEqual(harness.sessions.get(review.sessionId!)!.inbox, []);
});

test('acceptance: an empty assigned file rejects the attempt; nothing published rejects; the receipt is fixed', async () => {
  const pb = playbook([step('s', { inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'a.md' }, { path: 'b.md' }, { path: 'c-*.md' }] })]);
  const dir = taskDir();
  let launch!: Launch;
  const engine = openEngine(
    pb,
    new FakeHarness(async (l) => {
      launch = l;
    }),
    dir,
  );
  engine.seed(seedTicket(dir));
  await engine.tick();
  await new Promise((r) => setImmediate(r));

  assert.deepEqual(await launch.requestCompletion(), { kind: 'rejected', problems: ['no valid assigned artifact was published'] });
  writeText(launch.outputs['a.md'], 'ok');
  writeText(launch.outputs['b.md'], '');
  assert.deepEqual(await launch.requestCompletion(), { kind: 'rejected', problems: ['b.md is empty'] });
  writeText(launch.outputs['b.md'], 'ok');
  writeText(launch.outputs['c-*.md'].replace('*', '1'), 'ok');
  const reported = await launch.requestCompletion();
  assert.equal(reported.kind, 'ready');
  const [execution] = byStep(engine, 's');
  const accepted = await engine.continueReviewed(execution.id, execution.sessionId!, execution.ready!.revision);
  assert.equal(accepted.kind, 'accepted');
  writeText(launch.outputs['c-*.md'].replace('*', '2'), 'late');
  assert.deepEqual(await launch.requestCompletion(), accepted); // files written after acceptance never join the receipt
  assert.deepEqual(byStep(engine, 's')[0].receipt!.map((o) => o.role), ['a.md', 'b.md', 'c-1.md']);
});

test('acceptance: a link on the way to an output rejects the attempt, and an unlistable family is not an empty one', async () => {
  const pb = playbook([step('s', { outputs: [{ path: 'a.md' }, { path: 'fam/*.md' }] })]);
  const dir = taskDir();
  let launch!: Launch;
  const engine = openEngine(
    pb,
    new FakeHarness(async (l) => {
      launch = l;
    }),
    dir,
  );
  await engine.tick();
  await new Promise((r) => setImmediate(r));
  const outside = join(dir.root, 'outside');
  writeText(join(outside, 'secret.md'), 'not yours');

  // An output that is a link to a real file elsewhere.
  mkdirSync(dirname(launch.outputs['a.md']), { recursive: true });
  symlinkSync(join(outside, 'secret.md'), launch.outputs['a.md']);
  const linkedFile = await launch.requestCompletion();
  assert.equal(linkedFile.kind, 'rejected');
  if (linkedFile.kind === 'rejected') assert.ok(linkedFile.problems.some((p) => p.includes('symbolic link')), String(linkedFile.problems));

  // The family directory is a link to a directory elsewhere.
  rmSync(launch.outputs['a.md']);
  const family = dirname(launch.outputs['fam/*.md']);
  symlinkSync(outside, family);
  const linkedDir = await launch.requestCompletion();
  assert.equal(linkedDir.kind, 'rejected');
  if (linkedDir.kind === 'rejected') assert.ok(linkedDir.problems.some((p) => p.includes('fam/secret.md') && p.includes('symbolic link')), String(linkedDir.problems));
  assert.equal(byStep(engine, 's')[0].receipt, null);

  // A family directory that exists and cannot be listed.
  rmSync(family);
  mkdirSync(family);
  writeText(launch.outputs['a.md'], 'ok');
  chmodSync(family, 0o000);
  try {
    if (process.getuid?.() !== 0) {
      const unlistable = await launch.requestCompletion();
      assert.equal(unlistable.kind, 'rejected');
      if (unlistable.kind === 'rejected') assert.ok(unlistable.problems.some((p) => p.includes('cannot be listed')), String(unlistable.problems));
    }
  } finally {
    chmodSync(family, 0o755);
  }
  assert.equal((await launch.requestCompletion()).kind, 'ready');
});

test('a required output rejects until that exact file exists', async () => {
  const pb = playbook([step('s', { outputs: [{ path: 'optional.md' }, { path: 'must.md', required: true }] })]);
  const dir = taskDir();
  let launch!: Launch;
  const engine = openEngine(
    pb,
    new FakeHarness(async (l) => {
      launch = l;
    }),
    dir,
  );
  await engine.tick();
  await new Promise((r) => setImmediate(r));
  writeText(launch.outputs['optional.md'], 'ok');
  const rejected = await launch.requestCompletion();
  assert.equal(rejected.kind, 'rejected');
  if (rejected.kind === 'rejected') assert.ok(rejected.problems.some((p) => p.includes('must.md')));
  writeText(launch.outputs['must.md'], 'ok');
  assert.equal((await launch.requestCompletion()).kind, 'ready');
});

test('a session that exits without completing is failed, not done, and its binding is not re-reserved', async () => {
  const pb = playbook([step('s', { inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'a.md' }] })]);
  const dir = taskDir();
  const harness = new FakeHarness(async () => {});
  const engine = openEngine(pb, harness, dir);
  engine.seed(seedTicket(dir));
  await engine.tick();
  const [s] = byStep(engine, 's');
  await harness.stop(s.sessionId!);
  await settle(engine);
  assert.equal(byStep(engine, 's').length, 1);
  assert.equal(byStep(engine, 's')[0].status, 'failed');
  assert.equal(byStep(engine, 's')[0].failure, 'exited without completing');
});

test('companions: requests derived from different reviews each bind their own review', async () => {
  const pb = playbook([
    step('review-a', { inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'review.md' }] }),
    step('review-b', { inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'review.md' }] }),
    step('ask', { inputs: [{ path: 'review.md', mode: 'single' }], outputs: [{ path: 'request.md' }] }),
    step('discover', { inputs: [{ path: 'request.md', mode: 'single' }, { path: 'review.md', mode: 'single' }], outputs: [{ path: 'found.md' }] }),
  ]);
  const dir = taskDir();
  const engine = openEngine(pb, new FakeHarness(writeAll), dir);
  engine.seed(seedTicket(dir));
  await settle(engine);
  const discovers = byStep(engine, 'discover');
  assert.equal(discovers.length, 2);
  for (const d of discovers) {
    const ask = engine.state.executions.get(d.inputs['request.md'][0].split('/')[0])!;
    assert.deepEqual(d.inputs['review.md'], ask.inputs['review.md']); // the review this request came from, not the newest
  }
  assert.deepEqual(engine.diagnose().ambiguities, []);
});

test('companions: two independent branches join once when each has one occurrence', async () => {
  const pb = playbook([
    step('frame', { inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'question.md' }] }),
    step('config', { inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'config.md' }] }),
    step('discover', { inputs: [{ path: 'question.md', mode: 'single' }, { path: 'config.md', mode: 'single' }], outputs: [{ path: 'found.md' }] }),
  ]);
  const dir = taskDir();
  const engine = openEngine(pb, new FakeHarness(writeAll), dir);
  engine.seed(seedTicket(dir));
  await settle(engine);
  assert.equal(byStep(engine, 'discover').length, 1);
  assert.deepEqual(engine.diagnose().ambiguities, []);
});

test('nested fan-in: an omitted intermediate leaves the downstream collection incomplete', async () => {
  const pb = playbook([
    step('split', { inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'source-*.md' }] }),
    step('read', { inputs: [{ path: 'source-*.md', mode: 'each' }], outputs: [{ path: 'trigger.md' }, { path: 'note.md' }] }),
    step('extract', { inputs: [{ path: 'trigger.md', mode: 'single' }], outputs: [{ path: 'extraction.md' }] }),
    step('synthesize', { inputs: [{ path: 'extraction*.md', mode: 'complete' }], outputs: [{ path: 'report.md' }] }),
  ]);
  const dir = taskDir();
  const engine = openEngine(
    pb,
    new FakeHarness(async (launch, session) => {
      if (launch.step === 'split') for (const n of ['1', '2']) writeText(launch.outputs['source-*.md'].replace('*', n), n);
      // The reader of source-2 publishes a note instead of a trigger: no extraction will represent that source.
      else if (launch.step === 'read') writeText(launch.outputs[launch.inputs['source-*.md'][0].endsWith('source-2.md') ? 'note.md' : 'trigger.md'], 'x');
      else writeText(Object.values(launch.outputs)[0], 'x');
      await complete(launch, session);
    }),
    dir,
  );
  engine.seed(seedTicket(dir));
  await settle(engine);
  assert.equal(byStep(engine, 'extract').length, 1);
  assert.equal(byStep(engine, 'synthesize').length, 0);
  assert.deepEqual(engine.diagnose().blocked, [{ step: 'synthesize', selector: 'extraction*.md', reason: 'no extract execution represents source-2.md' }]);
});

test('task gate: a step left out of the set stays locked even when the playbook default is automatic', async () => {
  const pb = playbook([
    step('locked', { autoAdvanceDefault: true, inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'locked.md' }] }),
    step('open', { autoAdvanceDefault: false, inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'open.md' }] }),
    step('end', { inputs: [{ path: 'open.md', mode: 'single' }, { path: 'locked.md', mode: 'single' }], outputs: [{ path: 'final.md' }] }),
  ]);
  const dir = taskDir();
  let enabled = ['open'];
  let approveAll = false;
  const engine = openEngine(pb, new FakeHarness(async () => {}), dir, {
    enabledSteps: () => enabled,
    autoApproveAll: () => approveAll,
  });
  engine.seed(seedTicket(dir));
  await engine.tick();
  await new Promise((r) => setImmediate(r));
  const locked = byStep(engine, 'locked')[0];
  const open = byStep(engine, 'open')[0];
  writeText(join(locked.outDir, 'locked.md'), 'x');
  writeText(join(open.outDir, 'open.md'), 'x');
  assert.equal(locked.automatic, false);
  assert.equal(open.automatic, true);
  assert.equal((await engine.requestCompletion(locked.id)).kind, 'ready');
  approveAll = true;
  assert.equal((await engine.requestCompletion(locked.id)).kind, 'accepted');
  enabled = [];
  assert.equal((await engine.requestCompletion(open.id)).kind, 'accepted');
});

test('task gate: turning approve-all off rejects the next attempt, and a grant still finishes a locked step', async () => {
  const pb = playbook([
    step('review', { autoAdvanceDefault: true, inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'r.md' }] }),
    step('end', { inputs: [{ path: 'r.md', mode: 'single' }], outputs: [{ path: 'final.md' }] }),
  ]);
  const dir = taskDir();
  let approveAll = true;
  const engine = openEngine(pb, new FakeHarness(async () => {}), dir, { enabledSteps: () => [], autoApproveAll: () => approveAll });
  engine.seed(seedTicket(dir));
  await engine.tick();
  await new Promise((r) => setImmediate(r));
  const [review] = byStep(engine, 'review');
  writeText(join(review.outDir, 'r.md'), 'x');
  approveAll = false;
  assert.equal((await engine.requestCompletion(review.id)).kind, 'ready');
  await engine.permit(review.id);
  assert.equal((await engine.requestCompletion(review.id)).kind, 'accepted');
});

test('task gate: a step in the set completes with no grant', async () => {
  const pb = playbook([
    step('build', { autoAdvanceDefault: false, inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'b.md' }] }),
    step('end', { inputs: [{ path: 'b.md', mode: 'single' }], outputs: [{ path: 'final.md' }] }),
  ]);
  const dir = taskDir();
  const engine = openEngine(pb, new FakeHarness(async () => {}), dir, { enabledSteps: () => ['build'], autoApproveAll: () => false });
  engine.seed(seedTicket(dir));
  await engine.tick();
  await new Promise((r) => setImmediate(r));
  const [build] = byStep(engine, 'build');
  writeText(join(build.outDir, 'b.md'), 'x');
  assert.equal((await engine.requestCompletion(build.id)).kind, 'accepted');
});

test('capacity: the cap is read at launch, and zero launches nothing', async () => {
  const pb = playbook([
    step('a', { inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'a.md' }] }),
    step('b', { inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'b.md' }] }),
  ]);
  const dir = taskDir();
  let cap = 1;
  const engine = openEngine(pb, new FakeHarness(async () => {}), dir, { maxLiveSessions: () => cap });
  engine.seed(seedTicket(dir));
  await engine.tick();
  assert.equal([...engine.state.executions.values()].filter((e) => e.status === 'live').length, 1);
  assert.equal([...engine.state.executions.values()].filter((e) => e.status === 'reserved').length, 1);
  cap = 2;
  await engine.tick();
  assert.equal([...engine.state.executions.values()].filter((e) => e.status === 'live').length, 2);

  const quiet = taskDir();
  const blocked = openEngine(pb, new FakeHarness(async () => {}), quiet, { maxLiveSessions: () => 0 });
  blocked.seed(seedTicket(quiet));
  await blocked.tick();
  assert.equal([...blocked.state.executions.values()].filter((e) => e.status === 'live').length, 0);
  assert.equal([...blocked.state.executions.values()].filter((e) => e.status === 'reserved').length, 2);
});

test('a failed status frees the slot, and resume launches that same execution once', async () => {
  const pair = playbook([
    step('a', { inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'a.md' }] }),
    step('b', { inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'b.md' }] }),
  ]);
  const dir = taskDir();
  const harness = new FakeHarness(async () => {});
  const engine = openEngine(pair, harness, dir, { maxLiveSessions: 1 });
  engine.seed(seedTicket(dir));
  await engine.tick();
  const live = [...engine.state.executions.values()].find((e) => e.status === 'live')!;
  harness.crash(live.sessionId!);
  await engine.tick();
  assert.equal(engine.state.executions.get(live.id)?.status, 'failed');
  const next = [...engine.state.executions.values()].filter((e) => e.status === 'live');
  assert.equal(next.length, 1);
  assert.notEqual(next[0].id, live.id);

  const one = playbook([step('s', { inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'a.md' }] })]);
  const again = taskDir();
  const resumed = new FakeHarness(async () => {});
  const recovery = openEngine(one, resumed, again);
  recovery.seed(seedTicket(again));
  await recovery.tick();
  const failed = byStep(recovery, 's')[0];
  const sessionId = failed.sessionId;
  resumed.crash(sessionId!);
  await recovery.tick();
  await recovery.resume(failed.id);
  assert.equal(byStep(recovery, 's').length, 1);
  assert.equal(recovery.state.executions.get(failed.id)?.status, 'live');
  assert.equal(recovery.state.executions.get(failed.id)?.sessionId, sessionId);
  assert.equal(resumed.sessions.size, 1);
});

test('confirmExited records a process that is already gone and does not resume it', async () => {
  const pb = playbook([step('s', { inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'a.md' }] })]);
  const dir = taskDir();
  const harness = new FakeHarness(async () => {});
  const engine = openEngine(pb, harness, dir);
  engine.seed(seedTicket(dir));
  await engine.tick();
  const [execution] = byStep(engine, 's');
  const runs = harness.sessions.get(execution.sessionId!)!.runs;
  engine.confirmExited(execution.id);
  assert.equal(execution.status, 'failed');
  assert.equal(harness.sessions.get(execution.sessionId!)!.runs, runs);
});

test('step tokens replace the extra and the handoff for that launch only', async () => {
  const pb = playbook([
    step('review', { prompt: 'extra {{PROMPT_EXTRA}} handoff {{REVIEW_HANDOFF_FILE}} history {{SESSION_HISTORY_DIR}}', inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'r.md' }] }),
    step('build', { prompt: 'extra {{PROMPT_EXTRA}} handoff {{REVIEW_HANDOFF_FILE}} history {{SESSION_HISTORY_DIR}}', inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'b.md' }] }),
  ]);
  const dir = taskDir();
  const harness = new FakeHarness(async () => {});
  const engine = openEngine(pb, harness, dir, {
    tokens: { SESSION_HISTORY_DIR: '/task/sessions' },
    stepTokens: (step) => (step === 'review' ? { PROMPT_EXTRA: 'keep the tests', REVIEW_HANDOFF_FILE: '/task/artifacts/review-handoff-001.md' } : { PROMPT_EXTRA: '', REVIEW_HANDOFF_FILE: '' }),
  });
  engine.seed(seedTicket(dir));
  await engine.tick();
  await engine.tick();
  const review = harness.launches.find((launch) => launch.step === 'review')!;
  const build = harness.launches.find((launch) => launch.step === 'build')!;
  assert.match(review.prompt, /keep the tests/);
  assert.match(review.prompt, /review-handoff-001\.md/);
  assert.match(review.prompt, /\/task\/sessions/);
  assert.doesNotMatch(build.prompt, /keep the tests/);
  assert.doesNotMatch(build.prompt, /review-handoff-001/);
  assert.match(build.prompt, /\/task\/sessions/);
});

test('the repository requirements are appended to every step prompt, after the token pass, and read at each launch', async () => {
  const pb = playbook([
    step('a', { prompt: 'Do a. {{TASK_SLUG}}', inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'a.md' }] }),
    step('b', { prompt: 'Do b.', inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'b.md' }] }),
  ]);
  const dir = taskDir();
  const harness = new FakeHarness(async () => {});
  let reads = 0;
  const engine = openEngine(pb, harness, dir, { tokens: { TASK_SLUG: 'slug' }, requirements: async () => `Use ruff {{NOT_A_TOKEN}}. Read ${++reads}.` });
  engine.seed(seedTicket(dir));
  await engine.tick();
  assert.equal(reads, 2);
  const [a, b] = ['a', 'b'].map((key) => harness.launches.find((launch) => launch.step === key)!.prompt);
  assert.match(a, /Do a\. slug\n\n## Repository requirements\n\nUse ruff \{\{NOT_A_TOKEN\}\}\. Read \d\.\n\n## Engine assignment/);
  assert.match(b, /Do b\.\n\n## Repository requirements/);
  assert.notEqual(a.match(/Read \d/)![0], b.match(/Read \d/)![0]);
});

test('no requirements adds no section, and a throwing hook fails the launch with its reason', async () => {
  const pb = playbook([step('s', { inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'a.md' }] })]);
  const dir = taskDir();
  const harness = new FakeHarness(async () => {});
  const none = openEngine(pb, harness, dir, { requirements: async () => '' });
  none.seed(seedTicket(dir));
  await none.tick();
  assert.doesNotMatch(harness.launches[0].prompt, /Repository requirements/);

  const dir2 = taskDir();
  const broken = openEngine(pb, new FakeHarness(async () => {}), dir2, {
    requirements: () => {
      throw new Error('specs unreadable');
    },
  });
  broken.seed(seedTicket(dir2));
  await broken.tick();
  const [execution] = byStep(broken, 's');
  assert.equal(execution.status, 'failed');
  assert.match(execution.failure ?? '', /specs unreadable/);
});

test('overlapping ticks launch an execution once', async () => {
  const one = playbook([step('s', { inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'a.md' }] })]);
  const dir = taskDir();
  const harness = new FakeHarness(async () => {});
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  const start = harness.start.bind(harness);
  harness.start = async (launch) => {
    await held;
    return start(launch);
  };
  const engine = openEngine(one, harness, dir, { maxLiveSessions: 1 });
  engine.seed(seedTicket(dir));
  const both = Promise.all([engine.tick(), engine.tick()]);
  release();
  await both;
  assert.equal(harness.launches.length, 1);
});

test('a session the harness no longer knows keeps its capacity until a person confirms it stopped', async () => {
  const pair = playbook([
    step('a', { inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'a.md' }] }),
    step('b', { inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'b.md' }] }),
  ]);
  const dir = taskDir();
  const harness = new FakeHarness(async () => {});
  const engine = openEngine(pair, harness, dir, { maxLiveSessions: 1 });
  engine.seed(seedTicket(dir));
  await engine.tick();
  const first = [...engine.state.executions.values()].find((e) => e.status === 'live')!;
  harness.sessions.delete(first.sessionId!);
  await engine.tick();
  assert.equal(engine.state.executions.get(first.id)?.status, 'failed');
  assert.equal([...engine.state.executions.values()].filter((e) => e.status === 'live').length, 0);
  engine.confirmExited(first.id);
  await engine.tick();
  assert.equal([...engine.state.executions.values()].filter((e) => e.status === 'live').length, 1);
});

/** split publishes two groups, each group's worker publishes items, each item's reader publishes a leaf. */
const nestedPlaybook = (...tail: ReturnType<typeof step>[]) =>
  playbook([
    step('split', { inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'group-*.md' }] }),
    step('expand', { inputs: [{ path: 'group-*.md', mode: 'each' }], outputs: [{ path: 'item-*.md' }] }),
    step('read', { inputs: [{ path: 'item-*.md', mode: 'each' }], outputs: [{ path: 'leaf.md' }] }),
    step('merge', { inputs: [{ path: 'leaf*.md', mode: 'complete' }], outputs: [{ path: 'merged.md' }] }),
    ...tail,
  ]);

const nestedAgent = async (launch: Launch, session: FakeSession) => {
  if (launch.step === 'split') for (const n of ['1', '2']) writeText(launch.outputs['group-*.md'].replace('*', n), n);
  else if (launch.step === 'expand') for (const n of ['1', '2']) writeText(launch.outputs['item-*.md'].replace('*', n), n);
  else writeText(Object.values(launch.outputs)[0], 'x');
  await complete(launch, session);
};

test('nested fan-out: a complete input gathers one inner family, not every family', async () => {
  const dir = taskDir();
  const engine = openEngine(nestedPlaybook(), new FakeHarness(nestedAgent), dir);
  engine.seed(seedTicket(dir));
  await settle(engine);
  const merges = byStep(engine, 'merge');
  assert.equal(merges.length, 2);
  const leaves = merges.map((m) => m.inputs['leaf*.md']);
  assert.deepEqual(leaves.map((l) => l.length), [2, 2]);
  assert.equal(new Set(leaves.flat()).size, 4);
  // Both leaves of one merge were read from items its own group's worker published.
  for (const ids of leaves) {
    const workers = new Set(ids.map((id) => engine.state.executions.get(id.split('/')[0])!.inputs['item-*.md'][0].split('/')[0]));
    assert.equal(workers.size, 1);
  }
});

test('nested fan-out: the merges of the inner families can themselves be merged once', async () => {
  const dir = taskDir();
  const pb = nestedPlaybook(step('final', { inputs: [{ path: 'merged*.md', mode: 'complete' }], outputs: [{ path: 'final.md' }] }));
  const engine = openEngine(pb, new FakeHarness(nestedAgent), dir);
  engine.seed(seedTicket(dir));
  await settle(engine);
  assert.equal(byStep(engine, 'merge').length, 2);
  const finals = byStep(engine, 'final');
  assert.equal(finals.length, 1);
  assert.equal(finals[0].inputs['merged*.md'].length, 2);
  assert.deepEqual(engine.diagnose().blocked, []);
});

/** One automatic or manual step that returns from its turn without reporting completion. */
async function idleStep(automatic = true, autoApproveAll = () => false, maxLiveSessions = () => 10) {
  const dir = taskDir();
  const pb = playbook([step('work', { inputs: [{ path: 'ticket.md', mode: 'single' }], outputs: [{ path: 'report.md' }], autoAdvanceDefault: automatic })]);
  let now = 0;
  const harness = new FakeHarness(async () => {});
  const engine = openEngine(pb, harness, dir, { now: () => now, autoApproveAll, maxLiveSessions });
  engine.seed(seedTicket(dir));
  await engine.tick();
  await new Promise<void>((resolve) => setImmediate(resolve));
  const [execution] = byStep(engine, 'work');
  const session = harness.sessions.get(execution.sessionId!)!;
  const tickAt = async (at: number) => {
    now = at;
    await engine.tick();
  };
  await tickAt(0);
  return { engine, harness, session, execution, tickAt, output: session.launch.outputs['report.md'] };
}

test('an automatic step with valid outputs gets at most two idle reminders, at least 30s apart', async () => {
  const { session, execution, output, tickAt } = await idleStep();
  writeText(output, 'done');
  await tickAt(29_999);
  assert.deepEqual(session.inbox, []);
  await tickAt(30_000);
  assert.equal(session.inbox.length, 1);
  assert.match(session.inbox[0], /call the completion tool/);
  await tickAt(59_999);
  assert.equal(session.inbox.length, 1);
  await tickAt(60_000);
  await tickAt(600_000);
  assert.equal(session.inbox.length, 2);
  // The count is saved state: the app reads it to say the reminders are used up.
  assert.equal(execution.reminders, 2);
});

test('idle reminders respect Wait for me, including after one-time permission, and the task override', async () => {
  let override = false;
  const { session, engine, execution, output, tickAt } = await idleStep(false, () => override);
  writeText(output, 'done');
  await tickAt(90_000);
  assert.deepEqual(session.inbox, []);
  await engine.permit(execution.id);
  assert.match(session.inbox[0], /Permission to finish granted/);
  await tickAt(180_000);
  assert.equal(session.inbox.length, 1);
  override = true;
  await tickAt(180_000);
  await tickAt(210_000);
  assert.equal(session.inbox.length, 2);
  override = false;
  await tickAt(300_000);
  assert.equal(session.inbox.length, 2);
});

test('an automatic step that stops before its outputs is told it has leave, within the same limit of two', async () => {
  const { session, output, tickAt } = await idleStep();
  await tickAt(30_000);
  assert.equal(session.inbox.length, 1);
  assert.match(session.inbox[0], /you have it/);
  writeText(output, 'done');
  await tickAt(60_000);
  assert.match(session.inbox[1], /call the completion tool to submit/);
  await tickAt(600_000);
  assert.equal(session.inbox.length, 2);
});

test('a step set to Wait for me is not nudged before its outputs, and an assessed endpoint waits for human review', async () => {
  const waiting = await idleStep(false);
  await waiting.tickAt(90_000);
  assert.deepEqual(waiting.session.inbox, []);
  const { session, output, engine, execution, tickAt } = await idleStep();
  writeText(output, 'ready');
  assert.equal((await session.launch.requestCompletion()).kind, 'ready');
  await tickAt(90_000);
  await tickAt(180_000);
  assert.deepEqual(session.inbox, []);
  await engine.continueReviewed(execution.id, session.id, execution.ready!.revision);
  await tickAt(600_000);
  assert.deepEqual(session.inbox, []);
});

test('working, waiting for a person and admitting new work all restart the idle period', async () => {
  const { session, engine, execution, output, tickAt } = await idleStep();
  writeText(output, 'ready');
  session.status = { kind: 'running' };
  await tickAt(29_000);
  session.status = { kind: 'idle' };
  await tickAt(30_000);
  session.status = { kind: 'waiting' };
  await tickAt(59_000);
  session.status = { kind: 'idle' };
  await tickAt(60_000);
  await engine.invalidateReadiness(execution.id, session.id);
  await tickAt(89_000);
  await tickAt(118_999);
  assert.deepEqual(session.inbox, []);
  await tickAt(119_000);
  assert.equal(session.inbox.length, 1);
});

test('a held run (cap 0) sends no idle reminder, including one admitted as the hold lands, until the hold lifts', async () => {
  let cap = 10;
  const { session, harness, output, tickAt } = await idleStep(true, () => false, () => cap);
  writeText(output, 'done');
  cap = 0;
  await tickAt(30_000);
  await tickAt(600_000);
  assert.deepEqual(session.inbox, []);
  cap = 10;
  await tickAt(600_001);
  await tickAt(630_000);
  assert.deepEqual(session.inbox, []);
  const send = harness.send.bind(harness);
  harness.send = async (...args) => {
    cap = 0;
    await send(...args);
  };
  await tickAt(630_001);
  assert.deepEqual(session.inbox, []);
  harness.send = send;
  cap = 10;
  await tickAt(630_002);
  await tickAt(660_002);
  assert.equal(session.inbox.length, 1);
});

test('new user work during reminder admission cancels that reminder and keeps the send allowance', async () => {
  const { session, harness, engine, execution, output, tickAt } = await idleStep();
  writeText(output, 'ready');
  const send = harness.send.bind(harness);
  harness.send = async (...args) => {
    await engine.invalidateReadiness(execution.id, session.id);
    await send(...args);
  };
  await tickAt(30_000);
  assert.deepEqual(session.inbox, []);
  harness.send = send;
  await tickAt(30_001);
  await tickAt(60_001);
  await tickAt(90_001);
  assert.equal(session.inbox.length, 2);
});
