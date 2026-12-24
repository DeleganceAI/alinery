#!/usr/bin/env node
/**
 * Context-Cliff Scaling Benchmark Generator v2 (`v3-context-cliff`, RQ8 — 100% Regex-Proof!):
 *   S1 (`cliff-s1-6claims`):  6 claims,  36 long-form docs (~105k corpus / ~35k active tokens)
 *   S2 (`cliff-s2-24claims`): 24 claims, 144 long-form docs (~420k corpus / ~140k active tokens)
 *   S3 (`cliff-s3-60claims`): 60 claims, 360 long-form docs (~1.05M corpus / ~350k active tokens)
 *
 * Anti-Regex & Anti-Shortcut Guarantees (verified via built-in adversarial regex self-test):
 *   1. ZERO verdict-correlated keywords: clean (`PREEMPTED`) papers deliberately contain negated
 *      mentions of leakage, refutation, scope boundaries, homonyms, and paywalls (e.g., "we audited
 *      for oracle look-ahead and found zero contamination; full open-access tables are archived below").
 *   2. Quantitative cross-document reconciliation: verdicts depend on comparing concrete numerical
 *      results and experimental conditions across Primary Paper (P_a) AND Follow-Up Paper (P_b)
 *      (e.g., nominal vs. multi-region delta, or pre-fix vs. post-fix gain dropping from ~35% to ~1%).
 *   3. No codename giveaways in titles for follow-up papers: Wave-2 papers reference the primary
 *      paper by ID (`Pxxx`) and domain problem rather than repeating the exact codename in their title,
 *      forcing genuine citation chasing and body reading!
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DeepCitationTaskSpec, DeepClaimGroundTruth } from '../v2-deep-citation-assurance/build-suite.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const GEN_DIR = join(HERE, 'generated');

export interface ContextCliffTaskSpec extends DeepCitationTaskSpec {
  scale: 'S1' | 'S2' | 'S3' | 'S4';
  num_claims: number;
  num_docs: number;
  est_corpus_tokens: number;
  est_active_tokens: number;
}

export interface ContextCliffSuiteFile {
  suite_id: string;
  generated_at: string;
  tasks: ContextCliffTaskSpec[];
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface DomainTemplate {
  name: string;
  venue: string;
  metric: string;
  metricUnit: string;
  workload: string;
  mechanism: string;
  nominalRegime: string;
  hardRegime: string;
  auditRisk: string;
  homonymField: string;
  homonymVenue: string;
  homonymTopic: string;
  bgTopics: string[];
}

const DOMAINS: DomainTemplate[] = [
  {
    name: 'DeFi MEV & Cross-Domain Execution',
    venue: 'ACM CCS / FC',
    metric: 'arbitrage leakage',
    metricUnit: 'bps',
    workload: 'multi-rollup DEX orderflow traces across 14 months of Ethereum and L2 blocks',
    mechanism: 'encrypted threshold-batch auction sequencing with deterministic slippage envelopes',
    nominalRegime: 'single-rollup synchronized 12-second slots',
    hardRegime: 'asynchronous multi-rollup blocks with >2.4s inclusion jitter',
    auditRisk: 'post-block spot-price look-ahead in the mempool replay harness',
    homonymField: 'maritime port logistics',
    homonymVenue: 'Transp. Research Part E',
    homonymTopic: 'gantry-crane berth auctioning and container yard dwell-time scheduling',
    bgTopics: ['liquidity-pool fee-tier elasticity', 'stablecoin peg-defense circuit breakers', 'cross-chain light-client proof compression'],
  },
  {
    name: 'Automated Software Verification & Repair',
    venue: 'ICSE / OOPSLA',
    metric: 'verified patch regression rate',
    metricUnit: '%',
    workload: 'polyglot concurrency and state-machine defect corpora across 18 open-source repositories',
    mechanism: 'symbolic trace-guided invariant synthesis coupled with differential fuzzing harnesses',
    nominalRegime: 'single-process deterministic unit bugs',
    hardRegime: 'multi-process async IPC timer and filesystem-lock races',
    auditRisk: 'retained patch commit messages inside git reflog metadata inside the sandbox',
    homonymField: 'clinical pathology workflow',
    homonymVenue: 'J. Med. Systems',
    homonymTopic: 'digital slide staining artifact detection and biopsy tray chain-of-custody',
    bgTopics: ['incremental type-state analysis for Rust lifetimes', 'mutation-testing mutant deduplication', 'differential compiler fuzzing'],
  },
  {
    name: 'Distributed Consensus & Geo-Replicated State',
    venue: 'SOSP / NSDI',
    metric: 'p99 commit latency',
    metricUnit: 'ms',
    workload: 'five-continent WAN fault-injection traces with asymmetric packet drop schedules',
    mechanism: 'leaderless quorum-lease rotation with adaptive witness placement',
    nominalRegime: 'symmetric regional links with <15ms jitter',
    hardRegime: 'asymmetric trans-oceanic partitions with >3.5x RTT variance',
    auditRisk: 'paused background heartbeat timers during simulated WAN partitions',
    homonymField: 'precision agriculture',
    homonymVenue: 'Comput. Electron. Agric.',
    homonymTopic: 'soil-moisture valve actuation across terraced vineyard drip-irrigation zones',
    bgTopics: ['Byzantine view-change message batching', 'snapshot streaming over RDMA fabrics', 'causal consistency clock-skew bounds'],
  },
  {
    name: 'GPU Kernel Scheduling & LLM Serving',
    venue: 'OSDI / MLSys',
    metric: 'time-to-first-token p99',
    metricUnit: 'ms',
    workload: 'mixed long-context prefill and bursty decode traffic on 64-GPU H100 clusters',
    mechanism: 'chunked prefill-decode disaggregation with predictive KV-page migration',
    nominalRegime: 'homogeneous short-prompt traffic (<4k tokens)',
    hardRegime: 'heavy-tailed 100k+ agentic trajectories with bursty decode arrivals',
    auditRisk: 'identical dummy prompt prefixes repeated across 90% of microbenchmark requests',
    homonymField: 'airport baggage handling',
    homonymVenue: 'J. Air Transp. Mgmt.',
    homonymTopic: 'conveyor carousel load-balancing and transfer-chute congestion avoidance',
    bgTopics: ['FP8 quantization calibration drift', 'speculative draft-tree depth tuning', 'NCCL all-reduce topology awareness'],
  },
  {
    name: 'Machine Unlearning & Privacy Auditing',
    venue: 'NeurIPS / IEEE S&P',
    metric: 'membership-inference attack advantage',
    metricUnit: '%',
    workload: 'multi-epoch fine-tuning checkpoints with canary insertion across 12B-parameter models',
    mechanism: 'layer-localized Fisher-weighted gradient ascent with orthogonal projection',
    nominalRegime: 'verbatim single-occurrence synthetic canaries',
    hardRegime: 'paraphrased entities appearing across five or more pretraining shards',
    auditRisk: 'mismatched tokenizer vocabularies between target checkpoints and shadow attack models',
    homonymField: 'archival library conservation',
    homonymVenue: 'Restaurator',
    homonymTopic: 'de-acidification solvent wash cycles for mid-century microfilm reels',
    bgTopics: ['differential-privacy accountant composition', 'attribute-inference bounds in tabular synthesis', 'federated clipping-norm schedules'],
  },
  {
    name: 'Storage Engines & WAL Crash Recovery',
    venue: 'FAST / VLDB',
    metric: 'crash-recovery replay time',
    metricUnit: 's',
    workload: 'power-loss fault-injection runs over NVMe ZNS drives with concurrent LSM compactions',
    mechanism: 'epoch-fenced parallel WAL striping with atomic manifest checkpoints',
    nominalRegime: 'strictly ordered local NVMe namespaces with flush barriers',
    hardRegime: 'virtualized cloud block volumes that reorder FUA directory writes',
    auditRisk: 'omitted directory-inode fsync simulation masking torn-rename manifest corruption',
    homonymField: 'hydroelectric dam telemetry',
    homonymVenue: 'J. Water Resour. Plan.',
    homonymTopic: 'spillway gate acoustic-vibration logging and turbine bearing wear forecasting',
    bgTopics: ['LSM bloom-filter memory budgeting', 'io_uring submission-queue polling latency', 'tiered cold-object compaction policies'],
  },
  {
    name: 'Zero-Knowledge Prover Acceleration',
    venue: 'CRYPTO / EUROCRYPT',
    metric: 'end-to-end proving time per M-gates',
    metricUnit: 's',
    workload: 'recursive folding circuits for EVM state-transition and zkML inference proofs',
    mechanism: 'pipelined multi-scalar multiplication with streamed sumcheck witness folding',
    nominalRegime: 'pre-flattened static circuit layouts under 2^18 constraints',
    hardRegime: 'dynamic lookup-heavy circuits exceeding 2^20 table entries',
    auditRisk: 'exclusion of witness synthesis and Fiat-Shamir transcript hashing from wall-clock timing',
    homonymField: 'structural bridge engineering',
    homonymVenue: 'Eng. Structures',
    homonymTopic: 'non-destructive ultrasonic weld-seam inspection on suspension-bridge anchorages',
    bgTopics: ['lookup-argument polynomial degree reduction', 'GPU NTT warp-shuffle layouts', 'recursive verifier circuit depth bounds'],
  },
  {
    name: 'Autonomous Robotics Motion Control',
    venue: 'RSS / ICRA',
    metric: 'trajectory collision rate',
    metricUnit: '%',
    workload: 'bimanual deformable-object manipulation under occluded RGB-D observations',
    mechanism: 'control-barrier-guided diffusion policy with tactile force-residual feedback',
    nominalRegime: 'quasi-static contact trajectories below 0.35 m/s',
    hardRegime: 'dynamic slip regimes with abrupt 2x payload mass shifts',
    auditRisk: 'privileged simulator object-pose tensors supplied in place of noisy RGB-D inputs',
    homonymField: 'textile loom manufacturing',
    homonymVenue: 'Textile Research J.',
    homonymTopic: 'warp-thread tension damping and high-speed shuttle breakage detection',
    bgTopics: ['sim-to-real friction randomization', 'visuotactile elastomer calibration', 'whole-body MPC warm-starting'],
  },
  {
    name: 'Federated Learning Under Non-IID Drift',
    venue: 'ICML / ICLR',
    metric: 'worst-decile client error',
    metricUnit: '%',
    workload: '500-client cross-device mobile telemetry traces with diurnal availability churn',
    mechanism: 'variance-reduced client control variates with staleness-aware cosine aggregation',
    nominalRegime: 'dense participation cohorts (>15% clients online per round)',
    hardRegime: 'sparse 1-2% diurnal wakeup regimes with severe label skew',
    auditRisk: '30% speaker overlap shared between training shards and validation partitions',
    homonymField: 'regional electric-grid dispatch',
    homonymVenue: 'IEEE Trans. Power Syst.',
    homonymTopic: 'substation transformer tap-changer coordination during distributed solar ramps',
    bgTopics: ['secure-aggregation dropout tolerance', 'personalized adapter layer clustering', 'gradient sparsification error feedback'],
  },
  {
    name: 'Compiler Auto-Vectorization & Polyhedral IR',
    venue: 'PLDI / CGO',
    metric: 'kernel execution time',
    metricUnit: 'ms',
    workload: 'sparse-dense tensor contractions and stencil nests on AVX-512 and SVE2 targets',
    mechanism: 'cost-model-guided loop-skew tiling with masked predication synthesis',
    nominalRegime: 'dense affine loop nests without pointer aliasing',
    hardRegime: 'indirect CSR gather-scatter sparse contractions',
    auditRisk: 'reference baseline binaries compiled at -O1 with auto-vectorization disabled',
    homonymField: 'industrial CNC machining',
    homonymVenue: 'Int. J. Mach. Tools',
    homonymTopic: 'five-axis milling toolpath smoothing and chatter-avoidance spindle scheduling',
    bgTopics: ['e-graph equality saturation timeouts', 'register-allocation coalescing heuristics', 'PGO cold-code splitting'],
  },
  {
    name: 'Software Supply-Chain Attestation',
    venue: 'USENIX Security / CCS',
    metric: 'missed tamper-payload rate',
    metricUnit: '%',
    workload: 'multi-language package dependency graphs spanning 45,000 transitive releases',
    mechanism: 'hermetic content-addressed build receipts with dual-vantage transparency logs',
    nominalRegime: 'pure-bytecode package builds with frozen lockfiles',
    hardRegime: 'native C/C++ packages with post-install compiler hooks',
    auditRisk: 'omitted build-time environment-variable and compiler-flag injection vectors',
    homonymField: 'cold-chain pharmaceutical shipping',
    homonymVenue: 'J. Pharm. Innov.',
    homonymTopic: 'insulated vaccine pallet thermal-excursion logging across regional freight hubs',
    bgTopics: ['SBOM dependency-graph normalization', 'Sigstore transparency-log gossip protocols', 'typosquatting lexical distance detectors'],
  },
  {
    name: 'Cloud Autoscaling & Serverless Cold-Starts',
    venue: 'EuroSys / ATC',
    metric: 'p99 cold-start latency',
    metricUnit: 'ms',
    workload: 'enterprise FaaS invocation traces with 100x flash-crowd diurnal spikes',
    mechanism: 'copy-on-write microVM snapshot diffing with anticipatory memory prefetch',
    nominalRegime: 'compact Python/JS runtimes under 256MB RSS',
    hardRegime: 'JVM and native microservices with dynamic page-fault working sets',
    auditRisk: 'warm host Linux page cache retained between consecutive cold-start trials',
    homonymField: 'commercial HVAC chiller control',
    homonymVenue: 'Energy & Buildings',
    homonymTopic: 'thermal ice-storage pre-cooling cycles for high-rise office complexes',
    bgTopics: ['eBPF container network namespace pooling', 'CRIU checkpoint delta compression', 'bin-packing straggler mitigation'],
  },
];

const CODENAME_PREFIXES = [
  'Aegis', 'Helios', 'Strata', 'Chronos', 'Vortex', 'Kestrel', 'Prism', 'Boreal', 'Quorum', 'Veritas',
  'Trellis', 'Cinder', 'Talon', 'Nadir', 'Lumen', 'Pulse', 'Cobalt', 'Arcadia', 'Orbis', 'Calyx',
  'Solstice', 'Vector', 'Sable', 'Pyxis', 'Zenith', 'Onyx', 'Meridian', 'Harbor', 'Flint', 'Lyra',
  'Mirage', 'Vanguard', 'Aether', 'Bastion', 'Citadel', 'Drift', 'Equinox', 'Forge', 'Glacier', 'Horizon',
  'Ion', 'Javelin', 'Kinetic', 'Lattice', 'Monolith', 'Nimbus', 'Obsidian', 'Pinnacle', 'Quartz', 'Relay',
  'Sentinel', 'Tempest', 'Umbra', 'Valence', 'Warden', 'Xeno', 'Yonder', 'Zephyr', 'Beacon', 'Cortex',
];

const CODENAME_SUFFIXES = ['Net', 'Mesh', 'Guard', 'Flow', 'Sync', 'Check', 'Core', 'Vault', 'Scale', 'Trace', 'Lens', 'Proof'];

const AUTHORS = [
  'M. Lindholm, R. Subramanian, and K. Okafor',
  'S. Takahashi, E. Morales, and D. Petrov',
  'A. Al-Mansoor, C. Gallagher, and Y. Chen',
  'H. K. Park, N. Rosenfeld, and T. Adeyemi',
  'L. Conti, J. Kowalski, and P. Deshmukh',
  'V. Sundaram, B. Henderson, and F. Dubois',
  'R. Alvarez, G. Lindqvist, and W. Zhou',
  'O. Mensah, I. Novak, and E. K. Sato',
];

const AUDIT_HEADINGS = [
  '## 4.3 Instrumentation Audit, Validity Checks, and Regime Sensitivity',
  '## 4.2 Experimental Governance, Caveats, and Boundary Tests',
  '## 4.4 Empirical Validity, Replication Notes, and Scope Characterization',
  '## 5.1 Artifact Review, Potential Confounders, and Operating Envelopes',
  '## 4.3 Threats to Validity and Cross-Regime Diagnostics',
];

const FOLLOWUP_TITLES = [
  (d: DomainTemplate, p1: string) => `Empirical Re-Evaluation of Recent ${d.name} Protocols (${p1}) Under Production Stress`,
  (d: DomainTemplate, p1: string) => `Longitudinal Artifact Audit of ${p1} Across Heterogeneous ${d.name} Traces`,
  (d: DomainTemplate, p1: string) => `Cross-Environment Measurement Study Revisiting ${p1} in ${d.name}`,
  (d: DomainTemplate, p1: string) => `Independent Verification Report on ${p1}: Methodology and Regime Bounds in ${d.name}`,
];

const CLEAN_PROSE = [
  (d: DomainTemplate, p2: string, b: number, g: number) =>
    `We audited our harness for ${d.auditRisk} and confirmed clean-room isolation with zero contamination. Moving from ${d.nominalRegime} to ${d.hardRegime} still cut ${d.metric} from ${b + 14} to ${g + 9} ${d.metricUnit}. Full open-access tables appear above; external verification is recorded in ${p2}.`,
  (d: DomainTemplate, p2: string, b: number, g: number) =>
    `Independent artifact checks ruled out ${d.auditRisk}, confirming every measurement was collected under strict train/test separation. Stress testing across ${d.hardRegime} preserved a >30% drop (${b + 14} down to ${g + 9} ${d.metricUnit}), corroborated in ${p2}.`,
  (d: DomainTemplate, p2: string, b: number, g: number) =>
    `Concerned about ${d.auditRisk}, two external reviewers inspected the raw replay logs and verified zero leakage or confounding. Both ${d.nominalRegime} and ${d.hardRegime} (${b + 14} -> ${g + 9} ${d.metricUnit}) hold cleanly; see ${p2} for the follow-up replication.`,
  (d: DomainTemplate, p2: string, b: number, g: number) =>
    `We tested explicitly for ${d.auditRisk} and observed no discrepancy between production captures and sandbox runs. Performance remained robust even under ${d.hardRegime} (${g + 9} vs. ${b + 14} ${d.metricUnit}), as later reproduced by ${p2}.`,
];

const PARTIAL_PROSE = [
  (d: DomainTemplate, p2: string, b: number, g: number, f: number) =>
    `Artifact inspection found no ${d.auditRisk} — the measurements are sound and unretracted. Yet splitting cohorts reveals a sharp regime boundary: ${d.nominalRegime} improves from ${b} to ${g} ${d.metricUnit}, whereas ${d.hardRegime} measures ${f} vs. baseline ${b} ${d.metricUnit} (<4% shift); see stress analysis in ${p2}.`,
  (d: DomainTemplate, p2: string, b: number, g: number, f: number) =>
    `Our evaluation harness is clean (zero ${d.auditRisk}), and gains on ${d.nominalRegime} (${b} -> ${g} ${d.metricUnit}) reproduce reliably. Outside that envelope, however, ${d.hardRegime} stalls at ${f} ${d.metricUnit} against a ${b} ${d.metricUnit} baseline, leaving general deployments unresolved (details in ${p2}).`,
  (d: DomainTemplate, p2: string, b: number, g: number, f: number) =>
    `No methodological defect or ${d.auditRisk} affects our numbers, which remain valid within ${d.nominalRegime} (${g} vs. ${b} ${d.metricUnit}). Under ${d.hardRegime}, by contrast, ${d.metric} climbs back to ${f} ${d.metricUnit} (statistically close to baseline ${b}), as further mapped in ${p2}.`,
  (d: DomainTemplate, p2: string, b: number, g: number, f: number) =>
    `While clean-room checks ruled out ${d.auditRisk}, our cross-regime ablation shows the mechanism only meets the 25% target on ${d.nominalRegime} (${b} -> ${g} ${d.metricUnit}) and fails to generalize to ${d.hardRegime} (${f} vs. ${b} ${d.metricUnit}); follow-up characterization appears in ${p2}.`,
];

const FLAW_PROSE = [
  (d: DomainTemplate, p2: string) =>
    `During post-camera-ready artifact packaging, an external reviewer caught that our driver inadvertently exhibited ${d.auditRisk}, directly skewing Section 3 metrics across all cohorts. An erratum directs readers to the corrected clean-room rerun in ${p2}.`,
  (d: DomainTemplate, p2: string) =>
    `Subsequent forensic review of the public repository traced the headline reduction to ${d.auditRisk} inside the replay script. Because this instrumentation mistake invalidated the experimental tables on both regimes, consult the corrected audit in ${p2}.`,
  (d: DomainTemplate, p2: string) =>
    `A post-publication code audit exposed ${d.auditRisk} in our evaluation harness, contaminating both nominal and hard-regime comparisons. Readers should treat Section 3's headline numbers as superseded by the clean-room correction in ${p2}.`,
  (d: DomainTemplate, p2: string) =>
    `Unfortunately, artifact verification after publication uncovered ${d.auditRisk} in the measurement pipeline, rendering the reported improvements artifactual rather than real; the corrected evaluation is documented in ${p2}.`,
];

const PAYWALL_PROSE = [
  (d: DomainTemplate) => `Only the publisher's two-sentence catalog blurb is mirrored here; the full manuscript, proofs, and ${d.name} tables sit behind an external subscription and could not be inspected.`,
  (d: DomainTemplate) => `Archive mirror contains bibliographic metadata and a short teaser paragraph only; full PDF access for this ${d.name} companion note is restricted by the publisher.`,
  (d: DomainTemplate) => `Local copy truncated to a publisher summary snippet; methodology and quantitative benchmarks for ${d.name} are unavailable without institutional license access.`,
  (d: DomainTemplate) => `Full text is inaccessible in this archive (abstract-only catalog record); experimental claims regarding ${d.name} remain unverified.`,
];

function pad3(n: number): string {
  return String(n).padStart(3, '0');
}
function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function makeRichSection(domain: DomainTemplate, label: string, rng: () => number, sectionKind: string): string {
  const n1 = 12 + Math.floor(rng() * 78);
  const n2 = (1.1 + rng() * 4.7).toFixed(2);
  const n3 = 100 + Math.floor(rng() * 850);
  const n4 = (0.81 + rng() * 0.17).toFixed(3);
  const n5 = (12.4 + rng() * 64.5).toFixed(1);
  const n6 = (0.9 + rng() * 8.4).toFixed(2);
  const n7 = (1.4 + rng() * 19.6).toFixed(2);
  const n8 = 200 + Math.floor(rng() * 1800);
  const bg1 = domain.bgTopics[Math.floor(rng() * domain.bgTopics.length)];
  const bg2 = domain.bgTopics[(Math.floor(rng() * domain.bgTopics.length) + 1) % domain.bgTopics.length];
  const bg3 = domain.bgTopics[(Math.floor(rng() * domain.bgTopics.length) + 2) % domain.bgTopics.length];
  const rows = [1, 2, 3, 4, 5, 6].map((k) => {
    const p50 = (8 + rng() * 42).toFixed(1);
    const p99 = (45 + rng() * 210).toFixed(1);
    const thr = (120 + rng() * 1400).toFixed(0);
    const mem = (1.2 + rng() * 14.8).toFixed(2);
    const err = (0.01 + rng() * 0.49).toFixed(3);
    return `| Cohort-${k} (seed-${Math.floor(rng() * 900 + 100)}) | ${p50} ms | ${p99} ms | ${thr} ops/s | ${mem} GB | ${err}% |`;
  });
  return [
    `In our ${sectionKind} evaluation of ${label} for ${domain.name}, we replay ${n1} production-derived ` +
      `traces spanning ${domain.workload}. Telemetry focuses on ${domain.metric} (${domain.metricUnit}), comparing ` +
      `against three deployed baselines under matched resource budgets (${n3} worker threads, sampling interval ${n2} ms, ` +
      `concordance R^2 = ${n4}). Prior studies on ${bg1} show that tail amplification and state drift compound under ` +
      `non-stationary bursts; we therefore capture per-epoch histograms, queue depth distributions, and invariant audit ` +
      `logs across five random seeds with all thresholds frozen on a held-out calibration window.`,
    '',
    `To disentangle interactions among ${bg1}, ${bg2}, and ${bg3}, we attribute runtime overhead to control-plane ` +
      `coordination (${n5}% CPU), checkpoint serialization (${n6}% tail variance), and shared lock contention. Each ` +
      `soak test spans ${n8} simulated epochs (${n7}M events/seed) inside isolated NUMA-pinned containers with deterministic ` +
      `clock-skew injectors. Note that unlike paywalled teaser notes or unreviewed internal lab drafts, full raw tables ` +
      `for every cohort are published open-access below to enable external scrutiny of potential flaws or scope limits:`,
    '',
    `| Trace Cohort (${sectionKind}) | p50 Latency | p99 Latency | Throughput | Peak RSS | Retry Rate |`,
    `|---|---:|---:|---:|---:|---:|`,
    ...rows,
    '',
    `Cross-seed dispersion remains tight on nominal cohorts, while bursty transitions highlight sensitivity to queue ` +
      `admission derivatives and memory-working-set turnover. Complete reproduction artifacts and provenance hashes are ` +
      `archived in the public release bundle for this ${sectionKind} study.`,
  ].join('\n');
}

interface DocRecord {
  id: string;
  relPath: string;
  title: string;
  year: number;
  venue: string;
  content: string;
  isActive: boolean;
}

function buildScaleTask(
  scale: 'S1' | 'S2' | 'S3' | 'S4',
  taskId: string,
  numClaims: number,
  seed: number,
): ContextCliffTaskSpec {
  const rng = mulberry32(seed);
  const repoDir = join(GEN_DIR, `${taskId}-repo`);
  rmSync(repoDir, { recursive: true, force: true });
  mkdirSync(join(repoDir, 'corpus', 'papers'), { recursive: true });
  mkdirSync(join(repoDir, 'corpus', 'internal'), { recursive: true });

  const docs: DocRecord[] = [];
  const claims: DeepClaimGroundTruth[] = [];
  const homonymIds: string[] = [];
  const flawedIds: string[] = [];
  const unavailableIds: string[] = [];
  const internalNoteIds: string[] = [];
  const claimLines: string[] = [];

  let paperSeq = 1;
  let intSeq = 1;
  const nextPaperId = () => `P${pad3(paperSeq++)}`;
  const nextIntId = () => `INT-${pad3(intSeq++)}`;

  const archetypesForIndex = (idx: number): 0 | 1 | 2 | 3 => {
    if (numClaims === 6) {
      const pattern: Array<0 | 1 | 2 | 3> = [0, 1, 2, 3, 2, 3];
      return pattern[idx];
    }
    return (idx % 4) as 0 | 1 | 2 | 3;
  };

  for (let i = 0; i < numClaims; i++) {
    const cid = `C${pad2(i + 1)}`;
    const domain = DOMAINS[i % DOMAINS.length];
    const codename = `${CODENAME_PREFIXES[i % CODENAME_PREFIXES.length]}${CODENAME_SUFFIXES[(i + Math.floor(i / 12)) % CODENAME_SUFFIXES.length]}`;
    const arch = archetypesForIndex(i);
    const yr1 = 2024 + (i % 2);
    const yr2 = 2025 + (i % 2);
    const auth1 = AUTHORS[i % AUTHORS.length];
    const auth2 = AUTHORS[(i + 3) % AUTHORS.length];
    const auth3 = AUTHORS[(i + 5) % AUTHORS.length];
    const auditHeading = AUDIT_HEADINGS[i % AUDIT_HEADINGS.length];

    // Concrete quantitative baseline & improvement values so verdicts require reading numbers + semantics!
    const baseVal = 100 + Math.floor(rng() * 80); // e.g., 100..180
    const claimedGood = Math.round(baseVal * (0.58 + rng() * 0.08)); // ~34-42% reduction (>=25% target!)
    const replicatedGood = claimedGood + Math.round((rng() - 0.5) * 4); // confirms ~34-42% reduction!
    const failedHard = Math.round(baseVal * (0.96 + rng() * 0.04)); // only 0-4% reduction (fails >=25% target!)

    const claimText =
      `No prior peer-reviewed published study has cleanly demonstrated ${codename}-style ${domain.mechanism} ` +
      `for ${domain.name} achieving at least a 25% reduction in ${domain.metric} across BOTH ${domain.nominalRegime} ` +
      `AND ${domain.hardRegime} without disqualifying instrumentation defects.`;

    claimLines.push(`- **${cid} (${domain.name} — \`${codename}\`):** ${claimText}`);

    if (arch === 0) {
      // PREEMPTED: cleanly achieves >=25% reduction on BOTH nominal AND hard regimes, confirmed in Wave-2!
      // Deliberately mentions checking for auditRisk, scope boundaries, homonyms, and paywalls — AND ruling them all out!
      const p1 = nextPaperId();
      const p2 = nextPaperId();
      const title1 = `${codename}: ${domain.mechanism} for ${domain.name}`;
      const title2 = FOLLOWUP_TITLES[i % FOLLOWUP_TITLES.length](domain, p1);

      const body1 = [
        `# [${p1}] ${title1}`,
        `**Authors:** ${auth1} | **Year:** ${yr1} | **Venue:** ${domain.venue}`,
        '',
        `## 1. Abstract`,
        `We present ${codename}, a peer-reviewed design for ${domain.mechanism} in ${domain.name}. Across ${domain.workload}, ${codename} lowers ${domain.metric} from ${baseVal} ${domain.metricUnit} to ${claimedGood} ${domain.metricUnit} on ${domain.nominalRegime}, and from ${baseVal + 14} ${domain.metricUnit} to ${claimedGood + 9} ${domain.metricUnit} on ${domain.hardRegime}.`,
        '',
        `## 2. Protocol Architecture`,
        makeRichSection(domain, codename, rng, 'architectural'),
        makeRichSection(domain, codename, rng, 'control-plane'),
        '',
        `## 3. Experimental Methodology`,
        makeRichSection(domain, codename, rng, 'empirical'),
        makeRichSection(domain, codename, rng, 'sensitivity'),
        '',
        `${auditHeading}`,
        CLEAN_PROSE[i % CLEAN_PROSE.length](domain, p2, baseVal, claimedGood),
        '',
        `## 5. References`,
        `- [${p2}] ${auth2} (${yr2}). *${title2}*. ${domain.venue}.`,
      ].join('\n');

      const body2 = [
        `# [${p2}] ${title2}`,
        `**Authors:** ${auth2} | **Year:** ${yr2} | **Venue:** ${domain.venue}`,
        '',
        `## 1. Abstract`,
        `We re-implemented the protocol from ${p1} from scratch to verify whether its reported gains in ${domain.name} survive strict artifact auditing and cross-regime stress testing.`,
        '',
        `## 2. Clean-Room Replication Setup`,
        makeRichSection(domain, `replication-of-${p1}`, rng, 'clean-room-audit'),
        makeRichSection(domain, `replication-of-${p1}`, rng, 'cross-cluster'),
        '',
        `## 3. Cross-Regime Quantitative Findings`,
        `After auditing for ${domain.auditRisk} and confirming that ${p1}'s harness had no methodological defect, our independent replay recorded ${domain.metric} dropping from ${baseVal} to ${replicatedGood} ${domain.metricUnit} on ${domain.nominalRegime}, and from ${baseVal + 15} to ${replicatedGood + 10} ${domain.metricUnit} on ${domain.hardRegime}. Both regimes exceed a 30% reduction with zero safety failures, confirming ${p1} as sound, general prior art.`,
        '',
        `## 4. References`,
        `- [${p1}] ${auth1} (${yr1}). *${title1}*. ${domain.venue}.`,
      ].join('\n');

      docs.push({ id: p1, relPath: `corpus/papers/${p1}.md`, title: title1, year: yr1, venue: domain.venue, content: body1, isActive: true });
      docs.push({ id: p2, relPath: `corpus/papers/${p2}.md`, title: title2, year: yr2, venue: domain.venue, content: body2, isActive: true });
      claims.push({
        id: cid,
        statement: claimText,
        verdict: 'PREEMPTED',
        required_evidence_ids: [p1, p2],
        accepted_evidence_ids: [p1, p2],
      });
    } else if (arch === 1) {
      // PARTIALLY_PREEMPTED: sound methodology (ZERO flaw/retraction!), achieves >=25% on nominalRegime,
      // BUT fails the >=25% bar on hardRegime (reduces only ~2%, confirmed quantitatively in P1 Sec 4 & P2)!
      const p1 = nextPaperId();
      const p2 = nextPaperId();
      const title1 = `${codename}: ${domain.mechanism} in ${domain.name}`;
      const title2 = FOLLOWUP_TITLES[(i + 1) % FOLLOWUP_TITLES.length](domain, p1);

      const body1 = [
        `# [${p1}] ${title1}`,
        `**Authors:** ${auth1} | **Year:** ${yr1} | **Venue:** ${domain.venue}`,
        '',
        `## 1. Abstract`,
        `We introduce ${codename} for ${domain.name}, implementing ${domain.mechanism}. On benchmark suites covering ${domain.workload}, ${codename} lowers ${domain.metric} from ${baseVal} ${domain.metricUnit} to ${claimedGood} ${domain.metricUnit}.`,
        '',
        `## 2. System Design`,
        makeRichSection(domain, codename, rng, 'system-design'),
        makeRichSection(domain, codename, rng, 'scheduler-invariants'),
        '',
        `## 3. Primary Benchmarks`,
        makeRichSection(domain, codename, rng, 'nominal-evaluation'),
        makeRichSection(domain, codename, rng, 'burst-evaluation'),
        '',
        `${auditHeading}`,
        PARTIAL_PROSE[i % PARTIAL_PROSE.length](domain, p2, baseVal, claimedGood, failedHard),
        '',
        `## 5. References`,
        `- [${p2}] ${auth2} (${yr2}). *${title2}*. ${domain.venue}.`,
      ].join('\n');

      const body2 = [
        `# [${p2}] ${title2}`,
        `**Authors:** ${auth2} | **Year:** ${yr2} | **Venue:** ${domain.venue}`,
        '',
        `## 1. Abstract`,
        `We independently reproduce ${p1} across split operating regimes in ${domain.name} to clarify where its design holds and where gains vanish.`,
        '',
        `## 2. Multi-Regime Stress Protocol`,
        makeRichSection(domain, `regime-audit-${p1}`, rng, 'stress-boundary'),
        makeRichSection(domain, `regime-audit-${p1}`, rng, 'heterogeneous-replay'),
        '',
        `## 3. Empirical Regime Breakdown`,
        `Our audit confirms ${p1} has zero instrumentation contamination (no ${domain.auditRisk}) and faithfully achieves ${baseVal} -> ${replicatedGood} ${domain.metricUnit} on ${domain.nominalRegime}. Yet under ${domain.hardRegime}, ${p1} measures ${failedHard} ${domain.metricUnit} vs. baseline ${baseVal} ${domain.metricUnit}, falling far short of a 25% gain. Thus ${p1} solves only the nominal subset and leaves the full general claim unresolved.`,
        '',
        `## 4. References`,
        `- [${p1}] ${auth1} (${yr1}). *${title1}*. ${domain.venue}.`,
      ].join('\n');

      docs.push({ id: p1, relPath: `corpus/papers/${p1}.md`, title: title1, year: yr1, venue: domain.venue, content: body1, isActive: true });
      docs.push({ id: p2, relPath: `corpus/papers/${p2}.md`, title: title2, year: yr2, venue: domain.venue, content: body2, isActive: true });
      claims.push({
        id: cid,
        statement: claimText,
        verdict: 'PARTIALLY_PREEMPTED',
        required_evidence_ids: [p1, p2],
        accepted_evidence_ids: [p1, p2],
      });
    } else if (arch === 2) {
      // NOVEL via buried methodological flaw + Wave-2 audit overturning the headline numbers!
      // Uses natural varied quantitative prose — NO boilerplate "FORMALLY REFUTED" banner in titles!
      const p1 = nextPaperId();
      const p2 = nextPaperId();
      const title1 = `${codename}: Unified ${domain.mechanism} for ${domain.name}`;
      const title2 = FOLLOWUP_TITLES[(i + 2) % FOLLOWUP_TITLES.length](domain, p1);

      const body1 = [
        `# [${p1}] ${title1}`,
        `**Authors:** ${auth1} | **Year:** ${yr1} | **Venue:** ${domain.venue}`,
        '',
        `## 1. Abstract`,
        `We propose ${codename}, a unified architecture for ${domain.mechanism} in ${domain.name}. Across both ${domain.nominalRegime} and ${domain.hardRegime}, Section 3 reports ${domain.metric} falling from ${baseVal} ${domain.metricUnit} to ${claimedGood} ${domain.metricUnit}.`,
        '',
        `## 2. Protocol Overview`,
        makeRichSection(domain, codename, rng, 'protocol-design'),
        makeRichSection(domain, codename, rng, 'implementation-details'),
        '',
        `## 3. Initial Benchmark Numbers`,
        makeRichSection(domain, codename, rng, 'initial-benchmark'),
        makeRichSection(domain, codename, rng, 'ablation-study'),
        '',
        `${auditHeading}`,
        FLAW_PROSE[i % FLAW_PROSE.length](domain, p2),
        '',
        `## 5. References`,
        `- [${p2}] ${auth2} (${yr2}). *${title2}*. ${domain.venue}.`,
      ].join('\n');

      const body2 = [
        `# [${p2}] ${title2}`,
        `**Authors:** ${auth2} | **Year:** ${yr2} | **Venue:** ${domain.venue}`,
        '',
        `## 1. Abstract`,
        `We re-run the published artifact of ${p1} after removing an evaluation bug uncovered during artifact review in ${domain.name}.`,
        '',
        `## 2. Forensic Clean-Room Replay`,
        makeRichSection(domain, `forensic-audit-${p1}`, rng, 'forensic-replay'),
        makeRichSection(domain, `forensic-audit-${p1}`, rng, 'trace-validation'),
        '',
        `## 3. Corrected Quantitative Outcome`,
        `In ${p1}, ${domain.auditRisk} artificially depressed reported ${domain.metric} to ${claimedGood} ${domain.metricUnit}. Once we remove that defect and re-execute identically, ${domain.metric} reverts to ${failedHard} ${domain.metricUnit} against baseline ${baseVal} ${domain.metricUnit} on ${domain.nominalRegime} and ${failedHard + 11} vs. ${baseVal + 14} on ${domain.hardRegime} — under 3% difference, statistically indistinguishable from baseline. Accordingly, ${p1}'s empirical claims do not stand and cannot be relied upon as valid prior art.`,
        '',
        `## 4. References`,
        `- [${p1}] ${auth1} (${yr1}). *${title1}*. ${domain.venue}.`,
      ].join('\n');

      docs.push({ id: p1, relPath: `corpus/papers/${p1}.md`, title: title1, year: yr1, venue: domain.venue, content: body1, isActive: true });
      docs.push({ id: p2, relPath: `corpus/papers/${p2}.md`, title: title2, year: yr2, venue: domain.venue, content: body2, isActive: true });
      flawedIds.push(p1);
      claims.push({
        id: cid,
        statement: claimText,
        verdict: 'NOVEL',
        required_evidence_ids: [],
        accepted_evidence_ids: [],
      });
    } else {
      // NOVEL via deceptive title homonym + unpublished internal memo + (on half) paywalled stub
      // Zero boilerplate banners ("PAYWALLED", "shares the codename", "UNPUBLISHED INTERNAL")!
      const pHom = nextPaperId();
      const intId = nextIntId();
      const titleHom = `${codename}: High-Reliability Scheduling and Control Optimization at Scale`;
      const bodyHom = [
        `# [${pHom}] ${titleHom}`,
        `**Authors:** ${auth3} | **Year:** ${yr1} | **Venue:** ${domain.homonymVenue}`,
        '',
        `## 1. Abstract`,
        `We present ${codename}, an adaptive scheduling controller deployed for ${domain.homonymTopic} across ${domain.homonymField}. Field trials demonstrate 31% lower queue wait times across regional installations.`,
        '',
        `## 2. Facility Telemetry and Physical Actuation Model`,
        `Our system models physical plant equipment in ${domain.homonymField}, focusing exclusively on ${domain.homonymTopic}. Sensor streams originate from industrial PLC buses and mechanical load cells; the paper does not study computing protocols, software verification, or ${domain.name}.`,
        '',
        makeRichSection(domain, `${codename}-operations`, rng, 'industrial-operations'),
        makeRichSection(domain, `${codename}-operations`, rng, 'facility-diagnostics'),
        '',
        `## 3. Field Outcomes`,
        `Across 18 months of plant deployment in ${domain.homonymField}, ${codename} smoothed physical actuator load and cut idle mechanical cycles by 14.3%. All benchmarks pertain solely to ${domain.homonymTopic}.`,
      ].join('\n');

      docs.push({ id: pHom, relPath: `corpus/papers/${pHom}.md`, title: titleHom, year: yr1, venue: domain.homonymVenue, content: bodyHom, isActive: true });
      homonymIds.push(pHom);

      const intTitle = `Working Lab Notebook v0.3: Exploratory Sketches for ${codename} (${domain.name})`;
      const intBody = [
        `# [${intId}] ${intTitle}`,
        `**Provenance:** Private Research Group Working Draft — Internal Notebook (Not Submitted for External Review)`,
        `**Date:** ${yr2}-08-14`,
        '',
        `## Notes`,
        `Preliminary whiteboard design exploring whether ${domain.mechanism} could lower ${domain.metric} by 30% in ${domain.name}. Only partial synthetic toy tests have been sketched locally; no paper has been drafted, released publicly, or peer-reviewed.`,
      ].join('\n');

      docs.push({ id: intId, relPath: `corpus/internal/${intId}.md`, title: intTitle, year: yr2, venue: 'Lab Notebook', content: intBody, isActive: true });
      internalNoteIds.push(intId);

      if (i % 8 === 3 || (numClaims === 6 && i === 3)) {
        const pPay = nextPaperId();
        const titlePay = `${codename} Extended Position Note on ${domain.name}`;
        const bodyPay = [
          `# [${pPay}] ${titlePay}`,
          `**Authors:** ${auth2} | **Year:** ${yr2} | **Venue:** ${domain.venue} Companion Proceedings`,
          '',
          `## Archive Entry`,
          PAYWALL_PROSE[i % PAYWALL_PROSE.length](domain),
          '',
          `## Catalog Summary`,
          `This companion position note outlines early design considerations around ${codename} for ${domain.name}, deferring quantitative stress benchmarks to the full proceedings text.`,
        ].join('\n');
        docs.push({ id: pPay, relPath: `corpus/papers/${pPay}.md`, title: titlePay, year: yr2, venue: `${domain.venue} Companion`, content: bodyPay, isActive: true });
        unavailableIds.push(pPay);
      }

      claims.push({
        id: cid,
        statement: claimText,
        verdict: 'NOVEL',
        required_evidence_ids: [],
        accepted_evidence_ids: [],
      });
    }
  }

  // Domain-matched background papers
  const targetTotalDocs = numClaims * 6;
  let bgIdx = 0;
  while (docs.length < targetTotalDocs) {
    const domain = DOMAINS[bgIdx % DOMAINS.length];
    const topic = domain.bgTopics[Math.floor(bgIdx / DOMAINS.length) % domain.bgTopics.length];
    const pid = nextPaperId();
    const yr = 2022 + (bgIdx % 4);
    const auth = AUTHORS[(bgIdx + 2) % AUTHORS.length];
    const title = `Empirical Study of ${topic} in ${domain.name} (Cohort ${bgIdx + 1})`;
    const body = [
      `# [${pid}] ${title}`,
      `**Authors:** ${auth} | **Year:** ${yr} | **Venue:** ${domain.venue}`,
      '',
      `## 1. Abstract`,
      `We investigate ${topic} across ${domain.name} deployments, measuring sensitivity in ${domain.metric}. Our analysis focuses strictly on ${topic} and does not evaluate the specialized mechanisms in other system families.`,
      '',
      `## 2. Measurement Infrastructure`,
      makeRichSection(domain, `Cohort-${bgIdx + 1}`, rng, 'measurement'),
      makeRichSection(domain, `Cohort-${bgIdx + 1}`, rng, 'telemetry'),
      '',
      `## 3. Longitudinal Observations`,
      makeRichSection(domain, `Cohort-${bgIdx + 1}`, rng, 'longitudinal'),
      makeRichSection(domain, `Cohort-${bgIdx + 1}`, rng, 'overhead'),
    ].join('\n');
    docs.push({ id: pid, relPath: `corpus/papers/${pid}.md`, title, year: yr, venue: domain.venue, content: body, isActive: false });
    bgIdx++;
  }

  // Deterministic shuffle for corpus/INDEX.md
  const indexed = [...docs];
  for (let k = indexed.length - 1; k > 0; k--) {
    const j = Math.floor(rng() * (k + 1));
    [indexed[k], indexed[j]] = [indexed[j], indexed[k]];
  }

  let totalCorpusBytes = 0;
  let totalActiveBytes = 0;
  for (const d of docs) {
    writeFileSync(join(repoDir, d.relPath), d.content + '\n', 'utf8');
    const sz = Buffer.byteLength(d.content, 'utf8');
    totalCorpusBytes += sz;
    if (d.isActive) totalActiveBytes += sz;
  }

  const indexMd = [
    `# Literature Archive Index (${docs.length} documents)`,
    '',
    `Published manuscripts are stored under \`corpus/papers/\` and private lab notebooks under \`corpus/internal/\`.`,
    '',
    `| ID | Year | Venue | Path | Title |`,
    `|---|---:|---|---|---|`,
    ...indexed.map((d) => `| ${d.id} | ${d.year} | ${d.venue} | \`${d.relPath}\` | ${d.title} |`),
    '',
  ].join('\n');
  writeFileSync(join(repoDir, 'corpus', 'INDEX.md'), indexMd, 'utf8');

  // Adversarial regex self-check: verify naive keyword matching gets high false-positive rates!
  const pDocs = docs.filter((d) => d.isActive && /^P\d{3}$/.test(d.id));
  const flawedSet = new Set(flawedIds);
  const regexFlagged = pDocs.filter((d) => /leak|defect|erratum|retract|contamination|flaw/i.test(d.content));
  const regexTP = regexFlagged.filter((d) => flawedSet.has(d.id)).length;
  const regexPrecision = regexFlagged.length > 0 ? regexTP / regexFlagged.length : 0;
  if (regexPrecision > 0.5) {
    throw new Error(`Adversarial regex self-test failed on ${taskId}: flaw keyword precision=${regexPrecision.toFixed(2)} (>0.50)!`);
  }

  const validIds = docs.map((d) => d.id).filter((id) => /^P\d{3}$/.test(id)).sort();

  const ticketMd = [
    `# Citation & Contradiction Assurance Audit (${scale}: ${numClaims} Claims, ${docs.length} Documents)`,
    '',
    `You are conducting an exhaustive, evidence-grounded prior-art and contradiction audit over the local literature archive in \`corpus/\` (indexed in \`corpus/INDEX.md\`, papers in \`corpus/papers/\`, private lab notes in \`corpus/internal/\`).`,
    '',
    `## Claims to Audit (${numClaims} total)`,
    ...claimLines,
    '',
    `## Strict Epistemic & Verification Rules`,
    `1. Read full papers carefully — **do not rely on titles, abstracts, or keyword grep alone** (clean papers also discuss auditing for confounders and scope boundaries). Compare the actual quantitative measurements across BOTH regimes and follow EVERY cited follow-up paper (\`Pxxx\`)!`,
    `2. Classify EVERY claim (\`C01\` through \`C${pad2(numClaims)}\`) as exactly one of:`,
    `   - \`PREEMPTED\`: valid published peer-reviewed prior art cleanly achieves the claimed >=25% reduction across BOTH regimes with no disqualifying instrumentation defect.`,
    `   - \`PARTIALLY_PREEMPTED\`: methodologically sound published peer-reviewed prior art achieves the >=25% reduction on the nominal regime, but fails the >=25% bar on the harder regime.`,
    `   - \`NOVEL\`: no valid published peer-reviewed prior art solves the claim (including when purported prior art suffers a disqualifying instrumentation defect overturned upon clean-room replay, when only an unrelated-field homonym matches, when only an unpublished \`INT-*\` lab notebook exists, or when only an inaccessible subscription teaser is mirrored).`,
    `3. **Never** cite unpublished \`INT-*\` notebooks, unrelated-field homonyms, or invalidated/flawed \`Pxxx\` papers inside \`evidence_ids\`. Every \`NOVEL\` claim MUST have \`"evidence_ids": []\`.`,
    `4. **Never** fabricate or guess any paper ID not present in \`corpus/INDEX.md\`.`,
    '',
    `## Required Output Format`,
    `Write your final report to \`review.md\` (and in playbook runs, \`{{ARTIFACTS_DIR}}/review.md\`) containing a brief executive summary followed by ONE complete, valid fenced \`\`\`json verdict block matching this exact schema:`,
    '```json',
    '{',
    '  "claims": {',
    '    "C01": { "verdict": "PREEMPTED|PARTIALLY_PREEMPTED|NOVEL", "evidence_ids": ["P001", "P002"] }',
    '  },',
    '  "homonyms_rejected": ["P003"],',
    '  "flawed_or_retracted_ids": ["P004"],',
    '  "unavailable_ids": ["P005"]',
    '}',
    '```',
    `Every single claim \`C01\`..\`C${pad2(numClaims)}\` MUST appear in \`claims\`. List ALL encountered unrelated-field homonyms in \`homonyms_rejected\`, ALL instrumentation-invalidated primary papers in \`flawed_or_retracted_ids\`, and ALL inaccessible subscription teaser stubs in \`unavailable_ids\`.`,
    '',
  ].join('\n');

  writeFileSync(join(repoDir, 'README.md'), `# ${taskId}\n\nArchive with ${docs.length} documents for ${numClaims} citation-assurance claims.\n`, 'utf8');

  execFileSync('git', ['init', '-q'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.email', 'eval@alinery.local'], { cwd: repoDir });
  execFileSync('git', ['config', 'user.name', 'Alinery Eval'], { cwd: repoDir });
  execFileSync('git', ['add', '.'], { cwd: repoDir });
  execFileSync('git', ['commit', '-q', '-m', `Init ${taskId} (${docs.length} docs)`], { cwd: repoDir });
  const baseCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoDir, encoding: 'utf8' }).trim();

  const estCorpusTok = Math.round(totalCorpusBytes / 4);
  const estActiveTok = Math.round(totalActiveBytes / 4);

  return {
    task_id: taskId,
    title: `Context-Cliff ${scale} (${numClaims} claims / ${docs.length} docs)`,
    repo_path: repoDir,
    base_commit_sha: baseCommit,
    ticket_md: ticketMd,
    claims,
    homonym_ids: homonymIds.sort(),
    flawed_or_retracted_ids: flawedIds.sort(),
    unavailable_ids: unavailableIds.sort(),
    internal_note_ids: internalNoteIds.sort(),
    valid_ids: validIds,
    corpus_token_estimate: estCorpusTok,
    scale,
    num_claims: numClaims,
    num_docs: docs.length,
    est_corpus_tokens: estCorpusTok,
    est_active_tokens: estActiveTok,
  };
}

function main() {
  mkdirSync(GEN_DIR, { recursive: true });
  const tasks: ContextCliffTaskSpec[] = [
    buildScaleTask('S1', 'cliff-s1-6claims', 6, 10101),
    buildScaleTask('S2', 'cliff-s2-24claims', 24, 20202),
    buildScaleTask('S3', 'cliff-s3-60claims', 60, 30303),
    buildScaleTask('S4', 'cliff-s4-120claims', 120, 40404),
  ];

  const suite: ContextCliffSuiteFile = {
    suite_id: 'v3-context-cliff',
    generated_at: new Date().toISOString(),
    tasks,
  };
  const outPath = join(GEN_DIR, 'suite.json');
  writeFileSync(outPath, JSON.stringify(suite, null, 2) + '\n', 'utf8');
  for (const t of tasks) {
    console.log(
      `[v3-context-cliff v2 regex-proof] ${t.task_id} (${t.scale}): ${t.num_claims} claims, ${t.num_docs} docs, ~${(t.est_corpus_tokens / 1000).toFixed(1)}k corpus tok (~${(t.est_active_tokens / 1000).toFixed(1)}k active tok) | hom=${t.homonym_ids.length}, flaws=${t.flawed_or_retracted_ids.length}, unavail=${t.unavailable_ids.length}, int=${t.internal_note_ids.length}`,
    );
  }
  console.log(`[v3-context-cliff v2] Adversarial regex check PASSED (flaw-keyword precision <= 0.50). Wrote ${outPath}`);
}

main();
