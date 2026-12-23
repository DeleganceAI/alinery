+++
version = 2
key = "academic-survey-opt-joint"
title = "Academic Survey (Opt-Joint: Prompt + Topology)"
description = "Jointly optimized FAM fusing redundant search/preparation fan-out hops into a clean 5-step multi-wave discovery-read-synthesize-decide graph with explicit empty-wave routing."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "frame-scope"
title = "Frame Scope & Wave 1 Request"
short = "frame-scope"
inputs = []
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
inputs = [{ path = "scope-brief.md", mode = "single" }, { path = "wave-batch.md", mode = "single" }, { path = "source-assessment*.md", mode = "complete" }]
outputs = [{ path = "wave-request.md" }, { path = "review.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "finish-empty"
title = "Conclude Empty or Exhausted Wave"
short = "finish-empty"
inputs = [{ path = "scope-brief.md", mode = "single" }, { path = "empty-wave.md", mode = "single" }]
outputs = [{ path = "review.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
+++

# Academic Survey (Opt-Joint)

Joint prompt + topology optimization (`G-FUSE-STEPS` + `G-ADD-DISPOSITION-ROUTE` + `P-Ops`): removes the redundant double fan-out (`plan-search -> gather-evidence -> prepare-readings`) and fuses `consolidate -> draft -> continue` into one complete-barrier synthesis/decision step with explicit empty-wave closure.

<!-- alinery:step frame-scope -->

Read the original research question at `{{TICKET_FILE}}`.
1. Write `scope-brief.md` (<= 200 words): exact research question, strict inclusion criteria, explicit exclusion criteria (off-scope domains), and the retrieval CLI/tool commands.
2. Write `wave-request.md`: Wave `1`, `seen_ids: []`, `cumulative_findings: ""`, and 1–2 precise initial search queries.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step discover-wave -->

Read `scope-brief.md` and your assigned `wave-request.md`.
- On Wave 1: run ONLY the 1–2 focused search queries via the supplied search CLI (never list or grep unrelated corpus files).
- On Wave 2+: inspect ONLY the specific unread follow-up citation IDs requested in `wave-request.md` (do NOT run broad searches that pull unrelated topics).
- Strictly screen candidates against `scope-brief.md` inclusion/exclusion criteria and skip any ID already in `seen_ids`. Cap at **6 genuinely on-scope unseen sources** per wave.
Choose **EXACTLY ONE** route (never publish both):
- **If >= 1 unseen on-scope source remains:** Write `wave-batch.md` (carrying forward wave number, `seen_ids`, prior cumulative findings, and the selected IDs) AND one `source-request-NNN.md` per selected source. Do NOT write `empty-wave.md`.
- **If 0 unseen on-scope sources remain:** Write ONLY `empty-wave.md` (carrying forward prior cumulative findings and exact queries tried). Do NOT write `wave-batch.md` or any `source-request-*.md`.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step evaluate-source -->

Read `scope-brief.md` and your single assigned `source-request-*.md`. Retrieve ONLY that one source via the supplied CLI.
Write `source-assessment.md`:
- `source_id`, `title`, `year`, `verdict`: `INCLUDE` | `EXCLUDE_OFF_SCOPE` | `INACCESSIBLE`.
- If `INCLUDE`: exact verbatim quantitative numbers/effects, core finding, limitations/contradictions, and exact follow-up `References` IDs.
- If `INACCESSIBLE`: state explicitly that the full text is inaccessible/unavailable without fabricating findings.
- If `EXCLUDE_OFF_SCOPE`: state exclusion reason in 1 sentence.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step synthesize-wave -->

Read `scope-brief.md`, `wave-batch.md`, and EVERY `source-assessment*.md` in the complete collection.
1. Combine prior waves' included evidence from `wave-batch.md` with all `INCLUDE` assessments from this wave (preserving exact source IDs, exact quantitative figures, contradictions, and limitations).
2. Note any `INACCESSIBLE` sources honestly as unavailable. Exclude `EXCLUDE_OFF_SCOPE` IDs completely (do NOT cite excluded distractors in the review).
3. Collect all unread follow-up citation IDs referenced by `INCLUDE` sources that are not in `seen_ids`.
4. Choose **EXACTLY ONE** mutually exclusive output (never publish both):
   - **If unread follow-up citation IDs exist AND wave < 3:** Write ONLY `wave-request.md` with `wave = current + 1`, updated `seen_ids`, the full cumulative findings so far, and the exact list of unread citation IDs to inspect next.
   - **Otherwise STOP:** Write ONLY `review.md` containing the complete, self-contained, source-traceable Markdown survey covering all included sources, exact quantitative metrics, contradictions/boundary conditions, and honest limitations (zero fabricated or off-scope IDs).
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step finish-empty -->

Read `scope-brief.md` and `empty-wave.md`.
Write ONLY `review.md`:
- If prior cumulative findings exist in `empty-wave.md`, produce the complete, self-contained Markdown survey with all exact source IDs, quantitative metrics, contradictions, and a note that no further relevant sources were found in the final wave.
- If zero relevant sources were found overall, write an honest no-evidence report listing the search queries executed and clearly stating that no relevant sources were found in the corpus (cite ZERO paper IDs and fabricate nothing).
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}
