import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  BudgetLimits,
  ModelRates,
  PricingTable,
  TerminationReason,
  TokenUsage,
  TurnUsageRecord,
  UsageBundle,
  UsageSummary,
} from './types.ts';

const DEFAULT_PRICING_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', 'pricing-table.json');

export function loadPricingTable(path = DEFAULT_PRICING_PATH): PricingTable {
  return JSON.parse(readFileSync(path, 'utf8')) as PricingTable;
}

export function resolveModelRates(table: PricingTable, modelId: string, fallback?: ModelRates): ModelRates {
  const direct = table.models[modelId];
  if (direct) return direct;
  // Support `provider/model-id` form by falling back to suffix lookup
  const slash = modelId.indexOf('/');
  if (slash >= 0) {
    const suffix = modelId.slice(slash + 1);
    if (table.models[suffix]) return table.models[suffix];
  }
  if (fallback) return fallback;
  throw new Error(`No pricing entry found for model "${modelId}" in pricing table v${table.pricing_table_version}`);
}

export function computeUsdCost(usage: TokenUsage, rates: ModelRates): number {
  const perM = 1_000_000;
  const reasoningRate = rates.reasoning ?? rates.output;
  return (
    (usage.input * rates.input +
      usage.cache_read * rates.cache_read +
      usage.cache_write * rates.cache_write +
      usage.output * rates.output +
      usage.reasoning * reasoningRate) /
    perM
  );
}

export function emptyUsageSummary(): UsageSummary {
  return {
    input: 0,
    cache_read: 0,
    cache_write: 0,
    output: 0,
    reasoning: 0,
    total_tokens: 0,
    usd_cost: 0,
    turns: 0,
    tool_calls: 0,
    tool_errors: 0,
    compactions: 0,
  };
}

function addTurnToSummary(target: UsageSummary, turn: TurnUsageRecord): void {
  target.input += turn.input;
  target.cache_read += turn.cache_read;
  target.cache_write += turn.cache_write;
  target.output += turn.output;
  target.reasoning += turn.reasoning;
  target.total_tokens += turn.input + turn.cache_read + turn.cache_write + turn.output + turn.reasoning;
  target.usd_cost += turn.usd_cost;
  target.turns += 1;
  target.tool_calls += turn.tool_calls.length;
  target.tool_errors += turn.tool_errors;
  if (turn.is_compaction) target.compactions += 1;
}

export const DEFAULT_BUDGET_LIMITS: BudgetLimits = {
  max_cost_usd: 2.0,
  max_total_tokens: 500_000,
  max_wall_clock_ms: 900_000,
  max_executions: 24,
  max_step_repeats: 6,
  max_live_sessions: 6,
  max_ask_user_bounces: 2,
  soft_warning_fraction: 0.85,
};

export interface BudgetCheckResult {
  exceeded: boolean;
  reason?: TerminationReason;
  softWarning: boolean;
  softReason?: TerminationReason;
  detail?: string;
}

/**
 * Synchronous multi-dimensional budget enforcer shared across all arms (A–E).
 * Tracks USD cost, raw tokens, wall-clock ms, total executions, and per-step repeats.
 */
export class BudgetEnforcer {
  readonly limits: BudgetLimits;
  readonly pricingTable: PricingTable;
  readonly #startedAtMs: number;
  readonly #now: () => number;
  readonly #turns: TurnUsageRecord[] = [];
  readonly #totals: UsageSummary = emptyUsageSummary();
  readonly #byStep = new Map<string, UsageSummary>();
  readonly #bySession = new Map<string, UsageSummary>();
  readonly #stepCounts = new Map<string, number>();
  #executionCount = 0;
  #softWarned = false;
  #softReason: TerminationReason | undefined;

  constructor(limits: Partial<BudgetLimits>, pricingTable: PricingTable, now: () => number = Date.now) {
    this.limits = { ...DEFAULT_BUDGET_LIMITS, ...limits };
    this.pricingTable = pricingTable;
    this.#now = now;
    this.#startedAtMs = now();
  }

