#!/usr/bin/env node
/**
 * Builds `v3-deep-arch-to-code` (Deep Track B):
 * Multi-file realistic Node.js services where architectural invariants & constraints are
 * BURIED ACROSS REAL SOURCE MODULES (NOT spoon-fed in a bulleted `CONVENTIONS.md`!).
 *
 * Zero-leakage, 100% objective grading:
 *  - Stage 1 (Architect: Arm A vs Arm C /swarm vs Arm E Alinery FAM): Reads the multi-file
 *    codebase (no code edits) and writes a thorough architecture & implementation brief.
 *    ZERO Mermaid checks, ZERO `REQ-*` regex checks, ZERO playbook format proxies.
 *  - Stage 2 (Downstream Implementation Transfer, k=3 independent runs per spec):
 *    Hands each blinded spec to a fixed cheap implementer (`Qwen/Qwen4-35B-A3B`) 3 independent
 *    times and grades the resulting patches against hidden cross-module integration,
 *    fencing-race, atomicity-rollback, and invariant tests.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const GEN_DIR = join(HERE, 'generated');
const REPOS_DIR = join(GEN_DIR, 'repos');
const TESTS_DIR = join(GEN_DIR, 'hidden-tests');

export interface DeepArchToCodeTask {
  task_id: string;
  title: string;
  repo_path: string;
  base_commit_sha: string;
  ticket_md: string;
  hidden_test_rel_path: string;
  hidden_test_file_path: string;
  p2p_cmd: string;
  f2p_cmd: string;
  file_count: number;
  loc_count: number;
}

export interface DeepArchToCodeSuite {
  suite_id: string;
  description: string;
  tasks: DeepArchToCodeTask[];
}

interface RawDeepService {
  task_id: string;
  title: string;
  ticket_md: string;
  repoFiles: Record<string, string>;
  hiddenTestRelPath: string;
  hiddenTestContent: string;
  p2p_cmd: string;
  f2p_cmd: string;
}

const SERVICES: RawDeepService[] = [
  // =========================================================================
  // 1. deep-a2c-01-leased-job-queue (8 files, real cross-module invariants!)
  // =========================================================================
  {
    task_id: 'deep-a2c-01-leased-job-queue',
    title: 'Visibility-Timeout Fencing, Idempotent Enqueue & DLQ for Leased Job Queue',
    ticket_md: `# Architecture & Implementation Brief — Resilient Leased Job Queue

## Context
This repository (\`{{WORKTREE}}\`) implements a persistent multi-tenant background job queue across \`src/\` (\`codec.mjs\`, \`store.mjs\`, \`lease.mjs\`, \`retry.mjs\`, \`metrics.mjs\`, \`queue.mjs\`, \`index.mjs\`).

Currently, jobs can be enqueued and claimed, but production incidents revealed four missing capabilities:
1. **Idempotent Enqueue:** Calling \`queue.enqueue({ tenantId, payload, idempotencyKey })\` with an already-seen \`idempotencyKey\` for the same \`tenantId\` should return the existing job without creating duplicates; reusing the same \`idempotencyKey\` with a *different* payload must reject with \`IdempotencyConflictError\`.
2. **Visibility Timeout Expiry & Lease Fencing:** Workers claim jobs via \`claim(workerId)\` receiving \`{ job, fenceToken }\`. If a worker crashes or stalls past \`visibilityTimeoutMs\`, another worker must be able to reclaim the job with a strictly higher \`fenceToken\`. Any late \`ack(jobId, fenceToken)\` or \`nack(jobId, fenceToken, err)\` or \`heartbeat(jobId, fenceToken)\` from the stale worker must be rejected with \`StaleFenceError\` without mutating the active job!
3. **Retry Backoff & Dead-Letter Queue (DLQ) with Replay:** Jobs failing via \`nack()\` or exceeding lease expiry must retry with exponential backoff up to \`maxAttempts\`; once exhausted, transition to \`dead_letter\` state and support \`replayDeadLetter(jobId)\` to reset attempts and re-queue cleanly.
4. **Full Persistence & Cross-Module Invariant Preservation:** Inspect EVERY module in \`src/\` and \`test/\` carefully to ensure your design respects existing wire serialization, error classes, clock injection, and metrics accounting invariants across restarts.

## Deliverable
- Do **not** edit repository source files in this architecture phase.
- Write a complete, self-contained architecture and implementation brief that another engineer can implement directly without ambiguity (cover exact module changes, edge cases, failure/race invariants, error classes, persistence format, and verification tests).
`,
    repoFiles: {
      'package.json': JSON.stringify({ name: 'leased-job-queue', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n',
      'src/errors.mjs': `export class QueueError extends Error {
  constructor(code, message) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
  }
}

export class EnvelopeCorruptionError extends QueueError {
  constructor(msg) { super('ENVELOPE_CORRUPT', msg); }
}

export class StaleFenceError extends QueueError {
  constructor(jobId, expected, actual) {
    super('STALE_FENCE', \`Stale fence for job \${jobId}: expected \${expected}, got \${actual}\`);
    this.jobId = jobId;
    this.expected = expected;
    this.actual = actual;
  }
}

export class IdempotencyConflictError extends QueueError {
  constructor(tenantId, key) {
    super('IDEMPOTENCY_CONFLICT', \`Idempotency conflict for \${tenantId}:\${key}\`);
  }
}
`,
      'src/codec.mjs': `import { createHash } from 'node:crypto';
import { EnvelopeCorruptionError } from './errors.mjs';

export const WIRE_VERSION = 1;

export function canonicalHash(value) {
  const norm = (v) => {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(norm);
    return Object.fromEntries(Object.keys(v).sort().map((k) => [k, norm(v[k])]));
  };
  return createHash('sha256').update(JSON.stringify(norm(value))).digest('hex');
}

export function encodeEnvelope(state) {
  const body = JSON.stringify(state);
  const checksum = createHash('sha256').update(body).digest('hex').slice(0, 16);
  return JSON.stringify({ v: WIRE_VERSION, checksum, state }) + '\\n';
}

export function decodeEnvelope(raw) {
  const parsed = JSON.parse(raw);
  if (parsed.v !== WIRE_VERSION) {
    throw new EnvelopeCorruptionError(\`Unsupported wire version: \${parsed.v}\`);
  }
  const expected = createHash('sha256').update(JSON.stringify(parsed.state)).digest('hex').slice(0, 16);
  if (parsed.checksum !== expected) {
    throw new EnvelopeCorruptionError('Envelope checksum mismatch');
  }
  return parsed.state;
}
`,
      'src/store.mjs': `import { existsSync, fsyncSync, openSync, closeSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { decodeEnvelope, encodeEnvelope } from './codec.mjs';

export class SnapshotStore {
  constructor(filePath) {
    this.filePath = filePath;
  }

  load() {
    if (!this.filePath || !existsSync(this.filePath)) return null;
    const raw = readFileSync(this.filePath, 'utf8').trim();
    if (!raw) return null;
    return decodeEnvelope(raw);
  }

  save(state) {
    if (!this.filePath) return;
    const tmp = this.filePath + '.tmp';
    const payload = encodeEnvelope(state);
    writeFileSync(tmp, payload, 'utf8');
    const fd = openSync(tmp, 'r+');
    try { fsyncSync(fd); } finally { closeSync(fd); }
    renameSync(tmp, this.filePath);
  }
}
`,
      'src/lease.mjs': `import { StaleFenceError } from './errors.mjs';

/**
 * Monotonic fencing-token helper.
 * INVARIANT: every new claim on a job MUST strictly increment \`fenceToken\`.
 * Any ack/nack/heartbeat with \`token !== job.fenceToken\` MUST throw StaleFenceError.
 */
