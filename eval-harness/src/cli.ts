#!/usr/bin/env node
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePlaybookMd } from '../../playbook-engine/src/playbook-md.ts';
import type { StateJson } from '../../playbook-engine/src/state.ts';
import { compilePlaybookToAblationPrompt } from './ablationCompiler.ts';
import { type ArmSpec, buildBatchSummary, renderBatchSummaryMarkdown, runEvalBatch, type SuiteFile } from './batch.ts';
import { computeTraceDiagnostics } from './graders/traceDiagnostics.ts';
import { DEEPINFRA_BASE_URL } from './harnesses/piDurableRunner.ts';
import { runPreflight } from './preflight.ts';
import type { ArmId, AskUserPolicy, EvalTraceSidecar, TrialOutcome, UsageBundle } from './types.ts';

/** Load `eval-harness/.env.local` into process.env if present (never overriding existing env vars). */
function loadEnvLocal(): void {
  const envPath = resolve(dirname(fileURLToPath(import.meta.url)), '..', '.env.local');
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim().replace(/^export\s+/, '');
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = val;
  }
}

loadEnvLocal();

function parseFlags(args: string[]): { positional: string[]; flags: Record<string, string | boolean> } {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function parseArmSpecs(raw: string, defaultPlaybookPath?: string): ArmSpec[] {
  // Format: comma-separated entries of either `<arm>` or `<id>=<arm>` or `<id>=<arm>:<playbookPath>`
  // Examples:
  //   single_agent,freeform_subagents,prompt_matched:playbooks/minimal-verify-loop/playbook.md,fam_min=fam_playbook:playbooks/minimal-verify-loop/playbook.md
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      let id = '';
      let rest = entry;
      const eq = entry.indexOf('=');
      if (eq >= 0) {
        id = entry.slice(0, eq).trim();
        rest = entry.slice(eq + 1).trim();
      }
      const colon = rest.indexOf(':');
      const arm = (colon >= 0 ? rest.slice(0, colon) : rest).trim() as ArmId;
      const playbookPath = colon >= 0 ? rest.slice(colon + 1).trim() : defaultPlaybookPath;
      return { id: id || arm, arm, ...(playbookPath ? { playbookPath } : {}) };
    });
}

function cmdPreflight(args: string[]): number {
  const { positional, flags } = parseFlags(args);
  const path = positional[0];
  if (!path) {
    console.error('Usage: cli.ts preflight <playbook.md> [--max-executions N] [--require-auto-advance] [--forbid a,b] [--json]');
    return 2;
  }
  const src = readFileSync(resolve(path), 'utf8');
  const forbid = typeof flags.forbid === 'string' ? flags.forbid.split(',').filter(Boolean) : undefined;
  const report = runPreflight(src, {
    maxExecutions: typeof flags['max-executions'] === 'string' ? Number(flags['max-executions']) : 24,
    requireAutoAdvance: flags['require-auto-advance'] === true,
    forbiddenTokens: forbid,
  });

  if (flags.json === true) {
    console.log(
      JSON.stringify(
        {
          ok: report.ok,
          sha256: report.sha256,
          key: report.playbook?.key ?? null,
          steps: report.playbook?.steps.length ?? 0,
          estimated_prompt_tokens: report.estimatedPromptTokens,
          trace: report.traceReport
            ? {
                states: report.traceReport.states,
                rollouts: report.traceReport.rollouts,
                completeTo: report.traceReport.completeTo,
                truncated: report.traceReport.truncated,
                blockingFindings: report.blockingFindings.length,
              }
            : null,
          issues: report.issues,
        },
        null,
        2,
      ),
    );
  } else {
    const status = report.ok ? 'PASS' : 'FAIL';
    console.log(
      `[${status}] ${path} (key=${report.playbook?.key ?? 'invalid'}, steps=${report.playbook?.steps.length ?? 0}, ~${report.estimatedPromptTokens.total} prompt tokens, completeTo=${report.traceReport?.completeTo ?? 0})`,
    );
    for (const issue of report.issues) {
      console.log(`  - [${issue.severity}/${issue.gate}] ${issue.code}: ${issue.message}`);
    }
  }
  return report.ok ? 0 : 1;
}

