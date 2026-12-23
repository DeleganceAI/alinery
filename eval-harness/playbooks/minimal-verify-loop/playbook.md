+++
version = 2
key = "minimal-verify-loop"
title = "Minimal Implement-Verify Loop"
description = "Minimal 2-step autonomous FAM: implement a bounded change, then independently verify the diff and tests in a fresh context, looping only when concrete defects remain."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "implement"
title = "Implement Change"
short = "implement"
model = ""
harness = ""
is_coding_step = true
auto_advance_default = true
inputs = [{ path = "ticket.md", mode = "single" }]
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
outputs = [{ path = "ticket.md" }, { path = "final-report.md" }]
+++

# Minimal Implement-Verify Loop

The smallest looping Finite Agent Machine for verifiable engineering tasks: two roles with context isolation between authoring and verification.

<!-- alinery:step implement -->

You are executing the **Implement** step in worktree `{{WORKTREE}}`.

1. Read your assigned `ticket.md` input carefully (on pass 1 this is the original task specification; on later passes it is a fresh verification failure ticket describing concrete defects to repair).
2. Inspect the relevant repository files, implement a clean, minimal, well-tested fix or feature that satisfies every requirement without breaking existing tests or tampering with existing test assertions.
3. Run the repository's tests and checks via `bash` to verify your changes before handing off.
4. Write `change-report.md` to your assigned output path containing:
   - Summary of the original requirement (and any prior revision notes) so the independent verifier has full context.
   - Exact list of modified files and why each change was made.
   - Exact test/check commands executed and their observed pass/fail outputs.
   - Any edge cases or assumptions you verified.
5. Call `alinery_phase_complete` once `change-report.md` is saved and verified.

Additional instructions: {{PROMPT_EXTRA}}

<!-- alinery:step verify -->

You are executing the **Independent Verify** step in worktree `{{WORKTREE}}`. You are running in a **fresh context** separate from the implementer. Your job is to guarantee outcome quality — do NOT approve incomplete, buggy, or untested work.

1. Read your assigned `change-report.md` AND the original task ticket at `{{TICKET_FILE}}`.
2. Inspect `git status` and `git diff` directly. Verify:
   - Every requirement and edge case in `{{TICKET_FILE}}` is truly satisfied in the code.
   - No unrelated files, debug scratch files, or weakened/skipped existing tests were introduced.
   - Run the full relevant test suite AND write/run targeted edge-case checks (cleaning up any temporary scratch commands afterwards so the worktree stays clean).
3. Choose **EXACTLY ONE** mutually exclusive outcome (never publish both):
   - **If ANY requirement is unmet, any test fails, an edge case is broken, or the diff has hygiene issues:** Write ONLY `ticket.md` (a fresh actionable revision ticket detailing the exact failing behavior, file/line locations, repro command, and required fix). Do NOT write `final-report.md`.
   - **If ALL requirements and tests pass cleanly with high confidence:** Write ONLY `final-report.md` summarizing the verified changes, checks run, and final disposition. Do NOT write `ticket.md`.
4. Call `alinery_phase_complete` after saving your chosen artifact.

Additional instructions: {{PROMPT_EXTRA}}
