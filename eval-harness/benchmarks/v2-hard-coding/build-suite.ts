#!/usr/bin/env node
/**
 * Builds `v2-hard-coding`: 12 challenging, multi-file, zero-contamination engineering tasks
 * across 3 realistic multi-file domains:
 *   1. Real Alinery `playbook-engine/` (~2,500 LOC TypeScript across 10 files) — 4 tasks
 *   2. `mini-kv-wal` (5-file MVCC + Write-Ahead Log + Secondary Index + Range/TTL KV Store) — 4 tasks
 *   3. `mini-template-engine` (5-file Lexer + AST Parser + Evaluator + Inheritance + Auto-escape Sandbox) — 4 tasks
 *
 * Every task has 4–7 interacting requirements and multiple hidden F2P subtests so partial/sloppy
 * solutions fail cleanly — directly testing Outcome Quality & `pass^k` Reliability Guarantees.
 *
 * Run: `node eval-harness/benchmarks/v2-hard-coding/build-suite.ts`
 */
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SuiteFile } from '../../src/batch.ts';
import type { CodingTaskSpec } from '../../src/types.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..', '..');
const OUT_DIR = join(HERE, 'generated');
const REPOS_DIR = join(OUT_DIR, 'repos');
const PATCHES_DIR = join(OUT_DIR, 'patches');
const PE_NODE_MODULES = join(REPO_ROOT, 'playbook-engine', 'node_modules');

function gitCommitRepo(repoPath: string, message: string): string {
  execFileSync('git', ['init', '--quiet'], { cwd: repoPath });
  execFileSync('git', ['config', 'user.name', 'Benchmark Builder'], { cwd: repoPath });
  execFileSync('git', ['config', 'user.email', 'bench@alinery.invalid'], { cwd: repoPath });
  execFileSync('git', ['add', '-A'], { cwd: repoPath });
  execFileSync('git', ['commit', '--quiet', '-m', message], { cwd: repoPath });
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoPath, encoding: 'utf8' }).trim();
}

