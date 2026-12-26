+++
version = 2
key = "dream-developer-opt-joint"
title = "DreamDeveloper (Zero-HITL Optimized)"
description = "Trace-optimized zero-HITL DreamDeveloper: parallel discovery+constraints, concrete change-order plan, worktree-pinned implementation, dual-lens parallel review, and bounded repair/verdict loop."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "discover-baseline"
title = "Discover Story & Codebase Baseline"
short = "baseline"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "baseline-and-story.md", required = true }]

[[step]]
key = "discover-constraints"
title = "Collect Constraints & Interfaces"
short = "constraints"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "constraints-and-interfaces.md", required = true }]

[[step]]
key = "plan"
title = "Concrete Design & Change-Order Plan"
short = "plan"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = [
  { path = "ticket.md", mode = "single" },
  { path = "baseline-and-story.md", mode = "single" },
  { path = "constraints-and-interfaces.md", mode = "single" },
]
outputs = [
  { path = "implementation-plan.md", required = true },
  { path = "round.md", required = true },
]

[[step]]
key = "implement"
title = "Implement Change Orders"
short = "implement"
model = ""
harness = ""
is_coding_step = true
auto_advance_default = true
inputs = [
  { path = "implementation-plan.md", mode = "single" },
  { path = "round.md", mode = "single" },
]
outputs = [
  { path = "impl-report.md", required = true },
  { path = "review-requests/*.md" },
]

[[step]]
key = "review"
title = "Independent Multi-Lens Review"
short = "review"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = [
  { path = "review-requests/*.md", mode = "each" },
  { path = "round.md", mode = "single" },
  { path = "impl-report.md", mode = "single" },
  { path = "implementation-plan.md", mode = "single" },
]
outputs = [{ path = "review-results/result.md", required = true }]

[[step]]
key = "verdict"
title = "Screen Verdict & Finalize"
short = "verdict"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = [
  { path = "review-results/*.md", mode = "complete" },
  { path = "round.md", mode = "single" },
  { path = "impl-report.md", mode = "single" },
  { path = "implementation-plan.md", mode = "single" },
]
outputs = [
  { path = "review-report.md", required = true },
  { path = "round.md" },
  { path = "approval.md" },
]
+++

# DreamDeveloper (Zero-HITL Optimized)

Autonomous 6-step DreamDeveloper preserving parallel discovery, concrete change-order planning, dual-lens independent parallel review, and bounded repair loops without HITL stalls or token bloat. Work strictly inside `{{WORKTREE}}`, use engine-assigned paths under `{{ARTIFACTS_DIR}}`, never ask the human for input, and call `alinery_phase_complete` once each step finishes.

<!-- alinery:step discover-baseline -->

Read `ticket.md` and inspect the relevant source and test files in `{{WORKTREE}}`. Do not modify repository files.

Write a concise `baseline-and-story.md` (<= 80 lines):
1. **Requirements (`REQ-1..`):** concrete outcomes required by the ticket and how each is verified.
2. **Codebase Baseline:** exact file paths, exported symbols, data shapes, invariants, and existing test command in `{{WORKTREE}}`.
3. **Edge Cases:** key boundary conditions and existing behaviors that must not regress.

Call `alinery_phase_complete`. Additional instructions: {{PROMPT_EXTRA}}

<!-- alinery:step discover-constraints -->

Read `ticket.md` and inspect `{{WORKTREE}}` for written rules (`AGENTS.md`, `CONVENTIONS.md`, `package.json`, tests) and impacted interfaces/APIs/docs. Do not modify repository files.

Write a concise `constraints-and-interfaces.md` (<= 80 lines):
1. **Constraints (`CON-1..`):** hard rules, compatibility guarantees, forbidden patterns, and exact verification commands.
2. **Interfaces & Contracts:** exact public functions, types, file formats, and error semantics that must stay compatible or change cleanly.

Call `alinery_phase_complete`. Additional instructions: {{PROMPT_EXTRA}}

<!-- alinery:step plan -->

Read `ticket.md`, `baseline-and-story.md`, and `constraints-and-interfaces.md`. Resolve all decisions autonomously using the most conventional codebase choice. Do not modify repository files.