function cmdVerifyBundled(args: string[]): number {
  const { flags } = parseFlags(args);
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const playbooksDir = join(repoRoot, 'alinery-app', 'src-tauri', 'playbooks');
  const files: string[] = [];
  if (existsSync(playbooksDir)) {
    for (const entry of readdirSync(playbooksDir).sort()) {
      const candidate = join(playbooksDir, entry, 'playbook.md');
      if (existsSync(candidate)) files.push(candidate);
    }
  }
  const evalPlaybooksDir = join(repoRoot, 'eval-harness', 'playbooks');
  if (existsSync(evalPlaybooksDir)) {
    for (const entry of readdirSync(evalPlaybooksDir).sort()) {
      const candidate = join(evalPlaybooksDir, entry, 'playbook.md');
      if (existsSync(candidate)) files.push(candidate);
    }
  }
  const whitepaperPb = join(repoRoot, 'whitepaper', 'examples', 'alinery', 'playbook.md');
  if (existsSync(whitepaperPb)) files.push(whitepaperPb);

  let failed = 0;
  for (const file of files) {
    const src = readFileSync(file, 'utf8');
    const report = runPreflight(src, { maxExecutions: 20, maxStates: 15_000 });
    const rel = file.slice(repoRoot.length + 1);
    const label = report.ok ? 'PASS' : 'FAIL';
    if (!report.ok) failed += 1;
    if (flags.json !== true) {
      console.log(
        `[${label}] ${rel} | steps=${report.playbook?.steps.length ?? 0} | ~${report.estimatedPromptTokens.total} tok | completeTo=${report.traceReport?.completeTo ?? 0} | issues=${report.issues.length}`,
      );
      for (const issue of report.issues) {
        console.log(`    * [${issue.severity}/${issue.gate}] ${issue.code}: ${issue.message}`);
      }
    }
  }
  return failed === 0 ? 0 : 1;
}

function cmdCompileAblation(args: string[]): number {
  const { positional, flags } = parseFlags(args);
  const path = positional[0];
  if (!path) {
    console.error('Usage: cli.ts compile-ablation <playbook.md> [--worktree DIR] [--artifacts DIR] [--out FILE]');
    return 2;
  }
  const src = readFileSync(resolve(path), 'utf8');
  const compiled = compilePlaybookToAblationPrompt(src, {
    taskName: typeof flags['task-name'] === 'string' ? flags['task-name'] : 'eval-task',
    taskSlug: typeof flags['task-slug'] === 'string' ? flags['task-slug'] : 'eval-task',
    worktree: typeof flags.worktree === 'string' ? flags.worktree : '/workspace/worktree',
    artifactsDir: typeof flags.artifacts === 'string' ? flags.artifacts : '/workspace/artifacts',
    ticketFile: typeof flags.ticket === 'string' ? flags.ticket : '/workspace/artifacts/00-ticket.md',
    maxConcurrency: typeof flags.concurrency === 'string' ? Number(flags.concurrency) : 6,
  });
  if (typeof flags.out === 'string') {
    writeFileSync(resolve(flags.out), compiled.prompt, 'utf8');
    console.log(
      `Wrote Arm D prompt (${compiled.stepCount} steps, ${compiled.edgeCount} edges, sha256=${compiled.promptSha256.slice(0, 12)}) to ${flags.out}`,
    );
  } else {
    process.stdout.write(compiled.prompt);
  }
  return 0;
}

