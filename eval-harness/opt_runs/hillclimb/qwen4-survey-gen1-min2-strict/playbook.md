+++
version = 2
key = "qwen4-survey-gen1-min2-strict"
title = "Gen-1 Minimal 2-Step Survey-Verify (Strict Precision Gate)"
description = "Trace-derived Gen-1 hill-climb of survey-min2: removes inspected-ID appendix leakage and adds a programmatic grep-based citation precision & scope audit in step 2."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "research-draft"
title = "Research & Draft Grounded Survey"
short = "draft"
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "survey-draft.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "audit-gate"
title = "Programmatic Citation Precision & Wave Audit"
short = "audit"
inputs = [{ path = "survey-draft.md", mode = "single" }]
outputs = [{ path = "ticket.md" }, { path = "review.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
+++

# Gen-1 Minimal 2-Step Survey-Verify (Strict Precision Gate)

Minimal 2-step looping FAM engineered from Stage-1 failure traces to achieve 100% Wave 1-3 recall AND high citation precision with zero excluded-ID leakage.

<!-- alinery:step research-draft -->

Read your assigned `ticket.md` (on pass 1 this is the research prompt; on later passes it lists exact missing citations, precision removals, or factual fixes from the auditor) AND `{{TICKET_FILE}}`.

1. Use the corpus CLI specified in `{{TICKET_FILE}}` to run 2-3 focused search queries directly targeting the research question.
2. Read candidate papers via CLI and classify each strictly:
   - **INCLUDE**: paper's PRIMARY subject directly answers the research question in `{{TICKET_FILE}}`.
   - **INACCESSIBLE**: directly on-scope stub whose full text is unavailable (note honestly as unavailable without fabricating claims).
   - **EXCLUDE**: off-scope distractor OR tangential paper from a different topic/subsystem.
3. For EVERY `INCLUDE` paper, inspect EVERY `[Pxxx]` in its `References` section via CLI (Wave 2 and Wave 3) until no unread on-scope references remain.
4. Write `survey-draft.md`:
   - If ZERO papers directly match the research question (sparse topic), state clearly that no matching studies exist in the corpus and include **ZERO** `Pxxx` tokens anywhere in `survey-draft.md` (do NOT list checked/rejected IDs!).
   - Otherwise, synthesize ONLY `INCLUDE` (and honestly-noted on-scope `INACCESSIBLE`) papers across Waves 1-3 with exact `[Pxxx]` citations, verbatim quantitative metrics/percentages/counts, and contradictions.
   - **STRICT ZERO-LEAKAGE RULE:** NEVER write any `Pxxx` ID for an excluded, tangential, or inspected-and-rejected paper anywhere in `survey-draft.md` (no "Excluded Papers" table, no "Papers Inspected" appendix!).
5. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step audit-gate -->

You are an **independent fresh-context citation auditor** verifying `survey-draft.md` against `{{TICKET_FILE}}` and the corpus CLI.

1. Read `{{TICKET_FILE}}` and `survey-draft.md`.
2. **Programmatic Citation Audit:** Extract EVERY `P[0-9]+` token appearing anywhere in `survey-draft.md` (e.g., via `grep -oE 'P[0-9]{3}' <path> | sort -u`). For EACH extracted ID:
   - Fetch it via the corpus CLI and confirm it exists AND its primary subject directly addresses `{{TICKET_FILE}}`.
   - Flag ANY fabricated ID, off-scope distractor, tangential adjacent-topic paper, or excluded-ID mention for immediate removal.
3. **Multi-Wave Completeness Audit:**
   - Check the `References` of every verified on-scope paper via CLI — confirm ZERO on-scope Wave 2 or Wave 3 citation was missed.
   - Confirm every verbatim quantitative figure/percentage/count and contradiction from included papers is reported.
   - If the corpus genuinely has zero studies on the requested topic (sparse topic), confirm `grep -oE 'P[0-9]{3}'` returns **ZERO** matches.
4. Choose **EXACTLY ONE** mutually exclusive output (never write both):
   - **If ANY on-scope Wave 1-3 paper or key metric is missing:** Write ONLY `ticket.md` listing the exact missing `[Pxxx]` IDs and facts to incorporate (plus any off-scope IDs to drop). Do NOT write `review.md`.
   - **If all on-scope Wave 1-3 papers and facts are covered:** Write ONLY `review.md` containing the clean, publication-ready final survey with ALL off-scope/tangential/excluded `Pxxx` tokens completely removed (and zero `Pxxx` tokens if sparse). Verify `grep -oE 'P[0-9]{3}'` on your written `review.md` contains ONLY strictly included on-scope IDs. Do NOT write `ticket.md`.
5. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}
