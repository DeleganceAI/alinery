/**
 * `explore`: every rollout of a playbook on the real scheduler, and what it reports.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { explore, type TraceEvent } from '../src/trace.ts';
import { playbook, step } from './helpers.ts';

const single = (...paths: string[]) => paths.map((path) => ({ path, mode: 'single' as const }));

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
  assert.deepEqual(report.findings.filter((f) => f.kind !== 'waiting'), []);
  assert.equal(starts.get('work'), 2);
  assert.ok(starts.get('merge'));
});
