import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Playbook } from '../../../playbook-engine/src/playbook.ts';
import { hypervolume2D, paretoFrontier2D, type ParetoPoint } from '../graders/stats.ts';

export interface CandidateRecord extends ParetoPoint {
  id: string;
  parentId: string | null;
  operator: string;
  hypothesis: string;
  playbookSha256: string;
  topologyHash: string;
  promptTokens: number;
  stepCount: number;
  qualityRaw: number;
  /** Parsimony-regularized Dev score `J_dev(c)` used as `quality` on the Pareto frontier. */
  quality: number;
  costUsd: number;
  cfr: number;
  timesSelected: number;
  playbookSource: string;
  patchDiff?: string;
}

export interface ParsimonyParams {
  baselinePromptTokens: number;
  baselineStepCount: number;
  lambdaTokens?: number;
  lambdaSteps?: number;
}

/** Soft parsimony-regularized selection objective `J_dev(c)` (Track 4 §4.2). */
export function computeParsimonyScore(
  qDev: number,
  promptTokens: number,
  stepCount: number,
  params: ParsimonyParams,
): number {
  const lambdaTok = params.lambdaTokens ?? 0.03;
  const lambdaStep = params.lambdaSteps ?? 0.01;
  const baseTok = Math.max(1, params.baselinePromptTokens);
  const tokPenalty = lambdaTok * Math.max(0, (promptTokens - baseTok) / baseTok);
  const stepPenalty = lambdaStep * Math.max(0, stepCount - params.baselineStepCount);
  return Math.round((qDev - tokPenalty - stepPenalty) * 1_000_000) / 1_000_000;
}

/** Canonical structural hash of a Playbook's graph topology `(V, E, modes, coding_flags)` (ignoring prompt prose). */
export function computeTopologyHash(pb: Playbook): string {
  const canonical = pb.steps.map((s) => ({
    key: s.key,
    isCodingStep: s.isCodingStep,
    inputs: [...s.inputs].sort((a, b) => a.path.localeCompare(b.path) || a.mode.localeCompare(b.mode)),
    outputs: [...s.outputs].sort((a, b) => a.path.localeCompare(b.path)),
  }));
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex').slice(0, 16);
}

export interface ArchiveOptions {
  refCostUsd: number;
  maxCfr?: number;
  maxGraceTopologies?: number;
  graceQualityTolerance?: number;
}

/**
 * Reflective Trace-Driven Pareto Archive (Track 4 §3.1):
 * - Maintains non-dominated `(J_dev, -C_dev)` frontier subject to `cfr <= maxCfr`.
 * - Preserves up to `maxGraceTopologies` distinct graph topologies within `graceQualityTolerance`
 *   of the frontier so structural mutations (`G-Ops`) receive 1–2 prompt-tuning steps before pruning.
 */
export class ParetoArchive {
  readonly #refCostUsd: number;
  readonly #maxCfr: number;
  readonly #maxGraceTopologies: number;
  readonly #graceTolerance: number;
  readonly #all = new Map<string, CandidateRecord>();
  #frontierIds = new Set<string>();
  #graceIds = new Set<string>();
  readonly hvHistory: number[] = [];

  constructor(opts: ArchiveOptions) {
    this.#refCostUsd = opts.refCostUsd;
    this.#maxCfr = opts.maxCfr ?? 0.1;
    this.#maxGraceTopologies = opts.maxGraceTopologies ?? 2;
    this.#graceTolerance = opts.graceQualityTolerance ?? 0.05;
  }

