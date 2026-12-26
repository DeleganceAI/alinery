import { IDLE_REMINDER_LIMIT } from '../../../playbook-engine/src/engine.ts';
import type { Playbook } from '../../../playbook-engine/src/playbook.ts';
import { type Execution, type Occurrence, occurrences, stateFromJson, type StateJson } from '../../../playbook-engine/src/state.ts';
import type { EvalTraceSidecar, TrialOutcome, UsageBundle } from '../types.ts';

export interface StepDiagnostics {
  step: string;
  executions: number;
  done: number;
  failed: number;
  first_try_acceptances: number;
  rejection_count: number;
  rejection_reasons: Record<string, number>;
  ask_user_calls: number;
  idle_reminders: number;
  tokens: number;
  usd_cost: number;
  cost_share: number;
  avg_duration_ms: number;
  coding_queue_wait_ms: number;
}

export interface TraceDiagnosticsReport {
  playbook_key: string;
  execution_count: number;
  done_count: number;
  failed_count: number;
  first_try_acceptance_rate: number;
  rejection_count: number;
  reminder_hist: { zero: number; one: number; exhausted: number };
  reminder_exhaustion_rate: number;
  ask_user_call_rate: number;
  unconfirmed_exit_rate: number;
  runtime_ambiguity_count: number;
  runtime_blocked_count: number;
  unreached_steps: string[];
  iterations_by_step: Record<string, number>;
  dual_branch_violation_count: number;
  fanout_families: { origin: string; cardinality: number; straggler_ratio: number | null }[];
  coding_queue_wait_ms: number;
  assigned_input_read_rate: number | null;
  artifact_bloat_ratio: number | null;
  input_hash_integrity_rate: number | null;
  wasted_token_share: number;
  by_step: Record<string, StepDiagnostics>;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Compute engine-generic FAM inner trace diagnostics from `execution.json`,
 * `eval-trace.json`, `usage.json`, `outcome.json`, and the `Playbook`.
 */
export function computeTraceDiagnostics(input: {
  playbook: Playbook;
  stateJson: StateJson;
  trace: EvalTraceSidecar;
  usage: UsageBundle;
  outcome: TrialOutcome;
}): TraceDiagnosticsReport {
  const { playbook, stateJson, trace, usage, outcome } = input;
  const state = stateFromJson(stateJson);
  const execs = [...state.executions.values()];
  const stepByKey = new Map(playbook.steps.map((s) => [s.key, s]));
  const occById = new Map<string, Occurrence>(occurrences(state).map((o) => [o.id, o]));

  let acceptedCount = 0;
  let firstTryAccepted = 0;
  let totalRejections = 0;
  const reminderHist = { zero: 0, one: 0, exhausted: 0 };
  let execsWithAskUser = 0;
  let unconfirmedCount = 0;
  let dualBranchViolations = 0;
  let totalCodingWaitMs = 0;

  let assignedInputsTotal = 0;
  let assignedInputsRead = 0;
  let consumedBytesTotal = 0;
  let publishedBytesTotal = 0;
  let hashChecksTotal = 0;
  let hashChecksMatched = 0;

  // Map published occurrence id -> producer published sha256 for integrity verification
  const producerSha = new Map<string, string>();
  for (const e of execs) {
    for (const rec of e.manifest?.published ?? []) {
      if (rec.sha256) producerSha.set(rec.occurrence, rec.sha256);
    }
  }

  const byStep: Record<string, StepDiagnostics> = {};
  const stepDurations = new Map<string, number[]>();
  const iterationsByStep: Record<string, number> = {};
  const totalCost = usage.totals.usd_cost;

  for (const e of execs) {
    iterationsByStep[e.step] = (iterationsByStep[e.step] ?? 0) + 1;
    const sc = trace.executions[e.id];
    const stepDef = stepByKey.get(e.step);

    if (!byStep[e.step]) {
      byStep[e.step] = {
        step: e.step,
        executions: 0,
        done: 0,
        failed: 0,
        first_try_acceptances: 0,
        rejection_count: 0,
        rejection_reasons: {},
        ask_user_calls: 0,
        idle_reminders: 0,
        tokens: usage.by_step[e.step]?.total_tokens ?? 0,
        usd_cost: usage.by_step[e.step]?.usd_cost ?? 0,
        cost_share: totalCost > 0 ? (usage.by_step[e.step]?.usd_cost ?? 0) / totalCost : 0,
        avg_duration_ms: 0,
        coding_queue_wait_ms: 0,
      };
    }
    const sd = byStep[e.step];
    sd.executions += 1;
    if (e.status === 'done') sd.done += 1;
    if (e.status === 'failed') sd.failed += 1;
    if (e.unconfirmed) unconfirmedCount += 1;

    const rem = e.reminders ?? 0;
    sd.idle_reminders += rem;
    if (rem === 0) reminderHist.zero += 1;
    else if (rem === 1) reminderHist.one += 1;
    else if (rem >= IDLE_REMINDER_LIMIT) reminderHist.exhausted += 1;

    if (sc) {
      const rejections = sc.completion_attempts.filter((a) => a.outcome === 'rejected');
      totalRejections += rejections.length;
      sd.rejection_count += rejections.length;
      for (const r of rejections) {
        for (const p of r.problems ?? ['unknown']) {
          sd.rejection_reasons[p] = (sd.rejection_reasons[p] ?? 0) + 1;
        }
      }
      if (e.receipt) {
        acceptedCount += 1;
        if (rejections.length === 0) {
          firstTryAccepted += 1;
          sd.first_try_acceptances += 1;
        }
      }
      if (sc.ask_user_calls.length > 0) {
        execsWithAskUser += 1;
        sd.ask_user_calls += sc.ask_user_calls.length;
      }
      if (sc.started_at_ms !== undefined && sc.exited_at_ms !== undefined) {
        const list = stepDurations.get(e.step) ?? [];
        list.push(Math.max(0, sc.exited_at_ms - sc.started_at_ms));
        stepDurations.set(e.step, list);
      }
      if (sc.is_coding_step && sc.reserved_at_ms !== undefined && sc.started_at_ms !== undefined) {
        const wait = Math.max(0, sc.started_at_ms - sc.reserved_at_ms);
        totalCodingWaitMs += wait;
        sd.coding_queue_wait_ms += wait;
      }

      // Assigned input read fidelity
      const boundPaths = Object.values(e.inputs)
        .flat()
        .map((id) => occById.get(id)?.path)
        .filter((p): p is string => Boolean(p));
      if (boundPaths.length > 0) {
        assignedInputsTotal += boundPaths.length;
        const readSet = new Set(sc.read_paths);
        for (const p of boundPaths) {
          if (readSet.has(p)) assignedInputsRead += 1;
        }
      }
    }

    // Dual-branch publication check: if a step declares >=2 exact optional outputs (e.g. continuation + stopping report)
    // and published more than one exclusive branch simultaneously (heuristic: both a loop trigger and a terminal report).
    if (stepDef && e.receipt && e.receipt.length >= 2) {
      const exactOptional = stepDef.outputs.filter((o) => !o.path.includes('*') && !o.required).map((o) => o.path);
      const publishedExactOpt = e.receipt.filter((o) => exactOptional.includes(o.role));
      // Flag when a step publishes both a role consumed by an earlier step AND a terminal-looking report role
      const roles = new Set(publishedExactOpt.map((o) => o.role));
      const hasLoopOut = [...roles].some((r) => playbook.steps.some((s) => s.inputs.some((i) => i.path === r)));
      const hasTerminalOut = [...roles].some((r) => !playbook.steps.some((s) => s.inputs.some((i) => i.path === r)));
      if (hasLoopOut && hasTerminalOut) dualBranchViolations += 1;
    }

    // Artifact bloat & input hash integrity
    for (const c of e.manifest?.consumed ?? []) {
      if (c.size !== undefined) consumedBytesTotal += c.size;
      const expectedSha = producerSha.get(c.occurrence);
      if (expectedSha && c.sha256) {
        hashChecksTotal += 1;
        if (expectedSha === c.sha256) hashChecksMatched += 1;
      }
    }
    for (const p of e.manifest?.published ?? []) {
      if (p.size !== undefined) publishedBytesTotal += p.size;
    }
  }

  for (const [step, list] of stepDurations) {
    if (byStep[step] && list.length > 0) {
      byStep[step].avg_duration_ms = Math.round(list.reduce((a, b) => a + b, 0) / list.length);
    }
  }

  // Fan-out families grouped by `origin`
  const byOrigin = new Map<string, Execution[]>();
  for (const e of execs) {
    if (!e.origin) continue;
    const list = byOrigin.get(e.origin) ?? [];
    list.push(e);
    byOrigin.set(e.origin, list);
  }
  const fanoutFamilies = [...byOrigin.entries()].map(([origin, members]) => {
    const durs = members
      .map((m) => {
        const sc = trace.executions[m.id];
        return sc?.started_at_ms !== undefined && sc?.exited_at_ms !== undefined
          ? Math.max(1, sc.exited_at_ms - sc.started_at_ms)
          : null;
      })
      .filter((d): d is number => d !== null);
    const med = median(durs);
    const straggler = durs.length >= 2 && med > 0 ? Math.round((Math.max(...durs) / med) * 1000) / 1000 : null;
    return { origin, cardinality: members.length, straggler_ratio: straggler };
  });

  // Wasted token share: tokens burned in failed executions
  const failedSessionIds = new Set(execs.filter((e) => e.status === 'failed').map((e) => e.sessionId).filter(Boolean));
  let wastedTokens = 0;
  for (const sid of failedSessionIds) {
    if (sid) wastedTokens += usage.by_session[sid]?.total_tokens ?? 0;
  }

  const reachedSteps = new Set(execs.map((e) => e.step));
  const unreachedSteps = playbook.steps.filter((s) => !reachedSteps.has(s.key)).map((s) => s.key);
  const nExecs = execs.length;

  return {
    playbook_key: playbook.key,
    execution_count: nExecs,
    done_count: execs.filter((e) => e.status === 'done').length,
    failed_count: execs.filter((e) => e.status === 'failed').length,
    first_try_acceptance_rate: acceptedCount > 0 ? firstTryAccepted / acceptedCount : 0,
    rejection_count: totalRejections,
    reminder_hist: reminderHist,
    reminder_exhaustion_rate: nExecs > 0 ? reminderHist.exhausted / nExecs : 0,
    ask_user_call_rate: nExecs > 0 ? execsWithAskUser / nExecs : 0,
    unconfirmed_exit_rate: nExecs > 0 ? unconfirmedCount / nExecs : 0,
    runtime_ambiguity_count: outcome.ambiguities.length,
    runtime_blocked_count: outcome.blocked.length,
    unreached_steps: unreachedSteps,
    iterations_by_step: iterationsByStep,
    dual_branch_violation_count: dualBranchViolations,
    fanout_families: fanoutFamilies,
    coding_queue_wait_ms: totalCodingWaitMs,
    assigned_input_read_rate: assignedInputsTotal > 0 ? assignedInputsRead / assignedInputsTotal : null,
    artifact_bloat_ratio:
      consumedBytesTotal > 0 ? Math.round((publishedBytesTotal / consumedBytesTotal) * 1000) / 1000 : null,
    input_hash_integrity_rate: hashChecksTotal > 0 ? hashChecksMatched / hashChecksTotal : null,
    wasted_token_share: usage.totals.total_tokens > 0 ? wastedTokens / usage.totals.total_tokens : 0,
    by_step: byStep,
  };
}
