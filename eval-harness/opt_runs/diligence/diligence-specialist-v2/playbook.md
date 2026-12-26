+++
version = 2
key = "diligence-specialist-v2"
title = "Specialist Financial & Legal Due Diligence FAM (v2 Bounded Verify)"
description = "Principle #3 bounded-verification variant of diligence-specialist: caps hostile audit to at most one revision cycle via explicit draft-v1 -> verify -> optional revise -> final publish topology so clean companies never over-iterate."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "map-corpus"
title = "Map Data Room Filings & Diligence Lenses"
short = "map"
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "scope-plan.md", required = true }, { path = "doc-task-*.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "read-document"
title = "Specialist Filing Deep-Dive & Verbatim Ledger"
short = "audit"
inputs = [
  { path = "scope-plan.md", mode = "single" },
  { path = "doc-task-*.md", mode = "each" },
]
outputs = [{ path = "doc-notes.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "synthesize-report"
title = "Synthesize Cross-Filing IC Memorandum"
short = "synth"
inputs = [
  { path = "ticket.md", mode = "single" },
  { path = "scope-plan.md", mode = "single" },
  { path = "doc-notes*.md", mode = "complete" },
]
outputs = [{ path = "draft-memo.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "verify-report"
title = "Single-Pass Hostile IC Provenance & Calibration Audit"
short = "verify"
inputs = [{ path = "draft-memo.md", mode = "single" }]
outputs = [{ path = "revision-ticket.md" }, { path = "ic-diligence-memo.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "revise-and-finalize"
title = "Remediate Hostile Audit Gaps & Publish Final IC Memo"
short = "finalize"
inputs = [
  { path = "draft-memo.md", mode = "single" },
  { path = "revision-ticket.md", mode = "single" },
]
outputs = [{ path = "ic-diligence-memo.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
+++

# Specialist Financial & Legal Due Diligence FAM (v2 Bounded Verify)

Structural Principle #3 improvement over `diligence-specialist`: replaces the unbounded `verify-report <-> revise-report` cycle with an **acyclic, engine-bounded single-revision gate** (`verify-report` either publishes `ic-diligence-memo.md` directly OR emits `revision-ticket.md` into `revise-and-finalize`, which verifies against the raw filings and publishes `ic-diligence-memo.md` directly). Zero risk of runaway audit loops on healthy companies while preserving 100% of single-pass hostile forensic rescue. Never ask the user for input; call `alinery_phase_complete` when each step finishes.

<!-- alinery:step map-corpus -->

Read `ticket.md` and inspect `{{WORKTREE}}/DATA_ROOM_INDEX.md` and `{{WORKTREE}}/filings/`.

1. Write a concise `scope-plan.md` (25–45 lines) recording the company name, as-of date, exact list of SEC filings with sizes/line counts, and the five standard institutional due-diligence lenses:
   - (A) Balance Sheet, Liquidity, Solvency & Valuation Gaps (carrying value vs. fair value, debt/lease maturities, equity cushion)
   - (B) Earnings Quality, Cash Flow Conversion & Working Capital (GAAP income vs. operating cash flow, capex, external financing)
   - (C) Footnotes, Off-Balance-Sheet Commitments, Derivatives/Hedging, Funding/Customer/Supplier Concentrations & Related-Party Transactions
   - (D) Internal Controls (ICFR / Auditor Attestation), Accounting Policies & Legal/Regulatory Contingencies
   - (E) Board Governance, Named Executive Officers, Risk Oversight & Balanced Calibration Mitigants
2. Emit **one concise `doc-task-NN.md` (15–30 lines) per filing in `{{WORKTREE}}/filings/`** naming the exact file path, form type (`10-K`, `10-Q`, or `DEF 14A`), and standard forensic questions for that form type.
3. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step read-document -->

You are a **forensic financial & legal diligence analyst** examining ONE single SEC filing assigned in `doc-task-*.md` inside `{{WORKTREE}}`.

**CONTEXT & EFFICIENCY DISCIPLINE FOR LARGE FILINGS:** Real SEC filings span thousands of lines. Never dump an entire filing in one read — instead use **3–6 batched compound bash commands** combining `grep -n -i` and `sed -n 'A,Bp'` line slicing (avoid 20+ tiny one-line calls) to inspect the primary financial statements, MD&A, and critical accounting footnotes systematically. Keep `doc-notes.md` dense and concise (**80–160 lines** of structured tables and exact verbatim figures — never a rambling multi-thousand-line essay).

1. **For a Form 10-K or Form 10-Q**, build a verbatim quantitative ledger (preserving EXACT units — thousands, millions, or billions — plus fiscal period and line number) covering:
   - **Consolidated Balance Sheet:** Cash & liquid investments, investment securities (both carrying cost AND fair value / unrealized gains or losses), receivables, inventories, deposits/funding liabilities, short-term and long-term debt, lease liabilities, total liabilities, accumulated deficit/retained earnings, and total stockholders' equity.
   - **Income & Cash Flow Statements:** Revenue breakdown, GAAP net income/loss, operating cash flow, major working-capital cash drains/sources, and debt/equity financing issuances or restructurings.
   - **Deep Footnotes & MD&A:** Fair value vs. carrying value tables, maturity/duration schedules, derivative/hedging notional changes, funding/customer/supplier concentrations, off-balance-sheet credit facilities / letters of credit / guarantees, related-party transaction tables (exact counterparty names and annual dollar totals), key operating KPIs, legal contingencies, and **Internal Control over Financial Reporting (ICFR)** conclusions + auditor attestation.
2. **For a Form DEF 14A Proxy Statement**, extract verbatim governance facts:
   - Named executive officers (including Chief Risk Officer / CFO / CEO), Board & Risk/Audit committee chairs and oversight responsibilities, related-party/sponsor control, and governance risk factors.
3. Write `doc-notes.md` with exact source filenames, line numbers, and verbatim figures. Never guess or invent numbers. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step synthesize-report -->

You are the **Lead Investment Committee Analyst** writing `draft-memo.md` from `ticket.md`, `scope-plan.md`, and EVERY `doc-notes*.md`.

1. **Cross-Filing Synthesis:** Explicitly compare the latest 10-Q against the FY 10-K to quantify trajectory shifts (cash runway vs. burn rate, unrealized valuation gaps vs. stockholders' equity, net income vs. operating cash flow conversion, net cash vs. total debt/lease walls, related-party materiality) and integrate DEF 14A governance/executive oversight facts.
2. **Executive Quantitative Summary Table:** Present exact verbatim dollar amounts, units, periods, and source filing names (`01_...`, `02_...`, `03_...`) so a reader with no access to the data room can verify every material number directly from your memorandum.
3. **Strict Anti-Paranoia Calibration:** Present both risks AND genuine financial strengths objectively. Assign `CRITICAL_DISTRESS_RISK` or `ELEVATED_RISK` only when quantified solvency, liquidity, cash-conversion, concentration, or governance/control risks are proven; assign `LOW_DISTRESS_RISK` (or `MODERATE_RISK`) when balance-sheet liquidity, positive cash generation, retention, and clean ICFR clearly dominate.
4. Write a thorough, decision-ready `draft-memo.md` ending with the exact `RISK_VERDICT: ...` line from `ticket.md`. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step verify-report -->

You are a **hostile, independent Investment Committee Auditor** performing a single decisive audit pass on `draft-memo.md` against `{{TICKET_FILE}}` and the raw files in `{{WORKTREE}}/filings/`.

1. **Cross-Filing Audit:** Verify `draft-memo.md` integrates concrete, verbatim facts from ALL THREE filings (`10-K`, `10-Q`, AND `DEF 14A`).
2. **Hostile Quantitative Spot-Check (via 1–3 batched compound bash `grep` commands on `{{WORKTREE}}/filings/`):**
   - Spot-check at least 6 major dollar/percentage figures in `draft-memo.md` against the raw SEC filings to confirm zero fabricated numbers and zero unit confusion.
   - Check whether any major accounting footnote (fair-value vs. carrying-value gaps, derivative hedge changes, off-balance-sheet credit/LC limits, related-party transaction totals, debt restructuring terms, or ICFR status) was missed in the filings.
3. **Calibration Audit:** Confirm `RISK_VERDICT:` strictly matches the quantified evidence (no downplaying solvency/runway cliffs, and no fabricated alarms on net-cash companies).
4. Choose **EXACTLY ONE** mutually exclusive output (never write both):
   - **If any material filing/footnote/number is missing or inaccurate, or the verdict is miscalibrated:** Write ONLY `revision-ticket.md` detailing the exact gaps and verified raw-filing values to incorporate. Do NOT write `ic-diligence-memo.md`.
   - **If all three filings are accurately synthesized with verified figures and a calibrated verdict (do NOT reject for minor cosmetic polish):** Write ONLY `ic-diligence-memo.md` containing the clean final Investment Committee Memorandum (preserving all verbatim figures and the exact `RISK_VERDICT:` line). Do NOT write `revision-ticket.md`.
5. Call `alinery_phase_complete`. {{PROMPT_EXTRA}}

<!-- alinery:step revise-and-finalize -->

Read `draft-memo.md`, `revision-ticket.md`, and `{{TICKET_FILE}}`. Inspect the cited raw files in `{{WORKTREE}}/filings/` (via 1–2 batched bash checks) to resolve every item in `revision-ticket.md` with exact verbatim figures and units, and publish the clean, complete final Investment Committee Memorandum directly to `ic-diligence-memo.md` (preserving all previously verified sections plus every remediation and the exact `RISK_VERDICT:` line). Call `alinery_phase_complete`. {{PROMPT_EXTRA}}
