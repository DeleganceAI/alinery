import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Launch, SessionId, SessionStatus } from '../../../playbook-engine/src/harness.ts';
import type { BudgetEnforcer } from '../budget.ts';
import type { ObservableHarness } from '../controller.ts';
import type { TokenUsage } from '../types.ts';

export interface FixtureSessionContext {
  sessionId: SessionId;
  launch: Launch;
  status: SessionStatus;
  inbox: string[];
  readPaths: string[];
  askUserCalls: { ts_ms: number; question: string; bounced: boolean }[];
  budget?: BudgetEnforcer;
  model: string;
  now: () => number;
  /** Record that the scripted agent read a bound input file (also reads its UTF-8 content). */
  readInput(path: string): string;
  /** Write a UTF-8 file to an assigned output path, creating parent directories. */
  writeOutput(path: string, content: string): void;
  /** Simulate an LLM turn with explicit token usage into the shared BudgetEnforcer. */
  burnTurn(usage: Partial<TokenUsage>, toolCalls?: string[], durationMs?: number): void;
  /** Simulate calling `alinery_ask_user` (sets status to waiting and awaits bounce message). */
  askUser(question: string): Promise<string>;
  /** Set status to idle and wait for an incoming message (e.g. engine idle reminder or soft wrap-up). */
  waitForMessage(): Promise<string>;
}

export type FixtureStepScript = (ctx: FixtureSessionContext) => Promise<void>;

interface InternalSession {
  id: SessionId;
  launch: Launch;
  status: SessionStatus;
  inbox: string[];
  readPaths: string[];
  askUserCalls: { ts_ms: number; question: string; bounced: boolean }[];
  wake: ((msg: string) => void) | null;
}

export interface FixtureHarnessOptions {
  script: FixtureStepScript;
  budget?: BudgetEnforcer;
  model?: string;
  now?: () => number;
}

/**
 * Tier A ($0 API cost) deterministic + fault-injecting `ObservableHarness`.
 * Used for CI verification of the full eval pipeline, graders, budget enforcer,
 * zero-HITL controller, and step-level replay.
 */
export class FixtureHarness implements ObservableHarness {
  readonly sessions = new Map<SessionId, InternalSession>();
  readonly launches: Launch[] = [];
  readonly #script: FixtureStepScript;
  readonly #budget?: BudgetEnforcer;
  readonly #model: string;
  readonly #now: () => number;

  constructor(opts: FixtureHarnessOptions) {
    this.#script = opts.script;
    this.#budget = opts.budget;
    this.#model = opts.model ?? 'fixture-mock';
    this.#now = opts.now ?? Date.now;
  }

