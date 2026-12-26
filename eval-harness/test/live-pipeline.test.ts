import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  type Api,
  type AssistantMessage,
  type Model,
  type ProviderStreams,
  createAssistantMessageEventStream,
} from '@earendil-works/pi-ai';
import { buildV1CodingSuite } from '../benchmarks/v1-coding/build-suite.ts';
import { runEvalBatch } from '../src/batch.ts';
import { gradeCodingSubmission } from '../src/graders/codingGrader.ts';
import { createCanonicalCodingSubmission } from '../src/graders/sanitizer.ts';
import { DEEPINFRA_BASE_URL } from '../src/harnesses/piDurableRunner.ts';
import { runPreflight } from '../src/preflight.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const MINIMAL_PLAYBOOK = resolve(HERE, '..', 'playbooks', 'minimal-verify-loop', 'playbook.md');

/**
 * Deterministic mock `ProviderStreams` driving the REAL `@earendil-works/pi-durable` loop
 * (`openNodeSqliteStorage`, `Harness.open`, `read`/`write`/`edit`/`bash`, `alinery_phase_complete`)
 * at $0 API cost.
 */
function makeMockCodingStreams(): ProviderStreams {
  const mkMsg = (
    model: Model<Api>,
    content: AssistantMessage['content'],
    stopReason: AssistantMessage['stopReason'],
  ): AssistantMessage => ({
    role: 'assistant',
    content,
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 1200,
      output: 300,
      cacheRead: 200,
      cacheWrite: 0,
      totalTokens: 1700,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason,
    timestamp: Date.now(),
  });

  const handle = (model: Model<Api>, context: Parameters<ProviderStreams['stream']>[1]) => {
    const stream = createAssistantMessageEventStream();
    const messages = context.messages ?? [];
    const firstUser = messages.find((m) => m.role === 'user');
    const promptText =
      firstUser && typeof firstUser.content === 'string'
        ? firstUser.content
        : firstUser && Array.isArray(firstUser.content)
          ? firstUser.content.map((p) => (p.type === 'text' ? p.text : '')).join('\n')
          : '';

    const toolResultsCount = messages.filter((m) => m.role === 'toolResult').length;

    // Extract assigned output path from Engine assignment block if present (Arm E).
    // Check `finalReportMatch` FIRST because `verify` lists `change-report.md` as an input too!
    const finalReportMatch = promptText.match(/final-report\.md\s*->\s*(\S+)/);
    const changeReportMatch = promptText.match(/change-report\.md\s*->\s*(\S+)/);

    let msg: AssistantMessage;

    if (finalReportMatch) {
      // Arm E: verify step -> write final-report.md and call alinery_phase_complete
      if (toolResultsCount === 0) {
        msg = mkMsg(
          model,
          [
            {
              type: 'toolCall',
              id: 'call_write_final',
              name: 'write',
              arguments: {
                path: finalReportMatch[1],
                content: '# Final Verification Report\nVerified `get()` recency refresh and `peek()` behavior cleanly.\n',
              },
            },
          ],
          'toolUse',
        );
      } else if (toolResultsCount === 1) {
        msg = mkMsg(
          model,
          [{ type: 'toolCall', id: 'call_complete_verify', name: 'alinery_phase_complete', arguments: {} }],
          'toolUse',
        );
      } else {
        msg = mkMsg(model, [{ type: 'text', text: 'Verification complete.' }], 'stop');
      }
    } else if (changeReportMatch) {
      // Arm E: implement step -> fix src/cache.mjs LRU get() + peek(), write change-report.md, then call alinery_phase_complete
      if (toolResultsCount === 0) {
        msg = mkMsg(
          model,
          [
            {
              type: 'toolCall',
              id: 'call_fix_cache',
              name: 'edit',
              arguments: {
                path: 'src/cache.mjs',
                oldText: `    // BUG-5: does NOT refresh LRU recency on get()!\n    this.stats.hits += 1;\n    return entry.value;\n  }`,
                newText: `    this.map.delete(key);\n    this.map.set(key, entry);\n    this.stats.hits += 1;\n    return entry.value;\n  }\n\n  peek(key) {\n    const entry = this.map.get(key);\n    if (!entry) return undefined;\n    if (entry.expiresAt !== null && this.now() >= entry.expiresAt) {\n      this.map.delete(key);\n      this.stats.expirations += 1;\n      return undefined;\n    }\n    return entry.value;\n  }`,
              },
            },
            {
              type: 'toolCall',
              id: 'call_write_report',
              name: 'write',
              arguments: {
                path: changeReportMatch[1],
                content: '# Change Report\nFixed LRU recency refresh in `get()` and added `peek()` in `src/cache.mjs`.\n',
              },
            },
          ],
          'toolUse',
        );
      } else if (toolResultsCount === 2) {
        msg = mkMsg(
          model,
          [{ type: 'toolCall', id: 'call_complete_impl', name: 'alinery_phase_complete', arguments: {} }],
          'toolUse',
        );
      } else {
        msg = mkMsg(model, [{ type: 'text', text: 'Implement step complete.' }], 'stop');
      }
    } else {
      // Arm A (single_agent): intentionally does NOT fix the bug (simulates single-agent missing peek())
      msg = mkMsg(model, [{ type: 'text', text: 'Finished inspecting cache.mjs.' }], 'stop');
    }

    queueMicrotask(() => {
      stream.push({ type: 'start', partial: msg });
      stream.push({ type: 'done', reason: msg.stopReason === 'toolUse' ? 'toolUse' : 'stop', message: msg });
      stream.end(msg);
    });
    return stream;
  };

  return {
    stream: handle,
    streamSimple: handle,
  };
}

