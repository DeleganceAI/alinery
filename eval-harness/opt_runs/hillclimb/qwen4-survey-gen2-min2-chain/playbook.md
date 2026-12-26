+++
version = 2
key = "qwen4-survey-gen2-min2-chain"
title = "Gen-2 Minimal 2-Step Survey (Wave-Asymmetric Citation Chain)"
description = "Gen-2 trace-derived hill-climb fixing Gen-1 Wave 2-3 over-pruning: strict primary-topic filter on Wave-1 search seeds, mandatory transitive inclusion of all Wave 2-3 references, and zero-leakage grep audit."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "research-draft"
title = "Seed-Filtered Multi-Wave Research & Draft"
short = "draft"
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "survey-draft.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "audit-gate"
title = "Citation-Chain Completeness & Precision Gate"
short = "audit"
inputs = [{ path = "survey-draft.md", mode = "single" }]
outputs = [{ path = "ticket.md" }, { path = "review.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
+++

# Gen-2 Minimal 2-Step Survey (Wave-Asymmetric Citation Chain)

2-step looping FAM using wave-asymmetric filtering: tight topic filter on Wave-1 search hits, transitive inclusion of every cited Wave 2-3 technical reference, and programmatic precision verification.

<!-- alinery:step research-draft -->

Read your assigned `ticket.md` and `{{TICKET_FILE}}`.

1. **Wave 1 (Strict Search Filtering):** Run 2-3 focused queries via the corpus CLI in `{{TICKET_FILE}}`. Read candidate hits and `INCLUDE` ONLY papers whose primary subject directly studies the exact research question in `{{TICKET_FILE}}` (reject unrelated search hits and distractors).
2. **Waves 2 & 3 (Mandatory Transitive Citation Closure):** For EVERY `INCLUDE` Wave-1 paper, inspect EVERY `[Pxxx]` listed in its `References` section via CLI (Wave 2), and then inspect EVERY `[Pxxx]` in those Wave-2 papers' `References` (Wave 3) until the reference frontier is 100% exhausted!
   - **CRITICAL RULE:** Do NOT drop technical papers discovered through the `References` chain of an `INCLUDE` paper as "tangential" — every non-distractor technical paper cited in Waves 2-3 is part of the evidence chain and MUST be `INCLUDE`d with its exact `[Pxxx]` ID and verbatim quantitative facts!
   - Only exclude explicit off-scope distractors from unrelated fields; note inaccessible stubs honestly without fabricating claims.
3. Write `survey-draft.md`:
   - If ZERO Wave-1 papers match the topic (sparse topic), state clearly that the corpus contains no matching studies and include **ZERO** `Pxxx` tokens anywhere in the file.
   - Otherwise, synthesize EVERY `INCLUDE` paper across Waves 1, 2, and 3 with exact `[Pxxx]` citations, verbatim quantitative numbers/percentages/counts, and contradictions.
   - **ZERO-LEAKAGE RULE:** NEVER write any `Pxxx` ID for an excluded or rejected paper anywhere in `survey-draft.md` (no excluded-papers list or search-log appendix!).
4. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step audit-gate -->

You are an **independent fresh-context citation auditor** verifying `survey-draft.md` against `{{TICKET_FILE}}` and the corpus CLI.

1. Read `{{TICKET_FILE}}` and `survey-draft.md`.
2. **Programmatic Citation Extraction:** Run `grep -oE 'P[0-9]{3}'` on `survey-draft.md` via bash to get the exact unique set of cited IDs `C`.
3. **Audit 1 — Transitive Wave 2 & Wave 3 Closure (MANDATORY):**
   - For EVERY paper in `C`, inspect its `References` via the corpus CLI.
   - If ANY non-distractor paper referenced by a paper in `C` (or by its references in Wave 3) is **MISSING** from `C`, OR any quantitative metric from a Wave 1-3 paper is omitted, you MUST reject and loop back!
4. **Audit 2 — Wave-1 Scope Precision & Zero Leakage:**
   - Verify every cited paper in `C` exists and is EITHER a direct Wave-1 match OR transitively cited in Waves 2-3 by a direct Wave-1 match (and not an off-scope distractor).
   - On sparse topics (0 direct matches), verify `C` is EMPTY (`0` matches).
5. Choose **EXACTLY ONE** mutually exclusive output (never write both):
   - **If ANY Wave 1-3 paper in the citation chain or any verbatim quantitative fact is missing:** Write ONLY `ticket.md` listing the exact missing `[Pxxx]` IDs to fetch and include (plus any off-scope IDs to remove). Do NOT write `review.md`.
   - **If Wave 1-3 citation closure is 100% complete and all facts are accurate:** Write ONLY `review.md` containing the clean, publication-ready final survey with ONLY verified in-chain `[Pxxx]` IDs (and zero `Pxxx` IDs if sparse). Confirm via `grep -oE 'P[0-9]{3}'` on `review.md`. Do NOT write `ticket.md`.
6. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}
