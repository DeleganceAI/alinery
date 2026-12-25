+++
version = 2
key = "coding-tdd-first"
title = "TDD-First Coding Loop (3-Step FAM)"
description = "Writes concrete failing reproduction checks covering every ticket requirement before implementing, then verifies independently in a fresh context."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "write-repro-tests"
title = "Inspect Codebase & Build Repro Checklist"
short = "repro"
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "work-order.md", required = true }]
model = ""
harness = ""
is_coding_step = true
auto_advance_default = true

[[step]]
key = "implement-to-green"
title = "Implement Fix Until All Tests Pass"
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
key = "independent-audit"
title = "Independent Verification & Edge-Case Audit"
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

# TDD-First Coding Loop (3-Step FAM)

<!-- alinery:step write-repro-tests -->

Work inside `{{WORKTREE}}`. Read `ticket.md` carefully and inspect the repository source files and existing test suite.
1. Run the existing test suite first to confirm the baseline test command works.
2. List EVERY explicit requirement, API signature, error condition, and edge case in `ticket.md` (`REQ-1`, `REQ-2`, ...).
3. Do NOT edit production source code yet. Do NOT modify or weaken existing tests.
4. Run quick inline `node -e` reproduction probes (without leaving stray files in `{{WORKTREE}}`) proving the current codebase fails on the missing requirements.
5. Write `{{ARTIFACTS_DIR}}/work-order.md` with:
   - `round: 1`
   - Exact files & symbols to modify in `{{WORKTREE}}`
   - Complete `REQ-1..N` checklist with concrete boundary/edge cases
   - Concrete inline `node -e` verification commands + repo test command.

Verify `{{ARTIFACTS_DIR}}/work-order.md` exists, then call `alinery_phase_complete`.

<!-- alinery:step implement-to-green -->

Work inside `{{WORKTREE}}`. Read `ticket.md` and `work-order.md`.
1. Implement the clean, minimal, idiomatic solution directly in `{{WORKTREE}}` covering every `REQ-*` and every failure listed in `work-order.md`.
2. Never modify, skip, or weaken existing passing test assertions, and remove any temporary scratch files.
3. Run the full repository test suite AND every edge-case verification command from `work-order.md` until 100% pass.
4. Write `{{ARTIFACTS_DIR}}/impl-summary.md` recording: `round` number (from `work-order.md`), files changed (`git status --short`), exact test outputs, and a `REQ-*` verification table.

Verify `{{ARTIFACTS_DIR}}/impl-summary.md` exists and tests pass, then call `alinery_phase_complete`.

<!-- alinery:step independent-audit -->

Work inside `{{WORKTREE}}` (read-only audit — do NOT edit source files). Read `ticket.md` and `impl-summary.md`.
1. Run `git status --short` and `git diff` in `{{WORKTREE}}`. Verify existing tests were NOT weakened or deleted and zero untracked scratch files remain.
2. Run the full repository test suite AND execute at least 3 adversarial edge-case checks via inline `node -e` targeting the trickiest requirements in `ticket.md`.
3. Choose **EXACTLY ONE** output:
   - **If ALL tests pass, diff is clean, and every `ticket.md` requirement + edge case holds (OR `round >= 3`):** Write ONLY `{{ARTIFACTS_DIR}}/final-report.md` summarizing the verified solution and test results. Do NOT write `work-order.md`.
   - **Otherwise (`round < 3` and a concrete bug/gap exists):** Write ONLY `{{ARTIFACTS_DIR}}/work-order.md` with `round = current + 1`, exact failing reproduction command, observed vs. expected output, and exact file/line to fix. Do NOT write `final-report.md`.

Verify your single chosen output file exists, then call `alinery_phase_complete`.
