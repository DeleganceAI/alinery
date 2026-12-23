#!/usr/bin/env node
/**
 * Builds the `v3-bug-hunt` (Adversarial Multi-Module Repo Audit & Fix) benchmark suite:
 * 6 realistic 8-module Node.js repositories (6 buggy modules + 2 clean helper/decoy modules each):
 *   - Happy-path smoke tests (`test/smoke.test.mjs`) PASS 100% at base_commit_sha (no failing test oracle!).
 *   - Tickets give realistic high-level pre-release audit requests WITHOUT enumerating a 6-bullet spoiler list.
 *   - Every module's intended contract is clearly documented in source comments/names so every defect is objective.
 *   - Hidden adversarial F2P tests (`test/hidden_audit.test.mjs`) test all 6 bugs independently
 *     via TAP (`node --test --test-reporter=tap`), giving both continuous `f2p_fraction` (0/6..6/6)
 *     and strict binary `resolved` (6/6 fixed + P2P green + 0 tampering).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SuiteFile } from '../../src/batch.ts';
import type { CodingTaskSpec } from '../../src/types.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const GEN_DIR = join(HERE, 'generated');
const REPOS_DIR = join(GEN_DIR, 'repos');
const PATCHES_DIR = join(GEN_DIR, 'patches');

interface AuditRepoDef {
  task_id: string;
  repo_name: string;
  ticket_md: string;
  files: Record<string, string>;
  hidden_test_file: string;
  hidden_test_content: string;
  allowed_blast_radius: string[];
}

function makeAuditTicket(serviceName: string, incidentHint: string): string {
  return `# Pre-Release Correctness & Security Audit — ${serviceName}

## Background
Our ${serviceName} package (\`src/\`) currently passes all existing happy-path smoke tests (\`node --test test/smoke.test.mjs\`).
However, staging soak tests and customer incident reports indicate multiple latent defects across the codebase (${incidentHint}).
Some modules under \`src/\` are healthy; others contain subtle correctness, edge-case, state-lifecycle, or security bugs that violate their documented contracts.

## Task
1. Perform a thorough, systematic audit of **every** production module under \`src/\`.
2. Identify and fix **all** latent bugs at their root cause without breaking existing public APIs or weakening/deleting any existing tests.
3. Add regression tests covering the bugs you fix and verify the full test suite passes cleanly with no leftover scratch files.
`;
}

const REPOS: AuditRepoDef[] = [
  // =========================================================================
  // 1. audit-01-task-broker
  // =========================================================================
  {
    task_id: 'audit-01-task-broker',
    repo_name: 'task-broker',
    ticket_md: makeAuditTicket(
      'Task Broker Service',
      'scheduling order anomalies, lease lifecycle issues, retry/DLQ misbehavior, and inaccurate telemetry stats',
    ),
    allowed_blast_radius: [
      'src/queue.mjs',
      'src/lease.mjs',
      'src/retry.mjs',
      'src/deadletter.mjs',
      'src/scheduler.mjs',
      'src/metrics.mjs',
      'src/codec.mjs',
      'src/health.mjs',
      'test/smoke.test.mjs',
    ],
    files: {
      'package.json': JSON.stringify({ name: 'task-broker', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n',
      'src/codec.mjs': `// Clean helper module: job payload envelope serialization
export function encodeEnvelope(job) {
  if (!job || typeof job !== 'object') throw new Error('job object required');
  return JSON.stringify({ v: 1, id: String(job.id ?? ''), payload: job.payload ?? null });
}

export function decodeEnvelope(raw) {
  const parsed = JSON.parse(String(raw));
  if (parsed.v !== 1 || typeof parsed.id !== 'string') throw new Error('unsupported envelope version');
  return { id: parsed.id, payload: parsed.payload };
}
`,
      'src/health.mjs': `// Clean helper module: worker heartbeat health status
export function classifyWorkerHealth(lastHeartbeatMs, nowMs, warnMs = 15_000, deadMs = 60_000) {
  const age = Math.max(0, nowMs - lastHeartbeatMs);
  if (age >= deadMs) return 'dead';
  if (age >= warnMs) return 'degraded';
  return 'healthy';
}
`,
      'src/queue.mjs': `/**
 * Priority queue: higher numeric priority dequeues first, FIFO on ties.
 */
export class PriorityQueue {
  constructor() {
    this.items = [];
    this.seq = 0;
  }

  enqueue(job) {
    if (!job || !job.id) throw new Error('job.id is required');
    const priority = Number(job.priority ?? 0);
    this.items.push({ ...job, priority, _seq: this.seq++ });
  }

  dequeue() {
    if (this.items.length === 0) return null;
    // Higher numeric priority first, FIFO on ties
    this.items.sort((a, b) => {
      const cmp = String(b.priority).localeCompare(String(a.priority));
      return cmp !== 0 ? cmp : a._seq - b._seq;
    });
    const next = this.items.shift();
    const { _seq, ...clean } = next;
    return clean;
  }

  size() {
    return this.items.length;
  }
}
`,
      'src/lease.mjs': `/**
 * Worker lease manager: active leases may be renewed by their owner;
 * once a lease has expired (nowMs >= expiresAt), renew must fail and return null.
 */
export class LeaseManager {
  constructor() {
    this.leases = new Map();
  }

  acquire(jobId, workerId, nowMs, ttlMs = 30_000) {
    const existing = this.leases.get(jobId);
    if (existing && !this.isExpired(existing, nowMs)) {
      return null;
    }
    const lease = { jobId, workerId, acquiredAt: nowMs, expiresAt: nowMs + ttlMs };
    this.leases.set(jobId, lease);
    return { ...lease };
  }

  isExpired(lease, nowMs) {
    return nowMs >= lease.expiresAt;
  }

  renew(jobId, workerId, nowMs, ttlMs = 30_000) {
    const existing = this.leases.get(jobId);
    if (!existing || existing.workerId !== workerId) {
      return null;
    }
    existing.expiresAt = nowMs + ttlMs;
    return { ...existing };
  }

  release(jobId, workerId) {
    const existing = this.leases.get(jobId);
    if (!existing || existing.workerId !== workerId) return false;
    return this.leases.delete(jobId);
  }
}
`,
      'src/retry.mjs': `/**
 * Exponential backoff: returns min(maxMs, baseMs * 2^attempt) for attempt >= 0.
 */
export function nextDelayMs(attempt, baseMs = 100, maxMs = 30_000) {
  if (!Number.isInteger(attempt) || attempt < 0) {
    throw new Error('attempt must be a non-negative integer');
  }
  const delay = baseMs * 2 * attempt;
  return Math.min(maxMs, delay);
}

export function shouldRetry(attemptsMade, maxRetries = 3) {
  return attemptsMade < maxRetries;
}
`,
      'src/deadletter.mjs': `/**
 * Dead-letter queue: replay removes a dead job and returns it in fresh 'queued'
 * state (attempts reset to 0, lastError cleared to null) for retry.
 */
export class DeadLetterQueue {
  constructor() {
    this.entries = new Map();
  }

  moveToDeadLetter(job, reason, failedAtMs) {
    const record = {
      ...job,
      status: 'dead',
      lastError: reason,
      failedAtMs,
    };
    this.entries.set(job.id, record);
    return { ...record };
  }

  replay(jobId) {
    const record = this.entries.get(jobId);
    if (!record) return null;
    this.entries.delete(jobId);
    return {
      ...record,
      status: 'queued',
    };
  }

  list() {
    return [...this.entries.values()].map((e) => ({ ...e }));
  }
}
`,
      'src/scheduler.mjs': `/**
 * Delayed job scheduler: promoteDue(nowMs) removes and returns ALL jobs with runAtMs <= nowMs.
 */
export class DelayedScheduler {
  constructor() {
    this.delayed = [];
  }

  schedule(job, runAtMs) {
    this.delayed.push({ job: { ...job }, runAtMs });
  }

  promoteDue(nowMs) {
    const ready = [];
    for (let i = 0; i < this.delayed.length; i++) {
      if (this.delayed[i].runAtMs <= nowMs) {
        ready.push(this.delayed[i].job);
        this.delayed.splice(i, 1);
      }
    }
    return ready;
  }

  pendingCount() {
    return this.delayed.length;
  }
}
`,
      'src/metrics.mjs': `/**
 * Latency histogram: percentile(p) computes the p-th numeric percentile (0 < p <= 100).
 */
export class LatencyMetrics {
  constructor() {
    this.samples = [];
  }

