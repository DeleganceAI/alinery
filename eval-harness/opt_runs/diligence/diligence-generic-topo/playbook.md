+++
version = 2
key = "diligence-generic-topo"
title = "Generic 4-Step Document Map-Reduce & Verify Loop"
description = "Pure generic-role topology ablation matching diligence-specialist's exact graph (map -> [each] read-document -> synthesize -> verify loop) with zero financial or legal domain prompting."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "map-corpus"
title = "Inventory Data Room Documents"
short = "map"
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "scope-plan.md", required = true }, { path = "doc-task-*.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "read-document"
title = "Inspect Single Document"
short = "read"
inputs = [
  { path = "scope-plan.md", mode = "single" },
  { path = "doc-task-*.md", mode = "each" },
]
outputs = [{ path = "doc-notes.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "synthesize-report"
title = "Synthesize Final Memorandum"
short = "synth"
inputs = [
  { path = "ticket.md", mode = "single" },
  { path = "scope-plan.md", mode = "single" },
  { path = "doc-notes*.md", mode = "complete" },
]
outputs = [{ path = "draft-memo.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "verify-report"
title = "Independent Accuracy & Completeness Review"
short = "verify"
inputs = [{ path = "draft-memo.md", mode = "single" }]
outputs = [{ path = "revision-ticket.md" }, { path = "ic-diligence-memo.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "revise-report"
title = "Revise Memorandum From Verification Feedback"
short = "revise"
inputs = [{ path = "revision-ticket.md", mode = "single" }]
outputs = [{ path = "draft-memo.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
+++

# Generic 4-Step Document Map-Reduce & Verify Loop

Pure generic-role topology ablation: identical map-reduce fan-out and independent verification loop structure, with generic non-domain instructions. Never ask the user for input; call `alinery_phase_complete` when each step finishes.

<!-- alinery:step map-corpus -->

Read `ticket.md` and list all files in `{{WORKTREE}}/filings/`.

1. Write a concise `scope-plan.md` (25–45 lines) summarizing the overall goal from `ticket.md` and listing every file in `{{WORKTREE}}/filings/` with its size and line count.
2. Emit **one concise `doc-task-NN.md` artifact (15–30 lines) per file in `filings/`** naming the exact file path inside `{{WORKTREE}}` so each file is read in its own fresh context.
3. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step read-document -->

Read `scope-plan.md` and your single assigned `doc-task-*.md`.

1. Thoroughly inspect your assigned file in `{{WORKTREE}}` using **3–6 batched compound shell commands** (`grep -n -i` + `sed -n` combined; avoid 20+ tiny single-command calls and never dump hundreds of thousands of characters in one read).
2. Write a dense, concise `doc-notes.md` (80–160 lines of structured tables/bullets) summarizing all important facts, quantitative figures, trends, risks, strengths, and exact file/section references found in your assigned file.
3. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step synthesize-report -->

Read `ticket.md`, `scope-plan.md`, and EVERY `doc-notes*.md` artifact.

1. Synthesize all findings across all documents into a clear, accurate, well-structured `draft-memo.md` that fulfills every requirement and output format specified in `ticket.md`.
2. Preserve exact numbers and cite which source file each fact came from. Never invent facts not present in the notes.
3. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step verify-report -->

You are an independent reviewer checking `draft-memo.md` against `{{TICKET_FILE}}` and the raw files in `{{WORKTREE}}/filings/`.

1. Verify (using **1–3 batched compound bash `grep` commands**) that every requirement in `{{TICKET_FILE}}` is satisfied, all files in `filings/` were covered, key quantitative claims match the raw source files, and the final conclusion is well-supported.
2. Choose **EXACTLY ONE** mutually exclusive output (never write both):
   - If major facts are missing, unverified, or inaccurate: write ONLY `revision-ticket.md` listing the exact missing facts or corrections needed.
   - If the memo is complete, accurate, and ready: write ONLY `ic-diligence-memo.md` containing the clean final memorandum.
3. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step revise-report -->

Read `revision-ticket.md` and `{{TICKET_FILE}}`, inspect the cited files in `{{WORKTREE}}/filings/` to resolve every item in `revision-ticket.md`, and write an updated complete `draft-memo.md`. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}
