/**
 * `loopInputWarnings` (issue #307): a step that reads two files a loop remakes
 * at different times starts on a new one with an old other, then runs again.
 * The check is static, so each case here also runs the scheduler to show the
 * warning and the double run agree.
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { parsePlaybookMd } from '../src/playbook-md.ts';
import { loopInputWarnings, type Playbook, type Step } from '../src/playbook.ts';
import { schedule } from '../src/schedule.ts';
import { apply, type Occurrence, stateFromJson } from '../src/state.ts';
import { playbook, step } from './helpers.ts';

const single = (...paths: string[]) => paths.map((path) => ({ path, mode: 'single' as const }));
const warned = (pb: Playbook) => loopInputWarnings(pb).map((w) => w.step);

/** The survey loop of #307. `review` is what the deciding step reads. */
const survey = (review: string[]) =>
  playbook([
    step('frame', { outputs: [{ path: 'brief.md' }] }),
    step('gather', { inputs: single('brief.md', 'ticket.md'), outputs: [{ path: 'evidence.md' }] }),
    step('draft', { inputs: single('brief.md', 'evidence.md'), outputs: [{ path: 'draft.md' }] }),
    step('decide', { inputs: single(...review), outputs: [{ path: 'ticket.md' }, { path: 'stop.md' }] }),
  ]);

/**
 * Run a playbook on the scheduler alone: every offered execution of the steps
 * in `order` is reserved and publishes `writes[step]`, for `passes` rounds.
 * Returns how often each step ran.
 */
function run(pb: Playbook, order: string[], writes: Record<string, string[]>, passes: number): Record<string, number> {
  const occ = (id: string, role: string): Occurrence => ({ id: `${id}/${role}`, role, path: `/x/${id}/${role}`, producer: id === 'seed' ? null : id });
  const state = stateFromJson({ seeds: [], executions: [], ambiguities: [] });
  apply(state, { t: 'seeded', occurrences: [occ('seed', 'ticket.md')] });
  let n = 0;
  for (let pass = 0; pass < passes; pass++) {
    for (const key of order) {
      for (const r of schedule(pb, state).reservations.filter((x) => x.step === key)) {
        const id = `e${++n}`;
        apply(state, { t: 'reserved', execution: { id, step: key, depth: r.depth, inputs: r.inputs, outDir: `/x/${id}`, origin: r.origin, automatic: true } });
        apply(state, { t: 'accepted', execId: id, published: writes[key].map((role) => occ(id, role)) });
        apply(state, { t: 'exited', execId: id });
      }
    }
  }
  const counts: Record<string, number> = {};
  for (const e of state.executions.values()) counts[e.step] = (counts[e.step] ?? 0) + 1;
  return counts;
}

test('a step reading a file and the file made from it, inside a loop, is warned and does run twice', () => {
  const pb = survey(['brief.md', 'evidence.md', 'draft.md']);
  assert.deepEqual(warned(pb), ['decide']);
  assert.match(loopInputWarnings(pb)[0].message, /evidence\.md and draft\.md/);
  // `decide` is offered once the evidence lands and again once the draft does: asking twice per pass shows both.
  const counts = run(pb, ['frame', 'gather', 'decide', 'draft', 'decide'], { frame: ['brief.md'], gather: ['evidence.md'], draft: ['draft.md'], decide: ['ticket.md'] }, 3);
  assert.ok(counts.decide > counts.draft, `decide ran ${counts.decide} times for ${counts.draft} drafts`);
});

test('reading only the file made last is not warned and runs once per pass', () => {
  const pb = survey(['brief.md', 'draft.md']);
  assert.deepEqual(warned(pb), []);
  const counts = run(pb, ['frame', 'gather', 'decide', 'draft', 'decide'], { frame: ['brief.md'], gather: ['evidence.md'], draft: ['draft.md'], decide: ['ticket.md'] }, 3);
  assert.deepEqual([counts.gather, counts.draft, counts.decide], [3, 3, 3]);
});

test('a step that remakes one of its own inputs is warned', () => {
  // The slice loop of the spec playbook: validate reads the ledger and the review, and writes the next ledger.
  const pb = playbook([
    step('plan', { inputs: single('ticket.md'), outputs: [{ path: 'ledger.md' }] }),
    step('build', { inputs: single('ledger.md'), outputs: [{ path: 'report.md' }] }),
    step('review', { inputs: single('report.md'), outputs: [{ path: 'review.md' }] }),
    step('validate', { inputs: single('ledger.md', 'review.md'), outputs: [{ path: 'ledger.md' }] }),
  ]);
  assert.deepEqual(warned(pb), ['validate']);
});

test('what is not warned: no loop, an input no loop remakes, inputs written together, a collection', () => {
  const line = (...steps: Step[]) => warned(playbook(steps));
  // A straight pipeline may read every earlier file.
  assert.deepEqual(
    line(step('a', { inputs: single('ticket.md'), outputs: [{ path: 'a.md' }] }), step('b', { inputs: single('ticket.md', 'a.md'), outputs: [{ path: 'b.md' }] }), step('c', { inputs: single('ticket.md', 'a.md', 'b.md'), outputs: [{ path: 'c.md' }] })),
    [],
  );
  // The brief is made once, outside the loop: every pass may read it beside the pass's own file.
  assert.deepEqual(warned(survey(['brief.md', 'draft.md'])), []);
  // Two files one step writes arrive together.
  assert.deepEqual(
    line(step('make', { inputs: single('ticket.md'), outputs: [{ path: 'plan.md' }, { path: 'notes.md' }] }), step('next', { inputs: single('plan.md', 'notes.md'), outputs: [{ path: 'ticket.md' }] })),
    [],
  );
  // A step with a collection starts on the collection alone, once.
  assert.deepEqual(
    line(
      step('fan', { inputs: single('ticket.md'), outputs: [{ path: 'roster.md' }, { path: 'request-*.md' }] }),
      step('work', { inputs: [{ path: 'request-*.md', mode: 'each' }], outputs: [{ path: 'result.md' }] }),
      step('merge', { inputs: [...single('roster.md'), { path: 'result*.md', mode: 'complete' }], outputs: [{ path: 'ticket.md' }] }),
    ),
    [],
  );
});

test('no bundled playbook, and not the whitepaper example, is warned', () => {
  const bundled = new URL('../../alinery-app/src-tauri/playbooks/', import.meta.url).pathname;
  const files = readdirSync(bundled)
    .map((name) => join(bundled, name, 'playbook.md'))
    .filter((path) => existsSync(path));
  assert.ok(files.length >= 14, `found ${files.length} bundled playbooks`);
  files.push(new URL('../../whitepaper/examples/alinery/playbook.md', import.meta.url).pathname);
  for (const file of files) {
    const parsed = parsePlaybookMd(readFileSync(file, 'utf8'));
    assert.equal(parsed.diagnostics.length, 0, `${file}: ${parsed.diagnostics.map((d) => d.message).join('; ')}`);
    assert.deepEqual(loopInputWarnings(parsed.playbook!), [], file);
  }
});
