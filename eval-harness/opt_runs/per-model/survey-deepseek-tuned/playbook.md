+++
version = 2
key = "survey-deepseek-tuned"
title = "Academic Survey (DeepSeek-Tuned: Strict Precision Pruning)"
description = "Per-model tuned 5-step survey FAM derived from DeepSeek-V4.1-Flash traces (100% recall, failed solely on over-inclusive citation precision and distractor mentions)."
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
title = "Discover & Strictly Screen Wave Sources"
short = "discover-wave"
inputs = [{ path = "scope-brief.md", mode = "single" }, { path = "wave-request.md", mode = "single" }]
outputs = [{ path = "wave-batch.md" }, { path = "source-request-*.md" }, { path = "empty-wave.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "evaluate-source"
title = "Read & Gate One Source"
short = "evaluate-source"
inputs = [{ path = "scope-brief.md", mode = "single" }, { path = "source-request-*.md", mode = "each" }]
outputs = [{ path = "source-assessment.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "synthesize-wave"
title = "Synthesize & Precision-Prune Final Survey"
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

# Academic Survey (DeepSeek-Tuned: Strict Precision Pruning)

Trace-derived per-model specialization targeting over-inclusive citation precision failures while preserving 100% multi-wave recall.

<!-- alinery:step frame-scope -->

Read the research question at `{{TICKET_FILE}}`.
1. Write `scope-brief.md` (<= 160 words): exact research question, strict binary inclusion test, explicit off-scope exclusion list, and the search CLI command.
2. Write `wave-request.md`: `wave: 1`, `seen_ids: []`, `included_evidence: []`, and 1–2 focused search queries.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step discover-wave -->

Read `scope-brief.md` and `wave-request.md`.
- Wave 1: run ONLY 1–2 narrow queries via the search CLI. Reject any off-scope domain match BEFORE emitting source requests.
- Wave 2+: inspect ONLY exact unread citation IDs requested in `wave-request.md` (never run broad searches).
- Skip every ID already in `seen_ids`. Cap at **5 strictly on-scope unseen sources**.
Choose **EXACTLY ONE** route:
- **If >= 1 strictly on-scope unseen source remains:** Write `wave-batch.md` (wave number, updated `seen_ids`, prior `included_evidence`, selected IDs) AND one `source-request-NNN.md` per selected source. Do NOT write `empty-wave.md`.
- **If 0 strictly on-scope unseen sources remain:** Write ONLY `empty-wave.md` (prior `included_evidence` + queries run). Do NOT write `wave-batch.md` or any `source-request-*.md`.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step evaluate-source -->

Read `scope-brief.md` and your single `source-request-*.md`. Retrieve ONLY that source via the CLI.
Apply the binary inclusion test strictly:
- If the source falls in an excluded domain or does not directly answer the research question, set `verdict: EXCLUDE_OFF_SCOPE` and omit its body so downstream synthesis never accidentally cites it.
- If paywalled/missing full text, set `verdict: INACCESSIBLE` and state explicitly that it is unavailable (never fabricate findings).
- If strictly on-scope, set `verdict: INCLUDE`, copy exact quantitative figures, findings, contradictions/limitations, and exact follow-up `References` IDs.
Write `source-assessment.md`, then call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step synthesize-wave -->

Read `scope-brief.md`, `wave-batch.md`, and EVERY `source-assessment*.md`.
1. Merge ONLY `INCLUDE` sources (exact IDs, exact quantitative numbers, contradictions, limitations). For any `INACCESSIBLE` stub, either omit it or explicitly note it is unavailable/paywalled.
2. **HARD PRECISION PRUNING RULE:** Do **NOT** mention, list, or reference ANY `EXCLUDE_OFF_SCOPE` or tangential paper ID anywhere in `review.md` — not even in an "Excluded Papers" table or appendix! Every single `Pxxx` token appearing in `review.md` MUST be a verified `INCLUDE` source (or explicitly marked unavailable stub).
3. Collect unread `References` IDs from `INCLUDE` sources not in `seen_ids`.
4. Choose **EXACTLY ONE** output:
   - **If unread `INCLUDE` citation IDs exist AND wave < 3:** Write ONLY `wave-request.md` (`wave = current + 1`, updated `seen_ids`, full `included_evidence`, exact unread citation IDs).
   - **Otherwise STOP:** Write ONLY `review.md` (concise, high-precision survey citing ONLY verified `INCLUDE` IDs and their exact quantitative facts; verify zero off-scope IDs appear anywhere in the text).
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step finish-empty -->

Read `scope-brief.md` and `empty-wave.md`.
Write ONLY `review.md`:
- If `included_evidence` is non-empty, synthesize ONLY those verified `INCLUDE` sources (exact IDs, quantitative facts, contradictions; ZERO off-scope or excluded IDs anywhere in the file).
- If `included_evidence` is empty, write a short honest report stating zero matching relevant sources were found in the corpus for the queries executed, containing **ZERO `Pxxx` paper IDs anywhere in the text**.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}
