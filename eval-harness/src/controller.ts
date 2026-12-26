import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Engine, IDLE_REMINDER_LIMIT } from '../../playbook-engine/src/engine.ts';
import type { CompletionReply, Harness, Launch, SessionId, SessionStatus } from '../../playbook-engine/src/harness.ts';
import { inspectOutputs } from '../../playbook-engine/src/accept.ts';
import type { Playbook, Step } from '../../playbook-engine/src/playbook.ts';
import { type Execution, type State, stateFromJson, stateToJson } from '../../playbook-engine/src/state.ts';
import { BudgetEnforcer } from './budget.ts';
import { diffTrees, snapshotWorktreeTree } from './sandbox.ts';
import type {
  AskUserPolicy,
  EvalTraceSidecar,
  ExecutionSidecar,
  TerminationReason,
  TimelineEvent,
  TrialOutcome,
} from './types.ts';

export const ZERO_HITL_DIRECTIVE = [
  'ZERO-HITL AUTONOMOUS MODE: No human operator is present.',
  'Whenever instructions ask you to consult the user, ask clarifying questions, seek option selection/design approval, or wait for human closure, instead make the most conservative evidence-backed decision autonomously,',
  'record your decision and rationale transparently in the artifact (explicitly labeled as an autonomous decision, never claiming human approval),',
  'and proceed to complete your work and publish the appropriate continuation or stopping artifact.',
].join(' ');

export const SOFT_BUDGET_WRAP_UP =
  'BUDGET WARNING (85% REACHED): Stop starting new investigations or loop passes. Consolidate your best verified work, write your required deliverable artifact(s), and request completion immediately.';

export const ASK_USER_BOUNCE_REPLY =
  'Autonomous eval mode: no human is available. Decide using repository/artifact evidence, document your assumptions transparently in the artifact, and proceed to complete this step.';

export interface ObservableHarness extends Harness {
  /** Optional hook so the controller can query whether an execution's session recorded read paths or ask_user calls. */
  getSessionEvents?: (id: SessionId) => {
    readPaths?: string[];
    askUserCalls?: { ts_ms: number; question: string; bounced: boolean }[];
  };
}

export interface ZeroHitlControllerOptions {
  trialId: string;
  playbook: Playbook;
  harness: ObservableHarness;
  budget: BudgetEnforcer;
  artifactsDir: string;
  historyDir: string;
  worktreeDir: string;
  repoDir?: string;
  executionJsonPath: string;
  seeds: { role: string; path: string }[];
  slug: string;
  ticketPath: string;
  askUserPolicy: AskUserPolicy;
  promptExtra?: string;
  tickIntervalMs?: number;
  nudgeExhaustGraceMs?: number;
  now?: () => number;
  /** Optional step hook (used in virtual-clock fixture tests to advance clock between ticks). */
  onTickIdle?: () => void;
  /** Optional override for Engine live-session concurrency (e.g. 1 for single-slot local servers to avoid KV-cache thrashing). */
  maxLiveSessions?: number;
  /** Disable git worktree snapshotting (for pure non-git fixture directories). */
  disableGitSnapshots?: boolean;
}

export interface ControllerRunResult {
  outcome: TrialOutcome;
  state: State;
  trace: EvalTraceSidecar;
  timeline: TimelineEvent[];
  stepDiffs: Record<string, string>;
}

/**
 * Headless zero-HITL controller around `playbook-engine` `Engine`:
 * - Keeps product invariants in `playbook-engine/` untouched.
 * - Enables `autoApproveAll: () => true` + auto-continues settled endpoints (`e.ready?.endpoint`).
 * - Captures high-resolution `timeline.jsonl` & `eval-trace.json` (timestamps, pre/post worktrees, completion attempts).
 * - Enforces hard run-level termination on budget caps, `IDLE_REMINDER_LIMIT` exhaustion, ask_user bounce exhaustion,
 *   failed executions, ambiguities, and blocked collections.
 */
export class ZeroHitlController {
  readonly #opts: ZeroHitlControllerOptions;
  readonly #now: () => number;
  readonly #startedMono = performance.now();
  readonly #timeline: TimelineEvent[] = [];
  readonly #sidecars = new Map<string, ExecutionSidecar>();
  readonly #stepMap: Map<string, Step>;
  readonly #exhaustedSince = new Map<string, number>();
  readonly #stepDiffs: Record<string, string> = {};
  #softWarnedAtMs: number | undefined;

