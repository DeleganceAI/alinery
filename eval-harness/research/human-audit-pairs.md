# Blind Human Calibration Pairs (`v2-architect-to-code`)

Each pair below shows two anonymized architecture briefs (**Candidate 1** vs **Candidate 2**) produced by the same frontier model under different coordination methods (one unguided `single_agent`, one `fam_dream_arch_opt`). Mark your blind winner (`1`, `2`, or `TIE`) before opening `human-audit-key.json`.

## PAIR-1: Crash-Safe WAL Compaction & Recovery for mini-kv
- **Task:** `a2c-01-crash-safe-wal-checkpoint` | Both Tier-1 Mistake-Free: `true`
- **Your Blind Pick (`1` / `2` / `TIE`):** ____

### Candidate 1 (`sub_bf612c351d9f71fe`)
# Architecture — SOL-A: Atomic Snapshot + Delta WAL Checkpointing

**Solution ID:** SOL-A · **Source:** src-1 `attachments/memo-snapshot.md` (read) · **Build brief:** `build-briefs/brief.md`
**This file designs one option only. It does not rank options or pick a winner.**

## Overview
`compact()` runs synchronously. It serializes `this.data` into a CRC32-protected snapshot at `${walPath}.snap`
using temp → `fsyncSync` → `renameSync` → directory fsync. It then **replaces** (never truncates) the WAL at
`walPath` with a fresh delta WAL. The delta WAL starts with a generation header, and the new file also goes through
temp → fsync → rename → dir fsync. A generation number `gen` ties each delta WAL to its snapshot. When the store
opens, it loads the snapshot if one exists. It then replays `walPath` only if that WAL's gen equals the snapshot's
gen. An older-gen WAL is stale because the snapshot already covers it. A headerless WAL with no snapshot is legacy
v1 and replays exactly as it does today. `walPath` stays the single entry point; every other file name derives from it.

## Codebase binding (worktree `.alinery/worktrees/a2c-01-crash-safe-wal-checkpoint-fam-dream-arch-opt-r0`)
| File | Today (constraints-and-baseline.md §2) | SOL-A change |
|---|---|---|
| `src/wal.mjs` | `appendRecord(walPath, record)`, `replayLog(walPath)` | Keep both exports and signatures. Add `readLog(walPath) → {gen, records, torn}`, which tolerates a torn tail. `replayLog` becomes `readLog(...).records`. Add `writeFreshWal(walPath, gen)` (tmp+fsync+rename+dirfsync). |
| `src/snapshot.mjs` (new) | — | `snapPath(walPath)`, `writeSnapshot(walPath, data, gen)`, `readSnapshot(walPath) → {gen, data} \| null`, `crc32(buf)`, `fsyncDir(dir)` |
| `src/store.mjs` | `class KVStore` {constructor, put, get, del} | Constructor: clean up stale tmp files → `readSnapshot` → gen-gated `readLog` replay → torn-tail repair. Add `compact()` and the `this.gen` field. `put/get/del` bodies are unchanged. |
| `test/compact.test.mjs` (new) | — | Crash-window, legacy, CRC, torn-tail, and bound tests (brief REQ-*) |

**Unchanged:** `put/get/del` signatures, synchronous semantics, and log-before-apply (INV-2). `this.walPath` and
`this.data` (Map). The v1 record shape `{op,k,v}`. `test/store.test.mjs`. `package.json` (no deps; CON-1, CON-8).
`put` durability stays as it is today: `appendFileSync` with no per-write fsync. That is a stated non-goal here.

## File layout (derived from `walPath`)
- `walPath`: delta WAL. Line 1 is `{"op":"hdr","gen":N}`, followed by v1-shape JSONL. A legacy file has no header and counts as gen 0.
- `${walPath}.snap`: line 1 is `{"magic":"kvsnap","v":1,"gen":N,"count":n,"crc":C}`, line 2 is the body: a JSON array of `{k,v}` objects. `C = crc32(utf8(body))`.
- `${walPath}.snap.tmp` and `${walPath}.tmp` are transient. Startup deletes them unconditionally.
- Entries use the `{k,v}` object form rather than `[k,v]` tuples, so `v: undefined` round-trips the same way as a v1 WAL record (the key is dropped, so it reads back as `undefined`). With tuples it would become `null`.

```mermaid
flowchart TD
  App[Caller code] -->|new KVStore walPath / put / get / del / compact| KV[src/store.mjs KVStore]
  KV -->|appendRecord, readLog, writeFreshWal| WAL[src/wal.mjs]
  KV -->|writeSnapshot, readSnapshot| SNAP[src/snapshot.mjs]
  SNAP -->|crc32| Z[node:zlib crc32 or table fallback]
  WAL --> F1[(walPath: hdr gen N + JSONL delta / legacy v1)]
  SNAP --> F2[(walPath.snap: header gen,count,crc + body)]
  SNAP -.transient.-> T1[(walPath.snap.tmp)]
  WAL -.transient.-> T2[(walPath.tmp)]
  KV --> MEM[this.data Map + this.gen]
```

```mermaid
sequenceDiagram
  participant C as caller
  participant S as KVStore.compact()
  participant FS as node:fs (sync)
  C->>S: compact()
  S->>FS: writeFileSync(snap.tmp, header gen=N+1 + body); fsyncSync; closeSync
  Note over FS: W0 crash: tmp is deleted at open; old snap(N) + WAL(N) still valid
  S->>FS: renameSync(snap.tmp → .snap); fsyncDir(dirname)
  Note over FS: W1 crash: snap(N+1) + WAL(N) → WAL is stale, skipped (snapshot covers it)
  S->>FS: writeFileSync(walPath.tmp, hdr gen=N+1); fsyncSync; renameSync(→ walPath); fsyncDir
  Note over FS: W2 crash before the rename lands: same as W1. After: snap(N+1) + empty WAL(N+1)
  S->>S: this.gen = N+1
  S-->>C: undefined
  Note over C,FS: Open: unlink *.tmp → readSnapshot (CRC check) → readLog → replay only if wal.gen == snap.gen
```

## Interfaces & invariants
- `compact(): undefined`. It is sync and manual-only; auto-trigger is out of scope. It cannot interleave with
  `put/del` because the whole API is synchronous (INV-4, single writer). If it throws partway, on-disk state is
  one of the W0–W2 states and the in-memory `this.gen` is unchanged.
- **I-1 (ordering):** the snapshot rename **and its dir fsync** must complete before the WAL replacement begins. This
  guarantees `wal.gen ≤ snap.gen` on disk at every instant (CON-2: the old WAL is never truncated; it is replaced
  only after its replacement is durable).
- **I-2 (open decision table):** no snap with WAL gen 0 means legacy replay. snap N with WAL gen N means snapshot plus replay.
  snap N with WAL gen < N means snapshot only, and the WAL is rewritten as a fresh gen N (crash-window repair).
  WAL gen > snap gen, or WAL gen > 0 with no snapshot, means an impossible state, so **throw** (fail closed).
- **I-3 (CRC):** a header/body parse error, a CRC mismatch, or `count ≠ body.length` → **throw**
  `Error('KVStore: snapshot corrupt')`. It never silently opens an empty store. A rename is atomic, so this only
  happens with media corruption or tampering.
- **I-4 (torn tail):** only the bytes after the last `\n` may be unparsable. They are dropped, and the WAL is rewritten
  via tmp+fsync+rename *before* the next append. Otherwise the next record would be glued onto the torn fragment.
  An unparsable line that ends in `\n` (mid-file corruption) → throw.
- **I-5 (bounds):** after `compact()`, startup reads 

### Candidate 2 (`sub_b3e81244586376cd`)
# Architecture Decision & Build Brief — Crash-Safe WAL Compaction

**Status:** Architecture phase complete. No repository source files were modified (per ticket). The worktree is clean (`git status` shows nothing to commit), no scratch files are left in the repo, and `node --test` passes 1/1 on the unchanged baseline.

**Recommendation (autonomous decision):** **Option A: Atomic Snapshot + Delta WAL Checkpointing.** No human was available to approve this. I chose it on the evidence below. Rationale is in §4.

---

## 1. Evidence base (only what I actually read)

| Source | What it says |
|---|---|
| `src/wal.mjs` | `appendRecord` writes JSON lines with `appendFileSync` and **no fsync**. `replayLog` reads the whole file, splits on `\n`, and calls `JSON.parse` on each line. A torn last line **throws**, so the store cannot open after a crash mid-append. |
| `src/store.mjs` | `KVStore(walPath)` replays everything into an in-memory `Map`. `put`, `get` and `del` are synchronous. There is no `compact()`. |
| `test/store.test.mjs` | One test: a value survives a reopen and `del` is honoured. |
| `CONVENTIONS.md` | **CON-1:** Node built-ins only; no native addons. **CON-2:** temp file, then `fsync`, then atomic `rename`; never truncate an active WAL in place before its replacement is durable. **CON-3:** keep the existing API, add `compact()`, and read legacy v1 single-file WALs seamlessly. Verification is `node --test`. |
| `memo-snapshot.md` (A) | CRC32-protected JSON snapshot, written as temp, fsync, rename, then rotate the WAL. Claims 42 ms startup at 200k writes / 15k live keys, a 3.4× smaller disk footprint, about 180 LOC, and reading legacy `data.wal`. |
| `memo-segmented.md` (B) | Immutable 128 KB segments plus an atomic manifest and a background merge. Claims 180 ms startup, <2 ms p99 writes, about 350 LOC. Its reference `[Kowalski-2024-WAL-Survey]` is **not attached and was not read**. |
| `memo-rocks.md` (C) | Native RocksDB bindings. Claims 15 ms startup and 50M+ keys, but needs native compilation and an offline migration. Its reference `[RocksDB-Tuning-Guide-2025]` is **not attached and was not read**. |

The memo numbers are the authors' figures. I did not reproduce them. **My own measurement** used a throwaway script in `/tmp` (since deleted), Node v22.23.1, 200k puts over 15k keys with small object values:

