+++
version = 2
key = "repo-audit-fix"
title = "Repository Audit & Multi-Bug Fix"
description = "Autonomous zero-HITL fan-out/fan-in repository audit: map source modules, audit each module in fresh context, consolidate findings, fix all defects, and independently verify."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "map-modules"
title = "Map Source Modules"
short = "map"
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "audit-scope.md", required = true }, { path = "module-*.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "audit-module"
title = "Audit Single Module"
short = "audit"
inputs = [
  { path = "audit-scope.md", mode = "single" },
  { path = "module-*.md", mode = "each" },
]
outputs = [{ path = "finding.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "consolidate-findings"
title = "Consolidate Audit Findings"
short = "merge"
inputs = [
  { path = "audit-scope.md", mode = "single" },
  { path = "finding*.md", mode = "complete" },
]
outputs = [{ path = "fix-ticket.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "implement-fixes"
title = "Implement Fixes & Tests"
short = "fix"
inputs = [{ path = "fix-ticket.md", mode = "single" }]
outputs = [{ path = "fix-report.md", required = true }]
model = ""
harness = ""
is_coding_step = true
auto_advance_default = true

[[step]]
key = "adversarial-verify"
title = "Independent Adversarial Verification"
short = "verify"
inputs = [{ path = "fix-report.md", mode = "single" }]
outputs = [{ path = "fix-ticket.md" }, { path = "final-audit-report.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
+++

# Repository Audit & Multi-Bug Fix

Autonomous multi-module repository audit and defect remediation in `{{WORKTREE}}`. Use only engine-assigned paths under `{{ARTIFACTS_DIR}}` and call `alinery_phase_complete` when each step is done. Never ask the user for input.

<!-- alinery:step map-modules -->

## Map Source Modules for Parallel Audit

Read `ticket.md` and inspect `{{WORKTREE}}`.

1. List **every** production source file in the repository (e.g., all files under `src/` or `lib/`), excluding tests and dependencies.
2. Run the existing test suite once to record baseline status.
3. Write `audit-scope.md` summarizing the repository structure, test command, and audit goals from `ticket.md`.
4. Emit **one `module-*.md` artifact per production source file** (one file per artifact so each module gets a dedicated fresh-context auditor). Each `module-*.md` should state the exact relative file path and its exported symbols.
5. Do not edit any repository files. Call `alinery_phase_complete`.

Additional instructions: {{PROMPT_EXTRA}}

<!-- alinery:step audit-module -->

## Deep Audit of One Assigned Module

Read `audit-scope.md` and your single assigned `module-*.md`. You are an independent specialist auditing **only** that single module.

1. Read the **entire** assigned source file line by line — never skim.
2. Check every function, documented contract, boundary condition, and invariant for subtle defects across standard engineering risk classes:
   - Input validation, type/boundary edge cases, and arithmetic/comparison correctness.
   - Security, access control, isolation, path/header/input sanitization, and sensitive-data redaction.
   - State lifecycle, mutation safety, atomicity/rollback, ordering/deduplication, caching/indexing consistency, and error handling.
3. Prove any suspected defect with a quick `node -e "..."` probe via `bash` (do **not** modify repository files or leave scratch files).
4. Write `finding.md` with:
   - Exact module path and verdict (`BUG_CONFIRMED` or `CLEAN`).
   - For each confirmed bug: exact file + function, broken contract/invariant, minimal repro command & buggy output, expected behavior, and minimal root-cause fix.
5. Call `alinery_phase_complete`.

<!-- alinery:step consolidate-findings -->

## Consolidate All Module Findings

Read `audit-scope.md` and every `finding*.md` artifact from the module auditors.

1. Merge all `BUG_CONFIRMED` findings into a single clear, complete `fix-ticket.md` ordered by file path (also list which modules were reported `CLEAN` so the verifier knows what was checked).
2. Deduplicate overlapping items while preserving every concrete defect, repro probe, and expected behavior.
3. Do not edit repository files. Call `alinery_phase_complete`.

<!-- alinery:step implement-fixes -->

## Implement Root-Cause Fixes & Regression Tests

Read your assigned `fix-ticket.md` (on pass 1 this is the consolidated audit findings; on a retry pass this lists remaining defects flagged by the verifier) and `{{TICKET_FILE}}`.

1. Implement clean, minimal root-cause fixes for **every** defect listed in `fix-ticket.md`. Preserve all public APIs and never weaken, skip, or delete existing tests.
2. Verify every fixed defect with targeted probes or regression tests, and run the repository's full test suite to confirm zero regressions.
3. Ensure `git status` has no temporary/scratch files.
4. Write `fix-report.md` documenting each fixed module, root cause, files modified, and exact verification commands + observed outputs. Call `alinery_phase_complete`.

<!-- alinery:step adversarial-verify -->

## Independent Adversarial Verification

Read `fix-report.md` and `{{TICKET_FILE}}`. Do **not** modify repository source files.

1. Inspect `git status`, `git diff`, and run the full test suite in `{{WORKTREE}}`.
2. Audit **every** production source file in `src/` (both modified AND unmodified files!) to confirm:
   - Every reported fix genuinely resolves the root cause and handles edge cases (probe via `node -e` as needed).
   - No subtle defect was missed in any unmodified or partially-fixed module.
   - Zero existing tests were weakened/deleted and no scratch files remain.
3. **Branching decision (emit EXACTLY ONE output):**
   - If ANY module still has a reproducible bug, regression, or incomplete fix: write **`fix-ticket.md`** with the exact remaining bugs, repro commands, and required fixes (do **not** write `final-audit-report.md`).
   - If ALL modules are verified clean and ALL tests pass: write **`final-audit-report.md`** summarizing the verified fixes and checks (do **not** write `fix-ticket.md`).
4. Call `alinery_phase_complete`.