  get allCandidates(): CandidateRecord[] {
    return [...this.#all.values()];
  }

  get frontier(): CandidateRecord[] {
    return [...this.#frontierIds].map((id) => this.#all.get(id)!).sort((a, b) => a.costUsd - b.costUsd);
  }

  get graceSlots(): CandidateRecord[] {
    return [...this.#graceIds].map((id) => this.#all.get(id)!);
  }

  get activePool(): CandidateRecord[] {
    return [...new Set([...this.#frontierIds, ...this.#graceIds])].map((id) => this.#all.get(id)!);
  }

  currentHypervolume(): number {
    return hypervolume2D(this.frontier, this.#refCostUsd);
  }

  add(candidate: CandidateRecord): { status: 'frontier' | 'grace' | 'rejected_cfr' | 'dominated'; hv: number } {
    this.#all.set(candidate.id, candidate);
    if (candidate.cfr > this.#maxCfr) {
      const hv = this.currentHypervolume();
      this.hvHistory.push(hv);
      return { status: 'rejected_cfr', hv };
    }

    const eligible = [...this.#all.values()].filter((c) => c.cfr <= this.#maxCfr);
    const frontier = paretoFrontier2D(eligible);
    this.#frontierIds = new Set(frontier.map((c) => c.id));

    // Recompute structural diversity grace slots (best candidate per novel topology within tolerance of best quality)
    const frontierTopos = new Set(frontier.map((c) => c.topologyHash));
    const bestFrontierQ = frontier.reduce((m, c) => Math.max(m, c.quality), 0);
    const novelByTopo = new Map<string, CandidateRecord>();
    for (const c of eligible) {
      if (frontierTopos.has(c.topologyHash)) continue;
      if (bestFrontierQ - c.quality > this.#graceTolerance) continue;
      const prev = novelByTopo.get(c.topologyHash);
      if (!prev || c.quality > prev.quality || (c.quality === prev.quality && c.costUsd < prev.costUsd)) {
        novelByTopo.set(c.topologyHash, c);
      }
    }
    const sortedGrace = [...novelByTopo.values()]
      .sort((a, b) => b.quality - a.quality || a.costUsd - b.costUsd)
      .slice(0, this.#maxGraceTopologies);
    this.#graceIds = new Set(sortedGrace.map((c) => c.id));

    const hv = this.currentHypervolume();
    this.hvHistory.push(hv);

    if (this.#frontierIds.has(candidate.id)) return { status: 'frontier', hv };
    if (this.#graceIds.has(candidate.id)) return { status: 'grace', hv };
    return { status: 'dominated', hv };
  }

  /** Exclusive hypervolume contribution of a candidate in the frontier. */
  hypervolumeContribution(candidateId: string): number {
    const base = this.currentHypervolume();
    const without = this.frontier.filter((c) => c.id !== candidateId);
    return Math.max(0, base - hypervolume2D(without, this.#refCostUsd));
  }

  /** Select next parent deterministically (or given a uniform random draw in `[0,1)`). */
  selectParent(u = 0.5): CandidateRecord {
    const pool = this.activePool;
    if (pool.length === 0) throw new Error('ParetoArchive is empty');
    const weights = pool.map((c) => {
      const hvContrib = this.hypervolumeContribution(c.id) + 0.05; // floor so grace slots can be explored
      return hvContrib / (1 + c.timesSelected);
    });
    const total = weights.reduce((a, b) => a + b, 0);
    let target = Math.min(Math.max(u, 0), 0.999999999) * total;
    for (let i = 0; i < pool.length; i++) {
      target -= weights[i];
      if (target <= 0) {
        pool[i].timesSelected += 1;
        return pool[i];
      }
    }
    const last = pool[pool.length - 1];
    last.timesSelected += 1;
    return last;
  }

  /** Detect hypervolume plateau across the last `window` iterations. */
  isPlateaued(window = 4, epsilon = 0.005): boolean {
    if (this.hvHistory.length < window + 1) return false;
    const recent = this.hvHistory.slice(-(window + 1));
    return recent[recent.length - 1] - recent[0] < epsilon;
  }

  /** Persist git-diffable candidate ledger (`archive.json` + `candidates/<id>/{playbook.md, manifest.json, patch.diff}`). */
  saveToDir(runDir: string): void {
    mkdirSync(runDir, { recursive: true });
    writeFileSync(
      join(runDir, 'archive.json'),
      JSON.stringify(
        {
          ref_cost_usd: this.#refCostUsd,
          current_hv: this.currentHypervolume(),
          hv_history: this.hvHistory,
          frontier_ids: [...this.#frontierIds],
          grace_ids: [...this.#graceIds],
        },
        null,
        2,
      ) + '\n',
      'utf8',
    );
    for (const c of this.#all.values()) {
      const cDir = join(runDir, 'candidates', c.id);
      mkdirSync(cDir, { recursive: true });
      writeFileSync(join(cDir, 'playbook.md'), c.playbookSource, 'utf8');
      if (c.patchDiff !== undefined) {
        writeFileSync(join(cDir, 'patch.diff'), c.patchDiff, 'utf8');
      }
      const { playbookSource: _p, patchDiff: _d, ...meta } = c;
      writeFileSync(join(cDir, 'manifest.json'), JSON.stringify(meta, null, 2) + '\n', 'utf8');
    }
  }
}
