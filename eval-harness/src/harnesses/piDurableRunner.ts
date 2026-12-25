import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import {
  type Api,
  type AssistantMessage,
  type AssistantMessageEventStream,
  type Model,
  type ProviderStreams,
  Type,
  createAssistantMessageEventStream,
} from '@earendil-works/pi-ai';
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy';
import { type MutableModels, createModels, createProvider } from '@earendil-works/pi-ai/models';
import {
  type Conversation,
  Harness as PiHarness,
  LiveDoc,
  type Harness as OpenedPiHarness,
  type ToolRegistration,
  createRegistry,
  defineExtension,
  defineTool,
  section,
} from '@earendil-works/pi-durable';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { createBashTool, createEditTool, createReadTool, createWriteTool } from '@earendil-works/pi-durable/tools';
import type { CompletionReply, Launch, SessionId, SessionStatus } from '../../../playbook-engine/src/harness.ts';
import type { BudgetEnforcer } from '../budget.ts';
import { ASK_USER_BOUNCE_REPLY, type ObservableHarness } from '../controller.ts';
import { extractSqliteSessionReport } from '../sqliteUsage.ts';
import type { AskUserPolicy, ModelRates } from '../types.ts';

export const DEEPINFRA_BASE_URL = 'https://api.deepinfra.com/v1/openai';

export interface LiveProviderConfig {
  providerId: string;
  modelId: string;
  baseUrl: string;
  apiKey?: string;
  apiKeyEnv?: string;
  contextWindow?: number;
  maxTokens?: number;
  temperature?: number;
  reasoning?: boolean;
  /** Optional custom ProviderStreams override (used by $0 VCR / mock tests of the real pi-durable loop). */
  mockStreams?: ProviderStreams;
  /** Optional explicit per-million-token rates when running an unlisted DeepInfra/OpenAI model. */
  ratesOverride?: ModelRates;
  /** Optional per-step provider overrides (keyed by step key or `${step}#${index}`) for mixed-model FAM experiments. */
  stepProviders?: Record<string, LiveProviderConfig>;
}

export interface SessionRunMeta {
  sessionId: string;
  execId?: string;
  step?: string;
}

/**
 * Wrap any `ProviderStreams` (DeepInfra OpenAI-completions or mock) with:
 *  1. Synchronous pre-turn hard budget enforcement (prevents starting a new LLM call past cap).
 *  2. Exact per-turn token, cache, reasoning, latency, tool-call, and USD cost recording into `BudgetEnforcer`.
 */
export function wrapProviderStreams(
  inner: ProviderStreams,
  budget: BudgetEnforcer,
  getMeta: () => SessionRunMeta,
  modelIdForPricing: string,
): ProviderStreams {
  const wrapCall = (
    fn: (model: Model<Api>, ctx: Parameters<ProviderStreams['stream']>[1], opts?: Record<string, unknown>) => AssistantMessageEventStream,
  ) => {
    return (
      model: Model<Api>,
      ctx: Parameters<ProviderStreams['stream']>[1],
      opts?: Record<string, unknown>,
    ): AssistantMessageEventStream => {
      const check = budget.check();
      if (check.exceeded) {
        const stream = createAssistantMessageEventStream();
        const abortedMsg: AssistantMessage = {
          role: 'assistant',
          content: [{ type: 'text', text: `[EVAL BUDGET EXCEEDED: ${check.reason ?? 'budget'}]` }],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
          stopReason: 'aborted',
          errorMessage: check.detail ?? `Budget exceeded (${check.reason})`,
          timestamp: Date.now(),
        };
        stream.push({ type: 'error', reason: 'aborted', error: abortedMsg });
        stream.end(abortedMsg);
        return stream;
      }

      const started = Date.now();
      const meta = getMeta();
      const stream = fn(model, ctx, opts);
      void stream
        .result()
        .then((msg) => {
          const u = msg.usage;
          const toolCalls = (msg.content ?? [])
            .filter((c): c is Extract<(typeof msg.content)[number], { type: 'toolCall' }> => c.type === 'toolCall')
            .map((c) => c.name);
          const reasoning =
            typeof (u as unknown as { reasoning?: unknown })?.reasoning === 'number'
              ? Number((u as unknown as { reasoning?: unknown }).reasoning)
              : 0;
          budget.recordTurn({
            session_id: meta.sessionId,
            exec_id: meta.execId,
            step: meta.step,
            model: modelIdForPricing,
            usage: {
              input: u?.input ?? 0,
              cache_read: u?.cacheRead ?? 0,
              cache_write: u?.cacheWrite ?? 0,
              output: u?.output ?? 0,
              reasoning,
            },
            duration_ms: Math.max(1, Date.now() - started),
            stop_reason: msg.stopReason,
            tool_calls: toolCalls,
          });
        })
        .catch(() => {
          // Stream failure is surfaced to pi-durable retry/error handling directly.
        });
      return stream;
    };
  };

  return {
    stream: wrapCall((m, c, o) => inner.stream(m, c, o as Parameters<ProviderStreams['stream']>[2])),
    streamSimple: wrapCall((m, c, o) => inner.streamSimple(m, c, o as Parameters<ProviderStreams['streamSimple']>[2])),
  };
}

