#!/usr/bin/env node
/**
 * Builds `v4-hard-systems`: 12 genuinely gnarly, multi-file systems engineering tasks
 * designed so strong 35B+ open models (like Qwen4-35B-A3B) do NOT saturate at 100% as `single_agent`,
 * enabling rigorous closed-loop FAM hill-climbing (RQ10) and FAM portfolio / router evaluation (RQ9):
 *
 *   Train-6 (`train-6.json`):
 *     1. `raft-lite` (4-file Replicated Log & Consensus Engine):
 *        - sys-raft-01-election-log-safety
 *        - sys-raft-02-commit-figure8-rule
 *        - sys-raft-03-snapshot-install-compaction
 *        - sys-raft-04-linearizable-read-index
 *     2. `mini-sql` (4-file Relational Planner/Executor & SSI Transaction Manager — first 2):
 *        - sys-sql-01-three-valued-null-outer-join
 *        - sys-sql-02-group-having-nulls-order
 *
 *   Heldout-6 (`heldout-6.json` — includes an ENTIRELY UNSEEN domain `type-bundler`!):
 *     2. `mini-sql` (hardest 2):
 *        - sys-sql-03-predicate-pushdown-optimizer
 *        - sys-sql-04-ssi-write-skew-detection
 *     3. `type-bundler` (4-file Hindley-Milner Type Inference, ADT Exhaustiveness & Cyclic Module Graph):
 *        - sys-type-01-hm-let-poly-occurs
 *        - sys-type-02-adt-exhaustiveness-narrowing
 *        - sys-type-03-esm-cyclic-live-bindings
 *        - sys-type-04-incremental-diamond-cache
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

function writePatch(filename: string, relTarget: string, content: string): string {
  mkdirSync(PATCHES_DIR, { recursive: true });
  const lines = content.replace(/\n$/, '').split('\n');
  const patch = [
    `diff --git a/${relTarget} b/${relTarget}`,
    `new file mode 100644`,
    `index 0000000..1111111`,
    `--- /dev/null`,
    `+++ b/${relTarget}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((l) => `+${l}`),
    '',
  ].join('\n');
  const full = join(PATCHES_DIR, filename);
  writeFileSync(full, patch, 'utf8');
  return full;
}

// ============================================================================
// REPO 1: `raft-lite` (Multi-file Replicated Log & Consensus Engine)
// ============================================================================
function buildRaftRepo() {
  return initRepo('raft-lite', {
    'package.json': JSON.stringify({ name: 'raft-lite', version: '1.0.0', type: 'module', scripts: { test: 'node --test test/p2p.test.mjs' } }, null, 2) + '\n',
    'src/log.mjs': `export class RaftLog {
  constructor() {
    this.snapshotIndex = 0;
    this.snapshotTerm = 0;
    this.snapshotData = null;
    /** Entries after snapshotIndex; entries[0] has index snapshotIndex + 1 */
    this.entries = [];
  }

  lastIndex() {
    return this.snapshotIndex + this.entries.length;
  }

  lastTerm() {
    if (this.entries.length === 0) return this.snapshotTerm;
    return this.entries[this.entries.length - 1].term;
  }

  termAt(index) {
    if (index === this.snapshotIndex) return this.snapshotTerm;
    if (index < this.snapshotIndex || index > this.lastIndex()) return null;
    return this.entries[index - this.snapshotIndex - 1].term;
  }

  entryAt(index) {
    if (index <= this.snapshotIndex || index > this.lastIndex()) return null;
    return this.entries[index - this.snapshotIndex - 1];
  }

  append(term, command) {
    const index = this.lastIndex() + 1;
    const entry = { index, term, command };
    this.entries.push(entry);
    return entry;
  }

  sliceFrom(startIndex) {
    const offset = Math.max(0, startIndex - this.snapshotIndex - 1);
    return this.entries.slice(offset).map((e) => ({ ...e }));
  }

  truncateFrom(index) {
    if (index <= this.snapshotIndex) {
      this.entries = [];
      return;
    }
    const keep = Math.max(0, index - this.snapshotIndex - 1);
    this.entries = this.entries.slice(0, keep);
  }
}
`,
    'src/node.mjs': `import { RaftLog } from './log.mjs';

export class RaftNode {
  constructor(id, peers) {
    this.id = id;
    this.peers = peers.filter((p) => p !== id);
    this.role = 'follower';
    this.currentTerm = 0;
    this.votedFor = null;
    this.log = new RaftLog();
    this.commitIndex = 0;
    this.lastApplied = 0;
    this.applied = [];
    this.stateMachine = new Map();
    // Leader volatile state
    this.nextIndex = new Map();
    this.matchIndex = new Map();
    this.votesGranted = new Set();
  }

  quorumSize() {
    return Math.floor((this.peers.length + 1) / 2) + 1;
  }

  becomeFollower(term) {
    if (term > this.currentTerm) {
      this.currentTerm = term;
      this.votedFor = null;
    }
    this.role = 'follower';
    this.votesGranted.clear();
  }

  startElection() {
    this.currentTerm += 1;
    this.role = 'candidate';
    this.votedFor = this.id;
    this.votesGranted = new Set([this.id]);
    return this.peers.map((to) => ({
      type: 'RequestVote',
      from: this.id,
      to,
      term: this.currentTerm,
      candidateId: this.id,
      lastLogIndex: this.log.lastIndex(),
      lastLogTerm: this.log.lastTerm(),
    }));
  }

  handleRequestVote(req) {
    if (req.term < this.currentTerm) {
      return { type: 'RequestVoteReply', from: this.id, to: req.from, term: this.currentTerm, voteGranted: false };
    }
    if (req.term > this.currentTerm) {
      this.becomeFollower(req.term);
    }
    // BUG/TODO: Missing full Raft up-to-date log comparison!
    const canVote = this.votedFor === null || this.votedFor === req.candidateId;
    if (canVote) {
      this.votedFor = req.candidateId;
      return { type: 'RequestVoteReply', from: this.id, to: req.from, term: this.currentTerm, voteGranted: true };
    }
    return { type: 'RequestVoteReply', from: this.id, to: req.from, term: this.currentTerm, voteGranted: false };
  }

  handleRequestVoteReply(rep) {
    if (rep.term > this.currentTerm) {
      this.becomeFollower(rep.term);
      return [];
    }
    if (this.role !== 'candidate' || rep.term !== this.currentTerm) return [];
    if (rep.voteGranted) {
      this.votesGranted.add(rep.from);
      if (this.votesGranted.size >= this.quorumSize()) {
        this.becomeLeader();
        return this.broadcastAppendEntries();
      }
    }
    return [];
  }

  becomeLeader() {
    this.role = 'leader';
    const nextIdx = this.log.lastIndex() + 1;
    for (const p of this.peers) {
      this.nextIndex.set(p, nextIdx);
      this.matchIndex.set(p, 0);
    }
  }

  propose(command) {
    if (this.role !== 'leader') throw new Error('Not leader');
    const entry = this.log.append(this.currentTerm, command);
    return { entry, messages: this.broadcastAppendEntries() };
  }

  broadcastAppendEntries() {
    if (this.role !== 'leader') return [];
    return this.peers.map((to) => {
      const nextIdx = this.nextIndex.get(to) ?? 1;
      const prevLogIndex = nextIdx - 1;
      const prevLogTerm = this.log.termAt(prevLogIndex) ?? 0;
      const entries = this.log.sliceFrom(nextIdx);
      return {
        type: 'AppendEntries',
        from: this.id,
        to,
        term: this.currentTerm,
        leaderId: this.id,
        prevLogIndex,
        prevLogTerm,
        entries,
        leaderCommit: this.commitIndex,
      };
    });
  }

  handleAppendEntries(req) {
    if (req.term < this.currentTerm) {
      return { type: 'AppendEntriesReply', from: this.id, to: req.from, term: this.currentTerm, success: false, matchIndex: 0 };
    }
    if (req.term >= this.currentTerm) {
      this.becomeFollower(req.term);
    }
    if (req.prevLogIndex > 0) {
      const t = this.log.termAt(req.prevLogIndex);
      if (t === null || t !== req.prevLogTerm) {
        return { type: 'AppendEntriesReply', from: this.id, to: req.from, term: this.currentTerm, success: false, matchIndex: 0 };
      }
    }
    for (const e of req.entries) {
      const existingTerm = this.log.termAt(e.index);
      if (existingTerm !== null && existingTerm !== e.term) {
        this.log.truncateFrom(e.index);
      }
      if (e.index > this.log.lastIndex()) {
        this.log.append(e.term, e.command);
      }
    }
    if (req.leaderCommit > this.commitIndex) {
      this.commitIndex = Math.min(req.leaderCommit, this.log.lastIndex());
      this.applyCommitted();
    }
    return {
      type: 'AppendEntriesReply',
      from: this.id,
      to: req.from,
      term: this.currentTerm,
      success: true,
      matchIndex: this.log.lastIndex(),
    };
  }

  handleAppendEntriesReply(rep) {
    if (rep.term > this.currentTerm) {
      this.becomeFollower(rep.term);
      return [];
    }
    if (this.role !== 'leader' || rep.term !== this.currentTerm) return [];
    if (rep.success) {
      const prevMatch = this.matchIndex.get(rep.from) ?? 0;
      if (rep.matchIndex > prevMatch) {
        this.matchIndex.set(rep.from, rep.matchIndex);
        this.nextIndex.set(rep.from, rep.matchIndex + 1);
      }
      this.advanceCommitIndex();
      return [];
    }
    const nextIdx = Math.max(1, (this.nextIndex.get(rep.from) ?? 1) - 1);
    this.nextIndex.set(rep.from, nextIdx);
    return [];
  }

  advanceCommitIndex() {
    // BUG/TODO: Does not enforce Raft Figure 8 current-term commit restriction!
    for (let n = this.log.lastIndex(); n > this.commitIndex; n--) {
      let count = 1;
      for (const p of this.peers) {
        if ((this.matchIndex.get(p) ?? 0) >= n) count++;
      }
      if (count >= this.quorumSize()) {
        this.commitIndex = n;
        this.applyCommitted();
        break;
      }
    }
  }

  applyCommitted() {
    while (this.lastApplied < this.commitIndex) {
      this.lastApplied += 1;
      const entry = this.log.entryAt(this.lastApplied);
      if (entry) {
        this.applied.push(entry);
        if (entry.command && entry.command.op === 'set') {
          this.stateMachine.set(entry.command.key, entry.command.value);
        } else if (entry.command && entry.command.op === 'del') {
          this.stateMachine.delete(entry.command.key);
        }
      }
    }
  }
}
`,
    'src/cluster.mjs': `import { RaftNode } from './node.mjs';

export class RaftCluster {
  constructor(ids) {
    this.nodes = new Map(ids.map((id) => [id, new RaftNode(id, ids)]));
    this.partitions = new Set(); // "a->b" blocked links
    this.queue = [];
  }

  node(id) {
    return this.nodes.get(id);
  }