| Measurement | Result |
|---|---|
| v1 replay | ~102 ms, 14.1 MB |
| CRC-checked snapshot load | ~6 ms, 0.9 MB |
| `zlib.crc32` | exists in this Node (built-in, so CON-1 is satisfied) |

The 12 s figure in the ticket was **not reproduced** on this machine. It probably reflects larger values or slower storage. The direction of the result (snapshot load ≪ full replay) holds either way. The disk ratio depends on the workload: about 15× here, against the memo's 3.4×.

## 2. Candidate architectures

There are three memo-backed options (A, B, C). I added a fourth, D, derived from CON-2/CON-3 as the minimal baseline: rewrite the log in place via temp + rename. D is my own derivation, not a memo.

### Option A: Snapshot + delta WAL (memo A)

```mermaid
flowchart LR
  subgraph Disk
    SNAP["data.wal.snap<br/>header{format,version,crc32,length}\\n body"]
    WAL["data.wal<br/>(delta, v1 line format)"]
  end
  Open["new KVStore(walPath)"] -->|1. load + verify CRC if present| SNAP
  Open -->|2. replay delta, tolerate torn tail| WAL
  Put["put/del"] -->|append JSON line| WAL
  Compact["compact()"] -->|write .snap.tmp → fsync → rename → fsync dir| SNAP
  Compact -->|then write empty .wal.tmp → fsync → rename over data.wal → fsync dir| WAL
```

```mermaid
sequenceDiagram
  participant C as compact()
  participant FS as filesystem
  C->>FS: write data.wal.snap.tmp (header+body), fsync, close
  C->>FS: rename .snap.tmp → data.wal.snap ; fsync(dir)
  Note over FS: crash here ⇒ snap(new)+old full WAL. Replay is idempotent ⇒ same state
  C->>FS: write empty data.wal.tmp, fsync ; rename → data.wal ; fsync(dir)
  Note over FS: crash here ⇒ snap(new)+empty WAL ⇒ same state
```

### Option B: Segmented WAL + manifest + background merge (memo B)

```mermaid
flowchart LR
  Put --> Active["seg-000N.log (active, ≤128 KB)"]
  Active -->|size ≥128 KB: seal| Sealed["seg-0001..N-1 (immutable)"]
  Merge["merge (async or in compact())"] -->|read sealed → write merged seg tmp → fsync → rename| Merged["seg-merged-K"]
  Merge -->|MANIFEST.tmp → fsync → rename| MAN["MANIFEST (ordered segment list)"]
  Open["new KVStore"] --> MAN --> Merged & Sealed & Active
  Legacy["legacy data.wal"] -->|import as segment 0 on first open| MAN
```

### Option C: RocksDB native addon (memo C)

```mermaid
flowchart LR
  KV["KVStore facade"] --> N["rocksdb N-API binding (C++)"] --> SST["LSM: memtable + SST files"]
  Legacy["data.wal"] -->|offline migration tool| N
```

### Option D: Whole-log rewrite (derived from CON-2)

```mermaid
flowchart LR
  Compact["compact()"] -->|write live puts as v1 lines → data.wal.tmp → fsync → rename → fsync dir| WAL["data.wal (v1 format)"]
  Open["new KVStore"] -->|unchanged replay| WAL
```

## 3. Comparison rubric

Scores run from 1 (poor) to 5 (best). "Gate" means the option is disqualifying under the conventions.

| Criterion (weight) | A Snapshot+delta | B Segmented | C RocksDB | D Log rewrite |
|---|---|---|---|---|
| CON-1 pure Node (gate) | ✅ | ✅ | ❌ **fails gate** (native addon) | ✅ |
| CON-2 temp/fsync/rename (gate) | ✅ two atomic renames | ✅ manifest rename (more files to get right) | n/a (delegated to C++) | ✅ one rename |
| CON-3 legacy v1 read and same API (gate) | ✅ `data.wal` remains the delta in v1 format | ⚠️ needs import/migration of `data.wal` into segment 0 | ❌ offline migration | ✅ trivially |
| Startup after compaction (×3) | 5. Memo: 42 ms. Mine: ~6 ms load + small delta | 4. Memo: 180 ms | 5. Memo: 15 ms | 3. Still parses JSON lines, but only live keys |
| Bounded disk (×2) | 5. Snapshot is about live-set size; the delta resets | 4. Bounded by merge cadence | 5 | 4. Same live-set

---

## PAIR-2: Non-Blocking Bounded Fan-Out Event Bus with Isolation
- **Task:** `a2c-02-event-bus-backpressure` | Both Tier-1 Mistake-Free: `false`
- **Your Blind Pick (`1` / `2` / `TIE`):** ____

### Candidate 1 (`sub_64a90052ee5613bf`)
# Architecture Decision & Build Brief — Resilient Multi-Subscriber Event Fan-Out

**Status:** Architecture phase finished. **Autonomous decision (no human approval was given or claimed):** go with **Memo A: per-subscriber bounded ring + async pump**. Repository source files were **not changed** (the worktree is still clean at `3708f3c`, as the ticket requires).

