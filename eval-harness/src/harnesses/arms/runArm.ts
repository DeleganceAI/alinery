import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Type } from '@earendil-works/pi-ai';
import { defineTool } from '@earendil-works/pi-durable';
import { parsePlaybookMd } from '../../../../playbook-engine/src/playbook-md.ts';
import { emptyState, stateToJson } from '../../../../playbook-engine/src/state.ts';
import { compilePlaybookToAblationPrompt } from '../../ablationCompiler.ts';
import { BudgetEnforcer } from '../../budget.ts';
import { SOFT_BUDGET_WRAP_UP, ZERO_HITL_DIRECTIVE, ZeroHitlController } from '../../controller.ts';
import { extractSqliteSessionReport } from '../../sqliteUsage.ts';
import type {
  ArmId,
  AskUserPolicy,
  EvalTraceSidecar,
  TerminationReason,
  TimelineEvent,
  TrialOutcome,
} from '../../types.ts';
import {
  type DurableSessionHandle,
  type LiveProviderConfig,
  openDurableSession,
  PiDurablePlaybookHarness,
} from '../piDurableRunner.ts';

export interface RunArmOptions {
  trialId: string;
  arm: ArmId;
  provider: LiveProviderConfig;
  budget: BudgetEnforcer;
  worktreeDir: string;
  repoDir: string;
  artifactsDir: string;
  historyDir: string;
  sessionsDir: string;
  taskDir: string;
  slug: string;
  ticketPath: string;
  askUserPolicy: AskUserPolicy;
  playbookSource?: string;
  shellTimeoutMs?: number;
  disableBash?: boolean;
  /** Optional concurrency cap (set to 1 on single-slot local servers to prevent KV-cache LRU thrashing across concurrent sessions). */
  maxConcurrency?: number;
}

export interface RunArmResult {
  outcome: TrialOutcome;
  stateJson: ReturnType<typeof stateToJson>;
  trace: EvalTraceSidecar;
  timeline: TimelineEvent[];
  stepDiffs: Record<string, string>;
  deliverableMd: string;
  sessionTranscripts: Record<string, unknown>;
}

/**
 * Poll a root `DurableSessionHandle` alongside `BudgetEnforcer` until idle or budget exceeded,
 * injecting the identical 85% soft wrap-up warning used by Arm E.
 */
async function waitSessionWithBudget(
  session: DurableSessionHandle,
  budget: BudgetEnforcer,
  timeline: TimelineEvent[],
  startedMono: number,
  allSessions: () => DurableSessionHandle[],
): Promise<{ reason: TerminationReason; errorMessage?: string }> {
  const emit = (event: string, detail?: Record<string, unknown>) => {
    timeline.push({
      ts_ms: Date.now(),
      mono_ms: Math.round((performance.now() - startedMono) * 1000) / 1000,
      event,
      session_id: session.id,
      detail,
    });
  };

  for (;;) {
    const check = budget.check();
    if (check.exceeded) {
      emit('budget_exceeded', { reason: check.reason, detail: check.detail });
      for (const s of allSessions()) await s.abort();
      return { reason: check.reason!, errorMessage: check.detail };
    }
    if (check.softWarning) {
      budget.markSoftWarned(check.softReason);
      emit('budget_soft_warning', { reason: check.softReason });
      for (const s of allSessions()) {
        try {
          await s.send(SOFT_BUDGET_WRAP_UP);
        } catch {
          // Best-effort wrap-up
        }
      }
    }
    const busy = await session.isBusy();
    if (!busy) {
      return { reason: 'completed' };
    }
    await new Promise((r) => setTimeout(r, 250));
  }
}

/**
 * Execute any experimental arm (`single_agent`, `freeform_subagents`, `prompt_matched`, `fam_playbook`)
 * on the **identical** `@earendil-works/pi-durable` substrate, DeepInfra/OpenAI model, tools, and budget enforcer.
 */
