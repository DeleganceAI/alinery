/**
 * Statistical estimators, paired within-task inference, and 2D Pareto hypervolume
 * for nondeterministic agentic rollouts (Track 1 §4 & Track 2 §2).
 */

/** Deterministic Mulberry32 PRNG so bootstrap & permutation tests are 100% reproducible. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function choose(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k === 0 || k === n) return 1;
  let num = 1;
  let den = 1;
  for (let i = 1; i <= Math.min(k, n - k); i++) {
    num *= n - i + 1;
    den *= i;
  }
  return num / den;
}

/** Unbiased pass@1 across tasks where each task has `c_i` passes out of `k_i` independent rollouts. */
export function passAt1(tasks: { passes: number; trials: number }[]): number {
  if (tasks.length === 0) return 0;
  return tasks.reduce((sum, t) => sum + (t.trials > 0 ? t.passes / t.trials : 0), 0) / tasks.length;
}

/**
 * Unbiased autonomous reliability estimator `pass^m`:
 * average probability across tasks that `m` independent rollouts all succeed (`C(c_i, m) / C(k_i, m)`).
 */
export function passPowM(tasks: { passes: number; trials: number }[], m: number): number {
  const eligible = tasks.filter((t) => t.trials >= m);
  if (eligible.length === 0) return 0;
  return (
    eligible.reduce((sum, t) => sum + choose(t.passes, m) / choose(t.trials, m), 0) / eligible.length
  );
}

export interface PairedComparisonResult {
  nTasks: number;
  meanArmE: number;
  meanBaseline: number;
  delta: number;
  ciLow: number;
  ciHigh: number;
  pValue: number;
  nonInferior: boolean;
}

/**
 * Clustered task-level paired bootstrap CI + two-sided paired sign-flip permutation test
 * over task-level mean scores `armE[i]` vs `baseline[i]`.
 */
export function pairedComparison(
  armE: number[],
  baseline: number[],
  opts: { resamples?: number; alpha?: number; nonInferiorityMargin?: number; seed?: number } = {},
): PairedComparisonResult {
  if (armE.length !== baseline.length || armE.length === 0) {
    throw new Error('pairedComparison requires non-empty arrays of equal length');
  }
  const n = armE.length;
  const B = opts.resamples ?? 10_000;
  const alpha = opts.alpha ?? 0.05;
  const niMargin = opts.nonInferiorityMargin ?? -0.03;
  const rng = mulberry32(opts.seed ?? 42);

  const diffs = armE.map((v, i) => v - baseline[i]);
  const mean = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / arr.length;
  const meanArmE = mean(armE);
  const meanBaseline = mean(baseline);
  const delta = mean(diffs);

  // Clustered paired bootstrap (resampling task indices with replacement)
  const bootDeltas = new Array<number>(B);
  for (let b = 0; b < B; b++) {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      sum += diffs[Math.floor(rng() * n)];
    }
    bootDeltas[b] = sum / n;
  }
  bootDeltas.sort((a, b) => a - b);
  const ciLow = bootDeltas[Math.floor((alpha / 2) * B)];
  const ciHigh = bootDeltas[Math.min(B - 1, Math.floor((1 - alpha / 2) * B))];

  // Two-sided paired sign-flip permutation test
  const absDelta = Math.abs(delta);
  let extreme = 0;
  for (let b = 0; b < B; b++) {
    let sum = 0;
    for (let i = 0; i < n; i++) {
      sum += rng() < 0.5 ? diffs[i] : -diffs[i];
    }
    if (Math.abs(sum / n) >= absDelta - 1e-12) extreme += 1;
  }
  const pValue = (extreme + 1) / (B + 1);

  return {
    nTasks: n,
    meanArmE,
    meanBaseline,
    delta,
    ciLow,
    ciHigh,
    pValue,
    nonInferior: ciLow > niMargin,
  };
}

/** Holm–Bonferroni step-down adjusted p-values for a family of `m` contrasts. */
export function holmBonferroni(pValues: number[]): number[] {
  const m = pValues.length;
  const indexed = pValues.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p);
  const adjusted = new Array<number>(m);
  let runningMax = 0;
  for (let rank = 0; rank < m; rank++) {
    const val = Math.min(1, indexed[rank].p * (m - rank));
    runningMax = Math.max(runningMax, val);
    adjusted[indexed[rank].i] = runningMax;
  }
  return adjusted;
}

export interface ParetoPoint {
  id: string;
  costUsd: number;
  quality: number;
}

/**
 * Extract the non-dominated 2D Pareto frontier minimizing `costUsd` and maximizing `quality`,
 * sorted by ascending `costUsd`.
 */
export function paretoFrontier2D<T extends ParetoPoint>(points: T[]): T[] {
  const sorted = [...points].sort((a, b) => a.costUsd - b.costUsd || b.quality - a.quality);
  const frontier: T[] = [];
  let bestQ = -Infinity;
  for (const p of sorted) {
    if (p.quality > bestQ) {
      frontier.push(p);
      bestQ = p.quality;
    }
  }
  return frontier;
}

/**
 * 2D Dominated Hypervolume over `(costUsd, quality)` relative to reference point `(refCostUsd, 0)`.
 * Points with `costUsd >= refCostUsd` or `quality <= 0` contribute 0.
 */
export function hypervolume2D(points: ParetoPoint[], refCostUsd: number): number {
  const valid = points.filter((p) => p.costUsd < refCostUsd && p.quality > 0);
  const frontier = paretoFrontier2D(valid);
  if (frontier.length === 0) return 0;

  let hv = 0;
  let prevQ = 0;
  for (const p of frontier) {
    const width = refCostUsd - p.costUsd;
    const height = p.quality - prevQ;
    if (width > 0 && height > 0) hv += width * height;
    prevQ = Math.max(prevQ, p.quality);
  }
  return hv;
}
