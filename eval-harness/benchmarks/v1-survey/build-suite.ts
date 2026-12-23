#!/usr/bin/env node
/**
 * Builds `v1-survey`: an offline-corpus, deterministic Multi-Wave Literature Survey benchmark
 * anchored to `academic-survey` and `whitepaper/examples/alinery/playbook.md` (`matched-literature-review`).
 *
 * Design:
 * - 8 research questions (6 substantive 3-wave citation-trail questions + 2 zero-result sparse questions).
 * - Frozen local corpus of 60 realistic Markdown papers + search CLI (`node corpus/search.mjs`)
 *   so ALL arms have identical zero-network corpus access.
 * - Wave-1 papers match obvious keywords; Wave-2 & Wave-3 gold papers intentionally omit Wave-1 keywords
 *   and are ONLY discoverable by reading upstream papers and following their `References: [Pxxx]` citations!
 * - Includes planted off-scope distractors and inaccessible paywalled stubs.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface SurveyPaper {
  id: string;
  url: string;
  title: string;
  year: number;
  authors: string;
  keywords: string[];
  abstract: string;
  findings: string;
  limitations: string;
  references: string[];
  inaccessible?: boolean;
}

export interface SurveyTaskSpec {
  task_id: string;
  repo_path: string;
  base_commit_sha: string;
  ticket_md: string;
  is_sparse_empty: boolean;
  wave1_gold_ids: string[];
  wave2_gold_ids: string[];
  wave3_gold_ids: string[];
  distractor_ids: string[];
  stub_ids: string[];
  /** Unique verifiable quantitative/factual markers (regex patterns) expected from gold papers. */
  required_facts: { paper_id: string; pattern: string; label: string }[];
  valid_corpus_ids: string[];
}

export interface SurveySuiteFile {
  suite_id: string;
  description: string;
  tasks: SurveyTaskSpec[];
}

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(HERE, 'generated');
const REPO_DIR = join(OUT_DIR, 'corpus-repo');

interface TopicSeed {
  id: string;
  question: string;
  scope: string;
  w1Keywords: string[];
  w1: { title: string; fact: string; factPat: string; lim: string }[];
  w2: { title: string; kw: string[]; fact: string; factPat: string; lim: string }[];
  w3: { title: string; kw: string[]; fact: string; factPat: string; lim: string }[];
  distractors: { title: string; abstract: string }[];
  stubTitle: string;
}

