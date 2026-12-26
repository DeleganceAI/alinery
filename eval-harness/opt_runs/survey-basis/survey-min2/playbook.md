+++
version = 2
key = "survey-min2"
title = "Minimal 2-Step Survey-Verify Loop"
description = "Smallest looping FAM for non-oracle literature synthesis: exhaustive research+draft followed by an independent fresh-context citation & wave-completeness audit gate."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "research-draft"
title = "Research & Draft Survey"
short = "draft"
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "survey-draft.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "audit-gate"
title = "Independent Citation & Wave Audit"
short = "audit"
inputs = [{ path = "survey-draft.md", mode = "single" }]
outputs = [{ path = "ticket.md" }, { path = "review.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
+++

# Minimal 2-Step Survey-Verify Loop

The smallest looping Finite Agent Machine for non-oracle multi-wave evidence synthesis: two isolated roles separating drafting from independent CLI citation auditing.

<!-- alinery:step research-draft -->

Read your assigned `ticket.md` (on pass 1 this is the research prompt; on later passes it lists specific missing citations, wave gaps, distractors, or quantitative errors flagged by the auditor) AND `{{TICKET_FILE}}`.

1. Run broad initial search queries using the corpus CLI specified in `{{TICKET_FILE}}`.
2. Read every relevant Wave-1 paper via the CLI and **follow EVERY `[Pxxx]` citation in their `References` sections** (Wave 2 and Wave 3!) until no unread on-scope citations remain.
3. Exclude off-scope distractors completely (never cite them!). Note inaccessible/paywalled stubs honestly without fabricating their content. If ZERO relevant papers exist in the corpus (sparse topic), state this explicitly and include zero `[Pxxx]` citations.
4. Write `survey-draft.md` containing a complete, rigorously cited synthesis with exact `[Pxxx]` IDs, exact quantitative numbers/percentages/counts, contradictions across sources, and an appendix listing the CLI queries and paper IDs you inspected.
5. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step audit-gate -->

You are an **independent fresh-context citation auditor** verifying `survey-draft.md` against `{{TICKET_FILE}}` and the live corpus CLI.

1. Read `{{TICKET_FILE}}` and `survey-draft.md`.
2. Use the corpus CLI directly to audit EVERY defect class:
   - **Hallucinated / broken IDs:** verify every `[Pxxx]` cited in `survey-draft.md` actually exists and is strictly on-scope (not a distractor!).
   - **Missing Wave 2 / Wave 3 references:** inspect the `References` of included papers via CLI — did the draft leave ANY on-scope cited `[Pxxx]` unread or omitted?
   - **Missing quantitative facts / contradictions:** verify every key metric/number from included papers is reported accurately.
   - **Sparse-topic honesty:** if the corpus genuinely has no on-scope papers, ensure `survey-draft.md` states this honestly with ZERO `[Pxxx]` citations.
3. Choose **EXACTLY ONE** mutually exclusive output (never write both):
   - **If ANY citation is missing (Wave 1/2/3), off-scope, fabricated, or inaccurate:** Write ONLY `ticket.md` listing the exact missing `[Pxxx]` IDs to fetch, exact off-scope IDs to remove, and exact facts to fix. Do NOT write `review.md`.
   - **If ALL on-scope Wave 1–3 sources are covered accurately with zero distractors and zero fabricated IDs:** Write ONLY `review.md` containing the clean, publication-ready final survey (preserving all verified `[Pxxx]` citations and exact metrics, removing any draft meta-commentary). Do NOT write `ticket.md`.
4. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}
