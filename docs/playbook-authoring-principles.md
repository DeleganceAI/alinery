# Playbook Authoring Principles

Practical guidance for designing, refactoring, and reviewing Alinery playbooks.

This guide records empirically validated authoring principles and topology trade-offs distilled from multi-model benchmark evaluations across 1,173 live trials. Every principle here is **model-independent**: good playbook structure should work reliably regardless of which model runs a session, and should support both human-steered review (**Wait for me**) and auto-advance execution from the same definition.

For engine and daemon architectural invariants (ownership, execution records, occurrence binding, completion gates, and coding exclusivity), see [playbook-design-guidance.md](playbook-design-guidance.md).

## Right-sizing playbook depth: every step should earn its session

Multi-step playbooks exist to give agents clear roles, fresh-context isolation, parallel execution, durable artifact handoffs, and explicit human review checkpoints. At the same time, every extra serial step multiplies latency, token spend, and summarization risk.

- **Make every step earn its session:** Add a new step when it buys at least one of:
  1. **Independent verification (`author != verifier`):** Fresh context eliminates author confirmation bias during review, testing, or adversarial audits.
  2. **Parallel `[each]` fan-out:** Per-source reading or per-module auditing gives every item uncrowded context and scales across concurrent sessions.
  3. **Strict precision or negative-constraint gates:** Non-oracle research, citation assurance, or compliance audits where structured separation prevents conflating excluded, unpublished, or inaccessible material with supported findings.
  4. **Human review checkpoints:** Pausing before expensive or irreversible downstream work via the completion gate (`auto_advance_default = false`).
  5. **Multi-wave or large-horizon work:** Iterative discovery or sliced delivery that exceeds one session's effective context horizon.
- **Avoid padded serial prose chains:** Do not split one tightly coupled planning task into four consecutive single-writer summaries or insert copy-only passthrough hops between steps. Keep serial critical-path depth lean (typically **3 to 6 stages**).

## The 10 empirical principles of playbook design

### 1. Optimize critical-path hop depth first
Keep serial critical-path depth to **3 to 6 stages**. Every extra serial prose hop adds latency, token overhead, and summarization loss. Fusing redundant serial planning steps or copy-only passthrough hops consistently delivers the largest gains in both quality and cost.

### 2. Spend context isolation on verification and parallel fan-out
Allocate fresh agent sessions where independence materially improves accuracy:
- Separate implementation from adversarial verification (`author != verifier`) in a fresh session.
- Use `[each]` fan-out for per-source readings or per-module audits so each item gets full, uncrowded attention.
- Keep tight conversational refinement inside one session instead of splitting it across serial handoffs.

### 3. Give every loop and fan-out an explicit early-exit branch
Every wildcard fan-out and every retry or discovery loop needs a clean, truthful stopping route:
- Pair wildcard producers with an explicit empty-fanout exit (for example, `empty-wave.md` routing to `finish-empty`, or a terminal summary artifact outside the wildcard selector) so zero-member outcomes close cleanly without stalling or fabricating items.
- Bound automated repair and discovery loops explicitly (for example, `attempt < 2` or `wave < 3` before pausing for human direction) to prevent silent budget exhaustion.

### 4. Pass machine-shaped contracts between steps
Structured, verifiable handoffs outperform narrative prose across hops. Use stable identifiers (`REQ-1`, `CON-1`, `S-1`), explicit file/boundary lists, concrete dispositions (`INCLUDE`, `EXCLUDE`, `BUG_CONFIRMED`, `CLEAN`), and exact executable verification commands so downstream steps do not have to infer requirements from essays.

### 5. Bound fan-out cardinality, prune dead lanes, and keep triage transparent
Unbounded fan-out or dead search lanes waste tokens, while opaque triage silently drops subtle items:
- Cap wave expansion to meaningful, deduplicated candidates and skip unavailable or redundant lanes.
- Whenever a triage or planning step filters candidates into a wildcard `[each]` fan-out that merges into a `[complete]` synthesis step, emit a companion **triage/exclusion manifest** (for example, `reading-wave.md` or `triage-log.md`) and bind it into synthesis so dropped or deferred items remain inspectable.

### 6. Put human review in the completion gate, not prompt-only rituals
Alinery playbooks should work cleanly both when steered by a human (**Wait for me**, `auto_advance_default = false`) and when run with **Auto-advance** enabled:
- Put routine review and steering behind the engine's completion gate (`auto_advance_default = false`), not prompt instructions like "ask the user to approve before writing the artifact."
- Instruct every step to complete its substantive work, write its assigned artifact(s) with a clear recommendation, tradeoffs, and open questions, and call `alinery_phase_complete`.
- Under **Wait for me**, the app pauses at **Ready for review** so the human can inspect, chat, request revisions, and click **Continue**. Under **Auto-advance**, the exact same playbook proceeds cleanly using the documented recommendation without stalling on an unanswered conversational question.
- Reserve staying interactive *without* completing strictly for genuine blockers (contradictory requirements, missing access, or hitting a bounded retry cap).

### 7. Pin `{{WORKTREE}}` explicitly in every coding and audit step
Multi-module audits and worktree-based fixes frequently drift into parent checkouts or sibling directories if the working directory is only implied. State `{{WORKTREE}}` explicitly inside every coding, reproduction, and git-verification step, and instruct agents to run `git -C "{{WORKTREE}}" status` and `git -C "{{WORKTREE}}" diff` to verify edits live inside the task worktree.

### 8. End every step with an explicit completion contract
Unambiguous step endings prevent missed completions, half-written handoffs, and parallel-batch races across every model. End each step prompt with a direct completion contract naming the exact artifact(s) to write for each outcome before calling `alinery_phase_complete`.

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