test('minimal-verify-loop playbook passes Tier 0 static preflight with zero warnings', () => {
  const src = readFileSync(MINIMAL_PLAYBOOK, 'utf8');
  const report = runPreflight(src, { maxExecutions: 20, requireAutoAdvance: true });
  assert.equal(report.ok, true, JSON.stringify(report.issues));
  assert.equal(report.loopWarnings.length, 0);
  assert.equal(report.blockingFindings.length, 0);
  assert.equal(report.playbook?.steps.length, 2);
});

test('v1-coding 12-task benchmark sanity: every task passes P2P and fails hidden F2P on base commit', () => {
  const { suite } = buildV1CodingSuite();
  assert.equal(suite.tasks.length, 12);

  for (const task of suite.tasks) {
    const emptySub = createCanonicalCodingSubmission({
      patchDiff: '',
      deliverableMd: '',
      untrackedFiles: [],
      modifiedFiles: [],
    });
    const grade = gradeCodingSubmission(task, emptySub);
    assert.equal(grade.p2p_passed, true, `P2P should pass on base commit for ${task.task_id}: ${grade.details}`);
    assert.ok(
      grade.f2p_passed < grade.f2p_total,
      `Hidden F2P MUST fail on base commit for ${task.task_id} (got ${grade.f2p_passed}/${grade.f2p_total})`,
    );
    assert.equal(grade.resolved, false, `Unmodified repo must not resolve ${task.task_id}`);
  }
});

test('Phase 2 live pi-durable batch pipeline executes Arm A vs Arm E (minimal-verify-loop), persists .pi.sqlite, grades, and resumes', async () => {
  const { suite } = buildV1CodingSuite();
  const cacheLruTask = suite.tasks.find((t) => t.task_id === 'cache-01-lru-recency')!;
  assert.ok(cacheLruTask);

  const outDir = mkdtempSync(join(tmpdir(), 'alinery-batch-p2-'));
  try {
    const mockStreams = makeMockCodingStreams();
    const runOpts = {
      runId: 'p2-mock-batch',
      suite: { suite_id: 'p2-mini', tasks: [cacheLruTask] },
      arms: [
        { id: 'single_agent', arm: 'single_agent' as const },
        { id: 'fam_minimal', arm: 'fam_playbook' as const, playbookPath: MINIMAL_PLAYBOOK },
      ],
      repeats: 1,
      provider: {
        providerId: 'deepinfra',
        modelId: 'Qwen/Qwen3-Coder-30B-A3B-Instruct',
        baseUrl: DEEPINFRA_BASE_URL,
        mockStreams,
      },
      perTrialBudgets: {
        max_cost_usd: 1.0,
        max_total_tokens: 100_000,
        max_wall_clock_ms: 60_000,
        max_executions: 6,
      },
      maxGlobalUsd: 10.0,
      askUserPolicy: 'disable' as const,
      outDir,
      concurrency: 1,
      resume: false,
    };

    const summary = await runEvalBatch(runOpts);
    assert.equal(summary.total_trials_completed, 2);
    assert.equal(summary.arms.fam_minimal.pass_at_1, 1);
    assert.equal(summary.arms.single_agent.pass_at_1, 0);
    assert.ok(summary.total_usd_cost > 0);
    assert.ok(existsSync(join(outDir, 'summary.md')));
    assert.ok(existsSync(join(outDir, 'batch-state.jsonl')));

    // Verify --resume skips both already-completed trials cleanly without adding extra spend
    const resumed = await runEvalBatch({ ...runOpts, resume: true });
    assert.equal(resumed.total_trials_completed, 2);
    assert.equal(resumed.total_usd_cost, summary.total_usd_cost);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});
