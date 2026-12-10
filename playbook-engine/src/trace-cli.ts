/**
 * `node src/trace-cli.ts <playbook.md> [--max-executions N] [--max-states N] [--log search.jsonl] [--verbose]`
 * Prints what `explore` found. `--log` writes every search step, one JSON object per line, for replay.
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
const log = flag('--log');
const verbose = args.includes('--verbose') && args.splice(args.indexOf('--verbose'), 1).length > 0;
const [file] = args;
if (!file) {
  console.error('usage: trace-cli.ts <playbook.md> [--max-executions N] [--max-states N] [--log search.jsonl]');
  process.exit(2);
}
const parsed = parsePlaybookMd(readFileSync(file, 'utf8'));
if (!parsed.playbook) {
  console.error(parsed.diagnostics.map((d) => d.message).join('\n'));
  process.exit(2);
}
const events: TraceEvent[] = [];
const report = explore(parsed.playbook, { maxExecutions, maxStates, onEvent: log ? (e) => events.push(e) : undefined });
if (log) writeFileSync(log, events.map((e) => JSON.stringify(e)).join('\n') + '\n');
console.log(`${parsed.playbook.key}: every rollout of up to ${report.completeTo} executions tried${report.truncated ? ` (longer ones not finished: stopped at ${maxStates} states)` : report.bounded ? '' : ', and none goes further'}`);
// `waiting` is what a branch not taken looks like, so it is shown only on request.
for (const f of report.findings.filter((f) => verbose || f.kind !== 'waiting')) {
  console.log(`  ${f.kind.toUpperCase()} ${f.step}: ${f.detail}`);
  if (f.example) console.log(`    ${f.example}`);
  if (verbose && f.path.length) console.log(`    after: ${f.path.join('  |  ')}`);
}
if (!report.findings.some((f) => f.kind !== 'waiting')) console.log('  nothing found');
if (report.unreached?.length) console.log(`  not reached within the bounds: ${report.unreached.join(', ')}`);
process.exit(report.findings.some((f) => f.kind === 'stale' || f.kind === 'stuck' || f.kind === 'ambiguity') ? 1 : 0);