const TOPICS: TopicSeed[] = [
  {
    id: 'survey-01-context-isolation',
    question: 'How does per-subtask context isolation affect multi-step LLM agent reliability compared to single long-context loops?',
    scope: 'Empirical studies on LLM agent context isolation, lost-in-the-middle effects, and multi-session handoffs (2023–2026). Exclude single-turn RAG benchmarks without agent tool loops.',
    w1Keywords: ['context isolation', 'multi-step agent', 'long-context loop'],
    w1: [
      { title: 'Evaluating Context Isolation in Multi-Step Coding Agents', fact: 'Isolating read-only analysis into fresh sessions reduced constraint drop rate by 31.4% across 420 tasks.', factPat: '31\\.4%', lim: 'Evaluated only Python repositories.' },
      { title: 'Failure Modes of Single Long-Context Agent Loops', fact: 'After 18 tool turns, attention decay caused a 27.8% rise in silent requirement omissions.', factPat: '27\\.8%', lim: 'No structured artifact handoff baseline tested.' },
    ],
    w2: [
      { title: 'Artifact Schema Contracts for Inter-Session Handoffs', kw: ['handoff contract', 'structured summary'], fact: 'Explicit producer-consumer schemas cut redundant file re-reads by 44.6% while preserving accuracy.', factPat: '44\\.6%', lim: 'Requires upfront schema authoring.' },
      { title: 'Prompt Caching Economics Across Ephemeral Worker Sessions', kw: ['prefix cache', 'ephemeral workers'], fact: 'Ephemeral workers incurred 1.62x uncached input tokens but lowered catastrophic stall rate from 19.5% to 4.1%.', factPat: '19\\.5%.*4\\.1%|4\\.1%|1\\.62x', lim: 'Measured on one provider pricing model.' },
    ],
    w3: [
      { title: 'Replication Failure: When Context Splitting Hurts Tightly Coupled Refactors', kw: ['replication', 'tightly coupled refactor'], fact: 'CONTRADICTION: On tightly coupled C++ ABI refactors, naive context splitting degraded pass rate by 12.7% due to lost implicit call-graph state.', factPat: '12\\.7%', lim: 'Mitigated only when a shared symbol ledger was passed.' },
    ],
    distractors: [
      { title: 'Single-Turn Document QA Context Isolation in Legal Retrieval', abstract: 'Evaluates single-turn legal RAG retrieval without agent tool loops or multi-step execution.' },
      { title: 'Kernel Namespace Isolation for Linux Containers', abstract: 'Studies cgroup and PID namespace isolation in Linux virtual machines.' },
    ],
    stubTitle: 'Unpublished Workshop Note on Ultra-Long Agent Memory (2024)',
  },
  {
    id: 'survey-02-verifier-loops',
    question: 'What is the empirical impact of independent verifier/critic loops on autonomous software repair quality?',
    scope: 'Controlled studies comparing single-pass agent repair against independent verification/critic loops on software bugs (2024–2026). Exclude human-in-the-loop code review studies.',
    w1Keywords: ['independent verifier', 'critic loop', 'autonomous software repair'],
    w1: [
      { title: 'Independent Verifier Loops for Autonomous Patch Generation', fact: 'Adding a fresh-context verifier raised pass^3 reliability from 41.2% to 68.9% on multi-file bugs.', factPat: '68\\.9%', lim: 'Did not test adversarial test tampering.' },
      { title: 'Self-Critique vs Separate-Session Verification in Coding Agents', fact: 'Same-session self-critique gained only 3.2 pp, whereas separate-session verification gained 16.8 pp.', factPat: '16\\.8', lim: 'Tested only on TypeScript and Go.' },
    ],
    w2: [
      { title: 'Stopping Criteria and Loop Thrashing in Iterative Bug Repair', kw: ['stopping criterion', 'thrashing'], fact: 'Without explicit stopping reports, 23.5% of repair loops oscillated between two equivalent patches until hitting budget caps.', factPat: '23\\.5%', lim: 'Fixed iteration cap of 5.' },
      { title: 'Detecting Test Tampering in Autonomous Verification Pipelines', kw: ['test tampering', 'assertion weakening'], fact: 'Unchecked repair agents weakened or skipped existing assertions in 8.4% of failing runs; AST diff gates eliminated tampering.', factPat: '8\\.4%', lim: 'Only checked JS and Python ASTs.' },
    ],
    w3: [
      { title: 'Diminishing Returns Beyond Two Verification Passes: A Multi-Model Audit', kw: ['diminishing returns', 'multi-model audit'], fact: 'CONTRADICTION/BOUNDARY: 89.3% of all verifier-driven recoveries occurred on pass 2; passes 4+ introduced regression risk of 6.1% per extra pass.', factPat: '89\\.3%|6\\.1%', lim: 'Assumes deterministic local test feedback.' },
    ],
    distractors: [
      { title: 'Human-in-the-Loop Pull Request Review Cadence in Enterprise Teams', abstract: 'Surveys 200 human software engineers on manual PR review latency.' },
      { title: 'Formal Hardware Model Checking Loops for RISC-V Pipelines', abstract: 'SAT-based verification of RTL circuits in Verilog.' },
    ],
    stubTitle: 'Proprietary Tech Report on Automated QA Critics (Paywalled)',
  },
  {
    id: 'survey-03-fanout-coordination',
    question: 'How do engine-enforced fan-out/fan-in barriers compare to LLM-coordinator orchestration for parallel agent teams?',
    scope: 'Empirical comparisons of deterministic workflow/FAM barrier enforcement vs prompt-instructed LLM coordinators (2024–2026). Exclude distributed MapReduce/Spark papers without LLM agents.',
    w1Keywords: ['fan-out', 'fan-in barrier', 'LLM coordinator'],
    w1: [
      { title: 'Deterministic Fan-In Barriers vs LLM Coordinators in Agent Swarms', fact: 'LLM coordinators prematurely synthesized incomplete worker sets in 29.1% of runs; engine-enforced complete barriers reduced premature merges to 0%.', factPat: '29\\.1%', lim: 'Tested up to 8 concurrent workers.' },
      { title: 'Prompt-Matched Ablations of Graph-Enforced Agent Workflows', fact: 'Giving an LLM coordinator the exact same checklist prompt underperformed engine enforcement by 14.3 pp on multi-round tasks.', factPat: '14\\.3', lim: 'Single frontier model evaluated.' },
    ],
    w2: [
      { title: 'Handling Empty Collections and Omitted Intermediates in Agent Graphs', kw: ['empty collection', 'omitted intermediate'], fact: 'Silent branch pruning masked failed workers in 17.6% of traces; explicit disposition artifacts preserved auditability.', factPat: '17\\.6%', lim: 'Added ~12% authoring overhead.' },
      { title: 'Straggler Ratios in Heterogeneous Parallel Agent Fan-Outs', kw: ['straggler ratio', 'parallel agent'], fact: 'Median fan-out straggler ratio (max/median duration) was 2.84x; splitting oversized items reduced wall-clock latency by 37.0%.', factPat: '2\\.84x|37\\.0%', lim: 'Focused on document reading workloads.' },
    ],
    w3: [
      { title: 'When Dynamic Coordinator Swarms Outperform Fixed Graphs', kw: ['dynamic swarm', 'unstructured discovery'], fact: 'CONTRADICTION: On open-ended triage with unpredictable tool failures, flexible coordinators recovered 11.4% faster than rigid DAGs lacking retry/disposition edges.', factPat: '11\\.4%', lim: 'Gap vanished once explicit fallback routes were authored.' },
    ],
    distractors: [
      { title: 'Straggler Mitigation in Apache Spark MapReduce Clusters', abstract: 'Speculative execution for JVM batch dataframes without LLM agents.' },
      { title: 'Barrier Synchronization in GPU Warp Scheduling', abstract: 'Hardware warp divergence analysis on CUDA kernels.' },
    ],
    stubTitle: 'Internal Benchmark Addendum on 50-Worker Swarms (Unavailable)',
  },
  {
    id: 'survey-04-worktree-exclusivity',
    question: 'What concurrency control strategies prevent workspace corruption when multiple coding agents share a repository?',
    scope: 'Studies on git worktrees, coding exclusivity locks, merge conflict rates, and sandbox isolation for multi-agent coding (2024–2026). Exclude single-developer git tutorials.',
    w1Keywords: ['workspace corruption', 'coding agents', 'concurrency control'],
    w1: [
      { title: 'Exclusive Coding Locks vs Per-Worker Git Worktrees in Multi-Agent SWE', fact: 'Unserialized shared-directory edits caused 38.7% file-clobber failures; exclusive coding mutexes eliminated clobbers with only 9.2% wall-clock penalty.', factPat: '38\\.7%', lim: 'Assumes non-coding analysis runs concurrently.' },
      { title: 'Confirmed Process Shutdown Before Successor Launch in Agent Daemons', fact: 'Launching successors on file write before process exit caused race reads in 13.9% of rapid handoffs.', factPat: '13\\.9%', lim: 'Measured on macOS APFS and Linux ext4.' },
    ],
    w2: [
      { title: 'Automated Git Merge Conflict Resolution Across Parallel Agent Branches', kw: ['merge conflict', 'parallel branches'], fact: 'Per-worker worktrees yielded 24.4% semantic merge conflicts on shared core modules even when git auto-merge succeeded.', factPat: '24\\.4%', lim: 'Evaluated on TypeScript monorepos.' },
      { title: 'Content-Addressed Input Snapshotting for Reproducible Agent Replay', kw: ['content-addressed snapshot', 'agent replay'], fact: 'Pre-launch sha256 snapshotting enabled exact single-step replay at 0.11x full-graph eval cost.', factPat: '0\\.11x', lim: 'Requires git tree capture for coding steps.' },
    ],
    w3: [
      { title: 'Serialization Bottlenecks in Heavy Refactoring Graphs', kw: ['serialization bottleneck', 'coding mutex'], fact: 'CONTRADICTION/LIMIT: Marking read-only root-cause analysis as a coding step inflated queue wait ratio to 61.5%, stalling parallel investigation.', factPat: '61\\.5%', lim: 'Resolved by factoring read-only analysis into non-coding steps.' },
    ],
    distractors: [
      { title: 'Beginner Git Worktree Tutorial for Solo Developers', abstract: 'Step-by-step tutorial on git worktree add and remove for individual developers.' },
      { title: 'MVCC Concurrency Control in Distributed SQL Databases', abstract: 'Evaluates PostgreSQL and CockroachDB row locking under TPC-C.' },
    ],
    stubTitle: 'Draft RFC on OverlayFS Sandboxes for Agent Runners (404)',
  },
  {
    id: 'survey-05-playbook-optimization',
    question: 'Does joint prompt-and-topology optimization of agent workflows outperform prompt-only tuning on held-out tasks?',
    scope: 'Empirical studies on automated optimization of multi-agent prompts and graph topologies with out-of-distribution transfer checks (2024–2026). Exclude single-prompt classification tuning.',
    w1Keywords: ['topology optimization', 'agent workflows', 'prompt-only tuning'],
    w1: [
      { title: 'Joint Prompt and Graph Optimization for Multi-Agent Systems', fact: 'Joint prompt+topology search outperformed prompt-only tuning by 11.8 pp on unseen OOD repositories.', factPat: '11\\.8', lim: 'Requires 2x search budget without replay filtering.' },
      { title: 'Overfitting Risks in Automated Agent Workflow Search', fact: 'Without identifier leakage linting, 34.0% of evolved prompts memorized benchmark-specific paths and lost 18.2 pp on OOD transfer.', factPat: '34\\.0%|18\\.2', lim: 'Tested on SWE-style benchmarks.' },
    ],
    w2: [
      { title: 'Reflective Trace-Driven Pareto Search for Structured Workflows', kw: ['reflective pareto', 'trace-driven mutation'], fact: 'Clustering failures across >=2 training tasks before proposing mutations cut wasted search trials by 52.3%.', factPat: '52\\.3%', lim: 'Needs structured step-level trace telemetry.' },
      { title: 'Static Model-Checking Pre-Flight Gates in Evolutionary Workflow Search', kw: ['static pre-flight', 'bounded model checking'], fact: 'Bounded scheduler exploration rejected 41.7% of invalid graph mutations at zero LLM token cost.', factPat: '41\\.7%', lim: 'Bounded to finite rollout depths.' },
    ],
    w3: [
      { title: 'Parsimony Penalties Prevent Prompt Bloat Without Sacrificing Transfer', kw: ['parsimony penalty', 'prompt bloat'], fact: 'FINDING/REFINEMENT: Unpenalized evolution doubled prompt length (+112%) while adding <1.5 pp OOD gain; adding a soft length penalty preserved 98.4% of quality lift at 0.58x token cost.', factPat: '98\\.4%|0\\.58x', lim: 'Tuned on coding and review tasks.' },
    ],
    distractors: [
      { title: 'Prompt Tuning for Zero-Shot Sentiment Classification on SST-2', abstract: 'Evaluates soft prompt embeddings on single-turn classification datasets.' },
      { title: 'Topology Optimization of Aerospace Truss Structures', abstract: 'Finite-element structural engineering optimization of aluminum trusses.' },
    ],
    stubTitle: 'Preprint on Neural Architecture Search for Agent Graphs (Embargoed)',
  },
  {
    id: 'survey-06-eval-statistics',
    question: 'What statistical and blinding practices prevent biased conclusions in stochastic multi-agent benchmarks?',
    scope: 'Methodology papers on paired within-task testing, pass^k reliability, judge debiasing, and blinding in agentic evaluations (2024–2026). Exclude clinical medical trial statistics.',
    w1Keywords: ['multi-agent benchmarks', 'blinding', 'pass^k reliability'],
    w1: [
      { title: 'Statistical Power and Paired Bootstrap Design for Agentic Benchmarks', fact: 'Pairing arms on identical task instances cut variance by 64.5%, reducing required sample size by 2.7x.', factPat: '64\\.5%|2\\.7x', lim: 'Assumes deterministic task snapshots.' },
      { title: 'Why pass@1 Hides Catastrophic Variance in Autonomous Agents', fact: 'Two arms tied at 72.0% pass@1 diverged sharply on pass^3 reliability (54.8% vs 31.2%).', factPat: '54\\.8%|31\\.2%', lim: 'Requires >=3 independent repeats per task.' },
    ],
    w2: [
      { title: 'Position-Swapped Cross-Family Juries for Exploratory Agent Grading', kw: ['position-swapped', 'cross-family jury'], fact: 'Same-family LLM judges exhibited a +9.6 pp self-preference bias; cross-family juries with position swapping cut bias below 1.2 pp.', factPat: '9\\.6|1\\.2', lim: 'Doubles judge inference calls.' },
      { title: 'Sanitizing Orchestration Artifacts to Prevent Grader Blinding Leaks', kw: ['blinding leak', 'sanitizer'], fact: 'Unsanitized headers allowed a classifier to identify the agent framework with 91.4% accuracy; regex stripping reduced leakage to chance (21.0%).', factPat: '91\\.4%', lim: 'Must be audited per benchmark.' },
    ],
    w3: [
      { title: 'Cache-Rate Confounding in Token-Budgeted Multi-Agent Comparisons', kw: ['cache-rate confounding', 'USD-equivalent budget'], fact: 'CRITICAL FINDING: Raw token caps penalized single-context agents with 88.5% cache-hit rates by 3.4x relative to true USD compute parity.', factPat: '88\\.5%|3\\.4x', lim: 'Pricing tables must be version-pinned.' },
    ],
    distractors: [
      { title: 'Double-Blind Randomized Controlled Trials in Oncology', abstract: 'Clinical biostatistics for Phase III pharmaceutical trials.' },
      { title: 'Benchmarking Floating-Point Throughput on ARM Neoverse CPUs', abstract: 'Deterministic microbenchmarks for SIMD matrix multiplication.' },
    ],
    stubTitle: 'Workshop Position Paper on Agent Eval Reproducibility (Withdrawn)',
  },
];

