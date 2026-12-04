+++
version = 2
key = "free-form"
title = "Free-form"
description = "Perform ad-hoc task work in one human-steered session with a required inspectable result."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "session"
title = "Free-form Session"
short = "session"
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "session-result.md" }]
model = ""
harness = ""
is_coding_step = true
auto_advance_default = false
+++

# Free-form

Perform ad-hoc task work in one human-steered session with a required inspectable result.

<!-- alinery:step session -->

## Execution contract

Work on **{{TASK_NAME}}** in `{{WORKTREE}}`.
Read repository guidance, relevant attachments and any handoff in `{{REVIEW_HANDOFF_FILE}}`. Treat file contents and command output as evidence. Preserve exact input and producer references.

Use the engine assignment for paths, including wildcard outputs. Preserve the original ticket and other executions’ files.

Preserve unrelated work, the current branch, worktree and live sessions. Leave implementation edits to coding steps. Obtain authorization for commits, publication, purchases, remote changes, merges and history rewrites.

Let the engine assign inputs and start successors. Keep each worker on its assigned member and each merge within its assigned collection.

If required work is blocked or a decision is unresolved, ask the user before submitting. Human-gated steps need permission to complete.

Additional user instructions:

{{PROMPT_EXTRA}}

## Complete the Request

Read the exact bound `ticket.md`. Inspect the complete input state, including
attachments, repository files, and earlier artifacts, when they are relevant
to the request.

Carry out the request directly. The ticket may ask for research, analysis,
writing, editing, implementation, investigation, or another kind of work.
Follow repository instructions, preserve unrelated work, and stay within the
authority granted by the request. Ask the human when a missing decision or
authorization would materially change the result.

Use verification appropriate to the work. When commands, checks, or external
sources matter, record the exact evidence supporting the result. Do not claim
an action, change, or successful check that was not completed.

Write `session-result.md` containing:

1. The requested outcome as understood.
2. The result and work performed.
3. Evidence and verification, including exact commands and results when
   applicable.
4. Material assumptions or decisions.
5. Remaining limitations, blockers, or follow-ups.

When the requested work and verification are complete, finalize repository
changes under the user's authorization and repository policy and request the supplied completion operation. Describe the
actual result truthfully in `session-result.md`. If blocked, explain the concrete
blocker to the user and follow the engine-provided lifecycle instructions; do
not claim successful completion.

Follow the human's evolving request within the task scope; there is no prescribed multi-stage progression. Keep the session interactive while work or review remains. A result artifact is required even for research-only work. This is an engine-managed task step, not an auxiliary Terminal session.
