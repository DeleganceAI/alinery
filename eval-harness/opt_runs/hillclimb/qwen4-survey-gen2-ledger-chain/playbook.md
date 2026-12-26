+++
version = 2
key = "qwen4-survey-gen2-ledger-chain"
title = "Gen-2 3-Step Ledger & Wave-Asymmetric Citation Gate"
description = "Gen-2 trace-derived hill-climb of survey-ledger-gate: strict Wave-1 seed filtering, mandatory transitive Wave 2-3 reference closure, zero-leakage synthesis, and programmatic grep closure+precision audit."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "build-ledger"
title = "Build Wave-Asymmetric Evidence Ledger"
short = "ledger"
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "evidence-ledger.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "synthesize"
title = "Synthesize Zero-Leakage Survey Draft"
short = "draft"
inputs = [{ path = "evidence-ledger.md", mode = "single" }]
outputs = [{ path = "survey-draft.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "verify-citations"
title = "Citation-Chain Closure & Precision Gate"
short = "verify"
inputs = [{ path = "survey-draft.md", mode = "single" }]
outputs = [{ path = "ticket.md" }, { path = "review.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
+++

# Gen-2 3-Step Ledger & Wave-Asymmetric Citation Gate

Trace-derived Gen-2 hill-climb enforcing strict Wave-1 seed precision while guaranteeing 100% transitive Wave 2-3 citation-chain recall and zero excluded-ID leakage.

<!-- alinery:step build-ledger -->

Read your assigned `ticket.md` and `{{TICKET_FILE}}`. Do NOT write survey prose yet — build an exact, wave-asymmetric evidence ledger.

1. **Wave 1 (Strict Search Seed Selection):** Run 2-3 focused search queries via the corpus CLI in `{{TICKET_FILE}}`. Read candidate papers and `INCLUDE` ONLY papers whose primary subject directly studies the exact research question in `{{TICKET_FILE}}`. Reject unrelated search hits from other topics/subsystems.
2. **Waves 2 & 3 (Mandatory Transitive Citation Closure):**
   - Take the `References` list of EVERY `INCLUDE` Wave-1 paper and fetch EVERY single referenced `[Pxxx]` via CLI (Wave 2).
   - Take the `References` list of EVERY fetched Wave-2 paper and fetch EVERY unread referenced `[Pxxx]` via CLI (Wave 3) until ZERO unread references remain!
   - **CRITICAL ANTI-PRUNING RULE:** Every non-distractor technical paper reached via the `References` chain of an `INCLUDE` paper MUST be marked `INCLUDE` (do NOT drop cited foundational or adjacent technical references as "tangential"!). Only exclude explicit off-scope distractors from unrelated fields; mark unavailable stubs `INACCESSIBLE` (zero fabricated claims).
3. Write `evidence-ledger.md` with:
   - `STATUS`: `FOUND` or `SPARSE_NO_MATCHES`.
   - `INCLUDED_PAPERS`: EVERY Wave-1 seed AND EVERY Wave 2-3 citation-chain paper, with wave (1/2/3), exact `[Pxxx]`, title, verbatim quantitative metrics/percentages/counts, contradictions, and full `References` list.
   - `INACCESSIBLE_PAPERS`: any on-scope unavailable stubs (IDs only, zero fabricated facts).
4. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step synthesize -->

Read `evidence-ledger.md` and `{{TICKET_FILE}}`. Never invent any paper ID or number not in `evidence-ledger.md`.

1. If `STATUS: SPARSE_NO_MATCHES` (zero `INCLUDED_PAPERS`): write `survey-draft.md` stating clearly that the corpus contains no matching studies on this topic and containing **ZERO** `Pxxx` tokens anywhere in the file.
2. Otherwise, write `survey-draft.md` synthesizing EVERY SINGLE paper in `INCLUDED_PAPERS` across Waves 1, 2, and 3:
   - Cite EVERY `INCLUDED_PAPERS` ID explicitly as `[Pxxx]`.
   - Copy EVERY verbatim quantitative metric, percentage, multiplier, count, and contradiction from `INCLUDED_PAPERS`.
   - Note any `INACCESSIBLE_PAPERS` honestly as unavailable without fabricating findings.
   - **STRICT ZERO-LEAKAGE RULE:** NEVER write any `Pxxx` ID for any excluded or rejected paper anywhere in `survey-draft.md` (no excluded-papers section, no search-log ID dump!).
3. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step verify-citations -->

You are an **independent fresh-context citation auditor**. Read `{{TICKET_FILE}}` and `survey-draft.md`.

1. **Programmatic ID Extraction:** Run `grep -oE 'P[0-9]{3}'` on `survey-draft.md` via bash to get the unique set of cited IDs `C`.
2. **Audit 1 — Transitive Wave 2-3 Closure (100% Recall Check):**
   - Fetch EVERY paper in `C` via the corpus CLI and inspect its `References`.
   - Verify EVERY non-distractor technical paper cited in those `References` (Wave 2) AND in their `References` (Wave 3) is ALREADY included in `C` with all its verbatim quantitative facts!
   - Also run 1 focused search query via CLI to confirm no direct Wave-1 seed paper was missed.
3. **Audit 2 — Seed Precision & Zero Leakage:**
   - Verify every paper in `C` exists and is EITHER a direct Wave-1 topic match OR reachable via `References` from a direct Wave-1 match (and not an off-scope distractor).
   - If the topic is genuinely absent from the corpus (sparse topic), verify `C` has **0** IDs.
4. Choose **EXACTLY ONE** mutually exclusive output (never write both):
   - **If ANY direct Wave-1 seed OR ANY transitive Wave 2-3 reference OR any quantitative metric is missing:** Write ONLY `ticket.md` listing the exact missing `[Pxxx]` IDs and metrics to add (plus any off-scope IDs to remove). Do NOT write `review.md`.
   - **If transitive Wave 1-3 closure is 100% complete and all facts are accurate:** Write ONLY `review.md` containing the clean, publication-ready final survey with ONLY verified in-chain `[Pxxx]` IDs (and zero `Pxxx` IDs if sparse). Confirm via `grep -oE 'P[0-9]{3}'` on `review.md`. Do NOT write `ticket.md`.
5. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}
