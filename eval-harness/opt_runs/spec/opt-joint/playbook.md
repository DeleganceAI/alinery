+++
version = 2
key = "spec-opt-joint"
title = "Autonomous Spec FAM (Opt-Joint: Prompt + Topology)"
description = "Jointly optimized Autonomous Spec FAM fusing 4 sequential planning steps into 1 lean read-only spec-plan step and fusing review+validate+routing into 1 adversarial verification loop."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "plan-spec"
title = "Concise Research & Spec Plan"
short = "plan-spec"
inputs = []
outputs = [{ path = "spec-plan.md", required = true }, { path = "work-order.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "implement"
title = "Implement & Self-Test"
short = "implement"
inputs = [{ path = "spec-plan.md", mode = "single" }, { path = "work-order.md", mode = "single" }]
outputs = [{ path = "impl-report.md", required = true }]
model = ""
harness = ""
is_coding_step = true
auto_advance_default = true

[[step]]
key = "verify-and-decide"
title = "Adversarial Verify & Decide"
short = "verify-and-decide"
inputs = [{ path = "spec-plan.md", mode = "single" }, { path = "impl-report.md", mode = "single" }]
outputs = [{ path = "work-order.md" }, { path = "validation-report.md" }]
model = ""
harness = ""
is_coding_step = true
auto_advance_default = true
+++

# Autonomous Spec FAM (Opt-Joint)

Joint prompt + topology optimization (`G-FUSE-STEPS` + `P-Ops`) derived from `spec` failure traces: collapses `research -> specify -> design -> plan-slices` into one read-only `plan-spec` outside the loop, removes the `next-slice` passthrough hop, and fuses `review -> validate` into one fresh-context adversarial `verify-and-decide` step.

<!-- alinery:step plan-spec -->

You are executing read-only **plan-spec** in `{{WORKTREE}}`. Do NOT edit repository source files.
1. Read `{{TICKET_FILE}}` and inspect only the directly relevant source & test files.
2. Write `spec-plan.md` (<= 400 words) containing:
   - Numbered checklist of EVERY functional requirement, exact exported API signature, error message/pattern, and subtle boundary case from `{{TICKET_FILE}}`.
   - Existing P2P test command and exact files to modify/create.
3. Write `work-order.md` (<= 200 words) directing Pass 1 implementation of the full cohesive change cleanly.
Both `spec-plan.md` and `work-order.md` are required. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step implement -->

You are executing **implement** in `{{WORKTREE}}`.
1. Read `spec-plan.md` and your current `work-order.md` (Pass 1 = full implementation; Pass 2+ = targeted defect repair).
2. Implement clean, minimal changes satisfying EVERY numbered item in `spec-plan.md` without modifying, skipping, or weakening existing passing tests.
3. Run the existing test suite AND targeted edge-case checks via `bash` (removing any temporary scratch files afterwards).
4. Write a concise `impl-report.md` (<= 300 words) listing modified files, commands run, and observed pass/fail outputs.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step verify-and-decide -->

You are executing **verify-and-decide** in `{{WORKTREE}}` with a **fresh context** separate from the implementer. Your #1 priority is guaranteeing 100% outcome quality.
1. Read `spec-plan.md`, `impl-report.md`, and `{{TICKET_FILE}}`.
2. Inspect `git status` and `git diff` line by line against EVERY requirement in `{{TICKET_FILE}}`.
3. Run the existing P2P test suite AND write/run targeted adversarial edge-case assertions via `node -e ...` (covering every subtle edge case, error path, ordering, atomicity, concurrency, or security rule in `{{TICKET_FILE}}`). Ensure zero untracked scratch files remain.
4. Choose **EXACTLY ONE** mutually exclusive output (never publish both):
   - **If ANY requirement, edge case, test, or worktree-hygiene check fails:** Write ONLY `work-order.md` with the exact failing test/case, file/line location, and concrete repair instructions.
   - **If EVERY requirement, edge case, and test passes cleanly:** Write ONLY `validation-report.md` summarizing verified files and check results.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}