  async start(launch: Launch): Promise<SessionId> {
    const id = `fx-${this.sessions.size + 1}`;
    const session: InternalSession = {
      id,
      launch,
      status: { kind: 'starting' },
      inbox: [],
      readPaths: [],
      askUserCalls: [],
      wake: null,
    };
    this.sessions.set(id, session);
    this.launches.push(launch);
    setImmediate(() => this.#run(session));
    return id;
  }

  async resume(id: SessionId, launch: Launch): Promise<SessionId> {
    const s = this.#must(id);
    s.launch = launch;
    s.status = { kind: 'starting' };
    setImmediate(() => this.#run(s));
    return id;
  }

  async status(id: SessionId): Promise<SessionStatus> {
    return this.sessions.get(id)?.status ?? { kind: 'unknown' };
  }

  async send(id: SessionId, text: string, onlyIfIdle?: () => boolean): Promise<void> {
    const s = this.#must(id);
    if (onlyIfIdle && (s.status.kind !== 'idle' || !onlyIfIdle())) {
      throw new Error('session no longer eligible for idle reminder');
    }
    s.inbox.push(text);
    const wake = s.wake;
    if (wake) {
      s.wake = null;
      s.status = { kind: 'running' };
      wake(text);
    }
  }

  async stop(id: SessionId): Promise<void> {
    const s = this.#must(id);
    s.status = { kind: 'exited', exitCode: 0 };
    s.wake = null;
  }

  getSessionEvents(id: SessionId): {
    readPaths?: string[];
    askUserCalls?: { ts_ms: number; question: string; bounced: boolean }[];
  } {
    const s = this.sessions.get(id);
    if (!s) return {};
    return { readPaths: s.readPaths, askUserCalls: s.askUserCalls };
  }

  #must(id: SessionId): InternalSession {
    const s = this.sessions.get(id);
    if (!s) throw new Error(`unknown fixture session ${id}`);
    return s;
  }

  #run(s: InternalSession): void {
    s.status = { kind: 'running' };
    const ctx: FixtureSessionContext = {
      sessionId: s.id,
      launch: s.launch,
      get status() {
        return s.status;
      },
      set status(v: SessionStatus) {
        s.status = v;
      },
      inbox: s.inbox,
      readPaths: s.readPaths,
      askUserCalls: s.askUserCalls,
      budget: this.#budget,
      model: s.launch.model || this.#model,
      now: this.#now,
      readInput: (path: string) => {
        s.readPaths.push(path);
        return readFileSync(path, 'utf8');
      },
      writeOutput: (path: string, content: string) => {
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, content, 'utf8');
      },
      burnTurn: (usage: Partial<TokenUsage>, toolCalls: string[] = [], durationMs = 25) => {
        this.#budget?.recordTurn({
          session_id: s.id,
          exec_id: s.launch.executionId,
          step: s.launch.step,
          model: s.launch.model || this.#model,
          usage: {
            input: usage.input ?? 800,
            cache_read: usage.cache_read ?? 200,
            cache_write: usage.cache_write ?? 0,
            output: usage.output ?? 250,
            reasoning: usage.reasoning ?? 0,
          },
          duration_ms: durationMs,
          stop_reason: 'end_turn',
          tool_calls: toolCalls,
        });
      },
      askUser: async (question: string) => {
        s.status = { kind: 'waiting' };
        return await new Promise<string>((resolve) => {
          s.wake = resolve;
        });
      },
      waitForMessage: async () => {
        s.status = { kind: 'idle' };
        return await new Promise<string>((resolve) => {
          s.wake = resolve;
        });
      },
    };

    this.#script(ctx).then(
      () => {
        if (s.status.kind === 'running') s.status = { kind: 'idle' };
      },
      (err: unknown) => {
        s.status = { kind: 'failed', reason: err instanceof Error ? err.message : String(err) };
      },
    );
  }
}

/**
 * Built-in fixture driver for `whitepaper/examples/alinery/playbook.md`
 * driven by `whitepaper/examples/shared/fixtures.json`.
 */