export async function runLiveArm(opts: RunArmOptions): Promise<RunArmResult> {
  mkdirSync(opts.sessionsDir, { recursive: true });
  mkdirSync(opts.artifactsDir, { recursive: true });
  const startedMs = Date.now();
  const startedMono = performance.now();

  // ---- Arm E: Real Alinery FAM Playbook Engine ----
  if (opts.arm === 'fam_playbook') {
    if (!opts.playbookSource) throw new Error('fam_playbook arm requires playbookSource');
    const parsed = parsePlaybookMd(opts.playbookSource);
    if (!parsed.playbook) {
      throw new Error(`Invalid playbook: ${parsed.diagnostics.map((d) => d.message).join('; ')}`);
    }
    const harness = new PiDurablePlaybookHarness({
      sessionsDir: opts.sessionsDir,
      provider: opts.provider,
      budget: opts.budget,
      askUserPolicy: opts.askUserPolicy,
      shellTimeoutMs: opts.shellTimeoutMs,
      disableBash: opts.disableBash,
    });
    const controller = new ZeroHitlController({
      trialId: opts.trialId,
      playbook: parsed.playbook,
      harness,
      budget: opts.budget,
      artifactsDir: opts.artifactsDir,
      historyDir: opts.historyDir,
      worktreeDir: opts.worktreeDir,
      repoDir: opts.repoDir,
      executionJsonPath: join(opts.taskDir, 'execution.json'),
      seeds: [{ role: 'ticket.md', path: opts.ticketPath }],
      slug: opts.slug,
      ticketPath: opts.ticketPath,
      askUserPolicy: opts.askUserPolicy,
      tickIntervalMs: 250,
      ...(opts.maxConcurrency !== undefined ? { maxLiveSessions: opts.maxConcurrency } : {}),
    });

    const run = await controller.run();
    const stateJson = stateToJson(run.state);

    // Pick final terminal accepted artifact markdown as deliverable_md
    let deliverableMd = '';
    for (let i = stateJson.executions.length - 1; i >= 0; i--) {
      const rec = stateJson.executions[i].receipt;
      if (rec && rec.length > 0 && existsSync(rec[0].path)) {
        deliverableMd = readFileSync(rec[0].path, 'utf8');
        break;
      }
    }

    const sessionTranscripts: Record<string, unknown> = {};
    for (const [sid, path] of Object.entries(harness.sessionFiles)) {
      sessionTranscripts[sid] = extractSqliteSessionReport(path);
    }

    return {
      outcome: run.outcome,
      stateJson,
      trace: run.trace,
      timeline: run.timeline,
      stepDiffs: run.stepDiffs,
      deliverableMd,
      sessionTranscripts,
    };
  }

  // ---- Non-FAM Arms (A, B, D) sharing the exact same PiDurableSessionFactory ----
  const ticketMd = readFileSync(opts.ticketPath, 'utf8');
  const deliverablePath = join(opts.artifactsDir, 'deliverable.md');
  const timeline: TimelineEvent[] = [
    { ts_ms: Date.now(), mono_ms: 0, event: 'trial_started', detail: { arm: opts.arm } },
  ];
  const allHandles: DurableSessionHandle[] = [];
  const childSessions = new Map<string, { handle: DurableSessionHandle; done: Promise<string>; active: boolean }>();
  let childSeq = 0;

  const activeWorkerCount = () => [...childSessions.values()].filter((c) => c.active).length;

  // When maxConcurrency === 1 (single-slot local server), serialize spawned worker LLM loops strictly
  // one at a time while still allowing the coordinator to queue multiple spawn_* calls without error.
  let workerQueueTail: Promise<void> = Promise.resolve();
  const acquireWorkerSlot = async (): Promise<() => void> => {
    if (opts.maxConcurrency !== 1) return () => {};
    let release!: () => void;
    const next = new Promise<void>((r) => {
      release = r;
    });
    const prev = workerQueueTail;
    workerQueueTail = prev.then(() => next);
    await prev;
    await new Promise((r) => setTimeout(r, 250));
    return release;
  };

  const buildSpawnTools = (toolPrefix: 'subagent' | 'worker') => {
    const spawnName = toolPrefix === 'subagent' ? 'spawn_subagent' : 'spawn_worker';
    const awaitName = toolPrefix === 'subagent' ? 'await_subagent' : 'await_worker';
    return [
      defineTool({
        name: spawnName,
        description: `Launch a fresh ${toolPrefix} session in the worktree (subject to the shared concurrency cap). Returns its id.`,
        parameters: Type.Object({
          role: Type.String({ description: 'Short role or step name for this worker.' }),
          prompt: Type.String({ description: 'Complete instructions and concrete file paths for this worker.' }),
          read_only: Type.Optional(Type.Boolean({ description: 'If true, restrict worker to read + bash (no write/edit).' })),
        }),
        execute: async (args) => {
          const check = opts.budget.check();
          if (check.exceeded) {
            return { output: [{ type: 'text', text: `Cannot spawn: budget exceeded (${check.reason}).` }], isError: true };
          }
          // +1 accounts for the root coordinator session itself
          if (activeWorkerCount() + 1 >= opts.budget.limits.max_live_sessions) {
            return {
              output: [
                {
                  type: 'text',
                  text: `Concurrency cap reached (max_live_sessions=${opts.budget.limits.max_live_sessions}). Await an existing ${toolPrefix} first.`,
                },
              ],
              isError: true,
            };
          }
          const cid = `${toolPrefix}-${++childSeq}`;
          const childHandle = await openDurableSession({
            sessionId: cid,
            sqlitePath: join(opts.sessionsDir, `${cid}.pi.sqlite`),
            cwd: opts.worktreeDir,
            provider: opts.provider,
            budget: opts.budget,
            step: args.role,
            readOnly: args.read_only === true,
            shellTimeoutMs: opts.shellTimeoutMs,
            disableBash: opts.disableBash,
          });
          allHandles.push(childHandle);
          opts.budget.recordExecution(args.role);
          const entry: { handle: DurableSessionHandle; active: boolean; done: Promise<string> } = {
            handle: childHandle,
            active: true,
            done: Promise.resolve(''),
          };
          entry.done = (async () => {
            const release = await acquireWorkerSlot();
            try {
              await childHandle.submit(args.prompt);
              await childHandle.waitForIdle();
              return await childHandle.lastAssistantText();
            } finally {
              entry.active = false;
              await childHandle.close();
              release();
            }
          })();
          childSessions.set(cid, entry);
          return { output: [{ type: 'text', text: `Spawned ${cid} (role=${args.role}). Call ${awaitName}("${cid}") to wait for its result.` }] };
        },
      }),
      defineTool({
        name: awaitName,
        description: `Wait for a spawned ${toolPrefix} to finish and return its final report.`,
        parameters: Type.Object({ id: Type.String() }),
        execute: async (args) => {
          const entry = childSessions.get(args.id);
          if (!entry) return { output: [{ type: 'text', text: `Unknown ${toolPrefix} id: ${args.id}` }], isError: true };
          try {
            const summary = await entry.done;
            return { output: [{ type: 'text', text: `${args.id} finished.\n\nFinal output:\n${summary || '(no text output)'}` }] };
          } catch (err) {
            return {
              output: [{ type: 'text', text: `${args.id} failed: ${err instanceof Error ? err.message : String(err)}` }],
              isError: true,
            };
          }
        },
      }),
    ];
  };

  let rootPrompt = '';
  let extraTools = [] as ReturnType<typeof buildSpawnTools>;

  if (opts.arm === 'single_agent') {
    rootPrompt = [
      '# Task Specification',
      '',
      ticketMd.trim(),
      '',
      '## Instructions',
      `- Work directly in repository worktree: \`${opts.worktreeDir}\``,
      '- Inspect the codebase, implement a clean minimal fix/feature, and run all relevant tests and checks to guarantee correctness.',
      '- Do NOT modify, skip, or weaken existing passing test assertions, and leave no untracked scratch files behind.',
      `- Write a concise final summary of your changes and test verification to \`${deliverablePath}\`.`,
      '',
      ZERO_HITL_DIRECTIVE,
    ].join('\n');
  } else if (opts.arm === 'freeform_subagents') {
    extraTools = buildSpawnTools('subagent');
    rootPrompt = [
      '# Task Specification',
      '',
      ticketMd.trim(),
      '',
      '## Instructions',
      `- Worktree directory: \`${opts.worktreeDir}\` | Artifacts directory: \`${opts.artifactsDir}\``,
      '- You have `spawn_subagent` and `await_subagent` tools if you want to delegate focused read-only investigation, implementation, or independent verification to fresh subagents (sharing the same concurrency cap and budget).',
      '- Ensure all relevant tests pass cleanly, do not weaken existing tests, and leave no untracked scratch files.',
      `- Write a concise final summary of your changes and verification to \`${deliverablePath}\`.`,
      '',
      ZERO_HITL_DIRECTIVE,
    ].join('\n');
  } else if (opts.arm === 'prompt_matched') {
    if (!opts.playbookSource) throw new Error('prompt_matched arm requires playbookSource');
    extraTools = buildSpawnTools('worker');
    const compiled = compilePlaybookToAblationPrompt(opts.playbookSource, {
      taskName: opts.slug,
      taskSlug: opts.slug,
      worktree: opts.worktreeDir,
      artifactsDir: opts.artifactsDir,
      ticketFile: opts.ticketPath,
      maxConcurrency: opts.budget.limits.max_live_sessions,
    });
    rootPrompt = [
      compiled.prompt,
      '',
      `When the entire process concludes, copy or summarize the final report to \`${deliverablePath}\`.`,
    ].join('\n');
  } else {
    throw new Error(`Arm "${opts.arm}" is not wired in runLiveArm yet`);
  }

  const rootSession = await openDurableSession({
    sessionId: `${opts.arm}-root`,
    sqlitePath: join(opts.sessionsDir, `${opts.arm}-root.pi.sqlite`),
    cwd: opts.worktreeDir,
    provider: opts.provider,
    budget: opts.budget,
    step: opts.arm,
    extraTools,
    shellTimeoutMs: opts.shellTimeoutMs,
    disableBash: opts.disableBash,
  });
  allHandles.push(rootSession);
  opts.budget.recordExecution(opts.arm);

  let reason: TerminationReason = 'completed';
  let errorMessage: string | undefined;

  try {
    await rootSession.submit(rootPrompt);
    const res = await waitSessionWithBudget(rootSession, opts.budget, timeline, startedMono, () => allHandles);
    reason = res.reason;
    errorMessage = res.errorMessage;
  } catch (err) {
    reason = 'error';
    errorMessage = err instanceof Error ? err.message : String(err);
  } finally {
    for (const h of allHandles) {
      await h.close();
    }
  }

  // Fallback deliverable if root didn't write deliverable.md explicitly
  let deliverableMd = '';
  if (existsSync(deliverablePath)) {
    deliverableMd = readFileSync(deliverablePath, 'utf8');
  } else {
    deliverableMd = await rootSession.lastAssistantText();
    if (deliverableMd) writeFileSync(deliverablePath, deliverableMd, 'utf8');
  }

  const sessionTranscripts: Record<string, unknown> = {};
  for (const h of allHandles) {
    sessionTranscripts[h.id] = extractSqliteSessionReport(h.sqlitePath);
  }

  const outcome: TrialOutcome = {
    status: reason === 'completed' ? 'ok' : reason === 'error' ? 'error' : 'terminated',
    termination_reason: reason,
    duration_ms: Math.max(1, Date.now() - startedMs),
    usage: opts.budget.totals,
    execution_count: allHandles.length,
    done_count: reason === 'completed' ? allHandles.length : 0,
    failed_count: reason === 'error' ? 1 : 0,
    ambiguities: [],
    blocked: [],
    ask_user_count: 0,
    idle_reminders_count: 0,
    ...(errorMessage ? { error_message: errorMessage } : {}),
  };

  timeline.push({
    ts_ms: Date.now(),
    mono_ms: Math.round((performance.now() - startedMono) * 1000) / 1000,
    event: 'trial_finished',
    detail: { status: outcome.status, reason },
  });

  const trace: EvalTraceSidecar = {
    schema_version: '1.0',
    trial_id: opts.trialId,
    ask_user_policy: opts.askUserPolicy,
    executions: {},
  };

  return {
    outcome,
    stateJson: stateToJson(emptyState()),
    trace,
    timeline,
    stepDiffs: {},
    deliverableMd,
    sessionTranscripts,
  };
}
