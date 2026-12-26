# Future Research Agenda: FAM Portfolios, Core Topology Bases, and Local Strix Halo 128GB Hill-Climbing

*Captured: 2026-12-24 (pure research roadmap under `eval-harness/`; companion to `questions.json` RQ9–RQ10 and `report/alinery-research-monograph.pdf`).*

---

## 1. Core Research Questions (RQ9: FAM Existence, Portfolio Coverage & Routing)

Given that open models (`Inkling-2-Mini`, `Qwen4-35B-A3B`, `DeepSeek-V4.1-Flash`, `Gemma-4-31B`, `gpt-oss-120b-Ultra`) showed large empirical lifts when paired with Alinery FAM playbooks:

1. **Task-Level FAM Existence:** For a fixed open model $M$ and a hard benchmark $B$ (e.g., hard coding, SWE-style repair, multi-file architecture, deep research), does there exist a FAM $F$ such that $(M, F)$ solves tasks $t \in B$ that unguided $M$ (`single_agent` / free-form subagents / `/swarm`) fails?
2. **Benchmark-Level FAM Set-Cover (Portfolio vs. Single Universal Playbook):** Does a small set of FAMs $\mathcal{F}_M = \{F_1, \dots, F_k\}$ allow model $M$ to solve a substantially higher fraction of benchmark $B$ than any single playbook $F^*$ alone?
   - **Oracle Ceiling First, Router Second:** Before building any router, measure the strict **Oracle Portfolio Ceiling** on held-out tasks (comparing `single_agent` vs. `best single FAM` vs. `oracle over small FAM library` vs. `zero-shot router`). **Only build a FAM Router if the portfolio ceiling meaningfully beats the single best universal FAM** and generalizes out-of-distribution.
   - **Follow-On — "System 1" Decision / Routing Model (Fast Prompted Selector):** *If* the Oracle Portfolio Ceiling succeeds (showing different tasks/benchmarks genuinely benefit from different FAM topologies for a fixed model $M$), test whether a fast, lightweight **"System 1" decision model** (e.g., a small fast model with a well-crafted routing prompt, taking the task ticket + lightweight repo/corpus metadata) can reliably pick **which FAM $F \in \mathcal{F}$ to run with model $M$** (including choosing `single_agent` when a task fits cleanly inside single-context frontier capacity, avoiding unnecessary 4–6× FAM overhead!). Evaluate the System 1 router on strict held-out tasks by measuring **% of Oracle Portfolio gap captured**, routing latency/cost overhead, and zero-shot generalization across benchmarks.
3. **Core Basis of FAM Topologies Across Benchmarks:** Do benchmarks share a small universal "basis set" of minimal FAM primitives (e.g., `2-step implement -> verify loop`, `3-step sharded map-reduce`, `author != auditor`, `multi-wave bounded discovery`), or does Benchmark 1 fundamentally require topology set $\{A, B, C\}$ while Benchmark 2 requires a disjoint set $\{X, Y, Z\}$?
   - Earlier Phase 1–3 evidence already surfaced strong candidate primitives:
     - `fam_min2` (2-step implement → independent verifier loop — `100% pass^3` on DeepSeek hard coding),
     - `sharded-citation-audit` (3-step manifest-pinned map-reduce — flat plateau + `10.4x` cheaper on Gemma-4 S3),
     - `survey_opt_joint` (5-step bounded multi-wave discovery with `finish-empty` + `ticket.md` pinning),
     - `fam_dream_arch_opt` (6-step parallel codebase audit → competing options → inlined build brief).

---

## 2. Local Zero-Marginal-Cost FAM Hill-Climbing on Strix Halo 128GB (RQ10)

### Why Strix Halo (128 GB Unified Memory) Fits FAM Search Perfectly
- Running closed-loop search over `(FAM topology × step prompts)` across train/dev/held-out splits requires **hundreds to thousands of rollouts** — expensive on metered APIs, but **\$0 marginal cost** locally.
- Strix Halo's **128 GB unified memory (~256 GB/s bandwidth)** is uniquely suited to **Mixture-of-Experts (MoE)** open models: large total knowledge capacity fits comfortably in RAM while tiny active parameter counts (3B–6B active) keep decode fast enough for multi-step FAM rollouts and parallel `[each]` fan-outs.

### Candidate Local Open Models to Evaluate First (Modern, Smaller Open-Weight Focus)
1. **`Qwen/Qwen4-35B-A3B`** *(primary pilot — ~3B active / 35B total)*:
   - Tiny active compute, fast tokens/s on Strix Halo 128 GB, leaves abundant memory for long KV caches and concurrent workers, strong tool calling already validated in `eval-harness`. Also test sibling **`Qwen4`** checkpoints as available.
