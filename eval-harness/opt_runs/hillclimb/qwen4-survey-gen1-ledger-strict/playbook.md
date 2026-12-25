+++
version = 2
key = "qwen4-survey-gen1-ledger-strict"
title = "Gen-1 3-Step Evidence-Ledger & Strict Precision Gate"
description = "Trace-derived Gen-1 hill-climb of survey-ledger-gate: enforces tight primary-topic scope filtering, zero excluded-ID leakage in review.md, and programmatic grep-based precision verification."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "build-ledger"
title = "Build Scope-Filtered Multi-Wave Ledger"
short = "ledger"
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "evidence-ledger.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "synthesize"
title = "Synthesize Precision-Clean Survey Draft"
short = "draft"
inputs = [{ path = "evidence-ledger.md", mode = "single" }]
outputs = [{ path = "survey-draft.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "verify-citations"
title = "Programmatic Precision & Wave Audit Gate"
short = "verify"
inputs = [{ path = "survey-draft.md", mode = "single" }]
outputs = [{ path = "ticket.md" }, { path = "review.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
+++

# Gen-1 3-Step Evidence-Ledger & Strict Precision Gate

Trace-derived Gen-1 hill-climb separating tight scope-filtered multi-wave evidence harvesting, zero-leakage prose synthesis, and programmatic `grep`-verified citation auditing.

<!-- alinery:step build-ledger -->

Read your assigned `ticket.md` and `{{TICKET_FILE}}`. Do NOT write survey prose yet — build a crisp, scope-filtered evidence ledger.

1. Run 2-3 focused search queries via the corpus CLI in `{{TICKET_FILE}}`.
2. Inspect candidate papers via CLI (Wave 1) and apply a **STRICT PRIMARY-TOPIC FILTER**:
   - **`INCLUDE`**: the paper's PRIMARY topic directly investigates the exact research question in `{{TICKET_FILE}}`.
   - **`INACCESSIBLE`**: a directly on-scope stub whose full text cannot be accessed (record ID only, zero fabricated facts).
   - **`EXCLUDE`**: off-scope distractors AND tangential papers whose primary topic is a different mechanism/subsystem (even if they share generic domain keywords!).
3. For EVERY `INCLUDE` paper, inspect EVERY `[Pxxx]` in its `References` via CLI (Wave 2), and repeat for references of newly included Wave 2 papers (Wave 3) until no unread on-scope citations remain. Apply the same strict primary-topic filter to every referenced paper.
4. Write `evidence-ledger.md` with:
   - `STATUS`: `FOUND` or `SPARSE_NO_MATCHES`.
   - `INCLUDED_PAPERS`: ONLY strictly `INCLUDE` papers, with wave (1/2/3), exact `[Pxxx]`, title, verbatim quantitative metrics/percentages/counts, contradictions, and reference list.
   - `INACCESSIBLE_PAPERS`: directly on-scope unavailable stubs (if any).
   - (Keep rejected/tangential papers brief as a count or title note — do NOT encourage later steps to mention excluded IDs.)
5. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step synthesize -->

Read `evidence-ledger.md` and `{{TICKET_FILE}}`. Never invent any paper ID or number not in `evidence-ledger.md`.

1. If `STATUS: SPARSE_NO_MATCHES` (zero `INCLUDED_PAPERS`): write `survey-draft.md` stating clearly that the corpus contains no matching studies on this topic, summarizing the search scope honestly, and containing **ZERO** `Pxxx` tokens anywhere in the file.
2. Otherwise, write `survey-draft.md` synthesizing EVERY paper in `INCLUDED_PAPERS` across Waves 1, 2, and 3:
   - Cite EVERY `INCLUDED_PAPERS` ID explicitly as `[Pxxx]`.
   - Report EVERY verbatim quantitative figure, percentage, multiplier, count, and contradiction accurately.
   - Note any on-scope `INACCESSIBLE_PAPERS` honestly as unavailable without fabricating findings.
   - **STRICT ZERO-LEAKAGE RULE:** Do NOT include ANY `Pxxx` token for any excluded, tangential, or rejected paper anywhere in `survey-draft.md` (no excluded-papers appendix, no search-log ID dump!).
3. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step verify-citations -->

You are an **independent fresh-context citation auditor**. Read `{{TICKET_FILE}}` and `survey-draft.md`.

1. **Programmatic Precision Audit:** Run `grep -oE 'P[0-9]{3}'` on `survey-draft.md` (via bash) to get the EXACT unique set of cited IDs.
   - Fetch EVERY single cited ID via the corpus CLI.
   - Verify each ID exists AND its **primary subject directly answers `{{TICKET_FILE}}`**.
   - Any paper whose primary topic is a different subject/subsystem (tangential) OR any distractor/excluded mention MUST be pruned!
   - If the topic is genuinely absent from the corpus (sparse topic), confirm `grep -oE 'P[0-9]{3}'` returns **0** matches.
2. **Multi-Wave Recall & Fact Audit:**
   - Check the `References` of every verified on-scope paper via CLI — confirm ZERO on-scope Wave 2 or Wave 3 citation is missing.
   - Run 1 focused CLI search query to confirm no primary-topic Wave 1 paper was missed.
   - Confirm every quantitative metric and contradiction from the included papers appears verbatim in the draft.
3. Choose **EXACTLY ONE** mutually exclusive output (never write both):
   - **If ANY on-scope Wave 1-3 paper or quantitative fact is missing:** Write ONLY `ticket.md` listing the exact missing `[Pxxx]` IDs and metrics to add (and any tangential IDs to drop). Do NOT write `review.md`.
   - **If all on-scope Wave 1-3 papers and facts are covered:** Write ONLY `review.md` containing the clean, precision-verified final survey with ALL tangential/off-scope `Pxxx` tokens stripped. Run `grep -oE 'P[0-9]{3}'` on your written `review.md` to confirm 100% precision before finishing. Do NOT write `ticket.md`.
4. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}