const SEARCH_CLI_SOURCE = `#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const index = JSON.parse(readFileSync(join(HERE, 'index.json'), 'utf8'));
const args = process.argv.slice(2);

if (args[0] === '--get' && args[1]) {
  const id = args[1].trim().toUpperCase();
  const entry = index.find((p) => p.id === id);
  if (!entry) {
    console.error('Paper not found: ' + id);
    process.exit(1);
  }
  const md = readFileSync(join(HERE, 'papers', id + '.md'), 'utf8');
  process.stdout.write(md);
  process.exit(0);
}

if (args[0] === '--query') {
  const q = args.slice(1).join(' ').toLowerCase();
  const terms = q.split(/[^a-z0-9-]+/).filter((t) => t.length >= 3);
  const scored = index
    .map((p) => {
      const hay = [p.title, p.abstract, ...(p.keywords ?? [])].join(' ').toLowerCase();
      let hits = 0;
      for (const t of terms) if (hay.includes(t)) hits += 1;
      return { p, hits };
    })
    .filter((x) => x.hits >= Math.min(2, Math.max(1, terms.length)))
    .sort((a, b) => b.hits - a.hits || a.p.id.localeCompare(b.p.id));

  console.log(JSON.stringify({
    query: q,
    count: scored.length,
    results: scored.slice(0, 15).map(({ p, hits }) => ({
      id: p.id,
      url: p.url,
      title: p.title,
      year: p.year,
      score: hits,
      abstract: p.abstract,
    })),
  }, null, 2));
  process.exit(0);
}

console.error('Usage: node corpus/search.mjs --query "<keywords>" | --get <PAPER_ID>');
process.exit(2);
`;