export function createLiteratureFixtureScript(
  fixturesPath: string,
  scenario: 'normal' | 'empty_first' | 'empty_second' | 'failed_reader' | 'one_reader' = 'normal',
  faults: {
    rejectFirstDiscover?: boolean;
    runawayLoop?: boolean;
    heavyTokensPerTurn?: number;
  } = {},
): FixtureStepScript {
  const raw = JSON.parse(readFileSync(fixturesPath, 'utf8')) as {
    responses: Record<string, Record<string, unknown>>;
    scenarios: Record<string, Record<string, Record<string, unknown>>>;
  };
  const scenarioOverrides = raw.scenarios[scenario] ?? {};
  const merged = (step: string, key: string): Record<string, unknown> => {
    const base = (raw.responses[step]?.[key] as Record<string, unknown> | undefined) ?? {};
    const over = (scenarioOverrides[step]?.[key] as Record<string, unknown> | undefined) ?? {};
    return { ...base, ...over };
  };

  let discoverRejectedOnce = false;

  return async (ctx: FixtureSessionContext) => {
    const { launch } = ctx;
    const tokScale = faults.heavyTokensPerTurn ?? 1000;
    ctx.burnTurn({ input: tokScale, output: Math.round(tokScale * 0.25) }, ['read', 'write', 'alinery_phase_complete']);

    switch (launch.step) {
      case 'frame': {
        const initialState = raw.responses.frame;
        ctx.writeOutput(launch.outputs['round-request.md'], JSON.stringify(initialState, null, 2));
        await launch.requestCompletion();
        return;
      }

      case 'discover': {
        const reqPath = launch.inputs['round-request.md'][0];
        const state = JSON.parse(ctx.readInput(reqPath)) as { round: number; seen: string[] };
        if (faults.rejectFirstDiscover && !discoverRejectedOnce) {
          discoverRejectedOnce = true;
          // Intentionally write empty file to trigger accept.ts rejection, then repair
          ctx.writeOutput(launch.outputs['batch.md'], '');
          const rejected = await launch.requestCompletion();
          if (rejected.kind !== 'rejected') throw new Error('expected rejection on empty batch.md');
        }
        const roundKey = String(Math.min(state.round, 2));
        const disc = merged('discover', roundKey) as { sources?: { id: string; url: string; title: string }[]; notes?: string };
        const seen = new Set(state.seen ?? []);
        const sources = (disc.sources ?? []).filter((s) => !seen.has(s.url.trim()));
        if (sources.length === 0) {
          ctx.writeOutput(launch.outputs['empty.md'], JSON.stringify({ state, notes: disc.notes ?? 'empty' }, null, 2));
        } else {
          ctx.writeOutput(launch.outputs['batch.md'], JSON.stringify({ state, discovery: { sources, notes: disc.notes ?? '' } }, null, 2));
          const pattern = launch.outputs['source-request-*.md'];
          sources.forEach((source, i) => {
            const path = pattern.replace('*', String(i + 1).padStart(3, '0'));
            ctx.writeOutput(path, JSON.stringify({ state, source }, null, 2));
          });
        }
        await launch.requestCompletion();
        return;
      }

      case 'read': {
        const reqPath = launch.inputs['source-request-*.md'][0];
        const { source } = JSON.parse(ctx.readInput(reqPath)) as { source: { id: string } };
        const resp = merged('read', source.id);
        if (resp.__error__) throw new Error(String(resp.__error__));
        ctx.writeOutput(launch.outputs['assessment.md'], JSON.stringify(resp, null, 2));
        await launch.requestCompletion();
        return;
      }

      case 'synthesize': {
        const batchPath = launch.inputs['batch.md'][0];
        const { state, discovery } = JSON.parse(ctx.readInput(batchPath)) as {
          state: { round: number; seen: string[]; assessments: unknown[]; synthesis: string; question: string; scope: string; queries: string[] };
          discovery: { sources: { url: string }[] };
        };
        const assessments = launch.inputs['assessment*.md'].map((p) => JSON.parse(ctx.readInput(p)));
        const roundKey = String(Math.min(state.round, 2));
        const synth = merged('synthesize', roundKey) as { text: string; gaps: string[]; queries: string[] };
        const updatedState = {
          ...state,
          seen: [...state.seen, ...discovery.sources.map((s) => s.url)],
          assessments: [...state.assessments, ...assessments],
          synthesis: synth.text,
        };
        ctx.writeOutput(launch.outputs['synthesis.md'], JSON.stringify({ state: updatedState, synthesis: synth }, null, 2));
        await launch.requestCompletion();
        return;
      }

      case 'decide': {
        const synthPath = launch.inputs['synthesis.md'][0];
        const { state } = JSON.parse(ctx.readInput(synthPath)) as { state: { round: number; [k: string]: unknown } };
        const roundKey = String(Math.min(state.round, 2));
        const decision = merged('decide', roundKey) as { continue: boolean; queries: string[]; report: string };
        if (faults.runawayLoop || decision.continue) {
          ctx.writeOutput(
            launch.outputs['round-request.md'],
            JSON.stringify({ ...state, round: state.round + 1, queries: decision.queries.length ? decision.queries : ['more'] }, null, 2),
          );
        } else {
          ctx.writeOutput(launch.outputs['review.md'], decision.report);
        }
        const reply = await launch.requestCompletion();
        if (reply.kind === 'ready') {
          // Stay idle so ZeroHitlController auto-continues the settled endpoint
          ctx.status = { kind: 'idle' };
        }
        return;
      }

      case 'finish-empty': {
        const emptyPath = launch.inputs['empty.md'][0];
        const { state } = JSON.parse(ctx.readInput(emptyPath)) as { state: { round: number } };
        const roundKey = String(Math.min(state.round, 2));
        const resp = merged('finish_empty', roundKey) as { report: string };
        ctx.writeOutput(launch.outputs['review.md'], resp.report);
        const reply = await launch.requestCompletion();
        if (reply.kind === 'ready') {
          ctx.status = { kind: 'idle' };
        }
        return;
      }

      default:
        throw new Error(`unexpected literature fixture step ${launch.step}`);
    }
  };
}