function cmdDiagnose(args: string[]): number {
  const { positional } = parseFlags(args);
  const bundleDir = positional[0];
  if (!bundleDir) {
    console.error('Usage: cli.ts diagnose <bundle-dir>');
    return 2;
  }
  const dir = resolve(bundleDir);
  const pbSource = readFileSync(join(dir, 'playbook.md'), 'utf8');
  const parsed = parsePlaybookMd(pbSource);
  if (!parsed.playbook) throw new Error('Invalid playbook.md in bundle');
  const stateJson = JSON.parse(readFileSync(join(dir, 'execution.json'), 'utf8')) as StateJson;
  const trace = JSON.parse(readFileSync(join(dir, 'eval-trace.json'), 'utf8')) as EvalTraceSidecar;
  const usage = JSON.parse(readFileSync(join(dir, 'usage.json'), 'utf8')) as UsageBundle;
  const outcome = JSON.parse(readFileSync(join(dir, 'outcome.json'), 'utf8')) as TrialOutcome;

  const diag = computeTraceDiagnostics({
    playbook: parsed.playbook,
    stateJson,
    trace,
    usage,
    outcome,
  });
  console.log(JSON.stringify(diag, null, 2));
  return 0;
}

async function cmdRun(args: string[]): Promise<number> {
  const { flags } = parseFlags(args);
  const suitePath = typeof flags.suite === 'string' ? resolve(flags.suite) : '';
  const modelId = typeof flags.model === 'string' ? flags.model : '';
  const outDir = typeof flags.out === 'string' ? resolve(flags.out) : '';
  if (!suitePath || !modelId || !outDir) {
    console.error(
      'Usage: cli.ts run --suite <suite.json> --model <model-id> --out <dir> --arms <spec> ' +
        '[--provider deepinfra] [--base-url URL] [--api-key-env DEEPINFRA_API_KEY] ' +
        '[--repeats 3] [--max-global-usd 100] [--max-trial-usd 1.5] [--max-tokens 400000] ' +
        '[--max-wall-ms 900000] [--concurrency 3] [--ask-user-policy disable|bounce] [--resume] [--limit-tasks N]',
    );
    return 2;
  }

  const suite = JSON.parse(readFileSync(suitePath, 'utf8')) as SuiteFile;
  if (typeof flags['limit-tasks'] === 'string') {
    const n = Number(flags['limit-tasks']);
    if (Number.isFinite(n) && n > 0) suite.tasks = suite.tasks.slice(0, n);
  }

  const defaultPlaybook = typeof flags.playbook === 'string' ? flags.playbook : undefined;
  const armsRaw =
    typeof flags.arms === 'string'
      ? flags.arms
      : 'single_agent,freeform_subagents,prompt_matched,fam_playbook';
  const arms = parseArmSpecs(armsRaw, defaultPlaybook);

  const providerId = typeof flags.provider === 'string' ? flags.provider : 'deepinfra';
  const baseUrl = typeof flags['base-url'] === 'string' ? flags['base-url'] : DEEPINFRA_BASE_URL;
  const apiKeyEnv = typeof flags['api-key-env'] === 'string' ? flags['api-key-env'] : 'DEEPINFRA_API_KEY';

  const ratesOverride =
    typeof flags['input-price'] === 'string' && typeof flags['output-price'] === 'string'
      ? {
          provider: providerId,
          input: Number(flags['input-price']),
          cache_read: Number(flags['cache-read-price'] ?? flags['input-price']),
          cache_write: Number(flags['input-price']),
          output: Number(flags['output-price']),
          reasoning: Number(flags['output-price']),
        }
      : undefined;

  const stepProviders =
    typeof flags['step-providers-json'] === 'string'
      ? (JSON.parse(readFileSync(resolve(flags['step-providers-json']), 'utf8')) as Record<string, import('./harnesses/piDurableRunner.ts').LiveProviderConfig>)
      : undefined;

  const summary = await runEvalBatch({
    runId: typeof flags['run-id'] === 'string' ? flags['run-id'] : `run-${new Date().toISOString().replace(/[:.]/g, '-')}`,
    suite,
    arms,
    repeats: typeof flags.repeats === 'string' ? Number(flags.repeats) : 3,
    provider: {
      providerId,
      modelId,
      baseUrl,
      ...(typeof flags['api-key'] === 'string' ? { apiKey: flags['api-key'] } : { apiKeyEnv }),
      ...(typeof flags['context-window'] === 'string' ? { contextWindow: Number(flags['context-window']) } : {}),
      ...(typeof flags['max-output-tokens'] === 'string' ? { maxTokens: Number(flags['max-output-tokens']) } : {}),
      ...(typeof flags.temperature === 'string' ? { temperature: Number(flags.temperature) } : {}),
      ...(stepProviders ? { stepProviders } : {}),
    },
    perTrialBudgets: {
      max_cost_usd: typeof flags['max-trial-usd'] === 'string' ? Number(flags['max-trial-usd']) : 1.5,
      max_total_tokens: typeof flags['max-tokens'] === 'string' ? Number(flags['max-tokens']) : 4_000_000,
      max_wall_clock_ms: typeof flags['max-wall-ms'] === 'string' ? Number(flags['max-wall-ms']) : 900_000,
      max_executions: typeof flags['max-executions'] === 'string' ? Number(flags['max-executions']) : 24,
      max_step_repeats: typeof flags['max-step-repeats'] === 'string' ? Number(flags['max-step-repeats']) : 5,
      max_live_sessions: typeof flags['max-live-sessions'] === 'string' ? Number(flags['max-live-sessions']) : 6,
    },
    maxGlobalUsd: typeof flags['max-global-usd'] === 'string' ? Number(flags['max-global-usd']) : 100.0,
    askUserPolicy: (typeof flags['ask-user-policy'] === 'string' ? flags['ask-user-policy'] : 'disable') as AskUserPolicy,
    outDir,
    concurrency: typeof flags.concurrency === 'string' ? Number(flags.concurrency) : 3,
    resume: flags.resume === true,
    ratesOverride,
    onProgress: (msg) => console.log(msg),
  });

  console.log('\n' + renderBatchSummaryMarkdown(summary));
  return 0;
}

