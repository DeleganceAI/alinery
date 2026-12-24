/**
 * `explore`: every rollout of a playbook on the real scheduler, and what it reports.
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parsePlaybookMd } from '../src/playbook-md.ts';
import { explore, type FindingKind, type TraceEvent } from '../src/trace.ts';
import { playbook, step } from './helpers.ts';

const single = (...paths: string[]) => paths.map((path) => ({ path, mode: 'single' as const }));
const BLOCKING = new Set<FindingKind>(['stale', 'stuck', 'ambiguity', 'never-runs']);

/** The survey loop of issue #307, with a brief written once before it. `review` is what the deciding step reads. */
const seeds = ['ticket.md', 'brief.md'];
const survey = (review: string[]) =>
  playbook([
    step('gather', { inputs: single('brief.md', 'ticket.md'), outputs: [{ path: 'evidence.md' }] }),
    step('draft', { inputs: single('brief.md', 'evidence.md'), outputs: [{ path: 'draft.md' }] }),
    step('decide', { inputs: single(...review), outputs: [{ path: 'ticket.md' }, { path: 'stop.md' }] }),
  ]);

test('a step that reads the evidence and the draft made from it is found stale on the second pass', () => {
  const events: TraceEvent[] = [];
  const report = explore(survey(['brief.md', 'evidence.md', 'draft.md']), { seeds, maxExecutions: 12, onEvent: (e) => events.push(e) });
  const stale = report.findings.filter((f) => f.kind === 'stale');
  assert.deepEqual(stale.map((f) => [f.step, f.detail]), [['decide', 'read an old draft.md with a new evidence.md']]);
  // The path is the rollout that leads there: the second evidence lands before the second draft.
  assert.match(stale[0].path.join(' | '), /decide#1 -> ticket\.md.*gather#2 -> evidence\.md/);
  // The log can be replayed up to the finding: it arrives after the finish that caused it, at the same depth.
  const at = events.findIndex((e) => e.t === 'finding' && e.finding.kind === 'stale');
  const before = events.slice(0, at).filter((e) => e.t === 'finish').pop();
  assert.equal(before?.t === 'finish' && before.step, 'draft');
  assert.equal(before?.depth, events[at].depth);
});

test('reading only the draft is clean, and the search says how far it looked', () => {
  const report = explore(survey(['brief.md', 'draft.md']), { seeds, maxExecutions: 16 });
  assert.deepEqual(report.findings.filter((f) => f.kind !== 'waiting'), []);
  assert.equal(report.truncated, false);
  assert.equal(report.completeTo, 16);
  assert.ok(report.bounded > 0, 'the loop can always go round again');
});

test('a step nothing can start is reported once every rollout has been tried to its end', () => {
  const pb = playbook([
    step('a', { inputs: single('ticket.md'), outputs: [{ path: 'a.md' }] }),
    step('orphan', { inputs: single('a.md', 'nobody-writes-this.md'), outputs: [{ path: 'b.md' }] }),
  ]);
  const report = explore(pb);
  assert.equal(report.bounded, 0);
  assert.deepEqual(report.findings.map((f) => [f.kind, f.step]), [
    ['waiting', 'orphan'],
    ['never-runs', 'orphan'],
  ]);
});

test('a fan-out and its merge are explored with zero, one and two members', () => {
  const pb = playbook([
    step('fan', { inputs: single('ticket.md'), outputs: [{ path: 'roster.md' }, { path: 'request-*.md' }] }),
    step('work', { inputs: [{ path: 'request-*.md', mode: 'each' }], outputs: [{ path: 'result.md' }] }),
    step('merge', { inputs: [...single('roster.md'), { path: 'result*.md', mode: 'complete' }], outputs: [{ path: 'report.md' }] }),
  ]);
  const starts = new Map<string, number>();
  const report = explore(pb, { onEvent: (e) => e.t === 'start' && starts.set(e.step, Math.max(starts.get(e.step) ?? 0, Number(e.id.split('#')[1]))) });
  assert.deepEqual(report.findings.filter((f) => BLOCKING.has(f.kind)), []);
  assert.equal(starts.get('work'), 2);
  assert.ok(starts.get('merge'));
  // Advisory warnings catch both dropped ticket.md on merge and missing empty-fanout exit on fan (but not opaque-triage-funnel because roster.md is passed).
  assert.deepEqual(
    report.findings.filter((f) => f.kind !== 'waiting').map((f) => [f.kind, f.step]),
    [
      ['dropped-seed', 'merge'],
      ['no-empty-fanout-exit', 'fan'],
    ],
  );
});

test('advisory warnings: dropped-seed fires at hop depth >= 2 and clears when ticket.md is bound', () => {
  const dropped = playbook([
    step('plan', { inputs: single('ticket.md'), outputs: [{ path: 'plan.md' }] }),
    step('synth', { inputs: single('plan.md'), outputs: [{ path: 'final.md' }] }),
  ]);
  const r1 = explore(dropped);
  assert.deepEqual(r1.findings.filter((f) => f.kind === 'dropped-seed').map((f) => f.step), ['synth']);

  const pinned = playbook([
    step('plan', { inputs: single('ticket.md'), outputs: [{ path: 'plan.md' }] }),
    step('synth', { inputs: single('ticket.md', 'plan.md'), outputs: [{ path: 'final.md' }] }),
  ]);
  const r2 = explore(pinned);
  assert.deepEqual(r2.findings.filter((f) => f.kind === 'dropped-seed'), []);
});

test('advisory warnings: opaque-triage-funnel fires when no companion manifest reaches synthesis and clears when passed', () => {
  const opaque = playbook([
    step('plan-wave', { inputs: single('ticket.md'), outputs: [{ path: 'candidates/*.md' }] }),
    step('eval', { inputs: [{ path: 'candidates/*.md', mode: 'each' }], outputs: [{ path: 'evaluations/eval.md' }] }),
    step('synth', { inputs: [...single('ticket.md'), { path: 'evaluations/*.md', mode: 'complete' }], outputs: [{ path: 'report.md' }] }),
  ]);
  const r1 = explore(opaque);
  assert.deepEqual(r1.findings.filter((f) => f.kind === 'opaque-triage-funnel').map((f) => f.step), ['plan-wave']);
  assert.deepEqual(r1.findings.filter((f) => f.kind === 'no-empty-fanout-exit').map((f) => f.step), ['plan-wave']);

  const transparent = playbook([
    step('plan-wave', { inputs: single('ticket.md'), outputs: [{ path: 'triage-log.md' }, { path: 'candidates/*.md' }, { path: 'empty.md' }] }),
    step('eval', { inputs: [{ path: 'candidates/*.md', mode: 'each' }], outputs: [{ path: 'evaluations/eval.md' }] }),
    step('synth', { inputs: [...single('ticket.md', 'triage-log.md'), { path: 'evaluations/*.md', mode: 'complete' }], outputs: [{ path: 'report.md' }] }),
    step('finish-empty', { inputs: single('ticket.md', 'empty.md'), outputs: [{ path: 'report.md' }] }),
  ]);
  const r2 = explore(transparent);
  assert.deepEqual(r2.findings.filter((f) => f.kind !== 'waiting'), []);
});

test('advisory warnings: split-leaf-output fires on unconsumed mid-graph deliverable beside a separate terminal output', () => {
  const split = playbook([
    step('frame', { inputs: single('ticket.md'), outputs: [{ path: 'brief.md' }, { path: 'notes.md' }] }),
    step('assemble', { inputs: single('ticket.md', 'notes.md'), outputs: [{ path: 'survey.md' }] }),
  ]);
  const r1 = explore(split);
  assert.deepEqual(r1.findings.filter((f) => f.kind === 'split-leaf-output').map((f) => f.step), ['frame']);

  // Once the terminal step consumes `brief.md`, the split-leaf warning clears.
  const unified = playbook([
    step('frame', { inputs: single('ticket.md'), outputs: [{ path: 'brief.md' }, { path: 'notes.md' }] }),
    step('assemble', { inputs: single('ticket.md', 'brief.md', 'notes.md'), outputs: [{ path: 'survey.md' }] }),
  ]);
  const r2 = explore(unified);
  assert.deepEqual(r2.findings.filter((f) => f.kind === 'split-leaf-output'), []);
});

test('all bundled playbooks simulate with zero blocking errors, and fixed playbooks clear #463 warnings', () => {
  const bundledDir = new URL('../../alinery-app/src-tauri/playbooks/', import.meta.url).pathname;
  const keys = readdirSync(bundledDir).filter((name) => existsSync(join(bundledDir, name, 'playbook.md')));
  assert.ok(keys.length >= 14, `expected at least 14 bundled playbooks, got ${keys.length}`);
  for (const key of keys) {
    const file = join(bundledDir, key, 'playbook.md');
    const parsed = parsePlaybookMd(readFileSync(file, 'utf8'));
    assert.equal(parsed.diagnostics.length, 0, `${key}: ${parsed.diagnostics.map((d) => d.message).join('; ')}`);
    const report = explore(parsed.playbook!, { maxStates: 1500, members: [0, 1] });
    assert.deepEqual(
      report.findings.filter((f) => f.kind === 'stale' || f.kind === 'stuck' || f.kind === 'ambiguity'),
      [],
      `${key} had blocking simulator failures`,
    );
    if (key === 'academic-survey' || key === 'bug-hunting') {
      assert.deepEqual(
        report.findings.filter((f) => f.kind !== 'waiting'),
        [],
        `${key} should have zero advisory warnings`,
      );
    }
    if (key === 'spec') {
      assert.deepEqual(
        report.findings.filter((f) => f.kind === 'dropped-seed'),
        [],
        'spec validate binds ticket.md directly',
      );
    }
  }
});