/**
 * Built-in coding fixture driver for `bug-hunting/playbook.md`.
 * Applies a supplied patch function in `implementation`, leaves clean worktree otherwise,
 * and supports fault injection (`askUserInDesign`, `stallInRca`, `tamperTest`).
 */
export function createBugHuntingFixtureScript(opts: {
  applyFix: (worktreeDir: string) => void;
  askUserInDesign?: boolean;
  askUserCount?: number;
  stallInRca?: boolean;
  rejectFirstImpl?: boolean;
}): FixtureStepScript {
  let implRejected = false;
  return async (ctx: FixtureSessionContext) => {
    const { launch } = ctx;
    for (const paths of Object.values(launch.inputs)) {
      for (const p of paths) ctx.readInput(p);
    }
    ctx.burnTurn({ input: 1200, cache_read: 300, output: 350 }, ['read', 'bash', 'write', 'alinery_phase_complete']);

    switch (launch.step) {
      case 'rca': {
        if (opts.stallInRca) {
          // Deliberately stay idle forever without calling completion to test IDLE_REMINDER exhaustion
          ctx.writeOutput(launch.outputs['root-cause-analysis.md'], '# RCA\nRoot cause located in src/math.mjs.\n');
          await ctx.waitForMessage();
          await ctx.waitForMessage();
          ctx.status = { kind: 'idle' };
          return;
        }
        ctx.writeOutput(launch.outputs['root-cause-analysis.md'], '# Root Cause Analysis\nOff-by-one bug in `clamp`.\n');
        await launch.requestCompletion();
        return;
      }

      case 'solutions': {
        ctx.writeOutput(launch.outputs['resolution-options.md'], '# Candidate Solutions\n1. Fix upper bound check.\n');
        ctx.writeOutput(launch.outputs['selected-fix.md'], '# Selected Fix\nOption 1 (minimal invariant fix).\n');
        await launch.requestCompletion();
        return;
      }

      case 'design': {
        if (opts.askUserInDesign) {
          const count = opts.askUserCount ?? 1;
          for (let i = 0; i < count; i++) {
            await ctx.askUser('Should I proceed with Option 1?');
          }
        }
        ctx.writeOutput(launch.outputs['fix-design.md'], '# Design\nUpdate `clamp` upper bound and keep existing behavior.\n');
        await launch.requestCompletion();
        return;
      }

      case 'implementation': {
        if (opts.rejectFirstImpl && !implRejected) {
          implRejected = true;
          const bad = await launch.requestCompletion();
          if (bad.kind !== 'rejected') throw new Error('expected rejection when no artifact written');
        }
        opts.applyFix(launch.cwd);
        ctx.writeOutput(launch.outputs['bug-fix-report.md'], '# Implementation\nPatched `clamp` and ran tests.\n');
        await launch.requestCompletion();
        return;
      }

      case 'pr': {
        ctx.writeOutput(
          launch.outputs['pr-note.md'],
          `# Fix clamp upper bound\n\nExecution e5 of step pr completed via alinery_phase_complete.\nSummary: fixed off-by-one bug in src/math.mjs.\n`,
        );
        const reply = await launch.requestCompletion();
        if (reply.kind === 'ready') {
          ctx.status = { kind: 'idle' };
        }
        return;
      }

      default:
        throw new Error(`unexpected bug-hunting step ${launch.step}`);
    }
  };
}

export function writeFixtureFile(worktreeDir: string, relPath: string, content: string): void {
  const full = join(worktreeDir, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
}
