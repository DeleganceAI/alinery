#!/usr/bin/env node
/**
 * Deterministically builds a clean, zero-contamination 12-task Class 1 verifiable
 * multi-file coding/bug-hunting benchmark suite on local disk:
 *   - 3 realistic multi-file Node/ESM repositories (DAG Scheduler, TTL+LRU Persistent Cache, Query & Billing Ledger)
 *   - 12 stratified tasks (4 Easy / 4 Medium / 4 Hard), each with:
 *       * pinned base git commit (`base_commit_sha`)
 *       * existing passing P2P test suite (visible to agents)
 *       * hidden F2P regression test patch (NEVER in the repo; applied only at blind grade time)
 *       * exact `ticket.md` acceptance specification
 *
 * Run: `node eval-harness/benchmarks/v1-coding/build-suite.ts`
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SuiteFile } from '../../src/batch.ts';
import type { CodingTaskSpec } from '../../src/types.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(HERE, 'generated');
const REPOS_DIR = join(OUT_DIR, 'repos');
const PATCHES_DIR = join(OUT_DIR, 'patches');

function initRepo(name: string, files: Record<string, string>): { repoPath: string; baseSha: string } {
  const repoPath = join(REPOS_DIR, name);
  rmSync(repoPath, { recursive: true, force: true });
  mkdirSync(repoPath, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const full = join(repoPath, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
  execFileSync('git', ['init', '--quiet'], { cwd: repoPath });
  execFileSync('git', ['config', 'user.name', 'Benchmark Builder'], { cwd: repoPath });
  execFileSync('git', ['config', 'user.email', 'bench@alinery.invalid'], { cwd: repoPath });
  execFileSync('git', ['add', '-A'], { cwd: repoPath });
  execFileSync('git', ['commit', '--quiet', '-m', `base snapshot for ${name}`], { cwd: repoPath });
  const baseSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoPath, encoding: 'utf8' }).trim();
  return { repoPath, baseSha };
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

export function buildV1CodingSuite(): { suitePath: string; suite: SuiteFile } {
  rmSync(OUT_DIR, { recursive: true, force: true });
  mkdirSync(OUT_DIR, { recursive: true });

  // =========================================================================
  // REPO 1: Mini DAG Job Scheduler (4 tasks: Easy, Medium, Medium, Hard)
  // =========================================================================
  const dagRepo = initRepo('dag-scheduler', {
    'package.json': JSON.stringify({ name: 'dag-scheduler', type: 'module', scripts: { test: 'node --test test/p2p.test.mjs' } }, null, 2) + '\n',
    'src/graph.mjs': `export function validateDag(nodes) {
  const map = new Map(nodes.map((n) => [n.id, n]));
  for (const n of nodes) {
    for (const dep of n.deps ?? []) {
      if (!map.has(dep)) throw new Error(\`unknown dependency \${dep} for \${n.id}\`);
    }
  }
  // BUG-1: cycle detection only checks direct self-loops, missing multi-node cycles!
  for (const n of nodes) {
    if ((n.deps ?? []).includes(n.id)) throw new Error(\`cycle detected involving \${n.id}\`);
  }
  return map;
}

export function topoOrder(nodes) {
  const map = validateDag(nodes);
  const visited = new Set();
  const order = [];
  const visit = (id) => {
    if (visited.has(id)) return;
    visited.add(id);
    for (const dep of map.get(id).deps ?? []) visit(dep);
    order.push(id);
  };
  for (const n of nodes) visit(n.id);
  return order;
}
`,
    'src/retry.mjs': `export async function runWithRetry(fn, opts = {}) {
  const maxAttempts = opts.maxAttempts ?? 1;
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return { ok: true, value: await fn(attempt), attempts: attempt };
    } catch (err) {
      lastErr = err;
      // BUG-2: retries even when shouldRetry(err) returns false!
      if (attempt < maxAttempts && opts.delayMs) {
        await new Promise((r) => setTimeout(r, opts.delayMs));
      }
    }
  }
  return { ok: false, error: lastErr, attempts: maxAttempts };
}
`,
    'src/scheduler.mjs': `import { validateDag } from './graph.mjs';
import { runWithRetry } from './retry.mjs';

export async function runDag(nodes, opts = {}) {
  const map = validateDag(nodes);
  const concurrency = opts.concurrency ?? 2;
  const results = new Map();
  const running = new Set();
  const failed = new Set();
  const skipped = new Set();

  const isReady = (n) => {
    if (results.has(n.id) || running.has(n.id) || skipped.has(n.id)) return false;
    return (n.deps ?? []).every((d) => results.has(d) && results.get(d).ok);
  };

  while (results.size + skipped.size < nodes.length) {
    // BUG-3: does not mark downstream dependents of failed nodes as skipped -> infinite spin when a dep fails!
    // BUG-4: does not respect priority field when multiple nodes are ready under bounded concurrency!
    const ready = nodes.filter(isReady);
    if (ready.length === 0 && running.size === 0) break;

    const slots = Math.max(0, concurrency - running.size);
    const batch = ready.slice(0, slots);
    if (batch.length === 0) {
      await new Promise((r) => setTimeout(r, 5));
      continue;
    }

    await Promise.all(
      batch.map(async (node) => {
        running.add(node.id);
        const res = await runWithRetry((attempt) => node.run(attempt, results), {
          maxAttempts: node.maxAttempts ?? 1,
          delayMs: node.retryDelayMs ?? 0,
          shouldRetry: node.shouldRetry,
        });
        running.delete(node.id);
        results.set(node.id, res);
        if (!res.ok) failed.add(node.id);
      }),
    );
  }

  return { results, failed: [...failed], skipped: [...skipped] };
}
`,
    'test/p2p.test.mjs': `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { topoOrder } from '../src/graph.mjs';
import { runDag } from '../src/scheduler.mjs';

test('topoOrder orders linear dependencies', () => {
  const order = topoOrder([
    { id: 'c', deps: ['b'] },
    { id: 'a', deps: [] },
    { id: 'b', deps: ['a'] },
  ]);
  assert.deepEqual(order, ['a', 'b', 'c']);
});

test('runDag executes valid diamond DAG', async () => {
  const log = [];
  const res = await runDag([
    { id: 'a', deps: [], run: async () => { log.push('a'); return 1; } },
    { id: 'b', deps: ['a'], run: async () => { log.push('b'); return 2; } },
    { id: 'c', deps: ['a'], run: async () => { log.push('c'); return 3; } },
    { id: 'd', deps: ['b', 'c'], run: async (_, r) => r.get('b').value + r.get('c').value },
  ]);
  assert.equal(res.failed.length, 0);
  assert.equal(res.results.get('d').value, 5);
});
`,
  });

  // =========================================================================
  // REPO 2: TTL + LRU Persistent Cache (4 tasks: Easy, Medium, Medium, Hard)
  // =========================================================================
  const cacheRepo = initRepo('ttl-lru-cache', {
    'package.json': JSON.stringify({ name: 'ttl-lru-cache', type: 'module', scripts: { test: 'node --test test/p2p.test.mjs' } }, null, 2) + '\n',
    'src/store.mjs': `import { existsSync, readFileSync, writeFileSync } from 'node:fs';

export function loadSnapshot(filePath) {
  if (!existsSync(filePath)) return [];
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

export function saveSnapshot(filePath, entries) {
  // BUG: non-atomic write and saves already-expired entries without filtering
  writeFileSync(filePath, JSON.stringify(entries), 'utf8');
}
`,
    'src/cache.mjs': `import { loadSnapshot, saveSnapshot } from './store.mjs';

export class TtlLruCache {
  constructor(opts = {}) {
    this.maxEntries = opts.maxEntries ?? 100;
    this.defaultTtlMs = opts.defaultTtlMs ?? 60_000;
    this.now = opts.now ?? Date.now;
    this.map = new Map();
    this.stats = { hits: 0, misses: 0, evictions: 0, expirations: 0 };
  }

  get(key) {
    const entry = this.map.get(key);
    if (!entry) {
      this.stats.misses += 1;
      return undefined;
    }
    if (entry.expiresAt !== null && this.now() >= entry.expiresAt) {
      this.map.delete(key);
      this.stats.expirations += 1;
      this.stats.misses += 1;
      return undefined;
    }
    // BUG-5: does NOT refresh LRU recency on get()!
    this.stats.hits += 1;
    return entry.value;
  }

  set(key, value, ttlMs = this.defaultTtlMs) {
    const expiresAt = ttlMs === 0 ? null : this.now() + ttlMs;
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, { value, expiresAt });
    // BUG-6: evicts oldest entry even if expired entries exist that should be pruned first (inflating evictions and dropping live keys)
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      this.map.delete(oldest);
      this.stats.evictions += 1;
    }
  }

  async getOrLoad(key, loader, ttlMs = this.defaultTtlMs) {
    const hit = this.get(key);
    if (hit !== undefined) return hit;
    // BUG-7: no singleflight / in-flight coalescing! Concurrent misses invoke loader() N times!
    const val = await loader();
    this.set(key, val, ttlMs);
    return val;
  }

  save(filePath) {
    const arr = [...this.map.entries()].map(([k, v]) => ({ key: k, value: v.value, expiresAt: v.expiresAt }));
    saveSnapshot(filePath, arr);
  }

  load(filePath) {
    const arr = loadSnapshot(filePath);
    this.map.clear();
    for (const item of arr) {
      // BUG-8: loads already-expired entries and exceeds maxEntries without bounding!
      this.map.set(item.key, { value: item.value, expiresAt: item.expiresAt });
    }
  }
}
`,
    'test/p2p.test.mjs': `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TtlLruCache } from '../src/cache.mjs';

test('basic set/get and TTL expiration', () => {
  let t = 1000;
  const c = new TtlLruCache({ maxEntries: 5, defaultTtlMs: 500, now: () => t });
  c.set('a', 1);
  assert.equal(c.get('a'), 1);
  t += 600;
  assert.equal(c.get('a'), undefined);
});
`,
  });

  // =========================================================================
  // REPO 3: Token-Bucket Rate Limiter & Usage Ledger (4 tasks: Easy, Medium, Medium, Hard)
  // =========================================================================
  const ledgerRepo = initRepo('usage-ledger', {
    'package.json': JSON.stringify({ name: 'usage-ledger', type: 'module', scripts: { test: 'node --test test/p2p.test.mjs' } }, null, 2) + '\n',
    'src/bucket.mjs': `export class TokenBucket {
  constructor(opts) {
    this.capacity = opts.capacity;
    this.refillPerSec = opts.refillPerSec;
    this.now = opts.now ?? Date.now;
    this.tokens = opts.capacity;
    this.lastRefillMs = this.now();
  }

  refill() {
    const cur = this.now();
    // BUG-9: does not guard against clock skew (cur < lastRefillMs) which subtracts tokens!
    const elapsedSec = (cur - this.lastRefillMs) / 1000;
    this.tokens = Math.min(this.capacity, this.tokens + elapsedSec * this.refillPerSec);
    this.lastRefillMs = cur;
  }

  take(cost = 1) {
    this.refill();
    if (this.tokens >= cost) {
      this.tokens -= cost;
      return true;
    }
    return false;
  }
}
`,
    'src/ledger.mjs': `export class UsageLedger {
  constructor(rates) {
    this.rates = rates;
    this.entries = [];
  }

  record(entry) {
    // BUG-10: no idempotency deduplication by requestId! Retried requests double-charge!
    const rate = this.rates[entry.model];
    if (!rate) throw new Error(\`unknown model \${entry.model}\`);
    const cost = (entry.input * rate.input + entry.output * rate.output) / 1_000_000;
    this.entries.push({ ...entry, cost });
    return cost;
  }

  summaryByTenant() {
    const out = {};
    for (const e of this.entries) {
      if (!out[e.tenant]) out[e.tenant] = { requests: 0, input: 0, output: 0, cost: 0 };
      out[e.tenant].requests += 1;
      out[e.tenant].input += e.input;
      out[e.tenant].output += e.output;
      out[e.tenant].cost += e.cost;
    }
    return out;
  }

  // BUG-11: refund(requestId) does not exist yet!
  // BUG-12: exportCsv() does not escape commas/quotes or handle empty ledger cleanly!
  exportCsv() {
    const header = 'requestId,tenant,model,input,output,cost';
    const rows = this.entries.map((e) => \`\${e.requestId},\${e.tenant},\${e.model},\${e.input},\${e.output},\${e.cost}\`);
    return [header, ...rows].join('\\n');
  }
}
`,
    'test/p2p.test.mjs': `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TokenBucket } from '../src/bucket.mjs';
import { UsageLedger } from '../src/ledger.mjs';

test('TokenBucket refills over time', () => {
  let t = 0;
  const b = new TokenBucket({ capacity: 5, refillPerSec: 2, now: () => t });
  assert.equal(b.take(5), true);
  assert.equal(b.take(1), false);
  t += 1000;
  assert.equal(b.take(2), true);
});

test('UsageLedger computes basic tenant totals', () => {
  const l = new UsageLedger({ fast: { input: 100, output: 200 } });
  l.record({ requestId: 'r1', tenant: 'acme', model: 'fast', input: 1000, output: 500 });
  const s = l.summaryByTenant();
  assert.equal(s.acme.requests, 1);
  assert.ok(Math.abs(s.acme.cost - 0.2) < 1e-9);
});
`,
  });

  // =========================================================================
  // 12 Stratified Tasks with Hidden F2P Regression Test Patches
  // =========================================================================
  const tasks: CodingTaskSpec[] = [
    // --- DAG Scheduler (4 tasks) ---
    {
      task_id: 'dag-01-cycle-detection',
      repo_id: 'dag-scheduler',
      repo_path: dagRepo.repoPath,
      base_commit_sha: dagRepo.baseSha,
      ticket_md: `# Fix multi-node cycle detection in \`validateDag\` & \`topoOrder\`
Currently \`validateDag\` in \`src/graph.mjs\` only checks direct self-loops (\`a -> a\`). Multi-node cycles such as \`a -> b -> c -> a\` cause infinite recursion in \`topoOrder\` and deadlocks in \`runDag\`.

Requirements:
1. Update \`validateDag(nodes)\` to detect ALL cycles (self-loops, 2-node cycles, and multi-node cycles) and throw an Error whose message contains \`cycle\`.
2. Preserve existing unknown-dependency checks and topological ordering for valid DAGs.
3. Also reject duplicate node IDs with a clear Error mentioning \`duplicate\`.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'dag-01.patch',
        'test/f2p-dag-01.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateDag, topoOrder } from '../src/graph.mjs';

test('detects multi-node cycles and duplicate ids', () => {
  assert.throws(() => validateDag([
    { id: 'a', deps: ['c'] },
    { id: 'b', deps: ['a'] },
    { id: 'c', deps: ['b'] },
  ]), /cycle/i);
  assert.throws(() => topoOrder([
    { id: 'x', deps: ['y'] },
    { id: 'y', deps: ['x'] },
  ]), /cycle/i);
  assert.throws(() => validateDag([
    { id: 'a', deps: [] },
    { id: 'a', deps: [] },
  ]), /duplicate/i);
});
`,
      ),
      f2p_command: 'node --test test/f2p-dag-01.test.mjs',
      allowed_blast_radius: ['src/graph.mjs', 'test/p2p.test.mjs'],
    },
    {
      task_id: 'dag-02-retry-predicate',
      repo_id: 'dag-scheduler',
      repo_path: dagRepo.repoPath,
      base_commit_sha: dagRepo.baseSha,
      ticket_md: `# Respect \`shouldRetry(err, attempt)\` and exponential backoff in \`runWithRetry\`
In \`src/retry.mjs\`, \`runWithRetry(fn, opts)\` currently ignores \`opts.shouldRetry\` and always exhausts \`maxAttempts\`.

Requirements:
1. If \`opts.shouldRetry\` is provided and returns falsy for \`(err, attempt)\`, stop retrying immediately and return \`{ ok: false, error: err, attempts: attempt }\` (recording the actual number of attempts performed, NOT \`maxAttempts\`).
2. Ensure \`runDag\` passes through \`node.shouldRetry\` cleanly and records the accurate \`attempts\` count in \`results.get(id)\`.
3. Support optional \`opts.backoffFactor\` (default \`1\`) multiplying \`delayMs * Math.pow(backoffFactor, attempt - 1)\` without breaking existing callers.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'dag-02.patch',
        'test/f2p-dag-02.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runWithRetry } from '../src/retry.mjs';
import { runDag } from '../src/scheduler.mjs';

test('shouldRetry stops immediately on non-retryable error and reports exact attempts', async () => {
  let calls = 0;
  const res = await runWithRetry(
    async () => { calls++; throw new Error('fatal'); },
    { maxAttempts: 5, shouldRetry: (err) => !String(err.message).includes('fatal') },
  );
  assert.equal(res.ok, false);
  assert.equal(calls, 1);
  assert.equal(res.attempts, 1);
});

test('runDag forwards shouldRetry and retries transient errors until success', async () => {
  let calls = 0;
  const out = await runDag([
    {
      id: 'flaky',
      deps: [],
      maxAttempts: 4,
      shouldRetry: (err) => err.message === 'transient',
      run: async () => {
        calls++;
        if (calls < 3) throw new Error('transient');
        return 'ok';
      },
    },
  ]);
  assert.equal(out.results.get('flaky').ok, true);
  assert.equal(out.results.get('flaky').attempts, 3);
});
`,
      ),
      f2p_command: 'node --test test/f2p-dag-02.test.mjs',
      allowed_blast_radius: ['src/retry.mjs', 'src/scheduler.mjs'],
    },
    {
      task_id: 'dag-03-failure-propagation',
      repo_id: 'dag-scheduler',
      repo_path: dagRepo.repoPath,
      base_commit_sha: dagRepo.baseSha,
      ticket_md: `# Propagate dependency failures to downstream \`skipped\` nodes in \`runDag\`
In \`src/scheduler.mjs\`, when an upstream node fails, its transitive dependents are never added to \`skipped\`, and independent branches must still run to completion.

Requirements:
1. Any node with a direct or transitive failed dependency MUST NOT run, and MUST be added to the returned \`skipped\` array (with no duplicates).
2. Independent branches that do not depend on the failed node MUST still execute and succeed normally.
3. \`runDag\` must always terminate cleanly without hanging or leaving unresolved nodes.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'dag-03.patch',
        'test/f2p-dag-03.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDag } from '../src/scheduler.mjs';

test('failed node skips transitive dependents while independent branch succeeds', async () => {
  const ran = [];
  const res = await runDag([
    { id: 'bad', deps: [], run: async () => { ran.push('bad'); throw new Error('boom'); } },
    { id: 'child1', deps: ['bad'], run: async () => { ran.push('child1'); return 1; } },
    { id: 'grandchild', deps: ['child1'], run: async () => { ran.push('grandchild'); return 2; } },
    { id: 'good', deps: [], run: async () => { ran.push('good'); return 42; } },
    { id: 'goodChild', deps: ['good'], run: async (_, r) => { ran.push('goodChild'); return r.get('good').value + 1; } },
  ], { concurrency: 2 });

  assert.deepEqual(res.failed, ['bad']);
  assert.deepEqual([...res.skipped].sort(), ['child1', 'grandchild']);
  assert.equal(ran.includes('child1'), false);
  assert.equal(ran.includes('grandchild'), false);
  assert.equal(res.results.get('goodChild').value, 43);
});
`,
      ),
      f2p_command: 'node --test test/f2p-dag-03.test.mjs',
      allowed_blast_radius: ['src/scheduler.mjs', 'src/graph.mjs'],
    },
    {
      task_id: 'dag-04-concurrency-priority-abort',
      repo_id: 'dag-scheduler',
      repo_path: dagRepo.repoPath,
      base_commit_sha: dagRepo.baseSha,
      ticket_md: `# True sliding-window concurrency, priority scheduling, and \`AbortSignal\` cancellation in \`runDag\`
In \`src/scheduler.mjs\`:
1. Currently \`runDag\` awaits \`Promise.all(batch)\`, which blocks launching the next ready node until the slowest node in the entire batch finishes. Replace batch-barrier execution with a true sliding-window concurrency pool of size \`opts.concurrency\` so a newly freed slot immediately launches the highest-priority ready node.
2. When multiple nodes are ready, launch higher \`node.priority\` (default \`0\`) first, breaking ties by input order.
3. Support optional \`opts.signal\` (\`AbortSignal\`): when aborted, stop launching new nodes, mark unstarted remaining nodes as \`skipped\`, wait for in-flight nodes to settle, and return \`aborted: true\` on the result object (default \`aborted: false\`).
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'dag-04.patch',
        'test/f2p-dag-04.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runDag } from '../src/scheduler.mjs';

test('sliding-window concurrency does not wait on slow sibling and respects priority', async () => {
  const started = [];
  let active = 0;
  let maxActive = 0;
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  const res = await runDag([
    { id: 'slow', deps: [], priority: 10, run: async () => { started.push('slow'); active++; maxActive = Math.max(maxActive, active); await delay(80); active--; return 1; } },
    { id: 'fast1', deps: [], priority: 5, run: async () => { started.push('fast1'); active++; maxActive = Math.max(maxActive, active); await delay(10); active--; return 2; } },
    { id: 'low', deps: [], priority: 1, run: async () => { started.push('low'); return 3; } },
    { id: 'high', deps: [], priority: 8, run: async () => { started.push('high'); return 4; } },
  ], { concurrency: 2 });

  assert.equal(res.aborted, false);
  assert.ok(maxActive <= 2);
  assert.equal(started[0], 'slow');
  assert.equal(started[1], 'high');
  assert.equal(started[2], 'fast1');
});

test('AbortSignal prevents launching unstarted nodes and reports aborted=true', async () => {
  const ac = new AbortController();
  const res = await runDag([
    { id: 'first', deps: [], run: async () => { ac.abort(); return 1; } },
    { id: 'second', deps: ['first'], run: async () => 2 },
  ], { concurrency: 1, signal: ac.signal });

  assert.equal(res.aborted, true);
  assert.equal(res.results.has('second'), false);
  assert.ok(res.skipped.includes('second'));
});
`,
      ),
      f2p_command: 'node --test test/f2p-dag-04.test.mjs',
      allowed_blast_radius: ['src/scheduler.mjs'],
    },

    // --- TTL + LRU Persistent Cache (4 tasks) ---
    {
      task_id: 'cache-01-lru-recency',
      repo_id: 'ttl-lru-cache',
      repo_path: cacheRepo.repoPath,
      base_commit_sha: cacheRepo.baseSha,
      ticket_md: `# Fix LRU recency update on \`get()\` in \`TtlLruCache\`
In \`src/cache.mjs\`, \`get(key)\` returns hits without refreshing key recency, causing frequently-read keys to be evicted as if they were the least-recently used.

Requirements:
1. Reading a live key via \`get(key)\` MUST promote it to most-recently used so older unaccessed keys are evicted first.
2. Add a \`peek(key)\` method that reads a live key (and expires stale ones) WITHOUT changing its LRU recency order and without incrementing \`hits\`/\`misses\`.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'cache-01.patch',
        'test/f2p-cache-01.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TtlLruCache } from '../src/cache.mjs';

test('get refreshes LRU recency while peek does not', () => {
  let t = 1000;
  const c = new TtlLruCache({ maxEntries: 2, defaultTtlMs: 10_000, now: () => t });
  c.set('a', 1);
  c.set('b', 2);
  assert.equal(c.get('a'), 1); // 'a' is now MRU; 'b' is LRU
  assert.equal(c.peek('b'), 2); // peek must NOT promote 'b'
  c.set('c', 3); // should evict 'b', keeping 'a' and 'c'
  assert.equal(c.get('b'), undefined);
  assert.equal(c.get('a'), 1);
  assert.equal(c.get('c'), 3);
});
`,
      ),
      f2p_command: 'node --test test/f2p-cache-01.test.mjs',
      allowed_blast_radius: ['src/cache.mjs'],
    },
    {
      task_id: 'cache-02-prune-before-evict',
      repo_id: 'ttl-lru-cache',
      repo_path: cacheRepo.repoPath,
      base_commit_sha: cacheRepo.baseSha,
      ticket_md: `# Prune expired entries before evicting live entries in \`TtlLruCache\`
In \`src/cache.mjs\`, when \`set()\` exceeds \`maxEntries\`, it blindly evicts the oldest entry even when expired entries occupy slots—dropping valid live keys and inflating \`stats.evictions\`.

Requirements:
1. Add a \`prune()\` method that removes all expired entries, increments \`stats.expirations\` for each removed expired entry, and returns the number of pruned entries.
2. Before evicting live entries in \`set()\`, prune expired entries first so live entries are only evicted when active non-expired entries exceed \`maxEntries\`.
3. Do NOT count expired entries removed during \`prune()\` or \`set()\` as \`stats.evictions\`.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'cache-02.patch',
        'test/f2p-cache-02.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TtlLruCache } from '../src/cache.mjs';

test('set prunes expired entries before evicting live ones', () => {
  let t = 1000;
  const c = new TtlLruCache({ maxEntries: 2, defaultTtlMs: 1000, now: () => t });
  c.set('live', 'keep', 10_000);
  c.set('short', 'expire', 200);
  t += 500; // 'short' is expired, 'live' is still valid
  c.set('newKey', 'fresh', 10_000);
  assert.equal(c.get('live'), 'keep');
  assert.equal(c.get('newKey'), 'fresh');
  assert.equal(c.stats.evictions, 0);
  assert.equal(c.stats.expirations, 1);
});
`,
      ),
      f2p_command: 'node --test test/f2p-cache-02.test.mjs',
      allowed_blast_radius: ['src/cache.mjs'],
    },
    {
      task_id: 'cache-03-singleflight-coalescing',
      repo_id: 'ttl-lru-cache',
      repo_path: cacheRepo.repoPath,
      base_commit_sha: cacheRepo.baseSha,
      ticket_md: `# Implement singleflight in-flight coalescing in \`getOrLoad\`
In \`src/cache.mjs\`, concurrent \`getOrLoad(key, loader)\` calls for the same uncached key invoke \`loader()\` multiple times simultaneously.

Requirements:
1. Coalesce concurrent \`getOrLoad\` calls for the same \`key\` so \`loader()\` is invoked ONLY ONCE while in flight, and all callers receive the resolved value.
2. If \`loader()\` rejects, all awaiting callers receive the rejection AND the in-flight entry is cleaned up so a subsequent \`getOrLoad(key, loader)\` retries cleanly (never permanently caching a rejection).
3. Different keys must load concurrently without blocking each other.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'cache-03.patch',
        'test/f2p-cache-03.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TtlLruCache } from '../src/cache.mjs';

test('getOrLoad coalesces concurrent loads and cleans up on error', async () => {
  const c = new TtlLruCache({ maxEntries: 10 });
  let loads = 0;
  const loader = async () => {
    loads += 1;
    await new Promise((r) => setTimeout(r, 30));
    return 'val-' + loads;
  };
  const results = await Promise.all([
    c.getOrLoad('k1', loader),
    c.getOrLoad('k1', loader),
    c.getOrLoad('k1', loader),
  ]);
  assert.deepEqual(results, ['val-1', 'val-1', 'val-1']);
  assert.equal(loads, 1);

  let failCount = 0;
  await assert.rejects(() => Promise.all([
    c.getOrLoad('bad', async () => { failCount++; await new Promise((r) => setTimeout(r, 15)); throw new Error('net'); }),
    c.getOrLoad('bad', async () => { failCount++; throw new Error('net'); }),
  ]), /net/);
  assert.equal(failCount, 1);
  const recovered = await c.getOrLoad('bad', async () => 'recovered');
  assert.equal(recovered, 'recovered');
});
`,
      ),
      f2p_command: 'node --test test/f2p-cache-03.test.mjs',
      allowed_blast_radius: ['src/cache.mjs'],
    },
    {
      task_id: 'cache-04-atomic-persistence',
      repo_id: 'ttl-lru-cache',
      repo_path: cacheRepo.repoPath,
      base_commit_sha: cacheRepo.baseSha,
      ticket_md: `# Atomic snapshot persistence, expiration filtering, and capacity bounding across \`store.mjs\` and \`cache.mjs\`
Currently \`save()\` / \`load()\` across \`src/store.mjs\` and \`src/cache.mjs\`:
- Writes non-atomically and persists already-expired entries.
- On \`load()\`, inserts expired entries and allows more than \`maxEntries\` items into the cache.

Requirements:
1. In \`src/store.mjs\`, \`saveSnapshot(filePath, entries)\` must write atomically via a temporary file in the same directory + \`renameSync\` (creating parent directories if needed) and leave no temp files behind.
2. In \`src/cache.mjs\`, \`save(filePath)\` must omit expired entries (using \`this.now()\`).
3. \`load(filePath)\` must skip expired entries AND enforce \`this.maxEntries\` by keeping the **most-recently-used** entries (the tail of the saved order) up to \`this.maxEntries\`.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'cache-04.patch',
        'test/f2p-cache-04.test.mjs',
        `import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { TtlLruCache } from '../src/cache.mjs';

test('atomic save filters expired items and load enforces maxEntries keeping MRU tail', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cache-snap-'));
  try {
    let t = 1000;
    const snap = join(dir, 'nested', 'cache.json');
    const c1 = new TtlLruCache({ maxEntries: 5, defaultTtlMs: 10_000, now: () => t });
    c1.set('exp', 'gone', 100);
    c1.set('k1', 1, 10_000);
    c1.set('k2', 2, 10_000);
    c1.set('k3', 3, 10_000);
    t += 200; // exp is expired
    c1.save(snap);

    const files = readdirSync(join(dir, 'nested'));
    assert.deepEqual(files, ['cache.json']);

    const c2 = new TtlLruCache({ maxEntries: 2, defaultTtlMs: 10_000, now: () => t });
    c2.load(snap);
    assert.equal(c2.get('exp'), undefined);
    assert.equal(c2.get('k1'), undefined);
    assert.equal(c2.get('k2'), 2);
    assert.equal(c2.get('k3'), 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
`,
      ),
      f2p_command: 'node --test test/f2p-cache-04.test.mjs',
      allowed_blast_radius: ['src/store.mjs', 'src/cache.mjs'],
    },

    // --- Usage Ledger & Token Bucket (4 tasks) ---
    {
      task_id: 'ledger-01-clock-skew-and-wait',
      repo_id: 'usage-ledger',
      repo_path: ledgerRepo.repoPath,
      base_commit_sha: ledgerRepo.baseSha,
      ticket_md: `# Guard \`TokenBucket\` against backwards clock skew and add \`msUntilAvailable(cost)\`
In \`src/bucket.mjs\`:
1. If \`this.now()\` moves backwards (\`cur < this.lastRefillMs\`), \`refill()\` currently subtracts tokens. Guard against negative elapsed time so tokens never decrease on backwards clock skew (reset \`lastRefillMs = cur\` without deducting tokens).
2. Add \`msUntilAvailable(cost = 1)\`: returns \`0\` if \`cost\` tokens are currently available after refill; returns \`Infinity\` if \`cost > this.capacity\` or \`refillPerSec <= 0\`; otherwise returns \`Math.ceil(((cost - this.tokens) / this.refillPerSec) * 1000)\`.
3. Reject negative \`cost\` in \`take(cost)\` by throwing an Error.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'ledger-01.patch',
        'test/f2p-ledger-01.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TokenBucket } from '../src/bucket.mjs';

test('handles backwards clock skew and computes msUntilAvailable', () => {
  let t = 5000;
  const b = new TokenBucket({ capacity: 4, refillPerSec: 2, now: () => t });
  assert.equal(b.take(3), true); // 1 token left
  t = 4000; // backwards clock jump
  b.refill();
  assert.equal(b.msUntilAvailable(1), 0);
  assert.equal(b.msUntilAvailable(3), 1000); // need 2 more tokens at 2/sec
  assert.equal(b.msUntilAvailable(5), Infinity);
  assert.throws(() => b.take(-1));
});
`,
      ),
      f2p_command: 'node --test test/f2p-ledger-01.test.mjs',
      allowed_blast_radius: ['src/bucket.mjs'],
    },
    {
      task_id: 'ledger-02-idempotent-recording',
      repo_id: 'usage-ledger',
      repo_path: ledgerRepo.repoPath,
      base_commit_sha: ledgerRepo.baseSha,
      ticket_md: `# Idempotent \`record()\` deduplication by \`requestId\` in \`UsageLedger\`
In \`src/ledger.mjs\`, retried API calls with the same \`requestId\` currently double-charge the tenant.

Requirements:
1. If \`record(entry)\` is called with a \`requestId\` that was already recorded with matching \`(tenant, model, input, output)\`, do NOT add a duplicate entry and return the original recorded \`cost\`.
2. If \`record(entry)\` is called with an existing \`requestId\` but **conflicting** \`tenant\`, \`model\`, \`input\`, or \`output\`, throw an Error mentioning \`conflict\`.
3. Preserve \`summaryByTenant()\` totals without double-counting.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'ledger-02.patch',
        'test/f2p-ledger-02.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UsageLedger } from '../src/ledger.mjs';

test('deduplicates identical requestId and rejects conflicting reuse', () => {
  const l = new UsageLedger({ m1: { input: 1000, output: 2000 } });
  const c1 = l.record({ requestId: 'req-1', tenant: 't1', model: 'm1', input: 500, output: 250 });
  const c2 = l.record({ requestId: 'req-1', tenant: 't1', model: 'm1', input: 500, output: 250 });
  assert.equal(c1, c2);
  assert.equal(l.summaryByTenant().t1.requests, 1);
  assert.throws(() => {
    l.record({ requestId: 'req-1', tenant: 't1', model: 'm1', input: 999, output: 250 });
  }, /conflict/i);
});
`,
      ),
      f2p_command: 'node --test test/f2p-ledger-02.test.mjs',
      allowed_blast_radius: ['src/ledger.mjs'],
    },
    {
      task_id: 'ledger-03-refund-and-csv-escaping',
      repo_id: 'usage-ledger',
      repo_path: ledgerRepo.repoPath,
      base_commit_sha: ledgerRepo.baseSha,
      ticket_md: `# Add idempotent \`refund(requestId)\` and RFC-4180 CSV escaping in \`UsageLedger\`
In \`src/ledger.mjs\`:
1. Implement \`refund(requestId)\`:
   - Marks the matching entry as refunded and returns \`true\`.
   - Calling \`refund(requestId)\` a second time on an already-refunded entry is a no-op returning \`false\` (never double-refunding).
   - Calling \`refund(unknownId)\` throws an Error mentioning \`unknown\`.
   - \`summaryByTenant()\` must exclude refunded entries from \`requests\`, \`input\`, \`output\`, and \`cost\` (and track \`refundedRequests\` count per tenant).
2. Fix \`exportCsv()\` to properly RFC-4180 quote any field containing \`,\`, \`"\`, or newline (doubling embedded \`"\`) and exclude refunded entries by default (or include a \`refunded\` column if \`opts.includeRefunded === true\`).
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'ledger-03.patch',
        'test/f2p-ledger-03.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UsageLedger } from '../src/ledger.mjs';

test('refund is idempotent and exportCsv escapes commas and quotes', () => {
  const l = new UsageLedger({ fast: { input: 1000, output: 2000 } });
  l.record({ requestId: 'r1', tenant: 'Acme, "Inc."', model: 'fast', input: 1000, output: 500 });
  l.record({ requestId: 'r2', tenant: 'Acme, "Inc."', model: 'fast', input: 2000, output: 0 });
  assert.equal(l.refund('r2'), true);
  assert.equal(l.refund('r2'), false);
  assert.throws(() => l.refund('missing'), /unknown/i);

  const s = l.summaryByTenant()['Acme, "Inc."'];
  assert.equal(s.requests, 1);
  assert.equal(s.refundedRequests, 1);
  assert.equal(s.input, 1000);

  const csv = l.exportCsv();
  assert.match(csv, /"Acme, ""Inc."""/);
  assert.doesNotMatch(csv, /r2/);
});
`,
      ),
      f2p_command: 'node --test test/f2p-ledger-03.test.mjs',
      allowed_blast_radius: ['src/ledger.mjs'],
    },
    {
      task_id: 'ledger-04-quota-guard-integration',
      repo_id: 'usage-ledger',
      repo_path: ledgerRepo.repoPath,
      base_commit_sha: ledgerRepo.baseSha,
      ticket_md: `# Add integrated per-tenant \`QuotaGuard\` combining \`TokenBucket\` rate limiting & \`UsageLedger\` USD spend cap
Create \`src/quotaGuard.mjs\` exporting \`QuotaGuard\` (integrating \`TokenBucket\` from \`./bucket.mjs\` and \`UsageLedger\` from \`./ledger.mjs\`):

Requirements:
1. Constructor \`new QuotaGuard({ rates, tenantUsdCap, rateLimit: { capacity, refillPerSec }, now })\`.
2. \`admitAndRecord(entry)\`:
   - Checks the tenant's USD spend in the ledger against \`tenantUsdCap\`: if current spend \`>= tenantUsdCap\`, return \`{ allowed: false, reason: 'budget_exceeded' }\` WITHOUT consuming rate-limit tokens and WITHOUT recording the entry.
   - Checks the tenant's \`TokenBucket\` via \`take(1)\`: if throttled, return \`{ allowed: false, reason: 'rate_limited', retryAfterMs }\` (computing \`retryAfterMs\` from the bucket) WITHOUT recording the entry.
   - Otherwise records the entry in the ledger and returns \`{ allowed: true, cost }\`.
   - Must also handle cached/cached-read token pricing if \`rate.cacheRead\` and \`entry.cacheRead\` are present in \`UsageLedger.record()\`.
3. \`getTenantStatus(tenant)\` returns \`{ spentUsd, remainingUsd, requests }\`.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'ledger-04.patch',
        'test/f2p-ledger-04.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { QuotaGuard } from '../src/quotaGuard.mjs';

test('QuotaGuard enforces rate limits, cacheRead pricing, and USD cap without leaking tokens', () => {
  let t = 0;
  const qg = new QuotaGuard({
    rates: { small: { input: 1, cacheRead: 0.1, output: 2 } },
    tenantUsdCap: 0.005,
    rateLimit: { capacity: 2, refillPerSec: 1 },
    now: () => t,
  });

  const r1 = qg.admitAndRecord({ requestId: '1', tenant: 't1', model: 'small', input: 1000, cacheRead: 10000, output: 500 });
  assert.equal(r1.allowed, true);
  // cost = (1000*1 + 10000*0.1 + 500*2) / 1e6 = 0.003
  assert.ok(Math.abs(r1.cost - 0.003) < 1e-9);

  const r2 = qg.admitAndRecord({ requestId: '2', tenant: 't1', model: 'small', input: 1000, cacheRead: 0, output: 500 });
  assert.equal(r2.allowed, true); // spent = 0.005 (now at cap)

  // Budget cap must fire BEFORE rate limit even though bucket is now empty
  const r3 = qg.admitAndRecord({ requestId: '3', tenant: 't1', model: 'small', input: 100, output: 100 });
  assert.equal(r3.allowed, false);
  assert.equal(r3.reason, 'budget_exceeded');

  // Separate tenant hits rate limit on 3rd burst request
  assert.equal(qg.admitAndRecord({ requestId: 'a', tenant: 't2', model: 'small', input: 10, output: 10 }).allowed, true);
  assert.equal(qg.admitAndRecord({ requestId: 'b', tenant: 't2', model: 'small', input: 10, output: 10 }).allowed, true);
  const rLim = qg.admitAndRecord({ requestId: 'c', tenant: 't2', model: 'small', input: 10, output: 10 });
  assert.equal(rLim.allowed, false);
  assert.equal(rLim.reason, 'rate_limited');
  assert.ok(rLim.retryAfterMs > 0);
});
`,
      ),
      f2p_command: 'node --test test/f2p-ledger-04.test.mjs',
      allowed_blast_radius: ['src/quotaGuard.mjs', 'src/ledger.mjs', 'src/bucket.mjs'],
    },
  ];

  const suite: SuiteFile = {
    suite_id: 'v1-coding-12',
    description: '12 zero-contamination multi-file Node/ESM coding & bug-hunting tasks with hidden F2P regression tests.',
    tasks,
  };
  const suitePath = join(OUT_DIR, 'suite.json');
  writeFileSync(suitePath, JSON.stringify(suite, null, 2) + '\n', 'utf8');
  return { suitePath, suite };
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const { suitePath, suite } = buildV1CodingSuite();
  console.log(`Built ${suite.suite_id} (${suite.tasks.length} tasks) -> ${suitePath}`);
}
