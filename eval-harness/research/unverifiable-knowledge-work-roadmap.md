# Unverifiable Knowledge Work Evaluation Roadmap (Anti-Benchmaxxing Protocol)

This document captures our four-pillar methodology for evaluating Alinery Playbooks (FAMs) on **genuinely hard, messy, unverifiable knowledge work** in a way that resists gaming and "benchmaxxing" critiques.

## Why Synthetic Benchmarks Alone Are Insufficient
1. **Regex-exploitable anchors:** Synthetic corpora often contain clean IDs (`P001`), uniform markdown structure, and explicit distractors that can be solved with programmatic tricks (`grep`) unavailable in real PDFs, contracts, or filings.
2. **Closed-world cleanliness:** Real knowledge work involves conflicting footnotes, messy multi-column tables, partial disclosures, and judgment calls.
3. **Benchmaxxing optics:** Evaluating playbooks only on benchmarks authored and optimized in the same loop invites skepticism about overfitting.

## Four Anti-Benchmaxxing Evaluation Pillars

### Pillar 1 — Real-World "Time-Capsule" Corpora (Active Implementation: `v5-real-sec-diligence`)
Freeze **real public corpora** strictly *before* a known historical outcome, and **entity-anonymize** company/people/ticker names to block pretraining memorization while preserving 100% of real document structure, prose, tables, and exact numerical footnotes:
- **Financial & Legal Due Diligence (SEC EDGAR 10-K / 10-Q / DEF 14A):** Real multi-filing corpora (200k–800k+ tokens) frozen 2 weeks to 12 months before real collapses, auditor resignations, or bankruptcies, paired with a real healthy negative-control company to penalize false-positive paranoia.
- **Future Track B — Pre-Retraction Scientific Peer Review (PubMed / arXiv):** Real papers + supplements frozen prior to documented statistical/methodological retractions or replication failures.
- **Future Track C — Pre-Incident OSS Architecture RFCs:** Real open-source repositories frozen prior to major RFCs, graded against documented production postmortems 6+ months later.

### Pillar 2 — Blind Downstream "Information-Transfer" Grading (Active in `v5-real-sec-diligence`)
Grade the **decision-making utility** of a finished report rather than surface prose or keyword checklists:
- Strip all arm/model formatting tells and hand *only* the finished memo (zero corpus access) to a **fixed, zero-tool Blind Investment Committee (IC) Reader** answering 10 hard quantitative diligence questions per case whose exact answers are verified against the raw filings.
- Measures genuine cross-filing synthesis quality without LLM aesthetic bias.

### Pillar 3 — Hostile "Claim-Survival" Provenance Audits (Active in `v5-real-sec-diligence`)
Decompose finished memos into verifiable quantitative claims and filing/footnote citations, auditing:
- **Verbatim numerical grounding** against the raw filing text (penalizing fabricated figures or wrong-period conflations).
- **Counter-evidence & calibration discipline** (penalizing fabricated distress alarms on the healthy negative-control company).

### Pillar 4 — Pre-Registered, Blinded Domain-Expert A/B (Future External Credibility Tier)
Keep a strict wall between:
- **Inner dev loop (local Strix Halo):** Rapid diagnostics and closed-loop hill-climbing.
- **Outer public proof:** Pre-register frozen playbook commit SHAs *before* running `single_agent`, `/swarm`, and Alinery FAM on 5–10 unseen real messy corpora, graded blind by 3–5 external domain experts alongside Pillars 1–3.