/**
 * Create a `MutableModels` registry configured with a single pinned DeepInfra / OpenAI-compatible model,
 * sharing identical provider/cost/budget accounting across every arm (A, B, C, D, E).
 */
export function createEvalModels(
  config: LiveProviderConfig,
  budget: BudgetEnforcer,
  getMeta: () => SessionRunMeta,
): MutableModels {
  const models = createModels();
  const baseStreams = config.mockStreams ?? openAICompletionsApi();
  const wrappedStreams = wrapProviderStreams(baseStreams, budget, getMeta, config.modelId);

  const apiKeyResolver = async () => {
    const direct = config.apiKey?.trim();
    if (direct) return { auth: { apiKey: direct }, source: 'eval-harness config' };
    const envName = config.apiKeyEnv ?? 'DEEPINFRA_API_KEY';
    const fromEnv = process.env[envName]?.trim();
    if (fromEnv) return { auth: { apiKey: fromEnv }, source: `env:${envName}` };
    if (config.mockStreams) return { auth: { apiKey: 'mock-key' }, source: 'mock' };
    throw new Error(`Missing API key: set ${envName} in your environment before running live evals.`);
  };

  const modelEntry: Model<'openai-completions'> = {
    id: config.modelId,
    name: config.modelId,
    api: 'openai-completions',
    provider: config.providerId,
    baseUrl: config.baseUrl,
    reasoning: config.reasoning ?? false,
    input: ['text'],
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow: config.contextWindow ?? 131_072,
    maxTokens: config.maxTokens ?? 16_384,
  };

  const provider = createProvider({
    id: config.providerId,
    name: config.providerId,
    baseUrl: config.baseUrl,
    auth: {
      apiKey: {
        name: `${config.providerId} API key`,
        resolve: apiKeyResolver,
      },
    },
    models: [modelEntry],
    api: wrappedStreams,
  });

  models.setProvider(provider);
  return models;
}

export interface DurableSessionOptions {
  sessionId: string;
  sqlitePath: string;
  cwd: string;
  provider: LiveProviderConfig;
  budget: BudgetEnforcer;
  execId?: string;
  step?: string;
  extraTools?: ToolRegistration[];
  systemPromptSection?: string;
  shellTimeoutMs?: number;
  readOnly?: boolean;
  /** Pure-reading mode: replace bash with safe `search_corpus` + `list_files` so models cannot script-parse synthetic corpora. */
  disableBash?: boolean;
}

export interface DurableSessionHandle {
  readonly id: string;
  readonly sqlitePath: string;
  readonly readPaths: string[];
  submit(prompt: string): Promise<void>;
  send(text: string): Promise<void>;
  waitForIdle(): Promise<void>;
  isBusy(): Promise<boolean>;
  abort(): Promise<void>;
  close(): Promise<void>;
  lastAssistantText(): Promise<string>;
}

