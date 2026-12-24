+++
version = 2
key = "academic-survey-opt-p10"
title = "Academic Survey (Opt-Joint + Principle #10 Ticket-Pinned Terminal Synthesis)"
description = "5-step survey FAM binding ticket.md directly into terminal synthesis and empty-wave closure so exact output schemas and requirements are never lost in a step-1 summary."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "frame-scope"
title = "Frame Scope & Wave 1 Request"
short = "frame-scope"
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "scope-brief.md", required = true }, { path = "wave-request.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "discover-wave"
title = "Discover & Screen Wave Sources"
short = "discover-wave"
inputs = [{ path = "scope-brief.md", mode = "single" }, { path = "wave-request.md", mode = "single" }]
outputs = [{ path = "wave-batch.md" }, { path = "source-request-*.md" }, { path = "empty-wave.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "evaluate-source"
title = "Read & Appraise One Source"
short = "evaluate-source"
inputs = [{ path = "scope-brief.md", mode = "single" }, { path = "source-request-*.md", mode = "each" }]
outputs = [{ path = "source-assessment.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "synthesize-wave"
title = "Synthesize Cumulative Survey & Decide"
short = "synthesize-wave"
inputs = [
  { path = "ticket.md", mode = "single" },
  { path = "scope-brief.md", mode = "single" },
  { path = "wave-batch.md", mode = "single" },
  { path = "source-assessment*.md", mode = "complete" },
]
outputs = [{ path = "wave-request.md" }, { path = "review.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "finish-empty"
title = "Conclude Empty or Exhausted Wave"
short = "finish-empty"
inputs = [
  { path = "ticket.md", mode = "single" },
  { path = "scope-brief.md", mode = "single" },
  { path = "empty-wave.md", mode = "single" },
]
outputs = [{ path = "review.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
+++

# Academic Survey (Opt-Joint + Principle #10 Ticket-Pinned Terminal Synthesis)

5-step multi-wave survey FAM with Design Principle #10: `ticket.md` is bound directly into `synthesize-wave` and `finish-empty` so exact user output schemas, JSON contracts, and audit rules are preserved verbatim without step-1 telephone-game loss.

<!-- alinery:step frame-scope -->

Read `ticket.md`.
1. Write `scope-brief.md` (<= 220 words): exact research question, all candidate claims/criteria to evaluate, strict inclusion/exclusion rules (including domain homonyms and internal unpublished notes), and the exact search/get CLI commands.
2. Write `wave-request.md`: `wave: 1`, `seen_ids: []`, `cumulative_findings: ""`, and 2–3 focused initial search queries covering every candidate claim.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step discover-wave -->

Read `scope-brief.md` and `wave-request.md`.
- Wave 1: run ONLY the 2–3 focused queries via the corpus CLI. Screen candidates against `scope-brief.md` and skip any ID already in `seen_ids`. Cap at **6 unseen candidates** per wave (prioritizing papers directly matching claims, plus any suspicious title homonyms or internal notes that need body verification).
- Wave 2+: inspect ONLY exact unread follow-up citation IDs requested in `wave-request.md` (up to 6 per wave).
Choose **EXACTLY ONE** route:
- **If >= 1 unseen candidate remains:** Write `wave-batch.md` (wave number, updated `seen_ids`, prior cumulative findings, selected IDs) AND one `source-request-NNN.md` per selected source. Do NOT write `empty-wave.md`.
- **If 0 unseen candidates remain:** Write ONLY `empty-wave.md` (prior cumulative findings + queries tried). Do NOT write `wave-batch.md` or `source-request-*.md`.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step evaluate-source -->

Read `scope-brief.md` and your single assigned `source-request-*.md`. Fetch the FULL text of ONLY that one source via the CLI (read EVERY section including Sections 2–5, not just the abstract!).
Write `source-assessment.md`:
- `source_id`, `title`, `year`, `verdict`: `INCLUDE` | `HOMONYM_OUT_OF_SCOPE` | `EXCLUDE_OFF_SCOPE` | `INTERNAL_UNPUBLISHED` | `INACCESSIBLE`.
- If `INCLUDE`: exact findings, which candidate claims it preempts/partially preempts (if any), any **buried methodological flaws / leakage / retractions** found in Sections 4–5, and EVERY follow-up `[Pxxx]` ID from `References`.
- If `HOMONYM_OUT_OF_SCOPE`: state the actual domain found in Section 2 proving why the title is a homonym.
- If `INTERNAL_UNPUBLISHED`: mark explicitly as unpublished internal provenance (NOT published prior art).
- If `INACCESSIBLE`: state explicitly that the full text is unavailable without fabricating findings.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step synthesize-wave -->

Read `ticket.md` (for exact output format & deliverable schema!), `scope-brief.md`, `wave-batch.md`, and EVERY `source-assessment*.md`.
1. Combine prior waves' findings from `wave-batch.md` with all assessments from this wave, keeping `INCLUDE` papers, `HOMONYM_OUT_OF_SCOPE` rejections, buried methodological flaws/retractions, `INTERNAL_UNPUBLISHED` exclusions, and `INACCESSIBLE` stubs strictly separated.
2. Collect unread follow-up `[Pxxx]` citation IDs referenced by `INCLUDE` sources not yet in `seen_ids`.
3. Choose **EXACTLY ONE** output:
   - **If unread follow-up citation IDs exist AND wave < 3:** Write ONLY `wave-request.md` (`wave = current + 1`, updated `seen_ids`, full cumulative structured findings including homonyms/flaws/unavailable stubs, and exact unread citation IDs).
   - **Otherwise STOP:** Write ONLY `review.md` strictly fulfilling EVERY deliverable and exact JSON/formatting schema required by `ticket.md`, with zero fabricated IDs, zero homonyms wrongly cited as preemption, and zero internal unpublished notes cited as published prior art.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step finish-empty -->

Read `ticket.md` (for exact output format & deliverable schema!), `scope-brief.md`, and `empty-wave.md`.
Write ONLY `review.md` strictly fulfilling EVERY deliverable and exact JSON/formatting schema required by `ticket.md` based on the cumulative findings in `empty-wave.md` (or an honest zero-evidence report with zero paper IDs if no matching sources exist).
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}
