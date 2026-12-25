+++
version = 2
key = "survey-ledger-gate"
title = "3-Step Evidence-Ledger & Independent Audit Gate"
description = "Non-fanout 3-step survey FAM: exhaustive multi-wave CLI ledger construction -> grounded synthesis -> independent fresh-context CLI citation audit with loopback."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "build-ledger"
title = "Build Exhaustive Multi-Wave Evidence Ledger"
short = "ledger"
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "evidence-ledger.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "synthesize"
title = "Synthesize Grounded Survey Draft"
short = "draft"
inputs = [{ path = "evidence-ledger.md", mode = "single" }]
outputs = [{ path = "survey-draft.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "verify-citations"
title = "Independent CLI Citation Audit Gate"
short = "verify"
inputs = [{ path = "survey-draft.md", mode = "single" }]
outputs = [{ path = "ticket.md" }, { path = "review.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
+++

# 3-Step Evidence-Ledger & Independent Audit Gate

Separates exhaustive multi-wave evidence harvesting (no prose), strictly ledger-grounded prose synthesis, and independent CLI verification in three isolated contexts.

<!-- alinery:step build-ledger -->

Read your assigned `ticket.md` and `{{TICKET_FILE}}`. Do NOT write survey prose yet — your only job is exhaustive, zero-miss multi-wave evidence collection.

1. Run at least 3 complementary search queries via the corpus CLI in `{{TICKET_FILE}}`.
2. Fetch every plausible candidate paper via CLI (Wave 1). Classify each strictly as `INCLUDE`, `EXCLUDE_OFF_SCOPE`, or `INACCESSIBLE`.
3. Extract EVERY `[Pxxx]` from the `References` section of every `INCLUDE` paper. Fetch EVERY unread `[Pxxx]` via CLI (Wave 2), then repeat for all newly discovered references (Wave 3) until the unread queue is 100% empty!
4. Write `evidence-ledger.md` with:
   - `STATUS`: `FOUND` or `SPARSE_NO_MATCHES`.
   - `QUERIES_RUN`: exact CLI queries executed.
   - `INCLUDED_PAPERS`: for each included `[Pxxx]`, its wave (1/2/3), exact title, verbatim quantitative metrics/counts/percentages, contradictions with other papers, and all its references.
   - `INACCESSIBLE_PAPERS`: any stubs that could not be read (exact IDs, zero fabricated facts).
   - `EXCLUDED_DISTRACTORS`: off-scope IDs checked and rejected (so later steps NEVER cite them).
5. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step synthesize -->

Read `evidence-ledger.md` and `{{TICKET_FILE}}`. You MUST NOT invent any paper ID or number not present in `evidence-ledger.md`.

1. If `STATUS: SPARSE_NO_MATCHES` (zero `INCLUDED_PAPERS`), write a concise `survey-draft.md` explicitly stating that the corpus contains no matching studies on this topic, summarizing the queries attempted, and citing ZERO `[Pxxx]` IDs.
2. Otherwise, write `survey-draft.md` synthesizing EVERY paper in `INCLUDED_PAPERS` across Waves 1, 2, and 3:
   - Cite every included `[Pxxx]` ID explicitly in brackets.
   - Preserve every exact quantitative figure, percentage, count, and inter-paper contradiction verbatim.
   - Mention `INACCESSIBLE_PAPERS` honestly as unavailable without fabricating claims.
   - NEVER mention or cite any ID from `EXCLUDED_DISTRACTORS`.
3. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step verify-citations -->

You are an **independent fresh-context auditor**. Read `{{TICKET_FILE}}`, `evidence-ledger.md`, and `survey-draft.md`.

1. Spot-check the corpus CLI directly:
   - Run 1–2 extra broad search queries to ensure no obvious Wave-1 source was missed.
   - For EVERY `[Pxxx]` cited in `survey-draft.md`, verify via CLI that it exists and is genuinely on-scope (not an off-scope distractor).
   - Check the `References` of all cited papers via CLI to confirm ZERO on-scope Wave-2 or Wave-3 citation was missed.
   - Check that every exact quantitative fact from included papers appears in `survey-draft.md`, and that sparse topics contain ZERO `[Pxxx]` citations.
2. Choose **EXACTLY ONE** mutually exclusive output (never write both):
   - **If ANY defect exists (missed Wave 1/2/3 paper, off-scope distractor cited, hallucinated ID, missing metric, or sparse-topic violation):** Write ONLY `ticket.md` listing the exact missing IDs / distractor removals / factual corrections required. Do NOT write `review.md`.
   - **If ALL checks pass cleanly:** Write ONLY `review.md` containing the verified, clean final survey text. Do NOT write `ticket.md`.
3. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}
