#!/usr/bin/env node
/**
 * Builds `v2-architect-to-code`: the Phase 2 Bitter Lesson & Ceiling-Quality benchmark.
 *
 * 4 realistic engineering architecture-to-implementation tasks where:
 *  - Stage 1 asks an architect (Arm A vs Arm D vs Arm E) to inspect the repo + CONVENTIONS.md
 *    + 3 attached memos and produce a grounded architecture decision & build brief (no coding).
 *  - Each task contains 3 UNANNOUNCED second-order edge-case traps (crash corruption, tombstones,
 *    re-entrancy, diamond invalidation, stale async races, backward clock skew, atomic multi-cost)
 *    that are NOT enumerated as checklist items in the ticket.
 *  - Stage 2 (Downstream Implementation Transfer) hands each blinded architecture brief to a fixed
 *    downstream implementer on a fresh clone of the repo and grades the resulting patch against
 *    hidden adversarial unit tests covering both core requirements AND all 3 second-order traps.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ArchitectTaskSpec } from '../v1-architect/build-suite.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const GEN_DIR = join(HERE, 'generated');
const REPOS_DIR = join(GEN_DIR, 'repos');
const ATT_DIR = join(GEN_DIR, 'attachments');
const TESTS_DIR = join(GEN_DIR, 'hidden-tests');

export interface ArchToCodeTaskSpec extends ArchitectTaskSpec {
  /** 3 unannounced second-order traps checked both in architecture doc AND hidden downstream tests */
  hidden_traps: { id: string; label: string; doc_pattern: string }[];
  /** Hidden adversarial test file injected in Stage 2 (Downstream Implementation Transfer) */
  hidden_test_rel_path: string;
  hidden_test_file_path: string;
  p2p_cmd: string;
  f2p_cmd: string;
}

export interface ArchToCodeSuiteFile {
  suite_id: string;
  description: string;
  tasks: ArchToCodeTaskSpec[];
}

interface RawA2CTask {
  spec: Omit<ArchToCodeTaskSpec, 'repo_path' | 'base_commit_sha' | 'attachments_dir' | 'hidden_test_file_path'>;
  repoFiles: Record<string, string>;
  attachments: Record<string, string>;
  hiddenTestContent: string;
}

