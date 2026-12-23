+++
version = 2
key = "spec"
title = "Kiro SDD (Opt-PromptOnly)"
description = "Prompt-optimized Kiro SDD preserving the exact 8-step graph topology while pruning boilerplate, bounding planning verbosity, and consolidating micro-slices for zero-HITL execution."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "research"
title = "Research"
short = "research"
inputs = []
outputs = [{ path = "research.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "specify"
title = "Specify"
short = "specify"
inputs = [{ path = "research.md", mode = "single" }]
outputs = [{ path = "requirements.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "design"
title = "Design"
short = "design"
inputs = [{ path = "research.md", mode = "single" }, { path = "requirements.md", mode = "single" }]
outputs = [{ path = "design.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "plan-slices"
title = "Plan Slices"
short = "plan-slices"
inputs = [{ path = "research.md", mode = "single" }, { path = "requirements.md", mode = "single" }, { path = "design.md", mode = "single" }]
outputs = [{ path = "tasks.md", required = true }, { path = "slice-*.md" }, { path = "next-slice.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "next-slice"
title = "Next Slice"
short = "next-slice"
inputs = [{ path = "next-slice.md", mode = "single" }, { path = "tasks.md", mode = "single" }]
outputs = [{ path = "current-slice.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "implement"
title = "Implement"
short = "implement"
inputs = [{ path = "current-slice.md", mode = "single" }, { path = "requirements.md", mode = "single" }, { path = "design.md", mode = "single" }, { path = "tasks.md", mode = "single" }]
outputs = [{ path = "impl-report.md" }]
model = ""
harness = ""
is_coding_step = true
auto_advance_default = true

[[step]]
key = "review"
title = "Review"
short = "review"
inputs = [{ path = "impl-report.md", mode = "single" }, { path = "requirements.md", mode = "single" }, { path = "design.md", mode = "single" }]
outputs = [{ path = "review.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "validate"
title = "Validate"
short = "validate"
inputs = [{ path = "tasks.md", mode = "single" }, { path = "review.md", mode = "single" }, { path = "requirements.md", mode = "single" }, { path = "design.md", mode = "single" }]
outputs = [{ path = "next-slice.md" }, { path = "validation-report.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
+++

# Kiro SDD (Opt-PromptOnly)

Prompt-only optimization (`P-Ops`) preserving the exact 8-step `spec` graph topology.

<!-- alinery:step research -->

Read `{{TICKET_FILE}}` and inspect only the directly relevant files in `{{WORKTREE}}` (read-only; do NOT edit repo files).
Write a concise `research.md` (<= 300 words): relevant file paths, current exports/signatures, existing test command, and constraints. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step specify -->

Read `research.md` and `{{TICKET_FILE}}`. Write a tight numbered `requirements.md` (<= 300 words) listing every functional requirement, exact exported signature, error condition, and edge case to satisfy. Do not repeat boilerplate or ask for human approval. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step design -->

Read `research.md` and `requirements.md`. Write a concise `design.md` (<= 350 words) naming exact files to edit/create, data structures, invariants, and edge-case test checks. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step plan-slices -->

Read `research.md`, `requirements.md`, and `design.md`.
Consolidate coupled changes into **1 cohesive slice** (at most 2 only if truly independent modules) to avoid unnecessary multi-slice latency overhead:
- Write `tasks.md` (<= 250 words) listing the slice(s) and verification commands.
- Write `next-slice.md` naming Slice 1 with its exact scope and edge-case acceptance checks.
Both `tasks.md` and `next-slice.md` are required. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step next-slice -->

Read `next-slice.md` and `tasks.md`. Immediately copy the exact actionable slice/repair brief into `current-slice.md` (<= 250 words) without extra repo exploration, then call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step implement -->

Read `current-slice.md`, `requirements.md`, `design.md`, and `tasks.md` in `{{WORKTREE}}`.
Implement the complete, clean, minimal code changes satisfying EVERY requirement and edge case without weakening or skipping existing tests.
Run the existing test suite AND targeted edge-case verification via `bash` (cleaning up any temporary scratch files so `git status` is clean).
Write a concise `impl-report.md` listing modified files, commands run, and observed outputs. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step review -->

Read `impl-report.md`, `requirements.md`, and `design.md` (read-only; do NOT edit code).
Inspect `git diff` and `git status` directly and run the existing test suite + adversarial edge-case checks via `node -e ...` against EVERY item in `requirements.md`.
Write `review.md` with verdict `PASS` or `FAIL`, listing any exact unmet requirement, failing edge case, or hygiene issue. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step validate -->

Read `tasks.md`, `review.md`, `requirements.md`, and `design.md`. Choose **EXACTLY ONE** mutually exclusive output:
- If `review.md` verdict is `FAIL` or another planned slice remains: write ONLY `next-slice.md` specifying the exact defect/remaining slice to fix.
- If `review.md` verdict is `PASS` and all requirements are complete: write ONLY `validation-report.md` summarizing verified files and test results.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}
