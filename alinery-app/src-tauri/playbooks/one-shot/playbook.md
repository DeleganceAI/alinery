+++
version = 2
key = "one-shot"
title = "One-shot"
description = "Implement, verify, and prepare a PR note for a clear bounded request in one session."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "implementation"
title = "Implement and Verify"
short = "implementation"
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "implementation-report.md", required = true }, { path = "pr-note.md", required = true }]
model = ""
harness = ""
is_coding_step = true
auto_advance_default = false
+++

# One-shot

Implement, verify, and prepare a PR note for a clear bounded request in one session.

<!-- alinery:step implementation -->

## Execution contract

Work on **{{TASK_NAME}}** in `{{WORKTREE}}`.
Read repository guidance, relevant attachments and any handoff in `{{REVIEW_HANDOFF_FILE}}`. Treat file contents and command output as evidence. Preserve exact input and producer references.

Use the engine assignment for paths, including wildcard outputs. Preserve the original ticket and other executions’ files.

Preserve unrelated work, the current branch, worktree and live sessions. Leave implementation edits to coding steps. Obtain authorization for commits, publication, purchases, remote changes, merges and history rewrites.

Let the engine assign inputs and start successors. Keep each worker on its assigned member and each merge within its assigned collection.

If required work is blocked or a decision is unresolved, ask the user before submitting. Human-gated steps need permission to complete.

Additional user instructions:

{{PROMPT_EXTRA}}

## Implement and Verify

Read the exact bound `ticket.md`, then inspect the complete input state,
including repository guidance, source, tests, attachments, relevant artifacts,
and engine-supplied supplemental instructions.

Implement the request directly. Do not stop after proposing a design or plan
when the ticket asks for a working change. Understand the affected code paths
before editing, preserve unrelated work, follow established project
conventions, and keep the change limited to what the request requires.

Run the repository-prescribed checks and the smallest targeted checks that
exercise the changed behavior. Fix failures caused by the change without
weakening valid tests. Never claim that a command or manual check ran when it
did not.

Write `implementation-report.md` containing:

1. **What changed:** the delivered behavior and important files changed.
2. **Verification:** every command actually run, its result, and any relevant
   environment limitation.
3. **Follow-ups:** residual risks, required manual checks, or genuinely
   deferred work.

### Prepare a PR Note

Before completing this session, inspect the current Git state and changed files
in the task worktree without changing the review target. Use the verification
results from this session; rerun affected checks if the reviewed code changed.
A missing prerequisite is a limitation, not a pass.

Write the assigned `pr-note.md` with a proposed PR title, paste-ready body
explaining the problem and delivered behavior, changed files, exact verification
commands and results, and risks or follow-ups. For a bug fix, explain the proven
root cause in one or two sentences and include the regression's before/after
evidence. Distinguish self-review from an actual independent review. Present the
note for human review before completion.

Preparing this note does not authorize opening a PR, pushing or publishing;
do not claim that any such action occurred unless separately authorized and
actually performed.

Request completion after verification and human review of the PR note. Record outstanding human-only checks in the implementation report.
