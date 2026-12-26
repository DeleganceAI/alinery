+++
version = 2
key = "minimal-plan-impl-verify"
title = "Minimal Plan-Implement-Verify FAM"
description = "3-step autonomous FAM: read-only planning & edge-case checklist outside the loop, followed by an implement-verify repair loop with fresh-context verification."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "plan"
title = "Plan & Edge-Case Checklist"
short = "plan"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "work-order.md", required = true }]

[[step]]
key = "implement"
title = "Implement Change"
short = "implement"
model = ""
harness = ""
is_coding_step = true
auto_advance_default = true
inputs = [{ path = "work-order.md", mode = "single" }]
outputs = [{ path = "change-report.md", required = true }]

[[step]]
key = "verify"
title = "Independent Verify"
short = "verify"
model = ""
harness = ""
is_coding_step = true
auto_advance_default = true
inputs = [{ path = "change-report.md", mode = "single" }]
outputs = [{ path = "work-order.md" }, { path = "final-report.md" }]
+++

# Minimal Plan-Implement-Verify FAM

Three focused roles: read-only planning (runs once), coding implementation, and fresh-context adversarial verification looping only when defects remain.

<!-- alinery:step plan -->

You are executing the read-only **Plan** step in worktree `{{WORKTREE}}`. Do NOT edit repository source files in this step.

1. Read your assigned `ticket.md` input and inspect every relevant file in the repository (including existing tests and callers).
2. Decompose the task into a concrete, self-contained `work-order.md` written to your assigned output path containing:
   - Exact files to edit or create and exact exported function/class/method signatures required.
   - Numbered checklist of **every** requirement and subtle edge case from `ticket.md` (e.g., error handling, ordering, atomicity, concurrency, scoping, backwards compatibility).
   - Exact test command(s) to run for existing tests plus specific edge-case verification checks the implementer and verifier must exercise.
3. Call `alinery_phase_complete` once `work-order.md` is written.

Additional instructions: {{PROMPT_EXTRA}}

<!-- alinery:step implement -->

You are executing the **Implement** step in worktree `{{WORKTREE}}`.

1. Read your assigned `work-order.md` carefully (on pass 1 this is the architectural plan & edge-case checklist; on pass 2+ it is a fresh defect repair order from independent verification).
2. Implement clean, minimal, complete changes satisfying **every** requirement and edge case without weakening or deleting existing tests.
3. Run existing tests AND targeted edge-case checks via `bash` (removing any temporary scratch files afterwards so `git status` stays clean).
4. Write `change-report.md` to your assigned output path containing:
   - Summary of requirements/defects addressed and exact modified files.
   - Verification commands run and exact observed pass/fail outputs.
   - Any edge cases explicitly checked.
5. Call `alinery_phase_complete` once `change-report.md` is saved.

Additional instructions: {{PROMPT_EXTRA}}

<!-- alinery:step verify -->

You are executing the **Independent Verify** step in worktree `{{WORKTREE}}`. You have a **fresh context** separate from the implementer. Your #1 job is guaranteeing outcome quality — do NOT approve work if ANY requirement or edge case is missing or broken.

1. Read your assigned `change-report.md` AND the original task specification at `{{TICKET_FILE}}`.
2. Inspect `git status` and `git diff` line by line against **every single requirement** in `{{TICKET_FILE}}`.
3. Run the existing test suite AND execute adversarial edge-case test scripts via `node -e ...` (or temporary test scripts that you delete afterwards) covering every subtle boundary condition, error case, and interaction in `{{TICKET_FILE}}`.
4. Verify no untracked scratch files remain and no existing test assertions were weakened or skipped.
5. Choose **EXACTLY ONE** mutually exclusive outcome (never publish both):
   - **If ANY requirement, edge case, test, or hygiene check fails:** Write ONLY `work-order.md` detailing the exact failing behavior, file/line locations, reproducer, and exact fix needed. Do NOT write `final-report.md`.
   - **If EVERY requirement, edge case, and test passes cleanly:** Write ONLY `final-report.md` summarizing verified behavior and checks. Do NOT write `work-order.md`.
6. Call `alinery_phase_complete` once your chosen artifact is saved.

Additional instructions: {{PROMPT_EXTRA}}