Write two concise artifacts:
1. **`implementation-plan.md`** (machine-executable spec sheet):
   - Requirements (`REQ-1..`) and Constraints (`CON-1..`).
   - Ordered Change Orders (`CO-1..`): exact relative file paths in `{{WORKTREE}}`, exact symbols/logic to change, and each order's done-check.
   - Final verification commands to run in `{{WORKTREE}}`.
2. **`round.md`**: `Round: 1`, `Repairs: none (execute full implementation plan)`, `Settled: none`.

Call `alinery_phase_complete`. Additional instructions: {{PROMPT_EXTRA}}

<!-- alinery:step implement -->

Read `implementation-plan.md` and `round.md`.
**CRITICAL WORKTREE RULE:** Make ALL code edits and run ALL test/git commands strictly inside `{{WORKTREE}}` (never edit a parent repo outside `{{WORKTREE}}`). Never weaken, skip, or delete existing tests. Do not push or open PRs.

- On Round 1: implement every Change Order in `implementation-plan.md`, add targeted tests for every `REQ-*`, and run all verification commands inside `{{WORKTREE}}`.
- On Round 2+: fix ONLY the listed items under `Repairs`, preserve all other work, and re-run all verification commands inside `{{WORKTREE}}`.
- Ensure `git -C "{{WORKTREE}}" status --short` has no leftover scratch files.

Write `impl-report.md` (round number, files edited in `{{WORKTREE}}`, verification commands and observed pass/fail outputs) AND publish `review-requests/`:
- Round 1: write two files: `working-conformance.md` (`Lens: working-conformance`) and `hygiene-regression.md` (`Lens: hygiene-regression`).
- Round 2+: write one file: `repair.md` (`Lens: repair`).

Call `alinery_phase_complete`. Additional instructions: {{PROMPT_EXTRA}}

<!-- alinery:step review -->

You are an independent reviewer inspecting uncommitted changes strictly inside `{{WORKTREE}}`. Read your single assigned `review-requests/*.md` lens, `round.md`, `impl-report.md`, and `implementation-plan.md`. Do not edit tracked files.

Apply ONLY your assigned lens inside `{{WORKTREE}}`:
- **`working-conformance`**: run `git -C "{{WORKTREE}}" diff --stat` and every verification command yourself; verify every `REQ-*` and `CO-*` against the actual diff and edge-case probes.
- **`hygiene-regression`**: verify every `CON-*`, confirm zero weakened/skipped existing tests, zero scratch files, clean diff scope, and zero regressions on existing behavior.
- **`repair`**: verify every listed repair is fixed in `{{WORKTREE}}` and all verification commands still pass.

A finding is `blocking` ONLY if it is an unmet `REQ-*`/`CO-*`, failing test/verification command, broken `CON-*`, or reproduced regression with exact path/output evidence. Style/naming/extra-feature preferences are `notes` and never block.

Write `review-results/result.md` with: `Lens`, `Verdict` (`clean` or `blocking`), blocking findings (if any, with exact file + repro + minimal fix), and verified commands. Call `alinery_phase_complete`. Additional instructions: {{PROMPT_EXTRA}}

<!-- alinery:step verdict -->

Read all `review-results/*.md`, `round.md`, `impl-report.md`, and `implementation-plan.md`. Screen findings strictly: keep a finding as `blocking` only if it has concrete failing-check or unmet-requirement evidence; demote all style/preference items to notes.

Write `review-report.md` summarizing the round verdict, verified commands, and any remaining blocking findings.

**Branching decision (emit EXACTLY ONE of `round.md` OR `approval.md`, NEVER both):**
- If any real blocking finding remains AND `round < 3`: write **`round.md`** (`Round: <N+1>`, exact `Repairs` list with file/evidence/expected fix, and `Settled` items) and do NOT write `approval.md`.
- If the review is clean OR `round >= 3`: write **`approval.md`** recording approval and any remaining caveats, and do NOT write `round.md`.

Call `alinery_phase_complete`. Additional instructions: {{PROMPT_EXTRA}}