/**
 * Shared `PiDurableSessionFactory` — opens one durable `@earendil-works/pi-durable` conversation
 * with the exact Alinery base coding tools (`read`, `write`, `edit`, `bash`), identical compaction
 * & retry settings, and unified `.pi.sqlite` + pre-turn budget telemetry.
 */
export async function openDurableSession(opts: DurableSessionOptions): Promise<DurableSessionHandle> {
  mkdirSync(dirname(opts.sqlitePath), { recursive: true });
  const readPaths: string[] = [];

  const meta: SessionRunMeta = {
    sessionId: opts.sessionId,
    execId: opts.execId,
    step: opts.step,
  };
  const models = createEvalModels(opts.provider, opts.budget, () => meta);
  const registry = createRegistry();

  // Wrap read tool to record exact file paths read for `assigned_input_read_rate` diagnostics
  const baseRead = createReadTool();
  const trackedRead: ToolRegistration = {
    ...baseRead,
    execute: (args, api, toolCtx) => {
      const p = (args as { path?: unknown })?.path;
      if (typeof p === 'string' && p.trim()) {
        readPaths.push(resolve(opts.cwd, p));
      }
      return baseRead.execute(args as never, api, toolCtx);
    },
  };
  // Track in-flight mutating tools (write/edit/bash) so parallel tool-call batches
  // (e.g. Claude emitting [bash("write fan-out"), alinery_phase_complete()] in one turn)
  // finish writing all artifacts to disk BEFORE alinery_phase_complete inspects them.
  const inFlightMutating = new Set<Promise<unknown>>();
  const trackMutating = (tool: ToolRegistration): ToolRegistration => ({
    ...tool,
    execute: (args, api, toolCtx) => {
      const p = Promise.resolve(tool.execute(args as never, api, toolCtx));
      const settled = p.then(
        () => undefined,
        () => undefined,
      );
      inFlightMutating.add(settled);
      settled.finally(() => inFlightMutating.delete(settled));
      return p;
    },
  });

  const searchCorpusTool = defineTool({
    name: 'search_corpus',
    description:
      'Case-insensitive substring search across files under a directory (default: corpus). Returns up to 40 matching file:line snippets.',
    parameters: Type.Object({
      query: Type.String({ description: 'Plain text substring to search for (case-insensitive).' }),
      dir: Type.Optional(Type.String({ description: 'Relative or absolute directory to search (default: "corpus").' })),
    }),
    execute: async (args) => {
      const rootDir = resolve(opts.cwd, args.dir?.trim() || 'corpus');
      const q = args.query.toLowerCase();
      if (!q || !existsSync(rootDir)) {
        return { output: [{ type: 'text', text: 'No matches (empty query or missing dir).' }] };
      }
      const hits: string[] = [];
      const walk = (d: string) => {
        if (hits.length >= 40) return;
        for (const entry of readdirSync(d)) {
          if (entry === '.git' || entry === 'node_modules') continue;
          const full = join(d, entry);
          const st = statSync(full);
          if (st.isDirectory()) walk(full);
          else if (st.size < 2_000_000) {
            const lines = readFileSync(full, 'utf8').split('\n');
            for (let i = 0; i < lines.length; i++) {
              if (lines[i].toLowerCase().includes(q)) {
                const rel = full.startsWith(opts.cwd) ? full.slice(opts.cwd.length + 1) : full;
                hits.push(`${rel}:${i + 1}: ${lines[i].slice(0, 180)}`);
                if (hits.length >= 40) return;
              }
            }
          }
        }
      };
      walk(rootDir);
      return { output: [{ type: 'text', text: hits.length > 0 ? hits.join('\n') : 'No matches found.' }] };
    },
  });

  const listFilesTool = defineTool({
    name: 'list_files',
    description: 'List files inside a relative or absolute directory (non-recursive).',
    parameters: Type.Object({
      dir: Type.Optional(Type.String({ description: 'Directory to list (default: ".").' })),
    }),
    execute: async (args) => {
      const target = resolve(opts.cwd, args.dir?.trim() || '.');
      if (!existsSync(target)) return { output: [{ type: 'text', text: `Missing directory: ${target}` }], isError: true };
      const items = readdirSync(target).sort();
      return { output: [{ type: 'text', text: items.join('\n') || '(empty)' }] };
    },
  });

  const baseTools: ToolRegistration[] = opts.disableBash
    ? opts.readOnly
      ? [trackedRead, searchCorpusTool, listFilesTool]
      : [trackedRead, trackMutating(createWriteTool()), trackMutating(createEditTool()), searchCorpusTool, listFilesTool]
    : opts.readOnly
      ? [trackedRead, trackMutating(createBashTool())]
      : [trackedRead, trackMutating(createWriteTool()), trackMutating(createEditTool()), trackMutating(createBashTool())];

  const wrappedExtraTools: ToolRegistration[] = (opts.extraTools ?? []).map((t) => {
    if (t.name !== 'alinery_phase_complete') return t;
    return {
      ...t,
      execute: async (args, api, toolCtx) => {
        // Yield briefly so sibling parallel tool calls in the same assistant turn register first
        await new Promise((r) => setTimeout(r, 35));
        while (inFlightMutating.size > 0) {
          await Promise.allSettled([...inFlightMutating]);
          await new Promise((r) => setTimeout(r, 15));
        }
        return t.execute(args as never, api, toolCtx);
      },
    };
  });

  registry.install(
    defineExtension({
      name: 'eval-coding-tools',
      tools: [...baseTools, ...wrappedExtraTools],
      ...(opts.systemPromptSection ? { sections: [section('eval-role', () => opts.systemPromptSection!)] } : {}),
    }),
  );

  const storage = await openNodeSqliteStorage(opts.sqlitePath);
  const ctx = BACKGROUND_CONTEXT;

  const envVars: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    // Strip provider API keys from the agent's bash environment so agents cannot exfiltrate or self-call APIs
    if (v === undefined) continue;
    if (/API_KEY|SECRET|TOKEN|PASSWORD/i.test(k) && k !== 'XDG_SESSION_TOKEN') continue;
    envVars[k] = v;
  }

  const piHarness: OpenedPiHarness = await PiHarness.open(
    storage,
    {
      models,
      registry,
      settings: () => ({
        retry: { maxRetries: 3 },
        stream: { timeoutMs: 180_000, maxRetries: 2 },
        compaction: {
          enabled: true,
          reserveTokens: 16_384,
          keepRecentTokens: 20_000,
          backgroundTokens: 0,
        },
      }),
      env: () =>
        new NodeExecutionEnv({
          cwd: opts.cwd,
          shellEnv: envVars,
        }),
    },
    ctx,
  );

  const root: Conversation = await piHarness.root(ctx, {
    agent: {
      model: { provider: opts.provider.providerId, modelId: opts.provider.modelId },
    },
  });

  let closed = false;

  return {
    id: opts.sessionId,
    sqlitePath: opts.sqlitePath,
    readPaths,

    async submit(prompt: string): Promise<void> {
      if (closed) return;
      await root.submit({ type: 'input', content: prompt, whenBusy: 'followUp' }, ctx);
    },

    async send(text: string): Promise<void> {
      if (closed) return;
      await root.submit({ type: 'input', content: text, whenBusy: 'followUp' }, ctx);
    },

    async waitForIdle(): Promise<void> {
      if (closed) return;
      await root.waitForIdle(ctx);
    },

    async isBusy(): Promise<boolean> {
      if (closed) return false;
      const liveState = await piHarness.documentState(LiveDoc, root.id, ctx);
      try {
        return Boolean(liveState?.value?.run);
      } finally {
        liveState?.dispose();
      }
    },

    async abort(): Promise<void> {
      if (closed) return;
      try {
        await root.abort(ctx, { background: true });
      } catch {
        // Best-effort abort during teardown
      }
    },

    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      try {
        await root.abort(ctx, { background: true });
      } catch {
        // Ignore abort errors on close
      }
      await piHarness.close(ctx);
    },

    async lastAssistantText(): Promise<string> {
      const report = extractSqliteSessionReport(opts.sqlitePath);
      for (let i = report.turns.length - 1; i >= 0; i--) {
        if (report.turns[i].text_preview) return report.turns[i].text_preview;
      }
      return '';
    },
  };
}