  isolate(id) {
    for (const other of this.nodes.keys()) {
      if (other !== id) {
        this.partitions.add(\`\${id}->\${other}\`);
        this.partitions.add(\`\${other}->\${id}\`);
      }
    }
  }

  heal() {
    this.partitions.clear();
  }

  enqueue(msgs) {
    for (const m of msgs) this.queue.push(m);
  }

  deliverOne(msg) {
    if (this.partitions.has(\`\${msg.from}->\${msg.to}\`)) return [];
    const target = this.nodes.get(msg.to);
    if (!target) return [];
    if (msg.type === 'RequestVote') return [target.handleRequestVote(msg)];
    if (msg.type === 'RequestVoteReply') return target.handleRequestVoteReply(msg);
    if (msg.type === 'AppendEntries') return [target.handleAppendEntries(msg)];
    if (msg.type === 'AppendEntriesReply') return target.handleAppendEntriesReply(msg);
    if (msg.type === 'InstallSnapshot' && typeof target.handleInstallSnapshot === 'function') {
      return [target.handleInstallSnapshot(msg)];
    }
    if (msg.type === 'InstallSnapshotReply' && typeof target.handleInstallSnapshotReply === 'function') {
      return target.handleInstallSnapshotReply(msg);
    }
    return [];
  }

  drain(maxSteps = 200) {
    let steps = 0;
    while (this.queue.length > 0 && steps < maxSteps) {
      const m = this.queue.shift();
      const out = this.deliverOne(m);
      this.enqueue(out);
      steps++;
    }
    return steps;
  }
}
`,
    'test/p2p.test.mjs': `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RaftCluster } from '../src/cluster.mjs';

test('basic 3-node election and log replication', () => {
  const c = new RaftCluster(['n1', 'n2', 'n3']);
  c.enqueue(c.node('n1').startElection());
  c.drain();
  assert.equal(c.node('n1').role, 'leader');
  const { messages } = c.node('n1').propose({ op: 'set', key: 'x', value: 42 });
  c.enqueue(messages);
  c.drain();
  c.enqueue(c.node('n1').broadcastAppendEntries());
  c.drain();
  assert.equal(c.node('n1').stateMachine.get('x'), 42);
  assert.equal(c.node('n2').stateMachine.get('x'), 42);
  assert.equal(c.node('n3').stateMachine.get('x'), 42);
});
`,
  });
}

// ============================================================================
// REPO 2: `mini-sql` (Relational Query Planner, Executor & SSI Txn Manager)
// ============================================================================
function buildSqlRepo() {
  return initRepo('mini-sql', {
    'package.json': JSON.stringify({ name: 'mini-sql', version: '1.0.0', type: 'module', scripts: { test: 'node --test test/p2p.test.mjs' } }, null, 2) + '\n',
    'src/expr.mjs': `export function evalExpr(expr, row) {
  if (!expr) return true;
  if (expr.type === 'lit') return expr.value;
  if (expr.type === 'col') {
    if (expr.table && \`\${expr.table}.\${expr.name}\` in row) return row[\`\${expr.table}.\${expr.name}\`];
    return row[expr.name] ?? null;
  }
  if (expr.type === 'bin') {
    const l = evalExpr(expr.left, row);
    const r = evalExpr(expr.right, row);
    switch (expr.op) {
      case '=': return l === r;
      case '!=': return l !== r;
      case '<': return l < r;
      case '<=': return l <= r;
      case '>': return l > r;
      case '>=': return l >= r;
      case 'AND': return Boolean(l) && Boolean(r);
      case 'OR': return Boolean(l) || Boolean(r);
      default: throw new Error(\`Unknown op: \${expr.op}\`);
    }
  }
  if (expr.type === 'not') return !evalExpr(expr.arg, row);
  throw new Error(\`Unknown expr type: \${expr.type}\`);
}
`,
    'src/executor.mjs': `import { evalExpr } from './expr.mjs';

export class SqlEngine {
  constructor() {
    this.tables = new Map();
    this.lastStats = { intermediateRows: 0 };
  }

  createTable(name, columns, rows = []) {
    this.tables.set(name, { name, columns: [...columns], rows: rows.map((r) => ({ ...r })) });
  }

  prefixRow(tableName, alias, row) {
    const out = {};
    for (const [k, v] of Object.entries(row)) {
      out[k] = v;
      out[\`\${alias || tableName}.\${k}\`] = v;
    }
    return out;
  }

  execute(plan) {
    this.lastStats = { intermediateRows: 0 };
    const rows = this.execNode(plan);
    return rows;
  }

  execNode(node) {
    if (node.type === 'scan') {
      const t = this.tables.get(node.table);
      if (!t) throw new Error(\`Unknown table: \${node.table}\`);
      const out = t.rows.map((r) => this.prefixRow(t.name, node.alias, r));
      this.lastStats.intermediateRows += out.length;
      return out;
    }
    if (node.type === 'filter') {
      const input = this.execNode(node.input);
      return input.filter((r) => evalExpr(node.predicate, r) === true);
    }
    if (node.type === 'join') {
      const left = this.execNode(node.left);
      const right = this.execNode(node.right);
      const out = [];
      for (const l of left) {
        for (const r of right) {
          const merged = { ...l, ...r };
          if (!node.on || evalExpr(node.on, merged) === true) out.push(merged);
        }
      }
      this.lastStats.intermediateRows += out.length;
      return out;
    }
    if (node.type === 'project') {
      const input = this.execNode(node.input);
      return input.map((r) => {
        const out = {};
        for (const col of node.columns) {
          out[col.as || col.name] = evalExpr(col.expr || { type: 'col', table: col.table, name: col.name }, r);
        }
        return out;
      });
    }
    throw new Error(\`Unsupported plan node: \${node.type}\`);
  }
}
`,
    'src/planner.mjs': `export function optimizePlan(plan) {
  // Baseline no-op optimizer — tasks extend this with safe pushdown rules
  return structuredClone(plan);
}
`,
    'src/txn.mjs': `export class SerializationError extends Error {
  constructor(msg) {
    super(msg);
    this.name = 'SerializationError';
  }
}

export class TxnManager {
  constructor() {
    this.version = 0;
    this.store = new Map(); // key -> [{ version, value }]
    this.txns = new Map();
    this.nextId = 1;
  }

  seed(entries) {
    this.version += 1;
    for (const [k, v] of Object.entries(entries)) {
      this.store.set(k, [{ version: this.version, value: v }]);
    }
  }

  begin() {
    const id = this.nextId++;
    const txn = { id, startVersion: this.version, commitVersion: null, status: 'active', reads: new Set(), writes: new Map() };
    this.txns.set(id, txn);
    return id;
  }

  read(txnId, key) {
    const txn = this.txns.get(txnId);
    if (!txn || txn.status !== 'active') throw new Error('Inactive txn');
    if (txn.writes.has(key)) return txn.writes.get(key);
    txn.reads.add(key);
    const hist = this.store.get(key) || [];
    for (let i = hist.length - 1; i >= 0; i--) {
      if (hist[i].version <= txn.startVersion) return hist[i].value;
    }
    return undefined;
  }

  write(txnId, key, value) {
    const txn = this.txns.get(txnId);
    if (!txn || txn.status !== 'active') throw new Error('Inactive txn');
    txn.writes.set(key, value);
  }

  commit(txnId) {
    const txn = this.txns.get(txnId);
    if (!txn || txn.status !== 'active') throw new Error('Inactive txn');
    // Basic first-committer-wins write-write check only (NO SSI write-skew detection yet!)
    for (const key of txn.writes.keys()) {
      const hist = this.store.get(key) || [];
      if (hist.length > 0 && hist[hist.length - 1].version > txn.startVersion) {
        txn.status = 'aborted';
        throw new SerializationError(\`Write-write conflict on \${key}\`);
      }
    }
    this.version += 1;
    txn.commitVersion = this.version;
    txn.status = 'committed';
    for (const [k, v] of txn.writes.entries()) {
      const hist = this.store.get(k) || [];
      hist.push({ version: this.version, value: v });
      this.store.set(k, hist);
    }
    return txn.commitVersion;
  }

  abort(txnId) {
    const txn = this.txns.get(txnId);
    if (txn && txn.status === 'active') txn.status = 'aborted';
  }
}
`,
    'test/p2p.test.mjs': `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SqlEngine } from '../src/executor.mjs';
import { TxnManager, SerializationError } from '../src/txn.mjs';

test('basic inner join and filter', () => {
  const db = new SqlEngine();
  db.createTable('users', ['id', 'name'], [{ id: 1, name: 'Alice' }, { id: 2, name: 'Bob' }]);
  db.createTable('orders', ['uid', 'amt'], [{ uid: 1, amt: 100 }]);
  const rows = db.execute({
    type: 'project',
    columns: [{ table: 'u', name: 'name', as: 'name' }, { table: 'o', name: 'amt', as: 'amt' }],
    input: {
      type: 'join',
      kind: 'inner',
      left: { type: 'scan', table: 'users', alias: 'u' },
      right: { type: 'scan', table: 'orders', alias: 'o' },
      on: { type: 'bin', op: '=', left: { type: 'col', table: 'u', name: 'id' }, right: { type: 'col', table: 'o', name: 'uid' } },
    },
  });
  assert.deepEqual(rows, [{ name: 'Alice', amt: 100 }]);
});

test('basic snapshot isolation write-write conflict', () => {
  const tm = new TxnManager();
  tm.seed({ a: 10 });
  const t1 = tm.begin();
  const t2 = tm.begin();
  tm.write(t1, 'a', 20);
  tm.write(t2, 'a', 30);
  tm.commit(t1);
  assert.throws(() => tm.commit(t2), SerializationError);
});
`,
  });
}

// ============================================================================
// REPO 3: `type-bundler` (UNSEEN HELD-OUT DOMAIN: HM Inference, ADTs, ESM Graph, Incremental Cache)
// ============================================================================
function buildTypeBundlerRepo() {
  return initRepo('type-bundler', {
    'package.json': JSON.stringify({ name: 'type-bundler', version: '1.0.0', type: 'module', scripts: { test: 'node --test test/p2p.test.mjs' } }, null, 2) + '\n',
    'src/types.mjs': `export const TInt = { kind: 'con', name: 'Int' };
export const TBool = { kind: 'con', name: 'Bool' };
export const TStr = { kind: 'con', name: 'Str' };
export const TVar = (id) => ({ kind: 'var', id });
export const TFun = (from, to) => ({ kind: 'fun', from, to });
export const TPair = (left, right) => ({ kind: 'pair', left, right });

export class TypeError extends Error {
  constructor(msg, code = 'TYPE_ERROR') {
    super(msg);
    this.name = 'TypeError';
    this.code = code;
  }
}

export function formatType(t) {
  if (t.kind === 'con') return t.name;
  if (t.kind === 'var') return t.id;
  if (t.kind === 'fun') {
    const l = t.from.kind === 'fun' ? \`(\${formatType(t.from)})\` : formatType(t.from);
    return \`\${l} -> \${formatType(t.to)}\`;
  }
  if (t.kind === 'pair') return \`(\${formatType(t.left)}, \${formatType(t.right)})\`;
  return String(t.kind);
}
`,
    'src/infer.mjs': `import { TBool, TFun, TInt, TStr, TypeError } from './types.mjs';

export function inferType(expr, env = new Map()) {
  if (expr.kind === 'int') return TInt;
  if (expr.kind === 'bool') return TBool;
  if (expr.kind === 'str') return TStr;
  if (expr.kind === 'var') {
    if (!env.has(expr.name)) throw new TypeError(\`Unbound variable: \${expr.name}\`, 'UNBOUND');
    return env.get(expr.name);
  }
  if (expr.kind === 'if') {
    const ct = inferType(expr.cond, env);
    if (ct.kind !== 'con' || ct.name !== 'Bool') throw new TypeError('if condition must be Bool');
    const tt = inferType(expr.then, env);
    const et = inferType(expr.else, env);
    if (tt.kind !== et.kind || tt.name !== et.name) throw new TypeError('branch mismatch');
    return tt;
  }
  throw new TypeError(\`Unsupported expr kind: \${expr.kind}\`);
}
`,
    'src/adt.mjs': `export function checkMatch(adtDefs, targetType, patterns) {
  // Baseline stub: only checks empty match
  if (!patterns || patterns.length === 0) {
    return { exhaustive: false, missing: ['_'], redundantIndices: [] };
  }
  return { exhaustive: true, missing: [], redundantIndices: [] };
}
`,
    'src/graph.mjs': `export class ModuleEvaluator {
  constructor(modules) {
    this.modules = modules; // { [id]: { deps: string[], init: (imports, exports) => void } }
  }

  evaluate(entryId) {
    const cache = new Map();
    const visit = (id) => {
      if (cache.has(id)) return cache.get(id);
      const mod = this.modules[id];
      if (!mod) throw new Error(\`Missing module: \${id}\`);
      const exports = {};
      cache.set(id, exports);
      const imports = {};
      for (const dep of mod.deps || []) imports[dep] = visit(dep);
      mod.init(imports, exports);
      return exports;
    };
    return visit(entryId);
  }
}

export class IncrementalCache {
  constructor(computeFn) {
    this.computeFn = computeFn;
    this.sources = new Map();
    this.deps = new Map();
    this.recomputeCount = new Map();
  }

  setModule(id, source, deps = []) {
    this.sources.set(id, source);
    this.deps.set(id, [...deps]);
  }

  get(id) {
    const depResults = {};
    for (const d of this.deps.get(id) || []) depResults[d] = this.get(d);
    this.recomputeCount.set(id, (this.recomputeCount.get(id) || 0) + 1);
    return this.computeFn(id, this.sources.get(id), depResults);
  }
}
`,
    'test/p2p.test.mjs': `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inferType } from '../src/infer.mjs';
import { formatType } from '../src/types.mjs';
import { ModuleEvaluator } from '../src/graph.mjs';

test('basic literal and if inference', () => {
  const t = inferType({ kind: 'if', cond: { kind: 'bool', value: true }, then: { kind: 'int', value: 1 }, else: { kind: 'int', value: 2 } });
  assert.equal(formatType(t), 'Int');
});

test('acyclic module evaluation', () => {
  const ev = new ModuleEvaluator({
    a: { deps: ['b'], init: (imp, exp) => { exp.val = imp.b.x + 1; } },
    b: { deps: [], init: (_imp, exp) => { exp.x = 41; } },
  });
  assert.equal(ev.evaluate('a').val, 42);
});
`,
  });
}

export function buildV4HardSystemsSuite(): { suitePath: string; trainPath: string; heldoutPath: string; suite: SuiteFile } {
  mkdirSync(OUT_DIR, { recursive: true });
  const raftRepo = buildRaftRepo();
  const sqlRepo = buildSqlRepo();
  const typeRepo = buildTypeBundlerRepo();

  const tasks: CodingTaskSpec[] = [
    // ==================== TRAIN-6: RAFT 1-4 + SQL 1-2 ====================
    {
      task_id: 'sys-raft-01-election-log-safety',
      repo_id: 'raft-lite',
      repo_path: raftRepo.repoPath,
      base_commit_sha: raftRepo.baseSha,
      ticket_md: `# Raft Election Restriction, Up-to-Date Log Check & Pre-Vote Fencing
Upgrade \`src/node.mjs\` (and \`src/cluster.mjs\` if needed) to implement full Raft §5.4.1 election safety:

Requirements:
1. **Up-to-date log check in \`handleRequestVote(req)\`:** Grant a vote ONLY if:
   - \`req.term >= this.currentTerm\`, AND
   - \`this.votedFor === null || this.votedFor === req.candidateId\`, AND
   - The candidate's log is at least as up-to-date as the receiver's log:
     \`(req.lastLogTerm > this.log.lastTerm()) || (req.lastLogTerm === this.log.lastTerm() && req.lastLogIndex >= this.log.lastIndex())\`.
2. **Term step-down discipline:** Receiving ANY RPC or reply with \`term > this.currentTerm\` MUST immediately step down to follower, update \`this.currentTerm = msg.term\`, and reset \`this.votedFor = null\` BEFORE deciding whether to grant a vote (so a higher-term candidate with an out-of-date log causes step-down WITHOUT winning the vote!).
3. **Pre-Vote (\`startPreVote()\` + \`handlePreVote(req)\` + \`handlePreVoteReply(rep)\`):**
   - \`startPreVote()\` MUST NOT increment \`this.currentTerm\`, MUST NOT change \`this.role\` to \`candidate\`, and MUST NOT overwrite \`this.votedFor\`. It sends \`{ type: 'PreVote', from, to, nextTerm: this.currentTerm + 1, candidateId, lastLogIndex, lastLogTerm }\` to all peers.
   - \`handlePreVote(req)\` grants \`preVoteGranted: true\` ONLY if \`req.nextTerm > this.currentTerm\` AND the candidate's log is at least as up-to-date as the receiver's log; it MUST NEVER mutate \`this.currentTerm\`, \`this.votedFor\`, or step down a healthy leader.
   - When a node collects a quorum of \`PreVoteReply\` grants (including itself), \`handlePreVoteReply\` automatically calls \`startElection()\` and returns the \`RequestVote\` messages! Wire \`PreVote\` / \`PreVoteReply\` in \`RaftCluster.deliverOne\`.
4. Preserve all existing P2P tests.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'sys-raft-01.patch',
        'test/f2p-sys-raft-01.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RaftCluster } from '../src/cluster.mjs';

test('rejects candidate with shorter log in same term or lower lastLogTerm even with longer log', () => {
  const c = new RaftCluster(['n1', 'n2', 'n3']);
  const n1 = c.node('n1');
  const n2 = c.node('n2');
  // n1 has term 2 entry at index 1; n2 has term 1 entries at index 1,2,3 (longer but older term!)
  n1.currentTerm = 2; n1.log.append(2, { op: 'set', key: 'a', value: 1 });
  n2.currentTerm = 1; n2.log.append(1, { op: 'set', key: 'b', value: 1 }); n2.log.append(1, { op: 'set', key: 'b', value: 2 }); n2.log.append(1, { op: 'set', key: 'b', value: 3 });

  // n2 starts election in term 3 -> n1 MUST step down to term 3, reset votedFor, AND reject vote!
  n2.currentTerm = 2;
  const reqs = n2.startElection(); // term 3
  const r1 = n1.handleRequestVote(reqs.find((m) => m.to === 'n1'));
  assert.equal(r1.voteGranted, false);
  assert.equal(n1.currentTerm, 3);
  assert.equal(n1.votedFor, null);

  // Same term, shorter log rejected
  const n3 = c.node('n3');
  n3.currentTerm = 3; n3.log.append(2, { op: 'set', key: 'a', value: 1 }); n3.log.append(3, { op: 'set', key: 'c', value: 9 });
  const r3 = n3.handleRequestVote({ type: 'RequestVote', from: 'n1', to: 'n3', term: 3, candidateId: 'n1', lastLogIndex: 1, lastLogTerm: 3 });
  assert.equal(r3.voteGranted, false);
});

test('pre-vote prevents partitioned node from inflating cluster term while allowing connected up-to-date node to win', () => {
  const c = new RaftCluster(['n1', 'n2', 'n3']);
  c.enqueue(c.node('n1').startElection());
  c.drain();
  assert.equal(c.node('n1').currentTerm, 1);
  c.isolate('n3');
  c.enqueue(c.node('n3').startPreVote());
  c.drain();
  assert.equal(c.node('n3').currentTerm, 1);
  assert.equal(c.node('n3').role, 'follower');

  c.heal();
  // n2 has identical log, runs pre-vote and cleanly transitions into election -> leader at term 2
  c.enqueue(c.node('n2').startPreVote());
  c.drain();
  assert.equal(c.node('n2').role, 'leader');
  assert.equal(c.node('n2').currentTerm, 2);
});
`,
      ),
      f2p_command: 'node --test test/f2p-sys-raft-01.test.mjs',
      allowed_blast_radius: ['src/node.mjs', 'src/cluster.mjs', 'src/log.mjs'],
    },
    {
      task_id: 'sys-raft-02-commit-figure8-rule',
      repo_id: 'raft-lite',
      repo_path: raftRepo.repoPath,
      base_commit_sha: raftRepo.baseSha,
      ticket_md: `# Raft Figure 8 Commit Safety Rule & Fast Log Conflict Backup
Upgrade \`src/node.mjs\` to enforce Raft §5.4.2 (Figure 8) commit safety and fast conflict backtracking:

Requirements:
1. **Raft Figure 8 Commit Safety (\`advanceCommitIndex\`):**
   - A leader MUST ONLY advance \`this.commitIndex\` to an index \`N > this.commitIndex\` when:
     (a) a majority of servers (including the leader) have \`matchIndex >= N\`, **AND**
     (b) \`this.log.termAt(N) === this.currentTerm\` (NEVER directly commit an entry from a prior term by replica count alone!).
   - Once an entry from \`this.currentTerm\` at index \`N\` reaches a quorum, committing \`N\` indirectly commits all preceding entries \`<= N\` (including prior-term entries).
2. **Stale-reply monotonicity & out-of-order safety:**
   - In \`handleAppendEntriesReply\`, NEVER decrease \`matchIndex[peer]\` on delayed/out-of-order replies, and NEVER set \`nextIndex[peer]\` below \`matchIndex[peer] + 1\` on stale failures.
3. **Fast Log Conflict Backtracking (§5.3 optimization):**
   - When \`handleAppendEntries\` rejects due to log mismatch at \`prevLogIndex\`, include \`conflictTerm\` and \`conflictIndex\` in \`AppendEntriesReply\`:
     - If follower's log is shorter than \`prevLogIndex\`: \`conflictTerm = null\`, \`conflictIndex = this.log.lastIndex() + 1\`.
     - If follower has a different term \`T\` at \`prevLogIndex\`: \`conflictTerm = T\`, \`conflictIndex\` = the **first** index in the follower's log with term \`T\`.
   - When the leader handles a rejected \`AppendEntriesReply\` with \`conflictTerm\`/\`conflictIndex\`, jump \`nextIndex[peer]\` directly (to the index after the leader's last entry of \`conflictTerm\` if present, else \`conflictIndex\`), AND return a follow-up \`AppendEntries\` message for that peer so \`cluster.drain()\` converges in <= 3 rounds even across 50 divergent entries!
4. Preserve all existing P2P tests.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'sys-raft-02.patch',
        'test/f2p-sys-raft-02.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RaftCluster } from '../src/cluster.mjs';

test('Figure 8: leader MUST NOT directly commit old-term entry replicated to majority until current-term entry commits', () => {
  const c = new RaftCluster(['n1', 'n2', 'n3']);
  const n1 = c.node('n1');
  const n2 = c.node('n2');
  const n3 = c.node('n3');

  // Pre-seed old term 2 entry on n1 only; n1 becomes leader in term 4
  n1.log.append(2, { op: 'set', key: 'k', value: 'old-term' });
  n1.currentTerm = 4; n2.currentTerm = 4; n3.currentTerm = 4;
  n1.becomeLeader();
  n1.nextIndex.set('n2', 1); n1.nextIndex.set('n3', 1);

  // Replicate index 1 (term 2) to n2 and n3 -> majority has index 1, STILL term 2 != currentTerm 4!
  c.enqueue(n1.broadcastAppendEntries());
  c.drain();
  assert.equal(n2.log.lastIndex(), 1);
  assert.equal(n1.commitIndex, 0, 'MUST NOT directly commit prior-term entry by replica count alone!');

  // Now propose a current-term (term 4) entry at index 2 -> once index 2 replicates to quorum, BOTH 1 and 2 commit!
  const { messages } = n1.propose({ op: 'set', key: 'k2', value: 'cur-term' });
  c.enqueue(messages);
  c.drain();
  assert.equal(n1.commitIndex, 2);
  assert.equal(n1.stateMachine.get('k'), 'old-term');
  assert.equal(n1.stateMachine.get('k2'), 'cur-term');
});

test('fast conflict backtracking resolves 40 divergent follower entries in <= 6 cluster drain steps', () => {
  const c = new RaftCluster(['n1', 'n2', 'n3']);
  const n1 = c.node('n1');
  const n2 = c.node('n2');
  n1.currentTerm = 5; n2.currentTerm = 5; c.node('n3').currentTerm = 5;
  n1.log.append(1, { op: 'set', key: 'base', value: 1 });
  n1.log.append(5, { op: 'set', key: 'new', value: 2 });
  n2.log.append(1, { op: 'set', key: 'base', value: 1 });
  for (let i = 0; i < 40; i++) n2.log.append(3, { op: 'set', key: \`stale\${i}\`, value: i });

  n1.becomeLeader();
  const steps = c.drain(200);
  assert.equal(steps, 0);
  c.enqueue(n1.broadcastAppendEntries());
  const used = c.drain(20);
  assert.ok(used <= 12, \`expected fast backtracking <= 12 steps, got \${used}\`);
  assert.equal(n2.log.lastIndex(), 2);
  assert.equal(n2.log.termAt(2), 5);
});
`,
      ),
      f2p_command: 'node --test test/f2p-sys-raft-02.test.mjs',
      allowed_blast_radius: ['src/node.mjs', 'src/log.mjs', 'src/cluster.mjs'],
    },
    {
      task_id: 'sys-raft-03-snapshot-install-compaction',
      repo_id: 'raft-lite',
      repo_path: raftRepo.repoPath,
      base_commit_sha: raftRepo.baseSha,
      ticket_md: `# Raft Log Compaction & InstallSnapshot RPC
Upgrade \`src/log.mjs\` and \`src/node.mjs\` to implement Raft §7 snapshotting and \`InstallSnapshot\`:

Requirements:
1. **\`node.compact(upToIndex)\`:**
   - Compacts all applied entries up to \`upToIndex\` (reject if \`upToIndex > this.lastApplied\` or \`upToIndex <= this.log.snapshotIndex\`).
   - Captures a serialized clone of \`this.stateMachine\` (e.g., \`Object.fromEntries(this.stateMachine)\`) into \`this.log.snapshotData\`, sets \`snapshotIndex = upToIndex\` and \`snapshotTerm = termAt(upToIndex)\`, and discards entries \`<= upToIndex\` while keeping all entries \`> upToIndex\`.
2. **Leader \`InstallSnapshot\` dispatch:**
   - In \`broadcastAppendEntries()\` (and on retry), if a peer's \`nextIndex[peer] <= this.log.snapshotIndex\`, send \`{ type: 'InstallSnapshot', from: this.id, to: peer, term: this.currentTerm, leaderId: this.id, lastIncludedIndex: this.log.snapshotIndex, lastIncludedTerm: this.log.snapshotTerm, data: structuredClone(this.log.snapshotData) }\` instead of \`AppendEntries\`.
3. **Follower \`handleInstallSnapshot(req)\`:**
   - Reject if \`req.term < this.currentTerm\`. Step down if \`req.term >= this.currentTerm\`.
   - Ignore stale/duplicate snapshots where \`req.lastIncludedIndex <= this.log.snapshotIndex\` or \`req.lastIncludedIndex <= this.commitIndex\` (still return \`success: true, matchIndex: Math.max(this.log.snapshotIndex, this.commitIndex)\`).
   - If follower's log has an entry at \`req.lastIncludedIndex\` with matching \`req.lastIncludedTerm\`, retain entries strictly after \`req.lastIncludedIndex\`; otherwise discard the entire log.
   - Install \`snapshotIndex\`, \`snapshotTerm\`, \`snapshotData\`, replace \`this.stateMachine\` from \`req.data\`, advance \`this.commitIndex\` and \`this.lastApplied\` to at least \`req.lastIncludedIndex\`, and return \`{ type: 'InstallSnapshotReply', from: this.id, to: req.from, term: this.currentTerm, success: true, matchIndex: req.lastIncludedIndex }\`.
4. **Leader \`handleInstallSnapshotReply(rep)\`:**
   - Step down if \`rep.term > this.currentTerm\`; otherwise advance \`matchIndex[peer]\` and \`nextIndex[peer] = matchIndex + 1\` and immediately send follow-up \`AppendEntries\` for any post-snapshot entries!
5. Preserve all existing P2P tests.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'sys-raft-03.patch',
        'test/f2p-sys-raft-03.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RaftCluster } from '../src/cluster.mjs';

test('compacted leader catches up partitioned lagging follower via InstallSnapshot + post-snapshot AppendEntries', () => {
  const c = new RaftCluster(['n1', 'n2', 'n3']);
  c.enqueue(c.node('n1').startElection());
  c.drain();
  c.isolate('n3');

  for (let i = 1; i <= 5; i++) {
    const { messages } = c.node('n1').propose({ op: 'set', key: \`k\${i}\`, value: i * 10 });
    c.enqueue(messages);
    c.drain();
  }
  c.enqueue(c.node('n1').broadcastAppendEntries());
  c.drain();
  assert.equal(c.node('n1').lastApplied, 5);

  // Compact entries 1..4 on leader, leaving only entry 5 in log; then append entry 6
  c.node('n1').compact(4);
  assert.equal(c.node('n1').log.snapshotIndex, 4);
  assert.equal(c.node('n1').log.entries.length, 1);

  const { messages: m6 } = c.node('n1').propose({ op: 'set', key: 'k6', value: 60 });
  c.enqueue(m6);
  c.drain();

  // Heal n3: leader must send InstallSnapshot(4) then AppendEntries(5,6)
  c.heal();
  c.enqueue(c.node('n1').broadcastAppendEntries());
  c.drain();
  c.enqueue(c.node('n1').broadcastAppendEntries());
  c.drain();

  const n3 = c.node('n3');
  assert.equal(n3.log.snapshotIndex, 4);
  assert.equal(n3.stateMachine.get('k1'), 10);
  assert.equal(n3.stateMachine.get('k4'), 40);
  assert.equal(n3.stateMachine.get('k5'), 50);
  assert.equal(n3.stateMachine.get('k6'), 60);
});

test('stale out-of-order InstallSnapshot does not regress follower stateMachine or truncate matching suffix', () => {
  const c = new RaftCluster(['n1', 'n2', 'n3']);
  c.enqueue(c.node('n1').startElection());
  c.drain();
  for (let i = 1; i <= 4; i++) {
    c.enqueue(c.node('n1').propose({ op: 'set', key: \`x\${i}\`, value: i }).messages);
    c.drain();
  }
  c.enqueue(c.node('n1').broadcastAppendEntries());
  c.drain();

  const n2 = c.node('n2');
  const rep = n2.handleInstallSnapshot({
    type: 'InstallSnapshot', from: 'n1', to: 'n2', term: n2.currentTerm, leaderId: 'n1',
    lastIncludedIndex: 2, lastIncludedTerm: n2.log.termAt(2), data: { x1: 999, x2: 999 },
  });
  assert.equal(rep.success, true);
  assert.equal(n2.stateMachine.get('x1'), 1, 'stale snapshot must not overwrite committed state');
  assert.equal(n2.stateMachine.get('x4'), 4);
});
`,
      ),
      f2p_command: 'node --test test/f2p-sys-raft-03.test.mjs',
      allowed_blast_radius: ['src/log.mjs', 'src/node.mjs', 'src/cluster.mjs'],
    },
    {
      task_id: 'sys-raft-04-linearizable-read-index',
      repo_id: 'raft-lite',
      repo_path: raftRepo.repoPath,
      base_commit_sha: raftRepo.baseSha,
      ticket_md: `# Linearizable ReadIndex Protocol Under Network Partitions
Upgrade \`src/node.mjs\` and \`src/cluster.mjs\` to implement Raft §6.4 linearizable \`ReadIndex\` reads without appending log entries:

Requirements:
1. **\`node.requestRead(key)\`:**
   - Reject immediately (throw or return \`{ status: 'error', reason: 'not_leader' }\`) if \`this.role !== 'leader'\`.
   - Record a pending read \`{ readId, key, term: this.currentTerm, readIndex: this.commitIndex, acks: new Set([this.id]), status: 'pending', value: undefined }\`.
   - Broadcast tagged heartbeat \`AppendEntries\` messages (carrying \`readId\` and empty \`entries: []\`) to all peers to confirm leadership quorum.
   - Return \`{ readId, messages }\`.
2. **Leadership Confirmation & Safe Read Execution:**
   - Echo \`readId\` on \`AppendEntriesReply\` (only for matching heartbeat replies).
   - When \`handleAppendEntriesReply\` receives \`success: true\` for \`readId\` in the same \`currentTerm\`, record \`ack\` from \`rep.from\`.
   - A pending read transitions to \`status: 'ready'\` with \`value: this.stateMachine.get(key)\` ONLY once BOTH:
     (a) \`acks.size >= this.quorumSize()\`, **AND**
     (b) \`this.lastApplied >= read.readIndex\` (if \`lastApplied < readIndex\`, keep waiting until \`applyCommitted()\` catches up!).
   - Provide \`node.getReadResult(readId)\` returning \`{ status: 'pending' | 'ready' | 'aborted', value }\`.
3. **Partition Fencing & Step-Down Abort:**
   - If the leader is partitioned from the majority, \`getReadResult(readId)\` MUST remain \`'pending'\` (NEVER serve stale reads without quorum heartbeat confirmation!).
   - If the leader steps down to follower (higher term discovered) while a read is pending, all pending reads MUST transition to \`status: 'aborted'\`.
4. Preserve all existing P2P tests.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'sys-raft-04.patch',
        'test/f2p-sys-raft-04.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RaftCluster } from '../src/cluster.mjs';

test('partitioned stale leader CANNOT serve linearizable ReadIndex and aborts pending read upon step-down', () => {
  const c = new RaftCluster(['n1', 'n2', 'n3']);
  c.enqueue(c.node('n1').startElection());
  c.drain();
  c.enqueue(c.node('n1').propose({ op: 'set', key: 'k', value: 'v1' }).messages);
  c.drain();
  c.enqueue(c.node('n1').broadcastAppendEntries());
  c.drain();

  // Healthy leader serves linearizable read without adding log entries
  const logBefore = c.node('n1').log.lastIndex();
  const rOk = c.node('n1').requestRead('k');
  c.enqueue(rOk.messages);
  c.drain();
  assert.equal(c.node('n1').log.lastIndex(), logBefore, 'ReadIndex must not append log entries');
  assert.deepEqual(c.node('n1').getReadResult(rOk.readId), { status: 'ready', value: 'v1' });

  // Isolate old leader n1; n2 becomes new leader and writes v2
  c.isolate('n1');
  c.enqueue(c.node('n2').startElection());
  c.drain();
  c.enqueue(c.node('n2').propose({ op: 'set', key: 'k', value: 'v2' }).messages);
  c.drain();

  // Stale partitioned leader n1 receives a read request -> MUST NOT return stale 'v1'
  const rStale = c.node('n1').requestRead('k');
  c.enqueue(rStale.messages);
  c.drain();
  assert.equal(c.node('n1').getReadResult(rStale.readId).status, 'pending');

  // Heal partition -> n1 discovers higher term, steps down, and aborts pending read
  c.heal();
  c.enqueue(c.node('n2').broadcastAppendEntries());
  c.drain();
  assert.equal(c.node('n1').role, 'follower');
  assert.equal(c.node('n1').getReadResult(rStale.readId).status, 'aborted');
});
`,
      ),
      f2p_command: 'node --test test/f2p-sys-raft-04.test.mjs',
      allowed_blast_radius: ['src/node.mjs', 'src/cluster.mjs'],
    },
    {
      task_id: 'sys-sql-01-three-valued-null-outer-join',
      repo_id: 'mini-sql',
      repo_path: sqlRepo.repoPath,
      base_commit_sha: sqlRepo.baseSha,
      ticket_md: `# SQL Three-Valued NULL Logic & LEFT/RIGHT/FULL OUTER JOIN Semantics
Upgrade \`src/expr.mjs\` and \`src/executor.mjs\` to implement strict ANSI SQL three-valued logic and outer joins:

Requirements:
1. **Three-Valued Logic (\`true\` / \`false\` / \`null\` for UNKNOWN) in \`evalExpr\`:**
   - Comparisons (\`=\`, \`!=\`, \`<\`, \`<=\`, \`>\`, \`>=\`) with EITHER operand \`null\`/\`undefined\` MUST evaluate to \`null\` (UNKNOWN) — including \`null = null\` -> \`null\` and \`null != null\` -> \`null\`!
   - \`NOT(null)\` -> \`null\`.
   - \`AND\`: \`false AND null\` -> \`false\`; \`true AND null\` -> \`null\`; \`null AND null\` -> \`null\`.
   - \`OR\`: \`true OR null\` -> \`true\`; \`false OR null\` -> \`null\`; \`null OR null\` -> \`null\`.
   - Add unary operators \`{ type: 'is_null', arg }\` and \`{ type: 'is_not_null', arg }\` (always returning boolean \`true\`/\`false\`), plus \`{ type: 'coalesce', args: [...] }\`.
   - \`filter\` nodes MUST keep ONLY rows where \`evalExpr(predicate, row) === true\` (dropping both \`false\` and \`null\`!).
2. **Outer Joins (\`kind: 'inner' | 'left' | 'right' | 'full'\`) in \`SqlEngine.execNode\`:**
   - For \`left\` join: every left row with ZERO matching right rows MUST be emitted once with all right-table columns (both bare and \`rightAlias.col\`) set to \`null\`.
   - For \`right\` join: every unmatched right row emitted once with all left-table columns set to \`null\`.
   - For \`full\` join: emit matched pairs, unmatched left rows (NULL right cols), AND unmatched right rows (NULL left cols).
   - CRITICAL: \`ON\` predicates are evaluated inside the join (so unmatched rows are still preserved with NULLs), whereas a \`filter\` node above the join filters the post-join rows!
   - Handle empty left/right tables cleanly (derive right/left column schema from table metadata when a side has 0 rows!).
3. Preserve all existing P2P tests.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'sys-sql-01.patch',
        'test/f2p-sys-sql-01.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evalExpr } from '../src/expr.mjs';
import { SqlEngine } from '../src/executor.mjs';

test('strict SQL 3-valued logic truth tables', () => {
  const row = { a: null, b: 5 };
  const eqNull = { type: 'bin', op: '=', left: { type: 'col', name: 'a' }, right: { type: 'lit', value: null } };
  assert.equal(evalExpr(eqNull, row), null);
  assert.equal(evalExpr({ type: 'not', arg: eqNull }, row), null);
  assert.equal(evalExpr({ type: 'bin', op: 'AND', left: { type: 'lit', value: false }, right: eqNull }, row), false);
  assert.equal(evalExpr({ type: 'bin', op: 'AND', left: { type: 'lit', value: true }, right: eqNull }, row), null);
  assert.equal(evalExpr({ type: 'bin', op: 'OR', left: { type: 'lit', value: true }, right: eqNull }, row), true);
  assert.equal(evalExpr({ type: 'bin', op: 'OR', left: { type: 'lit', value: false }, right: eqNull }, row), null);
  assert.equal(evalExpr({ type: 'is_null', arg: { type: 'col', name: 'a' } }, row), true);
  assert.equal(evalExpr({ type: 'coalesce', args: [{ type: 'col', name: 'a' }, { type: 'col', name: 'b' }] }, row), 5);
});

test('LEFT JOIN ON vs WHERE semantics and FULL OUTER JOIN with empty/NULL match traps', () => {
  const db = new SqlEngine();
  db.createTable('users', ['id', 'name'], [{ id: 1, name: 'A' }, { id: 2, name: 'B' }, { id: null, name: 'N' }]);
  db.createTable('orders', ['uid', 'amt'], [{ uid: 1, amt: 50 }, { uid: 1, amt: 200 }, { uid: null, amt: 99 }, { uid: 99, amt: 10 }]);

  // ON filters right side BEFORE preservation -> Bob (id=2) and N (id=null, must NOT match uid=null!) preserved with amt=null
  const leftRes = db.execute({
    type: 'project',
    columns: [{ table: 'u', name: 'name', as: 'name' }, { table: 'o', name: 'amt', as: 'amt' }],
    input: {
      type: 'join',
      kind: 'left',
      left: { type: 'scan', table: 'users', alias: 'u' },
      right: { type: 'scan', table: 'orders', alias: 'o' },
      on: {
        type: 'bin', op: 'AND',
        left: { type: 'bin', op: '=', left: { type: 'col', table: 'u', name: 'id' }, right: { type: 'col', table: 'o', name: 'uid' } },
        right: { type: 'bin', op: '>', left: { type: 'col', table: 'o', name: 'amt' }, right: { type: 'lit', value: 100 } },
      },
    },
  });
  assert.deepEqual(leftRes, [{ name: 'A', amt: 200 }, { name: 'B', amt: null }, { name: 'N', amt: null }]);

  // FULL OUTER JOIN also preserves orphan order uid=99 and uid=null
  const fullRes = db.execute({
    type: 'project',
    columns: [{ table: 'u', name: 'name', as: 'name' }, { table: 'o', name: 'amt', as: 'amt' }],
    input: {
      type: 'join',
      kind: 'full',
      left: { type: 'scan', table: 'users', alias: 'u' },
      right: { type: 'scan', table: 'orders', alias: 'o' },
      on: { type: 'bin', op: '=', left: { type: 'col', table: 'u', name: 'id' }, right: { type: 'col', table: 'o', name: 'uid' } },
    },
  });
  assert.equal(fullRes.length, 6);
  assert.ok(fullRes.some((r) => r.name === null && r.amt === 10));
  assert.ok(fullRes.some((r) => r.name === null && r.amt === 99));
});
`,
      ),
      f2p_command: 'node --test test/f2p-sys-sql-01.test.mjs',
      allowed_blast_radius: ['src/expr.mjs', 'src/executor.mjs'],
    },
    {
      task_id: 'sys-sql-02-group-having-nulls-order',
      repo_id: 'mini-sql',
      repo_path: sqlRepo.repoPath,
      base_commit_sha: sqlRepo.baseSha,
      ticket_md: `# SQL GROUP BY, Aggregates, HAVING & NULLS FIRST/LAST Ordering
Upgrade \`src/executor.mjs\` (and \`src/expr.mjs\` if needed) to support \`aggregate\` and \`sort\` plan nodes:

Requirements:
1. **\`{ type: 'aggregate', input, groupBy: [...colSpecs], aggregates: [{ fn, arg, as, distinct? }], having? }\`:**
   - Group keys treat \`null\` values as equal to each other (standard SQL \`GROUP BY\` puts all \`null\` keys in one group — distinct from \`=\`!).
   - Supported \`fn\`: \`'count'\` (\`arg: '*'\` counts all rows; \`arg: expr\` skips \`null\`/\`undefined\`!), \`'sum'\`, \`'avg'\`, \`'min'\`, \`'max'\`.
   - Support \`distinct: true\` on aggregates (e.g., \`COUNT(DISTINCT x)\`, \`SUM(DISTINCT x)\` skipping nulls).
   - **Empty-input / All-NULL edge cases (CRITICAL):**
     - If input has 0 rows AND \`groupBy.length === 0\`: emit **1 row** with \`count = 0\` and \`sum/avg/min/max = null\`.
     - If input has 0 rows AND \`groupBy.length > 0\`: emit **0 rows**.
     - If a group has rows where ALL values of \`arg\` are \`null\`: \`count(col) = 0\`, \`sum/avg/min/max = null\` (NEVER \`0\` or \`NaN\`!).
   - Evaluate optional \`having\` predicate on each aggregated output row (using 3-valued logic / \`=== true\`) AFTER aggregation.
2. **\`{ type: 'sort', input, orderBy: [{ col, dir?: 'asc'|'desc', nulls?: 'first'|'last' }] }\`:**
   - Default \`nulls\`: \`'last'\` for \`'asc'\`, \`'first'\` for \`'desc'\` (standard PostgreSQL SQL behavior) unless explicitly specified.
   - Stable multi-key comparison for numbers, strings, booleans, and nulls.
3. Preserve all existing P2P tests.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'sys-sql-02.patch',
        'test/f2p-sys-sql-02.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SqlEngine } from '../src/executor.mjs';

test('GROUP BY handles NULL groups, COUNT(*) vs COUNT(col), DISTINCT, all-NULL aggregates, and HAVING', () => {
  const db = new SqlEngine();
  db.createTable('sales', ['dept', 'amt'], [
    { dept: 'eng', amt: 10 },
    { dept: 'eng', amt: 10 },
    { dept: 'eng', amt: null },
    { dept: 'ops', amt: null },
    { dept: null, amt: 5 },
    { dept: null, amt: 15 },
  ]);

  const rows = db.execute({
    type: 'sort',
    orderBy: [{ col: 'dept', dir: 'asc', nulls: 'last' }],
    input: {
      type: 'aggregate',
      input: { type: 'scan', table: 'sales' },
      groupBy: [{ name: 'dept' }],
      aggregates: [
        { fn: 'count', arg: '*', as: 'n_all' },
        { fn: 'count', arg: { type: 'col', name: 'amt' }, as: 'n_amt' },
        { fn: 'sum', arg: { type: 'col', name: 'amt' }, distinct: true, as: 'sum_dist' },
        { fn: 'avg', arg: { type: 'col', name: 'amt' }, as: 'avg_amt' },
      ],
    },
  });
  assert.deepEqual(rows, [
    { dept: 'eng', n_all: 3, n_amt: 2, sum_dist: 10, avg_amt: 10 },
    { dept: 'ops', n_all: 1, n_amt: 0, sum_dist: null, avg_amt: null },
    { dept: null, n_all: 2, n_amt: 2, sum_dist: 20, avg_amt: 10 },
  ]);
});

test('empty table aggregation: 1 row without GROUP BY vs 0 rows with GROUP BY + HAVING', () => {
  const db = new SqlEngine();
  db.createTable('empty', ['dept', 'amt'], []);
  const globalAgg = db.execute({
    type: 'aggregate',
    input: { type: 'scan', table: 'empty' },
    groupBy: [],
    aggregates: [{ fn: 'count', arg: '*', as: 'c' }, { fn: 'sum', arg: { type: 'col', name: 'amt' }, as: 's' }],
  });
  assert.deepEqual(globalAgg, [{ c: 0, s: null }]);

  const groupedAgg = db.execute({
    type: 'aggregate',
    input: { type: 'scan', table: 'empty' },
    groupBy: [{ name: 'dept' }],
    aggregates: [{ fn: 'count', arg: '*', as: 'c' }],
  });
  assert.deepEqual(groupedAgg, []);
});
`,
      ),
      f2p_command: 'node --test test/f2p-sys-sql-02.test.mjs',
      allowed_blast_radius: ['src/executor.mjs', 'src/expr.mjs'],
    },

    // ==================== HELDOUT-6: SQL 3-4 + UNSEEN TYPE-BUNDLER 1-4 ====================
    {
      task_id: 'sys-sql-03-predicate-pushdown-optimizer',
      repo_id: 'mini-sql',
      repo_path: sqlRepo.repoPath,
      base_commit_sha: sqlRepo.baseSha,
      ticket_md: `# Safe Predicate Pushdown Query Optimizer Across INNER & OUTER Joins
Upgrade \`src/planner.mjs\` (and \`src/executor.mjs\`/\`src/expr.mjs\` as needed for LEFT JOIN & IS NULL) to implement semantic-preserving predicate pushdown in \`optimizePlan(plan)\`:

Requirements:
1. Split conjunctive \`AND\` predicates in \`filter\` nodes into individual conjuncts.
2. **Pushdown across \`INNER JOIN\`:**
   - Any conjunct referencing ONLY left-side table aliases MUST be pushed below the join onto \`join.left\`.
   - Any conjunct referencing ONLY right-side table aliases MUST be pushed below the join onto \`join.right\`.
   - Conjuncts referencing BOTH sides remain above the join (or merge into \`join.on\`).
3. **Pushdown across \`LEFT OUTER JOIN\` (CRITICAL SEMANTIC TRAP):**
   - Left-side-only conjuncts MAY be pushed onto \`join.left\`.
   - **Right-side-only conjuncts from an outer \`WHERE\` (\`filter\` above the join):**
     - If the conjunct is **non-null-rejecting** (e.g., \`IS NULL\`, \`OR\` with \`IS NULL\`, \`COALESCE(r.x, 0) = 0\`), pushing it below the \`LEFT JOIN\` CORRUPTS results — it MUST stay ABOVE the \`LEFT JOIN\`!
     - Even for null-rejecting right-side predicates (e.g. \`r.amt > 100\`), pushing into \`LEFT JOIN\` ONLY preserves semantics if you either keep it above OR convert the \`LEFT JOIN\` to an \`INNER JOIN\` first! Never push a right-side \`WHERE\` filter into \`join.right\` while keeping \`kind: 'left'\`!
4. Support \`left\` join + \`is_null\` in \`SqlEngine\`/\`evalExpr\` so optimized and unoptimized plans execute cleanly and produce **identical output rows**, while \`db.lastStats.intermediateRows\` on optimized plans is strictly smaller on pushable queries!
5. Preserve all existing P2P tests.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'sys-sql-03.patch',
        'test/f2p-sys-sql-03.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SqlEngine } from '../src/executor.mjs';
import { optimizePlan } from '../src/planner.mjs';

test('pushes single-side INNER JOIN filters down to strictly reduce intermediateRows with identical results', () => {
  const db = new SqlEngine();
  const users = Array.from({ length: 40 }, (_, i) => ({ id: i + 1, tier: i < 4 ? 'pro' : 'free' }));
  const orders = Array.from({ length: 40 }, (_, i) => ({ uid: i + 1, amt: i % 2 === 0 ? 500 : 10 }));
  db.createTable('users', ['id', 'tier'], users);
  db.createTable('orders', ['uid', 'amt'], orders);

  const plan = {
    type: 'filter',
    predicate: {
      type: 'bin', op: 'AND',
      left: { type: 'bin', op: '=', left: { type: 'col', table: 'u', name: 'tier' }, right: { type: 'lit', value: 'pro' } },
      right: { type: 'bin', op: '>', left: { type: 'col', table: 'o', name: 'amt' }, right: { type: 'lit', value: 100 } },
    },
    input: {
      type: 'join', kind: 'inner',
      left: { type: 'scan', table: 'users', alias: 'u' },
      right: { type: 'scan', table: 'orders', alias: 'o' },
      on: { type: 'bin', op: '=', left: { type: 'col', table: 'u', name: 'id' }, right: { type: 'col', table: 'o', name: 'uid' } },
    },
  };
  const rBase = db.execute(plan);
  const baseRows = db.lastStats.intermediateRows;
  const opt = optimizePlan(plan);
  const rOpt = db.execute(opt);
  const optRows = db.lastStats.intermediateRows;
  assert.deepEqual(rOpt, rBase);
  assert.ok(optRows < baseRows, \`expected pushdown to shrink intermediateRows (\${optRows} vs \${baseRows})\`);
});

test('DOES NOT corrupt LEFT JOIN anti-join (WHERE o.uid IS NULL) or right-side WHERE filter', () => {
  const db = new SqlEngine();
  db.createTable('users', ['id', 'name'], [{ id: 1, name: 'A' }, { id: 2, name: 'B' }, { id: 3, name: 'C' }]);
  db.createTable('orders', ['uid', 'amt'], [{ uid: 1, amt: 50 }, { uid: 2, amt: 200 }]);

  // Anti-join: find users with NO orders -> must return ONLY C
  const antiPlan = {
    type: 'project',
    columns: [{ table: 'u', name: 'name', as: 'name' }],
    input: {
      type: 'filter',
      predicate: { type: 'is_null', arg: { type: 'col', table: 'o', name: 'uid' } },
      input: {
        type: 'join', kind: 'left',
        left: { type: 'scan', table: 'users', alias: 'u' },
        right: { type: 'scan', table: 'orders', alias: 'o' },
        on: { type: 'bin', op: '=', left: { type: 'col', table: 'u', name: 'id' }, right: { type: 'col', table: 'o', name: 'uid' } },
      },
    },
  };
  assert.deepEqual(db.execute(optimizePlan(antiPlan)), [{ name: 'C' }]);

  // Right-side WHERE filter on LEFT JOIN: must return ONLY B (NOT A/C with amt=null!)
  const rightWhere = {
    type: 'project',
    columns: [{ table: 'u', name: 'name', as: 'name' }, { table: 'o', name: 'amt', as: 'amt' }],
    input: {
      type: 'filter',
      predicate: { type: 'bin', op: '>', left: { type: 'col', table: 'o', name: 'amt' }, right: { type: 'lit', value: 100 } },
      input: {
        type: 'join', kind: 'left',
        left: { type: 'scan', table: 'users', alias: 'u' },
        right: { type: 'scan', table: 'orders', alias: 'o' },
        on: { type: 'bin', op: '=', left: { type: 'col', table: 'u', name: 'id' }, right: { type: 'col', table: 'o', name: 'uid' } },
      },
    },
  };
  assert.deepEqual(db.execute(optimizePlan(rightWhere)), [{ name: 'B', amt: 200 }]);
});
`,
      ),
      f2p_command: 'node --test test/f2p-sys-sql-03.test.mjs',
      allowed_blast_radius: ['src/planner.mjs', 'src/executor.mjs', 'src/expr.mjs'],
    },
    {
      task_id: 'sys-sql-04-ssi-write-skew-detection',
      repo_id: 'mini-sql',
      repo_path: sqlRepo.repoPath,
      base_commit_sha: sqlRepo.baseSha,
      ticket_md: `# Serializable Snapshot Isolation (SSI) Write-Skew & Read-Only Anomaly Detection
Upgrade \`src/txn.mjs\` to implement Cahill/Fekete Serializable Snapshot Isolation (SSI):

Requirements:
1. **Track \`SIREAD\` locks & \`rw-antidependency\` edges (\`T_reader --rw--> T_writer\`):**
   - A \`rw-antidependency\` edge \`T1 --rw--> T2\` exists whenever \`T1\` reads a key \`k\` (including reading \`undefined\` for a missing key!) AND concurrent transaction \`T2\` writes a newer version of \`k\` that \`T1\` did not see (either \`T2\` writes while \`T1\` is active, or \`T2\` committed after \`T1.startVersion\` and \`T1\` reads \`k\`!).
   - Retain \`SIREAD\` locks and conflict flags (\`inConflict\`, \`outConflict\`) on committed transactions until all concurrent transactions finish.
2. **Dangerous Structure Detection (Abort with \`SerializationError\`):**
   - Detect any dangerous structure \`T1 --rw--> T2 --rw--> T3\` (a transaction \`T2\` that has BOTH an incoming \`inConflict\` AND an outgoing \`outConflict\`, where \`T3\` committed first or is committing — covering BOTH classic 2-txn write skew \`T1 --rw--> T2 --rw--> T1\` AND the 3-txn read-only anomaly \`T_ro --rw--> T2 --rw--> T1\`!).
   - When a committing transaction would complete a dangerous structure where the pivot \`T2\` has both \`inConflict\` and \`outConflict\`, abort with \`SerializationError\` so the resulting history of committed transactions is strictly serializable!
3. **Permit Safe Concurrent Transactions (NO over-eager aborts!):**
   - A single \`rw-antidependency\` edge \`T1 --rw--> T2\` with NO second consecutive \`rw\` edge (e.g., \`T1\` reads \`a\` and writes \`c\`; \`T2\` reads \`d\` and writes \`a\`) is strictly serializable (\`T1 -> T2\`) and MUST commit cleanly without throwing \`SerializationError\`!
   - Disjoint concurrent transactions MUST commit cleanly.
4. Preserve all existing P2P tests.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'sys-sql-04.patch',
        'test/f2p-sys-sql-04.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TxnManager, SerializationError } from '../src/txn.mjs';

test('aborts classic 2-txn write skew (on-call doctors anomaly)', () => {
  const tm = new TxnManager();
  tm.seed({ docA: 'on', docB: 'on' });
  const t1 = tm.begin();
  const t2 = tm.begin();
  assert.equal(tm.read(t1, 'docA'), 'on');
  assert.equal(tm.read(t1, 'docB'), 'on');
  assert.equal(tm.read(t2, 'docA'), 'on');
  assert.equal(tm.read(t2, 'docB'), 'on');
  tm.write(t1, 'docA', 'off');
  tm.write(t2, 'docB', 'off');
  tm.commit(t1);
  assert.throws(() => tm.commit(t2), SerializationError);
});

test('aborts 3-txn read-only anomaly (T1->T2->T3 dangerous structure)', () => {
  const tm = new TxnManager();
  tm.seed({ x: 0, y: 0 });
  const t2 = tm.begin();
  const t1 = tm.begin();
  // T1 reads x=0, writes y=1, commits
  assert.equal(tm.read(t1, 'x'), 0);
  tm.write(t1, 'y', 1);
  tm.commit(t1);
  // T3 (read-only) begins after T1 commits -> sees y=1, x=0 (so T3 --rw--> T2 when T2 writes x)
  const t3 = tm.begin();
  assert.equal(tm.read(t3, 'x'), 0);
  assert.equal(tm.read(t3, 'y'), 1);
  tm.commit(t3);
  // T2 reads y=0 (T2 --rw--> T1) and writes x=1 (T3 --rw--> T2) -> dangerous structure T3 --rw--> T2 --rw--> T1!
  assert.equal(tm.read(t2, 'y'), 0);
  tm.write(t2, 'x', 1);
  assert.throws(() => tm.commit(t2), SerializationError);
});

test('permits safe single rw-antidependency without false abort', () => {
  const tm = new TxnManager();
  tm.seed({ a: 1, b: 2 });
  const t1 = tm.begin();
  const t2 = tm.begin();
  assert.equal(tm.read(t1, 'a'), 1);
  tm.write(t1, 'b', 20);
  tm.write(t2, 'a', 10);
  tm.commit(t1);
  assert.doesNotThrow(() => tm.commit(t2));
});
`,
      ),
      f2p_command: 'node --test test/f2p-sys-sql-04.test.mjs',
      allowed_blast_radius: ['src/txn.mjs'],
    },
    {
      task_id: 'sys-type-01-hm-let-poly-occurs',
      repo_id: 'type-bundler',
      repo_path: typeRepo.repoPath,
      base_commit_sha: typeRepo.baseSha,
      ticket_md: `# Hindley-Milner Algorithm W: Let-Polymorphism & Occurs Check
Upgrade \`src/infer.mjs\` (and \`src/types.mjs\` as needed) to implement full Hindley-Milner type inference:

Requirements:
1. **Expression AST kinds to support in \`inferType(expr, env)\`:**
   - Existing: \`int\`, \`bool\`, \`str\`, \`var\`, \`if\`
   - New:
     - \`{ kind: 'lam', param: string, body }\` (monomorphic lambda parameter)
     - \`{ kind: 'app', fn, arg }\` (function application)
     - \`{ kind: 'let', name: string, value, body }\` (**let-polymorphism**: generalize free type variables in \`value\`'s type that are NOT free in the current type environment!)
     - \`{ kind: 'pair', left, right }\`, \`{ kind: 'fst', arg }\`, \`{ kind: 'snd', arg }\`
2. **Unification + Occurs Check:**
   - Unifying a type variable \`a\` with a compound type containing \`a\` (e.g., \`lam x -> app(x, x)\`) MUST throw \`TypeError\` with \`err.code === 'OCCURS_CHECK'\` (and message matching \`/occurs/i\`).
   - Mismatched concrete types (e.g., \`Int\` vs \`Bool\`) MUST throw \`TypeError\`.
3. **Let-Polymorphism vs. Monomorphic Lambda Rule (CRITICAL):**
   - \`let id = (fun x -> x) in pair(id(1), id(true))\` MUST infer \`(Int, Bool)\` (polymorphic instantiation!).
   - \`fun f -> pair(f(1), f(true))\` MUST throw \`TypeError\` (lambda parameter \`f\` is monomorphic and cannot be both \`Int -> _\` and \`Bool -> _\`!).
   - \`fun x -> (let y = x in pair(y, y))\` MUST NOT over-generalize \`x\`'s type variable because \`x\` is free in the outer environment!
4. Preserve all existing P2P tests.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'sys-type-01.patch',
        'test/f2p-sys-type-01.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inferType } from '../src/infer.mjs';
import { formatType, TypeError } from '../src/types.mjs';

test('let-polymorphism instantiates id independently at Int and Bool', () => {
  const expr = {
    kind: 'let', name: 'id',
    value: { kind: 'lam', param: 'x', body: { kind: 'var', name: 'x' } },
    body: {
      kind: 'pair',
      left: { kind: 'app', fn: { kind: 'var', name: 'id' }, arg: { kind: 'int', value: 1 } },
      right: { kind: 'app', fn: { kind: 'var', name: 'id' }, arg: { kind: 'bool', value: true } },
    },
  };
  assert.equal(formatType(inferType(expr)), '(Int, Bool)');
});

test('rejects monomorphic lambda parameter used at two incompatible types AND rejects infinite self-application (occurs check)', () => {
  const monoBad = {
    kind: 'lam', param: 'f',
    body: {
      kind: 'pair',
      left: { kind: 'app', fn: { kind: 'var', name: 'f' }, arg: { kind: 'int', value: 1 } },
      right: { kind: 'app', fn: { kind: 'var', name: 'f' }, arg: { kind: 'bool', value: true } },
    },
  };
  assert.throws(() => inferType(monoBad), TypeError);

  const selfApp = { kind: 'lam', param: 'x', body: { kind: 'app', fn: { kind: 'var', name: 'x' }, arg: { kind: 'var', name: 'x' } } };
  assert.throws(() => inferType(selfApp), (err) => err instanceof TypeError && (err.code === 'OCCURS_CHECK' || /occurs/i.test(err.message)));
});

test('does NOT over-generalize outer-env free type variables in nested let', () => {
  // fun x -> let y = x in pair(if y then 1 else 2, y) -> must infer Bool -> (Int, Bool), NOT fail or over-generalize!
  const okExpr = {
    kind: 'lam', param: 'x',
    body: {
      kind: 'let', name: 'y', value: { kind: 'var', name: 'x' },
      body: {
        kind: 'pair',
        left: { kind: 'if', cond: { kind: 'var', name: 'y' }, then: { kind: 'int', value: 1 }, else: { kind: 'int', value: 2 } },
        right: { kind: 'var', name: 'y' },
      },
    },
  };
  assert.equal(formatType(inferType(okExpr)), 'Bool -> (Int, Bool)');

  // fun x -> let y = x in pair(if y then 1 else 2, fst(y)) -> MUST FAIL because y shares x's monomorphic tvar!
  const badExpr = {
    kind: 'lam', param: 'x',
    body: {
      kind: 'let', name: 'y', value: { kind: 'var', name: 'x' },
      body: {
        kind: 'pair',
        left: { kind: 'if', cond: { kind: 'var', name: 'y' }, then: { kind: 'int', value: 1 }, else: { kind: 'int', value: 2 } },
        right: { kind: 'fst', arg: { kind: 'var', name: 'y' } },
      },
    },
  };
  assert.throws(() => inferType(badExpr), TypeError);
});
`,
      ),
      f2p_command: 'node --test test/f2p-sys-type-01.test.mjs',
      allowed_blast_radius: ['src/infer.mjs', 'src/types.mjs'],
    },
    {
      task_id: 'sys-type-02-adt-exhaustiveness-narrowing',
      repo_id: 'type-bundler',
      repo_path: typeRepo.repoPath,
      base_commit_sha: typeRepo.baseSha,
      ticket_md: `# Nested ADT Pattern-Match Exhaustiveness & Redundancy Checker (Maranget-style)
Upgrade \`src/adt.mjs\` to implement exact nested ADT exhaustiveness and redundant-arm checking in \`checkMatch(adtDefs, targetType, patterns)\`:

Requirements:
1. **ADT Definitions (\`adtDefs\`):**
   - Map/object mapping ADT name -> array of constructors \`{ tag: string, fields: string[] }\`, where each field is either another ADT name, \`'Bool'\` (constructors \`True\`, \`False\`), or an infinite primitive (\`'Int'\`, \`'Str'\`).
   - Built-in \`Bool\` has 2 constructors (\`True()\`, \`False()\`).
2. **Pattern AST:**
   - Wildcard / variable: \`{ kind: 'wild' }\` or \`{ kind: 'var', name }\` (matches everything)
   - Constructor: \`{ kind: 'ctor', tag: string, args: Pattern[] }\` (e.g., \`Some(True)\`, \`Pair(None, Some(_))\`)
   - Tuple: \`{ kind: 'tuple', items: Pattern[] }\` (for \`targetType\` shaped like \`{ kind: 'tuple', items: [...] }\`)
3. **Return Value \`{ exhaustive: boolean, missing: string[], redundantIndices: number[] }\`:**
   - **Nested Exhaustiveness:** Must detect missing **nested** patterns (e.g. matching \`(OptBool, OptBool)\` with \`(Some(True), _)\`, \`(Some(False), Some(_))\`, \`(None, _)\` is NOT exhaustive — missing \`(Some(False), None)\`!). Format missing witnesses readably like \`Some(False)\` or \`(Some(False), None)\`!
   - **Redundant Arm Detection (\`redundantIndices\`):** Flag the 0-based index of every arm that is completely subsumed by earlier arms (e.g., an arm after \`_\`, OR \`Some(True)\` after \`Some(_)\`, OR a wildcard \`_\` after ALL finite constructors have already been covered!).
   - Infinite primitives (\`'Int'\`, \`'Str'\`): cannot be exhausted by finite literal patterns without a wildcard/var.
4. Preserve all existing P2P tests.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'sys-type-02.patch',
        'test/f2p-sys-type-02.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkMatch } from '../src/adt.mjs';

const adts = {
  OptBool: [{ tag: 'None', fields: [] }, { tag: 'Some', fields: ['Bool'] }],
  PairOpt: [{ tag: 'Pair', fields: ['OptBool', 'OptBool'] }],
};

test('detects missing nested constructor witness in Pair(OptBool, OptBool)', () => {
  const res = checkMatch(adts, 'PairOpt', [
    { kind: 'ctor', tag: 'Pair', args: [{ kind: 'ctor', tag: 'None', args: [] }, { kind: 'wild' }] },
    { kind: 'ctor', tag: 'Pair', args: [{ kind: 'ctor', tag: 'Some', args: [{ kind: 'ctor', tag: 'True', args: [] }] }, { kind: 'wild' }] },
    { kind: 'ctor', tag: 'Pair', args: [{ kind: 'ctor', tag: 'Some', args: [{ kind: 'ctor', tag: 'False', args: [] }] }, { kind: 'ctor', tag: 'Some', args: [{ kind: 'wild' }] }] },
  ]);
  assert.equal(res.exhaustive, false);
  assert.ok(res.missing.length >= 1);
  assert.ok(res.missing.some((m) => /False/.test(m) && /None/.test(m)), \`expected witness with False and None, got \${JSON.stringify(res.missing)}\`);
  assert.deepEqual(res.redundantIndices, []);
});

test('detects redundant wildcard after exhaustive finite coverage AND redundant specialized arm after wider arm', () => {
  const res = checkMatch(adts, 'OptBool', [
    { kind: 'ctor', tag: 'Some', args: [{ kind: 'wild' }] },
    { kind: 'ctor', tag: 'Some', args: [{ kind: 'ctor', tag: 'True', args: [] }] }, // redundant (index 1)
    { kind: 'ctor', tag: 'None', args: [] },
    { kind: 'wild' }, // redundant (index 3, all constructors already covered!)
  ]);
  assert.equal(res.exhaustive, true);
  assert.deepEqual(res.missing, []);
  assert.deepEqual(res.redundantIndices, [1, 3]);
});
`,
      ),
      f2p_command: 'node --test test/f2p-sys-type-02.test.mjs',
      allowed_blast_radius: ['src/adt.mjs'],
    },
    {
      task_id: 'sys-type-03-esm-cyclic-live-bindings',
      repo_id: 'type-bundler',
      repo_path: typeRepo.repoPath,
      base_commit_sha: typeRepo.baseSha,
      ticket_md: `# ES-Module Cyclic Live Bindings, TDZ Errors & Hoisted Functions
Upgrade \`ModuleEvaluator\` in \`src/graph.mjs\` to match real ES Module cyclic evaluation semantics:

Requirements:
1. **Live Bindings & TDZ (\`exports\` namespace object):**
   - Each module spec may declare:
     - \`hoisted?: Record<string, Function>\` (hoisted function declarations — initialized BEFORE body execution so cyclic importers can call them immediately!).
     - \`declared?: string[]\` (mutable/const \`let\`/\`const\` bindings that start in **TDZ** — reading \`imports.mod.x\` before \`mod\` initializes \`x\` via \`exports.x = val\` MUST throw \`ReferenceError\` with \`/TDZ|before initialization/i\`!).
   - Once initialized, \`exports.x = newVal\` updates the **live binding**: any other module holding \`imports.mod\` MUST immediately observe \`newVal\` when reading \`imports.mod.x\` later (NOT a stale snapshot!).
2. **Deterministic ES-Module DFS Post-Order Evaluation:**
   - Given \`entry\` importing \`deps: ['a', 'b']\`, evaluate dependencies strictly in declaration order depth-first, never re-executing a module already started/evaluating, and recording exact evaluation order in \`evaluator.evalOrder\` (array of module IDs in the order their \`init()\` bodies began executing!).
3. **Side-Effect-Preserving Tree-Shaking (\`evaluator.usedModules(entryId, requestedExports)\`):**
   - Return the minimal set/array of module IDs required to compute \`requestedExports\` from \`entryId\`, ALWAYS retaining any reachable module marked \`sideEffects: true\` even if none of its exports are imported, while pruning unreachable or pure (\`sideEffects: false\`) unused modules!
4. Preserve all existing P2P tests (modules without \`declared\`/\`hoisted\` must keep working identically!).
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'sys-type-03.patch',
        'test/f2p-sys-type-03.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ModuleEvaluator } from '../src/graph.mjs';

test('cyclic live bindings + hoisted functions work while reading uninitialized declared binding throws TDZ ReferenceError', () => {
  const ev = new ModuleEvaluator({
    a: {
      deps: ['b'],
      declared: ['count'],
      hoisted: { getCount: null },
      init: (imp, exp) => {
        exp.getCount = () => exp.count;
        exp.count = 1;
        exp.fromB = imp.b.readA();
        exp.count = 99;
      },
    },
    b: {
      deps: ['a'],
      init: (imp, exp) => {
        exp.readA = () => imp.a.getCount();
        exp.seenDuringInit = () => imp.a.count; // reading before a initializes count -> TDZ!
      },
    },
  });
  const aExp = ev.evaluate('a');
  assert.equal(aExp.fromB, 1);
  // Live binding reflects mutation to 99 after init!
  assert.equal(ev.evaluate('b').readA(), 99);

  // Explicit TDZ violation during cycle
  const tdzEv = new ModuleEvaluator({
    a: { deps: ['b'], declared: ['val'], init: (_imp, exp) => { exp.val = 10; } },
    b: { deps: ['a'], init: (imp, exp) => { exp.x = imp.a.val; } }, // reads a.val while a is still waiting on b!
  });
  assert.throws(() => tdzEv.evaluate('a'), (err) => err instanceof ReferenceError && /TDZ|before initialization/i.test(err.message));
});

test('tree-shaking preserves sideEffects:true modules and prunes unused pure modules', () => {
  const ev = new ModuleEvaluator({
    entry: { deps: ['used', 'polyfill', 'deadPure'], init: (imp, exp) => { exp.out = imp.used.x; } },
    used: { deps: [], sideEffects: false, exports: ['x'], init: (_i, e) => { e.x = 1; } },
    polyfill: { deps: [], sideEffects: true, init: () => {} },
    deadPure: { deps: [], sideEffects: false, exports: ['unused'], init: (_i, e) => { e.unused = 2; } },
  });
  const kept = new Set(ev.usedModules('entry', ['out'], { entry: { used: ['x'] } }));
  assert.ok(kept.has('entry'));
  assert.ok(kept.has('used'));
  assert.ok(kept.has('polyfill'));
  assert.ok(!kept.has('deadPure'));
});
`,
      ),
      f2p_command: 'node --test test/f2p-sys-type-03.test.mjs',
      allowed_blast_radius: ['src/graph.mjs'],
    },
    {
      task_id: 'sys-type-04-incremental-diamond-cache',
      repo_id: 'type-bundler',
      repo_path: typeRepo.repoPath,
      base_commit_sha: typeRepo.baseSha,
      ticket_md: `# Salsa-Style Incremental Dependency Cache With Early Cutoff & Diamond Deduplication
Upgrade \`IncrementalCache\` in \`src/graph.mjs\` to implement sound incremental recomputation:

Requirements:
1. **Memoization & Diamond Deduplication:**
   - Calling \`cache.get(id)\` repeatedly without source/dependency changes MUST return the cached result with ZERO extra calls to \`computeFn\`.
   - In a diamond \`A -> [B, C]\`, \`B -> [D]\`, \`C -> [D]\`, updating \`D\` and calling \`cache.get('A')\` MUST recompute \`D\` **at most ONCE** (never twice!).
2. **Content-Hash Early Cutoff (Salsa-style):**
   - \`computeFn(id, source, depResults)\` returns an object (or value). When \`D\`'s source changes (e.g., comment/whitespace edit) such that \`computeFn('D', ...)\` produces a **deeply equal** result (\`JSON.stringify\` equality) to \`D\`'s previous cached output, \`B\`, \`C\`, and \`A\` MUST **NOT** be recomputed (\`recomputeCount\` for \`B\`, \`C\`, \`A\` stays unchanged!)!
   - When \`D\`'s output *does* change, \`B\`, \`C\`, and \`A\` MUST recompute cleanly with the new result.
3. **Graceful Cycle Detection Without Cache Corruption:**
   - If \`setModule\` introduces a cycle (e.g. \`X -> Y -> X\`), \`cache.get('X')\` MUST throw an Error matching \`/cycle/i\` AND leave the cache in a clean, non-corrupted state so breaking the cycle via \`setModule\` afterwards computes normally!
4. Preserve all existing P2P tests.
`,
      p2p_command: 'node --test test/p2p.test.mjs',
      f2p_patch_path: writePatch(
        'sys-type-04.patch',
        'test/f2p-sys-type-04.test.mjs',
        `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IncrementalCache } from '../src/graph.mjs';

test('diamond deduplication + Salsa early cutoff skips downstream recompute when output is unchanged', () => {
  const cache = new IncrementalCache((id, src, deps) => {
    // Strip comments so comment-only edits keep identical exported signature!
    const clean = String(src).replace(/\\/\\/.*$/gm, '').trim();
    return { id, sig: clean, deps };
  });
  cache.setModule('D', 'export type T = number;', []);
  cache.setModule('B', 'use D', ['D']);
  cache.setModule('C', 'use D', ['D']);
  cache.setModule('A', 'use B,C', ['B', 'C']);

  const r1 = cache.get('A');
  assert.equal(cache.recomputeCount.get('D'), 1);
  assert.equal(cache.recomputeCount.get('A'), 1);

  // Second get without edits -> zero recomputes
  assert.deepEqual(cache.get('A'), r1);
  assert.equal(cache.recomputeCount.get('D'), 1);
  assert.equal(cache.recomputeCount.get('A'), 1);

  // Comment-only edit to D -> D recomputes ONCE, output identical -> EARLY CUTOFF: B, C, A MUST NOT recompute!
  cache.setModule('D', 'export type T = number; // harmless comment', []);
  cache.get('A');
  assert.equal(cache.recomputeCount.get('D'), 2);
  assert.equal(cache.recomputeCount.get('B'), 1);
  assert.equal(cache.recomputeCount.get('C'), 1);
  assert.equal(cache.recomputeCount.get('A'), 1);

  // Semantic edit to D -> D recomputes ONCE (diamond dedup!), B, C, A recompute ONCE each
  cache.setModule('D', 'export type T = string;', []);
  const r3 = cache.get('A');
  assert.equal(r3.deps.B.deps.D.sig, 'export type T = string;');
  assert.equal(cache.recomputeCount.get('D'), 3);
  assert.equal(cache.recomputeCount.get('B'), 2);
  assert.equal(cache.recomputeCount.get('C'), 2);
  assert.equal(cache.recomputeCount.get('A'), 2);
});

test('detects cycle without corrupting cache state after cycle is broken', () => {
  const cache = new IncrementalCache((id, src, deps) => ({ id, src, deps }));
  cache.setModule('X', 'x', ['Y']);
  cache.setModule('Y', 'y', ['X']);
  assert.throws(() => cache.get('X'), /cycle/i);

  // Break cycle -> must evaluate cleanly!
  cache.setModule('Y', 'y', []);
  assert.deepEqual(cache.get('X'), { id: 'X', src: 'x', deps: { Y: { id: 'Y', src: 'y', deps: {} } } });
});
`,
      ),
      f2p_command: 'node --test test/f2p-sys-type-04.test.mjs',
      allowed_blast_radius: ['src/graph.mjs'],
    },
  ];

  const suite: SuiteFile = {
    suite_id: 'v4-hard-systems-12',
    description: '12 gnarly multi-file systems engineering tasks (Raft-Lite Consensus, Mini-SQL + SSI, Hindley-Milner Type Checker + ADT + ESM Cyclic Graph + Salsa Incremental Cache).',
    tasks,
  };
  const trainTasks = tasks.slice(0, 6);
  const heldoutTasks = tasks.slice(6);

  const suitePath = join(OUT_DIR, 'suite.json');
  const trainPath = join(OUT_DIR, 'train-6.json');
  const heldoutPath = join(OUT_DIR, 'heldout-6.json');
  writeFileSync(suitePath, JSON.stringify(suite, null, 2) + '\n', 'utf8');
  writeFileSync(trainPath, JSON.stringify({ ...suite, suite_id: 'v4-hard-systems/train-6', tasks: trainTasks }, null, 2) + '\n', 'utf8');
  writeFileSync(heldoutPath, JSON.stringify({ ...suite, suite_id: 'v4-hard-systems/heldout-6', tasks: heldoutTasks }, null, 2) + '\n', 'utf8');
  return { suitePath, trainPath, heldoutPath, suite };
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const { suitePath, trainPath, heldoutPath, suite } = buildV4HardSystemsSuite();
  console.log(`Built ${suite.suite_id} (${suite.tasks.length} tasks) -> ${suitePath}`);
  console.log(`  train-6   -> ${trainPath}`);
  console.log(`  heldout-6 -> ${heldoutPath}`);
}