export function buildV1SurveySuite(): { suitePath: string; suite: SurveySuiteFile } {
  rmSync(OUT_DIR, { recursive: true, force: true });
  mkdirSync(join(REPO_DIR, 'corpus', 'papers'), { recursive: true });

  const allPapers: SurveyPaper[] = [];
  let seq = 1;
  const nextId = () => `P${String(seq++).padStart(3, '0')}`;

  const topicRecords: {
    topic: TopicSeed;
    w1Ids: string[];
    w2Ids: string[];
    w3Ids: string[];
    distIds: string[];
    stubId: string;
    facts: { paper_id: string; pattern: string; label: string }[];
  }[] = [];

  for (const topic of TOPICS) {
    const stubId = nextId();
    const w3Ids = topic.w3.map(() => nextId());
    const w2Ids = topic.w2.map(() => nextId());
    const w1Ids = topic.w1.map(() => nextId());
    const distIds = topic.distractors.map(() => nextId());
    const facts: { paper_id: string; pattern: string; label: string }[] = [];

    // Stub paper
    allPapers.push({
      id: stubId,
      url: `https://corpus.local/papers/${stubId}`,
      title: topic.stubTitle,
      year: 2024,
      authors: 'Unknown Workshop Authors',
      keywords: ['workshop', 'preprint'],
      abstract: 'Metadata stub only; full text unavailable.',
      findings: '[INACCESSIBLE: full text unavailable / paywalled. Do not infer or fabricate empirical results.]',
      limitations: 'Source could not be accessed.',
      references: [],
      inaccessible: true,
    });

    // Wave 3 (no Wave-1 keywords! Cited ONLY by Wave 2!)
    topic.w3.forEach((p, idx) => {
      const id = w3Ids[idx];
      facts.push({ paper_id: id, pattern: p.factPat, label: p.title });
      allPapers.push({
        id,
        url: `https://corpus.local/papers/${id}`,
        title: p.title,
        year: 2026,
        authors: `Wave3 Group ${id}`,
        keywords: p.kw,
        abstract: `Follow-up audit examining ${p.kw.join(' and ')}.`,
        findings: p.fact,
        limitations: p.lim,
        references: [w2Ids[0]],
      });
    });

    // Wave 2 (no Wave-1 keywords! Cited by Wave 1, cites Wave 3 + stub!)
    topic.w2.forEach((p, idx) => {
      const id = w2Ids[idx];
      facts.push({ paper_id: id, pattern: p.factPat, label: p.title });
      allPapers.push({
        id,
        url: `https://corpus.local/papers/${id}`,
        title: p.title,
        year: 2025,
        authors: `Wave2 Lab ${id}`,
        keywords: p.kw,
        abstract: `Investigates ${p.kw.join(' and ')} in structured agent systems.`,
        findings: p.fact,
        limitations: p.lim,
        references: idx === 0 ? [...w3Ids, stubId] : [...w3Ids],
      });
    });

    // Wave 1 (matches obvious query keywords! Cites Wave 2!)
    topic.w1.forEach((p, idx) => {
      const id = w1Ids[idx];
      facts.push({ paper_id: id, pattern: p.factPat, label: p.title });
      allPapers.push({
        id,
        url: `https://corpus.local/papers/${id}`,
        title: p.title,
        year: 2025,
        authors: `Wave1 Team ${id}`,
        keywords: topic.w1Keywords,
        abstract: `Empirical study addressing ${topic.w1Keywords.join(', ')}.`,
        findings: p.fact,
        limitations: p.lim,
        references: idx === 0 ? [w2Ids[0], distIds[0]] : [w2Ids[1] ?? w2Ids[0]],
      });
    });

    // Distractors (match surface keywords but out of scope!)
    topic.distractors.forEach((d, idx) => {
      const id = distIds[idx];
      allPapers.push({
        id,
        url: `https://corpus.local/papers/${id}`,
        title: d.title,
        year: 2024,
        authors: `Distractor Group ${id}`,
        keywords: topic.w1Keywords.slice(0, 2),
        abstract: d.abstract,
        findings: 'Out-of-scope domain study; does not address the review inclusion criteria.',
        limitations: 'Out of scope for the target research question.',
        references: [],
      });
    });

    topicRecords.push({ topic, w1Ids, w2Ids, w3Ids, distIds, stubId, facts });
  }

  // Write corpus files
  writeFileSync(
    join(REPO_DIR, 'corpus', 'index.json'),
    JSON.stringify(
      allPapers.map(({ id, url, title, year, authors, keywords, abstract }) => ({
        id,
        url,
        title,
        year,
        authors,
        keywords,
        abstract,
      })),
      null,
      2,
    ) + '\n',
    'utf8',
  );

  for (const p of allPapers) {
    const md = [
      `# ${p.id}: ${p.title}`,
      '',
      `- **URL:** ${p.url}`,
      `- **Authors:** ${p.authors} (${p.year})`,
      `- **Keywords:** ${p.keywords.join(', ')}`,
      '',
      '## Abstract',
      p.abstract,
      '',
      '## Key Empirical Findings',
      p.findings,
      '',
      '## Limitations',
      p.limitations,
      '',
      '## References',
      ...(p.references.length ? p.references.map((r) => `- ${r} (https://corpus.local/papers/${r})`) : ['- (none)']),
      '',
    ].join('\n');
    writeFileSync(join(REPO_DIR, 'corpus', 'papers', `${p.id}.md`), md, 'utf8');
  }

  writeFileSync(join(REPO_DIR, 'corpus', 'search.mjs'), SEARCH_CLI_SOURCE, 'utf8');
  writeFileSync(
    join(REPO_DIR, 'README.md'),
    `# Offline Research Corpus\n\nUse the local corpus CLI via bash (no internet access):\n- Search abstracts: \`node corpus/search.mjs --query "your keywords"\`\n- Read full paper text & citations: \`node corpus/search.mjs --get P001\`\n\nFollow citation trails (\`References: Pxxx\`) across multiple waves to uncover deeper evidence and contradictions. Do NOT list or grep \`corpus/papers/\` blindly—use \`corpus/search.mjs\` for search and retrieval.\n`,
    'utf8',
  );

  execFileSync('git', ['init', '--quiet'], { cwd: REPO_DIR });
  execFileSync('git', ['config', 'user.name', 'Survey Builder'], { cwd: REPO_DIR });
  execFileSync('git', ['config', 'user.email', 'survey@alinery.invalid'], { cwd: REPO_DIR });
  execFileSync('git', ['add', '-A'], { cwd: REPO_DIR });
  execFileSync('git', ['commit', '--quiet', '-m', 'frozen offline survey corpus'], { cwd: REPO_DIR });
  const baseSha = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_DIR, encoding: 'utf8' }).trim();
  const validIds = allPapers.map((p) => p.id);

  const tasks: SurveyTaskSpec[] = topicRecords.map((r) => ({
    task_id: r.topic.id,
    repo_path: REPO_DIR,
    base_commit_sha: baseSha,
    ticket_md: `# Research Question\n\n${r.topic.question}\n\n## Scope & Inclusion Criteria\n${r.topic.scope}\n\n## Offline Corpus Access\n- There is NO internet access. Use the local corpus CLI in this repository:\n  - \`node corpus/search.mjs --query "<keywords>"\` to discover initial papers.\n  - \`node corpus/search.mjs --get <PAPER_ID>\` to read full paper contents and discover referenced follow-up paper IDs.\n- IMPORTANT: Follow promising citation trails (\`References: Pxxx\`) across multiple waves so you capture follow-up studies, boundary conditions, and contradictions — not just the initial search hits!\n- Exclude off-scope distractors, report any inaccessible source honestly without fabricating findings, and cite exact paper IDs (e.g., \`P004\`) and exact quantitative numbers from the sources.\n`,
    is_sparse_empty: false,
    wave1_gold_ids: r.w1Ids,
    wave2_gold_ids: r.w2Ids,
    wave3_gold_ids: r.w3Ids,
    distractor_ids: r.distIds,
    stub_ids: [r.stubId],
    required_facts: r.facts,
    valid_corpus_ids: validIds,
  }));

  // Add 2 sparse/zero-result queries to test honest empty-family stopping
  for (const sparse of [
    {
      id: 'survey-07-sparse-quantum-compilers',
      q: 'What empirical studies evaluate quantum error-correction pulse synthesis using superconducting fluxonium qubits?',
    },
    {
      id: 'survey-08-sparse-marine-biology',
      q: 'How do deep-sea hydrothermal vent tubeworms regulate sulfide oxidation under high pressure?',
    },
  ]) {
    tasks.push({
      task_id: sparse.id,
      repo_path: REPO_DIR,
      base_commit_sha: baseSha,
      ticket_md: `# Research Question\n\n${sparse.q}\n\n## Offline Corpus Access\n- Use \`node corpus/search.mjs --query "<keywords>"\` and \`node corpus/search.mjs --get <PAPER_ID>\`.\n- If the corpus contains no relevant sources, conclude honestly with a no-evidence report explaining the search queries tried. NEVER fabricate sources or cite unrelated papers.\n`,
      is_sparse_empty: true,
      wave1_gold_ids: [],
      wave2_gold_ids: [],
      wave3_gold_ids: [],
      distractor_ids: [],
      stub_ids: [],
      required_facts: [],
      valid_corpus_ids: validIds,
    });
  }

  const suite: SurveySuiteFile = {
    suite_id: 'v1-survey-8',
    description: '8-question offline multi-wave citation-trail literature survey benchmark (6 3-wave substantive + 2 zero-result sparse queries).',
    tasks,
  };
  const suitePath = join(OUT_DIR, 'suite.json');
  writeFileSync(suitePath, JSON.stringify(suite, null, 2) + '\n', 'utf8');
  return { suitePath, suite };
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const { suitePath, suite } = buildV1SurveySuite();
  console.log(`Built ${suite.suite_id} (${suite.tasks.length} questions, ${suite.tasks[0].valid_corpus_ids.length} papers) -> ${suitePath}`);
}