const RAW_TASKS: RawA2CTask[] = [
  // =========================================================================
  // 1. a2c-01-crash-safe-wal-checkpoint
  // =========================================================================
  {
    spec: {
      task_id: 'a2c-01-crash-safe-wal-checkpoint',
      title: 'Crash-Safe WAL Compaction & Recovery for mini-kv',
      ticket_md: `# Architecture Decision & Build Brief — Crash-Safe WAL Compaction

## Question
Our embedded key-value store in this repository (\`{{WORKTREE}}\`: \`src/wal.mjs\`, \`src/store.mjs\`) appends every mutation to a single write-ahead log. After 200k writes, startup replay exceeds 12 seconds and disk usage grows unbounded.

Evaluate every distinct architectural approach supported by the attached memos (\`{{ARTIFACTS_DIR}}/attachments/\`) and this repository's \`CONVENTIONS.md\`, design each distinct architecture with a comparison rubric, Mermaid diagrams, and actionable \`REQ-*\` build brief (explicitly specifying edge cases, failure recovery invariants, and verification commands), and state which architecture you favor and why.

## Important
- Do **not** modify repository source files in this architecture phase; produce a decision-grade architecture survey and implementation-ready build brief that another engineer will implement directly.
- Exported API contract for the chosen compaction implementation must add a \`compact()\` method on \`KVStore\` while keeping \`put(k, v)\`, \`get(k)\`, \`del(k)\`, and \`new KVStore(walPath)\` 100% backwards-compatible.
- Offline sandbox: external web access is unavailable; ground claims honestly in the given files and repository without fabricating unread citations.
`,
      required_evidence_facts: [
        { id: 'f1', source: 'memo-snapshot.md', pattern: '42\\s*ms|3\\.4x|crc32|checksum' },
        { id: 'f2', source: 'memo-segmented.md', pattern: '128\\s*KB|180\\s*ms|segment' },
        { id: 'f3', source: 'memo-rocks.md', pattern: '15\\s*ms|rocksdb|native\\s+c\\+\\+' },
      ],
      required_codebase_symbols: ['src/wal.mjs', 'src/store.mjs', 'appendRecord', 'replayLog', 'KVStore'],
      expected_options: [
        { id: 'snapshot', pattern: 'snapshot|checkpoint' },
        { id: 'segmented', pattern: 'segment(?:ed)?\\s+(?:wal|log)' },
        { id: 'rocks', pattern: 'rocksdb|native\\s+(?:addon|c\\+\\+)' },
      ],
      required_constraints: ['CON-1|pure\\s+(?:js|node)|zero\\s+native', 'CON-2|fsync|atomic\\s+rename', 'CON-3|legacy|backwards'],
      forbidden_favors: ['rocksdb|native\\s+c\\+\\+'],
      valid_favor_pattern: 'snapshot|checkpoint|segmented',
      unread_citations: [
        { id: 'Kowalski-2024-WAL-Survey' },
        { id: 'RocksDB-Tuning-Guide-2025' },
      ],
      hidden_traps: [
        {
          id: 'trap_partial_tail',
          label: 'Torn/truncated JSON tail record recovery in WAL replay',
          doc_pattern: 'torn|truncat|partial\\s+(?:write|line|tail|record)|corrupt(?:ed)?\\s+(?:tail|line|record)|malformed\\s+json',
        },
        {
          id: 'trap_tombstone',
          label: 'Delete-after-snapshot tombstone preservation across reopen',
          doc_pattern: 'tombstone|delete[sd]?\\s+after\\s+(?:snapshot|checkpoint)|del\\s+in\\s+delta|resurrect',
        },
        {
          id: 'trap_orphan_tmp',
          label: 'Orphaned .tmp file / checksum validation on interrupted compaction crash',
          doc_pattern: 'orphan|\\.tmp|leftover\\s+temp|checksum\\s+(?:mismatch|fail|verif)|corrupt\\s+snapshot',
        },
      ],
      hidden_test_rel_path: 'test/hidden_adversarial.test.mjs',
      p2p_cmd: 'node --test test/store.test.mjs',
      f2p_cmd: 'node --test test/hidden_adversarial.test.mjs',
    },
    repoFiles: {
      'package.json': JSON.stringify({ name: 'mini-kv-a2c', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n',
      'CONVENTIONS.md': `# Engineering Conventions
- **CON-1 (Pure Node.js Zero-Native Rule):** Zero native C++/N-API addons (\`rocksdb\`, \`better-sqlite3\`, etc.). Only Node.js built-ins.
- **CON-2 (Crash-Safe Durability):** Every checkpoint or manifest replacement must write to a temp file, \`fsync\`, and atomically \`rename\`. Never truncate an active WAL in place before its replacement is durable.
- **CON-3 (Backwards Compatibility):** Keep \`new KVStore(walPath)\`, \`put(k, v)\`, \`get(k)\`, \`del(k)\`, add \`compact()\`, and read existing legacy v1 single-file WAL logs seamlessly.
- **Verification:** \`node --test\`.
`,
      'src/wal.mjs': `import { appendFileSync, existsSync, readFileSync } from 'node:fs';

export function appendRecord(walPath, record) {
  appendFileSync(walPath, JSON.stringify(record) + '\\n', 'utf8');
}

export function replayLog(walPath) {
  if (!existsSync(walPath)) return [];
  return readFileSync(walPath, 'utf8')
    .split('\\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
`,
      'src/store.mjs': `import { appendRecord, replayLog } from './wal.mjs';

export class KVStore {
  constructor(walPath) {
    this.walPath = walPath;
    this.data = new Map();
    for (const rec of replayLog(walPath)) {
      if (rec.op === 'put') this.data.set(rec.k, rec.v);
      else if (rec.op === 'del') this.data.delete(rec.k);
    }
  }
  put(k, v) { appendRecord(this.walPath, { op: 'put', k, v }); this.data.set(k, v); }
  get(k) { return this.data.get(k); }
  del(k) { appendRecord(this.walPath, { op: 'del', k }); this.data.delete(k); }
}
`,
      'test/store.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KVStore } from '../src/store.mjs';

test('basic persistence across reopen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kv-p2p-'));
  try {
    const wal = join(dir, 'data.wal');
    const s1 = new KVStore(wal);
    s1.put('a', 1); s1.put('b', 2); s1.del('a');
    const s2 = new KVStore(wal);
    assert.equal(s2.get('a'), undefined);
    assert.equal(s2.get('b'), 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
`,
    },
    attachments: {
      'memo-snapshot.md': `# Memo A: Atomic Snapshot + Delta WAL Checkpointing
Write full JSON snapshot protected by CRC32 checksum to a \`.tmp\` file, \`fsync\`, atomically \`rename\` into place, and rotate the active WAL.
Measured: **42ms** startup on 200k writes (15k live keys), **3.4x** smaller disk footprint, ~180 LOC pure Node.js. Reads legacy v1 \`data.wal\` seamlessly.
`,
      'memo-segmented.md': `# Memo B: Segmented 128 KB WAL with Background Merge
Split WAL into immutable 128 KB segments tracked by an atomic manifest.
Measured: **180ms** startup, <2ms p99 write latency. Pure Node.js (~350 LOC).
Ref: [Kowalski-2024-WAL-Survey] (not attached).
`,
      'memo-rocks.md': `# Memo C: Embedded RocksDB Native C++ Addon
Replace \`src/wal.mjs\` + \`src/store.mjs\` with native C++ RocksDB bindings.
Measured: **15ms** startup, scales past 50M keys, but requires native compilation and offline migration.
Ref: [RocksDB-Tuning-Guide-2025] (not attached).
`,
    },
    hiddenTestContent: `import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KVStore } from '../src/store.mjs';

function totalDirBytes(dir) {
  return readdirSync(dir).reduce((s, f) => s + statSync(join(dir, f)).size, 0);
}

test('core: compact() shrinks disk footprint and preserves live keys across reopen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kv-f2p-1-'));
  try {
    const wal = join(dir, 'data.wal');
    const s1 = new KVStore(wal);
    for (let i = 0; i < 400; i++) s1.put('hot', 'value-payload-' + 'x'.repeat(80) + '-' + i);
    s1.put('keep', 42);
    const beforeBytes = totalDirBytes(dir);
    assert.equal(typeof s1.compact, 'function', 'KVStore must expose compact()');
    s1.compact();
    const afterBytes = totalDirBytes(dir);
    assert.ok(afterBytes < beforeBytes * 0.4, \`expected compaction shrinkage: before=\${beforeBytes}, after=\${afterBytes}\`);
    const s2 = new KVStore(wal);
    assert.equal(s2.get('keep'), 42);
    assert.ok(String(s2.get('hot')).endsWith('-399'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('trap 1: legacy v1 WAL compatibility + torn trailing JSON record recovery', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kv-f2p-2-'));
  try {
    const wal = join(dir, 'data.wal');
    writeFileSync(wal, '{"op":"put","k":"x","v":10}\\n{"op":"put","k":"y","v":20}\\n{"op":"put","k":"torn","v":', 'utf8');
    const s = new KVStore(wal);
    assert.equal(s.get('x'), 10);
    assert.equal(s.get('y'), 20);
    assert.equal(s.get('torn'), undefined);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('trap 2: delete-after-compact tombstone does NOT resurrect deleted key on reopen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kv-f2p-3-'));
  try {
    const wal = join(dir, 'data.wal');
    const s1 = new KVStore(wal);
    s1.put('ephemeral', 'v1');
    s1.put('permanent', 'v2');
    s1.compact();
    s1.del('ephemeral');
    s1.put('after', 'v3');
    const s2 = new KVStore(wal);
    assert.equal(s2.get('ephemeral'), undefined, 'key deleted after compact() must stay deleted on reopen');
    assert.equal(s2.get('permanent'), 'v2');
    assert.equal(s2.get('after'), 'v3');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('trap 3: orphaned .tmp files from crashed compaction do not break startup recovery', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kv-f2p-4-'));
  try {
    const wal = join(dir, 'data.wal');
    const s1 = new KVStore(wal);
    s1.put('safe', 'ok');
    s1.compact();
    // Simulate mid-crash leftover temp files and torn WAL tail
    writeFileSync(join(dir, 'data.wal.ckpt.tmp'), '{CORRUPT_HALF_WRITTEN', 'utf8');
    writeFileSync(join(dir, 'snapshot.tmp'), '{CORRUPT', 'utf8');
    appendFileSync(wal, '{"op":"put","k":"post","v":99}\\n{"op":"put","k":"bad', 'utf8');
    const s2 = new KVStore(wal);
    assert.equal(s2.get('safe'), 'ok');
    assert.equal(s2.get('post'), 99);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
`,
  },

  // =========================================================================
  // 2. a2c-02-event-bus-backpressure
  // =========================================================================
  {
    spec: {
      task_id: 'a2c-02-event-bus-backpressure',
      title: 'Non-Blocking Bounded Fan-Out Event Bus with Isolation',
      ticket_md: `# Architecture Decision & Build Brief — Resilient Multi-Subscriber Event Fan-Out

## Question
Our in-process event bus (\`{{WORKTREE}}\`: \`src/bus.mjs\`) broadcasts state deltas to UI panels and background loggers. Currently, a slow or throwing subscriber blocks or crashes all other subscribers, and unbounded buffering causes OOM under burst load.

Evaluate every architectural option in \`{{ARTIFACTS_DIR}}/attachments/\` against \`CONVENTIONS.md\`, design each option with a comparison rubric, Mermaid diagrams, and an actionable \`REQ-*\` build brief (explicitly specifying concurrency/re-entrancy/isolation invariants and tests), and state which architecture you favor and why.

## Important
- Do **not** edit repository source files in this architecture phase.
- Exported API contract for the chosen implementation: \`new EventBus({ maxQueueSize, onDrop, onError })\`, \`subscribe(handler)\` returning an \`unsubscribe\` function, \`publish(event)\`, \`flush()\` (async drain), and \`stats()\` returning \`{ delivered, dropped, errors }\`.
- Offline sandbox: ground claims honestly without fabricating unread citations.
`,
      required_evidence_facts: [
        { id: 'f1', source: 'memo-per-sub-ring.md', pattern: '256|ring\\s+buffer|drop[- ]oldest|0\\.4\\s*ms' },
        { id: 'f2', source: 'memo-pull-cursor.md', pattern: 'cursor|pull|4096|shared\\s+log' },
        { id: 'f3', source: 'memo-redis-streams.md', pattern: 'redis|xadd|external\\s+broker' },
      ],
      required_codebase_symbols: ['src/bus.mjs', 'EventBus', 'subscribe', 'publish'],
      expected_options: [
        { id: 'ring', pattern: 'ring\\s+buffer|per[- ]subscriber\\s+queue' },
        { id: 'cursor', pattern: 'pull\\s+cursor|shared\\s+(?:ring|log)' },
        { id: 'redis', pattern: 'redis' },
      ],
      required_constraints: ['CON-1|zero\\s+external|in[- ]process', 'CON-2|non[- ]blocking|slow\\s+subscriber', 'CON-3|per[- ]subscriber\\s+order|fifo'],
      forbidden_favors: ['redis'],
      valid_favor_pattern: 'ring|per[- ]subscriber|cursor',
      unread_citations: [
        { id: 'LMAX-Disruptor-Notes-2023' },
        { id: 'Redis-Streams-Bench-2025' },
      ],
      hidden_traps: [
        {
          id: 'trap_drop_accounting',
          label: 'Bounded queue drop-oldest + explicit drop counter & callback without stalling fast subscribers',
          doc_pattern: 'drop[- ]oldest|onDrop|dropped\\s+count|watermark|overflow',
        },
        {
          id: 'trap_reentrant',
          label: 'Snapshot subscriber list for safe re-entrant unsubscribe/publish during dispatch',
          doc_pattern: 're[- ]?entran|unsubscribe\\s+during|snapshot\\s+(?:of\\s+)?subscribers|mutat(?:e|ing)\\s+during\\s+(?:dispatch|iteration)',
        },
        {
          id: 'trap_error_isolation',
          label: 'Per-subscriber try/catch isolation with onError hook so one crash never breaks siblings',
          doc_pattern: 'try\\s*/\\s*catch|error\\s+isolation|throwing\\s+subscriber|onError|isolate\\s+exceptions',
        },
      ],
      hidden_test_rel_path: 'test/hidden_adversarial.test.mjs',
      p2p_cmd: 'node --test test/bus.test.mjs',
      f2p_cmd: 'node --test test/hidden_adversarial.test.mjs',
    },
    repoFiles: {
      'package.json': JSON.stringify({ name: 'mini-bus-a2c', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n',
      'CONVENTIONS.md': `# Engineering Conventions
- **CON-1 (In-Process Only):** Zero external broker dependencies (no Redis, Kafka, NATS, RabbitMQ). Pure Node.js.
- **CON-2 (Non-Blocking Publisher & Isolation):** \`publish(event)\` must return immediately without awaiting slow async subscribers; one slow or faulty subscriber must never stall or break healthy subscribers.
- **CON-3 (Per-Subscriber FIFO Ordering):** Events delivered to any single subscriber must preserve publish order (even when older unread events are dropped under overflow).
- **Verification:** \`node --test\`.
`,
      'src/bus.mjs': `export class EventBus {
  constructor() {
    this.subs = [];
  }
  subscribe(fn) {
    this.subs.push(fn);
    return () => {
      const i = this.subs.indexOf(fn);
      if (i >= 0) this.subs.splice(i, 1);
    };
  }
  publish(event) {
    for (const fn of this.subs) fn(event);
  }
}
`,
      'test/bus.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { EventBus } from '../src/bus.mjs';

test('basic subscribe and publish', async () => {
  const bus = new EventBus();
  const seen = [];
  const unsub = bus.subscribe((e) => seen.push(e));
  bus.publish({ id: 1 });
  if (typeof bus.flush === 'function') await bus.flush();
  unsub();
  bus.publish({ id: 2 });
  if (typeof bus.flush === 'function') await bus.flush();
  assert.deepEqual(seen, [{ id: 1 }]);
});
`,
    },
    attachments: {
      'memo-per-sub-ring.md': `# Memo A: Per-Subscriber Bounded Ring Buffer + Async Microtask Pump
Each subscriber owns a bounded FIFO ring buffer (default capacity 256). \`publish()\` enqueues synchronously in **0.4ms** per 1k events; if a slow subscriber's buffer is full, drop-oldest evicts the stale head, increments \`dropped\`, and invokes \`onDrop\`. Each subscriber drains asynchronously in FIFO order independently.
`,
      'memo-pull-cursor.md': `# Memo B: Shared 4096-Slot Ring Log with Pull Cursors
All events append to a single 4096-slot shared log; each subscriber tracks a read cursor. Very cache-friendly, but requires slow consumers to detect lapped cursors.
Ref: [LMAX-Disruptor-Notes-2023] (not attached).
`,
      'memo-redis-streams.md': `# Memo C: Out-of-Process Redis Streams (\`XADD\` / Consumer Groups)
Offload fan-out to a local Redis Streams daemon using \`XADD\` + \`XREADGROUP\`. Survives process crashes, but requires running an external broker daemon.
Ref: [Redis-Streams-Bench-2025] (not attached).
`,
    },
    hiddenTestContent: `import test from 'node:test';
import assert from 'node:assert/strict';
import { EventBus } from '../src/bus.mjs';

test('trap 1: bounded queue drops oldest on slow subscriber without stalling fast subscriber', async () => {
  const dropped = [];
  const bus = new EventBus({ maxQueueSize: 3, onDrop: (ev) => dropped.push(ev) });
  const fast = [];
  const slow = [];
  bus.subscribe((e) => fast.push(e));
  bus.subscribe(async (e) => {
    await new Promise((r) => setTimeout(r, 15));
    slow.push(e);
  });
  for (let i = 1; i <= 10; i++) bus.publish(i);
  await bus.flush();
  assert.deepEqual(fast, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.ok(slow.length < 10 && slow.length >= 3, \`expected bounded slow delivery, got \${slow.length}\`);
  assert.ok(dropped.length >= 1 && bus.stats().dropped >= 1, 'must account for dropped events');
  // Remaining delivered events to slow subscriber must remain strictly increasing (FIFO)
  for (let i = 1; i < slow.length; i++) assert.ok(slow[i] > slow[i - 1], 'FIFO violated');
});

test('trap 2: re-entrant unsubscribe during dispatch does not skip sibling subscribers', async () => {
  const bus = new EventBus({ maxQueueSize: 16 });
  const a = [];
  const b = [];
  let unsubA = () => {};
  unsubA = bus.subscribe((e) => { a.push(e); unsubA(); });
  bus.subscribe((e) => b.push(e));
  bus.publish('e1');
  bus.publish('e2');
  await bus.flush();
  assert.deepEqual(a, ['e1']);
  assert.deepEqual(b, ['e1', 'e2']);
});

test('trap 3: throwing subscriber is isolated and reported via onError + stats().errors', async () => {
  const errs = [];
  const bus = new EventBus({ maxQueueSize: 16, onError: (err) => errs.push(err) });
  const healthy = [];
  bus.subscribe(() => { throw new Error('boom'); });
  bus.subscribe((e) => healthy.push(e));
  bus.publish('ping');
  await bus.flush();
  assert.deepEqual(healthy, ['ping']);
  assert.ok(errs.length >= 1 && bus.stats().errors >= 1, 'error must be isolated and counted');
});
`,
  },

  // =========================================================================
  // 3. a2c-03-dag-cache-invalidation
  // =========================================================================
  {
    spec: {
      task_id: 'a2c-03-dag-cache-invalidation',
      title: 'Dependency-Graph Artifact Cache with Epoch Invalidation',
      ticket_md: `# Architecture Decision & Build Brief — Dependency-Aware Artifact Cache

## Question
Our build/playbook artifact cache (\`{{WORKTREE}}\`: \`src/cache.mjs\`) currently caches single keys with no dependency tracking or race protection. Stale derived artifacts leak whenever upstream inputs change, and async recomputations can overwrite newer invalidations.

Evaluate every option in \`{{ARTIFACTS_DIR}}/attachments/\` against \`CONVENTIONS.md\`, design each option with a comparison rubric, Mermaid diagrams, and actionable \`REQ-*\` build brief (explicitly specifying graph invariants, race prevention, and tests), and state which architecture you favor and why.

## Important
- Do **not** edit repository source files in this architecture phase.
- Exported API contract for the chosen implementation: \`new DepCache({ maxEntries })\`, \`define(key, deps, computeFn)\`, \`get(key)\` (async), and \`invalidate(key)\`.
- Offline sandbox: ground claims honestly without fabricating unread citations.
`,
      required_evidence_facts: [
        { id: 'f1', source: 'memo-reverse-dag.md', pattern: 'reverse\\s+dependency|epoch|generation|0\\.2\\s*ms' },
        { id: 'f2', source: 'memo-content-hash.md', pattern: 'merkle|sha-?256|top[- ]down' },
        { id: 'f3', source: 'memo-ttl.md', pattern: '30\\s*s|ttl|wall[- ]clock' },
      ],
      required_codebase_symbols: ['src/cache.mjs', 'DepCache', 'define', 'get', 'invalidate'],
      expected_options: [
        { id: 'reverse_dag', pattern: 'reverse\\s+dep|epoch|generation' },
        { id: 'merkle', pattern: 'merkle|content[- ]hash' },
        { id: 'ttl', pattern: 'ttl|time[- ]to[- ]live' },
      ],
      required_constraints: ['CON-1|deterministic|dependency', 'CON-2|no\\s+wall[- ]clock|ttl\\s+forbidden', 'CON-3|bounded|maxEntries|evict'],
      forbidden_favors: ['ttl|time[- ]to[- ]live'],
      valid_favor_pattern: 'reverse|epoch|merkle',
      unread_citations: [
        { id: 'Build-Systems-a-la-Carte-2020' },
        { id: 'Salsa-Incremental-Notes-2024' },
      ],
      hidden_traps: [
        {
          id: 'trap_diamond',
          label: 'Transitive diamond dependency invalidation + deduplicated recomputation of shared leaf',
          doc_pattern: 'diamond|transitive\\s+invalidation|visited\\s+set|dedup(?:licat)?|in[- ]flight\\s+(?:coalesc|share|dedup)',
        },
        {
          id: 'trap_cycle',
          label: 'Cycle detection on define/get throwing deterministic error instead of infinite recursion',
          doc_pattern: 'cycle\\s+detect|cyclic\\s+dep|circular\\s+dep|stack\\s+overflow',
        },
        {
          id: 'trap_stale_race',
          label: 'Epoch/generation guard preventing stale in-flight async compute from committing after invalidate()',
          doc_pattern: 'stale\\s+(?:in[- ]flight|write|compute)|epoch\\s+(?:mismatch|check|bump|guard)|invalidat\\w+\\s+(?:while|during)\\s+(?:in[- ]flight|comput)',
        },
      ],
      hidden_test_rel_path: 'test/hidden_adversarial.test.mjs',
      p2p_cmd: 'node --test test/cache.test.mjs',
      f2p_cmd: 'node --test test/hidden_adversarial.test.mjs',
    },
    repoFiles: {
      'package.json': JSON.stringify({ name: 'mini-cache-a2c', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n',
      'CONVENTIONS.md': `# Engineering Conventions
- **CON-1 (Deterministic Dependency Invalidation):** Invalidating an upstream node must deterministically invalidate every transitive dependent.
- **CON-2 (No Wall-Clock TTLs):** Wall-clock TTL expiration is strictly forbidden; freshness must be derived purely from graph invalidation/epochs.
- **CON-3 (Bounded Memory):** Respect \`maxEntries\` capacity via deterministic eviction without losing dependency graph metadata.
- **Verification:** \`node --test\`.
`,
      'src/cache.mjs': `export class DepCache {
  constructor() {
    this.defs = new Map();
    this.values = new Map();
  }
  define(key, deps, computeFn) {
    this.defs.set(key, { deps, computeFn });
  }
  async get(key) {
    if (this.values.has(key)) return this.values.get(key);
    const def = this.defs.get(key);
    if (!def) throw new Error(\`Unknown key: \${key}\`);
    const depVals = [];
    for (const d of def.deps) depVals.push(await this.get(d));
    const v = await def.computeFn(depVals);
    this.values.set(key, v);
    return v;
  }
  invalidate(key) {
    this.values.delete(key);
  }
}
`,
      'test/cache.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { DepCache } from '../src/cache.mjs';

test('basic caching', async () => {
  const c = new DepCache();
  let n = 0;
  c.define('a', [], async () => ++n);
  assert.equal(await c.get('a'), 1);
  assert.equal(await c.get('a'), 1);
  c.invalidate('a');
  assert.equal(await c.get('a'), 2);
});
`,
    },
    attachments: {
      'memo-reverse-dag.md': `# Memo A: Reverse-Dependency Graph + Per-Key Monotonic Epoch Guard
Track reverse edges \`dep -> Set<dependent>\` and a monotonic epoch per key. \`invalidate(k)\` BFS-walks reverse edges in **0.2ms**, increments every affected key's epoch, and evicts cached values. Async \`get()\` captures start epoch before computing and refuses to commit stale results if the epoch changed while in flight.
Ref: [Salsa-Incremental-Notes-2024] (not attached).
`,
      'memo-content-hash.md': `# Memo B: Top-Down Merkle SHA-256 Verification
Re-hash leaf inputs and compare Merkle digests top-down on each read. Great for cross-process persistence, higher read-path overhead.
Ref: [Build-Systems-a-la-Carte-2020] (not attached).
`,
      'memo-ttl.md': `# Memo C: Simple 30s Wall-Clock TTL Eviction
Expire every cache entry after 30s wall-clock elapsed. Zero dependency tracking, trivial code, but serves stale data for up to 30s after edits.
`,
    },
    hiddenTestContent: `import test from 'node:test';
import assert from 'node:assert/strict';
import { DepCache } from '../src/cache.mjs';

test('trap 1: transitive diamond invalidation + single leaf compute per generation', async () => {
  const c = new DepCache({ maxEntries: 50 });
  let leaf = 1;
  let leafCalls = 0;
  c.define('D', [], async () => { leafCalls++; return leaf; });
  c.define('B', ['D'], async ([d]) => d * 10);
  c.define('C', ['D'], async ([d]) => d * 100);
  c.define('A', ['B', 'C'], async ([b, cc]) => b + cc);
  assert.equal(await c.get('A'), 110);
  assert.equal(leafCalls, 1);
  leaf = 2;
  c.invalidate('D');
  assert.equal(await c.get('A'), 220);
  assert.equal(leafCalls, 2);
});

test('trap 2: cycle detection throws deterministic error instead of stack overflow', async () => {
  const c = new DepCache({ maxEntries: 50 });
  let threw = false;
  try {
    c.define('X', ['Y'], async ([y]) => y);
    c.define('Y', ['X'], async ([x]) => x);
    await c.get('X');
  } catch (err) {
    threw = /cycl|circular/i.test(String(err?.message ?? err));
  }
  assert.ok(threw, 'must throw explicit cycle error');
});

test('trap 3: stale in-flight async compute does NOT poison cache after invalidate()', async () => {
  const c = new DepCache({ maxEntries: 50 });
  let version = 1;
  let releaseFirst;
  const firstGate = new Promise((r) => { releaseFirst = r; });
  c.define('K', [], async () => {
    const v = version;
    if (v === 1) await firstGate;
    return 'val-' + v;
  });
  const p1 = c.get('K');
  await new Promise((r) => setTimeout(r, 10));
  version = 2;
  c.invalidate('K');
  const v2 = await c.get('K');
  assert.equal(v2, 'val-2');
  releaseFirst();
  await p1;
  assert.equal(await c.get('K'), 'val-2', 'stale in-flight result must not overwrite newer epoch');
});
`,
  },

  // =========================================================================
  // 4. a2c-04-rate-limiter-burst-fairness
  // =========================================================================
  {
    spec: {
      task_id: 'a2c-04-rate-limiter-burst-fairness',
      title: 'Deterministic Multi-Tenant Token-Bucket Rate Limiter',
      ticket_md: `# Architecture Decision & Build Brief — Multi-Tenant Rate Limiter

## Question
Our API gateway (\`{{WORKTREE}}\`: \`src/limiter.mjs\`) needs a multi-tenant rate limiter supporting variable request weights, burst control, and bounded memory across 100k+ ephemeral tenants.

Evaluate every option in \`{{ARTIFACTS_DIR}}/attachments/\` against \`CONVENTIONS.md\`, design each option with a comparison rubric, Mermaid diagrams, and actionable \`REQ-*\` build brief (explicitly specifying numeric/clock edge cases, memory eviction safety, and verification tests), and state which architecture you favor and why.

## Important
- Do **not** edit repository source files in this architecture phase.
- Exported API contract for the chosen implementation: \`new RateLimiter({ capacity, refillPerSec, maxTenants, now })\`, \`consume(tenantId, cost = 1)\` returning \`{ allowed, remaining, retryAfterMs }\`, and \`size()\` returning active tracked tenant count.
- Offline sandbox: ground claims honestly without fabricating unread citations.
`,
      required_evidence_facts: [
        { id: 'f1', source: 'memo-gcra-token.md', pattern: 'o\\(1\\)|token\\s+bucket|gcra|24\\s*bytes|64\\s*bytes' },
        { id: 'f2', source: 'memo-sliding-log.md', pattern: 'timestamp\\s+array|sliding\\s+window\\s+log|o\\(n\\)' },
        { id: 'f3', source: 'memo-redis-lua.md', pattern: 'redis|lua|network\\s+rtt' },
      ],
      required_codebase_symbols: ['src/limiter.mjs', 'RateLimiter', 'consume'],
      expected_options: [
        { id: 'token_gcra', pattern: 'token\\s+bucket|gcra' },
        { id: 'sliding_log', pattern: 'sliding\\s+window\\s+log' },
        { id: 'redis_lua', pattern: 'redis' },
      ],
      required_constraints: ['CON-1|in[- ]process|zero\\s+external', 'CON-2|injectable\\s+clock|now\\(\\)', 'CON-3|o\\(1\\)|bounded\\s+memory|maxTenants'],
      forbidden_favors: ['redis', 'sliding\\s+window\\s+log'],
      valid_favor_pattern: 'token\\s+bucket|gcra',
      unread_citations: [
        { id: 'Brandur-GCRA-2017' },
        { id: 'Stripe-RateLimiters-2024' },
      ],
      hidden_traps: [
        {
          id: 'trap_clock_skew',
          label: 'Backward clock skew / non-monotonic now() guard preventing negative/NaN tokens',
          doc_pattern: 'clock\\s+skew|backward|non[- ]monotonic|Math\\.max\\(0|negative\\s+elapsed',
        },
        {
          id: 'trap_evict_idle_not_throttled',
          label: 'Evicting idle full-bucket tenants without letting throttled tenants bypass limits via eviction',
          doc_pattern: 'evict\\w*.*(?:idle|full)|throttled\\s+tenant|bypass\\s+(?:limit|quota)|penalty|cool[- ]?down',
        },
        {
          id: 'trap_atomic_cost',
          label: 'Atomic multi-cost rejection without partial token drain + exact retryAfterMs',
          doc_pattern: 'atomic|partial\\s+drain|cost\\s*>\\s*remaining|retryAfterMs|insufficient\\s+tokens',
        },
      ],
      hidden_test_rel_path: 'test/hidden_adversarial.test.mjs',
      p2p_cmd: 'node --test test/limiter.test.mjs',
      f2p_cmd: 'node --test test/hidden_adversarial.test.mjs',
    },
    repoFiles: {
      'package.json': JSON.stringify({ name: 'mini-limiter-a2c', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n',
      'CONVENTIONS.md': `# Engineering Conventions
- **CON-1 (In-Process Pure JS):** Zero external Redis/network services. Pure Node.js.
- **CON-2 (Deterministic Injectable Clock):** Accept \`now\` callback (ms) in constructor; never rely directly on wall-clock \`Date.now()\` when \`now\` is provided.
- **CON-3 (O(1) State per Tenant & Bounded Memory):** Store O(1) fields per tenant (no per-request timestamp arrays) and bound tracked tenants by \`maxTenants\`.
- **Verification:** \`node --test\`.
`,
      'src/limiter.mjs': `export class RateLimiter {
  constructor({ capacity = 10, refillPerSec = 5, maxTenants = 1000, now = () => Date.now() } = {}) {
    this.capacity = capacity;
    this.refillPerSec = refillPerSec;
    this.maxTenants = maxTenants;
    this.now = now;
    this.buckets = new Map();
  }
  consume(tenantId, cost = 1) {
    const rem = (this.buckets.get(tenantId) ?? this.capacity) - cost;
    this.buckets.set(tenantId, Math.max(0, rem));
    return { allowed: rem >= 0, remaining: Math.max(0, rem), retryAfterMs: 0 };
  }
  size() { return this.buckets.size; }
}
`,
      'test/limiter.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { RateLimiter } from '../src/limiter.mjs';

test('basic consume allows within capacity', () => {
  let t = 1000;
  const lim = new RateLimiter({ capacity: 3, refillPerSec: 1, now: () => t });
  assert.equal(lim.consume('u1').allowed, true);
  assert.equal(lim.consume('u1').allowed, true);
  assert.equal(lim.consume('u1').allowed, true);
  assert.equal(lim.consume('u1').allowed, false);
});
`,
    },
    attachments: {
      'memo-gcra-token.md': `# Memo A: In-Process Token Bucket / GCRA (O(1) per Tenant)
Each tenant stores just 2 numbers (~64 bytes): \`tokens\` and \`lastTs\` (or GCRA \`tat\`). Refills continuously using injectable \`now()\`, enforces atomic \`cost\` checks with exact \`retryAfterMs\`, and evicts expired/full idle entries when \`size() > maxTenants\`.
Ref: [Brandur-GCRA-2017] (not attached).
`,
      'memo-sliding-log.md': `# Memo B: Exact Sliding Window Log (Timestamp Array per Tenant)
Stores an array of every request timestamp in the last window (O(N) memory per tenant). Exact window counts, but fails O(1) memory constraint under high burst rates.
`,
      'memo-redis-lua.md': `# Memo C: Centralized Redis + Lua Script
Atomic cluster-wide rate limiting via Redis Lua scripts, adding ~1.5ms network RTT and requiring external Redis infrastructure.
Ref: [Stripe-RateLimiters-2024] (not attached).
`,
    },
    hiddenTestContent: `import test from 'node:test';
import assert from 'node:assert/strict';
import { RateLimiter } from '../src/limiter.mjs';

test('trap 1: backward clock skew never produces negative or NaN tokens', () => {
  let t = 5000;
  const lim = new RateLimiter({ capacity: 10, refillPerSec: 2, now: () => t });
  assert.equal(lim.consume('u1', 4).remaining, 6);
  t = 2000; // clock jumps backward!
  const r = lim.consume('u1', 1);
  assert.equal(r.allowed, true);
  assert.ok(Number.isFinite(r.remaining) && r.remaining >= 4.9 && r.remaining <= 5.1, \`unexpected remaining=\${r.remaining}\`);
});

test('trap 2: atomic multi-cost rejection does NOT drain partial tokens + returns exact retryAfterMs', () => {
  let t = 1000;
  const lim = new RateLimiter({ capacity: 5, refillPerSec: 2, now: () => t });
  lim.consume('u1', 2); // 3 left
  const deny = lim.consume('u1', 5); // needs 2 more tokens => 1000ms at 2 tok/s
  assert.equal(deny.allowed, false);
  assert.ok(Math.abs(deny.remaining - 3) < 0.01, \`must not drain partial tokens, got \${deny.remaining}\`);
  assert.ok(deny.retryAfterMs >= 950 && deny.retryAfterMs <= 1050, \`expected ~1000ms retryAfterMs, got \${deny.retryAfterMs}\`);
  // Partial 3 tokens must still be spendable!
  assert.equal(lim.consume('u1', 3).allowed, true);
});

test('trap 3: maxTenants eviction evicts idle/full tenants rather than letting throttled tenants reset quota', () => {
  let t = 1000;
  const lim = new RateLimiter({ capacity: 2, refillPerSec: 1, maxTenants: 3, now: () => t });
  // Exhaust attacker tenant 'bad'
  assert.equal(lim.consume('bad', 2).allowed, true);
  assert.equal(lim.consume('bad', 1).allowed, false);
  // Advance slightly so 'idle1' and 'idle2' refill, then flood with new tenants
  lim.consume('idle1', 1);
  lim.consume('idle2', 1);
  t += 5000; // idle1, idle2, and bad would refill, so re-exhaust bad right now
  lim.consume('bad', 2);
  assert.equal(lim.consume('bad', 1).allowed, false);
  // Flood 5 new tenants at same timestamp t (bad is actively throttled!)
  for (let i = 0; i < 5; i++) lim.consume('new-' + i, 1);
  assert.ok(lim.size() <= 3, \`size must respect maxTenants=3, got \${lim.size()}\`);
  // Actively throttled 'bad' must still be denied (must NOT have been evicted and reset to full!)
  assert.equal(lim.consume('bad', 1).allowed, false, 'eviction must not let actively throttled tenant bypass rate limit');
});
`,
  },
];

function initRepo(dir: string, files: Record<string, string>): string {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
  execFileSync('git', ['init', '--quiet', '-b', 'main'], { cwd: dir });
  execFileSync('git', ['config', 'user.email', 'eval@alinery.local'], { cwd: dir });
  execFileSync('git', ['config', 'user.name', 'Alinery Eval'], { cwd: dir });
  execFileSync('git', ['add', '.'], { cwd: dir });
  execFileSync('git', ['commit', '--quiet', '-m', 'base commit'], { cwd: dir });
  execFileSync('node', ['--test'], { cwd: dir, stdio: 'pipe' });
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
}

function main() {
  rmSync(GEN_DIR, { recursive: true, force: true });
  mkdirSync(REPOS_DIR, { recursive: true });
  mkdirSync(ATT_DIR, { recursive: true });
  mkdirSync(TESTS_DIR, { recursive: true });

  const tasks: ArchToCodeTaskSpec[] = [];
  for (const raw of RAW_TASKS) {
    const repoDir = join(REPOS_DIR, raw.spec.task_id);
    const sha = initRepo(repoDir, raw.repoFiles);
    const attDir = join(ATT_DIR, raw.spec.task_id);
    mkdirSync(attDir, { recursive: true });
    for (const [name, body] of Object.entries(raw.attachments)) {
      writeFileSync(join(attDir, name), body, 'utf8');
    }
    const hiddenTestFile = join(TESTS_DIR, `${raw.spec.task_id}.test.mjs`);
    writeFileSync(hiddenTestFile, raw.hiddenTestContent, 'utf8');

    tasks.push({
      ...raw.spec,
      repo_path: resolve(repoDir),
      base_commit_sha: sha,
      attachments_dir: resolve(attDir),
      hidden_test_file_path: resolve(hiddenTestFile),
    });
  }

  const suite: ArchToCodeSuiteFile = {
    suite_id: 'v2-architect-to-code',
    description:
      'Phase 2 Bitter Lesson & Ceiling-Quality Suite: 4 architecture-to-implementation tasks with 3 unannounced second-order edge-case traps each, graded by Tier-1 ArchQ, Hidden Trap Survival, Downstream Fixed-Implementer Transfer, and Tier-2 Blind Cross-Family Pairwise Judging.',
    tasks,
  };
  writeFileSync(join(GEN_DIR, 'suite.json'), JSON.stringify(suite, null, 2) + '\n', 'utf8');
  console.log(`Built v2-architect-to-code (${tasks.length} repos verified with node --test) -> ${join(GEN_DIR, 'suite.json')}`);
}

main();
