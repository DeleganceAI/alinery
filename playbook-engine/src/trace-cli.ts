/**
 * `node src/trace-cli.ts <playbook.md>... [--max-executions N] [--max-states N] [--members 0,1,2] [--log search.jsonl] [--html replay.html] [--verbose]`
 *
 * `--members` is how many files a wildcard output may publish (default 0,1,2). Fewer choices make a shorter search.
 *
 * Prints what `explore` found in each playbook. A playbook may be given as `Label=path`.
 * `--log` writes every search step of the first playbook, one JSON object per line.
 * `--html` writes one self-contained page that replays every search given, step by step.
 * Exits 1 when a rollout is stale, stuck or ambiguous.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { parsePlaybookMd } from './playbook-md.ts';
import { explore, type TraceEvent } from './trace.ts';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args.splice(i, 2)[1];
};
const maxExecutions = Number(flag('--max-executions') ?? 24);
const maxStates = Number(flag('--max-states') ?? 20000);
const members = flag('--members')?.split(',').map(Number);
const log = flag('--log');
const html = flag('--html');
const verbose = args.includes('--verbose') && args.splice(args.indexOf('--verbose'), 1).length > 0;
if (!args.length) {
  console.error('usage: trace-cli.ts <playbook.md>... [--max-executions N] [--max-states N] [--members 0,1,2] [--log search.jsonl] [--html replay.html] [--verbose]');
  process.exit(2);
}

/** Events for the replay page: every repeated string becomes an index into `names`, which makes the page about six times smaller. */
function pack(events: TraceEvent[]) {
  const names: string[] = [];
  const index = new Map<string, number>();
  const n = (text: string) => index.get(text) ?? (index.set(text, names.push(text) - 1), names.length - 1);
  const packed = events.map((e) => {
    if (e.t === 'round') return [0, e.maxExecutions];
    if (e.t === 'start') return [1, e.depth, n(e.id), n(e.step), Object.entries(e.inputs).map(([slot, ids]) => [n(slot), ids.map(n)])];
    if (e.t === 'finish') return [2, e.depth, n(e.id), n(e.step), e.published.map(n)];
    if (e.t === 'end') return [3, e.depth, n(e.reason)];
    if (e.t === 'finding') return [4, e.depth, { ...e.finding, path: undefined }];
    return [5, e.depth];
  });
  return { names, packed };
}

let failed = false;
const runs = args.map((arg) => {
  const [label, file] = arg.includes('=') ? [arg.slice(0, arg.indexOf('=')), arg.slice(arg.indexOf('=') + 1)] : [undefined, arg];
  const parsed = parsePlaybookMd(readFileSync(file, 'utf8'));
  if (!parsed.playbook) {
    console.error(`${file}: ${parsed.diagnostics.map((d) => d.message).join('\n')}`);
    process.exit(2);
  }
  const pb = parsed.playbook;
  const events: TraceEvent[] = [];
  const report = explore(pb, { maxExecutions, maxStates, members, onEvent: log || html ? (e) => events.push(e) : undefined });
  console.log(`${label ?? pb.key}: every rollout of up to ${report.completeTo} executions tried${report.truncated ? ` (longer ones not finished: stopped at ${maxStates} states)` : report.bounded ? '' : ', and none goes further'}`);
  // `waiting` is what a branch not taken looks like, so it is shown only on request.
  for (const f of report.findings.filter((f) => verbose || f.kind !== 'waiting')) {
    console.log(`  ${f.kind.toUpperCase()} ${f.step}: ${f.detail}`);
    if (f.example) console.log(`    ${f.example}`);
    if (verbose && f.path.length) console.log(`    after: ${f.path.join('  |  ')}`);
  }
  if (!report.findings.some((f) => f.kind !== 'waiting')) console.log('  nothing found');
  if (report.unreached?.length) console.log(`  not reached within the bounds: ${report.unreached.join(', ')}`);
  failed ||= report.findings.some((f) => f.kind === 'stale' || f.kind === 'stuck' || f.kind === 'ambiguity');
  return { label: label ?? pb.title, seeds: 'ticket.md', steps: pb.steps.map((s) => ({ key: s.key, title: s.title })), events, report: { ...report, findings: undefined } };
});
if (log) writeFileSync(log, runs[0].events.map((e) => JSON.stringify(e)).join('\n') + '\n');
if (html) {
  const page = readFileSync(new URL('./trace-viewer.html', import.meta.url), 'utf8');
  // `<` is escaped so a playbook title cannot close the script element.
  const pages = runs.map((run) => ({ ...run, events: undefined, ...pack(run.events) }));
  writeFileSync(html, page.replace('/*DATA*/[]', () => JSON.stringify(pages).replaceAll('<', '\\u003c')));
}
process.exit(failed ? 1 : 0);
