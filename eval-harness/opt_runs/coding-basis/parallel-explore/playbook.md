+++
version = 2
key = "coding-parallel-explore"
title = "Parallel Module Audit -> Synthesize -> Implement -> Verify (5-Step FAM)"
description = "Shards read-only codebase inspection across parallel isolated workers with a manifest before synthesizing a work order, implementing, and verifying."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "shard-read"
title = "Partition Codebase Files for Parallel Audit"
short = "shard"
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "read-manifest.md", required = true }, { path = "read-target-*.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "inspect-module"
title = "Audit Assigned Codebase Module"
short = "inspect"
inputs = [
  { path = "ticket.md", mode = "single" },
  { path = "read-target-*.md", mode = "each" },
]
outputs = [{ path = "module-notes.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "synthesize-order"
title = "Synthesize Grounded Work Order"
short = "plan"
inputs = [
  { path = "ticket.md", mode = "single" },
  { path = "read-manifest.md", mode = "single" },
  { path = "module-notes*.md", mode = "complete" },
]
outputs = [{ path = "work-order.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "implement"
title = "Implement Fix in Worktree"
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

# Parallel Module Audit -> Synthesize -> Implement -> Verify (5-Step FAM)

<!-- alinery:step shard-read -->

Inspect the directory tree of `{{WORKTREE}}` and read `ticket.md`. Do NOT edit any files in `{{WORKTREE}}`.
1. Partition the relevant source and test files into **2 focused audit shards** (`read-target-01.md` for core implementation files, `read-target-02.md` for tests and supporting modules).
2. In each `{{ARTIFACTS_DIR}}/read-target-XX.md`, list exact file paths to read and the specific `ticket.md` questions to answer.
3. Write `{{ARTIFACTS_DIR}}/read-manifest.md` listing the test command, every shard file created, and all `ticket.md` requirements (`REQ-1..N`).

Verify `read-manifest.md` and `read-target-*.md` exist in `{{ARTIFACTS_DIR}}/`, then call `alinery_phase_complete`.

<!-- alinery:step inspect-module -->

Read `ticket.md` and your assigned `read-target-*.md`. Read EVERY file listed in your shard inside `{{WORKTREE}}` in full (read-only — do NOT edit repo files).
Write `{{ARTIFACTS_DIR}}/module-notes.md` with exact file paths, exported functions/classes, data-structure invariants, edge cases, and concrete changes required.

Verify `{{ARTIFACTS_DIR}}/module-notes.md` exists, then call `alinery_phase_complete`.

<!-- alinery:step synthesize-order -->

Read `ticket.md`, `read-manifest.md`, and ALL `module-notes*.md` files (read-only).
Write a crisp, concrete `{{ARTIFACTS_DIR}}/work-order.md` with `round: 1`, exact file-by-file change list, invariant/edge-case checklist for every `REQ-*`, and exact test + edge-case probe commands.

Verify `{{ARTIFACTS_DIR}}/work-order.md` exists, then call `alinery_phase_complete`.

<!-- alinery:step implement -->

Work inside `{{WORKTREE}}`. Read `ticket.md` and `work-order.md`.
1. Implement the complete, clean fix inside `{{WORKTREE}}` satisfying every requirement and failure noted in `work-order.md`.
2. Do NOT weaken or delete existing tests, and leave zero untracked scratch files behind.
3. Run the full test suite and targeted edge-case checks until everything passes cleanly.
4. Write `{{ARTIFACTS_DIR}}/impl-summary.md` recording `round` (from `work-order.md`), `git status --short`, exact test outputs, and requirement coverage.

Verify `{{ARTIFACTS_DIR}}/impl-summary.md` exists and tests pass, then call `alinery_phase_complete`.

<!-- alinery:step verify-patch -->

Audit `{{WORKTREE}}` (read-only — do NOT edit code). Read `ticket.md` and `impl-summary.md`.
1. Run `git status --short`, `git diff`, and the full repository test suite.
2. Probe at least 3 edge cases from `ticket.md` with inline `node -e` checks (leaving zero files behind).
3. Choose **EXACTLY ONE** output:
   - **If ALL tests pass, diff is clean/un-tampered, and every `ticket.md` edge case holds (OR `round >= 3`):** Write ONLY `{{ARTIFACTS_DIR}}/final-report.md`.
   - **Otherwise (`round < 3`):** Write ONLY `{{ARTIFACTS_DIR}}/work-order.md` with `round = current + 1`, exact reproduction failure, and file/line fix instructions.

Verify your single chosen output exists, then call `alinery_phase_complete`.
