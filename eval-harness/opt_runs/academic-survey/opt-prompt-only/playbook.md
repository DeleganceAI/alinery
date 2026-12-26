+++
version = 2
key = "academic-survey"
title = "Academic Survey (Opt-PromptOnly)"
description = "Prompt-optimized Academic Survey preserving the exact 8-step graph topology while capping wave fan-out, tightening scope screening, and removing HITL deferral prose."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "frame-review"
title = "Frame the Review"
short = "frame-review"
inputs = []
outputs = [{ path = "review-brief.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "plan-search"
title = "Plan the Evidence Wave"
short = "plan-search"
inputs = [{ path = "review-brief.md", mode = "single" }, { path = "ticket.md", mode = "single" }]
outputs = [{ path = "search-plan.md" }, { path = "search-request-*.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "gather-evidence"
title = "Gather Candidate Sources"
short = "gather-evidence"
inputs = [{ path = "search-request-*.md", mode = "each" }]
outputs = [{ path = "search-result.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "prepare-readings"
title = "Deduplicate and Dispatch Sources"
short = "prepare-readings"
inputs = [{ path = "review-brief.md", mode = "single" }, { path = "search-plan.md", mode = "single" }, { path = "search-result*.md", mode = "complete" }]
outputs = [{ path = "reading-wave.md" }, { path = "source-request-*.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "evaluate-source"
title = "Read and Evaluate One Source"
short = "evaluate-source"
inputs = [{ path = "review-brief.md", mode = "single" }, { path = "source-request-*.md", mode = "each" }]
outputs = [{ path = "source-assessment.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "consolidate-evidence"
title = "Consolidate Evidence and New Citations"
short = "consolidate-evidence"
inputs = [{ path = "review-brief.md", mode = "single" }, { path = "reading-wave.md", mode = "single" }, { path = "source-assessment*.md", mode = "complete" }]
outputs = [{ path = "survey-evidence.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "draft-survey"
title = "Synthesize and Draft the Survey"
short = "draft-survey"
inputs = [{ path = "review-brief.md", mode = "single" }, { path = "survey-evidence.md", mode = "single" }]
outputs = [{ path = "survey-draft.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "continue-review"
title = "Continue Discovery or Conclude Survey"
short = "continue-review"
inputs = [{ path = "review-brief.md", mode = "single" }, { path = "survey-draft.md", mode = "single" }]
outputs = [{ path = "ticket.md" }, { path = "review-stopping-report.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
+++

# Academic Survey (Opt-PromptOnly)

Prompt-only optimization (`P-Ops`) with the exact 8-step graph topology frozen.

<!-- alinery:step frame-review -->

Read the original task ticket at `{{TICKET_FILE}}`. Write a concise `review-brief.md` (<= 250 words) defining:
1. Exact research question.
2. Strict inclusion criteria AND explicit exclusion criteria (off-scope domains to reject).
3. Available search/retrieval commands from the ticket.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step plan-search -->

Read `review-brief.md` and your current assigned `ticket.md`.
- Write `search-plan.md` recording the wave number, already-seen source IDs, and planned queries/citation leads.
- Emit **at most 2** focused `search-request-NNN.md` files (e.g., `search-request-001.md`):
  - On Wave 1: 1–2 precise topic search queries targeting only on-scope studies.
  - On Wave 2+: ONLY explicit unread citation IDs/leads from prior waves (never repeat broad keyword searches).
  - If NO useful new queries or unread citation leads remain, write ONLY `search-plan.md` noting zero remaining leads and omit `search-request-*.md`.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step gather-evidence -->

Read your single assigned `search-request-*.md`. Execute ONLY the specified search/lookup commands (do NOT scan or dump unrelated directory files).
Screen results immediately against the topic scope, dropping clearly unrelated domains.
Write a concise `search-result.md` listing only candidate source IDs, titles, abstracts, and why each appears relevant. If zero relevant candidates exist, state `ZERO_CANDIDATES` honestly.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step prepare-readings -->

Read `review-brief.md`, `search-plan.md`, and all `search-result*.md` files.
Deduplicate candidates and remove any source already read in prior waves OR failing the inclusion/exclusion criteria in `review-brief.md`.
- Write `reading-wave.md` listing screened-in sources (with cumulative prior evidence summary) and rejected off-scope titles (without citing rejected IDs as evidence).
- Emit `source-request-NNN.md` ONLY for genuinely on-scope, unseen sources — **strictly capped at 6 sources per wave** (prioritizing highest relevance and citation leads).
- If zero unseen on-scope sources remain, write ONLY `reading-wave.md` (stating zero new relevant sources) and emit ZERO `source-request-*.md` files.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step evaluate-source -->

Read `review-brief.md` and your single assigned `source-request-*.md`. Retrieve ONLY that one source.
Write a concise structured `source-assessment.md` containing:
- Exact Source ID, Title, Year, and Scope Verdict (`INCLUDE` or `EXCLUDE_OFF_SCOPE` or `INACCESSIBLE`).
- If `INCLUDE`: exact verbatim quantitative metrics/results, key findings, contradictions/limitations, and exact referenced follow-up citation IDs (`References: [...]`).
- If `INACCESSIBLE`: explicitly state the source is inaccessible/unavailable; NEVER invent findings.
- If `EXCLUDE_OFF_SCOPE`: state why it is out of scope in one line.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step consolidate-evidence -->

Read `review-brief.md`, `reading-wave.md`, and every `source-assessment*.md` in the complete collection.
Write `survey-evidence.md` combining prior waves' included evidence with this wave's `INCLUDE` assessments:
- Preserve exact source IDs, exact quantitative numbers, limitations, and contradictions.
- Explicitly note any `INACCESSIBLE` sources as unavailable (no fabricated results).
- Do NOT include `EXCLUDE_OFF_SCOPE` source IDs in the substantive evidence table.
- List exact unread follow-up citation IDs referenced by `INCLUDE` sources that have NOT yet been evaluated.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step draft-survey -->

Read `review-brief.md` and `survey-evidence.md`.
Write a complete, self-contained, source-traceable `survey-draft.md` answering the research question:
- Synthesize findings across all waves with exact source IDs and exact quantitative metrics.
- Explicitly highlight boundary conditions, replication failures, contradictions, and any inaccessible sources.
- Cite ONLY on-scope included sources (and honestly noted inaccessible stubs); never cite excluded distractors or invent IDs.
- Include an explicit "Remaining Unread Citations" section at the bottom (empty if none remain).
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step continue-review -->

Read `review-brief.md` and `survey-draft.md`. Choose **EXACTLY ONE** mutually exclusive output (never publish both):
- **Continue ONLY if** `survey-draft.md` lists specific unread on-scope follow-up citation IDs AND we have completed fewer than 3 waves: write ONLY `ticket.md` carrying forward the cumulative seen IDs, cumulative evidence summary, and the exact next-wave citation IDs to inspect.
- **Otherwise STOP:** write ONLY `review-stopping-report.md` containing the **complete final Markdown survey** (copying and polishing the full synthesis, all exact source IDs, exact quantitative findings, contradictions, and limitations from `survey-draft.md` so `review-stopping-report.md` is 100% self-contained).
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}