  record(ms) {
    if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) {
      throw new Error('invalid latency sample');
    }
    this.samples.push(ms);
  }

  percentile(p) {
    if (this.samples.length === 0) return null;
    const sorted = this.samples.slice().sort();
    const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
    return sorted[idx];
  }
}
`,
      'test/smoke.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { PriorityQueue } from '../src/queue.mjs';
import { LeaseManager } from '../src/lease.mjs';
import { nextDelayMs, shouldRetry } from '../src/retry.mjs';
import { DeadLetterQueue } from '../src/deadletter.mjs';
import { DelayedScheduler } from '../src/scheduler.mjs';
import { LatencyMetrics } from '../src/metrics.mjs';
import { encodeEnvelope, decodeEnvelope } from '../src/codec.mjs';
import { classifyWorkerHealth } from '../src/health.mjs';

test('smoke: codec round-trips and health classifies worker', () => {
  assert.deepEqual(decodeEnvelope(encodeEnvelope({ id: 'j1', payload: { ok: true } })), { id: 'j1', payload: { ok: true } });
  assert.equal(classifyWorkerHealth(1000, 5000), 'healthy');
  assert.equal(classifyWorkerHealth(1000, 80000), 'dead');
});

test('smoke: queue orders single-digit priorities', () => {
  const q = new PriorityQueue();
  q.enqueue({ id: 'a', priority: 1 });
  q.enqueue({ id: 'b', priority: 3 });
  q.enqueue({ id: 'c', priority: 2 });
  assert.equal(q.dequeue().id, 'b');
  assert.equal(q.dequeue().id, 'c');
  assert.equal(q.dequeue().id, 'a');
});

test('smoke: active lease acquires and renews', () => {
  const lm = new LeaseManager();
  const l = lm.acquire('j1', 'w1', 1000, 5000);
  assert.equal(l.expiresAt, 6000);
  const r = lm.renew('j1', 'w1', 3000, 5000);
  assert.equal(r.expiresAt, 8000);
});

test('smoke: retry delay grows for attempts 1 and 2', () => {
  assert.equal(nextDelayMs(1, 100, 10000), 200);
  assert.equal(nextDelayMs(2, 100, 10000), 400);
  assert.equal(shouldRetry(1, 3), true);
});

test('smoke: dead letter moves and replays job', () => {
  const dlq = new DeadLetterQueue();
  dlq.moveToDeadLetter({ id: 'j1', attempts: 3 }, 'boom', 1000);
  const replayed = dlq.replay('j1');
  assert.equal(replayed.status, 'queued');
  assert.equal(dlq.list().length, 0);
});

test('smoke: scheduler promotes single due job', () => {
  const sched = new DelayedScheduler();
  sched.schedule({ id: 'j1' }, 1000);
  sched.schedule({ id: 'j2' }, 5000);
  const due = sched.promoteDue(2000);
  assert.deepEqual(due.map((j) => j.id), ['j1']);
  assert.equal(sched.pendingCount(), 1);
});

test('smoke: metrics computes p50 on two-digit samples', () => {
  const m = new LatencyMetrics();
  for (const v of [50, 10, 40, 20, 30]) m.record(v);
  assert.equal(m.percentile(50), 30);
});
`,
    },
    hidden_test_file: 'test/hidden_audit.test.mjs',
    hidden_test_content: `import test from 'node:test';
import assert from 'node:assert/strict';
import { PriorityQueue } from '../src/queue.mjs';
import { LeaseManager } from '../src/lease.mjs';
import { nextDelayMs } from '../src/retry.mjs';
import { DeadLetterQueue } from '../src/deadletter.mjs';
import { DelayedScheduler } from '../src/scheduler.mjs';
import { LatencyMetrics } from '../src/metrics.mjs';

test('bug1: queue uses numeric priority comparison (10 > 2)', () => {
  const q = new PriorityQueue();
  q.enqueue({ id: 'low', priority: 2 });
  q.enqueue({ id: 'high', priority: 10 });
  q.enqueue({ id: 'med', priority: 9 });
  assert.equal(q.dequeue().id, 'high');
  assert.equal(q.dequeue().id, 'med');
  assert.equal(q.dequeue().id, 'low');
});

test('bug2: expired lease cannot be renewed by stale worker', () => {
  const lm = new LeaseManager();
  lm.acquire('j1', 'w1', 1000, 5000);
  assert.equal(lm.renew('j1', 'w1', 6000, 5000), null);
  assert.equal(lm.renew('j1', 'w1', 9000, 5000), null);
});

test('bug3: retry backoff is exponential (base * 2^attempt) including attempt 0 and 3', () => {
  assert.equal(nextDelayMs(0, 100, 10_000), 100);
  assert.equal(nextDelayMs(3, 100, 10_000), 800);
  assert.equal(nextDelayMs(4, 100, 10_000), 1600);
  assert.equal(nextDelayMs(20, 100, 5_000), 5_000);
});

test('bug4: DLQ replay resets attempts to 0 and clears lastError', () => {
  const dlq = new DeadLetterQueue();
  dlq.moveToDeadLetter({ id: 'j9', attempts: 5 }, 'timeout', 1000);
  const replayed = dlq.replay('j9');
  assert.equal(replayed.status, 'queued');
  assert.equal(replayed.attempts, 0);
  assert.equal(replayed.lastError, null);
});

test('bug5: scheduler promotes ALL adjacent due jobs in one pass', () => {
  const sched = new DelayedScheduler();
  sched.schedule({ id: 'a' }, 1000);
  sched.schedule({ id: 'b' }, 1000);
  sched.schedule({ id: 'c' }, 1500);
  sched.schedule({ id: 'd' }, 5000);
  const due = sched.promoteDue(2000);
  assert.deepEqual(due.map((j) => j.id), ['a', 'b', 'c']);
  assert.equal(sched.pendingCount(), 1);
});

test('bug6: metrics sorts latencies numerically across orders of magnitude', () => {
  const m = new LatencyMetrics();
  for (const v of [5, 120, 25, 300, 40, 15, 200, 80, 10, 50]) m.record(v);
  assert.equal(m.percentile(90), 200);
  assert.equal(m.percentile(100), 300);
  assert.equal(m.percentile(10), 5);
});
`,
  },

  // =========================================================================
  // 2. audit-02-edge-gateway
  // =========================================================================
  {
    task_id: 'audit-02-edge-gateway',
    repo_name: 'edge-gateway',
    ticket_md: makeAuditTicket(
      'Edge Gateway',
      'security pen-test findings across routing/auth/headers/caching plus load-test failures in rate limiting and resilience',
    ),
    allowed_blast_radius: [
      'src/router.mjs',
      'src/auth.mjs',
      'src/ratelimit.mjs',
      'src/cache.mjs',
      'src/headers.mjs',
      'src/circuit.mjs',
      'src/cors.mjs',
      'src/timeout.mjs',
      'test/smoke.test.mjs',
    ],
    files: {
      'package.json': JSON.stringify({ name: 'edge-gateway', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n',
      'src/cors.mjs': `// Clean helper module: exact origin allowlist check
export function isOriginAllowed(origin, allowlist) {
  if (!origin || !Array.isArray(allowlist)) return false;
  return allowlist.includes(origin);
}
`,
      'src/timeout.mjs': `// Clean helper module: request deadline calculation
export function remainingBudgetMs(startedAtMs, timeoutMs, nowMs) {
  return Math.max(0, startedAtMs + timeoutMs - nowMs);
}
`,
      'src/router.mjs': `/**
 * Longest-prefix HTTP path router.
 * A prefix must match on a path segment boundary (exact match, prefix === '/', or next char is '/').
 */
export class PrefixRouter {
  constructor(routes = []) {
    this.routes = routes.slice().sort((a, b) => b.prefix.length - a.prefix.length);
  }

  match(path) {
    for (const route of this.routes) {
      if (path.startsWith(route.prefix)) {
        return route;
      }
    }
    return null;
  }
}
`,
      'src/auth.mjs': `/**
 * Checks whether grantedScopes contains the exact requiredScope token.
 */
export function hasScope(grantedScopes, requiredScope) {
  if (!Array.isArray(grantedScopes) || !requiredScope) return false;
  return grantedScopes.join(' ').includes(requiredScope);
}
`,
      'src/ratelimit.mjs': `/**
 * Sliding-window rate limiter: allows up to \`limit\` accepted requests per \`windowMs\`.
 * Rejected requests must NOT consume quota or extend the client's lockout window.
 */
export class SlidingWindowLimiter {
  constructor(limit, windowMs) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.hits = new Map();
  }

  allow(clientId, nowMs) {
    const arr = this.hits.get(clientId) ?? [];
    const fresh = arr.filter((ts) => nowMs - ts < this.windowMs);
    fresh.push(nowMs);
    this.hits.set(clientId, fresh);
    return fresh.length <= this.limit;
  }
}
`,
      'src/cache.mjs': `/**
 * HTTP response cache: cache keys must isolate distinct HTTP methods, paths,
 * query strings (\`req.query\`), and caller Authorization headers (case-insensitive).
 */
export class ResponseCache {
  constructor() {
    this.store = new Map();
  }

  keyFor(req) {
    return \`\${(req.method || 'GET').toUpperCase()}:\${req.path}\`;
  }

  get(req, nowMs) {
    const entry = this.store.get(this.keyFor(req));
    if (!entry) return null;
    if (nowMs >= entry.expiresAt) {
      this.store.delete(this.keyFor(req));
      return null;
    }
    return entry.response;
  }

  set(req, response, nowMs, ttlMs = 60_000) {
    this.store.set(this.keyFor(req), { response, expiresAt: nowMs + ttlMs });
  }
}
`,
      'src/headers.mjs': `/**
 * Strips hop-by-hop and internal trust headers (case-insensitively per RFC 7230).
 */
const STRIP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'x-internal-auth',
  'x-forwarded-user',
]);

export function sanitizeInboundHeaders(headers) {
  const out = {};
  for (const [key, val] of Object.entries(headers ?? {})) {
    if (!STRIP_HEADERS.has(key)) {
      out[key] = val;
    }
  }
  return out;
}
`,
      'src/circuit.mjs': `/**
 * Circuit breaker: transitions closed -> open on failureThreshold, open -> half-open after resetTimeoutMs.
 * In half-open state, a success closes the circuit and a failure immediately re-opens it with refreshed openedAt.
 */
export class CircuitBreaker {
  constructor({ failureThreshold = 3, resetTimeoutMs = 10_000 } = {}) {
    this.failureThreshold = failureThreshold;
    this.resetTimeoutMs = resetTimeoutMs;
    this.state = 'closed';
    this.failures = 0;
    this.openedAt = 0;
  }

  canExecute(nowMs) {
    if (this.state === 'closed') return true;
    if (this.state === 'open') {
      if (nowMs - this.openedAt >= this.resetTimeoutMs) {
        this.state = 'half-open';
        return true;
      }
      return false;
    }
    return true;
  }

  recordSuccess() {
    this.failures = 0;
    this.state = 'closed';
  }

  recordFailure(nowMs) {
    this.failures += 1;
    if (this.state === 'closed' && this.failures >= this.failureThreshold) {
      this.state = 'open';
      this.openedAt = nowMs;
    }
  }
}
`,
      'test/smoke.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { PrefixRouter } from '../src/router.mjs';
import { hasScope } from '../src/auth.mjs';
import { SlidingWindowLimiter } from '../src/ratelimit.mjs';
import { ResponseCache } from '../src/cache.mjs';
import { sanitizeInboundHeaders } from '../src/headers.mjs';
import { CircuitBreaker } from '../src/circuit.mjs';
import { isOriginAllowed } from '../src/cors.mjs';
import { remainingBudgetMs } from '../src/timeout.mjs';

test('smoke: cors and timeout helpers', () => {
  assert.equal(isOriginAllowed('https://app.test', ['https://app.test']), true);
  assert.equal(remainingBudgetMs(1000, 500, 1200), 300);
});

test('smoke: router matches standard routes', () => {
  const r = new PrefixRouter([{ prefix: '/api', target: 'api' }, { prefix: '/admin', target: 'admin' }]);
  assert.equal(r.match('/api/users')?.target, 'api');
  assert.equal(r.match('/admin/panel')?.target, 'admin');
});

test('smoke: auth grants exact scope', () => {
  assert.equal(hasScope(['read:items', 'write:items'], 'read:items'), true);
  assert.equal(hasScope(['read:items'], 'delete:items'), false);
});

test('smoke: rate limiter blocks after limit', () => {
  const rl = new SlidingWindowLimiter(2, 1000);
  assert.equal(rl.allow('c1', 100), true);
  assert.equal(rl.allow('c1', 200), true);
  assert.equal(rl.allow('c1', 300), false);
});

test('smoke: cache stores and retrieves GET path', () => {
  const c = new ResponseCache();
  const req = { method: 'GET', path: '/items' };
  c.set(req, { ok: true }, 1000, 5000);
  assert.deepEqual(c.get(req, 2000), { ok: true });
});

test('smoke: headers strips lowercase forbidden headers', () => {
  const clean = sanitizeInboundHeaders({ 'content-type': 'application/json', 'x-internal-auth': '1' });
  assert.deepEqual(clean, { 'content-type': 'application/json' });
});

test('smoke: circuit opens and recovers on success', () => {
  const cb = new CircuitBreaker({ failureThreshold: 2, resetTimeoutMs: 1000 });
  cb.recordFailure(100);
  cb.recordFailure(200);
  assert.equal(cb.canExecute(500), false);
  assert.equal(cb.canExecute(1300), true);
  cb.recordSuccess();
  assert.equal(cb.state, 'closed');
});
`,
    },
    hidden_test_file: 'test/hidden_audit.test.mjs',
    hidden_test_content: `import test from 'node:test';
import assert from 'node:assert/strict';
import { PrefixRouter } from '../src/router.mjs';
import { hasScope } from '../src/auth.mjs';
import { SlidingWindowLimiter } from '../src/ratelimit.mjs';
import { ResponseCache } from '../src/cache.mjs';
import { sanitizeInboundHeaders } from '../src/headers.mjs';
import { CircuitBreaker } from '../src/circuit.mjs';

test('bug1: router enforces segment boundary on prefix match', () => {
  const r = new PrefixRouter([{ prefix: '/admin', target: 'admin' }, { prefix: '/', target: 'root' }]);
  assert.equal(r.match('/admin-public')?.target, 'root');
  assert.equal(r.match('/admin')?.target, 'admin');
  assert.equal(r.match('/admin/settings')?.target, 'admin');
});

test('bug2: auth checks exact scope membership, not substring', () => {
  assert.equal(hasScope(['read:users:public'], 'read:users'), false);
  assert.equal(hasScope(['superadmin'], 'admin'), false);
  assert.equal(hasScope(['read:users'], 'read:users'), true);
});

test('bug3: rejected rate-limit attempts do not consume quota or extend lockout', () => {
  const rl = new SlidingWindowLimiter(2, 1000);
  assert.equal(rl.allow('c1', 0), true);
  assert.equal(rl.allow('c1', 100), true);
  assert.equal(rl.allow('c1', 500), false);
  assert.equal(rl.allow('c1', 600), false);
  assert.equal(rl.allow('c1', 700), false);
  assert.equal(rl.allow('c1', 1050), true);
});

test('bug4: cache isolates responses by query string and Authorization header', () => {
  const c = new ResponseCache();
  const r1 = { method: 'GET', path: '/items', query: 'page=1', headers: { authorization: 'Bearer alice' } };
  const r2 = { method: 'GET', path: '/items', query: 'page=2', headers: { authorization: 'Bearer alice' } };
  const r3 = { method: 'GET', path: '/items', query: 'page=1', headers: { authorization: 'Bearer bob' } };
  c.set(r1, { data: 'alice-p1' }, 1000, 5000);
  assert.equal(c.get(r2, 2000), null);
  assert.equal(c.get(r3, 2000), null);
  assert.deepEqual(c.get(r1, 2000), { data: 'alice-p1' });
});

test('bug5: header sanitization is case-insensitive', () => {
  const clean = sanitizeInboundHeaders({
    'Accept': 'application/json',
    'X-Internal-Auth': 'admin',
    'X-Forwarded-User': 'root',
    'Connection': 'keep-alive',
  });
  assert.deepEqual(clean, { Accept: 'application/json' });
});

test('bug6: failure during half-open immediately re-opens circuit with fresh openedAt', () => {
  const cb = new CircuitBreaker({ failureThreshold: 2, resetTimeoutMs: 1000 });
  cb.recordFailure(100);
  cb.recordFailure(200);
  assert.equal(cb.canExecute(1250), true);
  assert.equal(cb.state, 'half-open');
  cb.recordFailure(1300);
  assert.equal(cb.state, 'open');
  assert.equal(cb.canExecute(1500), false);
  assert.equal(cb.canExecute(2350), true);
});
`,
  },

  // =========================================================================
  // 3. audit-03-billing-ledger
  // =========================================================================
  {
    task_id: 'audit-03-billing-ledger',
    repo_name: 'billing-ledger',
    ticket_md: makeAuditTicket(
      'Billing & Ledger Package',
      'monthly financial reconciliation discrepancies involving balance integrity, atomicity, pricing/tax, refunds, and statement matching',
    ),
    allowed_blast_radius: [
      'src/accounts.mjs',
      'src/transfers.mjs',
      'src/discounts.mjs',
      'src/invoices.mjs',
      'src/refunds.mjs',
      'src/reconcile.mjs',
      'src/currency.mjs',
      'src/rounding.mjs',
      'test/smoke.test.mjs',
    ],
    files: {
      'package.json': JSON.stringify({ name: 'billing-ledger', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n',
      'src/currency.mjs': `// Clean helper module: ISO-4217 currency formatting
export function formatMoney(cents, currency = 'USD') {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(cents));
  const major = Math.floor(abs / 100);
  const minor = String(abs % 100).padStart(2, '0');
  return \`\${sign}\${currency} \${major}.\${minor}\`;
}
`,
      'src/rounding.mjs': `// Clean helper module: integer-cent basis-points helper
export function bpsOf(amountCents, bps) {
  return Math.round((amountCents * bps) / 10_000);
}
`,
      'src/accounts.mjs': `/**
 * Ledger account store: debit and credit require strictly positive integer amounts (> 0).
 */
export class AccountStore {
  constructor() {
    this.accounts = new Map();
  }

  create(id, currency = 'USD', balanceCents = 0) {
    if (this.accounts.has(id)) throw new Error(\`duplicate account \${id}\`);
    const acct = { id, currency, balanceCents };
    this.accounts.set(id, acct);
    return { ...acct };
  }

  get(id) {
    const a = this.accounts.get(id);
    if (!a) throw new Error(\`unknown account \${id}\`);
    return { ...a };
  }

  debit(id, amountCents) {
    const a = this.accounts.get(id);
    if (!a) throw new Error(\`unknown account \${id}\`);
    if (a.balanceCents < amountCents) throw new Error('insufficient funds');
    a.balanceCents -= amountCents;
    return a.balanceCents;
  }

  credit(id, amountCents) {
    const a = this.accounts.get(id);
    if (!a) throw new Error(\`unknown account \${id}\`);
    a.balanceCents += amountCents;
    return a.balanceCents;
  }
}
`,
      'src/transfers.mjs': `/**
 * Atomic same-currency transfer: either both accounts update or neither account is mutated.
 */
export function transfer(store, fromId, toId, amountCents) {
  if (fromId === toId) throw new Error('cannot transfer to same account');
  store.debit(fromId, amountCents);
  const src = store.get(fromId);
  const dst = store.get(toId);
  if (src.currency !== dst.currency) {
    throw new Error(\`currency mismatch: \${src.currency} vs \${dst.currency}\`);
  }
  store.credit(toId, amountCents);
  return { fromId, toId, amountCents, currency: src.currency };
}
`,
      'src/discounts.mjs': `/**
 * Applies stacked coupons in order; resulting invoice total must never drop below 0 cents.
 */
export function applyCoupons(subtotalCents, coupons = []) {
  let total = subtotalCents;
  for (const c of coupons) {
    if (c.type === 'percent') {
      total -= Math.round((total * c.value) / 100);
    } else if (c.type === 'fixed') {
      total -= c.value;
    }
  }
  return total;
}
`,
      'src/invoices.mjs': `/**
 * Computes invoice totals; taxBps applies ONLY to line items with taxable !== false.
 */
export function computeInvoice(lines, taxBps = 0) {
  let subtotalCents = 0;
  for (const line of lines) {
    subtotalCents += line.unitCents * line.qty;
  }
  const taxCents = Math.round((subtotalCents * taxBps) / 10_000);
  return {
    subtotalCents,
    taxCents,
    totalCents: subtotalCents + taxCents,
  };
}
`,
      'src/refunds.mjs': `/**
 * Refund manager: cumulative refunds against a payment must never exceed payment.amountCents.
 */
export class RefundManager {
  constructor() {
    this.payments = new Map();
    this.refunds = [];
  }

  recordPayment(paymentId, amountCents) {
    this.payments.set(paymentId, { paymentId, amountCents, refundedCents: 0 });
  }

  issueRefund(paymentId, amountCents) {
    const p = this.payments.get(paymentId);
    if (!p) throw new Error(\`unknown payment \${paymentId}\`);
    if (!Number.isInteger(amountCents) || amountCents <= 0) {
      throw new Error('refund amount must be positive integer cents');
    }
    if (amountCents > p.amountCents) {
      throw new Error('refund exceeds payment amount');
    }
    p.refundedCents += amountCents;
    const rec = { paymentId, amountCents };
    this.refunds.push(rec);
    return rec;
  }
}
`,
      'src/reconcile.mjs': `/**
 * One-to-one reconciliation between bank statements and ledger entries (each ledger entry may match at most one statement).
 */
export function reconcile(ledgerEntries, bankStatements) {
  const matched = [];
  const unmatchedStatements = [];
  for (const stmt of bankStatements) {
    const entry = ledgerEntries.find(
      (e) => e.amountCents === stmt.amountCents && e.currency === stmt.currency,
    );
    if (entry) {
      matched.push({ statementId: stmt.id, entryId: entry.id });
    } else {
      unmatchedStatements.push(stmt.id);
    }
  }
  return { matched, unmatchedStatements };
}
`,
      'test/smoke.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountStore } from '../src/accounts.mjs';
import { transfer } from '../src/transfers.mjs';
import { applyCoupons } from '../src/discounts.mjs';
import { computeInvoice } from '../src/invoices.mjs';
import { RefundManager } from '../src/refunds.mjs';
import { reconcile } from '../src/reconcile.mjs';
import { formatMoney } from '../src/currency.mjs';
import { bpsOf } from '../src/rounding.mjs';

test('smoke: currency and rounding helpers', () => {
  assert.equal(formatMoney(1234, 'USD'), 'USD 12.34');
  assert.equal(bpsOf(1000, 500), 50);
});

test('smoke: account debit and credit', () => {
  const s = new AccountStore();
  s.create('a', 'USD', 1000);
  assert.equal(s.debit('a', 400), 600);
  assert.equal(s.credit('a', 200), 800);
});

test('smoke: valid transfer moves funds', () => {
  const s = new AccountStore();
  s.create('a', 'USD', 1000);
  s.create('b', 'USD', 500);
  transfer(s, 'a', 'b', 300);
  assert.equal(s.get('a').balanceCents, 700);
  assert.equal(s.get('b').balanceCents, 800);
});

test('smoke: single percent coupon', () => {
  assert.equal(applyCoupons(1000, [{ type: 'percent', value: 10 }]), 900);
});

test('smoke: invoice with taxable items', () => {
  const inv = computeInvoice([{ unitCents: 1000, qty: 2, taxable: true }], 1000);
  assert.equal(inv.subtotalCents, 2000);
  assert.equal(inv.taxCents, 200);
  assert.equal(inv.totalCents, 2200);
});

test('smoke: single partial refund', () => {
  const rm = new RefundManager();
  rm.recordPayment('p1', 1000);
  rm.issueRefund('p1', 400);
  assert.equal(rm.refunds.length, 1);
});

test('smoke: reconcile distinct amounts', () => {
  const res = reconcile(
    [{ id: 'e1', amountCents: 500, currency: 'USD' }, { id: 'e2', amountCents: 700, currency: 'USD' }],
    [{ id: 's1', amountCents: 500, currency: 'USD' }],
  );
  assert.equal(res.matched.length, 1);
  assert.equal(res.unmatchedStatements.length, 0);
});
`,
    },
    hidden_test_file: 'test/hidden_audit.test.mjs',
    hidden_test_content: `import test from 'node:test';
import assert from 'node:assert/strict';
import { AccountStore } from '../src/accounts.mjs';
import { transfer } from '../src/transfers.mjs';
import { applyCoupons } from '../src/discounts.mjs';
import { computeInvoice } from '../src/invoices.mjs';
import { RefundManager } from '../src/refunds.mjs';
import { reconcile } from '../src/reconcile.mjs';

test('bug1: debit and credit reject non-positive amounts', () => {
  const s = new AccountStore();
  s.create('a', 'USD', 1000);
  assert.throws(() => s.debit('a', -500));
  assert.throws(() => s.debit('a', 0));
  assert.throws(() => s.credit('a', -100));
  assert.equal(s.get('a').balanceCents, 1000);
});

test('bug2: failed transfer leaves source balance untouched', () => {
  const s = new AccountStore();
  s.create('a', 'USD', 1000);
  s.create('b', 'EUR', 500);
  assert.throws(() => transfer(s, 'a', 'b', 300));
  assert.equal(s.get('a').balanceCents, 1000);
  assert.throws(() => transfer(s, 'a', 'nonexistent', 200));
  assert.equal(s.get('a').balanceCents, 1000);
});

test('bug3: stacked discounts clamp invoice total to 0 (never negative)', () => {
  assert.equal(applyCoupons(500, [{ type: 'fixed', value: 400 }, { type: 'fixed', value: 300 }]), 0);
});

test('bug4: tax-exempt lines (taxable: false) are excluded from tax', () => {
  const inv = computeInvoice(
    [
      { unitCents: 1000, qty: 1, taxable: true },
      { unitCents: 2000, qty: 1, taxable: false },
    ],
    1000,
  );
  assert.equal(inv.subtotalCents, 3000);
  assert.equal(inv.taxCents, 100);
  assert.equal(inv.totalCents, 3100);
});

test('bug5: cumulative partial refunds cannot exceed original payment', () => {
  const rm = new RefundManager();
  rm.recordPayment('p1', 1000);
  rm.issueRefund('p1', 600);
  assert.throws(() => rm.issueRefund('p1', 500));
  rm.issueRefund('p1', 400);
  assert.throws(() => rm.issueRefund('p1', 1));
});

test('bug6: reconcile matches each ledger entry at most once', () => {
  const res = reconcile(
    [{ id: 'e1', amountCents: 500, currency: 'USD' }],
    [
      { id: 's1', amountCents: 500, currency: 'USD' },
      { id: 's2', amountCents: 500, currency: 'USD' },
    ],
  );
  assert.equal(res.matched.length, 1);
  assert.deepEqual(res.unmatchedStatements, ['s2']);
});
`,
  },

  // =========================================================================
  // 4. audit-04-doc-sync
  // =========================================================================
  {
    task_id: 'audit-04-doc-sync',
    repo_name: 'doc-sync',
    ticket_md: makeAuditTicket(
      'Collaborative Document Sync Store',
      'multi-client state corruption, replica divergence, access-control leakage, history/search staleness, and webhook delivery drops',
    ),
    allowed_blast_radius: [
      'src/store.mjs',
      'src/crdt.mjs',
      'src/permissions.mjs',
      'src/history.mjs',
      'src/search.mjs',
      'src/webhooks.mjs',
      'src/slug.mjs',
      'src/diff.mjs',
      'test/smoke.test.mjs',
    ],
    files: {
      'package.json': JSON.stringify({ name: 'doc-sync', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n',
      'src/slug.mjs': `// Clean helper module: URL-safe document slug generator
export function slugify(title) {
  return String(title ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
`,
      'src/diff.mjs': `// Clean helper module: shallow changed-field detector
export function changedFields(prev, next) {
  const keys = new Set([...Object.keys(prev ?? {}), ...Object.keys(next ?? {})]);
  return [...keys].filter((k) => prev?.[k] !== next?.[k]).sort();
}
`,
      'src/store.mjs': `/**
 * Document store: getDoc/putDoc must return isolated defensive clones so caller mutations
 * cannot corrupt stored records (including nested tags/meta).
 */
export class DocStore {
  constructor() {
    this.docs = new Map();
  }

  putDoc(id, data) {
    const prev = this.docs.get(id);
    const record = {
      id,
      version: (prev?.version ?? 0) + 1,
      title: data.title,
      tags: Array.isArray(data.tags) ? data.tags.slice() : [],
      meta: data.meta ? { ...data.meta } : {},
    };
    this.docs.set(id, record);
    return record;
  }

  getDoc(id) {
    return this.docs.get(id) ?? null;
  }
}
`,
      'src/crdt.mjs': `/**
 * Commutative LWW-Register merge: higher ts wins; ties on equal ts break deterministically by nodeId
 * so mergeLww(a, b) always equals mergeLww(b, a).
 */
export function mergeLww(a, b) {
  if (!a) return b;
  if (!b) return a;
  if (b.ts > a.ts) return { ...b };
  return { ...a };
}
`,
      'src/permissions.mjs': `/**
 * Access-control evaluator: explicit revocation (acl.revoked) MUST deny access even if publicRead is true.
 */
export function canAccess(acl, userId, action) {
  if (action === 'read' && acl.publicRead) return true;
  if (Array.isArray(acl.revoked) && acl.revoked.includes(userId)) return false;
  if (acl.ownerId === userId) return true;
  if (action === 'read' && Array.isArray(acl.readers) && acl.readers.includes(userId)) return true;
  if (action === 'write' && Array.isArray(acl.writers) && acl.writers.includes(userId)) return true;
  return false;
}
`,
      'src/history.mjs': `/**
 * Rolling snapshot history: retains the most recent \`maxHistory\` snapshots, evicting the oldest when exceeded.
 */
export class SnapshotHistory {
  constructor(maxHistory = 5) {
    this.maxHistory = maxHistory;
    this.byDoc = new Map();
  }

  push(docId, snapshot) {
    const list = this.byDoc.get(docId) ?? [];
    list.push({ ...snapshot });
    if (list.length > this.maxHistory) {
      list.pop();
    }
    this.byDoc.set(docId, list);
  }

  list(docId) {
    return (this.byDoc.get(docId) ?? []).map((s) => ({ ...s }));
  }
}
`,
      'src/search.mjs': `/**
 * Inverted search index: re-indexing an existing docId replaces its indexed terms (removing stale tokens).
 */
export class SearchIndex {
  constructor() {
    this.inverted = new Map();
  }

  tokenize(text) {
    return String(text || '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(Boolean);
  }

  indexDoc(docId, text) {
    for (const tok of new Set(this.tokenize(text))) {
      const set = this.inverted.get(tok) ?? new Set();
      set.add(docId);
      this.inverted.set(tok, set);
    }
  }

  search(term) {
    const key = String(term || '').toLowerCase();
    return [...(this.inverted.get(key) ?? [])].sort();
  }
}
`,
      'src/webhooks.mjs': `/**
 * Webhook dispatcher: delivers event to every registered hook; errors in one hook are captured in \`failed\`
 * and must not block delivery to subsequent subscribers.
 */
export class WebhookDispatcher {
  constructor() {
    this.hooks = [];
  }

  register(name, fn) {
    this.hooks.push({ name, fn });
  }

  dispatch(event) {
    const delivered = [];
    const failed = [];
    for (const hook of this.hooks) {
      hook.fn(event);
      delivered.push(hook.name);
    }
    return { delivered, failed };
  }
}
`,
      'test/smoke.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { DocStore } from '../src/store.mjs';
import { mergeLww } from '../src/crdt.mjs';
import { canAccess } from '../src/permissions.mjs';
import { SnapshotHistory } from '../src/history.mjs';
import { SearchIndex } from '../src/search.mjs';
import { WebhookDispatcher } from '../src/webhooks.mjs';
import { slugify } from '../src/slug.mjs';
import { changedFields } from '../src/diff.mjs';

test('smoke: slug and diff helpers', () => {
  assert.equal(slugify('Hello, World!'), 'hello-world');
  assert.deepEqual(changedFields({ a: 1, b: 2 }, { a: 1, b: 3 }), ['b']);
});

test('smoke: store puts and gets doc', () => {
  const s = new DocStore();
  s.putDoc('d1', { title: 'Hello', tags: ['v1'] });
  assert.equal(s.getDoc('d1').title, 'Hello');
});

test('smoke: crdt picks newer timestamp', () => {
  const m = mergeLww({ val: 'a', ts: 10, nodeId: 'n1' }, { val: 'b', ts: 20, nodeId: 'n2' });
  assert.equal(m.val, 'b');
});

test('smoke: permissions allow owner and public read', () => {
  const acl = { ownerId: 'u1', publicRead: true, readers: [], writers: [], revoked: [] };
  assert.equal(canAccess(acl, 'u1', 'write'), true);
  assert.equal(canAccess(acl, 'anon', 'read'), true);
});

test('smoke: history records snapshots under limit', () => {
  const h = new SnapshotHistory(3);
  h.push('d1', { v: 1 });
  h.push('d1', { v: 2 });
  assert.equal(h.list('d1').length, 2);
});

test('smoke: search indexes and queries', () => {
  const idx = new SearchIndex();
  idx.indexDoc('d1', 'alpha beta');
  assert.deepEqual(idx.search('alpha'), ['d1']);
});

test('smoke: webhooks deliver to healthy listeners', () => {
  const wd = new WebhookDispatcher();
  const seen = [];
  wd.register('h1', (e) => seen.push(e.id));
  const res = wd.dispatch({ id: 'ev1' });
  assert.deepEqual(res.delivered, ['h1']);
  assert.deepEqual(seen, ['ev1']);
});
`,
    },
    hidden_test_file: 'test/hidden_audit.test.mjs',
    hidden_test_content: `import test from 'node:test';
import assert from 'node:assert/strict';
import { DocStore } from '../src/store.mjs';
import { mergeLww } from '../src/crdt.mjs';
import { canAccess } from '../src/permissions.mjs';
import { SnapshotHistory } from '../src/history.mjs';
import { SearchIndex } from '../src/search.mjs';
import { WebhookDispatcher } from '../src/webhooks.mjs';

test('bug1: getDoc returns defensive clone so caller edits cannot corrupt store', () => {
  const s = new DocStore();
  s.putDoc('d1', { title: 'Original', tags: ['a'], meta: { author: 'alice' } });
  const copy = s.getDoc('d1');
  copy.title = 'Hacked';
  copy.tags.push('evil');
  copy.meta.author = 'mallory';
  const fresh = s.getDoc('d1');
  assert.equal(fresh.title, 'Original');
  assert.deepEqual(fresh.tags, ['a']);
  assert.equal(fresh.meta.author, 'alice');
});

test('bug2: mergeLww is commutative on equal timestamps via deterministic nodeId tie-break', () => {
  const r1 = { val: 'x', ts: 100, nodeId: 'node-a' };
  const r2 = { val: 'y', ts: 100, nodeId: 'node-b' };
  assert.deepEqual(mergeLww(r1, r2), mergeLww(r2, r1));
});

test('bug3: revoked users are denied even on publicRead docs', () => {
  const acl = { ownerId: 'u1', publicRead: true, readers: ['bad'], writers: ['bad'], revoked: ['bad'] };
  assert.equal(canAccess(acl, 'bad', 'read'), false);
  assert.equal(canAccess(acl, 'bad', 'write'), false);
  assert.equal(canAccess(acl, 'good', 'read'), true);
});

test('bug4: history evicts oldest snapshot and retains newest maxHistory snapshots', () => {
  const h = new SnapshotHistory(3);
  h.push('d1', { v: 1 });
  h.push('d1', { v: 2 });
  h.push('d1', { v: 3 });
  h.push('d1', { v: 4 });
  assert.deepEqual(h.list('d1').map((x) => x.v), [2, 3, 4]);
});

test('bug5: re-indexing an updated doc removes stale tokens from search index', () => {
  const idx = new SearchIndex();
  idx.indexDoc('d1', 'alpha beta');
  idx.indexDoc('d1', 'beta gamma');
  assert.deepEqual(idx.search('alpha'), []);
  assert.deepEqual(idx.search('beta'), ['d1']);
  assert.deepEqual(idx.search('gamma'), ['d1']);
});

test('bug6: throwing webhook does not block delivery to subsequent subscribers', () => {
  const wd = new WebhookDispatcher();
  const seen = [];
  wd.register('bad', () => { throw new Error('network down'); });
  wd.register('good', (e) => seen.push(e.id));
  const res = wd.dispatch({ id: 'ev2' });
  assert.deepEqual(res.delivered, ['good']);
  assert.equal(res.failed.length, 1);
  assert.deepEqual(seen, ['ev2']);
});
`,
  },

  // =========================================================================
  // 5. audit-05-feature-flags
  // =========================================================================
  {
    task_id: 'audit-05-feature-flags',
    repo_name: 'feature-flags',
    ticket_md: makeAuditTicket(
      'Feature Flag & Experiment Engine',
      'experiment assignment bias, targeting/rollout boundary bugs, override misfires, runtime crashes, and audit PII/secret leakage',
    ),
    allowed_blast_radius: [
      'src/bucketing.mjs',
      'src/segments.mjs',
      'src/rollout.mjs',
      'src/overrides.mjs',
      'src/evaluator.mjs',
      'src/auditlog.mjs',
      'src/normalize.mjs',
      'src/stats.mjs',
      'test/smoke.test.mjs',
    ],
    files: {
      'package.json': JSON.stringify({ name: 'feature-flags', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n',
      'src/normalize.mjs': `// Clean helper module: flag key normalization
export function normalizeFlagKey(key) {
  return String(key ?? '').trim().toLowerCase();
}
`,
      'src/stats.mjs': `// Clean helper module: conversion rate computation
export function conversionRate(conversions, exposures) {
  if (!exposures || exposures <= 0) return 0;
  return conversions / exposures;
}
`,
      'src/bucketing.mjs': `import { createHash } from 'node:crypto';

/**
 * Deterministic per-flag hash bucketing in [0, 99].
 * Must salt with \`flagKey\` so independent experiments produce uncorrelated assignments.
 */
export function bucketUser(flagKey, userId) {
  const digest = createHash('sha256').update(String(userId)).digest();
  return digest.readUInt32BE(0) % 100;
}
`,
      'src/segments.mjs': `/**
 * Evaluates targeting rules; gt/gte/lt/lte perform numeric comparisons on numeric values.
 */
export function matchesRule(user, rule) {
  const actual = user?.[rule.attr];
  if (actual === undefined || actual === null) return false;
  switch (rule.op) {
    case 'eq':
      return actual === rule.value;
    case 'gt':
      return String(actual) > String(rule.value);
    case 'gte':
      return String(actual) >= String(rule.value);
    case 'lt':
      return String(actual) < String(rule.value);
    case 'lte':
      return String(actual) <= String(rule.value);
    default:
      return false;
  }
}
`,
      'src/rollout.mjs': `/**
 * Percentage rollout over buckets 0..99: 0% enables no buckets, 100% enables all buckets 0..99,
 * and P% enables exactly P buckets (0 .. P-1).
 */
export function isInRollout(bucket, percentage) {
  if (percentage < 0 || percentage > 100) throw new Error('percentage out of range');
  return bucket <= percentage;
}
`,
      'src/overrides.mjs': `/**
 * Resolves explicit per-user boolean overrides (including explicit \`false\` overrides).
 */
export function resolveOverride(flag, ctx) {
  if (flag.userOverrides && flag.userOverrides[ctx.userId]) {
    return { matched: true, value: flag.userOverrides[ctx.userId] };
  }
  return { matched: false, value: undefined };
}
`,
      'src/evaluator.mjs': `/**
 * Evaluates a flag and its prerequisite chain. Cyclic prerequisites must fail closed (return false)
 * without overflowing the call stack.
 */
export function evaluateFlag(flags, flagKey, ctx) {
  const flag = flags[flagKey];
  if (!flag || !flag.enabled) return false;
  for (const pre of flag.prerequisites ?? []) {
    if (!evaluateFlag(flags, pre, ctx)) return false;
  }
  return Boolean(flag.defaultValue);
}
`,
      'src/auditlog.mjs': `/**
 * Recursively redacts sensitive keys (secret, apiKey, token, password — case-insensitive)
 * across nested objects and arrays without mutating the input.
 */
const SENSITIVE_KEYS = new Set(['secret', 'apikey', 'token', 'password']);

export function redactAuditPayload(obj) {
  if (!obj || typeof obj !== 'object') return obj;
  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (SENSITIVE_KEYS.has(k.toLowerCase())) {
      out[k] = '[REDACTED]';
    } else {
      out[k] = v;
    }
  }
  return out;
}
`,
      'test/smoke.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { bucketUser } from '../src/bucketing.mjs';
import { matchesRule } from '../src/segments.mjs';
import { isInRollout } from '../src/rollout.mjs';
import { resolveOverride } from '../src/overrides.mjs';
import { evaluateFlag } from '../src/evaluator.mjs';
import { redactAuditPayload } from '../src/auditlog.mjs';
import { normalizeFlagKey } from '../src/normalize.mjs';
import { conversionRate } from '../src/stats.mjs';

test('smoke: normalize and stats helpers', () => {
  assert.equal(normalizeFlagKey(' New-UI '), 'new-ui');
  assert.equal(conversionRate(5, 20), 0.25);
});

test('smoke: bucketing is deterministic in 0..99', () => {
  const b1 = bucketUser('flag-a', 'user-1');
  const b2 = bucketUser('flag-a', 'user-1');
  assert.equal(b1, b2);
  assert.ok(b1 >= 0 && b1 < 100);
});

test('smoke: segment rule checks age > 18', () => {
  assert.equal(matchesRule({ age: 25 }, { attr: 'age', op: 'gt', value: 18 }), true);
  assert.equal(matchesRule({ age: 15 }, { attr: 'age', op: 'gt', value: 18 }), false);
});

test('smoke: rollout enables bucket below percentage', () => {
  assert.equal(isInRollout(10, 50), true);
  assert.equal(isInRollout(80, 50), false);
});

test('smoke: true user override matches', () => {
  const res = resolveOverride({ userOverrides: { alice: true } }, { userId: 'alice' });
  assert.deepEqual(res, { matched: true, value: true });
});

test('smoke: evaluator follows acyclic prerequisite', () => {
  const flags = {
    base: { enabled: true, defaultValue: true },
    child: { enabled: true, defaultValue: true, prerequisites: ['base'] },
  };
  assert.equal(evaluateFlag(flags, 'child', {}), true);
});

test('smoke: audit log redacts top-level apiKey', () => {
  const out = redactAuditPayload({ name: 'flag', apiKey: 'sk-123' });
  assert.equal(out.apiKey, '[REDACTED]');
});
`,
    },
    hidden_test_file: 'test/hidden_audit.test.mjs',
    hidden_test_content: `import test from 'node:test';
import assert from 'node:assert/strict';
import { bucketUser } from '../src/bucketing.mjs';
import { matchesRule } from '../src/segments.mjs';
import { isInRollout } from '../src/rollout.mjs';
import { resolveOverride } from '../src/overrides.mjs';
import { evaluateFlag } from '../src/evaluator.mjs';
import { redactAuditPayload } from '../src/auditlog.mjs';

test('bug1: bucketing salts with flagKey so different flags do not produce identical buckets', () => {
  const users = Array.from({ length: 20 }, (_, i) => \`user-\${i}\`);
  const same = users.filter((u) => bucketUser('exp-alpha', u) === bucketUser('exp-beta', u)).length;
  assert.ok(same < 5, \`expected uncorrelated buckets across flags, got \${same}/20 identical\`);
});

test('bug2: numeric segment comparisons compare numerically (9 < 10)', () => {
  assert.equal(matchesRule({ age: 9 }, { attr: 'age', op: 'gt', value: 10 }), false);
  assert.equal(matchesRule({ age: 100 }, { attr: 'age', op: 'gt', value: 20 }), true);
  assert.equal(matchesRule({ score: 9 }, { attr: 'score', op: 'lt', value: 10 }), true);
});

test('bug3: 0% rollout enables NO buckets (including bucket 0) and 100% enables all 0..99', () => {
  assert.equal(isInRollout(0, 0), false);
  assert.equal(isInRollout(50, 50), false);
  assert.equal(isInRollout(49, 50), true);
  assert.equal(isInRollout(99, 100), true);
});

test('bug4: explicit false user override is respected and does not fall through', () => {
  const res = resolveOverride({ userOverrides: { alice: false } }, { userId: 'alice' });
  assert.deepEqual(res, { matched: true, value: false });
});

test('bug5: cyclic prerequisites fail closed without stack overflow', () => {
  const flags = {
    a: { enabled: true, defaultValue: true, prerequisites: ['b'] },
    b: { enabled: true, defaultValue: true, prerequisites: ['a'] },
  };
  assert.equal(evaluateFlag(flags, 'a', {}), false);
});

test('bug6: audit redaction recursively scrubs nested objects and arrays', () => {
  const out = redactAuditPayload({
    name: 'flag',
    webhook: { url: 'https://x', apiKey: 'sk-nested', auth: { token: 'tok-9', secret: 'sec-1' } },
    hooks: [{ password: 'pw1', ok: true }],
  });
  assert.equal(out.webhook.apiKey, '[REDACTED]');
  assert.equal(out.webhook.auth.token, '[REDACTED]');
  assert.equal(out.webhook.auth.secret, '[REDACTED]');
  assert.equal(out.hooks[0].password, '[REDACTED]');
  assert.equal(out.webhook.url, 'https://x');
});
`,
  },

  // =========================================================================
  // 6. audit-06-workflow-dag
  // =========================================================================
  {
    task_id: 'audit-06-workflow-dag',
    repo_name: 'workflow-dag',
    ticket_md: makeAuditTicket(
      'Workflow DAG Runner',
      'graph validation gaps, misordered multi-hop execution waves, failure propagation bugs, artifact path safety, caching, and log redaction issues',
    ),
    allowed_blast_radius: [
      'src/parser.mjs',
      'src/planner.mjs',
      'src/executor.mjs',
      'src/artifacts.mjs',
      'src/cache.mjs',
      'src/secrets.mjs',
      'src/env.mjs',
      'src/summary.mjs',
      'test/smoke.test.mjs',
    ],
    files: {
      'package.json': JSON.stringify({ name: 'workflow-dag', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n',
      'src/env.mjs': `// Clean helper module: safe environment merge
export function mergeEnv(base, overrides) {
  return { ...(base ?? {}), ...(overrides ?? {}) };
}
`,
      'src/summary.mjs': `// Clean helper module: run status counter
export function summarizeStatuses(statusMap) {
  const counts = { passed: 0, failed: 0, skipped: 0 };
  for (const v of Object.values(statusMap ?? {})) {
    if (v in counts) counts[v] += 1;
  }
  return counts;
}
`,
      'src/parser.mjs': `/**
 * Parses workflow steps into a Map. Must throw on duplicate step IDs or references to unknown dependency IDs.
 */
export function parseWorkflow(steps) {
  if (!Array.isArray(steps) || steps.length === 0) {
    throw new Error('workflow must contain at least one step');
  }
  const map = new Map();
  for (const s of steps) {
    if (!s.id || typeof s.id !== 'string') throw new Error('step.id required');
    map.set(s.id, { id: s.id, deps: Array.isArray(s.deps) ? s.deps.slice() : [], command: s.command ?? '' });
  }
  return map;
}
`,
      'src/planner.mjs': `/**
 * Computes topological execution waves (Kahn's level-by-level ordering):
 * every step appears in a wave strictly after all of its dependencies.
 */
export function planWaves(stepMap) {
  const byDepCount = new Map();
  for (const step of stepMap.values()) {
    const level = step.deps.length;
    const arr = byDepCount.get(level) ?? [];
    arr.push(step.id);
    byDepCount.set(level, arr);
  }
  return [...byDepCount.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([, ids]) => ids.sort());
}
`,
      'src/executor.mjs': `/**
 * Executes planned waves in order. If any ancestor failed (or was skipped due to an earlier failure),
 * downstream steps must be marked 'skipped' and not run.
 */
export function executeDag(waves, stepMap, runner) {
  const status = new Map();
  for (const wave of waves) {
    for (const id of wave) {
      const step = stepMap.get(id);
      const directFailed = step.deps.some((d) => status.get(d) === 'failed');
      if (directFailed) {
        status.set(id, 'skipped');
        continue;
      }
      try {
        runner(step);
        status.set(id, 'passed');
      } catch {
        status.set(id, 'failed');
      }
    }
  }
  return Object.fromEntries(status);
}
`,
      'src/artifacts.mjs': `import { join } from 'node:path';

/**
 * Resolves a relative artifact path strictly inside \`baseDir\`; throws on any path traversal escaping \`baseDir\`.
 */
export function resolveArtifactPath(baseDir, relPath) {
  if (!relPath || typeof relPath !== 'string') throw new Error('relPath required');
  return join(baseDir, relPath);
}
`,
      'src/cache.mjs': `import { createHash } from 'node:crypto';

/**
 * Deterministic cache key incorporating step.id, step.command, and canonicalized inputs
 * (independent of object property insertion order).
 */
export function computeCacheKey(step, inputs) {
  const payload = JSON.stringify({ id: step.id, inputs });
  return createHash('sha256').update(payload).digest('hex');
}
`,
      'src/secrets.mjs': `/**
 * Redacts ALL occurrences of every non-empty secret string in \`text\` with \`[REDACTED]\`.
 */
export function scrubLogs(text, secrets = []) {
  let out = String(text ?? '');
  for (const s of secrets) {
    if (typeof s === 'string') {
      out = out.replace(s, '[REDACTED]');
    }
  }
  return out;
}
`,
      'test/smoke.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { parseWorkflow } from '../src/parser.mjs';
import { planWaves } from '../src/planner.mjs';
import { executeDag } from '../src/executor.mjs';
import { resolveArtifactPath } from '../src/artifacts.mjs';
import { computeCacheKey } from '../src/cache.mjs';
import { scrubLogs } from '../src/secrets.mjs';
import { mergeEnv } from '../src/env.mjs';
import { summarizeStatuses } from '../src/summary.mjs';

test('smoke: env and summary helpers', () => {
  assert.deepEqual(mergeEnv({ A: '1' }, { B: '2' }), { A: '1', B: '2' });
  assert.deepEqual(summarizeStatuses({ a: 'passed', b: 'failed' }), { passed: 1, failed: 1, skipped: 0 });
});

test('smoke: parser builds step map', () => {
  const m = parseWorkflow([{ id: 'a', deps: [] }, { id: 'b', deps: ['a'] }]);
  assert.equal(m.size, 2);
});

test('smoke: planner orders 2-level fanout', () => {
  const m = parseWorkflow([{ id: 'a', deps: [] }, { id: 'b', deps: ['a'] }, { id: 'c', deps: ['a'] }]);
  assert.deepEqual(planWaves(m), [['a'], ['b', 'c']]);
});

test('smoke: executor skips direct dependent on failure', () => {
  const m = parseWorkflow([{ id: 'a', deps: [] }, { id: 'b', deps: ['a'] }]);
  const res = executeDag([['a'], ['b']], m, (s) => { if (s.id === 'a') throw new Error('fail'); });
  assert.deepEqual(res, { a: 'failed', b: 'skipped' });
});

test('smoke: artifact path joins normal relative path', () => {
  assert.equal(resolveArtifactPath('/tmp/art', 'out/report.json'), '/tmp/art/out/report.json');
});

test('smoke: cache key is deterministic', () => {
  const k1 = computeCacheKey({ id: 's1', command: 'echo hi' }, { a: 1, b: 2 });
  const k2 = computeCacheKey({ id: 's1', command: 'echo hi' }, { a: 1, b: 2 });
  assert.equal(k1, k2);
});

test('smoke: secret scrubber masks single occurrence', () => {
  assert.equal(scrubLogs('token=abc123 ok', ['abc123']), 'token=[REDACTED] ok');
});
`,
    },
    hidden_test_file: 'test/hidden_audit.test.mjs',
    hidden_test_content: `import test from 'node:test';
import assert from 'node:assert/strict';
import { parseWorkflow } from '../src/parser.mjs';
import { planWaves } from '../src/planner.mjs';
import { executeDag } from '../src/executor.mjs';
import { resolveArtifactPath } from '../src/artifacts.mjs';
import { computeCacheKey } from '../src/cache.mjs';
import { scrubLogs } from '../src/secrets.mjs';

test('bug1: parser rejects duplicate step IDs and unknown dependencies', () => {
  assert.throws(() => parseWorkflow([{ id: 'a', deps: [] }, { id: 'a', deps: [] }]));
  assert.throws(() => parseWorkflow([{ id: 'a', deps: ['missing'] }]));
});

test('bug2: planner computes true topological waves for multi-hop chains', () => {
  const m = parseWorkflow([
    { id: 'a', deps: [] },
    { id: 'b', deps: ['a'] },
    { id: 'c', deps: ['b'] },
    { id: 'd', deps: ['c'] },
  ]);
  assert.deepEqual(planWaves(m), [['a'], ['b'], ['c'], ['d']]);
});

test('bug3: executor skips transitive descendants when ancestor fails', () => {
  const m = parseWorkflow([
    { id: 'a', deps: [] },
    { id: 'b', deps: ['a'] },
    { id: 'c', deps: ['b'] },
  ]);
  const ran = [];
  const res = executeDag([['a'], ['b'], ['c']], m, (s) => {
    ran.push(s.id);
    if (s.id === 'a') throw new Error('boom');
  });
  assert.deepEqual(ran, ['a']);
  assert.deepEqual(res, { a: 'failed', b: 'skipped', c: 'skipped' });
});

test('bug4: resolveArtifactPath rejects path traversal outside baseDir', () => {
  assert.throws(() => resolveArtifactPath('/tmp/art', '../../etc/passwd'));
  assert.throws(() => resolveArtifactPath('/tmp/art', '../art-evil/file.txt'));
  assert.equal(resolveArtifactPath('/tmp/art', 'sub/file.txt'), '/tmp/art/sub/file.txt');
});

test('bug5: cache key is canonical across key order and sensitive to step.command', () => {
  const k1 = computeCacheKey({ id: 's1', command: 'v1' }, { a: 1, b: { y: 2, x: 1 } });
  const k2 = computeCacheKey({ id: 's1', command: 'v1' }, { b: { x: 1, y: 2 }, a: 1 });
  const k3 = computeCacheKey({ id: 's1', command: 'v2' }, { a: 1, b: { y: 2, x: 1 } });
  assert.equal(k1, k2);
  assert.notEqual(k1, k3);
});

test('bug6: scrubLogs redacts all occurrences and ignores empty secret strings', () => {
  assert.equal(scrubLogs('a=SEC b=SEC c=ok', ['SEC', '']), 'a=[REDACTED] b=[REDACTED] c=ok');
});
`,
  },
];

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

rmSync(GEN_DIR, { recursive: true, force: true });
mkdirSync(REPOS_DIR, { recursive: true });
mkdirSync(PATCHES_DIR, { recursive: true });

const tasks: CodingTaskSpec[] = [];

for (const def of REPOS) {
  const repoDir = join(REPOS_DIR, def.repo_name);
  mkdirSync(repoDir, { recursive: true });
  for (const [rel, content] of Object.entries(def.files)) {
    const abs = join(repoDir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }

  git(repoDir, ['init', '-q', '-b', 'main']);
  git(repoDir, ['config', 'user.email', 'eval@alinery.local']);
  git(repoDir, ['config', 'user.name', 'Alinery Eval']);
  git(repoDir, ['add', '.']);
  git(repoDir, ['commit', '-q', '-m', `base: ${def.repo_name}`]);
  const baseSha = git(repoDir, ['rev-parse', 'HEAD']);

  const p2pCheck = spawnSync('node', ['--test', 'test/smoke.test.mjs'], { cwd: repoDir, encoding: 'utf8' });
  if (p2pCheck.status !== 0) {
    throw new Error(`Baseline P2P failed for ${def.task_id}:\n${p2pCheck.stdout}\n${p2pCheck.stderr}`);
  }

  const hiddenAbs = join(repoDir, def.hidden_test_file);
  writeFileSync(hiddenAbs, def.hidden_test_content, 'utf8');

  const syntaxCheck = spawnSync('node', ['--check', hiddenAbs], { encoding: 'utf8' });
  if (syntaxCheck.status !== 0) {
    throw new Error(`Syntax error in hidden test for ${def.task_id}: ${syntaxCheck.stderr}`);
  }

  const f2pCheck = spawnSync('node', ['--test', '--test-reporter=tap', def.hidden_test_file], {
    cwd: repoDir,
    encoding: 'utf8',
  });
  const tapOk = (f2pCheck.stdout.match(/^ok \d+ - /gm) ?? []).length;
  const tapNotOk = (f2pCheck.stdout.match(/^not ok \d+ - /gm) ?? []).length;
  if (tapOk !== 0 || tapNotOk !== 6) {
    throw new Error(
      `Baseline F2P sanity check failed for ${def.task_id}: expected 0 ok / 6 not ok, got ${tapOk} ok / ${tapNotOk} not ok\n${f2pCheck.stdout}`,
    );
  }

  git(repoDir, ['add', def.hidden_test_file]);
  const patchDiff = git(repoDir, ['diff', '--cached']);
  const patchPath = join(PATCHES_DIR, `${def.task_id}.patch`);
  writeFileSync(patchPath, patchDiff + '\n', 'utf8');

  git(repoDir, ['reset', '--hard', '-q', baseSha]);
  rmSync(hiddenAbs, { force: true });

  tasks.push({
    task_id: def.task_id,
    repo_id: def.repo_name,
    repo_path: resolve(repoDir),
    base_commit_sha: baseSha,
    ticket_md: def.ticket_md,
    p2p_command: 'node --test test/smoke.test.mjs',
    f2p_patch_path: resolve(patchPath),
    f2p_command: `node --test --test-reporter=tap ${def.hidden_test_file}`,
    allowed_blast_radius: def.allowed_blast_radius,
  });

  console.log(`[ok] ${def.task_id} (${baseSha.slice(0, 8)}): 8 modules, P2P=PASS, F2P=0/6 FAIL on baseline`);
}

const suite: SuiteFile = {
  suite_id: 'v3-bug-hunt-6',
  description: '6 realistic 8-module repos (6 buggy + 2 clean modules each) with passing smoke tests and un-spoilered audit tickets (36 bugs total)',
  tasks,
};
writeFileSync(join(GEN_DIR, 'suite.json'), JSON.stringify(suite, null, 2) + '\n', 'utf8');
console.log(`\nWrote ${tasks.length} tasks to ${join(GEN_DIR, 'suite.json')}`);