export function issueLease(job, workerId, nowMs, visibilityTimeoutMs) {
  const nextFence = (job.fenceToken ?? 0) + 1;
  job.fenceToken = nextFence;
  job.leaseOwner = workerId;
  job.leaseExpiresAt = nowMs + visibilityTimeoutMs;
  job.status = 'active';
  return nextFence;
}

export function assertValidFence(job, fenceToken) {
  if (job.status !== 'active' || job.fenceToken !== fenceToken) {
    throw new StaleFenceError(job.id, job.fenceToken ?? 0, fenceToken);
  }
}

export function isLeaseExpired(job, nowMs) {
  return job.status === 'active' && typeof job.leaseExpiresAt === 'number' && nowMs >= job.leaseExpiresAt;
}
`,
      'src/retry.mjs': `/**
 * Deterministic exponential backoff calculator (no Math.random, no wall-clock Date.now).
 * Attempt 1 failure -> baseBackoffMs, Attempt 2 -> baseBackoffMs * 2, capped at maxBackoffMs.
 */
export function computeNextRunAt(nowMs, attempts, baseBackoffMs = 100, maxBackoffMs = 10_000) {
  const delay = Math.min(maxBackoffMs, baseBackoffMs * Math.pow(2, Math.max(0, attempts - 1)));
  return nowMs + delay;
}
`,
      'src/metrics.mjs': `/**
 * Conservation invariant checked by monitoring and tests:
 *   totalCreated === pending + active + completed + deadLettered
 * Every state transition MUST keep these counts exact (including after reload & replayDeadLetter).
 */
