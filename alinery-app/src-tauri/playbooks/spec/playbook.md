+++
version = 2
key = "spec"
title = "Kiro SDD"
description = "Specify a change, then implement and review one approved slice at a time."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "research"
title = "Research"
short = "research"
# Root-only: read the original task ticket through TICKET_FILE. Depending on the
# recurring ticket role would put research back inside the slice loop.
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
auto_advance_default = false

[[step]]
key = "design"
title = "Design"
short = "design"
inputs = [{ path = "research.md", mode = "single" }, { path = "requirements.md", mode = "single" }]
outputs = [{ path = "design.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = false

[[step]]
key = "plan-slices"
title = "Plan Slices"
short = "plan-slices"
inputs = [{ path = "research.md", mode = "single" }, { path = "requirements.md", mode = "single" }, { path = "design.md", mode = "single" }]
# Publishes the first next-slice.md. The seed ticket is the original request and is not a slice.
outputs = [{ path = "tasks.md", required = true }, { path = "slice-*.md" }, { path = "next-slice.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = false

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
inputs = [{ path = "current-slice.md", mode = "single" }, { path = "impl-report.md", mode = "single" }, { path = "requirements.md", mode = "single" }, { path = "design.md", mode = "single" }]
outputs = [{ path = "review.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "validate"
title = "Validate"
short = "validate"
inputs = [{ path = "next-slice.md", mode = "single" }, { path = "tasks.md", mode = "single" }, { path = "review.md", mode = "single" }, { path = "requirements.md", mode = "single" }, { path = "design.md", mode = "single" }]
outputs = [{ path = "next-slice.md" }, { path = "validation-report.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
+++

# Kiro SDD

Specify a change, then implement and review one approved slice at a time.

<!-- alinery:step research -->

## Execution contract

Work on **{{TASK_NAME}}** in `{{WORKTREE}}`.
Read repository guidance, relevant attachments and any handoff in `{{REVIEW_HANDOFF_FILE}}`. Treat file contents and command output as evidence. Preserve exact input and producer references.

Use the engine assignment for paths, including wildcard outputs. Preserve the original ticket and other executions’ files.

Preserve unrelated work, the current branch, worktree and live sessions. Leave implementation edits to coding steps. Obtain authorization for commits, publication, purchases, remote changes, merges and history rewrites.

Let the engine assign inputs and start successors. Keep each worker on its assigned member and each merge within its assigned collection.

If required work is blocked or a decision is unresolved, ask the user before submitting. Human-gated steps need permission to complete.

Additional user instructions:

{{PROMPT_EXTRA}}

# Research

Read `{{TICKET_FILE}}`. This step has no assigned artifact inputs, so that file is the original task request. Later slices do not rebind it, and a slice ledger is not a reason to research again.

Scan the repository read-only. Write `research.md` covering what exists today, the gap this request opens, constraints, reusable code, and unknowns that would change the requirements. Do not choose a design or draft requirements. Do not modify repository files.

If the request is several independently deliverable specs, or too small to need a spec, say so and do not complete. Ask the human to narrow this task or start a different playbook.

<!-- alinery:step specify -->

## Execution contract

Work on **{{TASK_NAME}}** in `{{WORKTREE}}`.
Read repository guidance, relevant attachments and any handoff in `{{REVIEW_HANDOFF_FILE}}`. Treat file contents and command output as evidence. Preserve exact input and producer references.

Use the engine assignment for paths, including wildcard outputs. Preserve the original ticket and other executions’ files.

Preserve unrelated work, the current branch, worktree and live sessions. Leave implementation edits to coding steps. Obtain authorization for commits, publication, purchases, remote changes, merges and history rewrites.

Let the engine assign inputs and start successors. Keep each worker on its assigned member and each merge within its assigned collection.

If required work is blocked or a decision is unresolved, ask the user before submitting. Human-gated steps need permission to complete.

Additional user instructions:

{{PROMPT_EXTRA}}

# Specify

Read the assigned research. Write `requirements.md` with stable ids (`R1`, `R2`, and so on). State each requirement in EARS form: when the trigger happens, the system shall respond, followed by an acceptance check. State what is in scope and what is out of scope.

Stay in this session until the human is satisfied with that text. Permission to complete this session is separate from approval of the requirements. Do not design or implement. Do not modify repository files.

<!-- alinery:step design -->

## Execution contract

Work on **{{TASK_NAME}}** in `{{WORKTREE}}`.
Read repository guidance, relevant attachments and any handoff in `{{REVIEW_HANDOFF_FILE}}`. Treat file contents and command output as evidence. Preserve exact input and producer references.

Use the engine assignment for paths, including wildcard outputs. Preserve the original ticket and other executions’ files.

Preserve unrelated work, the current branch, worktree and live sessions. Leave implementation edits to coding steps. Obtain authorization for commits, publication, purchases, remote changes, merges and history rewrites.

Let the engine assign inputs and start successors. Keep each worker on its assigned member and each merge within its assigned collection.

If required work is blocked or a decision is unresolved, ask the user before submitting. Human-gated steps need permission to complete.

Additional user instructions:

{{PROMPT_EXTRA}}

# Design

Read the assigned research and requirements. Write `design.md` with the chosen direction, the rejected alternatives and why they lost, a File Structure Plan naming each path and what that file owns, and the interface contracts later slices must respect.

Stay in this session until the human accepts the direction and the file plan. Do not implement. Do not modify repository files.

<!-- alinery:step plan-slices -->

## Execution contract

Work on **{{TASK_NAME}}** in `{{WORKTREE}}`.
Read repository guidance, relevant attachments and any handoff in `{{REVIEW_HANDOFF_FILE}}`. Treat file contents and command output as evidence. Preserve exact input and producer references.

Use the engine assignment for paths, including wildcard outputs. Preserve the original ticket and other executions’ files.

Preserve unrelated work, the current branch, worktree and live sessions. Leave implementation edits to coding steps. Obtain authorization for commits, publication, purchases, remote changes, merges and history rewrites.

Let the engine assign inputs and start successors. Keep each worker on its assigned member and each merge within its assigned collection.

If required work is blocked or a decision is unresolved, ask the user before submitting. Human-gated steps need permission to complete.

Additional user instructions:

{{PROMPT_EXTRA}}

# Plan Slices

Read the assigned research, requirements, and design. Break the approved design into an ordered list of slices. Slices run one at a time. `_Depends:` is a contract, not a parallel schedule.

Write `tasks.md` as the index: slice ids in order, each followed by that slice's full text. Also write one `slice-<id>.md` per slice, with the same text, as the assigned `slice-*.md` family. Every slice includes its id, the requirement ids it discharges, `_Boundary:` (repository paths it may touch), `_Depends:` (slice ids or interfaces it consumes), and the test that proves it.

Also write `next-slice.md` for the first slice only. Name the first id in `tasks.md` order. That is not the first `slice-*.md` filename, and not an id guessed from the original request. Include `supersedes: none`. Do not include a slice body or implementation notes. The body stays in `slice-<id>.md` and in the matching `tasks.md` entry. Do not copy the original request, `{{TICKET_FILE}}`, or design notes into this ledger.

`tasks.md` and `next-slice.md` are required publications. Completing without either file is rejected and this session stays running. The slice family is still a possible publication, but it must be a finite nonempty set before you complete. If the work cannot be sliced, ask and do not complete. Stay until the human accepts the slice set. Do not implement. Do not modify repository files.

<!-- alinery:step next-slice -->

## Execution contract

Work on **{{TASK_NAME}}** in `{{WORKTREE}}`.
Read repository guidance, relevant attachments and any handoff in `{{REVIEW_HANDOFF_FILE}}`. Treat file contents and command output as evidence. Preserve exact input and producer references.

Use the engine assignment for paths, including wildcard outputs. Preserve the original ticket and other executions’ files.

Preserve unrelated work, the current branch, worktree and live sessions. Leave implementation edits to coding steps. Obtain authorization for commits, publication, purchases, remote changes, merges and history rewrites.

Let the engine assign inputs and start successors. Keep each worker on its assigned member and each merge within its assigned collection.

If required work is blocked or a decision is unresolved, ask the user before submitting. Human-gated steps need permission to complete.

Additional user instructions:

{{PROMPT_EXTRA}}

# Next Slice

Read the assigned `next-slice.md` and the assigned `tasks.md`. Write `current-slice.md` for exactly one slice. Do not read the original task ticket. It is the whole request, not a slice.

If the ledger contains `supersedes: slice-<id>.md` and a full replacement slice body, copy that body. That field names the original slice file the repair replaces, and the repair wins over both that file and the `tasks.md` entry. Otherwise the ledger names a slice id and `supersedes: none`: copy that slice from the assigned `tasks.md`. If the ledger names no id, stop and ask. Do not guess a slice from the original request, and do not copy the first embedded slice unless the ledger names that id.

Carry implementation notes only when the ledger contains them. Do not scan the artifacts directory for `slice-*.md`. Those files are the original plan; a repair lives in the ledger. Do not implement. Do not modify repository files.

<!-- alinery:step implement -->

## Execution contract

Work on **{{TASK_NAME}}** in `{{WORKTREE}}`.
Read repository guidance, relevant attachments and any handoff in `{{REVIEW_HANDOFF_FILE}}`. Treat file contents and command output as evidence. Preserve exact input and producer references.

Use the engine assignment for paths, including wildcard outputs. Preserve the original ticket and other executions’ files.

Preserve unrelated work, the current branch, worktree and live sessions. Leave implementation edits to coding steps. Obtain authorization for commits, publication, purchases, remote changes, merges and history rewrites.

Let the engine assign inputs and start successors. Keep each worker on its assigned member and each merge within its assigned collection.

If required work is blocked or a decision is unresolved, ask the user before submitting. Human-gated steps need permission to complete.

Additional user instructions:

{{PROMPT_EXTRA}}

# Implement

Read the assigned `current-slice.md`, requirements, design, and `tasks.md`. Implement only that slice. Touch only repository paths named in its `_Boundary:`. Run the test the slice names. When the slice asks for a new behavior, write the failing test first, then make it pass.

Write `impl-report.md` with a diff summary, the tests run and their results, the requirement ids claimed, whether the diff stayed inside `_Boundary:`, and notes later slices must see.

Do not start another slice, commit, or edit an artifact that was not assigned.

<!-- alinery:step review -->

## Execution contract

Work on **{{TASK_NAME}}** in `{{WORKTREE}}`.
Read repository guidance, relevant attachments and any handoff in `{{REVIEW_HANDOFF_FILE}}`. Treat file contents and command output as evidence. Preserve exact input and producer references.

Use the engine assignment for paths, including wildcard outputs. Preserve the original ticket and other executions’ files.

Preserve unrelated work, the current branch, worktree and live sessions. Leave implementation edits to coding steps. Obtain authorization for commits, publication, purchases, remote changes, merges and history rewrites.

Let the engine assign inputs and start successors. Keep each worker on its assigned member and each merge within its assigned collection.

If required work is blocked or a decision is unresolved, ask the user before submitting. Human-gated steps need permission to complete.

Additional user instructions:

{{PROMPT_EXTRA}}

# Review

Read the assigned slice, implementation report, requirements, and design. Do not modify the repository.

Write `review.md`. Judge spec compliance, boundary fit, and RED-phase evidence when the slice required a failing test first. Copy the report's notes for later slices into the review. Either accept, or reject with one full replacement slice using the same annotations: id, requirement ids, `_Boundary:`, `_Depends:`, and the proving test.

Do not write `slice-*.md` or `next-slice.md`.

<!-- alinery:step validate -->

## Execution contract

Work on **{{TASK_NAME}}** in `{{WORKTREE}}`.
Read repository guidance, relevant attachments and any handoff in `{{REVIEW_HANDOFF_FILE}}`. Treat file contents and command output as evidence. Preserve exact input and producer references.

Use the engine assignment for paths, including wildcard outputs. Preserve the original ticket and other executions’ files.

Preserve unrelated work, the current branch, worktree and live sessions. Leave implementation edits to coding steps. Obtain authorization for commits, publication, purchases, remote changes, merges and history rewrites.

Let the engine assign inputs and start successors. Keep each worker on its assigned member and each merge within its assigned collection.

If required work is blocked or a decision is unresolved, ask the user before submitting. Human-gated steps need permission to complete.

Additional user instructions:

{{PROMPT_EXTRA}}

# Validate

Read the assigned `next-slice.md`, `tasks.md`, review, requirements, and design. The assigned ledger already names a slice id, including on the first pass. This step writes the next ledger at its assigned `next-slice.md` path. That ledger is for the next slice, not a rewrite of the original request. When you write one, include the slice id to bind next, `supersedes: slice-<id>.md` when the ledger carries a replacement body (otherwise `supersedes: none`), the full slice body when it is not just the next index entry, the completed slice ids, the attempt count for the active slice, and the implementation notes from the review.

The assigned ledger's attempt count is the number of rejections already sent back for this slice. A ledger from plan-slices has none.

- The review rejects this slice and the ledger does not already record a rejection of it: write the repair ledger, with the replacement slice from the review, `supersedes: slice-<id>.md` for that slice, and attempt count 1, then complete.
- The review rejects this slice again: do not write a ledger. Explain the repeated rejection and ask the human.
- The review accepts and slices remain: write a ledger naming the next slice id and the notes, then complete. Do not repeat the slice body when `tasks.md` already has it.
- Nothing remains: compare the work with the requirements and the design in `validation-report.md`. Record requirement coverage, boundary violations, evidence references, checks performed and what was not run. End with `GO`, `NO-GO`, or `MANUAL_VERIFY_REQUIRED`, with the actual human disposition. A settled, human-approved terminal disposition may complete with this report and no `next-slice.md`. If the human instead requests a repair, write that actionable ledger and complete.

Repeated rejection and pending manual verification still require human direction; do not invent approval or claim an unperformed check passed. A human may explicitly conclude with `NO-GO` or with documented manual verification still required; record that decision and its limits rather than implying implementation approval. While the decision or required work remains unsettled, stay interactive. Successful stopping leaves the assigned validation report and no new ledger, then follows the ordinary completion and confirmed-exit handshake. Do not fabricate a dummy ledger to force another slice.