2. **`thinkingmachines/Inkling-2-Mini` / `Inkling-2-Small`** *(if local weights are available)*:
   - Huge empirical FAM lift already observed in Phases 1–3 (`0% → 87.5%` survey, `25% → 100%` architect, `33% → 58.3%` hard coding) — ideal testbed for minimal FAM hill-climbing on smaller modern open models.
3. **Modern Fast Open-Weight Alternatives (`zai-org/GLM-5.3-Flash`, `deepseek-ai/DeepSeek-V4.1-Flash`, or newer Qwen4/MoE releases fitting 128 GB):**
   - Tests whether hill-climbed FAMs transfer across modern open model families or specialize per model. *(Explicitly skipping older models like Gemma 4 / gpt-oss-120b for Track B local runs.)*

### Proposed Experimental Protocol (Preventing Overfitting)
1. **Fix one local open model** (e.g., `Qwen4-35B-A3B` served locally via `llama.cpp` / `vLLM` OpenAI-compatible endpoint pointed straight into `eval-harness` `piDurableRunner.ts`).
2. **Establish clean baselines across all arms** (`single_agent`, `freeform_subagents`, `prompt_matched`, baseline FAMs) on strict **Train / Dev / Held-Out** benchmark splits (hard coding, SWE/bug-hunting, non-greppable research/synthesis).
3. **Closed-loop FAM hill-climbing on Train + Dev only:**
   - Cluster execution trace failures (`execution.json` + `traceDiagnostics.ts`) → apply bounded **G-Ops** (graph mutations: split/fuse steps, add verifier loop, shard via `[each]`, pin `ticket.md`/manifests, add `finish-empty`) + **P-Ops** (step-prompt refinements) using our `ParetoArchive`.
   - Track BOTH single-best-FAM lift AND multi-FAM **portfolio set-cover** (`min_k` FAMs needed to cover the solvable tasks).
4. **Freeze and evaluate ONCE on Held-Out split:**
   - Verify whether hill-climbed FAMs (or the discovered minimal FAM basis set) genuinely lift the local model on unseen tasks — and compare the local `(open model + hill-climbed FAM)` point directly against unguided cloud frontier models on quality!

---

## 3. Heterogeneous Multi-Model Fan-Out & Role Mixing (RQ11)

*User-requested engine capability & research question:* Currently each playbook step runs on a single pinned model (`step.model` or `default_model`). A recurring user ask is supporting **multiple models inside fan-out steps** (and mixing models across steps). Before building engine support, test empirically whether heterogeneous model mixing inside a FAM beats matched-cost homogeneous baselines:

1. **Horizontal Diversity (Multi-Model Fan-Out on the Same Step):**
   - Fan out the same `[each]` or competing-proposal step across **distinct model families** (e.g., `design-architecture`, `bug-hunting` audit, or `verify-patch` running across `Claude` + `Gemini` + `Qwen4`/`DeepSeek`), then join via `[complete]` synthesis.
   - *Hypothesis:* Uncorrelated model-family blind spots cancel out (e.g., catching subtle edge cases, security bugs, or architectural traps that any single family misses repeatedly across $k$ self-samples).
2. **Vertical Specialization (Cheap Leaf Workers + Frontier Planner/Synthesizer):**
   - Run high-cardinality `[each]` leaf steps (reading 50+ papers, auditing 20+ modules) on cheap/local open models (`Qwen4-35B-A3B`, `Inkling-2-Mini`) while reserving a frontier model (`Opus` / `Neon` / `Sonnet`) strictly for `shard/plan` and terminal `verify-and-merge` synthesis.
   - *Hypothesis:* Pushes far past the single-model Cost-Quality Pareto frontier (frontier-grade ceiling quality at a fraction of homogeneous frontier spend).
3. **Strict Falsification Criterion (Compute-Parity Control):**
   - Compare heterogeneous multi-model fan-out against **matched-USD / matched-compute homogeneous baselines** (e.g., $k$-way self-consistency / best-of-$k$ of the strongest single model inside the same FAM topology). If homogeneous $k$-sampling matches heterogeneous mixing at equal cost, multi-model fan-out adds complexity without empirical lift.

---

## 4. Companion Deferred Research Tracks (Lower Priority)
- **Non-Greppable `>1M`-Token Real-Document Context-Cliff:** Use genuinely heterogeneous real-world documents (e.g., real PDFs / multi-service repos where no 180-char grep snippet or 20-line script isolates the verdict) to test frontier 1M-context models past true compaction.
- **Specialized External Agent Memory Arm (Low Priority):** Optional later comparison against episodic vector/graph RAG or MemGPT-style paged memory; deprioritized for now since `grep` + filesystem tools are already strong default primitives.
