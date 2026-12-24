+++
version = 2
key = "coding-inkling-tuned"
title = "Lean Anti-Stall Coding FAM (Inkling-2-Mini Tuned)"
description = "Trace-derived 3-step anti-stall coding playbook tuned specifically for Inkling-2-Mini (eliminating stalled_nudges_exhausted and 600s timeouts seen on 6-step DreamDeveloper-Opt)."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "micro-plan"
title = "Inspect & Write Concrete Change Plan"
short = "plan"
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "work-order.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "implement"
title = "Implement & Run Tests"
short = "impl"
inputs = [{ path = "work-order.md", mode = "single" }]
outputs = [{ path = "impl-summary.md", required = true }]
model = ""
harness = ""
is_coding_step = true
auto_advance_default = true

[[step]]
key = "verify"
title = "Fresh-Context Adversarial Verification"
short = "verify"
inputs = [{ path = "impl-summary.md", mode = "single" }]
outputs = [{ path = "verify-pass.md" }, { path = "work-order.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
+++

# Lean Anti-Stall Coding FAM (Inkling-2-Mini Tuned)

Trace-derived 3-step coding playbook built for smaller/slower models: short deterministic step contracts, explicit `{{WORKTREE}}` pinning, zero parallel discovery overhead, and explicit `alinery_phase_complete` endings.

<!-- alinery:step micro-plan -->

Read `ticket.md` and inspect the source and test files inside `{{WORKTREE}}` (do NOT edit code yet).
Write a crisp `work-order.md` (<= 80 lines) listing:
1. Exact files and functions inside `{{WORKTREE}}` to edit.
2. Numbered requirements (`REQ-1..`) and tricky edge cases from `ticket.md`.
3. Exact test command to run inside `{{WORKTREE}}` (e.g., `node --test`).

When `work-order.md` is written, immediately call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step implement -->

Read `work-order.md`.
1. Work ONLY inside `{{WORKTREE}}` (never touch parent directories).
2. Implement every requirement or fix cleanly. Do NOT skip, delete, or weaken any existing test assertion.
3. Run the repo test command inside `{{WORKTREE}}` and confirm all tests pass.
4. Write a brief `impl-summary.md` (<= 40 lines) with files changed, edge cases handled, and test output.

As soon as `impl-summary.md` is written and tests pass, immediately call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step verify -->

You are a fresh-context verifier. Read `{{TICKET_FILE}}` and `impl-summary.md`, then inspect `git diff` and run tests inside `{{WORKTREE}}` (do NOT edit repository files).
Check: (1) every ticket requirement & edge case is truly implemented, (2) existing tests pass without tampering, (3) no untracked scratch files remain, and (4) run a quick targeted edge-case check via `node -e` if helpful.
Choose **EXACTLY ONE** output (and if this is already round 2, prefer passing unless a real bug remains):
- **If everything passes cleanly:** Write ONLY `verify-pass.md` (<= 30 lines) and immediately call `alinery_phase_complete`.
- **If a real bug or missing requirement exists:** Write ONLY `work-order.md` (<= 40 lines) with the exact failing case and file/line fix needed, then immediately call `alinery_phase_complete`.
{{PROMPT_EXTRA}}