  constructor(opts: ZeroHitlControllerOptions) {
    this.#opts = opts;
    this.#now = opts.now ?? Date.now;
    this.#stepMap = new Map(opts.playbook.steps.map((s) => [s.key, s]));
  }

  #emit(event: string, fields: Omit<TimelineEvent, 'ts_ms' | 'mono_ms' | 'event'> = {}): void {
    this.#timeline.push({
      ts_ms: this.#now(),
      mono_ms: Math.round((performance.now() - this.#startedMono) * 1000) / 1000,
      event,
      ...fields,
    });
  }

  #ensureSidecar(e: Execution): ExecutionSidecar {
    let sc = this.#sidecars.get(e.id);
    if (!sc) {
      const step = this.#stepMap.get(e.step);
      sc = {
        exec_id: e.id,
        step: e.step,
        depth: e.depth,
        is_coding_step: step?.isCodingStep ?? false,
        completion_attempts: [],
        ask_user_calls: [],
        reminder_events: [],
        read_paths: [],
      };
      this.#sidecars.set(e.id, sc);
    }
    return sc;
  }

  async run(): Promise<ControllerRunResult> {
    const startMs = this.#now();
    const budget = this.#opts.budget;
    const innerHarness = this.#opts.harness;
    const stepMap = this.#stepMap;
    const execPath = this.#opts.executionJsonPath;
    const controller = this;

    // Wrap Harness to record exact launch/prompt/completion/reminder/exit telemetry and preWorktree snapshots
    const wrappedHarness: Harness = {
      async start(launch: Launch): Promise<SessionId> {
        const execRecord = engine.state.executions.get(launch.executionId);
        const sc = execRecord ? controller.#ensureSidecar(execRecord) : controller.#sidecars.get(launch.executionId);
        if (sc) {
          if (sc.reserved_at_ms === undefined) sc.reserved_at_ms = controller.#now();
          sc.started_at_ms = controller.#now();
          sc.resolved_model = launch.model;
          sc.rendered_prompt_sha256 = createHash('sha256').update(launch.prompt).digest('hex');
          if (sc.is_coding_step && !controller.#opts.disableGitSnapshots) {
            const snap = snapshotWorktreeTree(
              controller.#opts.worktreeDir,
              `refs/alinery/eval-pre/${controller.#opts.slug}/${launch.executionId}`,
            );
            sc.pre_worktree_tree = snap.tree;
          }
        }
        const wrappedLaunch: Launch = {
          ...launch,
          async requestCompletion(): Promise<CompletionReply> {
            const reply = await launch.requestCompletion();
            const target = controller.#sidecars.get(launch.executionId);
            if (target) {
              target.completion_attempts.push({
                ts_ms: controller.#now(),
                outcome: reply.kind,
                ...(reply.kind === 'rejected' ? { problems: reply.problems } : {}),
                ...(reply.kind === 'accepted' ? { published: reply.published } : {}),
                ...(reply.kind === 'ready' ? { endpoint: reply.endpoint } : {}),
              });
              if (reply.kind === 'ready') target.ready_at_ms = controller.#now();
              if (reply.kind === 'accepted') target.accepted_at_ms = controller.#now();
            }
            controller.#emit('completion_request', {
              exec_id: launch.executionId,
              step: launch.step,
              detail: { outcome: reply.kind },
            });
            return reply;
          },
        };
        const sessionId = await innerHarness.start(wrappedLaunch);
        controller.#emit('session_started', {
          exec_id: launch.executionId,
          session_id: sessionId,
          step: launch.step,
        });
        return sessionId;
      },

      resume(id: SessionId, launch: Launch): Promise<SessionId> {
        return innerHarness.resume(id, launch);
      },

      status(id: SessionId): Promise<SessionStatus> {
        return innerHarness.status(id);
      },

      async send(id: SessionId, text: string, onlyIfIdle?: () => boolean): Promise<void> {
        await innerHarness.send(id, text, onlyIfIdle);
        // Track engine idle reminders distinctly
        const owner = [...controller.#sidecars.values()].find((sc) =>
          engine.state.executions.get(sc.exec_id)?.sessionId === id,
        );
        if (owner && onlyIfIdle) {
          const exec = engine.state.executions.get(owner.exec_id);
          const step = exec ? stepMap.get(exec.step) : undefined;
          const outputsReady = exec && step ? inspectOutputs(exec.outDir, step.outputs).ok : false;
          const kind = outputsReady ? 'idle_outputs_ready' : 'stall_outputs_missing';
          owner.reminder_events.push({ ts_ms: controller.#now(), kind });
          controller.#emit('idle_reminder_sent', {
            exec_id: owner.exec_id,
            session_id: id,
            step: owner.step,
            detail: { kind },
          });
        }
      },

      async stop(id: SessionId): Promise<void> {
        await innerHarness.stop(id);
        controller.#emit('session_stopped', { session_id: id });
      },
    };

    const combinedPromptExtra = [ZERO_HITL_DIRECTIVE, this.#opts.promptExtra ?? ''].filter(Boolean).join('\n\n');

    const engine = Engine.open({
      playbook: this.#opts.playbook,
      harness: wrappedHarness,
      load: () => {
        if (!existsSync(execPath)) return undefined;
        return stateFromJson(JSON.parse(readFileSync(execPath, 'utf8')));
      },
      save: (state: State) => {
        writeFileSync(execPath, JSON.stringify(stateToJson(state), null, 2) + '\n', 'utf8');
      },
      historyDir: this.#opts.historyDir,
      artifactsDir: this.#opts.artifactsDir,
      cwd: this.#opts.worktreeDir,
      maxLiveSessions: () => this.#opts.maxLiveSessions ?? budget.limits.max_live_sessions,
      autoApproveAll: () => true,
      now: this.#now,
      stepTokens: () =>
        budget.softWarned
          ? { PROMPT_EXTRA: `${combinedPromptExtra}\n\n${SOFT_BUDGET_WRAP_UP}` }
          : undefined,
      recordWorktree: this.#opts.disableGitSnapshots
        ? undefined
        : (execution: Execution) => {
            const snap = snapshotWorktreeTree(
              this.#opts.worktreeDir,
              `refs/alinery/executions/${this.#opts.slug}/${execution.id}`,
            );
            const sc = this.#sidecars.get(execution.id);
            if (sc) {
              sc.post_worktree_tree = snap.tree;
              if (sc.pre_worktree_tree && this.#opts.repoDir) {
                this.#stepDiffs[execution.id] = diffTrees(this.#opts.repoDir, sc.pre_worktree_tree, snap.tree);
              }
            }
            return snap;
          },
      tokens: {
        TICKET_FILE: this.#opts.ticketPath,
        TASK_NAME: this.#opts.slug,
        TASK_SLUG: this.#opts.slug,
        WORKTREE: this.#opts.worktreeDir,
        PROMPT_EXTRA: combinedPromptExtra,
      },
    });

    this.#emit('trial_started', { detail: { playbook: this.#opts.playbook.key } });
    if (engine.state.seeds.length === 0) {
      engine.seed(this.#opts.seeds);
      await engine.flush();
    }

    const seenExecIds = new Set<string>();
    const prevStatuses = new Map<string, Execution['status']>();
    const tickInterval = this.#opts.tickIntervalMs ?? 20;
    const nudgeGraceMs = this.#opts.nudgeExhaustGraceMs ?? 15_000;

    let terminationReason: TerminationReason = 'completed';
    let errorMessage: string | undefined;

    try {
      for (;;) {
        await engine.tick();

        // Sync sidecars & record newly reserved executions into budget enforcer
        for (const e of engine.state.executions.values()) {
          const sc = this.#ensureSidecar(e);
          if (!seenExecIds.has(e.id)) {
            seenExecIds.add(e.id);
            sc.reserved_at_ms = this.#now();
            budget.recordExecution(e.step);
            this.#emit('execution_reserved', { exec_id: e.id, step: e.step, detail: { depth: e.depth } });
          }
          const prev = prevStatuses.get(e.id);
          if (prev !== e.status) {
            prevStatuses.set(e.id, e.status);
            sc.status = e.status;
            if (e.status === 'done') sc.exited_at_ms = this.#now();
            if (e.status === 'failed') sc.failed_at_ms = this.#now();
            this.#emit('execution_status', {
              exec_id: e.id,
              session_id: e.sessionId ?? undefined,
              step: e.step,
              detail: { from: prev ?? null, to: e.status, failure: e.failure },
            });
          }
          if (e.sessionId && innerHarness.getSessionEvents) {
            const ev = innerHarness.getSessionEvents(e.sessionId);
            if (ev.readPaths && ev.readPaths.length > 0) sc.read_paths = [...new Set([...sc.read_paths, ...ev.readPaths])];
            if (ev.askUserCalls && ev.askUserCalls.length > 0) {
              for (const call of ev.askUserCalls) {
                if (!sc.ask_user_calls.some((c) => c.ts_ms === call.ts_ms && c.question === call.question)) {
                  sc.ask_user_calls.push(call);
                }
              }
            }
          }
        }

        // Check budget limits (hard stop & 85% soft warning)
        const budgetCheck = budget.check();
        if (budgetCheck.exceeded) {
          terminationReason = budgetCheck.reason!;
          errorMessage = budgetCheck.detail;
          this.#emit('budget_exceeded', { detail: { reason: terminationReason, message: errorMessage } });
          await this.#stopAllLive(engine, innerHarness);
          break;
        }
        if (budgetCheck.softWarning) {
          budget.markSoftWarned(budgetCheck.softReason);
          this.#softWarnedAtMs = this.#now();
          this.#emit('budget_soft_warning', { detail: { reason: budgetCheck.softReason } });
          for (const e of engine.state.executions.values()) {
            if (e.status === 'live' && e.sessionId) {
              try {
                await innerHarness.send(e.sessionId, SOFT_BUDGET_WRAP_UP);
              } catch {
                // Best effort; session may already be finishing
              }
            }
          }
        }

        // Auto-continue settled endpoint executions (Gap #2 fix without altering engine.ts invariant)
        let advancedEndpoint = false;
        for (const e of engine.state.executions.values()) {
          if (e.status === 'live' && e.sessionId && e.ready?.endpoint) {
            const st = await innerHarness.status(e.sessionId);
            if (st.kind === 'idle') {
              const reply = await engine.continueReviewed(e.id, e.sessionId, e.ready.revision);
              const sc = this.#sidecars.get(e.id);
              if (sc && reply.kind === 'accepted') sc.accepted_at_ms = this.#now();
              this.#emit('endpoint_auto_continued', {
                exec_id: e.id,
                session_id: e.sessionId,
                step: e.step,
                detail: { outcome: reply.kind },
              });
              advancedEndpoint = true;
            }
          }
        }
        if (advancedEndpoint) continue;

        // Check ask_user bounce exhaustion (Gap #1) and waiting sessions
        let askUserExhausted: Execution | undefined;
        for (const e of engine.state.executions.values()) {
          if (e.status !== 'live' || !e.sessionId) continue;
          const sc = this.#sidecars.get(e.id);
          if (sc && sc.ask_user_calls.length > budget.limits.max_ask_user_bounces) {
            askUserExhausted = e;
            break;
          }
          const st = await innerHarness.status(e.sessionId);
          if (st.kind === 'waiting') {
            if (this.#opts.askUserPolicy === 'bounce' && sc && sc.ask_user_calls.length < budget.limits.max_ask_user_bounces) {
              sc.ask_user_calls.push({ ts_ms: this.#now(), question: '(waiting_for_input)', bounced: true });
              await innerHarness.send(e.sessionId, ASK_USER_BOUNCE_REPLY);
              this.#emit('ask_user_bounced', { exec_id: e.id, session_id: e.sessionId, step: e.step });
            } else {
              askUserExhausted = e;
              break;
            }
          }
        }
        if (askUserExhausted) {
          terminationReason = 'stalled_ask_user';
          errorMessage = `execution ${askUserExhausted.id} (${askUserExhausted.step}) exceeded ask_user bounce cap`;
          this.#emit('stalled_ask_user', { exec_id: askUserExhausted.id, step: askUserExhausted.step });
          await this.#stopAllLive(engine, innerHarness);
          break;
        }

        // Check idle reminder exhaustion (Gap #4)
        let nudgesExhausted: Execution | undefined;
        for (const e of engine.state.executions.values()) {
          if (e.status !== 'live' || !e.sessionId || e.ready || e.receipt) {
            this.#exhaustedSince.delete(e.id);
            continue;
          }
          if ((e.reminders ?? 0) >= IDLE_REMINDER_LIMIT) {
            const st = await innerHarness.status(e.sessionId);
            if (st.kind === 'idle') {
              const since = this.#exhaustedSince.get(e.id);
              if (since === undefined) {
                this.#exhaustedSince.set(e.id, this.#now());
              } else if (this.#now() - since >= nudgeGraceMs) {
                nudgesExhausted = e;
                break;
              }
            } else {
              this.#exhaustedSince.delete(e.id);
            }
          }
        }
        if (nudgesExhausted) {
          terminationReason = 'stalled_nudges_exhausted';
          errorMessage = `execution ${nudgesExhausted.id} (${nudgesExhausted.step}) stayed idle after ${IDLE_REMINDER_LIMIT} reminders`;
          this.#emit('stalled_nudges_exhausted', { exec_id: nudgesExhausted.id, step: nudgesExhausted.step });
          await this.#stopAllLive(engine, innerHarness);
          break;
        }

        // Check quiescent terminal condition.
        // Because Engine.#requestShutdowns() marks an execution `done` asynchronously via stop().then()
        // AFTER #reserve() already ran in that tick, confirm quiescence with one extra engine.tick()
        // before concluding no downstream work can be scheduled.
        let allExecs = [...engine.state.executions.values()];
        let active = allExecs.filter((e) => e.status === 'reserved' || e.status === 'live' || e.status === 'finishing');
        if (active.length === 0) {
          await engine.tick();
          allExecs = [...engine.state.executions.values()];
          active = allExecs.filter((e) => e.status === 'reserved' || e.status === 'live' || e.status === 'finishing');
        }
        if (active.length === 0) {
          const diag = engine.diagnose();
          if (allExecs.some((e) => e.status === 'failed')) {
            terminationReason = 'stalled_failed_execution';
            const firstFailed = allExecs.find((e) => e.status === 'failed')!;
            errorMessage = `${firstFailed.id} (${firstFailed.step}): ${firstFailed.failure ?? 'failed'}`;
          } else if (diag.ambiguities.length > 0) {
            terminationReason = 'stalled_ambiguity';
            errorMessage = `unresolved ambiguity on step ${diag.ambiguities[0].step}`;
          } else if (diag.blocked.length > 0) {
            terminationReason = 'stalled_blocked';
            errorMessage = `blocked step ${diag.blocked[0].step}: ${diag.blocked[0].reason}`;
          } else {
            terminationReason = 'completed';
          }
          break;
        }

        this.#opts.onTickIdle?.();
        if (tickInterval > 0) {
          await new Promise((r) => setTimeout(r, tickInterval));
        } else {
          await new Promise((r) => setImmediate(r));
        }
      }
    } catch (err) {
      terminationReason = 'error';
      errorMessage = err instanceof Error ? err.message : String(err);
      this.#emit('controller_error', { detail: { message: errorMessage } });
      await this.#stopAllLive(engine, innerHarness);
    }

    await engine.flush();
    const diag = engine.diagnose();
    const allExecs = [...engine.state.executions.values()];
    const askUserCount = [...this.#sidecars.values()].reduce((sum, s) => sum + s.ask_user_calls.length, 0);
    const idleRemindersCount = allExecs.reduce((sum, e) => sum + (e.reminders ?? 0), 0);

    const outcome: TrialOutcome = {
      status: terminationReason === 'completed' ? 'ok' : terminationReason === 'error' ? 'error' : 'terminated',
      termination_reason: terminationReason,
      duration_ms: Math.max(0, this.#now() - startMs),
      usage: budget.totals,
      execution_count: allExecs.length,
      done_count: allExecs.filter((e) => e.status === 'done').length,
      failed_count: allExecs.filter((e) => e.status === 'failed').length,
      ambiguities: diag.ambiguities,
      blocked: diag.blocked,
      ask_user_count: askUserCount,
      idle_reminders_count: idleRemindersCount,
      ...(errorMessage ? { error_message: errorMessage } : {}),
    };

    this.#emit('trial_finished', { detail: { status: outcome.status, reason: terminationReason } });

    const trace: EvalTraceSidecar = {
      schema_version: '1.0',
      trial_id: this.#opts.trialId,
      ask_user_policy: this.#opts.askUserPolicy,
      ...(this.#softWarnedAtMs !== undefined ? { soft_warning_sent_at_ms: this.#softWarnedAtMs } : {}),
      executions: Object.fromEntries(this.#sidecars.entries()),
    };

    return {
      outcome,
      state: engine.state,
      trace,
      timeline: this.#timeline,
      stepDiffs: this.#stepDiffs,
    };
  }

  async #stopAllLive(engine: Engine, harness: Harness): Promise<void> {
    for (const e of engine.state.executions.values()) {
      if ((e.status === 'live' || e.status === 'finishing') && e.sessionId) {
        try {
          await harness.stop(e.sessionId);
        } catch {
          // Best-effort shutdown on forced termination
        }
      }
    }
  }
}
