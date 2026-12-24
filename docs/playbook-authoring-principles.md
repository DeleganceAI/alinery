# Playbook Authoring Principles

Practical guidance for designing, refactoring, and reviewing Alinery playbooks.

This guide records empirically validated authoring principles and topology trade-offs distilled from benchmark evaluations across 9 models and 1,173 live trials. For engine and daemon architectural invariants (ownership, execution records, occurrence binding, completion gates, and coding exclusivity), see [playbook-design-guidance.md](playbook-design-guidance.md).

## When *not* to use a deep multi-step playbook

A multi-step playbook trades extra sessions and orchestration tokens for fresh context isolation, structured verification, and parallel fan-out. Choosing the wrong topology wastes 4-6x tokens without improving outcomes.

- **Inside single-context frontier capacity:** For bounded tasks that fit comfortably inside one frontier model's effective context (for example, a ~10-file service change or a ~50-document / <100k-token corpus without strict negative-constraint gates), a single-session agent or 1-step playbook (`one-shot`, `free-form`) often matches a deep multi-step playbook at 4.5-6x lower token cost.
- **Where multi-step playbooks earn their keep:**
  1. **Strict negative-constraint and precision gates:** Non-oracle research, citation assurance, or compliance audits where unguided single agents and ad-hoc swarms over-cite, hallucinate, or blur excluded material into conclusions.
  2. **Capability-lifting smaller or cheaper models:** Structured decompositions with crisp contracts routinely lift smaller models to match or beat unguided frontier models.
  3. **Independent verification (`author != verifier`) and parallel `[each]` audits:** Fresh contexts eliminate author confirmation bias and allow per-module or per-source depth without context crowding.
  4. **Multi-wave or large-horizon tasks:** Work that exceeds a single session's effective context window or requires human checkpoints before committing downstream effort.

## The 10 empirical principles of playbook design

### 1. Optimize critical-path hop depth first
Keep serial critical-path depth to **3-6 stages**. Every extra serial prose hop adds latency, token overhead, and summarization loss. Fusing redundant serial planning or passthrough steps (such as collapsing pure copy-forwarding hops) consistently produces the largest quality gains and 2-5x lower cost.

### 2. Spend context isolation on verification and parallel fan-out
Allocate fresh agent sessions where independence actually changes accuracy:
- Separate implementation from adversarial verification (`author != verifier`) in a fresh session.
- Use `[each]` fan-out for per-source readings or per-module audits so each item gets full, uncrowded attention.
- Keep tight conversational iteration inside a single session instead of splitting it across serial handoffs.

### 3. Give every loop and fan-out an explicit early-exit branch
Every wildcard fan-out and every retry/discovery loop must have a clean, truthful stopping route:
- Pair wildcard producers with an explicit empty-fanout exit (for example, `empty-wave.md` routing to `finish-empty`, or a terminal summary artifact outside the wildcard selector) so zero-member outcomes close cleanly without stalling or fabricating items.
- Bound automated repair and discovery loops explicitly (for example, `attempt < 2` or `wave < 3` before pausing for human direction) to prevent silent budget exhaustion.

### 4. Pass machine-shaped contracts between steps
Structured, verifiable handoffs outperform narrative prose across hops. Use stable identifiers (`REQ-1`, `CON-1`, `S-1`), explicit file/boundary lists, concrete dispositions (`INCLUDE`, `EXCLUDE`, `BUG_CONFIRMED`, `CLEAN`), and exact executable verification commands so downstream steps do not have to infer requirements from essays.

### 5. Bound fan-out cardinality, prune dead lanes, and keep triage transparent
Unbounded fan-out or dead search lanes waste millions of tokens, while opaque triage silently drops subtle items:
- Cap wave expansion to meaningful, deduplicated candidates and skip unavailable or redundant lanes.
- Whenever a triage or planning step filters candidates into a wildcard `[each]` fan-out that merges into a `[complete]` synthesis step, emit a companion **triage/exclusion manifest** (for example, `reading-wave.md` or `triage-log.md`) and bind it into synthesis so dropped or deferred items remain inspectable.

### 6. Never deploy HITL playbooks unmodified for autonomous runs
Human-in-the-loop checkpoints (`auto_advance_default = false`, conversational approval rituals) are designed for real human steering. Running an unmodified HITL playbook without a human present causes stalls, premature stops, or degraded decisions. When an autonomous variant is desired, author it explicitly with deterministic defaults, bounded loops, and self-contained verification criteria rather than suppressing human prompts on a conversational graph.

### 7. Pin `{{WORKTREE}}` explicitly in every coding and audit step
Multi-module audits and worktree-based fixes frequently drift into parent checkouts or sibling directories if the working directory is only implied. State `{{WORKTREE}}` explicitly inside every coding, reproduction, and git-verification step, and instruct agents to run `git -C "{{WORKTREE}}" status` and `git -C "{{WORKTREE}}" diff` to verify edits live inside the task worktree.

### 8. Write explicit step-completion contracts for smaller models
Frontier models usually infer when to finish from general runtime instructions, whereas smaller models frequently stall or omit the completion call. End each step prompt with a clear, concrete completion contract naming the artifact(s) to write before calling `alinery_phase_complete` (and remind models not to batch `alinery_phase_complete` before file writes finish).

### 9. Inline the favored handoff into the terminal artifact
Avoid leaving an unconsumed mid-graph deliverable sitting beside a separate terminal summary document that merely links out to it. Both humans and downstream agents read the terminal artifact as the deliverable; inlining the favored brief or final report into the terminal output prevents fragmented handoffs.

### 10. Pin `ticket.md` directly into terminal synthesis (no telephone-game schema loss)
Multi-hop summaries routinely paraphrase away exact JSON schemas, output formatting rules, or subtle constraints stated in the original task ticket. Always bind `ticket.md` directly as a `single` input into terminal synthesis and empty-exit steps (using a dedicated trigger role such as `wave-request.md` or `next-slice.md` for loop continuations so `ticket.md` remains an invariant seed outside the loop).

## Simulator advisory checks

Alinery's Playbook Debugger (`explore()` in `playbook-engine/src/trace.ts`) checks four of these structural risks automatically and reports them as non-blocking amber warnings alongside blocking red errors (`stale`, `stuck`, `ambiguity`):

| Advisory warning | Principle | What it catches |
| --- | --- | --- |
| `dropped-seed` | #10 | A terminal step at hop depth >= 2 writes a final deliverable without `ticket.md` (or seed) in its inputs. |
| `opaque-triage-funnel` | #5 | A planner emits wildcard fan-out -> `[each]` -> `[complete]` synthesis without passing a companion manifest/ledger into synthesis. |
| `no-empty-fanout-exit` | #3 | A wildcard producer emitting 0 members leaves a rollout with no terminal deliverable. |
| `split-leaf-output` | #9 | A mid-graph step writes an unconsumed sibling deliverable leaf alongside a separate terminal artifact. |

Use these warnings during authoring and verification in `build-playbook` (or via `npm --prefix playbook-engine run trace -- <playbook.md>`) to tighten graph structure before saving.
