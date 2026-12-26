/**
 * Headless `agy` CLI Execution Harness for Apples-to-Apples Frontier Benchmarking:
 *   - Arm A (`agy_single`): Single agent via `agy --disable-slash-commands -p`
 *   - Arm C (`agy_swarm`):  Real Antigravity coordinator-led `/swarm` via `agy -p "/swarm ..."`
 *   - Arm E (`agy_fam`):    Real Alinery `playbook-engine` + `ZeroHitlController` orchestrating
 *                           fresh `agy` worker sessions per FAM step!
 *
 * Uses the user's authenticated Antigravity CLI (`/home/dustin/.local/bin/agy`) with strict
 * isolated worktree parity, `--no-server`, `--mode auto --dangerously-skip-permissions`,
 * and exact JSON token/duration telemetry capture.
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CompletionReply, Launch, SessionId, SessionStatus } from '../../../playbook-engine/src/harness.ts';
import { parsePlaybookMd } from '../../../playbook-engine/src/playbook-md.ts';
import { stateToJson } from '../../../playbook-engine/src/state.ts';
import { BudgetEnforcer, loadPricingTable } from '../budget.ts';
import { type ObservableHarness, ZERO_HITL_DIRECTIVE, ZeroHitlController } from '../controller.ts';

export interface AgyUsage {
  input_tokens: number;
  output_tokens: number;
  thinking_tokens: number;
  cache_read_tokens: number;
  total_tokens: number;
}

export interface AgyCallResult {
  exitCode: number;
  conversationId: string;
  status: string;
  response: string;
  durationSeconds: number;
  numTurns: number;
  usage: AgyUsage;
  stderr: string;
  timedOut: boolean;
}

export interface AgyArmResult {
  arm: 'agy_single' | 'agy_swarm' | 'agy_fam';
  model: string;
  terminationReason: string;
  deliverableMd: string;
  executionCount: number;
  durationMs: number;
  usage: AgyUsage;
  stepLogs: Array<{ step: string; execId: string; status: string; durationSec: number; tokens: number }>;
}

const ZERO_USAGE = (): AgyUsage => ({
  input_tokens: 0,
  output_tokens: 0,
  thinking_tokens: 0,
  cache_read_tokens: 0,
  total_tokens: 0,
});

function addUsage(acc: AgyUsage, u: Partial<AgyUsage> | undefined): void {
  if (!u) return;
  acc.input_tokens += Number(u.input_tokens ?? 0);
  acc.output_tokens += Number(u.output_tokens ?? 0);
  acc.thinking_tokens += Number(u.thinking_tokens ?? 0);
  acc.cache_read_tokens += Number(u.cache_read_tokens ?? 0);
  acc.total_tokens += Number(u.total_tokens ?? 0);
}

/** Spawn one isolated `agy --print --output-format json` invocation. */
export async function runAgyPrint(opts: {
  model: string;
  cwd: string;
  prompt: string;
  enableSlashCommands: boolean;
  timeoutSec: number;
  resumeConversationId?: string;
  addDirs?: string[];
}): Promise<AgyCallResult> {
  const args: string[] = [
    '--model',
    opts.model,
    '--mode',
    'auto',
    '--dangerously-skip-permissions',
    '--no-server',
    '--print-timeout',
    `${opts.timeoutSec}s`,
    '--output-format',
    'json',
  ];
  if (!opts.enableSlashCommands) args.push('--disable-slash-commands');
  if (opts.resumeConversationId) args.push('--resume', opts.resumeConversationId);
  for (const d of opts.addDirs ?? []) args.push('--add-dir', d);
  args.push('-p', opts.prompt);

  const started = Date.now();
  return new Promise((resolvePromise) => {
    const child = spawn('agy', args, {
      cwd: opts.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const killTimer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 5_000).unref();
    }, (opts.timeoutSec + 30) * 1000);

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });

    child.on('close', (code) => {
      clearTimeout(killTimer);
      const elapsedSec = (Date.now() - started) / 1000;
      let parsed: Record<string, unknown> = {};
      const trimmed = stdout.trim();
      const jsonStart = trimmed.lastIndexOf('{"conversation_id"');
      const candidate = jsonStart >= 0 ? trimmed.slice(jsonStart) : trimmed;
      try {
        parsed = JSON.parse(candidate) as Record<string, unknown>;
      } catch {
        // ignore parse failure
      }
      const u = (parsed.usage as Partial<AgyUsage> | undefined) ?? {};
      resolvePromise({
        exitCode: code ?? 1,
        conversationId: String(parsed.conversation_id ?? ''),
        status: String(parsed.status ?? (code === 0 ? 'SUCCESS' : 'ERROR')),
        response: String(parsed.response ?? trimmed),
        durationSeconds: Number(parsed.duration_seconds ?? elapsedSec),
        numTurns: Number(parsed.num_turns ?? 1),
        usage: {
          input_tokens: Number(u.input_tokens ?? 0),
          output_tokens: Number(u.output_tokens ?? 0),
          thinking_tokens: Number(u.thinking_tokens ?? 0),
          cache_read_tokens: Number(u.cache_read_tokens ?? 0),
          total_tokens: Number(u.total_tokens ?? 0),
        },
        stderr: stderr.slice(0, 2000),
        timedOut,
      });
    });
  });
}

