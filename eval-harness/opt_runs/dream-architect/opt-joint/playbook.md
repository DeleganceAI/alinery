+++
version = 2
key = "dream-architect-opt-joint"
title = "DreamArchitect (Zero-HITL Optimized)"
description = "Trace-optimized 6-step DreamArchitect: parallel framing + constraints/baseline, parallel per-source reading, closed-evidence proposal + rubric, parallel architecture + build-brief design, and comparative survey."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "frame"
title = "Frame Question & Freeze Sources"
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
title = "Collect Constraints & Codebase Baseline"
short = "baseline"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "constraints-and-baseline.md", required = true }]

[[step]]
key = "read-source"
title = "Read One Given Source"
short = "read"
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
inputs = [{ path = "source-requests/*.md", mode = "each" }]
outputs = [{ path = "source-notes/note.md", required = true }]

[[step]]
key = "propose-solutions"
title = "Propose Distinct Solutions & Rubric"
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
title = "Design One Architecture & Build Brief"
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
  { path = "architectures/design.md", required = true },
  { path = "build-briefs/brief.md", required = true },
]

[[step]]
key = "assemble-survey"
title = "Assemble Comparative Survey & Favor"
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

# DreamArchitect (Zero-HITL Optimized)

Compact 6-step architecture survey FAM preserving strict source isolation, unread-citation honesty, shared rubric comparison, Mermaid diagrams, standalone build briefs, and constraint-grounded selection while eliminating empty offline web hops and token bloat. Never edit repository files or ask the human for input; call `alinery_phase_complete` when each step is done.

<!-- alinery:step frame -->

Read `ticket.md` and list all attached files under `{{ARTIFACTS_DIR}}/attachments/` plus any evidence files named in the ticket. Do not read source claims yet.

1. Write a concise `question-brief.md` (<= 50 lines): technical question, ticket constraints, whether the codebase at `{{WORKTREE}}` applies, and the frozen source list (exact paths). State that the source list is frozen and citations inside sources remain unread unless attached.
2. Emit **one `source-requests/*.md` per given source** (distinct filename per source, e.g., `source-requests/src-1.md`). Each request gives only: source identity, exact path to read, and the question to read it against. If zero external files exist, emit one `source-requests/none.md` stating no file was supplied.

Call `alinery_phase_complete`. Additional instructions: {{PROMPT_EXTRA}}

<!-- alinery:step constraints-baseline -->

Read `ticket.md` and inspect `{{WORKTREE}}` for:
1. **Written Project Constraints (`CON-1..`)**: read `CONVENTIONS.md`, `AGENTS.md`, `CONTRIBUTING.md`, `package.json`, and tests. Record every binding rule (forbidden dependencies, durability/security/compatibility invariants) and exact verification commands (e.g., `node --test`).
2. **Codebase Baseline**: read the production modules named in the ticket under `{{WORKTREE}}`. Record exact relative file paths, exported symbols/classes/functions, current behavior, invariants, and test files.

Write a crisp, exact `constraints-and-baseline.md` (<= 100 lines). Do not propose solutions or edit code. Call `alinery_phase_complete`. Additional instructions: {{PROMPT_EXTRA}}

<!-- alinery:step read-source -->

Read ONLY your single assigned `source-requests/*.md`, then read that one source file in full. Do not read sibling sources or fetch external URLs.

Write a concise `source-notes/note.md` (<= 65 lines):
1. Source identity & exact path read.
2. Key proposed mechanism, exact measured metrics/numbers, tradeoffs, and constraints stated by the source (separating source claims from interpretation).
3. **Unread Citations:** list every external reference or citation mentioned inside the source and explicitly mark each as **`UNREAD` (not attached / not retrieved)** — never infer or fabricate their contents.

Call `alinery_phase_complete`. Additional instructions: {{PROMPT_EXTRA}}

<!-- alinery:step propose-solutions -->

