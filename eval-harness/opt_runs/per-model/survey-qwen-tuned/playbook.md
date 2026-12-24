+++
version = 2
key = "survey-qwen-tuned"
title = "Academic Survey (Qwen-Tuned: Deep Citation-Trail Chasing)"
description = "Per-model tuned 5-step survey FAM derived from Qwen4-35B-A3B traces (early Wave-1 stop missing Wave 2-3 citation trails)."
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
title = "Discover Wave Sources & Follow Citation Trail"
short = "discover-wave"
inputs = [{ path = "scope-brief.md", mode = "single" }, { path = "wave-request.md", mode = "single" }]
outputs = [{ path = "wave-batch.md" }, { path = "source-request-*.md" }, { path = "empty-wave.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "evaluate-source"
title = "Read Source & Extract All Citations"
short = "evaluate-source"
inputs = [{ path = "scope-brief.md", mode = "single" }, { path = "source-request-*.md", mode = "each" }]
outputs = [{ path = "source-assessment.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "synthesize-wave"
title = "Synthesize & Enforce Multi-Wave Exhaustion"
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

# Academic Survey (Qwen-Tuned: Deep Citation-Trail Chasing)

Trace-derived per-model specialization enforcing full 3-wave citation-trail traversal before synthesis closure.

<!-- alinery:step frame-scope -->

Read `{{TICKET_FILE}}`.
1. Write `scope-brief.md` (<= 180 words): research question, inclusion/exclusion rules, and exact search + get CLI commands.
2. Write `wave-request.md`: `wave: 1`, `seen_ids: []`, `cumulative_findings: ""`, and 2 complementary initial search queries covering both direct terms and related mechanisms.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step discover-wave -->

Read `scope-brief.md` and `wave-request.md`.
- If `wave == 1`: execute the 2 search queries via CLI. Select up to 6 unseen on-scope candidates (rejecting obvious off-scope distractors).
- If `wave >= 2`: you MUST inspect EVERY unread follow-up citation ID listed in `wave-request.md` using the CLI (up to 6 per wave). Do NOT stop early while unread citation IDs remain!
Choose **EXACTLY ONE** route:
- **If >= 1 unseen candidate remains:** Write `wave-batch.md` (wave number, updated `seen_ids`, prior `cumulative_findings`, selected IDs) AND one `source-request-NNN.md` per selected ID. Never write `empty-wave.md`.
- **If 0 unseen candidates remain:** Write ONLY `empty-wave.md` (prior `cumulative_findings` + queries tried). Never write `wave-batch.md` or `source-request-*.md`.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step evaluate-source -->

Read `scope-brief.md` and your single `source-request-*.md`. Fetch that exact paper via CLI.
Write `source-assessment.md` with these exact sections:
- `ID`, `TITLE`, `VERDICT` (`INCLUDE` | `EXCLUDE_OFF_SCOPE` | `INACCESSIBLE`).
- `QUANTITATIVE_FACTS`: copy every percentage, multiplier, count, and contradiction verbatim.
- `FOLLOW_UP_CITATIONS`: list EVERY `[Pxxx]` ID appearing in the paper's `References` section verbatim (do not skip any reference!).
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step synthesize-wave -->

Read `scope-brief.md`, `wave-batch.md`, and EVERY `source-assessment*.md`.
1. Aggregate all `INCLUDE` papers with exact IDs, exact quantitative numbers, and contradictions. Note `INACCESSIBLE` stubs honestly as unavailable. Drop `EXCLUDE_OFF_SCOPE` papers completely (never cite them).
2. Build `UNREAD_CITATIONS` = union of all `FOLLOW_UP_CITATIONS` from `INCLUDE` papers minus `seen_ids`.
3. **MANDATORY MULTI-WAVE RULE:** Choose **EXACTLY ONE** output:
   - **If `UNREAD_CITATIONS` is non-empty AND `wave < 3`:** You MUST NOT write `review.md` yet! Write ONLY `wave-request.md` with `wave = current + 1`, updated `seen_ids`, full `cumulative_findings`, and the exact `UNREAD_CITATIONS` list.
   - **Otherwise (`UNREAD_CITATIONS` is empty OR `wave >= 3`):** Write ONLY `review.md` synthesizing every included Wave 1, Wave 2, and Wave 3 source with exact IDs, exact metrics, contradictions, and zero off-scope or fabricated IDs.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step finish-empty -->

Read `scope-brief.md` and `empty-wave.md`.
Write ONLY `review.md`:
- If `cumulative_findings` exist, write the full grounded survey citing only included sources and exact numbers.
- If zero relevant sources exist, explicitly state no matching sources were found and include zero `Pxxx` citations.
Call `alinery_phase_complete`. {{PROMPT_EXTRA}}