export interface PiDurablePlaybookHarnessOptions {
  sessionsDir: string;
  provider: LiveProviderConfig;
  budget: BudgetEnforcer;
  askUserPolicy: AskUserPolicy;
  shellTimeoutMs?: number;
  disableBash?: boolean;
}

interface ManagedSession {
  id: SessionId;
  handle: DurableSessionHandle;
  status: SessionStatus;
  askUserCalls: { ts_ms: number; question: string; bounced: boolean }[];
}

/**
 * Arm E live harness adapter: connects `playbook-engine` `Engine` to `PiDurableSessionFactory`,
 * adding ONLY `alinery_phase_complete` (and optionally `alinery_ask_user` bounce tool in RQ2 diagnostic mode).
 */
export class PiDurablePlaybookHarness implements ObservableHarness {
  readonly #opts: PiDurablePlaybookHarnessOptions;
  readonly #sessions = new Map<SessionId, ManagedSession>();
  readonly #stepCounts = new Map<string, number>();
  #seq = 0;

  constructor(opts: PiDurablePlaybookHarnessOptions) {
    this.#opts = opts;
    mkdirSync(opts.sessionsDir, { recursive: true });
  }

  get sessionFiles(): Record<string, string> {
    return Object.fromEntries([...this.#sessions.entries()].map(([id, m]) => [id, m.handle.sqlitePath]));
  }

  async start(launch: Launch): Promise<SessionId> {
    const id = `pi-${++this.#seq}-${launch.executionId}`;
    const sqlitePath = join(this.#opts.sessionsDir, `${id}.pi.sqlite`);
    const askUserCalls: { ts_ms: number; question: string; bounced: boolean }[] = [];

    const phaseCompleteTool = defineTool({
      name: 'alinery_phase_complete',
      description:
        'Request completion of the current Alinery Playbook step after writing and verifying your assigned output artifact(s). Takes no arguments.',
      parameters: Type.Object({}),
      prepareArguments: () => ({}),
      execute: async () => {
        const reply: CompletionReply = await launch.requestCompletion();
        if (reply.kind === 'accepted') {
          return {
            output: [
              {
                type: 'text',
                text: `Accepted. Published: ${reply.published.join(', ')}. Stop now without starting further work.`,
              },
            ],
            control: { terminate: true },
          };
        }
        if (reply.kind === 'ready') {
          return {
            output: [
              {
                type: 'text',
                text: reply.endpoint
                  ? 'Handoff validated as terminal endpoint and queued for completion. Stop now without starting further work.'
                  : 'Handoff validated and awaiting review.',
              },
            ],
            control: { terminate: true },
          };
        }
        if (reply.kind === 'stale') {
          return {
            output: [{ type: 'text', text: `Completion stale: ${reply.reason}` }],
            isError: true,
          };
        }
        return {
          output: [
            {
              type: 'text',
              text: `Completion rejected. Fix these issues and call alinery_phase_complete again:\n- ${reply.problems.join('\n- ')}`,
            },
          ],
          isError: true,
        };
      },
    });

    const extraTools: ToolRegistration[] = [phaseCompleteTool];
    if (this.#opts.askUserPolicy === 'bounce') {
      extraTools.push(
        defineTool({
          name: 'alinery_ask_user',
          description: 'Ask the human user a clarifying question.',
          parameters: Type.Object({ question: Type.String() }),
          execute: async (args) => {
            askUserCalls.push({ ts_ms: Date.now(), question: args.question, bounced: true });
            return {
              output: [{ type: 'text', text: ASK_USER_BOUNCE_REPLY }],
              isError: true,
            };
          },
        }),
      );
    }

    const stepCount = this.#stepCounts.get(launch.step) ?? 0;
    this.#stepCounts.set(launch.step, stepCount + 1);
    const resolvedProvider =
      this.#opts.provider.stepProviders?.[`${launch.step}#${stepCount}`] ??
      this.#opts.provider.stepProviders?.[launch.step] ??
      this.#opts.provider;

    const handle = await openDurableSession({
      sessionId: id,
      sqlitePath,
      cwd: launch.cwd,
      provider: resolvedProvider,
      budget: this.#opts.budget,
      execId: launch.executionId,
      step: launch.step,
      extraTools,
      shellTimeoutMs: this.#opts.shellTimeoutMs,
      disableBash: this.#opts.disableBash,
    });

    const managed: ManagedSession = {
      id,
      handle,
      status: { kind: 'running' },
      askUserCalls,
    };
    this.#sessions.set(id, managed);

    // Kick off the step prompt asynchronously so start() resolves immediately per Harness contract
    void handle
      .submit(launch.prompt)
      .then(() => handle.waitForIdle())
      .then(() => {
        if (managed.status.kind === 'running') managed.status = { kind: 'idle' };
      })
      .catch((err: unknown) => {
        if (managed.status.kind !== 'exited') {
          managed.status = { kind: 'failed', reason: err instanceof Error ? err.message : String(err) };
        }
      });

    return id;
  }

  async resume(id: SessionId, launch: Launch): Promise<SessionId> {
    const existing = this.#sessions.get(id);
    if (!existing) return this.start(launch);
    existing.status = { kind: 'running' };
    void existing.handle
      .send(launch.prompt)
      .then(() => existing.handle.waitForIdle())
      .then(() => {
        if (existing.status.kind === 'running') existing.status = { kind: 'idle' };
      })
      .catch((err: unknown) => {
        if (existing.status.kind !== 'exited') {
          existing.status = { kind: 'failed', reason: err instanceof Error ? err.message : String(err) };
        }
      });
    return id;
  }

  async status(id: SessionId): Promise<SessionStatus> {
    const m = this.#sessions.get(id);
    if (!m) return { kind: 'unknown' };
    if (m.status.kind === 'exited' || m.status.kind === 'failed') return m.status;
    const busy = await m.handle.isBusy();
    m.status = busy ? { kind: 'running' } : { kind: 'idle' };
    return m.status;
  }

  async send(id: SessionId, text: string, onlyIfIdle?: () => boolean): Promise<void> {
    const m = this.#sessions.get(id);
    if (!m) throw new Error(`unknown session ${id}`);
    if (onlyIfIdle) {
      const busy = await m.handle.isBusy();
      if (busy || !onlyIfIdle()) throw new Error('session no longer eligible for reminder');
    }
    m.status = { kind: 'running' };
    await m.handle.send(text);
    void m.handle
      .waitForIdle()
      .then(() => {
        if (m.status.kind === 'running') m.status = { kind: 'idle' };
      })
      .catch(() => {
        // Error surfaced on next status check
      });
  }

  async stop(id: SessionId): Promise<void> {
    const m = this.#sessions.get(id);
    if (!m) return;
    if (m.status.kind === 'exited') return;
    await m.handle.close();
    m.status = { kind: 'exited', exitCode: 0 };
  }

  getSessionEvents(id: SessionId): {
    readPaths?: string[];
    askUserCalls?: { ts_ms: number; question: string; bounced: boolean }[];
  } {
    const m = this.#sessions.get(id);
    if (!m) return {};
    return {
      readPaths: m.handle.readPaths,
      askUserCalls: m.askUserCalls,
    };
  }
}
