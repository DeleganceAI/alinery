import type { ToolRegistration } from "@earendil-works/pi-durable";

export interface PhaseBarrierOptions {
  /** Initial yield before checking in-flight mutating tools so sibling parallel calls in the same turn register first. */
  initialYieldMs?: number;
  /** Brief settle pause after an in-flight batch completes, in case another sibling call enters right behind it. */
  settlePollMs?: number;
  /** Optional cap (ms) on waiting for in-flight mutating tools. 0 / omitted waits until all in-flight tools settle. */
  maxWaitMs?: number;
}

const DEFAULT_INITIAL_YIELD_MS = 35;
const DEFAULT_SETTLE_POLL_MS = 15;

function sleep(ms: number, abortSignal?: AbortSignal): Promise<void> {
  if (ms <= 0 || abortSignal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      abortSignal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    abortSignal?.addEventListener("abort", onAbort, { once: true });
  });
}

function waitSettled(promises: Promise<void>[], abortSignal?: AbortSignal, remainingMs?: number): Promise<"settled" | "aborted" | "timeout"> {
  if (abortSignal?.aborted) return Promise.resolve("aborted");
  if (remainingMs !== undefined && remainingMs <= 0) return Promise.resolve("timeout");
  return new Promise((resolve) => {
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (reason: "settled" | "aborted" | "timeout") => {
      if (done) return;
      done = true;
      if (timer !== undefined) clearTimeout(timer);
      abortSignal?.removeEventListener("abort", onAbort);
      resolve(reason);
    };
    const onAbort = () => finish("aborted");
    abortSignal?.addEventListener("abort", onAbort, { once: true });
    if (remainingMs !== undefined) {
      timer = setTimeout(() => finish("timeout"), remainingMs);
    }
    void Promise.allSettled(promises).then(() => finish("settled"));
  });
}

/**
 * Per-conversation barrier ensuring `alinery_phase_complete` (and `xd://alinery_phase_complete`)
 * waits for sibling in-flight mutating tool calls (`write`, `edit`, `ast_edit`, `bash`) in the
 * same assistant turn to settle before scanning disk outputs.
 */
export class PhaseBarrier {
  private readonly inFlight = new Map<string, Set<Promise<void>>>();
  private readonly initialYieldMs: number;
  private readonly settlePollMs: number;
  private readonly maxWaitMs: number;

  constructor(options: PhaseBarrierOptions = {}) {
    this.initialYieldMs = options.initialYieldMs ?? DEFAULT_INITIAL_YIELD_MS;
    this.settlePollMs = options.settlePollMs ?? DEFAULT_SETTLE_POLL_MS;
    this.maxWaitMs = options.maxWaitMs ?? 0;
  }

  /** Track one mutating tool execution for `conversationId` without swallowing or altering its outcome. */
  track<T>(conversationId: string, run: () => Promise<T> | T): Promise<T> {
    let raw: Promise<T>;
    try {
      raw = Promise.resolve(run());
    } catch (error) {
      return Promise.reject(error);
    }
    let bucket = this.inFlight.get(conversationId);
    if (!bucket) {
      bucket = new Set();
      this.inFlight.set(conversationId, bucket);
    }
    const remove = () => {
      const current = this.inFlight.get(conversationId);
      if (!current) return;
      current.delete(settled);
      if (current.size === 0) this.inFlight.delete(conversationId);
    };
    // Absorb rejection on the barrier handle so rejected mutating tools never produce unhandled rejections,
    // and clean up synchronously on the same microtask tick that `raw` settles.
    const settled: Promise<void> = raw.then(remove, remove);
    bucket.add(settled);
    return raw;
  }

  /** Wrap a mutating `pi-durable` tool registration so every invocation is tracked per conversation. */
  wrapMutatingTool<T extends ToolRegistration>(tool: T): T {
    return {
      ...tool,
      execute: (args, api, ctx) => this.track(api.conversationId, () => tool.execute(args as never, api, ctx)),
    };
  }

  /** Wait until all sibling in-flight mutating tool calls for `conversationId` have settled. */
  async waitForMutating(conversationId: string, abortSignal?: AbortSignal): Promise<void> {
    const deadline = this.maxWaitMs > 0 ? Date.now() + this.maxWaitMs : undefined;
    const initialMs = deadline !== undefined ? Math.min(this.initialYieldMs, Math.max(0, deadline - Date.now())) : this.initialYieldMs;
    await sleep(initialMs, abortSignal);
    while (!abortSignal?.aborted) {
      const bucket = this.inFlight.get(conversationId);
      if (!bucket || bucket.size === 0) break;
      const remaining = deadline !== undefined ? Math.max(0, deadline - Date.now()) : undefined;
      const outcome = await waitSettled([...bucket], abortSignal, remaining);
      if (outcome !== "settled") break;
      const pollMs = deadline !== undefined ? Math.min(this.settlePollMs, Math.max(0, deadline - Date.now())) : this.settlePollMs;
      await sleep(pollMs, abortSignal);
    }
  }

  pendingCount(conversationId: string): number {
    return this.inFlight.get(conversationId)?.size ?? 0;
  }
}