/** Run Arm A (`agy_single`) or Arm C (`agy_swarm`) directly via `agy -p`. */
export async function runAgyDirectArm(opts: {
  arm: 'agy_single' | 'agy_swarm';
  model: string;
  worktreeDir: string;
  artifactsDir: string;
  ticketMd: string;
  deliverablePath?: string;
  timeoutSec?: number;
}): Promise<AgyArmResult> {
  const started = Date.now();
  const timeoutSec = opts.timeoutSec ?? 480;
  const outputInstruction = opts.deliverablePath
    ? `\n\nWrite your final deliverable Markdown directly to \`${opts.deliverablePath}\` before finishing.`
    : '';
  const body = `${ZERO_HITL_DIRECTIVE}

Working repository directory: \`${opts.worktreeDir}\`
Task artifacts & attachments directory: \`${opts.artifactsDir}\`${outputInstruction}

---

${opts.ticketMd}`;

  const prompt = opts.arm === 'agy_swarm' ? `/swarm ${body}` : body;

  const res = await runAgyPrint({
    model: opts.model,
    cwd: opts.worktreeDir,
    prompt,
    enableSlashCommands: opts.arm === 'agy_swarm',
    timeoutSec,
    addDirs: [opts.artifactsDir],
  });

  let deliverableMd = res.response;
  if (opts.deliverablePath && existsSync(opts.deliverablePath)) {
    deliverableMd = readFileSync(opts.deliverablePath, 'utf8');
  }

  return {
    arm: opts.arm,
    model: opts.model,
    terminationReason: res.timedOut ? 'budget_time' : res.exitCode === 0 ? 'completed' : 'error',
    deliverableMd,
    executionCount: 1,
    durationMs: Date.now() - started,
    usage: res.usage,
    stepLogs: [
      {
        step: opts.arm,
        execId: 'e1',
        status: res.status,
        durationSec: Math.round(res.durationSeconds * 10) / 10,
        tokens: res.usage.total_tokens,
      },
    ],
  };
}

/**
 * Arm E (`agy_fam`): Real Alinery `playbook-engine` + `ZeroHitlController` orchestrating
 * isolated `agy -p` workers per FAM step! Zero parallel tool-call race because completion
 * is requested after the `agy` step process exits cleanly.
 */