function cmdReport(args: string[]): number {
  const { positional, flags } = parseFlags(args);
  const outDir = positional[0];
  if (!outDir) {
    console.error('Usage: cli.ts report <batch-out-dir> [--repeats N]');
    return 2;
  }
  const dir = resolve(outDir);
  const ledgerPath = join(dir, 'batch-state.jsonl');
  if (!existsSync(ledgerPath)) {
    console.error(`No batch-state.jsonl found in ${dir}`);
    return 1;
  }
  const rows = readFileSync(ledgerPath, 'utf8')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  const summary = buildBatchSummary({
    runId: dir.split('/').pop() ?? 'batch',
    suiteId: 'resumed',
    modelId: rows[0]?.model_id ?? 'unknown',
    totalPlanned: rows.length,
    maxGlobalUsd: 100,
    stoppedByGlobalBudget: false,
    rows,
    repeats: typeof flags.repeats === 'string' ? Number(flags.repeats) : 3,
  });
  console.log(renderBatchSummaryMarkdown(summary));
  return 0;
}

const [cmd, ...rest] = process.argv.slice(2);
let exitCode = 0;
switch (cmd) {
  case 'preflight':
    exitCode = cmdPreflight(rest);
    break;
  case 'verify-bundled':
    exitCode = cmdVerifyBundled(rest);
    break;
  case 'compile-ablation':
    exitCode = cmdCompileAblation(rest);
    break;
  case 'diagnose':
    exitCode = cmdDiagnose(rest);
    break;
  case 'run':
    exitCode = await cmdRun(rest);
    break;
  case 'report':
    exitCode = cmdReport(rest);
    break;
  default:
    console.error('Alinery Eval Harness CLI');
    console.error('Commands: preflight | verify-bundled | compile-ablation | diagnose | run | report');
    exitCode = 2;
}
process.exit(exitCode);