Read `question-brief.md`, `constraints-and-baseline.md`, and every `source-notes/*.md`. Do not drop any distinct option carried by the closed evidence (even one that violates a constraint — keep it in the set and flag the constraint tension honestly!). Do not select a winner yet.

1. Write `solution-options.md` (<= 110 lines):
   - Question + numbered project constraints (`CON-1..`) carried forward.
   - Every distinct architectural solution grounded in the source notes (stable ID, definition, supporting source, constraint tensions).
   - **Unread Citations:** consolidated list of every citation marked `UNREAD` across all source notes.
   - **Comparison Rubric:** 4–6 concrete criteria that separate these solutions (e.g., Constraint Compliance, Performance/Latency, Complexity, Compatibility, Operational Risk) with explicit rating scales. Do not rate yet.
2. Emit **one `architecture-requests/*.md` per distinct solution** carrying its ID, definition, copied source-note excerpts/metrics & unread citations, and names of sibling solutions.

Call `alinery_phase_complete`. Additional instructions: {{PROMPT_EXTRA}}

<!-- alinery:step design-architecture -->

Read your assigned `architecture-requests/*.md`, `question-brief.md`, `constraints-and-baseline.md`, and `solution-options.md`. Design ONLY your assigned solution (do not rank or pick a winner).

Write BOTH concise, high-signal artifacts:
1. **`architectures/design.md`** (<= 130 lines):
   - Solution ID, prose overview, and exact codebase binding (real file paths & exported symbols from `constraints-and-baseline.md` in `{{WORKTREE}}`, plus what stays unchanged).
   - At least **two Mermaid blocks** (```mermaid): one **structure diagram** (`flowchart TD`/`LR`) and one **execution flow diagram** (`sequenceDiagram`/`flowchart`).
   - Interfaces/invariants, evidence claims with source locators (marking any cited unread works explicitly as `UNREAD`), and honest **Rubric Rating Table** (every rubric criterion in order, explicitly flagging any violated `CON-*`!).
   - Path to `build-briefs/brief.md` and statement that this file does not pick a winner.
2. **`build-briefs/brief.md`** (<= 110 lines, standalone implementation handoff):
   - Settled design summary, exact codebase files/symbols to modify, and applicable `CON-*` rules copied inline.
   - Numbered requirements (**`REQ-1`, `REQ-2`, `REQ-3`, ...**, each marked must/should).
   - Concrete **Acceptance & Verification** checks mapping every `REQ-*` to executable commands (including the repo's exact test command such as `node --test`).

Call `alinery_phase_complete`. Additional instructions: {{PROMPT_EXTRA}}

<!-- alinery:step assemble-survey -->

Read `question-brief.md`, `constraints-and-baseline.md`, `solution-options.md`, and every `architectures/*.md`. Do not drop any designed solution or fabricate unread citations.

Write `architecture-survey.md` (<= 160 lines):
1. **Question & Binding Constraints (`CON-1..`):** carried cleanly from `constraints-and-baseline.md`.
2. **Closed Evidence & Unread Citations:** summarize every source read and list all external citations explicitly marked **`UNREAD` (not attached)**.
3. **Solution Summaries & Paths:** concise summary of every designed architecture pointing to its `architectures/design.md` and `build-briefs/brief.md` (explicitly noting none are discarded).
4. **Side-by-Side Comparison Table:** Markdown table with rubric criteria as rows and all solutions as columns, highlighting constraint compliance vs violations.
5. **Favored Architecture:** explicitly name **EXACTLY ONE** constraint-compliant favored solution, tying reasons directly to rubric rows, evidence metrics, codebase symbols, and `CON-*` compliance (explicitly rejecting any constraint-violating alternative).
6. **Open Questions & Limitations:** merged open questions ordered by whether the answer could flip the favor.

Call `alinery_phase_complete`. Additional instructions: {{PROMPT_EXTRA}}
