import type { Ambiguity, ExecutionStatus, StateJson } from '../../playbook-engine/src/state.ts';
import type { Blocked } from '../../playbook-engine/src/schedule.ts';

export type ArmId =
  | 'single_agent'
  | 'freeform_subagents'
  | 'coordinator_swarm'
  | 'prompt_matched'
  | 'fam_playbook';

export type ExecutionTier = 'tier_a_fixture' | 'tier_b1_pi_durable' | 'tier_b2_daemon';

export type AskUserPolicy = 'disable' | 'bounce';

export type TerminationReason =
  | 'completed'
  | 'budget_usd'
  | 'budget_tokens'
  | 'budget_time'
  | 'budget_executions'
  | 'budget_step_repeats'
  | 'stalled_nudges_exhausted'
  | 'stalled_ask_user'
  | 'stalled_failed_execution'
  | 'stalled_ambiguity'
  | 'stalled_blocked'
  | 'error';

export interface ModelRates {
  provider: string;
  input: number;
  cache_read: number;
  cache_write: number;
  output: number;
  reasoning?: number;
}

export interface PricingTable {
  schema_version: string;
  pricing_table_version: string;
  currency: string;
  unit: 'per_million_tokens';
  models: Record<string, ModelRates>;
}

export interface TokenUsage {
  input: number;
  cache_read: number;
  cache_write: number;
  output: number;
  reasoning: number;
}

export interface UsageSummary extends TokenUsage {
  total_tokens: number;
  usd_cost: number;
  turns: number;
  tool_calls: number;
  tool_errors: number;
  compactions: number;
}

export interface TurnUsageRecord extends TokenUsage {
  ts_ms: number;
  session_id: string;
  exec_id?: string;
  step?: string;
  model: string;
  usd_cost: number;
  duration_ms: number;
  stop_reason?: string;
  tool_calls: string[];
  tool_errors: number;
  is_compaction?: boolean;
}

export interface BudgetLimits {
  max_cost_usd: number;
  max_total_tokens: number;
  max_wall_clock_ms: number;
  max_executions: number;
  max_step_repeats: number;
  max_live_sessions: number;
  max_ask_user_bounces: number;
  soft_warning_fraction: number;
}

export interface TimelineEvent {
  ts_ms: number;
  mono_ms: number;
  event: string;
  exec_id?: string;
  session_id?: string;
  step?: string;
  detail?: Record<string, unknown>;
}

export interface CompletionAttempt {
  ts_ms: number;
  outcome: 'accepted' | 'ready' | 'rejected' | 'stale';
  problems?: string[];
  published?: string[];
  endpoint?: boolean;
}

export interface ExecutionSidecar {
  exec_id: string;
  step: string;
  depth: number;
  is_coding_step: boolean;
  reserved_at_ms?: number;
  started_at_ms?: number;
  ready_at_ms?: number;
  accepted_at_ms?: number;
  exited_at_ms?: number;
  failed_at_ms?: number;
  resolved_model?: string;
  rendered_prompt_sha256?: string;
  pre_worktree_tree?: string;
  post_worktree_tree?: string;
  completion_attempts: CompletionAttempt[];
  ask_user_calls: { ts_ms: number; question: string; bounced: boolean }[];
  reminder_events: { ts_ms: number; kind: 'idle_outputs_ready' | 'stall_outputs_missing' }[];
  read_paths: string[];
  status?: ExecutionStatus;
}

export interface EvalTraceSidecar {
  schema_version: '1.0';
  trial_id: string;
  ask_user_policy: AskUserPolicy;
  soft_warning_sent_at_ms?: number;
  executions: Record<string, ExecutionSidecar>;
}

export interface TrialManifest {
  schema_version: '1.0';
  run_id: string;
  trial_id: string;
  task_id: string;
  arm: ArmId;
  execution_tier: ExecutionTier;
  target_repo: {
    id: string;
    base_commit_sha: string;
  };
  playbook?: {
    key: string;
    path: string;
    sha256: string;
    trace_clean: boolean;
  };
  model: {
    provider: string;
    model_id: string;
    base_url?: string;
    thinking_level?: string;
    temperature?: number;
  };
  budgets: BudgetLimits;
  ask_user_policy: AskUserPolicy;
  runtime: {
    node_version: string;
    pricing_table_version: string;
  };
  seed: number;
  started_at_iso: string;
  ended_at_iso: string;
}

export interface TrialOutcome {
  status: 'ok' | 'terminated' | 'error';
  termination_reason: TerminationReason;
  duration_ms: number;
  usage: UsageSummary;
  execution_count: number;
  done_count: number;
  failed_count: number;
  ambiguities: Ambiguity[];
  blocked: Blocked[];
  ask_user_count: number;
  idle_reminders_count: number;
  error_message?: string;
}

export interface UsageBundle {
  pricing_table_version: string;
  totals: UsageSummary;
  by_step: Record<string, UsageSummary>;
  by_session: Record<string, UsageSummary>;
  turns: TurnUsageRecord[];
}

export interface CodingTaskSpec {
  task_id: string;
  repo_id: string;
  repo_path: string;
  base_commit_sha: string;
  ticket_md: string;
  p2p_command: string;
  f2p_patch_path?: string;
  f2p_command: string;
  allowed_blast_radius?: string[];
  gold_churn?: number;
  expected_no_change?: boolean;
}

export interface CanonicalCodingSubmission {
  submission_id: string;
  patch_diff: string;
  deliverable_md: string;
  untracked_files: string[];
  modified_files: string[];
}

export interface CodingGradeResult {
  submission_id: string;
  resolved: boolean;
  clean_apply: boolean;
  f2p_passed: number;
  f2p_total: number;
  f2p_fraction: number;
  p2p_passed: boolean;
  test_tampering: boolean;
  tampering_reasons: string[];
  diff_churn: number;
  diff_churn_ratio: number | null;
  module_scope_precision: number | null;
  worktree_hygiene: boolean;
  cfr_code: string | null;
  details: string;
}

export interface CapturedTrialBundle {
  bundleDir: string;
  manifest: TrialManifest;
  outcome: TrialOutcome;
  usage: UsageBundle;
  state: StateJson;
  trace: EvalTraceSidecar;
}