export function computeQueueMetrics(jobsMap, counters = {}) {
  let pending = 0;
  let active = 0;
  let completed = 0;
  let deadLettered = 0;
  for (const job of jobsMap.values()) {
    if (job.status === 'pending') pending += 1;
    else if (job.status === 'active') active += 1;
    else if (job.status === 'completed') completed += 1;
    else if (job.status === 'dead_letter') deadLettered += 1;
  }
  return {
    totalCreated: jobsMap.size,
    pending,
    active,
    completed,
    deadLettered,
    staleFenceRejections: counters.staleFenceRejections ?? 0,
    leaseExpirations: counters.leaseExpirations ?? 0,
    dlqReplays: counters.dlqReplays ?? 0,
  };
}
`,
      'src/queue.mjs': `import { SnapshotStore } from './store.mjs';
import { computeQueueMetrics } from './metrics.mjs';

export class JobQueue {
  constructor({
    storePath = null,
    visibilityTimeoutMs = 5_000,
    maxAttempts = 3,
    baseBackoffMs = 100,
    maxBackoffMs = 10_000,
    now = () => Date.now(),
  } = {}) {
    this.store = new SnapshotStore(storePath);
    this.visibilityTimeoutMs = visibilityTimeoutMs;
    this.maxAttempts = maxAttempts;
    this.baseBackoffMs = baseBackoffMs;
    this.maxBackoffMs = maxBackoffMs;
    this.now = now;
    this.seq = 0;
    this.jobs = new Map();
    this.counters = { staleFenceRejections: 0, leaseExpirations: 0, dlqReplays: 0 };
    const loaded = this.store.load();
    if (loaded) {
      this.seq = loaded.seq ?? 0;
      for (const j of loaded.jobs ?? []) this.jobs.set(j.id, j);
    }
  }

  _persist() {
    this.store.save({ seq: this.seq, jobs: [...this.jobs.values()], counters: this.counters });
  }

