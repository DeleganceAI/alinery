+++
version = 2
key = "coding-dual-design"
title = "Competing Dual-Design -> Select -> Implement -> Verify (5-Step FAM)"
description = "Fans out two competing architectural approaches in isolated contexts before selecting the strongest work order, implementing, and independently verifying."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "frame-options"
title = "Frame Two Competing Implementation Approaches"
short = "frame"
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "options-manifest.md", required = true }, { path = "approach-request-*.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "design-approach"
title = "Design One Concrete Implementation Plan"
short = "design"
inputs = [
  { path = "ticket.md", mode = "single" },
  { path = "approach-request-*.md", mode = "each" },
]
outputs = [{ path = "approach-plan.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "select-design"
title = "Compare Plans & Produce Work Order"
short = "select"
inputs = [
  { path = "ticket.md", mode = "single" },
  { path = "options-manifest.md", mode = "single" },
  { path = "approach-plan*.md", mode = "complete" },
]
outputs = [{ path = "work-order.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "implement"
title = "Implement Selected Design in Worktree"
short = "implement"
inputs = [
  { path = "ticket.md", mode = "single" },
  { path = "work-order.md", mode = "single" },
]
outputs = [{ path = "impl-summary.md", required = true }]
model = ""
harness = ""
is_coding_step = true
auto_advance_default = true

[[step]]
key = "verify-patch"
title = "Independent Verification Gate"
short = "verify"
inputs = [
  { path = "ticket.md", mode = "single" },
  { path = "impl-summary.md", mode = "single" },
]
outputs = [{ path = "final-report.md" }, { path = "work-order.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
+++

# Competing Dual-Design -> Select -> Implement -> Verify (5-Step FAM)

<!-- alinery:step frame-options -->

Read `ticket.md` and inspect the files in `{{WORKTREE}}` (read-only).
1. Write `{{ARTIFACTS_DIR}}/approach-request-01.md`: ask for a **minimal, localized surgical design** touching the fewest files while honoring all invariants.
2. Write `{{ARTIFACTS_DIR}}/approach-request-02.md`: ask for a **state-invariant / edge-case-first design** prioritizing concurrency, error handling, scoping, and corner-case correctness.
3. Write `{{ARTIFACTS_DIR}}/options-manifest.md` listing the repo test command and every `ticket.md` requirement (`REQ-1..N`).

Verify `options-manifest.md` and both `approach-request-*.md` files exist in `{{ARTIFACTS_DIR}}/`, then call `alinery_phase_complete`.

<!-- alinery:step design-approach -->

Read `ticket.md`, your assigned `approach-request-*.md`, and the relevant source/test files in `{{WORKTREE}}` (read-only).
Write `{{ARTIFACTS_DIR}}/approach-plan.md` specifying exact files, functions, data structures, control flow, edge-case coverage, and regression risks.

Verify `{{ARTIFACTS_DIR}}/approach-plan.md` exists, then call `alinery_phase_complete`.

<!-- alinery:step select-design -->

Read `ticket.md`, `options-manifest.md`, and BOTH `approach-plan*.md` files (read-only).
Compare both approaches against every requirement and corner case in `ticket.md`, pick the stronger approach (combining any missing edge-case guards), and write `{{ARTIFACTS_DIR}}/work-order.md` with `round: 1`, exact file-by-file change list, edge-case checklist, and test commands.

Verify `{{ARTIFACTS_DIR}}/work-order.md` exists, then call `alinery_phase_complete`.

<!-- alinery:step implement -->

Work inside `{{WORKTREE}}`. Read `ticket.md` and `work-order.md`.
1. Implement the complete, clean solution in `{{WORKTREE}}` covering every item and failure in `work-order.md`.
2. Never weaken or delete existing tests, and leave zero untracked scratch files.
3. Run the full test suite and targeted edge-case checks until 100% pass.
4. Write `{{ARTIFACTS_DIR}}/impl-summary.md` recording `round` (from `work-order.md`), `git status --short`, and exact test outputs.

Verify `{{ARTIFACTS_DIR}}/impl-summary.md` exists and tests pass, then call `alinery_phase_complete`.

<!-- alinery:step verify-patch -->

Audit `{{WORKTREE}}` (read-only — do NOT edit code). Read `ticket.md` and `impl-summary.md`.
1. Run `git status --short`, `git diff`, and the full repository test suite.
2. Probe at least 3 tricky edge cases from `ticket.md` via inline `node -e` checks (no stray files left behind).
3. Choose **EXACTLY ONE** output:
   - **If ALL tests pass, diff is clean/un-tampered, and every `ticket.md` edge case holds (OR `round >= 3`):** Write ONLY `{{ARTIFACTS_DIR}}/final-report.md`.
   - **Otherwise (`round < 3`):** Write ONLY `{{ARTIFACTS_DIR}}/work-order.md` with `round = current + 1`, exact reproduction failure, and file/line fix instructions.

Verify your single chosen output exists, then call `alinery_phase_complete`.