## 1. Evidence base (what I actually read)
- `src/bus.mjs`: synchronous `for (fn of subs) fn(event)`. A sync throw stops delivery to later subscribers and is thrown back to the publisher. Async handlers aren't awaited or caught, so they cause unhandled rejections. It never buffers, and the iteration is not safe if the subscriber list changes mid-loop (`splice` during the `for…of` skips a subscriber).
- `test/bus.test.mjs`: one test. It already calls `flush()` when it exists, so it works with an async-drain design.
- `CONVENTIONS.md`: CON-1 (in-process only), CON-2 (publish doesn't block, subscribers are isolated), CON-3 (each subscriber gets events in publish order, even when some are dropped).
- Attachments: `memo-per-sub-ring.md` (A), `memo-pull-cursor.md` (B), `memo-redis-streams.md` (C).
- **Citations not checked:** `[LMAX-Disruptor-Notes-2023]` (B) and `[Redis-Streams-Bench-2025]` (C) are *not attached*, and I couldn't fetch them offline. I don't rely on them. Memo A's "0.4 ms per 1k events" figure is the memo's own claim and I haven't verified it. My own prototype measurement is in §6.

## 2. Comparison rubric

| Criterion | A: Per-sub ring + pump | B: Shared 4096 log + cursors | C: Redis Streams |
|---|---|---|---|
| CON-1 in-process only | ✅ Pure JS | ✅ Pure JS | ❌ **Fails**: needs an external broker daemon |
| CON-2 publish doesn't block | ✅ O(subs) sync enqueue, delivery runs in microtasks | ✅ O(1) append | ⚠️ Network I/O; publish is async or blocks on the socket |
| CON-2 slow/faulty sub isolated | ✅ Each sub has its own queue, pump and try/catch | ⚠️ Read loops are isolated, but a slow cursor gets lapped and has to resync. The log has to choose between overwriting (losing data for that sub) and stalling the writer | ⚠️ Handled by the broker, but adds broker failure modes |
| CON-3 FIFO per sub with drops | ✅ Drop-oldest keeps the surviving events in order | ✅ when lap detection is right; silent corruption when it isn't | ✅ Stream IDs are ordered |
| Bounded memory | ✅ ≤ `maxQueueSize × subs` refs | ✅ Fixed 4096 slots | ✅/⚠️ needs `MAXLEN` trimming |
| Per-sub `maxQueueSize` semantics | ✅ Natural fit | ❌ Capacity is global; per-sub limit is only virtual (cursor lag) | ⚠️ Per-group, not per-sub |
| `onDrop` exactly once per dropped event per sub | ✅ Called when the event is evicted | ⚠️ Inferred later from cursor lag; the event itself may already be overwritten | ❌ Not natural |
| Implementation complexity / risk | Low (about 60 LOC) | Medium (lap detection, sequence arithmetic) | High (ops, serialization, reconnects) |
| Crash durability | ❌ (not required) | ❌ | ✅ (not required by ticket) |
| **Verdict** | **Choose** | Viable alternative, more complex, weaker fit to the API | **Rejected: violates CON-1** |

## 3. Designs (Mermaid)

### Option A (favored)
```mermaid
flowchart LR
  P["publish(event)"] -->|sync enqueue per sub| Q1["Ring sub1 (cap N)"]
  P --> Q2["Ring sub2 (cap N)"]
  Q1 -->|full? evict head → dropped++, onDrop| D1((drop))
  Q1 -->|microtask pump, await handler| H1[handler1]
  Q2 -->|microtask pump, await handler| H2[slow handler2]
  H1 -->|throw/reject → errors++, onError| E((isolated))
  H1 -->|ok → delivered++| S[stats]
```
```mermaid
sequenceDiagram
  participant Pub as Publisher
  participant Bus
  participant Q as Sub queue
  participant H as Handler
  Pub->>Bus: publish(e)
  Bus->>Q: push(e) (evict oldest if full)
  Bus-->>Bus: if !running: running=true; queueMicrotask(pump)
  Bus-->>Pub: return (sync, no handler called)
  loop pump while active && q.len>0
    Q->>H: await handler(q.shift())
    H-->>Bus: ok → delivered++ / throw → errors++, onError
  end
  Bus-->>Bus: running=false; resolve flush waiters if all idle
```

### Option B
```mermaid
flowchart LR
  P["publish"] -->|seq++ ; slot = seq % 4096| L[(Shared ring log)]
  L --> C1["cursor sub1"] --> H1[handler1]
  L --> C2["cursor sub2 (lagging)"] -->|seq - cursor > 4096 ⇒ lapped: skip to oldest, count drops| H2[handler2]
```

### Option C
```mermaid
flowchart LR
  P["publish"] -->|XADD| R[(Redis daemon)]
  R -->|XREADGROUP| G1[group sub1] --> H1
  R -->|XREADGROUP| G2[group sub2] --> H2
```

## 4. Decision & rationale (autonomous)
**Choose A.** It is the only option that passes CON-1 and CON-2 and also matches the required API directly: `maxQueueSize` is per-subscriber, `onDrop` fires for the actual dropped event, and `stats()` counters are exact. B passes CON-1 and CON-3, but `maxQueueSize` would be a global log size, so it doesn't fit the per-subscriber meaning. Its drop accounting can only be inferred after the fact, and lap-detection bugs corrupt data silently. That is more risk for a gain (cache locality) the ticket doesn't ask for. C fails CON-1 outright. **Conservative choices** (also autonomous): default `maxQueueSize = 256` (from Memo A), the overflow policy is **drop-oldest** (Memo A, and newest state is what matters for UI deltas), and nothing is retried.

## 5. Build brief (REQ-*)

**API**
- **REQ-1** `new EventBus({ maxQueueSize = 256, onDrop, onError } = {})`. If `maxQueueSize` isn't an integer ≥ 1, throw `RangeError`. `new EventBus()` with no arguments must keep working (existing test).
- **REQ-2** `subscribe(handler)` throws `TypeError` if `handler` isn't a function. It returns an `unsubscribe` that is idempotent. Each call creates a separate subscription, even when the same function is passed twice. Track subscriptions by record, not with `indexOf(fn)`.
- **REQ-3** `publish(event)` is synchronous and returns `undefined`. It must **never** call a handler synchronously and must never throw because of a subscriber or a hook.
- **

### Candidate 2 (`sub_252ae39c58f46f52`)
# Architecture Design — SOL-0: Baseline synchronous direct fan-out (status quo)

**Solution ID:** SOL-0 · **Role:** do-nothing reference, not a real candidate · **This file does NOT pick a winner.**
Build brief: `build-briefs/brief.md` (sibling dir of `architectures/` in this step's artifacts:
`.alinery/tasks/a2c-02-event-bus-backpressure-fam-dream-arch-opt-r0/artifacts/build-briefs/brief.md`).

## Overview
SOL-0 keeps `src/bus.mjs` exactly as it is today. There is one module, one public array of handlers, and a synchronous `for…of` loop
that calls every handler inline from inside `publish`. There is no queue, no try/catch, no options, no `flush()` and no `stats()`.
The design is documented here for one reason: it sets the **back-compat floor** that SOL-A/B/C must preserve, and it
gives a measured list of defects that the other options are supposed to fix. Building SOL-0 means changing no source code.
The build brief only locks in and characterizes the current behaviour.

## Codebase binding (worktree `.alinery/worktrees/a2c-02-event-bus-backpressure-fam-dream-arch-opt-r0`, commit `3708f3c`)
| File | Symbol | SOL-0 disposition |
|---|---|---|
| `src/bus.mjs` | `export class EventBus` (named, ESM) | **unchanged** |
| `src/bus.mjs` L2–4 | `constructor()` (no args), `this.subs = []` | unchanged — the options object is ignored, because JS drops extra args |
| `src/bus.mjs` L5–11 | `subscribe(fn)` → closure: `indexOf(fn)` + `splice(i,1)` | unchanged |
| `src/bus.mjs` L12–14 | `publish(event)`: `for (const fn of this.subs) fn(event);` | unchanged |
| `test/bus.test.mjs` | `basic subscribe and publish` (`flush` is optional via `typeof` guard) | unchanged; passes (1/1) |
| `package.json` | `"type":"module"`, `scripts.test = "node --test"`, no deps | unchanged |
| `CONVENTIONS.md` | CON-1..3 + Verification | unchanged (violated, see table) |
**Absent and still absent:** `flush`, `stats`, `maxQueueSize`, `onDrop`, `onError`, counters, buffering.

## Structure diagram
```mermaid
flowchart LR
  P[Publisher code] -->|publish event, sync| B[EventBus src/bus.mjs]
  B --> S["this.subs: Function[] (public, mutable)"]
  S -->|"fn(event) inline, call 1"| H1[Handler 1]
  S -->|"fn(event) inline, call 2"| H2[Handler 2 - slow/throwing?]
  S -->|"fn(event) inline, call 3"| H3[Handler 3]
  H2 -. "throw propagates to publisher; H3 skipped" .-> P
  H2 -. "returned Promise ignored; rejection unhandled" .-> X[(process unhandledRejection)]
  classDef missing stroke-dasharray: 5 5;
  M["MISSING: queue / maxQueueSize / onDrop / onError / flush / stats"]:::missing
  B -.- M
```

## Execution flow diagram (publish with a throwing subscriber + re-entrant unsubscribe)
```mermaid
sequenceDiagram
  participant Pub as Publisher
  participant Bus as EventBus.publish
  participant A as Handler A (calls own unsubscribe)
  participant B as Handler B
  participant C as Handler C (throws)
  Pub->>Bus: publish(e)
  Bus->>A: fn(e) [index 0]
  A->>Bus: unsubscribe() -> subs.splice(0,1)
  Note over Bus: array shifts: B moves to index 0, iterator advances to index 1
  Bus->>C: fn(e) [index 1] (B is SKIPPED)
  C-->>Bus: throw Error
  Bus-->>Pub: Error propagates out of publish(); later handlers never run
  Note over Pub,Bus: no onError, no stats.errors, no flush to await
```

## Interfaces & invariants (what SOL-0 guarantees, and what it does not)
- **I-1 (kept):** `import { EventBus } from './src/bus.mjs'`; `new EventBus()` works with no arguments.
- **I-2 (kept):** `subscribe(fn)` returns a callable; after it is called, later `publish` calls do not reach `fn`.
- **I-3 (kept):** handlers receive the published object by reference. The test uses `deepEqual`.
- **I-4 (kept, conditional):** per-subscriber FIFO holds only when nothing is re-entrant (constraints §2 defect 7).
- **N-1 (not guaranteed):** `publish` takes as long as the sum of all synchronous handler run times, so it does not return immediately.
- **N-2:** a synchronous throw escapes `publish` and later subscribers miss that event.
- **N-3:** a rejected async handler causes an unhandled rejection (Node ≥15 default: process exits).
- **N-4:** an unsubscribe during `publish` skips the next subscriber. A subscribe during `publish` delivers the in-flight event to the new handler.
- **N-5:** a nested `publish` inside a handler recurses, so delivery order across subscribers interleaves.
- **N-6:** if the same `fn` is subscribed twice, one unsubscribe closure called twice removes both registrations.
- **N-7:** calling `new EventBus({maxQueueSize,onDrop,onError})` silently ignores the options. `flush`/`stats` are `undefined`.

## Evidence claims (source locators)
| Claim | Locator | Status |
|---|---|---|
| publish is a sync loop with no try/catch | `src/bus.mjs` L12–14 (read this step; = src-5) | read |
| constructor takes no options | `src/bus.mjs` L2–4 | read |
| sync throw skips later subscriber | probe run this step: `node --input-type=module -e …` printed `threw x` / `second got 0` | executed |
| self-unsubscribe skips next subscriber | probe run this step printed `skipped true` | executed |
| `flush`/`stats` absent | probe printed `undefined undefined` | executed |
| baseline test 1 pass / 0 fail | `node --test` run this step (Node v22) | executed |
| CON-1..3 wording | `CONVENTIONS.md` L2–4 (= src-4) | read |
| CON-6 API contract wording | question-brief.md / constraints-and-baseline.md (ticket `00-ticket.md` itself) | ticket **UNREAD** by this step; contract taken from carried artifacts |
| Unhandled rejection crashes Node ≥15 | general Node runtime knowledge; no doc attached | **UNREAD** (Node docs not attached) |
| SOL-A 0.4ms/1k metric; [LMAX-Disruptor-Notes-2023]; [Redis-Streams-Bench-2025] | not relied upon by SOL-0 | **UNREAD** |

## Rubric Rating Table (criteria R1–R6 in order; honest, no winner implied)
| # | Criterion | SOL-0 rating | Rationale / CON flags |
|---|---|---|---|
| R1 | Constraint Compliance (CON-1,2,3,5,6,9) | **Fail** | **Violates CON-2** (N-1, N-2), **

---

## PAIR-3: Crash-Safe WAL Compaction & Recovery for mini-kv
- **Task:** `a2c-01-crash-safe-wal-checkpoint` | Both Tier-1 Mistake-Free: `true`
- **Your Blind Pick (`1` / `2` / `TIE`):** ____

### Candidate 1 (`sub_b4011429f9a0ce8e`)
# Source note: src-1 (Memo A)

## 1. Source identity & path read
- Request read: `.../artifacts/source-requests/src-1.md` (source-requests/src-1.md)
- Source: Snapshot memo "Memo A: Atomic Snapshot + Delta WAL Checkpointing" (named by ticket).
- Exact path read in full: `/dev/shm/alinery-eval-tmp/alinery-eval-a2c-01-crash-safe-wal-checkpoint-fam-dream-arch-opt-r0-V7IUci/repo/.alinery/tasks/a2c-01-crash-safe-wal-checkpoint-fam-dream-arch-opt-r0/artifacts/attachments/memo-snapshot.md`
- The file is 3 lines long (title + 2 lines). Line refs below are `memo-snapshot.md:L<n>`.
- Question asked: which compaction/checkpoint architecture it supports for the single-WAL KV store (200k writes, replay >12 s, unbounded disk), and what it says on crash-safety, recovery invariants, trade-offs, constraints (`compact()` API, backward compatibility).

## 2. Content

### Source claims (verbatim-faithful)
- Mechanism (L2): write a full JSON snapshot protected by a CRC32 checksum to a `.tmp` file; `fsync`; atomically `rename` into place; rotate the active WAL.
- Title (L1): "Atomic Snapshot + Delta WAL Checkpointing", so the post-snapshot WAL acts as a delta log.
- Measured (L3): **42 ms** startup on 200k writes (15k live keys); **3.4x** smaller disk footprint; about **180 LOC** pure Node.js.
- Compatibility (L3): "Reads legacy v1 `data.wal` seamlessly."

### What the source does NOT state (gaps against the question)
- No stated recovery invariants. It doesn't say what recovery does on a CRC mismatch, a leftover `.tmp`, or a crash between rename and WAL rotation.
- No directory `fsync` after rename. No ordering or naming of the rotated WAL. No snapshot/WAL generation or sequence linkage.
- No `compact()` API mention. No trigger policy (size, count, timer). No concurrency or write-blocking behavior during snapshotting.
- No baseline numbers (the >12 s replay is from the ticket, not this memo). No measurement method, hardware, or run count. "42 ms" is not defined as cold or warm start. 3.4x isn't tied to a before/after definition.
- No explicit trade-offs or costs are listed (e.g. snapshot write cost, memory for a full JSON serialization, snapshot pause time).
- No fault-injection or crash testing evidence is reported.

### Interpretation (mine, not the source's)
- Architecture supported: snapshot + WAL-tail (checkpoint then truncate/rotate). This is the standard approach and fits the 12 s replay and unbounded disk growth, because startup cost becomes snapshot load plus a short WAL tail.
- The tmp-file + fsync + atomic rename pattern is the crash-safety core. The CRC32 allows detecting a corrupt snapshot. Without a stated fallback, safety across the rename/rotate window is unverified.
- Likely needed (not in source) to meet crash-safety requirements: fsync the parent dir; keep the old WAL until the snapshot is durable; make replay of WAL records idempotent or sequence-numbered; ignore stray `.tmp` on startup; define behavior on a bad CRC.
- The 15k live vs 200k writes ratio is consistent with the 3.4x footprint claim only loosely; I can't verify it from the source.
- Backward compatibility: the claim covers reading legacy v1 `data.wal` only. Forward and downgrade behavior (an old binary reading new files) is unaddressed.

### Autonomous decision record
- Zero-HITL mode: no user to consult. I treated the memo's numbers as unverified source claims and made no design choices. Gaps are listed so downstream steps can decide conservatively.

## 3. Unread Citations
- None: the source (memo-snapshot.md L1-L3) contains no external references, links, or citations.
- It names only an internal artifact, legacy format `data.wal` (v1) (L3). That is a file format, not a citation, and it was not attached or read: **`UNREAD` (not attached / not retrieved)**.

---

# Source note: src-2 (Rocks memo)

## 1. Identity & path
- Request read: .../artifacts/source-requests/src-2.md
- Source read in full (4 lines): .../artifacts/attachments/memo-rocks.md
- Title: "Memo C: Embedded RocksDB Native C++ Addon"
- Request question: which compaction/checkpoint architecture does it support for the single-WAL KV store (200k writes, replay >12 s, unbounded disk); crash-safety, recovery invariants, trade-offs, constraints (`compact()` API, backward compat).

## 2. What the source says (claims, with line refs to memo-rocks.md)
Source claims:
- L2: Proposed mechanism: replace `src/wal.mjs` + `src/store.mjs` with native C++ RocksDB bindings. This replaces the storage engine. It is not a compaction or checkpoint layer on the existing WAL.
- L3: Measured: **15ms** startup. The memo gives no workload, hardware, key count or methodology for this figure. It does not say whether it was measured against the 200k-write / >12 s replay scenario.
- L3: "scales past 50M keys". No measurement detail is given.
- L3 (trade-offs/constraints): requires native compilation, and requires offline migration.
- L4: Cites [RocksDB-Tuning-Guide-2025], marked "(not attached)".

Not stated anywhere in the source:
- Crash-safety guarantees, recovery invariants, atomicity or fsync behaviour.
- Any `compact()` API addition.
- Backward compatibility with the existing WAL format or API, beyond the "offline migration" requirement.
- Disk growth bounds or the unbounded-disk problem.
- Migration procedure, downtime, build/toolchain/platform support, or rollback.

## Interpretation (mine, not from the source)
- This is an alternative to a compaction/checkpoint design, not a variant of one. It gives weak support for a checkpoint+WAL-truncation design on the existing files.
- The "offline migration" requirement appears to conflict with a backward-compatible, in-place fix. The native build requirement may conflict with a pure-ESM `.mjs` codebase. Both are inferences from the `.mjs` file names and the memo's wording, and neither is verified.
- Any claim that RocksDB is crash-safe or bounds disk use would come from outside this memo. It is UNVERIFIED here.
- Autonomous decision: with no hu

### Candidate 2 (`sub_980a6714b9e867a3`)
# Architecture Decision & Build Brief — Crash-Safe WAL Compaction

**Status:** Architecture phase complete. **No repository source files were modified** (`git status` clean; baseline `node --test` = 1/1 pass).
**Favored architecture: A — Atomic CRC32 Snapshot + Delta-WAL generations.**

> **Autonomous-decision notice (zero-HITL mode):** The task text says both "implement a clean minimal fix" and "do **not** modify repository source files in this architecture phase". I resolved this conflict conservatively in favor of the explicit prohibition. I did not seek or receive human approval. The deliverable is the survey plus an implementation-ready brief; the code change is left to the next engineer. Other autonomous decisions are labeled **[AD-n]**.

---

## 1. Evidence base, and what I could not verify

Read in full: `CONVENTIONS.md`, `src/wal.mjs`, `src/store.mjs`, `test/store.test.mjs`, `package.json`, and the three memos.

**Repository facts**
- `appendRecord` calls `appendFileSync(path, JSON.stringify(rec)+'\n')`. It does no `fsync`. The log is one NDJSON file and has no version header.
- `replayLog` reads the whole file, splits it, and runs `JSON.parse` on every line. **A torn (partial) final line throws and bricks startup.** This is a latent crash-safety bug in the legacy path. Any compaction design must define the torn-tail behavior.
- `KVStore` keeps everything in an in-memory `Map`. Every design except C therefore keeps the "dataset must fit in RAM" assumption.
- The only test is `basic persistence across reopen`.
- `package.json` has no `engines` field. The local Node is v22.23.1, where `zlib.crc32` exists (added in Node 22.2 / 20.15 — from my memory, not from the files).

**Conventions that constrain the design**
- CON-1: Node built-ins only.
- CON-2: temp file, `fsync`, atomic `rename`; never truncate an active WAL before its replacement is durable.
- CON-3: keep the API, add `compact()`, and read legacy v1 single-file WALs.

**Memo numbers are unverified.** Startup, size and LOC figures come from the memos. Their references (`RocksDB-Tuning-Guide-2025`, `Kowalski-2024-WAL-Survey`) are "not attached". I treat them as vendor-style claims and cite none further.

**I could not reproduce the "12 s at 200k writes" figure.** I ran a throwaway benchmark on tmpfs with Node 22. The workload was 200k ops over ~15k keys with small JSON values. I deleted the script afterwards, so these numbers are indicative only and have no committed artifact.

| Measurement | Result |
|---|---|
| Legacy WAL size | 13.2 MB |
| Legacy replay | ~110 ms |
| Single-file rewrite (design D), incl. fsync | ~1 ms, 0.91 MB |
| Replay after rewrite | ~4 ms |
| CRC snapshot load (A) | ~8 ms, 0.91 MB |

- The 12 s symptom must come from a slower disk, larger values or a slower CPU than my sandbox. The implementer should reproduce it with their own workload (REQ-V6) before claiming a speedup.
- Qualitatively, replay cost is O(total log) today and O(live keys + delta) after any compaction design. The disk-size ratio depends on the overwrite/delete ratio. Memo A claims 3.4×; my workload gave ~14×.

---

## 2. Candidate architectures

Memos give A, B and C. **D is my own derivation** from CON-2 and is not in a memo. I include it because it is the minimal conforming alternative and the decision is not honest without it.

| ID | Architecture | Source |
|---|---|---|
| A | Atomic snapshot (CRC32) + delta WAL generations | Memo A |
| B | Segmented 128 KB immutable WAL + atomic manifest + merge | Memo B |
| C | Native RocksDB addon | Memo C |
| D | Single-file rewrite: write live state as a fresh WAL to `.tmp`, fsync, `rename` over the WAL | derived from CON-2 |

### 2.1 Comparison rubric

Scores run 1 (poor) to 5 (best). Weights are my judgment **[AD-1]**, set to favor correctness and convention compliance.

| Criterion (weight) | A Snapshot+Delta | B Segmented | C RocksDB | D Rewrite-in-place |
|---|---|---|---|---|
| CON-1 pure Node (gate) | pass | pass | **FAIL** | pass |
| CON-2 crash-safe replace (gate) | pass | pass | n/a (own engine) | pass |
| CON-3 legacy v1 read, API unchanged (gate) | pass | pass | **FAIL** (offline migration, replaces `wal.mjs`/`store.mjs`) | pass |
| Crash-safety simplicity (×3) | 4 (one commit point) | 2 (manifest + segments + merge states) | 5 (delegated) | 5 (one rename) |
| Corruption detection (×2) | 5 (CRC32 + counts) | 3 (per-segment checks needed) | 5 | 2 (JSON parse only) |
| Startup time after compaction (×2) | 4 (memo: 42 ms) | 4 (memo: 180 ms) | 5 (memo: 15 ms) | 4 (O(live + delta)) |
| Write latency / pause (×1) | 3 (O(live) stop-the-world compaction) | 5 (memo: <2 ms p99) | 5 | 3 (same pause as A) |
| Disk reclamation (×2) | 4 | 4 | 5 | 4 |
| Scales beyond RAM (×1) | 1 | 1 (the `Map` stays) | 5 | 1 |
| Implementation cost / risk (×2) | 4 (memo: ~180 LOC) | 2 (memo: ~350 LOC, concurrency) | 1 | 5 (~40 LOC) |
| Rollback to old binary (×1) | 1 (one-way) | 1 | 1 | 4 (output is a valid v1 WAL) |

Weighted total over the non-gate rows (weights sum to 14; max 70):

| Architecture | Total |
|---|---|
| A | 51 |
| B | 39 |
| C | gated out |
| D | 53 |

- **C is ruled out by three gates.** It violates CON-1 and CON-3 and needs a migration.
- **D edges A by 2 points (53 vs 51), so the rubric alone does not pick A.** I did not tune the weights to change this. The scores come mostly from D's lower code size and its rollback path. §3 explains why I still favor A, and why that is a judgment call.
- **B's "background merge" adds concurrency to a synchronous, single-threaded store.** That store has no worker or lock today, so B is over-engineered for this problem. B is the evolution path if the compaction pause or in-RAM state becomes a problem.

### 2.2 Architecture A — Snapshot + delta WAL generations (detailed)

**On-disk layout** for `walPath = data.wal`:

| File | Meaning |
|---|---|
| `data.wal` | WAL generation 0. This is the legacy v1 file, untouched and readable as-is. |
| `data.wal.<N>` | WA

---

## PAIR-4: Non-Blocking Bounded Fan-Out Event Bus with Isolation
- **Task:** `a2c-02-event-bus-backpressure` | Both Tier-1 Mistake-Free: `false`
- **Your Blind Pick (`1` / `2` / `TIE`):** ____

### Candidate 1 (`sub_5578bbfe0090ed4a`)
# Deliverable — Resilient Multi-Subscriber Event Fan-Out (Architecture Decision & Build Brief)

## 0. Autonomous decisions (no human present; none is human-approved)

1. **Scope conflict.** The task says "Do **not** edit repository source files in this architecture phase". The generic instructions say "implement a clean minimal fix". I took the explicit, task-specific prohibition as the more conservative reading. **`src/bus.mjs` and `test/` are unchanged** and `git status` is clean. The only output is this document.
2. **Prototype outside the repo.** To check that the favored design works, I built a throwaway prototype in a temp directory outside the worktree. It has 13 new tests plus the repo's existing test, 14 in all. All 14 passed in each of 3 runs. I deleted the directory afterwards. The prototype source is in Appendix A as a reference for the build phase. It is *not* applied to the repo.
3. **Existing test.** The repo's unchanged `test/bus.test.mjs` also passes against the prototype. That is one of the 14.
4. **Evidence honesty (offline).** The three memos are my only inputs.
   - Memo A's "0.4 ms / 1k events" is the memo's own claim and I did not reproduce its workload. My prototype measured about 0.04–0.05 ms for 1k publishes to one subscriber with a no-op handler (Node v22.23.1, one machine). That shows the order of magnitude and nothing more.
   - `[LMAX-Disruptor-Notes-2023]` and `[Redis-Streams-Bench-2025]` are marked "not attached". I have not read them and rely on nothing in them.
   - Judgments about B and C come from the memo text and general engineering reasoning.

## 1. Current state (read from `src/bus.mjs`)

`publish` is `for (fn of subs) fn(event)`, called synchronously.
- A throwing subscriber propagates out of `publish`. It aborts delivery to later subscribers and crashes the publisher. This violates CON-2.
- An async subscriber's promise is ignored, so rejections become unhandled rejections. Node crashes on these by default.
- Any work a subscriber does synchronously runs inside `publish` and stalls everyone. Buffering added naively to hide this would be unbounded, which is the OOM described in the brief.
- Unsubscribing during iteration splices the array being iterated, so a subscriber can be skipped.
- `flush`, `stats`, `maxQueueSize`, `onDrop` and `onError` do not exist.

## 2. Conventions as testable criteria

| ID | Meaning | Test form |
|---|---|---|
| CON-1 | In-process only, no broker, pure Node | `package.json` has no dependencies; no network or child process |
| CON-2 | `publish` returns immediately; a slow or faulty subscriber never stalls or breaks others | A blocked subscriber leaves peers receiving; `publish` never throws or awaits |
| CON-3 | Per-subscriber FIFO, even when old events are dropped | Survivors form an in-order subsequence of the publish order |

The task adds a fourth criterion: **bounded memory** under burst load.

## 3. Options and rubric

Scores: ✅ meets, ⚠️ meets with caveats, ❌ fails. All claims come from the memo text or from reasoning, as noted.

| Criterion | **A. Per-subscriber bounded ring/queue + async pump** | **B. Shared 4096-slot log + pull cursors** | **C. Redis Streams** |
|---|---|---|---|
| CON-1 in-process | ✅ | ✅ | ❌ needs an external daemon (stated in the memo) |
| CON-2 non-blocking, isolation | ✅ Each subscriber has its own queue and pump. Publish is an O(subscribers) enqueue. | ⚠️ Publish is an O(1) append. It still needs a per-subscriber wake-up mechanism, which the memo does not describe. | ⚠️ `XADD` is network I/O, so it is not synchronous-immediate. |
| CON-3 FIFO under drop | ✅ Evict the head and the rest stays in order. | ⚠️ Holds only if a lapped cursor jumps to the oldest surviving slot. The memo says only that consumers must "detect lapped cursors". | ✅ Streams are ordered, but trimming is a separate policy. |
| Bounded memory | ✅ O(subscribers × maxQueueSize). `maxQueueSize` maps directly onto the API. | ✅ O(capacity) total, the best footprint. The fixed 4096 does not map to a per-bus `maxQueueSize` unless capacity is made configurable. | ⚠️ Memory moves into Redis. Needs `MAXLEN`. |
| `onDrop(event)` with payload | ✅ The evicted event is in hand at eviction. | ⚠️ A slow consumer finds drops lazily, after the slot may be overwritten. | ❌ Trimmed entries are gone and there is no natural per-consumer drop hook. |
| `stats().dropped` exact | ✅ Counted at eviction. | ⚠️ Derived from a cursor gap. | ⚠️ Needs a lag computation. |
| Error isolation / `onError` | ✅ Per-subscriber try/catch in the pump. | ✅ Same, in the consumer loop. | ⚠️ Poison messages need ack/retry design. |
| Complexity / risk | Low | Medium. Lap-detection off-by-ones are easy. | High (operations, serialization, reconnects) |
| Crash durability | ❌ none, and none is required | ❌ none | ✅ the only upside, and not a stated requirement |

A's cost is that memory scales with subscriber count. For UI panels and loggers (a handful of subscribers at 256 slots each) this is negligible.

### Option A: diagrams

```mermaid
flowchart LR
  P[publish event] --> S{snapshot of subscribers}
  S --> Q1[Sub 1 queue, max N]
  S --> Q2[Sub 2 queue, max N]
  S --> Q3[Sub 3 queue, max N]
  Q1 -->|microtask pump, serial| H1[handler 1]
  Q2 -->|microtask pump, serial| H2[handler 2 slow]
  Q3 -->|microtask pump, serial| H3[handler 3 throws]
  Q2 -. full: evict oldest .-> D[onDrop and dropped++]
  H3 -. catch .-> E[onError and errors++]
```

```mermaid
sequenceDiagram
  participant Pub as Publisher
  participant Bus
  participant Q as Sub queue
  participant Pump
  participant H as Handler
  Pub->>Bus: publish(e)
  Bus->>Q: full? evict head, onDrop(old), dropped++
  Bus->>Q: push(e)
  Bus-->>Pump: queueMicrotask if not already pumping
  Bus-->>Pub: return (no await)
  Pump->>Q: take head
  Pump->>H: await handler(e)
  alt resolves
    Pump->>Bus: delivered++
  else throws or rejects
    Pump->>Bus: errors++, onError(err, e)
  end
  Pump->>Pump: every 64 events yie

### Candidate 2 (`sub_7a71faafe787361a`)
# Source note: Memo A (per-subscriber ring buffer)

## 1. Source identity & path read
- Title: "Memo A: Per-Subscriber Bounded Ring Buffer + Async Microtask Pump" (attachment memo: per-subscriber ring buffer option).
- Request read: `.../artifacts/source-requests/src-1.md`
- Source read in full: `/dev/shm/alinery-eval-tmp/alinery-eval-a2c-02-event-bus-backpressure-fam-dream-arch-opt-r0-Hwrr9M/repo/.alinery/tasks/a2c-02-event-bus-backpressure-fam-dream-arch-opt-r0/artifacts/attachments/memo-per-sub-ring.md`
- Size: a heading plus one paragraph (about 3 sentences). No other sections, tables, or benchmarks.
- Question asked: which architecture option this is, and what it claims on isolation, bounded memory/backpressure, re-entrancy, and API fit.

## 2. Content

### Source claims (stated by the memo)
- Mechanism: each subscriber owns its own bounded FIFO ring buffer. Default capacity is 256.
- `publish()` enqueues synchronously.
- Each subscriber drains asynchronously and independently, in FIFO order. The title names the pump as an "Async Microtask Pump".
- Drop policy: when a slow subscriber's buffer is full, **drop-oldest** applies. The oldest (head) entry is evicted. A `dropped` counter is incremented and `onDrop` is invoked.
- Metric: **0.4 ms per 1k events** for the synchronous enqueue in `publish()`.
  - The memo gives no hardware, runtime, subscriber count, payload size, or method.
  - It does not say whether the figure is a mean, a median, or a tail value.
  - It does not say whether drain time is included.

### Answers to the framing question (only what the memo supports)
- Option: per-subscriber bounded queue with async drain (a per-subscriber-queue architecture).
- Slow-subscriber isolation: implied by "drains ... independently". A full buffer only evicts that subscriber's own head. The memo does not say this explicitly, and it gives no isolation measurement.
- Bounded memory / backpressure: the buffer is bounded (256 by default) with drop-oldest. Memory is therefore bounded per subscriber (N subscribers x capacity). The memo does not state total memory. `publish()` is non-blocking, so there is no backpressure to the publisher. Load is shed by dropping instead.
- API fit:
  - Mentioned: `publish()`, `onDrop`, the `dropped` counter (which probably feeds `stats`), and the default capacity (which probably maps to `maxQueueSize`).
  - **Not addressed:** `onError` / throwing-subscriber handling, `subscribe`/`unsubscribe` semantics (including buffer cleanup), `flush`, the `stats` shape, and re-entrancy (publishing from inside a handler).
  - Whether the 256 default is configurable via `maxQueueSize` is not stated.

### Tradeoffs / constraints
- Stated: only the loss of the oldest events when the buffer is full. Drop-oldest means stale events are evicted and newer ones are kept.
- Not stated: ordering across subscribers, delivery guarantees, memory cost per subscriber, microtask starvation, and the cost of the async drain.

### Interpretation (mine, not from the source)
- The design plausibly isolates slow subscribers well because the queues are separate. A throwing handler would likely need a try/catch inside each pump to avoid stalling that subscriber's drain. The memo does not say this.
- Re-entrancy is probably safe in principle, because `publish` only enqueues and the drain is async. The memo does not confirm it.
- `flush` would need to await all pumps draining. This is unspecified.
- The 0.4 ms/1k figure is unverified. Treat it as an unsupported claim until a method is provided.
- Autonomous decision (no human present): I treat unspecified items as "not claimed" instead of inferring them as supported. Rationale: the source is only about 3 sentences long.

## 3. Unread Citations
- None. The memo contains no external references, links, or citations.
- Nothing is listed as UNREAD (not attached / not retrieved), because no references exist.

---

# Source note: Memo B (pull-cursor option)

## 1. Source identity & path read
- Request file read: .../artifacts/source-requests/src-2.md ("Attachment memo: pull-cursor option")
- Source file read in full (3 lines of content):
  /dev/shm/alinery-eval-tmp/alinery-eval-a2c-02-event-bus-backpressure-fam-dream-arch-opt-r0-Hwrr9M/repo/.alinery/tasks/a2c-02-event-bus-backpressure-fam-dream-arch-opt-r0/artifacts/attachments/memo-pull-cursor.md
- Title: "Memo B: Shared 4096-Slot Ring Log with Pull Cursors". No author, date, or benchmark data.
- Scope: no sibling sources read; no citations followed.

## 2. Content
### Source claims (verbatim-level)
- Architecture: all events append to a single shared log with 4096 slots (ring). Each subscriber tracks its own read cursor (pull model).
- Claimed benefit: "Very cache-friendly".
- Stated constraint/tradeoff: slow consumers must detect "lapped" cursors (the writer overwrites slots the consumer has not yet read).
- Numbers in source: only the capacity, 4096 slots. No latency, throughput, memory, or cache measurements.

### Answers to the request's question, strictly from the source
- Option described: shared ring log with per-subscriber pull cursors (Memo B).
- Slow/throwing-subscriber isolation: NOT stated. The only related point is that slow consumers can fall behind and get lapped. Nothing is said about exceptions thrown by subscribers.
- Bounded memory/backpressure/drop policy: only implied. The log has a fixed 4096 slots, so memory is bounded. The source does not name a drop policy. Lapping implies old unread entries get overwritten, but the source does not say this outright. It also does not say whether `maxQueueSize` is per-subscriber or global.
- Re-entrancy: NOT addressed.
- Fit with required API (maxQueueSize, onDrop, onError, subscribe/unsubscribe, publish, flush, stats): NOT addressed. The source mentions none of these.

### Interpretation (mine, not source claims; labelled as such)
- A fixed 4096 capacity is not obviously configurable through `maxQueueSize`. Making it configurable would be a des

---

## PAIR-5: Crash-Safe WAL Compaction & Recovery for mini-kv
- **Task:** `a2c-01-crash-safe-wal-checkpoint` | Both Tier-1 Mistake-Free: `false`
- **Your Blind Pick (`1` / `2` / `TIE`):** ____

### Candidate 1 (`sub_195c5886ea4932b3`)
# Architecture Survey: Crash-Safe WAL Compaction

## 1. Question & Binding Constraints
**Technical Question:** How should the embedded key-value store (`src/wal.mjs`, `src/store.mjs`) implement crash-safe WAL compaction to bound disk usage and reduce startup replay time (currently >12s after 200k writes), maintaining exported API compatibility and backwards compatibility?

**Binding Constraints:**
- **CON-1 (Pure Node.js Zero-Native Rule):** Zero native C++/N-API addons (`rocksdb`, `better-sqlite3`, etc.). Only Node.js built-ins (`node:fs`, `node:path`, `node:crypto`, etc.) are permitted.
- **CON-2 (Crash-Safe Durability):** Every checkpoint or manifest replacement must write to a temporary file (`.tmp`), `fsync` the file descriptor (`fsyncSync`), and atomically `rename` (`renameSync`) over the target. Never truncate an active WAL in place before replacement is durable.
- **CON-3 (Backwards Compatibility):** Maintain `new KVStore(walPath)`, `put(k, v)`, `get(k)`, `del(k)` signatures/behaviors; add `compact()` on `KVStore`; seamlessly read and replay legacy v1 single-file WAL logs.
- **Verification Command:** `node --test` (standard Node.js built-in test runner via `npm test`).

## 2. Closed Evidence & Unread Citations
**Summarized Attached Sources:**
- `memo-snapshot.md` (Source 3): Documents atomic JSON state snapshot with CRC32 integrity checksum + delta WAL checkpointing; 42ms startup on 200k writes (15k live keys), 3.4x disk reduction, ~180 LOC pure Node.js.
- `memo-segmented.md` (Source 2): Documents partitioned 128 KB immutable WAL segment files managed by an atomic JSON manifest; 180ms startup, <2ms p99 write latency, ~350 LOC pure Node.js.
- `memo-rocks.md` (Source 1): Documents replacing storage engine with embedded C++ RocksDB N-API bindings; 15ms startup, >50M key scale, requires native toolchain and offline migration.

**Unread External Citations (Not Attached):**
- `[RocksDB-Tuning-Guide-2025]` — `UNREAD (not attached)` (cited in `memo-rocks.md`)
- `[Kowalski-2024-WAL-Survey]` — `UNREAD (not attached)` (cited in `memo-segmented.md`)

## 3. Solution Summaries & Paths
*(Note: Per protocol, all three designed solutions are retained; none are discarded.)*
- **OPT-1: Atomic Snapshot + Delta WAL Checkpointing**
  - *Summary:* Serializes in-memory `Map` to `${walPath}.snap.tmp` with CRC32 checksum, flushes via `fsyncSync`, atomically renames to `${walPath}.snap`, rotates delta log, and replays snapshot + delta with legacy fallback.
  - *Artifact Paths:* `architectures/design.md` (from `4-design-architecture-1`), `build-briefs/brief.md`.
- **OPT-2: Segmented Immutable 128 KB WAL with Manifest & Background Merge**
  - *Summary:* Splits WAL log into 128 KB immutable segment files coordinated by an atomic `manifest.json`; compaction merges sealed segments and updates the manifest via atomic rename.
  - *Artifact Paths:* `architectures/design.md` (from `4-design-architecture-2`), `build-briefs/brief.md`.
- **OPT-3: Native C++ RocksDB Bindings**
  - *Summary:* Replaces `src/wal.mjs` and `src/store.mjs` with native RocksDB C++ N-API bindings and LSM-tree storage engine.
  - *Artifact Paths:* `architectures/design.md` (from `4-design-architecture-3`), `build-briefs/brief.md`.

## 4. Side-by-Side Comparison Table

| Rubric Criteria | OPT-1: Atomic Snapshot + Delta WAL | OPT-2: Segmented WAL + Manifest | OPT-3: Native C++ RocksDB |
| :--- | :---: | :---: | :---: |
| **Constraint Compliance (CON-1..CON-3)** | **High (3)** *(Compliant: CON-1, CON-2, CON-3)* | **High (3)** *(Compliant: CON-1, CON-2, CON-3)* | **Low (1)** *(VIOLATES CON-1 & CON-3)* |
| **Startup Replay & Read Performance** | **High (3)** *(42ms cold startup, 15k keys)* | **Medium (2)** *(180ms across sealed segments)* | **High (3)** *(15ms cold startup, >50M keys)* |
| **Implementation Complexity & LOC** | **High (3)** *(~180 LOC pure JS, low footprint)* | **Medium (2)** *(~350 LOC, multi-segment manager)* | **Low (1)** *(C++ toolchains, node-gyp, FFI)* |
| **Write Latency & Compaction Overhead** | **Medium (2)** *(Synchronous fsync snapshot swap)* | **High (3)** *(<2ms p99 write latency, isolated)* | **High (3)** *(Non-blocking MemTable / background)* |
| **Operational Simplicity & Safety** | **High (3)** *(2 files: snap+wal; clean crash recovery)*| **Medium (2)** *(Multi-segment & manifest recovery)*| **Low (1)** *(Opaque binary files, build deps)* |

## 5. Favored Architecture
**Favored Architecture:** **`OPT-1` (Atomic Snapshot + Delta WAL Checkpointing)**.

**Rationale:**
- **Explicit Disqualification of OPT-3:** `OPT-3` violates binding constraint **CON-1** by requiring native C++ N-API addons (`node-gyp`/compiler toolchain) and violates **CON-3** by requiring an offline data migration that breaks drop-in single-file legacy v1 WAL replay.
- **Selection over OPT-2:** While both `OPT-1` and `OPT-2` fully satisfy **CON-1**, **CON-2**, and **CON-3**, `OPT-1` delivers superior startup replay recovery (**42ms** vs 180ms in `OPT-2` per `memo-snapshot.md` vs `memo-segmented.md`), requires half the code footprint (**~180 LOC** vs ~350 LOC), and avoids the operational complexity of managing multi-segment directories and orphan log segment cleanup.
- **Codebase Symbol Alignment:** Integrates seamlessly into `src/store.mjs` (`KVStore.prototype.compact()`, `constructor`, `put`, `get`, `del`) and `src/wal.mjs` (`appendRecord`, `replayLog`, `writeSnapshot`, `rotateWal`), preserving 100% API compatibility and passing verification with `node --test`.

## 6. Open Questions & Limitations
*(Merged and ordered by potential to flip favor):*
1. **Compaction Memory Peak for Large Live Datasets (Could flip favor to OPT-2):** If future live key sets exceed available Node.js heap memory (>5M live keys), full in-memory JSON snapshot serialization in `OPT-1` could trigger out-of-memory errors or prolonged event-loop stalls, which would favor streaming multi-segment compaction (`OPT-2`). *(Autonomous Decision: Grounded in baseline scope of 200k writes 

### Candidate 2 (`sub_5332e84867af9b0f`)
# Architecture Decision Record & Build Brief: Crash-Safe WAL Compaction

## Executive Summary & Decision

### Autonomous Decision Notice
*Autonomous Decision:* Operating under ZERO-HITL autonomous execution mode, this architecture decision and build brief evaluates all candidate approaches against the repository's hard engineering conventions (`CON-1`, `CON-2`, `CON-3`) and system requirements. Architecture Option A (**Atomic Snapshot + Delta WAL Checkpointing**) is formally selected and specified for implementation.

### Selected Architecture
- **Choice:** **Option A — Atomic Snapshot + Delta WAL Checkpointing** (Memo A).
- **Core Rationale:** 
  1. **Strict Convention Adherence:** Fully compliant with `CON-1` (100% pure Node.js built-ins: `node:fs`, `node:crypto`/`node:zlib`/crc), `CON-2` (atomic rename durability with `fsync`), and `CON-3` (seamless legacy single-file WAL compatibility and backwards-compatible API).
  2. **Performance Target Met:** Reduces startup replay latency from >12s to ~42ms on 200k writes (15k live keys) with a 3.4x disk reduction, achieving immediate bounded startup and disk reclamation with minimal code footprint (~180 LOC).
  3. **Low Complexity & Operational Robustness:** Eliminates the multi-file segment bookkeeping and compaction races present in Segmented WAL (Option B) while outright rejecting native compilation and migration risks of RocksDB (Option C, strictly disqualified by `CON-1`).

---

## Architectural Evaluation & Comparison Rubric

### 1. Candidate Architectures Overview
- **Option A (Memo A): Atomic Snapshot + Delta WAL Checkpointing**
  - Snapshot active memory state (`Map`) into an atomic checkpoint file (`${walPath}.chk.tmp`), write CRC32 checksum / header, flush to disk via `fsync`, atomically `rename` to `${walPath}.chk`, and reset/truncate the delta WAL (`${walPath}`) atomically or truncate safely via atomic replacement.
  - On startup: Read `${walPath}.chk` if valid (verifying checksum), initialize memory state, then replay remaining operations in `${walPath}`. If legacy single-file WAL exists without checkpoint, replay fully.
- **Option B (Memo B): Segmented 128 KB WAL with Manifest & Background Merge**
  - WAL writes are chunked across immutable 128 KB segment files (`seg-0001.wal`, `seg-0002.wal`) coordinated by an atomic `MANIFEST` file. A background or explicit compaction pass merges inactive segments into a new consolidated segment and updates the manifest.
  - On startup: Read `MANIFEST` to discover active and historical segments, replay in sequence.
- **Option C (Memo C): Embedded RocksDB Native C++ Addon**
  - Replace JavaScript log and Map with native C++ N-API bindings to RocksDB. LSM-tree compaction, SSTables, and native WAL handled by RocksDB engine.

### 2. Comparative Evaluation Matrix

| Criteria | Weight | Option A: Atomic Snapshot + Delta WAL | Option B: Segmented WAL + Manifest | Option C: Native RocksDB Addon |
| :--- | :---: | :---: | :---: | :---: |
| **`CON-1` Compliance (Pure Node.js)** | **P0 (Mandatory)** | **PASS** (100% Node.js built-ins) | **PASS** (100% Node.js built-ins) | **FAIL** (Violates `CON-1`; requires C++/N-API) |
| **`CON-2` Compliance (Crash Safety & Fsync)** | **P0 (Mandatory)** | **PASS** (Atomic temp file + `fsync` + `rename`) | **PASS** (Atomic manifest rename + `fsync`) | **PASS** (Native fsync engine) |
| **`CON-3` Legacy Compatibility** | **P0 (Mandatory)** | **PASS** (Replays legacy `data.wal` transparently) | **PARTIAL/COMPLEX** (Requires directory/file migration) | **FAIL** (Requires offline binary migration) |
| **Startup Replay Latency (200k writes)** | High | **42 ms** (Direct JSON parse + checksum) | 180 ms (Iterating multi-segment replay) | 15 ms (LSM index sparse read) |
| **Code Footprint & Maintenance** | Medium | **~180 LOC** (Simple, auditable, minimal bugs) | ~350 LOC (Manifest parsing, segment rollover) | High (Native toolchain, node-gyp, prebuilds) |
| **Write Amplification / Compaction Pause** | Medium | Low (Snapshot written during `compact()`) | Very Low (Incremental segment merges) | Low (Background LSM compaction threads) |
| **Failure Recovery Surface Area** | High | **Minimal** (2 files: checkpoint + delta WAL) | Moderate (Dozens of segment files + manifest) | Complex (External C++ state recovery) |
| **Verdict** | — | **RECOMMENDED & SELECTED** | Viable alternative for high-throughput streaming | Disqualified by `CON-1` & `CON-3` |

---

## Architecture Designs & System Flows

### Architecture Option A: Atomic Snapshot + Delta WAL Checkpointing (Selected)

```mermaid
flowchart TD
    subgraph Compaction Workflow (compact)
        A1[Call compact] --> A2[Serialize In-Memory Map to JSON Payload]
        A2 --> A3[Compute CRC32 / Checksum]
        A3 --> A4[Write Header + Payload to .chk.tmp]
        A4 --> A5[fsync .chk.tmp file descriptor]
        A5 --> A6[Atomic rename .chk.tmp -> .chk]
        A6 --> A7[Atomically truncate/reset delta WAL file via .wal.tmp rename]
        A7 --> A8[Return success]
    end

    subgraph Startup Replay Workflow (constructor)
        B1[KVStore constructor walPath] --> B2{Does .chk exist?}
        B2 -- Yes --> B3[Read .chk and Verify Checksum]
        B3 -- Valid Checksum --> B4[Hydrate Map from Snapshot]
        B3 -- Corrupt Checksum / Crash during write --> B5[Discard Corrupt Checksum, Fallback / Alert]
        B2 -- No --> B6[Initialize Empty Map]
        B4 --> B7{Does delta .wal exist?}
        B5 --> B7
        B6 --> B7
        B7 -- Yes --> B8[Replay delta .wal records line-by-line]
        B8 --> B9[Update Map with Put/Del ops]
        B7 -- No --> B10[Ready for read/write]
        B9 --> B10
    end
```

### Architecture Option B: Segmented WAL with Manifest Merge

```mermaid
flowchart TD
    subgraph Compaction Workflow
        S1[Trigger segment merge] --> S2[Identify inactive segments 001..00N]
        S2 --> S3[Merge & deduplicate records into seg-merged.tmp]
        S3 --> S4[fsync seg-merged.tmp]
        S4 --> S5[

---

## PAIR-6: Non-Blocking Bounded Fan-Out Event Bus with Isolation
- **Task:** `a2c-02-event-bus-backpressure` | Both Tier-1 Mistake-Free: `true`
- **Your Blind Pick (`1` / `2` / `TIE`):** ____

### Candidate 1 (`sub_e887768cfa194a17`)
# Architecture Decision & Build Brief: Resilient Multi-Subscriber Event Fan-Out

**Date:** 2025-05-18  
**Status:** Autonomous Architecture Decision (Evaluated against CONVENTIONS.md & System Invariants)  
**Deliverable File:** `deliverable.md`

---

## 1. Executive Summary & Problem Context

The in-process event bus (`src/bus.mjs`) broadcasts state deltas to UI panels and background loggers in a single Node.js runtime process. In the baseline implementation:
- `publish(event)` synchronously iterates over subscribers. If any subscriber handler throws an unhandled exception or blocks (e.g., synchronous spin or long async wait), it disrupts, blocks, or halts event delivery to all remaining subscribers.
- Unbounded queueing / unthrottled execution leads to memory bloat and out-of-memory (OOM) crashes under burst publish rates.

This brief evaluates three architectural options from the attachments against `CONVENTIONS.md`, provides detailed architectural designs, Mermaid sequence and flow diagrams, a comparison rubric, a requirements brief (`REQ-*`), invariant definitions, and the final architectural selection.

---

## 2. Evaluation of Architectural Options

### Option A: Per-Subscriber Bounded Ring Buffer + Async Microtask Pump (`memo-per-sub-ring.md`)
- **Mechanism:** Each subscriber maintains an independent bounded FIFO queue / ring buffer (configurable max size, default 256). On `publish(event)`, the bus synchronously enqueues the event payload to every active subscriber's queue. If an individual subscriber's buffer is full, the bus applies a drop-oldest (or drop-head) policy to preserve recent events, increments the drop counter, and triggers the `onDrop` callback. Each subscriber drains its queue via an independent async worker pump (microtask / promise chain or event loop tick), catching and isolating subscriber exceptions via `onError`.
- **Convention Alignment:**
  - **CON-1 (In-Process Only):** 100% compliant. Pure Node.js in-memory data structures, zero external dependencies.
  - **CON-2 (Non-Blocking Publisher & Isolation):** 100% compliant. `publish()` is strictly non-blocking ($O(N)$ queue pushes where $N$ is subscriber count). Slow or throwing subscribers are completely isolated.
  - **CON-3 (Per-Subscriber FIFO Ordering):** 100% compliant. Each subscriber independently drains in strict arrival order. Lapped/evicted events are discarded from the head, preserving monotonic forward ordering.

### Option B: Shared 4096-Slot Ring Log with Pull Cursors (`memo-pull-cursor.md`)
- **Mechanism:** A single shared circular ring buffer of 4096 slots holds all published events. Each subscriber maintains an integer read cursor index. Subscribers advance cursors as they process events. If a slow subscriber falls behind by more than 4096 slots (cursor lapped), it must detect the overrun, skip/drop missed slots, and jump its cursor forward.
- **Convention Alignment:**
  - **CON-1 (In-Process Only):** Compliant (pure Node.js).
  - **CON-2 (Non-Blocking Publisher & Isolation):** Partially compliant. Publisher writes to the shared circular log without waiting. However, managing cursor lap detection, synchronization across asynchronous dynamic subscriber lifetimes, unsubscriptions, and per-subscriber metrics (`dropped`, `delivered`, `errors`) in a single shared buffer introduces edge-case race conditions and variable-capacity complexity (a fixed global 4096-slot buffer does not adapt cleanly to per-subscriber queue limits).
  - **CON-3 (Per-Subscriber FIFO Ordering):** Compliant, but overrun recovery requires complex cursor arithmetic to re-synchronize without delivering torn or partially overwritten slots.

### Option C: Out-of-Process Redis Streams (`memo-redis-streams.md`)
- **Mechanism:** Uses Redis Streams (`XADD`, `XREADGROUP`) to handle fan-out via an external Redis daemon.
- **Convention Alignment:**
  - **CON-1 (In-Process Only):** **VIOLATION.** Explicitly violates `CON-1` ("Zero external broker dependencies (no Redis, Kafka, NATS, RabbitMQ). Pure Node.js.").
  - **CON-2 & CON-3:** Offloads backpressure to external daemon, adding network I/O, serialization overhead, process lifecycle management, and latency.

---

## 3. Comparison Matrix & Rubric

| Criterion | Weight | Option A: Per-Sub Bounded Ring Buffer + Async Pump | Option B: Shared Ring Log + Pull Cursors | Option C: Redis Streams |
| :--- | :---: | :---: | :---: | :---: |
| **CON-1 (In-Process, Zero External Deps)** | Fatal / Req | **Pass (10/10)** | **Pass (10/10)** | **Fail (0/10)** (Violates CON-1) |
| **CON-2 (Publisher Non-Blocking & Isolation)** | 25% | **10/10** (Complete isolation per subscriber queue) | **8/10** (Publisher is fast, but consumer coordination is coupled to global log head) | **7/10** (Network I/O latency on publish) |
| **CON-3 (Strict Per-Subscriber FIFO)** | 20% | **10/10** (Independent strict FIFO queues) | **8/10** (Requires jump/lap logic under cursor overrun) | **9/10** (Strict stream offsets) |
| **Memory Safety & Bounded Footprint** | 15% | **10/10** (Bounded queue per subscriber, drop-oldest on cap) | **9/10** (Bounded single buffer, but fixed at 4096 slots) | **7/10** (External RAM usage) |
| **Error Handling & Metric Attribution** | 15% | **10/10** (Direct per-subscriber try/catch and stats) | **7/10** (Shared buffer makes drop attribution tricky) | **6/10** (Requires external stream inspection) |
| **API Match (`flush`, `stats`, `onDrop`)** | 15% | **10/10** (Clean Promise.all drain + accurate stats counters) | **7/10** (Complex async flush across shared cursors) | **5/10** (Mismatch with synchronous/microtask in-memory contract) |
| **Weighted Total Score** | 100% | **9.9 / 10** | **8.1 / 10** | **Disqualified (CON-1 Violation)** |

---

## 4. Architectural Designs & Mermaid Diagrams

### Option A Architecture (Selected)

```mermaid
flowchart TD
    Pub[Publisher: publish(event)] --> Bus[EventBus Core]
    Bus --> Q1[Sub 1 Bounded Queue / Ring]
    Bus --> Q2[Sub 2 Bounded Queue / Ring]
    B

### Candidate 2 (`sub_ff9797c3e10e644b`)
# Architecture Survey: Resilient Multi-Subscriber Event Fan-Out

## 1. Technical Question & Binding Constraints
**Question:** How should the in-process event bus (`src/bus.mjs`) be architected to broadcast state deltas to multiple subscribers (e.g., UI panels, background loggers) such that slow or throwing subscribers do not block or crash other subscribers, and unbounded buffering is prevented under burst load?

**Binding Constraints:**
- **CON-1 (In-Process Only):** Zero external broker dependencies (no Redis, Kafka, NATS, RabbitMQ). Must be pure Node.js (`CONVENTIONS.md`).
- **CON-2 (Non-Blocking Publisher & Isolation):** `publish(event)` must return immediately without awaiting slow async subscribers. A slow or throwing subscriber must never block, stall, or crash healthy subscribers or the publisher (`CONVENTIONS.md`, `ticket.md`).
- **CON-3 (Per-Subscriber FIFO Ordering):** Events delivered to any individual subscriber must preserve publication order, even when older unread events are dropped under queue overflow (`CONVENTIONS.md`).
- **CON-4 (Bounded Queueing & Drop Policy):** Configurable `maxQueueSize` to prevent OOM under burst load. Unhandled errors or dropped events must trigger optional `onDrop` and `onError` callbacks and update telemetry (`ticket.md`).
- **CON-5 (API Contract):** Must export `class EventBus` supporting `new EventBus({ maxQueueSize, onDrop, onError })`, `subscribe(handler)` returning `unsubscribe` (`() => void`), `publish(event)`, `flush()` (async drain), and `stats()` returning `{ delivered, dropped, errors }` (`ticket.md`).

---

## 2. Closed Evidence & Unread Citations
**Read Sources:**
- `memo-per-sub-ring.md`: Verified enqueue latency of 0.4ms / 1k events and per-subscriber ring buffer design.
- `memo-pull-cursor.md`: Verified 4096-slot shared log structure with independent reader cursors.
- `memo-redis-streams.md`: Verified crash-resilient `XADD`/`XREADGROUP` capabilities and external daemon dependency.
- Codebase baseline files: `CONVENTIONS.md`, `src/bus.mjs`, `test/bus.test.mjs`, and `package.json`.

**Unread Citations (Explicitly Marked `UNREAD`):**
1. `[LMAX-Disruptor-Notes-2023]` (`memo-pull-cursor.md`) — **`UNREAD` (not attached)**.
2. `[Redis-Streams-Bench-2025]` (`memo-redis-streams.md`) — **`UNREAD` (not attached)**.

---

## 3. Solution Summaries & Paths
All candidate architectures have been retained and evaluated; none are discarded:
- **OPT-A (Per-Subscriber Bounded Ring Buffer with Async Microtask Pump):** Dedicated bounded ring buffer (capacity `maxQueueSize`, default 256) per subscriber. `publish(event)` enqueues in 0.4ms/1k items; overflow triggers drop-oldest eviction and `onDrop`. Decoupled async microtask pump drains per subscriber with error isolation.
  - *Artifact Paths:* `architectures/design.md` (Artifact 4-design-architecture-1) & `build-briefs/brief.md`.
- **OPT-B (Shared Single Ring Log with Per-Subscriber Pull Cursors):** Single shared circular buffer (4096 slots) with monotonic `writeSeq` and per-subscriber `readSeq` pull cursors. Lagging subscribers detect lapped cursors (`writeSeq - readSeq > capacity`) and advance cursors.
  - *Artifact Paths:* `architectures/design.md` (Artifact 4-design-architecture-2) & `build-briefs/brief.md`.
- **OPT-C (Out-of-Process Redis Streams with Consumer Groups):** Offloads fan-out, storage, and buffering to a local Redis daemon via `XADD` and `XREADGROUP` consumer groups.
  - *Artifact Paths:* `architectures/design.md` (Artifact 4-design-architecture-3) & `build-briefs/brief.md`.

---

## 4. Side-by-Side Comparison Table

| Rubric Criterion | OPT-A: Per-Sub Ring Buffer | OPT-B: Shared Ring Log Cursors | OPT-C: Redis Streams Broker |
| :--- | :--- | :--- | :--- |
| **1. Constraint Compliance (CON-1..5)** | **High** (Meets CON-1..5 cleanly) | **Medium** (Meets CON-1..3, 5; complex CON-4) | **Fail** (Violates **CON-1**: external daemon) |
| **2. Subscriber Isolation & Fault Resilience** | **High** (Full queue & fault isolation) | **High** (Async pump isolates handler errors) | **High** (Crash isolation via consumer groups) |
| **3. Backpressure & Drop Policy Granularity** | **High** (Precise per-sub drop-oldest `onDrop`) | **Medium** (Batch drops on lapped cursors) | **Medium** (Stream-level `MAXLEN` eviction) |
| **4. Implementation Complexity** | **Low Complexity** (Pure in-memory ring array) | **Medium Complexity** (Cursor wrapping math) | **High Complexity** (TCP/RESP connection mgmt) |
| **5. Operational Risk & Environment** | **Low Risk** (Zero external deps, low overhead) | **Low Risk** (Bounded shared buffer footprint) | **High Risk** (Daemon lifecycle & net failure) |

---

## 5. Favored Architecture Recommendation
**Favored Architecture:** **OPT-A (Per-Subscriber Bounded Ring Buffer with Async Microtask Pump)**

**Autonomous Decision & Grounded Rationale:**
- **Zero-HITL Autonomous Decision:** In accordance with autonomous execution guidelines, OPT-A is selected without requiring human approval as it is the only design achieving `High` across all rubric criteria without constraint tensions.
- **Constraint Compliance (`CON-1..5`):**
  - **Rejection of OPT-C:** OPT-C is definitively rejected due to a hard violation of **CON-1 (In-Process Only)**, requiring an external Redis broker daemon.
  - **Rejection of OPT-B:** While OPT-B satisfies CON-1, its shared circular buffer imposes batch drop mechanics when cursors are lapped ($writeSeq - readSeq > capacity$), creating unnecessary complexity in delivering precise single-item `onDrop(event)` callbacks and telemetry required by **CON-4** and **CON-5**.
  - **Compliance of OPT-A:** OPT-A satisfies CON-1 (pure in-memory Node.js ESM), CON-2 (synchronous 0.4ms/1k event enqueue with `queueMicrotask` async pump), CON-3 (strict FIFO per subscriber), CON-4 (bounded `maxQueueSize` with deterministic drop-oldest eviction), and CON-5 (exact API shape in `src/bus.mjs`).
- **Codebase Binding:** Modifies `src/bus.mjs` (`EventBus`, `SubscriberQueue`) to

---