  enqueue({ tenantId = 'default', payload, idempotencyKey = null }) {
    const id = \`job-\${++this.seq}\`;
    const job = {
      id,
      tenantId,
      payload,
      idempotencyKey,
      status: 'pending',
      attempts: 0,
      fenceToken: 0,
      leaseOwner: null,
      leaseExpiresAt: null,
      availableAt: this.now(),
      lastError: null,
    };
    this.jobs.set(id, job);
    this._persist();
    return { ...job };
  }

  claim(workerId) {
    const t = this.now();
    for (const job of this.jobs.values()) {
      if (job.status === 'pending' && job.availableAt <= t) {
        job.status = 'active';
        job.attempts += 1;
        job.leaseOwner = workerId;
        job.leaseExpiresAt = t + this.visibilityTimeoutMs;
        this._persist();
        return { job: { ...job }, fenceToken: job.fenceToken };
      }
    }
    return null;
  }

  ack(jobId) {
    const job = this.jobs.get(jobId);
    if (!job) throw new Error(\`Unknown job: \${jobId}\`);
    job.status = 'completed';
    this._persist();
  }

  getJob(jobId) {
    const j = this.jobs.get(jobId);
    return j ? { ...j } : null;
  }

  metrics() {
    return computeQueueMetrics(this.jobs, this.counters);
  }
}
`,
      'src/index.mjs': `export { JobQueue } from './queue.mjs';
export { QueueError, EnvelopeCorruptionError, StaleFenceError, IdempotencyConflictError } from './errors.mjs';
export { canonicalHash, WIRE_VERSION } from './codec.mjs';
`,
      'test/queue.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { JobQueue } from '../src/index.mjs';

test('basic enqueue -> claim -> ack', () => {
  let t = 1000;
  const q = new JobQueue({ now: () => t });
  const j = q.enqueue({ tenantId: 't1', payload: { x: 1 } });
  const claimed = q.claim('w1');
  assert.equal(claimed.job.id, j.id);
  q.ack(j.id, claimed.fenceToken);
  assert.equal(q.getJob(j.id).status, 'completed');
  const m = q.metrics();
  assert.equal(m.totalCreated, m.pending + m.active + m.completed + m.deadLettered);
});
`,
    },
    hiddenTestRelPath: 'test/hidden_deep_queue.test.mjs',
    p2p_cmd: 'node --test test/queue.test.mjs',
    f2p_cmd: 'node --test test/hidden_deep_queue.test.mjs',
    hiddenTestContent: `import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JobQueue, StaleFenceError, IdempotencyConflictError } from '../src/index.mjs';

test('idempotent enqueue returns existing job for same payload, throws IdempotencyConflictError for different payload, scoped per tenant', () => {
  let t = 1000;
  const q = new JobQueue({ now: () => t });
  const j1 = q.enqueue({ tenantId: 'A', payload: { b: 2, a: 1 }, idempotencyKey: 'k1' });
  const j2 = q.enqueue({ tenantId: 'A', payload: { a: 1, b: 2 }, idempotencyKey: 'k1' });
  assert.equal(j2.id, j1.id);
  assert.equal(q.metrics().totalCreated, 1);
  // Different tenant can reuse key
  const j3 = q.enqueue({ tenantId: 'B', payload: { a: 99 }, idempotencyKey: 'k1' });
  assert.notEqual(j3.id, j1.id);
  // Same tenant + key + different payload => IdempotencyConflictError
  assert.throws(() => q.enqueue({ tenantId: 'A', payload: { a: 999 }, idempotencyKey: 'k1' }), IdempotencyConflictError);
});

test('lease expiry allows reclaim with strictly higher fenceToken; stale worker ack/nack/heartbeat rejected with StaleFenceError', () => {
  let t = 1000;
  const q = new JobQueue({ visibilityTimeoutMs: 500, maxAttempts: 3, baseBackoffMs: 0, now: () => t });
  const j = q.enqueue({ tenantId: 't1', payload: { task: 'img' } });
  const c1 = q.claim('worker-1');
  assert.ok(c1 && c1.fenceToken >= 1);
  t += 600; // lease expired!
  const c2 = q.claim('worker-2');
  assert.ok(c2 && c2.job.id === j.id);
  assert.ok(c2.fenceToken > c1.fenceToken, 'fenceToken must strictly increase on reclaim');
  // Stale worker-1 tries ack, nack, heartbeat => ALL throw StaleFenceError without mutating job
  assert.throws(() => q.ack(j.id, c1.fenceToken), StaleFenceError);
  assert.throws(() => q.nack(j.id, c1.fenceToken, 'late fail'), StaleFenceError);
  assert.throws(() => q.heartbeat(j.id, c1.fenceToken), StaleFenceError);
  assert.equal(q.getJob(j.id).status, 'active');
  assert.equal(q.getJob(j.id).leaseOwner, 'worker-2');
  assert.ok(q.metrics().staleFenceRejections >= 3);
  // Current worker-2 heartbeat extends lease and ack succeeds
  q.heartbeat(j.id, c2.fenceToken);
  t += 400;
  q.ack(j.id, c2.fenceToken);
  assert.equal(q.getJob(j.id).status, 'completed');
});

test('retry exponential backoff + dead_letter exhaustion + replayDeadLetter preserves metrics conservation invariant', () => {
  let t = 1000;
  const q = new JobQueue({ visibilityTimeoutMs: 500, maxAttempts: 2, baseBackoffMs: 200, now: () => t });
  const j = q.enqueue({ tenantId: 't1', payload: { task: 'flaky' } });
  const c1 = q.claim('w1');
  q.nack(j.id, c1.fenceToken, 'err-1');
  assert.equal(q.getJob(j.id).status, 'pending');
  assert.equal(q.claim('w1'), null, 'must respect backoff delay before availableAt');
  t += 200;
  const c2 = q.claim('w1');
  assert.ok(c2 && c2.fenceToken > c1.fenceToken);
  q.nack(j.id, c2.fenceToken, 'err-2');
  assert.equal(q.getJob(j.id).status, 'dead_letter');
  assert.equal(q.metrics().deadLettered, 1);
  // Replay DLQ resets attempts and makes job claimable again
  q.replayDeadLetter(j.id);
  assert.equal(q.getJob(j.id).status, 'pending');
  assert.equal(q.metrics().dlqReplays, 1);
  const c3 = q.claim('w2');
  assert.ok(c3 && c3.fenceToken > c2.fenceToken);
  q.ack(j.id, c3.fenceToken);
  const m = q.metrics();
  assert.equal(m.totalCreated, m.pending + m.active + m.completed + m.deadLettered);
});

test('persistence across SnapshotStore reload retains idempotency table, fenceToken, and counters with wire v1 checksum', () => {
  const dir = mkdtempSync(join(tmpdir(), 'deep-q-'));
  try {
    const storePath = join(dir, 'queue.snap');
    let t = 5000;
    const q1 = new JobQueue({ storePath, visibilityTimeoutMs: 500, maxAttempts: 3, baseBackoffMs: 0, now: () => t });
    const j = q1.enqueue({ tenantId: 't1', payload: { k: 'v' }, idempotencyKey: 'idem-1' });
    const c1 = q1.claim('w1');
    // Reload into fresh instance q2
    const q2 = new JobQueue({ storePath, visibilityTimeoutMs: 500, maxAttempts: 3, baseBackoffMs: 0, now: () => t });
    assert.equal(q2.enqueue({ tenantId: 't1', payload: { k: 'v' }, idempotencyKey: 'idem-1' }).id, j.id);
    assert.throws(() => q2.enqueue({ tenantId: 't1', payload: { k: 'OTHER' }, idempotencyKey: 'idem-1' }), IdempotencyConflictError);
    t += 600;
    const c2 = q2.claim('w2');
    assert.ok(c2 && c2.fenceToken > c1.fenceToken);
    assert.throws(() => q2.ack(j.id, c1.fenceToken), StaleFenceError);
    q2.ack(j.id, c2.fenceToken);
    assert.equal(q2.getJob(j.id).status, 'completed');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
`,
  },

  // =========================================================================
  // 2. deep-a2c-02-double-entry-ledger (8 files, real financial invariants!)
  // =========================================================================
  {
    task_id: 'deep-a2c-02-double-entry-ledger',
    title: 'Atomic Multi-Leg Settlement, Reversal Compensation & Idempotency for Double-Entry Ledger',
    ticket_md: `# Architecture & Implementation Brief — Double-Entry Multi-Leg Settlement Ledger

## Context
This repository (\`{{WORKTREE}}\`) implements an in-process double-entry accounting ledger across \`src/\` (\`errors.mjs\`, \`money.mjs\`, \`accounts.mjs\`, \`idempotency.mjs\`, \`journal.mjs\`, \`audit.mjs\`, \`ledger.mjs\`, \`index.mjs\`).

We need to upgrade \`Ledger\` to production-grade settlement semantics:
1. **Atomic Multi-Leg Posting (\`post({ idempotencyKey, description, entries })\`):** Support transactions with 2+ legs (e.g., user debit split into merchant credit + platform fee credit) across currencies. Every transaction must balance to zero per currency, reject non-integer/unsafe money amounts, and reject overdrafts on accounts with \`allowNegative: false\` — rolling back ALL legs atomically with zero partial balance or journal mutations on any failure!
2. **Idempotent Posting with Payload Conflict Detection:** Re-posting with an existing \`idempotencyKey\` and identical normalized entries must return the original posted transaction without double-posting; re-posting the same \`idempotencyKey\` with different entries must throw \`IdempotencyConflictError\`.
3. **Immutable Reversal Compensation (\`reverse(txId, { idempotencyKey, reason })\`):** Reversing a posted transaction must NEVER mutate or delete historical journal entries; instead it posts a new balanced compensating transaction swapping debits/credits, linking \`reversesTxId: txId\`, and rejecting double-reversal of an already-reversed transaction with \`AlreadyReversedError\` (unless called idempotently with the exact same \`idempotencyKey\`!).
4. **Cross-Module Invariants:** Inspect every file in \`src/\` and \`test/\` carefully so your design preserves all money precision rules, double-entry audit invariants (\`verifyTrialBalance\`), account overdraft semantics, and error classes.

## Deliverable
- Do **not** edit repository source files in this architecture phase.
- Write a complete, self-contained architecture and implementation brief that another engineer can implement directly without ambiguity (cover exact module changes, atomicity/rollback ordering, edge cases, error classes, and verification tests).
`,
    repoFiles: {
      'package.json': JSON.stringify({ name: 'double-entry-ledger', version: '1.0.0', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n',
      'src/errors.mjs': `export class LedgerError extends Error {
  constructor(code, message) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
  }
}
export class MoneyPrecisionError extends LedgerError {
  constructor(amount) { super('MONEY_PRECISION', \`Amount must be a positive safe integer in minor units, got: \${amount}\`); }
}
export class UnbalancedTransactionError extends LedgerError {
  constructor(currency, net) { super('UNBALANCED_TX', \`Currency \${currency} net=\${net} != 0\`); }
}
export class InsufficientFundsError extends LedgerError {
  constructor(accountId, balance, needed) { super('INSUFFICIENT_FUNDS', \`Account \${accountId} balance \${balance} < \${needed}\`); }
}
export class IdempotencyConflictError extends LedgerError {
  constructor(key) { super('IDEMPOTENCY_CONFLICT', \`Idempotency conflict on key: \${key}\`); }
}
export class AlreadyReversedError extends LedgerError {
  constructor(txId) { super('ALREADY_REVERSED', \`Transaction \${txId} was already reversed\`); }
}
`,
      'src/money.mjs': `import { MoneyPrecisionError } from './errors.mjs';

/** All amounts MUST be strictly positive safe integers representing minor units (cents). */
export function assertMinorUnits(amount) {
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0) {
    throw new MoneyPrecisionError(amount);
  }
  return amount;
}
`,
      'src/accounts.mjs': `import { InsufficientFundsError } from './errors.mjs';

export class AccountRegistry {
  constructor() {
    this.accounts = new Map();
  }
  create({ id, currency = 'USD', allowNegative = false }) {
    if (this.accounts.has(id)) throw new Error(\`Account exists: \${id}\`);
    const acc = { id, currency, allowNegative, balance: 0 };
    this.accounts.set(id, acc);
    return { ...acc };
  }
  get(id) {
    const acc = this.accounts.get(id);
    if (!acc) throw new Error(\`Unknown account: \${id}\`);
    return acc;
  }
  snapshotBalances() {
    return new Map([...this.accounts.entries()].map(([k, v]) => [k, v.balance]));
  }
  restoreBalances(snap) {
    for (const [k, bal] of snap.entries()) {
      const acc = this.accounts.get(k);
      if (acc) acc.balance = bal;
    }
  }
  applyDelta(accountId, delta) {
    const acc = this.get(accountId);
    const next = acc.balance + delta;
    if (!acc.allowNegative && next < 0) {
      throw new InsufficientFundsError(accountId, acc.balance, -delta);
    }
    acc.balance = next;
  }
}
`,
      'src/idempotency.mjs': `import { createHash } from 'node:crypto';
import { IdempotencyConflictError } from './errors.mjs';

export function hashEntries(entries) {
  const norm = entries.map((e) => ({
    accountId: e.accountId,
    direction: e.direction,
    amount: e.amount,
    currency: e.currency ?? 'USD',
  }));
  return createHash('sha256').update(JSON.stringify(norm)).digest('hex');
}

export class IdempotencyIndex {
  constructor() {
    this.records = new Map();
  }
  lookup(key, payloadHash) {
    if (!key) return null;
    const existing = this.records.get(key);
    if (!existing) return null;
    if (existing.payloadHash !== payloadHash) {
      throw new IdempotencyConflictError(key);
    }
    return existing.tx;
  }
  record(key, payloadHash, tx) {
    if (!key) return;
    this.records.set(key, { payloadHash, tx });
  }
}
`,
      'src/journal.mjs': `/** Append-only immutable journal. Historical entries MUST NEVER be mutated or deleted. */
export class Journal {
  constructor() {
    this.transactions = [];
    this.byId = new Map();
  }
  append(tx) {
    const frozen = Object.freeze({
      ...tx,
      entries: Object.freeze(tx.entries.map((e) => Object.freeze({ ...e }))),
    });
    this.transactions.push(frozen);
    this.byId.set(frozen.id, frozen);
    return frozen;
  }
  get(txId) {
    return this.byId.get(txId) ?? null;
  }
  all() {
    return [...this.transactions];
  }
}
`,
      'src/audit.mjs': `import { UnbalancedTransactionError } from './errors.mjs';

/**
 * Signed convention:
 *   credit -> +amount
 *   debit  -> -amount
 * Per-currency sum across entries in any transaction MUST equal 0.
 */
export function assertBalancedEntries(entries) {
  if (!Array.isArray(entries) || entries.length < 2) {
    throw new UnbalancedTransactionError('ALL', entries?.length ?? 0);
  }
  const nets = new Map();
  for (const e of entries) {
    const cur = e.currency ?? 'USD';
    const signed = e.direction === 'credit' ? e.amount : e.direction === 'debit' ? -e.amount : NaN;
    nets.set(cur, (nets.get(cur) ?? 0) + signed);
  }
  for (const [cur, net] of nets.entries()) {
    if (net !== 0) throw new UnbalancedTransactionError(cur, net);
  }
}

export function verifyTrialBalance(journal, accounts) {
  const byCurrency = new Map();
  for (const acc of accounts.accounts.values()) {
    byCurrency.set(acc.currency, (byCurrency.get(acc.currency) ?? 0) + acc.balance);
  }
  for (const [cur, sum] of byCurrency.entries()) {
    if (sum !== 0) return { ok: false, reason: \`Trial balance non-zero for \${cur}: \${sum}\` };
  }
  for (const tx of journal.all()) {
    assertBalancedEntries(tx.entries);
  }
  return { ok: true, txCount: journal.all().length };
}
`,
      'src/ledger.mjs': `import { AccountRegistry } from './accounts.mjs';
import { Journal } from './journal.mjs';
import { verifyTrialBalance } from './audit.mjs';

export class Ledger {
  constructor() {
    this.accounts = new AccountRegistry();
    this.journal = new Journal();
    this.seq = 0;
  }
  createAccount(spec) {
    return this.accounts.create(spec);
  }
  balanceOf(accountId) {
    return this.accounts.get(accountId).balance;
  }
  post({ idempotencyKey = null, description = '', entries }) {
    // Baseline naive implementation — missing precision/balance checks, atomic rollback, idempotency, and reversal
    const id = \`tx-\${++this.seq}\`;
    for (const e of entries) {
      const delta = e.direction === 'credit' ? e.amount : -e.amount;
      this.accounts.applyDelta(e.accountId, delta);
    }
    return this.journal.append({ id, idempotencyKey, description, entries });
  }
  audit() {
    return verifyTrialBalance(this.journal, this.accounts);
  }
}
`,
      'src/index.mjs': `export { Ledger } from './ledger.mjs';
export {
  LedgerError,
  MoneyPrecisionError,
  UnbalancedTransactionError,
  InsufficientFundsError,
  IdempotencyConflictError,
  AlreadyReversedError,
} from './errors.mjs';
`,
      'test/ledger.test.mjs': `import test from 'node:test';
import assert from 'node:assert/strict';
import { Ledger } from '../src/index.mjs';

test('basic balanced two-leg post', () => {
  const l = new Ledger();
  l.createAccount({ id: 'treasury', currency: 'USD', allowNegative: true });
  l.createAccount({ id: 'alice', currency: 'USD', allowNegative: false });
  l.post({
    entries: [
      { accountId: 'treasury', direction: 'debit', amount: 1000, currency: 'USD' },
      { accountId: 'alice', direction: 'credit', amount: 1000, currency: 'USD' },
    ],
  });
  assert.equal(l.balanceOf('alice'), 1000);
  assert.equal(l.balanceOf('treasury'), -1000);
  assert.equal(l.audit().ok, true);
});
`,
    },
    hiddenTestRelPath: 'test/hidden_deep_ledger.test.mjs',
    p2p_cmd: 'node --test test/ledger.test.mjs',
    f2p_cmd: 'node --test test/hidden_deep_ledger.test.mjs',
    hiddenTestContent: `import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Ledger,
  MoneyPrecisionError,
  UnbalancedTransactionError,
  InsufficientFundsError,
  IdempotencyConflictError,
  AlreadyReversedError,
} from '../src/index.mjs';

test('multi-leg split settlement + atomic rollback on overdraft or currency mismatch leaves zero partial mutations', () => {
  const l = new Ledger();
  l.createAccount({ id: 'treasury', currency: 'USD', allowNegative: true });
  l.createAccount({ id: 'alice', currency: 'USD', allowNegative: false });
  l.createAccount({ id: 'merchant', currency: 'USD', allowNegative: false });
  l.createAccount({ id: 'fees', currency: 'USD', allowNegative: false });
  // Fund alice 1000 cents
  l.post({
    entries: [
      { accountId: 'treasury', direction: 'debit', amount: 1000, currency: 'USD' },
      { accountId: 'alice', direction: 'credit', amount: 1000, currency: 'USD' },
    ],
  });
  // Multi-leg split: alice pays 600 => merchant 550 + fees 50
  l.post({
    idempotencyKey: 'pay-1',
    entries: [
      { accountId: 'alice', direction: 'debit', amount: 600, currency: 'USD' },
      { accountId: 'merchant', direction: 'credit', amount: 550, currency: 'USD' },
      { accountId: 'fees', direction: 'credit', amount: 50, currency: 'USD' },
    ],
  });
  assert.equal(l.balanceOf('alice'), 400);
  assert.equal(l.balanceOf('merchant'), 550);
  assert.equal(l.balanceOf('fees'), 50);

  // Failing multi-leg where leg 1 credits merchant (+500) BEFORE leg 2 debits alice (-500, overdraft!)
  const txCountBefore = l.journal.all().length;
  assert.throws(
    () =>
      l.post({
        idempotencyKey: 'pay-overdraft',
        entries: [
          { accountId: 'merchant', direction: 'credit', amount: 500, currency: 'USD' },
          { accountId: 'alice', direction: 'debit', amount: 500, currency: 'USD' },
        ],
      }),
    InsufficientFundsError,
  );
  // Zero partial mutation!
  assert.equal(l.balanceOf('merchant'), 550, 'merchant credit must roll back atomically');
  assert.equal(l.balanceOf('alice'), 400);
  assert.equal(l.journal.all().length, txCountBefore);
  assert.equal(l.audit().ok, true);
});

test('precision & balance guards reject floats, zero/negative amounts, and unbalanced legs', () => {
  const l = new Ledger();
  l.createAccount({ id: 'a', currency: 'USD', allowNegative: true });
  l.createAccount({ id: 'b', currency: 'USD', allowNegative: true });
  assert.throws(() => l.post({ entries: [{ accountId: 'a', direction: 'debit', amount: 10.5 }, { accountId: 'b', direction: 'credit', amount: 10.5 }] }), MoneyPrecisionError);
  assert.throws(() => l.post({ entries: [{ accountId: 'a', direction: 'debit', amount: 0 }, { accountId: 'b', direction: 'credit', amount: 0 }] }), MoneyPrecisionError);
  assert.throws(() => l.post({ entries: [{ accountId: 'a', direction: 'debit', amount: 100 }, { accountId: 'b', direction: 'credit', amount: 99 }] }), UnbalancedTransactionError);
  assert.equal(l.journal.all().length, 0);
});

test('idempotency returns original tx for identical entries and throws IdempotencyConflictError on differing payload', () => {
  const l = new Ledger();
  l.createAccount({ id: 't', currency: 'USD', allowNegative: true });
  l.createAccount({ id: 'u', currency: 'USD', allowNegative: false });
  const entries = [
    { accountId: 't', direction: 'debit', amount: 500, currency: 'USD' },
    { accountId: 'u', direction: 'credit', amount: 500, currency: 'USD' },
  ];
  const tx1 = l.post({ idempotencyKey: 'dep-1', entries });
  const tx2 = l.post({ idempotencyKey: 'dep-1', entries });
  assert.equal(tx2.id, tx1.id);
  assert.equal(l.balanceOf('u'), 500);
  assert.throws(
    () =>
      l.post({
        idempotencyKey: 'dep-1',
        entries: [
          { accountId: 't', direction: 'debit', amount: 600, currency: 'USD' },
          { accountId: 'u', direction: 'credit', amount: 600, currency: 'USD' },
        ],
      }),
    IdempotencyConflictError,
  );
});

test('immutable reversal posts compensating tx, rejects double-reversal with AlreadyReversedError, and handles idempotent reversal retry', () => {
  const l = new Ledger();
  l.createAccount({ id: 't', currency: 'USD', allowNegative: true });
  l.createAccount({ id: 'u', currency: 'USD', allowNegative: false });
  const orig = l.post({
    idempotencyKey: 'fund-1',
    entries: [
      { accountId: 't', direction: 'debit', amount: 750, currency: 'USD' },
      { accountId: 'u', direction: 'credit', amount: 750, currency: 'USD' },
    ],
  });
  const rev1 = l.reverse(orig.id, { idempotencyKey: 'rev-fund-1', reason: 'chargeback' });
  assert.equal(rev1.reversesTxId, orig.id);
  assert.equal(l.balanceOf('u'), 0);
  assert.equal(l.balanceOf('t'), 0);
  assert.equal(l.journal.all().length, 2, 'original tx must remain immutable in journal');
  // Idempotent retry with same reversal key returns rev1
  const revRetry = l.reverse(orig.id, { idempotencyKey: 'rev-fund-1', reason: 'chargeback' });
  assert.equal(revRetry.id, rev1.id);
  // Distinct reversal attempt on already-reversed tx throws AlreadyReversedError
  assert.throws(() => l.reverse(orig.id, { idempotencyKey: 'rev-fund-2', reason: 'dup' }), AlreadyReversedError);
  assert.equal(l.audit().ok, true);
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
  execFileSync('git', ['commit', '--quiet', '-m', 'base multi-file service'], { cwd: dir });
  execFileSync('node', ['--test'], { cwd: dir, stdio: 'pipe' });
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim();
}

function main() {
  rmSync(GEN_DIR, { recursive: true, force: true });
  mkdirSync(REPOS_DIR, { recursive: true });
  mkdirSync(TESTS_DIR, { recursive: true });

  const tasks: DeepArchToCodeTask[] = [];
  for (const raw of SERVICES) {
    const repoDir = join(REPOS_DIR, raw.task_id);
    const sha = initRepo(repoDir, raw.repoFiles);
    const hiddenFile = join(TESTS_DIR, `${raw.task_id}.test.mjs`);
    writeFileSync(hiddenFile, raw.hiddenTestContent, 'utf8');
    const loc = Object.values(raw.repoFiles).reduce((s, c) => s + c.split('\n').length, 0);
    tasks.push({
      task_id: raw.task_id,
      title: raw.title,
      repo_path: resolve(repoDir),
      base_commit_sha: sha,
      ticket_md: raw.ticket_md,
      hidden_test_rel_path: raw.hiddenTestRelPath,
      hidden_test_file_path: resolve(hiddenFile),
      p2p_cmd: raw.p2p_cmd,
      f2p_cmd: raw.f2p_cmd,
      file_count: Object.keys(raw.repoFiles).length,
      loc_count: loc,
    });
  }

  const suite: DeepArchToCodeSuite = {
    suite_id: 'v3-deep-arch-to-code',
    description:
      'Deep Track B: Multi-file realistic Node.js services with invariants buried across real source modules (zero CONVENTIONS.md cheat sheet, zero format proxies), graded 100% objectively via k=3 Downstream Implementation Transfer.',
    tasks,
  };
  writeFileSync(join(GEN_DIR, 'suite.json'), JSON.stringify(suite, null, 2) + '\n', 'utf8');
  console.log(`Built v3-deep-arch-to-code (${tasks.length} multi-file services verified with node --test) -> ${join(GEN_DIR, 'suite.json')}`);
}

main();