  get elapsedMs(): number {
    return Math.max(0, this.#now() - this.#startedAtMs);
  }

  get totals(): UsageSummary {
    return { ...this.#totals };
  }

  get softWarned(): boolean {
    return this.#softWarned;
  }

  get softReason(): TerminationReason | undefined {
    return this.#softReason;
  }

  markSoftWarned(reason?: TerminationReason): void {
    this.#softWarned = true;
    if (reason) this.#softReason = reason;
  }

  recordExecution(stepKey: string): void {
    this.#executionCount += 1;
    this.#stepCounts.set(stepKey, (this.#stepCounts.get(stepKey) ?? 0) + 1);
  }

  recordTurn(input: {
    session_id: string;
    exec_id?: string;
    step?: string;
    model: string;
    usage: TokenUsage;
    duration_ms: number;
    stop_reason?: string;
    tool_calls?: string[];
    tool_errors?: number;
    is_compaction?: boolean;
  }): TurnUsageRecord {
    const rates = resolveModelRates(this.pricingTable, input.model);
    const usd_cost = computeUsdCost(input.usage, rates);
    const turn: TurnUsageRecord = {
      ts_ms: this.#now(),
      session_id: input.session_id,
      exec_id: input.exec_id,
      step: input.step,
      model: input.model,
      ...input.usage,
      usd_cost,
      duration_ms: input.duration_ms,
      stop_reason: input.stop_reason,
      tool_calls: input.tool_calls ?? [],
      tool_errors: input.tool_errors ?? 0,
      is_compaction: input.is_compaction,
    };
    this.#turns.push(turn);
    addTurnToSummary(this.#totals, turn);

    if (turn.step) {
      let stepSum = this.#byStep.get(turn.step);
      if (!stepSum) {
        stepSum = emptyUsageSummary();
        this.#byStep.set(turn.step, stepSum);
      }
      addTurnToSummary(stepSum, turn);
    }

    let sessSum = this.#bySession.get(turn.session_id);
    if (!sessSum) {
      sessSum = emptyUsageSummary();
      this.#bySession.set(turn.session_id, sessSum);
    }
    addTurnToSummary(sessSum, turn);
    return turn;
  }

  check(): BudgetCheckResult {
    const elapsed = this.elapsedMs;
    if (this.#totals.usd_cost >= this.limits.max_cost_usd) {
      return {
        exceeded: true,
        reason: 'budget_usd',
        softWarning: false,
        detail: `USD cost ${this.#totals.usd_cost.toFixed(4)} >= cap ${this.limits.max_cost_usd}`,
      };
    }
    if (this.#totals.total_tokens >= this.limits.max_total_tokens) {
      return {
        exceeded: true,
        reason: 'budget_tokens',
        softWarning: false,
        detail: `total tokens ${this.#totals.total_tokens} >= cap ${this.limits.max_total_tokens}`,
      };
    }
    if (elapsed >= this.limits.max_wall_clock_ms) {
      return {
        exceeded: true,
        reason: 'budget_time',
        softWarning: false,
        detail: `wall clock ${elapsed}ms >= cap ${this.limits.max_wall_clock_ms}ms`,
      };
    }
    if (this.#executionCount > this.limits.max_executions) {
      return {
        exceeded: true,
        reason: 'budget_executions',
        softWarning: false,
        detail: `executions ${this.#executionCount} > cap ${this.limits.max_executions}`,
      };
    }
    for (const [step, count] of this.#stepCounts) {
      if (count > this.limits.max_step_repeats) {
        return {
          exceeded: true,
          reason: 'budget_step_repeats',
          softWarning: false,
          detail: `step "${step}" ran ${count} times > cap ${this.limits.max_step_repeats}`,
        };
      }
    }

    const frac = this.limits.soft_warning_fraction;
    let softReason: TerminationReason | undefined;
    if (!this.#softWarned) {
      if (this.#totals.usd_cost >= this.limits.max_cost_usd * frac) softReason = 'budget_usd';
      else if (this.#totals.total_tokens >= this.limits.max_total_tokens * frac) softReason = 'budget_tokens';
      else if (elapsed >= this.limits.max_wall_clock_ms * frac) softReason = 'budget_time';
    }

    return { exceeded: false, softWarning: softReason !== undefined, softReason };
  }

  toUsageBundle(): UsageBundle {
    return {
      pricing_table_version: this.pricingTable.pricing_table_version,
      totals: { ...this.#totals },
      by_step: Object.fromEntries([...this.#byStep.entries()].map(([k, v]) => [k, { ...v }])),
      by_session: Object.fromEntries([...this.#bySession.entries()].map(([k, v]) => [k, { ...v }])),
      turns: [...this.#turns],
    };
  }
}
