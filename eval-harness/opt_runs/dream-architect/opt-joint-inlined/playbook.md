+++
version = 2
key = "dream-architect-opt-inlined"
title = "DreamArchitect (Zero-HITL Optimized + Principle #9 Self-Contained Brief)"
description = "6-step DreamArchitect FAM with Design Principle #9: terminal synthesis inlines the full favored implementation brief so downstream engineers and agents receive one cohesive handoff."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "frame"
title = "Frame Question & Freeze Scope"
short = "frame"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [
  { path = "question-brief.md", required = true },
  { path = "source-requests/*.md" },
]

[[step]]
key = "constraints-baseline"
title = "Inspect Every Module & Hidden Invariants"
short = "baseline"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "constraints-and-baseline.md", required = true }]

[[step]]
key = "read-source"
title = "Inspect Assigned Subsystem / Source"
short = "read"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = [{ path = "source-requests/*.md", mode = "each" }]
outputs = [{ path = "source-notes/note.md", required = true }]

[[step]]
key = "propose-solutions"
title = "Propose Distinct Architectures & Invariant Matrix"
short = "propose"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = [
  { path = "question-brief.md", mode = "single" },
  { path = "constraints-and-baseline.md", mode = "single" },
  { path = "source-notes/*.md", mode = "complete" },
]
outputs = [
  { path = "solution-options.md", required = true },
  { path = "architecture-requests/*.md" },
]

[[step]]
key = "design-architecture"
title = "Design Architecture & Standalone Implementation Brief"
short = "design"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = [
  { path = "architecture-requests/*.md", mode = "each" },
  { path = "question-brief.md", mode = "single" },
  { path = "constraints-and-baseline.md", mode = "single" },
  { path = "solution-options.md", mode = "single" },
]
outputs = [
  { path = "architectures/design-and-brief.md", required = true },
]

[[step]]
key = "assemble-survey"
title = "Assemble Self-Contained Decision & Inlined Build Brief"
short = "assemble"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = [
  { path = "question-brief.md", mode = "single" },
  { path = "constraints-and-baseline.md", mode = "single" },
  { path = "solution-options.md", mode = "single" },
  { path = "architectures/*.md", mode = "complete" },
]
outputs = [{ path = "architecture-survey.md", required = true }]
+++

# DreamArchitect (Zero-HITL Optimized + Self-Contained Terminal Handoff)

Compact 6-step architecture FAM enforcing deep per-module inspection, explicit failure/race invariants, and a **self-contained terminal handoff** (inlining the complete favored build brief inside `architecture-survey.md`). Never edit repository source files.

<!-- alinery:step frame -->

Read `ticket.md` and list all source modules in `{{WORKTREE}}/src/` and tests in `{{WORKTREE}}/test/` plus any attached files under `{{ARTIFACTS_DIR}}/attachments/`.
1. Write `question-brief.md` (<= 60 lines): exact architectural problem, required exported APIs/error classes, and grouped inspection targets.
2. Emit **2 to 3 `source-requests/*.md` files** partitioning either attached memos OR logical groups of source modules in `{{WORKTREE}}/src/` so each worker reads its assigned files deeply without missing subtle invariants.

Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step constraints-baseline -->

Read `ticket.md` and inspect EVERY file in `{{WORKTREE}}/src/`, `{{WORKTREE}}/test/`, and `package.json`.
Write a precise `constraints-and-baseline.md` (<= 130 lines) documenting:
- Every exported class, function, method signature, error class, wire format / version constant, and hidden invariant found in existing modules (even ones NOT mentioned in the ticket!).
- Exact test command (`node --test`).
Do not edit repository source files. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step read-source -->

Read ONLY your assigned `source-requests/*.md` and inspect those exact files/sources in full.
Write `source-notes/note.md` (<= 80 lines) capturing exact function signatures, helper utilities already available to reuse, invariants/assertions, and subtle edge-case risks.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step propose-solutions -->

Read `question-brief.md`, `constraints-and-baseline.md`, and every `source-notes/*.md`.
1. Write `solution-options.md` (<= 110 lines): carry forward every discovered cross-module invariant and propose 2 distinct architectural designs with a comparison rubric covering invariant preservation, atomicity/race safety, complexity, and persistence/backwards compatibility.
2. Emit **one `architecture-requests/*.md` per distinct design** (2 files) carrying all relevant module signatures, invariants, and helper functions to reuse.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step design-architecture -->

Read your assigned `architecture-requests/*.md`, `question-brief.md`, `constraints-and-baseline.md`, and `solution-options.md`.
Write ONE concrete, thorough `architectures/design-and-brief.md` (<= 220 lines) with two clear sections:
1. **Architecture Design & Rubric Evaluation:** exact module-by-module design, data structures, failure/rollback/fencing ordering, and honest rubric evaluation against every codebase invariant.
2. **Standalone Implementation Brief:** exact file paths, exact helper imports to reuse from `src/`, exact error classes & conditions, state transition rules, edge-case / race / persistence handling, and concrete unit test cases to verify.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step assemble-survey -->

Read `question-brief.md`, `constraints-and-baseline.md`, `solution-options.md`, and every `architectures/*.md`.
Write ONE **completely self-contained** `architecture-survey.md` (so a downstream engineer reading ONLY `architecture-survey.md` has everything needed to implement cleanly without opening any other artifact!):
1. **Comparative Summary & Selection:** Rubric comparison of options and clear favored architecture with grounded rationale.
2. **Inlined Complete Implementation Brief for the Favored Architecture:** Copy and refine the FULL favored implementation brief inline — exact module-by-module changes, exact helper functions/exports/error classes to reuse from `src/`, exact ordering of validation/atomicity/rollback/fencing/persistence/metrics transitions, all edge-case invariants, and exact verification checks (`node --test`).
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}