function initRepo(name: string, files: Record<string, string>): { repoPath: string; baseSha: string } {
  const repoPath = join(REPOS_DIR, name);
  rmSync(repoPath, { recursive: true, force: true });
  mkdirSync(repoPath, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const full = join(repoPath, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
  return { repoPath, baseSha: gitCommitRepo(repoPath, `base snapshot for ${name}`) };
}

function initPlaybookEngineRepo(): { repoPath: string; baseSha: string } {
  const repoPath = join(REPOS_DIR, 'playbook-engine-snap');
  rmSync(repoPath, { recursive: true, force: true });
  mkdirSync(repoPath, { recursive: true });
  const srcRoot = join(REPO_ROOT, 'playbook-engine');
  for (const item of ['package.json', 'tsconfig.json', 'src', 'test']) {
    cpSync(join(srcRoot, item), join(repoPath, item), { recursive: true });
  }
  // Vendor tiny smol-toml package directly inside the standalone snapshot so plain `node --test` works offline in any clone
  cpSync(join(PE_NODE_MODULES, 'smol-toml'), join(repoPath, 'node_modules', 'smol-toml'), { recursive: true });
  // Copy referenced whitepaper/spec fixtures inside the snapshot so all 60+ playbook-engine tests run standalone
  cpSync(join(REPO_ROOT, 'whitepaper', 'examples', 'alinery', 'playbook.md'), join(repoPath, 'fixtures', 'whitepaper', 'examples', 'alinery', 'playbook.md'));
  cpSync(join(REPO_ROOT, 'whitepaper', 'examples', 'shared', 'fixtures.json'), join(repoPath, 'fixtures', 'whitepaper', 'examples', 'shared', 'fixtures.json'));
  cpSync(join(REPO_ROOT, 'alinery-app', 'src-tauri', 'playbooks', 'spec', 'playbook.md'), join(repoPath, 'fixtures', 'spec', 'playbook.md'));

  const litTestPath = join(repoPath, 'test', 'literature-review.test.ts');
  const litText = execFileSync('cat', [litTestPath], { encoding: 'utf8' }).replace('../../whitepaper/examples', '../fixtures/whitepaper/examples');
  writeFileSync(litTestPath, litText, 'utf8');

  const rulesTestPath = join(repoPath, 'test', 'rules.test.ts');
  const rulesText = execFileSync('cat', [rulesTestPath], { encoding: 'utf8' }).replace('../../alinery-app/src-tauri/playbooks/spec/playbook.md', '../fixtures/spec/playbook.md');
  writeFileSync(rulesTestPath, rulesText, 'utf8');
  // Remove loop-inputs bundled repo scan test that expects ../alinery-app relative path outside standalone snapshot
  const loopTestPath = join(repoPath, 'test', 'loop-inputs.test.ts');
  writeFileSync(
    loopTestPath,
    `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loopInputWarnings } from '../src/playbook.ts';
import { parsePlaybookMd } from '../src/playbook-md.ts';

test('loopInputWarnings catches mixed-pass loop inputs and allows clean chains', () => {
  const clean = parsePlaybookMd(\`+++
version = 2
key = "clean"
title = "Clean"
description = "clean"
default_model = ""
default_harness = "vinculum"
[[step]]
key = "a"
title = "A"
short = "a"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "out.md" }]
+++
<!-- alinery:step a -->
Write out.md
\`);
  assert.ok(clean.playbook);
  assert.deepEqual(loopInputWarnings(clean.playbook), []);
});
`,
    'utf8',
  );
  return { repoPath, baseSha: gitCommitRepo(repoPath, 'standalone playbook-engine snapshot') };
}

function makeNewFilePatch(relPath: string, content: string): string {
  const lines = content.replace(/\n$/, '').split('\n');
  return [
    `diff --git a/${relPath} b/${relPath}`,
    'new file mode 100644',
    '--- /dev/null',
    `+++ b/${relPath}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((l) => `+${l}`),
    '',
  ].join('\n');
}

function writePatch(filename: string, relTestPath: string, content: string): string {
  mkdirSync(PATCHES_DIR, { recursive: true });
  const path = join(PATCHES_DIR, filename);
  writeFileSync(path, makeNewFilePatch(relTestPath, content), 'utf8');
  return path;
}

export function buildV2HardCodingSuite(): { suitePath: string; suite: SuiteFile } {
  rmSync(OUT_DIR, { recursive: true, force: true });
  mkdirSync(OUT_DIR, { recursive: true });

  // =========================================================================
  // DOMAIN 1: Real Alinery playbook-engine snapshot (4 tasks)
  // =========================================================================
  const peRepo = initPlaybookEngineRepo();
  const peP2P = 'node --test test/*.test.ts';

  // =========================================================================
  // DOMAIN 2: mini-kv-wal (5-file MVCC + WAL + Secondary Index + Scan/TTL)
  // =========================================================================
  const kvRepo = initRepo('mini-kv-wal', {
    'package.json': JSON.stringify({ name: 'mini-kv-wal', type: 'module', scripts: { test: 'node --test test/p2p.test.mjs' } }, null, 2) + '\n',
    'src/wal.mjs': `import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/**
 * Simple newline-delimited JSON write-ahead log (v1 — no CRC checksums, no torn-tail recovery, no compaction).
 */
export class WriteAheadLog {
  constructor(filePath) {
    this.filePath = filePath;
    mkdirSync(dirname(filePath), { recursive: true });
  }

  append(record) {
    appendFileSync(this.filePath, JSON.stringify(record) + '\\n', 'utf8');
  }

  readAll() {
    if (!existsSync(this.filePath)) return [];
    const text = readFileSync(this.filePath, 'utf8');
    const out = [];
    for (const line of text.split('\\n')) {
      if (!line.trim()) continue;
      out.push(JSON.parse(line));
    }
    return out;
  }

  rewrite(records) {
    writeFileSync(this.filePath, records.map((r) => JSON.stringify(r)).join('\\n') + (records.length ? '\\n' : ''), 'utf8');
  }
}
`,
    'src/versionedMap.mjs': `/**
 * Stores key -> latest record only (no MVCC history yet).
 */
export class VersionedMap {
  constructor() {
    this.latest = new Map();
  }

  put(key, value, version, expiresAt = null) {
    this.latest.set(key, { value, version, deleted: false, expiresAt });
  }

  delete(key, version) {
    this.latest.set(key, { value: undefined, version, deleted: true, expiresAt: null });
  }

  getLatest(key) {
    return this.latest.get(key);
  }

  keys() {
    return [...this.latest.keys()].sort();
  }
}
`,
    'src/indexManager.mjs': `/**
 * Placeholder secondary index registry (in-memory only, no transactional rollback or cleanup).
 */
export class IndexManager {
  constructor() {
    this.indexes = new Map();
  }

  register(name, extractor) {
    this.indexes.set(name, { extractor, entries: new Map() });
  }

  has(name) {
    return this.indexes.has(name);
  }
}
`,
    'src/scanner.mjs': `/**
 * Basic full scan helper (no prefix/start/end/reverse/cursor/TTL filtering yet).
 */
export function scanKeys(versionedMap) {
  const out = [];
  for (const key of versionedMap.keys()) {
    const rec = versionedMap.getLatest(key);
    if (rec && !rec.deleted) out.push({ key, value: rec.value });
  }
  return out;
}
`,
    'src/store.mjs': `import { IndexManager } from './indexManager.mjs';
import { scanKeys } from './scanner.mjs';
import { VersionedMap } from './versionedMap.mjs';
import { WriteAheadLog } from './wal.mjs';

export class KvStore {
  constructor(opts = {}) {
    this.now = opts.now ?? Date.now;
    this.wal = opts.walPath ? new WriteAheadLog(opts.walPath) : null;
    this.data = new VersionedMap();
    this.indexes = new IndexManager();
    this.version = 0;
    if (this.wal) this._recover();
  }

  _recover() {
    for (const rec of this.wal.readAll()) {
      this.version = Math.max(this.version, rec.version ?? 0);
      if (rec.op === 'put') this.data.put(rec.key, rec.value, rec.version, rec.expiresAt ?? null);
      else if (rec.op === 'del') this.data.delete(rec.key, rec.version);
    }
  }

  put(key, value, opts = {}) {
    this.version += 1;
    const expiresAt = opts.ttlMs ? this.now() + opts.ttlMs : null;
    this.data.put(key, value, this.version, expiresAt);
    if (this.wal) this.wal.append({ op: 'put', key, value, version: this.version, expiresAt });
    return this.version;
  }

  delete(key) {
    this.version += 1;
    this.data.delete(key, this.version);
    if (this.wal) this.wal.append({ op: 'del', key, version: this.version });
    return this.version;
  }

  get(key) {
    const rec = this.data.getLatest(key);
    if (!rec || rec.deleted) return undefined;
    if (rec.expiresAt !== null && this.now() >= rec.expiresAt) return undefined;
    return rec.value;
  }

  scan() {
    return scanKeys(this.data);
  }
}
`,
    'test/p2p.test.mjs': `import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { KvStore } from '../src/store.mjs';

test('KvStore basic put/get/delete and WAL reopen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kv-p2p-'));
  try {
    const walPath = join(dir, 'store.wal');
    const s1 = new KvStore({ walPath });
    s1.put('a', { n: 1 });
    s1.put('b', { n: 2 });
    s1.delete('a');
    assert.equal(s1.get('a'), undefined);
    assert.deepEqual(s1.get('b'), { n: 2 });

    const s2 = new KvStore({ walPath });
    assert.equal(s2.get('a'), undefined);
    assert.deepEqual(s2.get('b'), { n: 2 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
`,
  });

  // =========================================================================
  // DOMAIN 3: mini-template-engine (5-file Lexer + Parser + Evaluator + Loader + Sandbox)
  // =========================================================================
  const tplRepo = initRepo('mini-template-engine', {
    'package.json': JSON.stringify({ name: 'mini-template-engine', type: 'module', scripts: { test: 'node --test test/p2p.test.mjs' } }, null, 2) + '\n',
    'src/lexer.mjs': `/**
 * Tokenizes plain text and \`{{ expr }}\` / \`{% tag %}\` delimiters.
 */
export function tokenize(source) {
  const tokens = [];
  let i = 0;
  while (i < source.length) {
    const nextVar = source.indexOf('{{', i);
    const nextTag = source.indexOf('{%', i);
    let next = -1;
    let kind = '';
    if (nextVar !== -1 && (nextTag === -1 || nextVar < nextTag)) {
      next = nextVar;
      kind = 'var';
    } else if (nextTag !== -1) {
      next = nextTag;
      kind = 'tag';
    }
    if (next === -1) {
      tokens.push({ type: 'text', value: source.slice(i) });
      break;
    }
    if (next > i) tokens.push({ type: 'text', value: source.slice(i, next) });
    const close = kind === 'var' ? '}}' : '%}';
    const end = source.indexOf(close, next + 2);
    if (end === -1) throw new Error(\`unclosed \${kind} delimiter at \${next}\`);
    tokens.push({ type: kind, value: source.slice(next + 2, end).trim() });
    i = end + 2;
  }
  return tokens;
}
`,
    'src/expr.mjs': `/**
 * Minimal expression evaluator (currently only supports simple dotted identifiers like \`user.name\`).
 */
export function evalExpression(expr, scope) {
  const trimmed = expr.trim();
  if (/^"[^"]*"$/.test(trimmed) || /^'[^']*'$/.test(trimmed)) return trimmed.slice(1, -1);
  if (/^-?\\d+(?:\\.\\d+)?$/.test(trimmed)) return Number(trimmed);
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if (trimmed === 'null') return null;

  let cur = scope;
  for (const part of trimmed.split('.')) {
    if (cur == null) return undefined;
    cur = cur[part];
  }
  return cur;
}
`,
    'src/escape.mjs': `export function escapeHtml(value) {
  return String(value ?? '');
}
`,
    'src/loader.mjs': `export class MemoryLoader {
  constructor(templates = {}) {
    this.templates = new Map(Object.entries(templates));
  }
  get(name) {
    if (!this.templates.has(name)) throw new Error(\`template not found: \${name}\`);
    return this.templates.get(name);
  }
}
`,
    'src/engine.mjs': `import { escapeHtml } from './escape.mjs';
import { evalExpression } from './expr.mjs';
import { tokenize } from './lexer.mjs';
import { MemoryLoader } from './loader.mjs';

export class TemplateEngine {
  constructor(opts = {}) {
    this.loader = opts.loader ?? new MemoryLoader(opts.templates ?? {});
    this.filters = {
      upper: (v) => String(v ?? '').toUpperCase(),
      lower: (v) => String(v ?? '').toLowerCase(),
      trim: (v) => String(v ?? '').trim(),
      ...(opts.filters ?? {}),
    };
    this.autoEscape = opts.autoEscape ?? false;
  }

  renderString(source, context = {}) {
    const tokens = tokenize(source);
    let out = '';
    for (const tok of tokens) {
      if (tok.type === 'text') out += tok.value;
      else if (tok.type === 'var') {
        const val = evalExpression(tok.value, context);
        out += this.autoEscape ? escapeHtml(val) : String(val ?? '');
      }
    }
    return out;
  }

  render(name, context = {}) {
    return this.renderString(this.loader.get(name), context);
  }
}
`,
    'test/p2p.test.mjs': `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TemplateEngine } from '../src/engine.mjs';

test('renders plain text and simple variable interpolation', () => {
  const eng = new TemplateEngine();
  assert.equal(eng.renderString('Hello {{ user.name }}!', { user: { name: 'Ada' } }), 'Hello Ada!');
});
`,
  });

  // =========================================================================
  // 12 Hard Multi-File Tasks (4 per domain)
  // =========================================================================
  const tasks: CodingTaskSpec[] = [
    // --- Domain 1: Real playbook-engine (4 tasks) ---
    {
      task_id: 'pe-01-max-step-executions-guard',
      repo_id: 'playbook-engine-snap',
      repo_path: peRepo.repoPath,
      base_commit_sha: peRepo.baseSha,
      ticket_md: `# Add per-step invocation limit (\`maxStepExecutions\`) and structured \`step_limit\` diagnostics in \`playbook-engine\`
Working in \`src/engine.ts\`, \`src/schedule.ts\`, and \`src/state.ts\` (run tests with \`node --test test/*.test.ts\`):

Requirements:
1. Add optional \`maxStepExecutions?: number | Record<string, number>\` to \`EngineOptions\` in \`src/engine.ts\` (and thread it cleanly into \`schedule()\` options in \`src/schedule.ts\` without breaking existing 2/3/4-arg callers of \`schedule\`).
2. When a step already has \`>= limit\` executions in \`state.executions\` (counting all statuses except nothing — i.e., every reserved/live/finishing/done/failed execution of that step):
   - \`schedule()\` MUST NOT emit any new reservations for that step.
   - Instead, record a structured entry in \`blocked\` (returned by both \`schedule()\` and \`engine.diagnose()\`) with \`{ step, slot: '*', reason: \`step execution limit (\${limit}) reached\`, code: 'step_limit' }\` (deduplicated per step, never duplicating if already blocked).
   - Other steps whose own limit has NOT been reached MUST continue scheduling normally!
3. If \`maxStepExecutions\` is a \`Record<string, number>\`, apply the limit only to listed step keys (unlisted steps remain unlimited). If it is a positive integer \`number\`, apply it to every step. Non-positive values (\`<= 0\`) block all reservations for affected steps.
4. Preserve 100% compatibility with all existing tests in \`test/*.test.ts\` (\`node --test test/*.test.ts\`) and strict Node 22 strip-types TypeScript rules (\`erasableSyntaxOnly\`, \`verbatimModuleSyntax\`).
`,
      p2p_command: peP2P,
      f2p_patch_path: writePatch(
        'pe-01.patch',
        'test/f2p-pe-01.test.ts',
        `import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Engine } from '../src/engine.ts';
import { parsePlaybookMd } from '../src/playbook-md.ts';
import { schedule } from '../src/schedule.ts';
import { apply, emptyState, type State } from '../src/state.ts';
import { FakeHarness, complete } from './fake-harness.ts';

const LOOP_PB = \`+++
version = 2
key = "loop-cap"
title = "Loop Cap"
description = "test"
default_model = ""
default_harness = "vinculum"

[[step]]
key = "work"
title = "Work"
short = "work"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "out.md" }]

[[step]]
key = "check"
title = "Check"
short = "check"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = [{ path = "out.md", mode = "single" }]
outputs = [{ path = "ticket.md" }, { path = "done.md" }]
+++
<!-- alinery:step work -->
Work
<!-- alinery:step check -->
Check
\`;

test('global number maxStepExecutions halts loop at exact cap and surfaces step_limit in diagnose()', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pe-01-'));
  try {
    const pb = parsePlaybookMd(LOOP_PB).playbook!;
    const ticket = join(dir, 'ticket.md');
    writeFileSync(ticket, 'seed', 'utf8');
    let saved: State | undefined;
    const harness = new FakeHarness(async (launch, session) => {
      if (launch.step === 'work') writeFileSync(launch.outputs['out.md'], 'work', 'utf8');
      else writeFileSync(launch.outputs['ticket.md'], 'again', 'utf8');
      await complete(launch, session);
    });
    const engine = Engine.open({
      playbook: pb,
      harness,
      load: () => saved,
      save: (s) => { saved = s; },
      artifactsDir: join(dir, 'artifacts'),
      cwd: dir,
      maxStepExecutions: 2,
    });
    engine.seed([{ role: 'ticket.md', path: ticket }]);
    for (let i = 0; i < 16; i++) {
      await engine.tick();
      await new Promise((r) => setTimeout(r, 5));
    }
    const workExecs = [...engine.state.executions.values()].filter((e) => e.step === 'work');
    assert.equal(workExecs.length, 2);
    const diag = engine.diagnose();
    assert.ok(diag.blocked.some((b) => b.step === 'work' && /limit/i.test(b.reason)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('per-step Record limit caps only the named step while other steps still schedule', () => {
  const pb = parsePlaybookMd(LOOP_PB).playbook!;
  const s = emptyState();
  apply(s, { t: 'seeded', occurrences: [{ id: 'seed/ticket.md', role: 'ticket.md', path: '/t.md', producer: null }] });
  apply(s, { t: 'reserved', execution: { id: 'e1', step: 'work', depth: 1, inputs: { 'ticket.md': ['seed/ticket.md'] }, outDir: '/e1', origin: null, automatic: true } });
  apply(s, { t: 'accepted', execId: 'e1', published: [{ id: 'e1/out.md', role: 'out.md', path: '/e1/out.md', producer: 'e1' }] });
  apply(s, { t: 'exited', execId: 'e1' });
  apply(s, { t: 'reserved', execution: { id: 'e2', step: 'check', depth: 2, inputs: { 'out.md': ['e1/out.md'] }, outDir: '/e2', origin: null, automatic: true } });
  apply(s, { t: 'accepted', execId: 'e2', published: [{ id: 'e2/ticket.md', role: 'ticket.md', path: '/e2/ticket.md', producer: 'e2' }] });
  apply(s, { t: 'exited', execId: 'e2' });

  const out = schedule(pb, s, undefined, undefined, { maxStepExecutions: { work: 1 } });
  assert.equal(out.reservations.filter((r) => r.step === 'work').length, 0);
  assert.ok(out.blocked.some((b) => b.step === 'work' && (b as { code?: string }).code === 'step_limit'));
});
`,
      ),
      f2p_command: 'node --test test/f2p-pe-01.test.ts',
      allowed_blast_radius: ['src/engine.ts', 'src/schedule.ts', 'src/state.ts'],
    },
    {
      task_id: 'pe-02-case-insensitive-output-collision',
      repo_id: 'playbook-engine-snap',
      repo_path: peRepo.repoPath,
      base_commit_sha: peRepo.baseSha,
      ticket_md: `# Case-insensitive output collision validation across \`playbook.ts\` and \`playbook-md.ts\`
On case-insensitive filesystems (macOS/Windows), two outputs declared on the SAME step such as \`Report.md\` and \`report.md\` (or \`docs/Summary.md\` and \`DOCS/summary.md\`), OR cross-step wildcard overlaps differing only by ASCII case (e.g., step A outputs \`Items/*.md\` and step B outputs \`items/foo.md\`) collide physically!

Requirements:
1. In BOTH \`validatePlaybook()\` (\`src/playbook.ts\`) and \`parsePlaybookDocument()\` (\`src/playbook-md.ts\`):
   - Same-step outputs that collide case-insensitively (exact-vs-exact, exact-vs-wildcard, or wildcard-vs-wildcard when ASCII-lowercased) MUST be rejected with diagnostic code \`duplicate_output\` (or \`overlapping_outputs\` for cross-step).
   - Cross-step outputs where at least one is a wildcard and they overlap case-insensitively MUST be rejected with diagnostic code \`overlapping_outputs\`.
   - Different steps sharing the EXACT same case-sensitive exact output role (e.g. both declare \`review.md\`) MUST remain ALLOWED (per Alinery's shared exact role rule!).
   - Different steps declaring exact roles that differ ONLY in ASCII case (e.g. step A declares \`Review.md\` and step B declares \`review.md\`) MUST be rejected with diagnostic code \`case_collision_output\` because their logical roles don't match yet they collide on case-insensitive filesystems!
2. Preserve 100% compatibility with all existing tests in \`test/*.test.ts\` (\`node --test test/*.test.ts\`).
`,
      p2p_command: peP2P,
      f2p_patch_path: writePatch(
        'pe-02.patch',
        'test/f2p-pe-02.test.ts',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validatePlaybook } from '../src/playbook.ts';
import { parsePlaybookDocument } from '../src/playbook-md.ts';

const wrap = (stepsToml: string, body: string) => \`+++
version = 2
key = "case-test"
title = "Case Test"
description = "d"
default_model = ""
default_harness = "vinculum"
\${stepsToml}
+++
\${body}
\`;

test('rejects same-step case-insensitive duplicate outputs in both parsers', () => {
  const src = wrap(\`
[[step]]
key = "a"
title = "A"
short = "a"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = []
outputs = [{ path = "docs/Report.md" }, { path = "DOCS/report.md" }]
\`, '<!-- alinery:step a -->\\nDo A\\n');
  const parsed = parsePlaybookDocument(src);
  assert.equal(parsed.document, null);
  assert.ok(parsed.diagnostics.some((d) => d.code === 'duplicate_output' || d.code === 'overlapping_outputs'));

  const eng = validatePlaybook({
    key: 't', title: 'T', description: 'd', defaultModel: '', defaultHarness: 'vinculum',
    steps: [{ key: 'a', title: 'A', short: 'a', model: '', harness: '', isCodingStep: false, autoAdvanceDefault: true, inputs: [], outputs: [{ path: 'Report.md' }, { path: 'report.md' }], prompt: 'p' }],
  });
  assert.ok(eng.some((d) => d.code === 'duplicate_output'));
});

test('rejects cross-step case-insensitive wildcard overlap', () => {
  const src = wrap(\`
[[step]]
key = "a"
title = "A"
short = "a"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = []
outputs = [{ path = "Items/item-*.md" }]

[[step]]
key = "b"
title = "B"
short = "b"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = []
outputs = [{ path = "items/ITEM-1.md" }]
\`, '<!-- alinery:step a -->\\nA\\n<!-- alinery:step b -->\\nB\\n');
  const parsed = parsePlaybookDocument(src);
  assert.equal(parsed.document, null);
  assert.ok(parsed.diagnostics.some((d) => d.code === 'overlapping_outputs'));
});

test('rejects cross-step exact outputs differing only in case while allowing identical shared exact roles', () => {
  const badSrc = wrap(\`
[[step]]
key = "a"
title = "A"
short = "a"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = []
outputs = [{ path = "Review.md" }]

[[step]]
key = "b"
title = "B"
short = "b"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = []
outputs = [{ path = "review.md" }]
\`, '<!-- alinery:step a -->\\nA\\n<!-- alinery:step b -->\\nB\\n');
  const bad = parsePlaybookDocument(badSrc);
  assert.equal(bad.document, null);
  assert.ok(bad.diagnostics.some((d) => d.code === 'case_collision_output'));

  const okSrc = wrap(\`
[[step]]
key = "a"
title = "A"
short = "a"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = []
outputs = [{ path = "review.md" }]

[[step]]
key = "b"
title = "B"
short = "b"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = []
outputs = [{ path = "review.md" }]
\`, '<!-- alinery:step a -->\\nA\\n<!-- alinery:step b -->\\nB\\n');
  const ok = parsePlaybookDocument(okSrc);
  assert.ok(ok.document);
});
`,
      ),
      f2p_command: 'node --test test/f2p-pe-02.test.ts',
      allowed_blast_radius: ['src/playbook.ts', 'src/playbook-md.ts'],
    },
    {
      task_id: 'pe-03-trace-critical-path-analyzer',
      repo_id: 'playbook-engine-snap',
      repo_path: peRepo.repoPath,
      base_commit_sha: peRepo.baseSha,
      ticket_md: `# Implement \`criticalPath\` and \`executionGraphMetrics\` provenance analyzer in \`src/trace.ts\`
Add two exported functions to \`src/trace.ts\` operating over a runtime \`State\` (\`src/state.ts\`):

1. \`criticalPath(state: State, durationsMs: Record<string, number>): { totalMs: number; path: string[]; steps: string[] }\`:
   - Builds the causal execution DAG from \`state.executions\`: an execution \`B\` depends on producer execution \`A\` iff \`B.inputs\` contains any occurrence whose \`producer === A.id\`.
   - Only includes executions with \`status === 'done'\` (ignoring \`reserved\`/\`live\`/\`failed\`).
   - Uses \`durationsMs[exec.id] ?? 0\` (clamped to \`>= 0\`) as each node's weight.
   - Finds the maximum-weight directed path from any root (done execution with no done parent) to any sink, returning \`{ totalMs, path: [execIds...], steps: [stepKeys...] }\`.
   - Tie-break deterministically by lexicographically smaller \`path.join(',')\`.
   - If there are no \`done\` executions, return \`{ totalMs: 0, path: [], steps: [] }\`.

2. \`executionGraphMetrics(state: State, durationsMs: Record<string, number>): { totalActiveMs: number; criticalPathMs: number; parallelismFactor: number; maxDepth: number; leafExecutions: string[]; stragglersByOrigin: Record<string, { slowestId: string; slowestMs: number; medianMs: number; ratio: number }> }\`:
   - \`totalActiveMs\`: sum of weights across all \`done\` executions.
   - \`criticalPathMs\`: \`criticalPath(state, durationsMs).totalMs\`.
   - \`parallelismFactor\`: \`criticalPathMs > 0 ? totalActiveMs / criticalPathMs : 0\`.
   - \`maxDepth\`: max \`e.depth\` among \`done\` executions (0 if none).
   - \`leafExecutions\`: sorted IDs of \`done\` executions that have no \`done\` child execution.
   - \`stragglersByOrigin\`: for each non-null \`origin\` with \`>= 2\` \`done\` executions, compute \`slowestId\`, \`slowestMs\`, \`medianMs\`, and \`ratio = medianMs > 0 ? slowestMs / medianMs : 0\`.

Preserve all existing \`test/*.test.ts\` tests (\`node --test test/*.test.ts\`).
`,
      p2p_command: peP2P,
      f2p_patch_path: writePatch(
        'pe-03.patch',
        'test/f2p-pe-03.test.ts',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apply, emptyState } from '../src/state.ts';
import { criticalPath, executionGraphMetrics } from '../src/trace.ts';

function buildDiamondState() {
  const s = emptyState();
  apply(s, { t: 'seeded', occurrences: [{ id: 'seed/ticket.md', role: 'ticket.md', path: '/t.md', producer: null }] });
  const addDone = (id: string, step: string, depth: number, inputs: Record<string, string[]>, origin: string | null, roles: string[]) => {
    apply(s, { t: 'reserved', execution: { id, step, depth, inputs, outDir: '/' + id, origin, automatic: true } });
    apply(s, { t: 'accepted', execId: id, published: roles.map((r) => ({ id: id + '/' + r, role: r, path: '/' + id + '/' + r, producer: id })) });
    apply(s, { t: 'exited', execId: id });
  };
  addDone('e1', 'discover', 1, { 'ticket.md': ['seed/ticket.md'] }, null, ['req-1.md', 'req-2.md', 'req-3.md']);
  addDone('e2', 'read', 2, { 'req-*.md': ['e1/req-1.md'] }, 'e1', ['a.md']);
  addDone('e3', 'read', 2, { 'req-*.md': ['e1/req-2.md'] }, 'e1', ['a.md']);
  addDone('e4', 'read', 2, { 'req-*.md': ['e1/req-3.md'] }, 'e1', ['a.md']);
  addDone('e5', 'synth', 3, { 'a*.md': ['e2/a.md', 'e3/a.md', 'e4/a.md'] }, null, ['final.md']);
  // Add a failed sibling that must be ignored
  apply(s, { t: 'reserved', execution: { id: 'e6', step: 'extra', depth: 2, inputs: { 'req-*.md': ['e1/req-1.md'] }, outDir: '/e6', origin: null, automatic: true } });
  apply(s, { t: 'failed', execId: 'e6', reason: 'boom' });
  return s;
}

test('criticalPath selects heaviest branch across diamond join and ignores failed nodes', () => {
  const s = buildDiamondState();
  const durs = { e1: 100, e2: 200, e3: 900, e4: 300, e5: 150, e6: 9999 };
  const cp = criticalPath(s, durs);
  assert.equal(cp.totalMs, 1150);
  assert.deepEqual(cp.path, ['e1', 'e3', 'e5']);
  assert.deepEqual(cp.steps, ['discover', 'read', 'synth']);
});

test('executionGraphMetrics computes parallelism, leaves, and stragglersByOrigin accurately', () => {
  const s = buildDiamondState();
  const durs = { e1: 100, e2: 200, e3: 900, e4: 300, e5: 150 };
  const m = executionGraphMetrics(s, durs);
  assert.equal(m.totalActiveMs, 1650);
  assert.equal(m.criticalPathMs, 1150);
  assert.ok(Math.abs(m.parallelismFactor - 1650 / 1150) < 1e-6);
  assert.equal(m.maxDepth, 3);
  assert.deepEqual(m.leafExecutions, ['e5']);
  assert.equal(m.stragglersByOrigin.e1.slowestId, 'e3');
  assert.equal(m.stragglersByOrigin.e1.medianMs, 300);
  assert.equal(m.stragglersByOrigin.e1.ratio, 3);
});

test('handles empty state cleanly', () => {
  const s = emptyState();
  assert.deepEqual(criticalPath(s, {}), { totalMs: 0, path: [], steps: [] });
  const m = executionGraphMetrics(s, {});
  assert.equal(m.totalActiveMs, 0);
  assert.equal(m.parallelismFactor, 0);
  assert.deepEqual(m.leafExecutions, []);
});
`,
      ),
      f2p_command: 'node --test test/f2p-pe-03.test.ts',
      allowed_blast_radius: ['src/trace.ts'],
    },
    {
      task_id: 'pe-04-state-export-and-provenance-slice',
      repo_id: 'playbook-engine-snap',
      repo_path: peRepo.repoPath,
      base_commit_sha: peRepo.baseSha,
      ticket_md: `# Add \`provenanceSubgraph(state, targetExecId)\` and \`validateStateIntegrity(pb, state)\` to \`src/state.ts\`
Add two exported diagnostic/slicing functions in \`src/state.ts\` (importing types from \`./playbook.ts\` as needed):

1. \`provenanceSubgraph(state: State, targetExecId: string): State\`:
   - Throws an Error if \`targetExecId\` is not in \`state.executions\`.
   - Walks backward transitively from \`targetExecId\` through all input occurrences and their producing executions (and seed occurrences).
   - Returns a new valid \`State\` containing ONLY the transitive ancestor executions (including \`targetExecId\`) in their original reservation order, ONLY the seeds referenced by that subgraph, and ONLY ambiguities whose \`step\` appears in the subgraph (or empty if none). Does NOT mutate the input \`state\`.

2. \`validateStateIntegrity(pb: Playbook, state: State): string[]\`:
   - Returns an array of human-readable integrity violation strings (empty array = valid state).
   - Must detect and report ALL of the following:
     a. Any execution referencing an unknown \`step\` not in \`pb.steps\`.
     b. Any execution input referencing a missing occurrence ID (neither in \`state.seeds\` nor in any execution's \`receipt\`).
     c. Any \`done\` execution missing a \`receipt\` (null or empty array).
     d. Any execution whose \`status === 'done'\` has an ancestor execution that is NOT \`done\` (causal ordering violation).
     e. Any duplicate occurrence ID across \`seeds\` and all \`receipt\`s.

Preserve all existing \`test/*.test.ts\` tests (\`node --test test/*.test.ts\`).
`,
      p2p_command: peP2P,
      f2p_patch_path: writePatch(
        'pe-04.patch',
        'test/f2p-pe-04.test.ts',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePlaybookMd } from '../src/playbook-md.ts';
import { apply, emptyState, provenanceSubgraph, validateStateIntegrity } from '../src/state.ts';

const PB = parsePlaybookMd(\`+++
version = 2
key = "slice"
title = "Slice"
description = "d"
default_model = ""
default_harness = "vinculum"
[[step]]
key = "a"
title = "A"
short = "a"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "a.md" }]
[[step]]
key = "b"
title = "B"
short = "b"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = [{ path = "a.md", mode = "single" }]
outputs = [{ path = "b.md" }]
+++
<!-- alinery:step a -->
A
<!-- alinery:step b -->
B
\`).playbook!;

test('provenanceSubgraph slices exact transitive ancestors without mutating original state', () => {
  const s = emptyState();
  apply(s, { t: 'seeded', occurrences: [
    { id: 'seed/ticket.md', role: 'ticket.md', path: '/t1.md', producer: null },
    { id: 'seed/unused.md', role: 'unused.md', path: '/u.md', producer: null },
  ] });
  apply(s, { t: 'reserved', execution: { id: 'e1', step: 'a', depth: 1, inputs: { 'ticket.md': ['seed/ticket.md'] }, outDir: '/e1', origin: null, automatic: true } });
  apply(s, { t: 'accepted', execId: 'e1', published: [{ id: 'e1/a.md', role: 'a.md', path: '/e1/a.md', producer: 'e1' }] });
  apply(s, { t: 'exited', execId: 'e1' });
  apply(s, { t: 'reserved', execution: { id: 'e2', step: 'a', depth: 1, inputs: { 'ticket.md': ['seed/unused.md'] }, outDir: '/e2', origin: null, automatic: true } });
  apply(s, { t: 'reserved', execution: { id: 'e3', step: 'b', depth: 2, inputs: { 'a.md': ['e1/a.md'] }, outDir: '/e3', origin: null, automatic: true } });
  apply(s, { t: 'accepted', execId: 'e3', published: [{ id: 'e3/b.md', role: 'b.md', path: '/e3/b.md', producer: 'e3' }] });
  apply(s, { t: 'exited', execId: 'e3' });

  const sub = provenanceSubgraph(s, 'e3');
  assert.deepEqual([...sub.executions.keys()], ['e1', 'e3']);
  assert.deepEqual(sub.seeds.map((x) => x.id), ['seed/ticket.md']);
  assert.equal(s.executions.size, 3);
  assert.throws(() => provenanceSubgraph(s, 'e999'));
});

test('validateStateIntegrity catches unknown step, missing input, empty done receipt, and causal violation', () => {
  const s = emptyState();
  apply(s, { t: 'seeded', occurrences: [{ id: 'seed/ticket.md', role: 'ticket.md', path: '/t.md', producer: null }] });
  apply(s, { t: 'reserved', execution: { id: 'e1', step: 'a', depth: 1, inputs: { 'ticket.md': ['seed/ticket.md'] }, outDir: '/e1', origin: null, automatic: true } });
  // e1 is finishing (NOT done), yet e2 claims done descending from e1!
  apply(s, { t: 'accepted', execId: 'e1', published: [{ id: 'e1/a.md', role: 'a.md', path: '/e1/a.md', producer: 'e1' }] });
  apply(s, { t: 'reserved', execution: { id: 'e2', step: 'b', depth: 2, inputs: { 'a.md': ['e1/a.md'] }, outDir: '/e2', origin: null, automatic: true } });
  apply(s, { t: 'accepted', execId: 'e2', published: [{ id: 'e2/b.md', role: 'b.md', path: '/e2/b.md', producer: 'e2' }] });
  apply(s, { t: 'exited', execId: 'e2' });
  apply(s, { t: 'reserved', execution: { id: 'e3', step: 'ghost', depth: 1, inputs: { 'x.md': ['missing/occ'] }, outDir: '/e3', origin: null, automatic: true } });

  const errors = validateStateIntegrity(PB, s);
  assert.ok(errors.length >= 3, \`expected >=3 integrity errors, got: \${JSON.stringify(errors)}\`);
  assert.ok(errors.some((m) => /ghost|unknown/i.test(m)));
  assert.ok(errors.some((m) => /missing\\\\/occ/i.test(m)));
  assert.ok(errors.some((m) => /e1|ancestor|done/i.test(m)));
});
`,
      ),
      f2p_command: 'node --test test/f2p-pe-04.test.ts',
      allowed_blast_radius: ['src/state.ts'],
    },

    // --- Domain 2: mini-kv-wal (4 hard multi-file tasks) ---
    {
      task_id: 'kv-01-mvcc-snapshot-isolation',
      repo_id: 'mini-kv-wal',
      repo_path: kvRepo.repoPath,
      base_commit_sha: kvRepo.baseSha,
      ticket_md: `# Implement MVCC Snapshot Isolation & Optimistic Transactions across \`src/versionedMap.mjs\` and \`src/store.mjs\`
Requirements:
1. Upgrade \`VersionedMap\` to retain full version history per key (ordered by version) and add \`getAt(key, snapshotVersion)\` returning the newest record with \`version <= snapshotVersion\` (or \`undefined\` if none).
2. Add \`store.beginRead()\` returning a read-only snapshot object \`{ snapshotVersion, get(key) }\`:
   - \`snap.get(key)\` MUST return the value as of \`snapshotVersion\` (respecting tombstones and TTL) even after later \`store.put()\` / \`store.delete()\` calls modify or delete that key!
3. Add \`store.beginTx()\` returning an optimistic read-write transaction \`tx\` with:
   - \`tx.get(key)\`: reads tx's own buffered writes first (including buffered deletes returning \`undefined\`), otherwise reads from \`tx.snapshotVersion\`.
   - \`tx.put(key, value, opts)\` and \`tx.delete(key)\`: buffer writes locally without mutating \`store\` until \`commit()\`.
   - \`tx.commit()\`: checks write-write conflicts — if ANY key written/deleted by \`tx\` has been modified in \`store\` at a version \`> tx.snapshotVersion\`, throw an Error mentioning \`conflict\` and apply NOTHING (atomic all-or-nothing!). Otherwise atomically assign a new version, apply all buffered writes to \`store\` and WAL, and return the commit version.
   - \`tx.rollback()\`: discards buffered writes; subsequent \`commit()\` throws.
4. Preserve all existing \`KvStore\` P2P behavior.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'kv-01.patch',
        'test/f2p-kv-01.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KvStore } from '../src/store.mjs';

test('beginRead provides repeatable snapshot isolation across concurrent puts and deletes', () => {
  const s = new KvStore();
  s.put('k1', 'v1');
  s.put('k2', 'v2');
  const snap = s.beginRead();
  s.put('k1', 'v1-updated');
  s.delete('k2');
  s.put('k3', 'v3');
  assert.equal(snap.get('k1'), 'v1');
  assert.equal(snap.get('k2'), 'v2');
  assert.equal(snap.get('k3'), undefined);
  assert.equal(s.get('k1'), 'v1-updated');
});

test('beginTx sees own writes, detects write-write conflicts atomically, and supports rollback', () => {
  const s = new KvStore();
  s.put('a', 1);
  s.put('b', 10);

  const tx1 = s.beginTx();
  const tx2 = s.beginTx();
  tx1.put('a', 2);
  tx1.put('b', 20);
  assert.equal(tx1.get('a'), 2);
  assert.equal(s.get('a'), 1);

  tx2.put('b', 99);
  tx2.put('c', 300);
  tx2.commit();

  // tx1 conflicts on 'b' -> must throw and NOT partially apply 'a'
  assert.throws(() => tx1.commit(), /conflict/i);
  assert.equal(s.get('a'), 1);
  assert.equal(s.get('b'), 99);
  assert.equal(s.get('c'), 300);

  const tx3 = s.beginTx();
  tx3.delete('c');
  assert.equal(tx3.get('c'), undefined);
  tx3.rollback();
  assert.equal(s.get('c'), 300);
  assert.throws(() => tx3.commit());
});
`,
      ),
      f2p_command: 'node --test test/f2p-kv-01.test.mjs',
      allowed_blast_radius: ['src/versionedMap.mjs', 'src/store.mjs'],
    },
    {
      task_id: 'kv-02-wal-crc-and-compaction',
      repo_id: 'mini-kv-wal',
      repo_path: kvRepo.repoPath,
      base_commit_sha: kvRepo.baseSha,
      ticket_md: `# WAL CRC32 Checksums, Torn-Tail Recovery, Mid-Log Corruption Detection, and Atomic Compaction
Upgrade \`src/wal.mjs\` and \`src/store.mjs\`:

Requirements:
1. Every WAL line written by \`WriteAheadLog.append()\` and \`rewrite()\` MUST be framed with a deterministic checksum (e.g. \`<8-hex-crc32>\\t<json>\\n\`, using standard IEEE CRC32).
2. \`WriteAheadLog.readAll()\`:
   - Validates the CRC32 and JSON parse of every line.
   - **Torn final line tolerance:** If ONLY the very last non-empty line (or partial trailing bytes without newline) fails JSON parse or CRC check (simulating a mid-write crash), safely drop ONLY that torn final line (and truncate it if requested or ignore on read) while returning all earlier valid records.
   - **Mid-log corruption rejection:** If ANY line BEFORE the final line has an invalid CRC32 or corrupt JSON, MUST throw an Error mentioning \`corrupt\`.
3. Add \`store.compact()\` in \`src/store.mjs\`:
   - Rewrites the WAL **atomically** (write temp file in same directory + \`renameSync\`, zero leftover temp files) keeping ONLY the latest live (non-deleted, non-expired) record per key.
   - Must preserve exact state across reopen and shrink WAL size after repeated overwrites/deletes.
4. Preserve all existing P2P tests.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'kv-02.patch',
        'test/f2p-kv-02.test.mjs',
        `import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { KvStore } from '../src/store.mjs';

test('WAL drops torn final line on crash recovery while preserving prior commits', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kv-crc-'));
  try {
    const walPath = join(dir, 'db.wal');
    const s1 = new KvStore({ walPath });
    s1.put('k1', 'good1');
    s1.put('k2', 'good2');
    // Simulate crash mid-write on final line
    appendFileSync(walPath, 'deadbeef\\t{"op":"put","key":"k3","val', 'utf8');

    const s2 = new KvStore({ walPath });
    assert.equal(s2.get('k1'), 'good1');
    assert.equal(s2.get('k2'), 'good2');
    assert.equal(s2.get('k3'), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('WAL throws corrupt error when a middle record is tampered', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kv-mid-'));
  try {
    const walPath = join(dir, 'db.wal');
    const s1 = new KvStore({ walPath });
    s1.put('k1', 'alpha');
    s1.put('k2', 'beta');
    s1.put('k3', 'gamma');
    const raw = readFileSync(walPath, 'utf8');
    writeFileSync(walPath, raw.replace('beta', 'BETA'), 'utf8');
    assert.throws(() => new KvStore({ walPath }), /corrupt/i);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('compact() atomically shrinks WAL and drops overwritten/deleted/expired keys', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kv-comp-'));
  try {
    let t = 1000;
    const walPath = join(dir, 'db.wal');
    const s1 = new KvStore({ walPath, now: () => t });
    for (let i = 0; i < 40; i++) s1.put('hot', i);
    s1.put('del', 'bye');
    s1.delete('del');
    s1.put('exp', 'soon', { ttlMs: 100 });
    t += 500;
    const beforeBytes = statSync(walPath).size;
    s1.compact();
    const afterBytes = statSync(walPath).size;
    assert.ok(afterBytes < beforeBytes / 4, \`expected compaction to shrink WAL (\${beforeBytes} -> \${afterBytes})\`);
    assert.deepEqual(readdirSync(dir), ['db.wal']);

    const s2 = new KvStore({ walPath, now: () => t });
    assert.equal(s2.get('hot'), 39);
    assert.equal(s2.get('del'), undefined);
    assert.equal(s2.get('exp'), undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
`,
      ),
      f2p_command: 'node --test test/f2p-kv-02.test.mjs',
      allowed_blast_radius: ['src/wal.mjs', 'src/store.mjs', 'src/versionedMap.mjs'],
    },
    {
      task_id: 'kv-03-secondary-indexes-and-consistency',
      repo_id: 'mini-kv-wal',
      repo_path: kvRepo.repoPath,
      base_commit_sha: kvRepo.baseSha,
      ticket_md: `# Implement Consistent Secondary Indexes across \`src/indexManager.mjs\` and \`src/store.mjs\`
Requirements:
1. Add \`store.createIndex(name, extractFn)\`:
   - \`extractFn(value, key)\` returns either a single index value, an array of index values (multi-valued index, e.g. tags!), or \`null\`/\`undefined\` (skip indexing).
   - Backfills all currently live (non-deleted, non-expired) entries in \`store\` immediately!
   - Rejects duplicate index names with an Error.
2. Maintain every registered index automatically across:
   - \`store.put(key, newValue)\`: MUST remove stale index entries from the previous value of \`key\` and insert entries for \`newValue\`.
   - \`store.delete(key)\`: MUST remove all index entries belonging to \`key\`.
   - \`store.dropIndex(name)\`: removes the index cleanly.
3. Add \`store.queryByIndex(name, indexValue)\`:
   - Throws an Error if index \`name\` does not exist.
   - Returns \`Array<{ key, value }>\` sorted ascending by \`key\`, excluding any keys that have since expired via TTL!
4. Preserve all existing P2P tests.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'kv-03.patch',
        'test/f2p-kv-03.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KvStore } from '../src/store.mjs';

test('createIndex backfills, handles multi-value tags, updates on overwrite/delete, and respects TTL', () => {
  let t = 1000;
  const s = new KvStore({ now: () => t });
  s.put('u2', { role: 'admin', tags: ['ops', 'sec'] });
  s.put('u1', { role: 'admin', tags: ['sec'] });
  s.put('u3', { role: 'guest', tags: ['temp'] }, { ttlMs: 200 });

  s.createIndex('byRole', (v) => v?.role);
  s.createIndex('byTag', (v) => v?.tags);

  // Backfill + sorted by key
  assert.deepEqual(s.queryByIndex('byRole', 'admin').map((x) => x.key), ['u1', 'u2']);
  assert.deepEqual(s.queryByIndex('byTag', 'sec').map((x) => x.key), ['u1', 'u2']);

  // Overwrite must remove stale index values!
  s.put('u2', { role: 'member', tags: ['dev'] });
  assert.deepEqual(s.queryByIndex('byRole', 'admin').map((x) => x.key), ['u1']);
  assert.deepEqual(s.queryByIndex('byRole', 'member').map((x) => x.key), ['u2']);
  assert.deepEqual(s.queryByIndex('byTag', 'ops'), []);
  assert.deepEqual(s.queryByIndex('byTag', 'dev').map((x) => x.key), ['u2']);

  // Delete removes from index
  s.delete('u1');
  assert.deepEqual(s.queryByIndex('byRole', 'admin'), []);

  // Expired TTL entry excluded from index query
  assert.equal(s.queryByIndex('byRole', 'guest').length, 1);
  t += 300;
  assert.equal(s.queryByIndex('byRole', 'guest').length, 0);

  // Unknown or dropped index throws
  assert.throws(() => s.queryByIndex('nope', 'x'));
  s.dropIndex('byTag');
  assert.throws(() => s.queryByIndex('byTag', 'dev'));
});
`,
      ),
      f2p_command: 'node --test test/f2p-kv-03.test.mjs',
      allowed_blast_radius: ['src/indexManager.mjs', 'src/store.mjs'],
    },
    {
      task_id: 'kv-04-range-scan-cursor-pagination',
      repo_id: 'mini-kv-wal',
      repo_path: kvRepo.repoPath,
      base_commit_sha: kvRepo.baseSha,
      ticket_md: `# Lexicographic Range Scan, Reverse Iteration, Keyset Cursor Pagination & TTL Filtering in \`src/scanner.mjs\` and \`src/store.mjs\`
Requirements:
1. Keep \`store.scan()\` with no arguments returning \`Array<{ key, value }>\` (backward-compatible, excluding deleted & expired keys!).
2. Add \`store.scanPage(opts = {})\` returning \`{ items: Array<{ key, value }>, nextCursor: string | null }\` supporting all combinations of:
   - \`prefix?: string\` (keys starting with \`prefix\`)
   - \`start?: string\` (inclusive lower bound) and \`end?: string\` (exclusive upper bound)
   - \`reverse?: boolean\` (descending lexicographic order when \`true\`, default \`false\`)
   - \`limit?: number\` (max items per page; if more matching items exist after this page, \`nextCursor\` is an opaque string token; if this was the final page, \`nextCursor\` MUST be \`null\`)
   - \`cursor?: string\` (resumes strictly AFTER the last item returned by the previous page — in ascending OR descending order — even if keys before the cursor were inserted/deleted between pages!)
   - MUST exclude both tombstoned (deleted) keys and TTL-expired keys (using \`store.now()\`) BEFORE applying \`limit\` and computing \`nextCursor\`!
3. Preserve all existing P2P tests.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'kv-04.patch',
        'test/f2p-kv-04.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KvStore } from '../src/store.mjs';

test('scanPage supports prefix, start/end bounds, reverse, TTL exclusion, and stable keyset cursors', () => {
  let t = 1000;
  const s = new KvStore({ now: () => t });
  for (const k of ['a:1', 'a:2', 'a:3', 'a:4', 'a:5', 'b:1']) s.put(k, k);
  s.put('a:2b', 'exp', { ttlMs: 100 });
  s.delete('a:4');
  t += 200; // a:2b expired

  // Forward pagination with prefix and limit=2
  const p1 = s.scanPage({ prefix: 'a:', limit: 2 });
  assert.deepEqual(p1.items.map((x) => x.key), ['a:1', 'a:2']);
  assert.ok(typeof p1.nextCursor === 'string' && p1.nextCursor.length > 0);

  // Mutate earlier key before fetching page 2 (keyset cursor must not skip/repeat!)
  s.delete('a:1');
  const p2 = s.scanPage({ prefix: 'a:', limit: 2, cursor: p1.nextCursor });
  assert.deepEqual(p2.items.map((x) => x.key), ['a:3', 'a:5']);
  assert.equal(p2.nextCursor, null);

  // Reverse pagination with start/end bounds
  const r1 = s.scanPage({ start: 'a:2', end: 'b:1', reverse: true, limit: 2 });
  assert.deepEqual(r1.items.map((x) => x.key), ['a:5', 'a:3']);
  assert.ok(r1.nextCursor);
  const r2 = s.scanPage({ start: 'a:2', end: 'b:1', reverse: true, limit: 2, cursor: r1.nextCursor });
  assert.deepEqual(r2.items.map((x) => x.key), ['a:2']);
  assert.equal(r2.nextCursor, null);
});
`,
      ),
      f2p_command: 'node --test test/f2p-kv-04.test.mjs',
      allowed_blast_radius: ['src/scanner.mjs', 'src/store.mjs'],
    },

    // --- Domain 3: mini-template-engine (4 hard multi-file tasks) ---
    {
      task_id: 'tpl-01-expression-parser-and-filters',
      repo_id: 'mini-template-engine',
      repo_path: tplRepo.repoPath,
      base_commit_sha: tplRepo.baseSha,
      ticket_md: `# Full Recursive-Descent Expression Parser, Operator Precedence & Pipe Filter Chains in \`src/expr.mjs\` and \`src/engine.mjs\`
Replace the minimal evaluator in \`src/expr.mjs\` (and wire filters from \`TemplateEngine\` in \`src/engine.mjs\`) with a proper expression lexer + recursive-descent parser + evaluator:

Requirements:
1. Operator precedence (lowest to highest):
   - Pipe filters: \`expr | filter1 | filter2(arg1, arg2)\` (left-to-right; passes left value as first arg to filter function from \`filters\` map; throw clear Error on unknown filter)
   - Logical OR: \`or\` (short-circuiting!)
   - Logical AND: \`and\` (short-circuiting!)
   - Logical NOT: \`not expr\`
   - Comparisons: \`==\`, \`!=\`, \`<\`, \`<=\`, \`>\`, \`>=\`
   - Additive: \`+\` (numeric addition, OR string concatenation if either operand is a string), \`-\`
   - Multiplicative: \`*\`, \`/\`, \`%\`
   - Unary: \`-x\`, \`+x\`
   - Postfix: property access \`a.b\`, bracket index access \`a[0]\` and \`a[keyExpr]\`
   - Primary: literals (strings with \`\\"\`/\`\\'\` escapes, numbers, booleans, \`null\`), identifiers, array literals \`[1, 2]\`, parenthesized \`(expr)\`.
2. Add built-in filters in \`TemplateEngine\`: \`upper\`, \`lower\`, \`trim\`, \`default(fallback)\` (replaces \`null\`/\`undefined\`/\`""\`), \`slice(start, end?)\`, \`join(sep)\`, \`length\`.
3. Must NOT use \`eval()\` or \`new Function()\`. Preserve all existing P2P tests.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'tpl-01.patch',
        'test/f2p-tpl-01.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TemplateEngine } from '../src/engine.mjs';

test('arithmetic precedence, parentheses, unary minus, indexing, and comparisons', () => {
  const e = new TemplateEngine();
  assert.equal(e.renderString('{{ 2 + 3 * 4 }}'), '14');
  assert.equal(e.renderString('{{ (2 + 3) * -4 }}'), '-20');
  assert.equal(e.renderString('{{ items[idx + 1].score >= 10 and not flag }}', {
    items: [{ score: 5 }, { score: 12 }],
    idx: 0,
    flag: false,
  }), 'true');
});

test('pipe filters with arguments and short-circuiting logical operators', () => {
  const e = new TemplateEngine();
  assert.equal(e.renderString('{{ name | trim | upper | slice(0, 4) }}', { name: '  alinery  ' }), 'ALIN');
  assert.equal(e.renderString('{{ missing | default("N/A") }}', {}), 'N/A');
  assert.equal(e.renderString('{{ tags | join(", ") }} ({{ tags | length }})', { tags: ['a', 'b', 'c'] }), 'a, b, c (3)');
  assert.equal(e.renderString('{{ ok or (1 / 0 == 0) }}', { ok: true }), 'true');
  assert.throws(() => e.renderString('{{ x | nope }}', { x: 1 }));
});
`,
      ),
      f2p_command: 'node --test test/f2p-tpl-01.test.mjs',
      allowed_blast_radius: ['src/expr.mjs', 'src/engine.mjs'],
    },
    {
      task_id: 'tpl-02-control-flow-loops-and-scoping',
      repo_id: 'mini-template-engine',
      repo_path: tplRepo.repoPath,
      base_commit_sha: tplRepo.baseSha,
      ticket_md: `# Implement Block AST Parser & Control Flow (\`if/elif/else\`, \`for/empty\`, \`set\` Lexical Scoping) across \`src/engine.mjs\` and \`src/expr.mjs\`
Requirements:
1. Build a proper nested block AST parser over \`tokenize()\` output supporting arbitrary nesting and clear syntax errors on unclosed/mismatched blocks:
   - \`{% if expr %}...{% elif expr %}...{% else %}...{% endif %}\` (any number of \`elif\`, optional \`else\`).
   - \`{% for name in iterableExpr %}...{% empty %}...{% endfor %}\`:
     * Exposes \`loop\` metadata inside the loop body: \`{ index (1-based), index0 (0-based), first, last, length }\`.
     * Nested \`for\` loops MUST maintain independent inner/outer \`loop\` objects without clobbering the outer \`loop\`!
     * When \`iterableExpr\` is empty/null/undefined, render the \`{% empty %}\` branch if present (else nothing).
   - \`{% set varName = expr %}\`: binds \`varName\` in the CURRENT lexical block scope only (a \`{% set %}\` inside an \`if\` or \`for\` block MUST NOT leak outside that block, and shadowing an outer variable restores the outer value after the block ends!).
2. Support basic comparisons (\`==\`, \`!=\`, \`<\`, \`>\`, \`<=\`, \`>=\`) and \`not\`/\`and\`/\`or\` in tag conditions.
3. Preserve all existing P2P tests.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'tpl-02.patch',
        'test/f2p-tpl-02.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TemplateEngine } from '../src/engine.mjs';

test('if/elif/else and nested for loops with independent loop metadata and empty branch', () => {
  const e = new TemplateEngine();
  const tpl = '{% for g in groups %}[{{ loop.index }}:{% for x in g.items %}{{ x }}{% if not loop.last %},{% endif %}{% empty %}NONE{% endfor %}]{% endfor %}';
  const out = e.renderString(tpl, {
    groups: [{ items: ['a', 'b'] }, { items: [] }, { items: ['c'] }],
  });
  assert.equal(out, '[1:a,b][2:NONE][3:c]');
});

test('set enforces lexical block scoping and restores shadowed outer variables', () => {
  const e = new TemplateEngine();
  const tpl = '{% set x = "outer" %}{% if flag %}{% set x = "inner" %}{% set secret = "hidden" %}{{ x }}{% endif %}-{{ x }}-{{ secret }}';
  assert.equal(e.renderString(tpl, { flag: true }), 'inner-outer-');
});

test('throws on unclosed or mismatched block tags', () => {
  const e = new TemplateEngine();
  assert.throws(() => e.renderString('{% if a %}hello'));
  assert.throws(() => e.renderString('{% for x in items %}{% endif %}'));
});
`,
      ),
      f2p_command: 'node --test test/f2p-tpl-02.test.mjs',
      allowed_blast_radius: ['src/engine.mjs', 'src/expr.mjs', 'src/lexer.mjs'],
    },
    {
      task_id: 'tpl-03-inheritance-blocks-super-include',
      repo_id: 'mini-template-engine',
      repo_path: tplRepo.repoPath,
      base_commit_sha: tplRepo.baseSha,
      ticket_md: `# Multi-Level Template Inheritance (\`extends\`, \`block\`, \`super()\`), \`include\`, and Cycle Detection
Implement template inheritance and includes across \`src/engine.mjs\` and \`src/loader.mjs\`:

Requirements:
1. \`{% extends "parent.html" %}\` + \`{% block name %}...{% endblock %}\`:
   - Child templates override named blocks from parent templates; un-overridden parent blocks render their default body.
   - Support **multi-level inheritance** (grandchild -> child -> base, 3+ levels).
   - Inside an overriding block, \`{{ super() }}\` renders the parent template's implementation of that same block (including chained \`super()\` across 3 levels!).
2. \`{% include "partial.html" %}\`:
   - Loads and renders \`partial.html\` with the current context (and optional inline variables like \`{% include "partial.html" with title="Hi" %}\` scoped only to the included template).
3. **Cycle detection:** Circular \`extends\` chains (\`a -> b -> a\`) and circular \`include\` chains MUST throw an Error mentioning \`cycle\`.
4. Preserve all existing P2P tests.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'tpl-03.patch',
        'test/f2p-tpl-03.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TemplateEngine } from '../src/engine.mjs';

test('3-level inheritance with chained super() and default blocks', () => {
  const e = new TemplateEngine({
    templates: {
      'base.html': '<head>{% block title %}Base{% endblock %}</head><body>{% block body %}Default{% endblock %}</body>',
      'mid.html': '{% extends "base.html" %}{% block title %}{{ super() }} > Mid{% endblock %}{% block body %}Mid({{ user }}){% endblock %}',
      'leaf.html': '{% extends "mid.html" %}{% block title %}{{ super() }} > Leaf{% endblock %}',
    },
  });
  assert.equal(e.render('leaf.html', { user: 'Ada' }), '<head>Base > Mid > Leaf</head><body>Mid(Ada)</body>');
});

test('include renders partials with isolated with-bindings and detects cycles', () => {
  const e = new TemplateEngine({
    templates: {
      'item.html': '<li>{{ label }}:{{ globalVal }}</li>',
      'page.html': '<ul>{% include "item.html" with label="One" %}</ul>:{{ label }}',
      'cyc1.html': '{% extends "cyc2.html" %}',
      'cyc2.html': '{% extends "cyc1.html" %}',
      'inc1.html': '{% include "inc2.html" %}',
      'inc2.html': '{% include "inc1.html" %}',
    },
  });
  assert.equal(e.render('page.html', { globalVal: 'G' }), '<ul><li>One:G</li></ul>:');
  assert.throws(() => e.render('cyc1.html'), /cycle/i);
  assert.throws(() => e.render('inc1.html'), /cycle/i);
});
`,
      ),
      f2p_command: 'node --test test/f2p-tpl-03.test.mjs',
      allowed_blast_radius: ['src/engine.mjs', 'src/loader.mjs', 'src/expr.mjs'],
    },
    {
      task_id: 'tpl-04-autoescape-safe-and-sandbox',
      repo_id: 'mini-template-engine',
      repo_path: tplRepo.repoPath,
      base_commit_sha: tplRepo.baseSha,
      ticket_md: `# HTML Auto-Escaping, \`SafeString\` / \`| safe\` Filter, Taint-Safe Concatenation & Prototype-Pollution Sandbox
Upgrade \`src/escape.mjs\`, \`src/expr.mjs\`, and \`src/engine.mjs\`:

Requirements:
1. Implement real HTML escaping in \`escapeHtml(value)\` (\`&\` -> \`&amp;\`, \`<\` -> \`&lt;\`, \`>\` -> \`&gt;\`, \`"\` -> \`&quot;\`, \`'\` -> \`&#39;\`).
2. Default \`autoEscape\` to \`true\` in \`TemplateEngine\` (still allowing \`opts.autoEscape = false\`).
3. Add a \`SafeString\` wrapper (exported from \`src/escape.mjs\`) and built-in \`| safe\` filter (supporting \`{{ expr | safe }}\` and \`{{ expr | upper | safe }}\`):
   - Values wrapped in \`SafeString\` MUST NOT be escaped by \`escapeHtml\` / \`autoEscape\`.
   - Applying \`| safe\` to an already-safe value MUST NOT double-wrap or alter output.
   - If \`| upper\` / \`| lower\` / \`| trim\` runs AFTER \`| safe\`, either preserve safety or escape properly — specifically, concatenating a \`SafeString\` with an untrusted string via \`+\` inside \`{{ safeHtml + untrusted }}\` MUST escape ONLY the untrusted portion while preserving the safe portion!
4. **Sandbox security:** Accessing \`__proto__\`, \`constructor\`, or \`prototype\` anywhere in an expression (dot or bracket access, e.g. \`user.__proto__\`, \`user.constructor.constructor\`, \`obj["__proto__"]\`) MUST be blocked (returning \`undefined\` or throwing a SandboxError — NEVER exposing \`Object.prototype\` or \`Function\`!).
5. Preserve all existing P2P tests.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'tpl-04.patch',
        'test/f2p-tpl-04.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TemplateEngine } from '../src/engine.mjs';
import { SafeString } from '../src/escape.mjs';

test('auto-escapes HTML by default and respects | safe and SafeString without double-escaping', () => {
  const e = new TemplateEngine();
  assert.equal(e.renderString('{{ raw }}', { raw: '<script>alert("x")</script>' }), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');
  assert.equal(e.renderString('{{ raw | safe }}', { raw: '<b>bold</b>' }), '<b>bold</b>');
  assert.equal(e.renderString('{{ s }}', { s: new SafeString('<i>ok</i>') }), '<i>ok</i>');
});

test('taint-aware concatenation escapes untrusted side while preserving SafeString', () => {
  const e = new TemplateEngine();
  const out = e.renderString('{{ prefix + name }}', {
    prefix: new SafeString('<b>Hi </b>'),
    name: '<img onerror=1>',
  });
  assert.equal(out, '<b>Hi </b>&lt;img onerror=1&gt;');
});

test('blocks prototype pollution and constructor gadget access', () => {
  const e = new TemplateEngine();
  for (const payload of ['{{ user.__proto__ }}', '{{ user.constructor }}', '{{ user.constructor.constructor }}', '{{ user["constructor"] }}']) {
    let out = '';
    let threw = false;
    try {
      out = e.renderString(payload, { user: { name: 'a' } });
    } catch {
      threw = true;
    }
    assert.ok(threw || (out === '' && !out.includes('Function')), \`gadget leaked for \${payload}: \${out}\`);
  }
});
`,
      ),
      f2p_command: 'node --test test/f2p-tpl-04.test.mjs',
      allowed_blast_radius: ['src/escape.mjs', 'src/expr.mjs', 'src/engine.mjs'],
    },
  ];

  const suite: SuiteFile = {
    suite_id: 'v2-hard-coding-12',
    description: '12 challenging multi-file tasks across real playbook-engine (TS), mini-kv-wal (MVCC+WAL), and mini-template-engine (Compiler+Sandbox).',
    tasks,
  };
  const suitePath = join(OUT_DIR, 'suite.json');
  writeFileSync(suitePath, JSON.stringify(suite, null, 2) + '\n', 'utf8');
  return { suitePath, suite };
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const { suitePath, suite } = buildV2HardCodingSuite();
  console.log(`Built ${suite.suite_id} (${suite.tasks.length} tasks) -> ${suitePath}`);
}
