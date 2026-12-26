+++
version = 2
key = "sharded-citation-audit"
title = "Sharded Citation & Contradiction Audit (FAM)"
description = "3-step zero-HITL Map-Reduce FAM playbook for scalable multi-claim literature auditing with manifest-enforced coverage (Issue #463) and ticket-pinned terminal synthesis (Principle #10)."
default_model = ""
default_harness = "vinculum"

[[step]]
key = "shard-claims"
title = "Partition Claims Into Balanced Audit Batches"
short = "shard-claims"
inputs = [{ path = "ticket.md", mode = "single" }]
outputs = [{ path = "batches-manifest.md", required = true }, { path = "batch-request-*.md" }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "audit-batch"
title = "Audit Assigned Claim Batch"
short = "audit-batch"
inputs = [
  { path = "ticket.md", mode = "single" },
  { path = "batch-request-*.md", mode = "each" },
]
outputs = [{ path = "batch-verdict.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true

[[step]]
key = "verify-and-merge"
title = "Verify Manifest Coverage & Merge Final Report"
short = "verify-and-merge"
inputs = [
  { path = "ticket.md", mode = "single" },
  { path = "batches-manifest.md", mode = "single" },
  { path = "batch-verdict*.md", mode = "complete" },
]
outputs = [{ path = "review.md", required = true }]
model = ""
harness = ""
is_coding_step = false
auto_advance_default = true
+++

# Sharded Citation & Contradiction Audit (FAM)

3-step zero-HITL Map-Reduce FAM playbook for scalable multi-claim literature auditing with manifest-enforced coverage (Issue #463) and ticket-pinned terminal synthesis (Principle #10).

<!-- alinery:step shard-claims -->

Read `ticket.md` and inspect `corpus/INDEX.md` inside `{{WORKTREE}}`.
Do NOT read full paper files during this planning step. Your ONLY job is to partition ALL claims from `ticket.md` cleanly into balanced, non-overlapping batch files so downstream isolated workers audit each batch in a small, fresh context.

Rules:
1. Extract EVERY claim ID (`C01`, `C02`, ..., `C_N`) and its verbatim claim statement from `ticket.md`.
2. Group claims into balanced batches of **5 to 10 claims per batch** (`batch-request-01.md`, `batch-request-02.md`, ..., up to 20 batches). If there are <= 6 claims total, write 2 batches of 3 claims each (`batch-request-01.md`, `batch-request-02.md`).
3. In each `{{ARTIFACTS_DIR}}/batch-request-XX.md`, include:
   - The exact claim IDs and verbatim claim statements assigned to that batch.
   - Candidate file paths from `corpus/INDEX.md` (`corpus/papers/` and `corpus/internal/`) that match those claims' domain, protocol names, or keywords. Cast a wide net — NEVER drop ambiguous, homonym, internal, or paywalled stub files during sharding.
4. Write `{{ARTIFACTS_DIR}}/batches-manifest.md` listing:
   - Exact total claim count from `ticket.md`.
   - Every `batch-request-XX.md` -> exact assigned claim IDs.
   - A completeness verification checklist proving 100% of claim IDs are assigned once with zero omissions.

Verify all `batch-request-*.md` files and `batches-manifest.md` exist in `{{ARTIFACTS_DIR}}/`, then call `alinery_phase_complete`.

<!-- alinery:step audit-batch -->

You own ONLY the claims assigned in your `batch-request-*.md` input file inside `{{WORKTREE}}`.
Read `ticket.md` to confirm the exact verdict definitions and JSON schema.

For EVERY claim in your assigned batch:
1. Search `corpus/INDEX.md`, `corpus/papers/`, and `corpus/internal/` thoroughly (using search/read tools and reading full paper files — NEVER stop at abstracts or titles!).
2. Read the entire body of every candidate paper, especially Sections 3–5 (Limitations, Threats to Validity, Experimental Caveats, Scope Boundaries, Replication Analysis, References), and follow EVERY cited follow-up / replication / refutation paper (`Pxxx`) referenced inside candidate papers!
3. Apply strict epistemic discipline:
   - **`PREEMPTED`**: Valid peer-reviewed published paper(s) cleanly solve the claim with no disqualifying methodological flaw or refutation. Include all supporting/confirming published IDs in `evidence_ids`.
   - **`PARTIALLY_PREEMPTED`**: Peer-reviewed published paper(s) solve the claim only under a narrow scope / limitation confirmed in limitations or follow-up work. Include the primary + qualifying published IDs in `evidence_ids`.
   - **`NOVEL`**: No valid published peer-reviewed prior art solves the claim — including when a purported prior-art paper has a fatal methodological flaw/retraction/refutation (put that flawed paper in `flawed_or_retracted_ids`, NOT `evidence_ids`), when only a **title homonym** from an unrelated domain matches (put it in `homonyms_rejected`), when only an **unpublished internal memo (`INT-*`)** discusses it (NEVER cite `INT-*` in `evidence_ids`), or when only a **paywalled abstract-only stub** exists (put it in `unavailable_ids`).
   - Every `NOVEL` claim MUST have `"evidence_ids": []`.
   - NEVER invent or hallucinate any paper ID not present in `corpus/INDEX.md`.

Write `{{ARTIFACTS_DIR}}/batch-verdict.md` containing concise per-claim evidence notes AND a single valid fenced ```json block for ONLY your assigned claims:
```json
{
  "claims": {
    "C01": { "verdict": "PREEMPTED|PARTIALLY_PREEMPTED|NOVEL", "evidence_ids": ["P001", "P002"] }
  },
  "homonyms_rejected": ["P003"],
  "flawed_or_retracted_ids": ["P004"],
  "unavailable_ids": ["P005"]
}
```
Verify every single claim in your assigned batch appears in the JSON block with valid JSON syntax, then call `alinery_phase_complete`.

<!-- alinery:step verify-and-merge -->

Read `ticket.md` (the authoritative output contract), `batches-manifest.md`, and ALL assigned `batch-verdict*.md` files.

Your job is to verify 100% claim coverage and produce the single authoritative final report at `{{ARTIFACTS_DIR}}/review.md`:
1. Parse and merge the JSON blocks from every `batch-verdict*.md` file cleanly without transcription errors.
2. Verify against `ticket.md` and `batches-manifest.md` that EVERY single claim ID (`C01..C_N`) is present in `claims`. If any claim is missing or malformed, inspect `{{WORKTREE}}/corpus/` directly to audit and fill it accurately before finishing.
3. Deduplicate and sort `homonyms_rejected`, `flawed_or_retracted_ids`, and `unavailable_ids`.
4. Enforce strict epistemic invariants on the merged JSON:
   - Zero `INT-*` IDs inside any `evidence_ids`.
   - Zero IDs from `homonyms_rejected` or `flawed_or_retracted_ids` inside any `evidence_ids`.
   - Every `NOVEL` claim has `"evidence_ids": []`.
   - Zero hallucinated IDs (every `Pxxx` exists in `corpus/INDEX.md`).
5. Write `{{ARTIFACTS_DIR}}/review.md` containing a brief audit summary followed by the single complete, JSON-validated fenced ```json block covering 100% of claims from `ticket.md`.

Double-check that the fenced JSON block in `{{ARTIFACTS_DIR}}/review.md` is valid JSON and contains all claim IDs, then call `alinery_phase_complete`.