export async function runAgyFamArm(opts: {
  model: string;
  worktreeDir: string;
  repoDir: string;
  artifactsDir: string;
  historyDir: string;
  taskDir: string;
  slug: string;
  ticketPath: string;
  playbookSource: string;
  maxExecutions?: number;
  maxWallSec?: number;
  stepTimeoutSec?: number;
}): Promise<AgyArmResult> {
  const started = Date.now();
  const maxExecutions = opts.maxExecutions ?? 20;
  const maxWallMs = (opts.maxWallSec ?? 600) * 1000;
  const stepTimeoutSec = opts.stepTimeoutSec ?? 210;

  const parsed = parsePlaybookMd(opts.playbookSource);
  if (!parsed.playbook) {
    throw new Error(`Invalid playbook: ${parsed.diagnostics.map((d) => d.message).join('; ')}`);
  }

  const totalUsage = ZERO_USAGE();
  const stepLogs: AgyArmResult['stepLogs'] = [];
  let seq = 0;
  let execCount = 0;

  interface AgySessionState {
    status: SessionStatus;
    conversationId: string;
    launch: Launch;
    active: Promise<void>;
  }
  const sessions = new Map<SessionId, AgySessionState>();

  const harness: ObservableHarness = {
    async start(launch: Launch): Promise<SessionId> {
      const sid = `agy-${++seq}-${launch.executionId}`;
      execCount += 1;

      const stepPrompt = `${ZERO_HITL_DIRECTIVE}

Note: You are running inside an automated Alinery Playbook step runner. You do NOT have an \`alinery_phase_complete\` tool — simply write every required output file to the exact path assigned below and end your turn; the orchestrator automatically validates and publishes your outputs as soon as your turn finishes.

${launch.prompt}`;

      const state: AgySessionState = {
        status: { kind: 'running' },
        conversationId: '',
        launch,
        active: Promise.resolve(),
      };
      sessions.set(sid, state);

      state.active = (async () => {
        try {
          let res = await runAgyPrint({
            model: opts.model,
            cwd: opts.worktreeDir,
            prompt: stepPrompt,
            enableSlashCommands: false,
            timeoutSec: stepTimeoutSec,
            addDirs: [opts.artifactsDir],
          });
          state.conversationId = res.conversationId;
          addUsage(totalUsage, res.usage);

          let reply: CompletionReply = await launch.requestCompletion();
          for (let attempt = 0; attempt < 2 && reply.kind === 'rejected' && state.conversationId; attempt++) {
            const fixPrompt = `Playbook engine rejected completion with these exact problems:\n- ${reply.problems.join('\n- ')}\n\nFix these exact output file issues now and finish your turn.`;
            res = await runAgyPrint({
              model: opts.model,
              cwd: opts.worktreeDir,
              prompt: fixPrompt,
              enableSlashCommands: false,
              timeoutSec: Math.min(120, stepTimeoutSec),
              resumeConversationId: state.conversationId,
              addDirs: [opts.artifactsDir],
            });
            addUsage(totalUsage, res.usage);
            reply = await launch.requestCompletion();
          }

          stepLogs.push({
            step: launch.step,
            execId: launch.executionId,
            status: reply.kind,
            durationSec: Math.round(res.durationSeconds * 10) / 10,
            tokens: res.usage.total_tokens,
          });
          state.status = reply.kind === 'accepted' || reply.kind === 'ready' ? { kind: 'exited', exitCode: 0 } : { kind: 'idle' };
        } catch (err) {
          state.status = { kind: 'failed', reason: err instanceof Error ? err.message : String(err) };
        }
      })();

      return sid;
    },
    async resume(id: SessionId, launch: Launch): Promise<SessionId> {
      return this.start(launch);
    },
    async status(id: SessionId): Promise<SessionStatus> {
      return sessions.get(id)?.status ?? { kind: 'unknown' };
    },
    async send(id: SessionId, text: string, onlyIfIdle?: () => boolean): Promise<void> {
      const s = sessions.get(id);
      if (!s || !s.conversationId) return;
      if (onlyIfIdle && !onlyIfIdle()) return;
      if (s.status.kind !== 'idle') return;
      s.status = { kind: 'running' };
      s.active = (async () => {
        const res = await runAgyPrint({
          model: opts.model,
          cwd: opts.worktreeDir,
          prompt: text,
          enableSlashCommands: false,
          timeoutSec: Math.min(120, stepTimeoutSec),
          resumeConversationId: s.conversationId,
          addDirs: [opts.artifactsDir],
        });
        addUsage(totalUsage, res.usage);
        const reply = await s.launch.requestCompletion();
        s.status = reply.kind === 'accepted' || reply.kind === 'ready' ? { kind: 'exited', exitCode: 0 } : { kind: 'idle' };
      })();
    },
    async stop(id: SessionId): Promise<void> {
      const s = sessions.get(id);
      if (!s) return;
      await Promise.allSettled([s.active]);
      s.status = { kind: 'exited', exitCode: 0 };
    },
  };

  const budget = new BudgetEnforcer(
    {
      max_cost_usd: 999,
      max_total_tokens: 15_000_000,
      max_wall_clock_ms: maxWallMs,
      max_executions: Math.max(maxExecutions, 36),
      max_step_repeats: 24,
      max_live_sessions: 4,
    },
    loadPricingTable(),
  );

  const controller = new ZeroHitlController({
    trialId: `agy-fam-${opts.slug}`,
    playbook: parsed.playbook,
    harness,
    budget,
    artifactsDir: opts.artifactsDir,
    historyDir: opts.historyDir,
    worktreeDir: opts.worktreeDir,
    repoDir: opts.repoDir,
    executionJsonPath: join(opts.taskDir, 'execution.json'),
    seeds: [{ role: 'ticket.md', path: opts.ticketPath }],
    slug: opts.slug,
    ticketPath: opts.ticketPath,
    askUserPolicy: 'disable',
    tickIntervalMs: 300,
  });

  const run = await controller.run();
  const stateJson = stateToJson(run.state);

  let deliverableMd = '';
  for (let i = stateJson.executions.length - 1; i >= 0; i--) {
    const rec = stateJson.executions[i].receipt;
    if (rec && rec.length > 0 && existsSync(rec[0].path)) {
      deliverableMd = readFileSync(rec[0].path, 'utf8');
      break;
    }
  }

  return {
    arm: 'agy_fam',
    model: opts.model,
    terminationReason: run.outcome.termination_reason,
    deliverableMd,
    executionCount: execCount,
    durationMs: Date.now() - started,
    usage: totalUsage,
    stepLogs,
  };
}
