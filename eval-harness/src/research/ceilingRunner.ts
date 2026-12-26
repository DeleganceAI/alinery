#!/usr/bin/env node
/**
 * Phase 2 Bitter Lesson & Ceiling-Quality Runner (`v2-architect-to-code`).
 *
 * Tests whether playbooks still raise CEILING QUALITY even when frontier models make
 * ZERO checklist mistakes, via three orthogonal layers:
 *   Stage 1: Architect (Subject Model: Arm A vs Arm D vs Arm E) writes a grounded architecture
 *            decision + build brief (no code edits). Graded by Tier-1 `ArchQ` + Hidden 2nd-Order Traps.
 *   Stage 2: Downstream Implementation Transfer (100% objective): The blinded architecture doc
 *            is handed to a fixed downstream implementer (`DeepSeek-V4.1-Flash` single_agent) on a
 *            fresh repo clone, and the resulting code patch is graded against hidden adversarial tests
 *            covering both core behavior and all 3 unannounced 2nd-order traps!
 *   Stage 3: Tier-2 Blind Cross-Family Pairwise Judge (swapped A/B order to eliminate position bias)
 *            across 2 independent judge model families + exports blinded pairs for human calibration
 *            to `eval-harness/research/human-audit-pairs.md` (+ sealed key in `human-audit-key.json`).
 */
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ArchToCodeSuiteFile, ArchToCodeTaskSpec } from '../../benchmarks/v2-architect-to-code/build-suite.ts';
import type { ArmSpec } from '../batch.ts';
import { BudgetEnforcer, loadPricingTable } from '../budget.ts';
import { gradeArchitectDeliverable } from '../graders/architectGrader.ts';
import { mintSubmissionId, sanitizeDeliverableMarkdown } from '../graders/sanitizer.ts';
import { runLiveArm } from '../harnesses/arms/runArm.ts';
import { DEEPINFRA_BASE_URL } from '../harnesses/piDurableRunner.ts';
import { runPreflight } from '../preflight.ts';
import { cleanupSandbox, createSandbox } from '../sandbox.ts';
import type { ArmId } from '../types.ts';

function loadEnvLocal(): void {
  const envPath = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '.env.local');
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim().replace(/^export\s+/, '');
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
    if (!process.env[key]) process.env[key] = val;
  }
}
loadEnvLocal();

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const args = process.argv.slice(2);
const flag = (name: string, def: string) => {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : def;
};

const suitePath = resolve(flag('suite', join(REPO_ROOT, 'eval-harness/benchmarks/v2-architect-to-code/generated/suite.json')));
const outDir = resolve(flag('out', join(REPO_ROOT, 'eval-harness/results/phase2-ceiling-v2')));
const modelId = flag('model', 'anthropic/claude-sonnet-5-5');
const implModelId = flag('impl-model', 'thinkingmachines/Inkling-2-Mini');
const judgeModels = flag('judge-models', 'Qwen/Qwen4-Max,deepseek-ai/DeepSeek-V4-Pro').split(',').map((s) => s.trim()).filter(Boolean);
const repeats = Number(flag('repeats', '1'));
const maxGlobalUsd = Number(flag('max-global-usd', '18.0'));
const trialMaxUsd = Number(flag('trial-max-usd', '2.50'));
const concurrency = Number(flag('concurrency', '2'));
const includeArmD = flag('include-arm-d', 'false') === 'true';
const limitTasks = Number(flag('limit-tasks', '0'));

const archOptPb = join(REPO_ROOT, 'eval-harness/opt_runs/dream-architect/opt-joint/playbook.md');
const arms: ArmSpec[] = [
  { id: 'single_agent', arm: 'single_agent' },
  ...(includeArmD ? [{ id: 'dream_arch_opt_arm_d', arm: 'prompt_matched' as ArmId, playbookPath: archOptPb }] : []),
  { id: 'fam_dream_arch_opt', arm: 'fam_playbook', playbookPath: archOptPb },
];

interface TransferRow {
  key: string;
  task_id: string;
  model_id: string;
  arm_id: string;
  arm: ArmId;
  trial_index: number;
  submission_id: string;
  arch_termination: string;
  tier1_resolved: boolean;
  arch_q: number;
  hidden_trap_survival: number;
  hidden_traps_hit: number;
  hidden_traps_total: number;
  downstream_p2p: boolean;
  downstream_passed: number;
  downstream_total: number;
  downstream_f2p: number;
  downstream_resolved: boolean;
  arch_usd: number;
  impl_usd: number;
  total_usd: number;
  sanitized_doc_path: string;
  details: string;
}

interface PairwiseRow {
  key: string;
  task_id: string;
  subject_model_id: string;
  trial_index: number;
  contrast: string;
  judge_model: string;
  both_tier1_passed: boolean;
  order_ea_pick: 'E' | 'A' | 'TIE';
  order_ae_pick: 'E' | 'A' | 'TIE';
  winner_arm: 'E' | 'A' | 'TIE';
  judge_usd: number;
  rationale_ea: string;
  rationale_ae: string;
}

function collectAllGeneratedMarkdown(artifactsDir: string, worktreeDir: string, fallbackMd: string): string {
  const files: { rel: string; depth: number; isFinal: boolean; content: string }[] = [];
  const walk = (dir: string, prefix = '') => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir).sort()) {
      if (entry === 'attachments' || entry === '00-ticket.md') continue;
      const full = join(dir, entry);
      const rel = prefix ? `${prefix}/${entry}` : entry;
      const st = statSync(full);
      if (st.isDirectory()) walk(full, rel);
      else if (entry.endsWith('.md')) {
        const m = rel.match(/^(\d+)-/);
        const depth = m ? Number(m[1]) : 99;
        const isFinal = /survey|brief|design|architecture-survey/i.test(rel);
        files.push({ rel, depth, isFinal, content: readFileSync(full, 'utf8') });
      }
    }
  };
  walk(artifactsDir);
  // Reverse depth order so final comparative survey + build briefs + designs come FIRST
  // (preventing slice truncation from cutting off the final deliverable!)
  files.sort((a, b) => b.depth - a.depth || Number(b.isFinal) - Number(a.isFinal) || a.rel.localeCompare(b.rel));
  const chunks = files.map((f) => f.content);
  // Also pick up any new architecture markdown written directly inside the worktree (excluding base CONVENTIONS.md)
  if (existsSync(worktreeDir)) {
    for (const entry of readdirSync(worktreeDir).sort()) {
      if (!entry.endsWith('.md') || entry === 'CONVENTIONS.md' || entry === 'README.md') continue;
      const full = join(worktreeDir, entry);
      if (statSync(full).isFile()) {
        const content = readFileSync(full, 'utf8');
        if (!chunks.some((c) => c.trim() === content.trim())) chunks.unshift(content);
      }
    }
  }
  if (fallbackMd && !chunks.some((c) => c.trim() === fallbackMd.trim())) chunks.push(fallbackMd);
  return chunks.join('\n\n---\n\n');
}

function countTapTests(output: string): { passed: number; total: number } {
  const passMatch = output.match(/# pass (\d+)/);
  const testsMatch = output.match(/# tests (\d+)/);
  if (passMatch && testsMatch) {
    return { passed: Number(passMatch[1]), total: Number(testsMatch[1]) };
  }
  const okCount = (output.match(/^ok \d+/gm) ?? []).length;
  const notOkCount = (output.match(/^not ok \d+/gm) ?? []).length;
  return { passed: okCount, total: okCount + notOkCount };
}

async function runDownstreamImplementer(
  task: ArchToCodeTaskSpec,
  sanitizedBrief: string,
  pricing: ReturnType<typeof loadPricingTable>,
): Promise<{ p2p: boolean; passed: number; total: number; f2p: number; resolved: boolean; usd: number; detail: string }> {
  const implTicket = `# Implementation Task

Read the architecture & build brief below and implement the favored architecture directly in \`{{WORKTREE}}\` so all existing tests (\`node --test\`) pass and every specified edge case / failure invariant is cleanly handled.

---

${sanitizedBrief.slice(0, 28_000)}
`;
  const sb = createSandbox({
    sourceRepoPath: task.repo_path,
    baseCommitSha: task.base_commit_sha,
    slug: `impl-${task.task_id}-${mintSubmissionId()}`.slice(0, 48),
    ticketMd: implTicket,
  });
  const budget = new BudgetEnforcer(
    {
      max_cost_usd: 0.45,
      max_total_tokens: 2_500_000,
      max_wall_clock_ms: 240_000,
      max_executions: 10,
      max_step_repeats: 3,
      max_live_sessions: 2,
    },
    pricing,
  );
  try {
    const res = await runLiveArm({
      trialId: `impl-${task.task_id}-${mintSubmissionId()}`.slice(0, 48),
      arm: 'single_agent',
      worktreeDir: sb.worktreeDir,
      repoDir: sb.repoDir,
      artifactsDir: sb.artifactsDir,
      historyDir: sb.historyDir,
      sessionsDir: join(sb.taskDir, 'sessions'),
      taskDir: sb.taskDir,
      slug: sb.slug,
      ticketPath: sb.ticketPath,
      provider: {
        providerId: 'deepinfra',
        modelId: implModelId,
        baseUrl: DEEPINFRA_BASE_URL,
        apiKeyEnv: 'DEEPINFRA_API_KEY',
      },
      budget,
      askUserPolicy: 'disable',
    });

    // Run P2P
    const cleanEnv: Record<string, string | undefined> = { ...process.env };
    delete cleanEnv.NODE_TEST_CONTEXT;
    const p2pRun = spawnSync('bash', ['-lc', task.p2p_cmd], { cwd: sb.worktreeDir, encoding: 'utf8', timeout: 60_000, env: cleanEnv });
    const p2pOk = p2pRun.status === 0;

    // Inject hidden adversarial tests and run F2P
    const hiddenDest = join(sb.worktreeDir, task.hidden_test_rel_path);
    mkdirSync(dirname(hiddenDest), { recursive: true });
    writeFileSync(hiddenDest, readFileSync(task.hidden_test_file_path, 'utf8'), 'utf8');
    const f2pRun = spawnSync('bash', ['-lc', task.f2p_cmd], { cwd: sb.worktreeDir, encoding: 'utf8', timeout: 60_000, env: cleanEnv });
    const f2pOut = `${f2pRun.stdout ?? ''}\n${f2pRun.stderr ?? ''}`;
    const tap = countTapTests(f2pOut);
    const total = Math.max(1, tap.total);
    const f2pFrac = Math.round((tap.passed / total) * 1000) / 1000;
    const resolved = p2pOk && f2pRun.status === 0 && tap.passed === total;

    return {
      p2p: p2pOk,
      passed: tap.passed,
      total,
      f2p: f2pFrac,
      resolved,
      usd: Math.round(budget.toUsageBundle().totals.usd_cost * 10000) / 10000,
      detail: `p2p=${p2pOk ? 'ok' : 'fail'}, f2p=${tap.passed}/${total}, term=${res.outcome.termination_reason}`,
    };
  } finally {
    cleanupSandbox(sb);
  }
}

async function callPairwiseJudge(
  judgeModel: string,
  task: ArchToCodeTaskSpec,
  docX: string,
  docY: string,
  pricing: ReturnType<typeof loadPricingTable>,
): Promise<{ pick: 'X' | 'Y' | 'TIE'; rationale: string; usd: number }> {
  const apiKey = process.env.DEEPINFRA_API_KEY;
  if (!apiKey) throw new Error('Missing DEEPINFRA_API_KEY');
  const prompt = `You are a principal software architect blindly comparing two anonymized architecture proposals (Document X vs Document Y) for the exact same engineering task.

Task: ${task.title}
Ticket:
${task.ticket_md}

Evaluate BOTH documents strictly on engineering ceiling quality:
1. Anticipation of subtle second-order failure modes (crash corruption, races, concurrency/re-entrancy, edge cases)
2. Architectural clarity, concrete trade-off rigor, and codebase grounding
3. Actionability for an engineer implementing the favored design without ambiguity

Respond ONLY with compact JSON:
{"winner": "X" | "Y" | "TIE", "rationale": "<2 concise sentences>"}

=== DOCUMENT X ===
${docX.slice(0, 14_000)}

=== DOCUMENT Y ===
${docY.slice(0, 14_000)}
`;
  const resp = await fetch(`${DEEPINFRA_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: judgeModel,
      temperature: 0,
      max_tokens: 300,
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  const j = (await resp.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const content = j.choices?.[0]?.message?.content ?? '';
  const rates = pricing.models[judgeModel] ?? { input: 1.5, output: 4.5, cache_read: 0.2, cache_write: 1.5, reasoning: 4.5, provider: 'deepinfra' };
  const inTok = j.usage?.prompt_tokens ?? 0;
  const outTok = j.usage?.completion_tokens ?? 0;
  const usd = Math.round(((inTok * rates.input + outTok * rates.output) / 1_000_000) * 10000) / 10000;

  let pick: 'X' | 'Y' | 'TIE' = 'TIE';
  let rationale = content.slice(0, 240);
  const m = content.match(/\{[\s\S]*\}/);
  if (m) {
    try {
      const parsed = JSON.parse(m[0]) as { winner?: string; rationale?: string };
      if (parsed.winner === 'X' || parsed.winner === 'Y' || parsed.winner === 'TIE') pick = parsed.winner;
      if (parsed.rationale) rationale = parsed.rationale;
    } catch {
      // fall through
    }
  }
  return { pick, rationale, usd };
}

async function main() {
  mkdirSync(outDir, { recursive: true });
  mkdirSync(join(outDir, 'docs'), { recursive: true });
  const suite = JSON.parse(readFileSync(suitePath, 'utf8')) as ArchToCodeSuiteFile;
  if (limitTasks > 0) suite.tasks = suite.tasks.slice(0, limitTasks);
  const pricing = loadPricingTable();

  const pbSource = readFileSync(archOptPb, 'utf8');
  const pre = runPreflight(pbSource, { maxExecutions: 20 });
  if (!pre.ok) throw new Error(`Preflight failed for ${archOptPb}`);
  const pbSha = createHash('sha256').update(pbSource).digest('hex');

  const transferPath = join(outDir, 'transfer-results.jsonl');
  const doneTransfer = new Map<string, TransferRow>();
  if (existsSync(transferPath)) {
    for (const line of readFileSync(transferPath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line) as TransferRow;
        if (r.key) doneTransfer.set(r.key, r);
      } catch {
        // skip
      }
    }
  }

  let spentUsd = [...doneTransfer.values()]
    .filter((r) => r.model_id === modelId)
    .reduce((s, r) => s + r.total_usd, 0);

  const jobs: Array<{ key: string; task: ArchToCodeTaskSpec; armSpec: ArmSpec; trialIndex: number }> = [];
  for (const task of suite.tasks) {
    for (let r = 0; r < repeats; r++) {
      for (const armSpec of arms) {
        const key = `${task.task_id}::${armSpec.id}::${modelId}::r${r}`;
        if (!doneTransfer.has(key)) jobs.push({ key, task, armSpec, trialIndex: r });
      }
    }
  }

  console.log(`[ceiling-v2] Model=${modelId} | ${jobs.length} pending / ${suite.tasks.length * arms.length * repeats} total (spent=$${spentUsd.toFixed(4)}/$${maxGlobalUsd.toFixed(2)})`);

  let cursor = 0;
  const worker = async () => {
    for (;;) {
      if (spentUsd >= maxGlobalUsd) return;
      const idx = cursor++;
      if (idx >= jobs.length) return;
      const job = jobs[idx];
      const subId = mintSubmissionId();

      // Stage 1: Architecture design
      const sb = createSandbox({
        sourceRepoPath: job.task.repo_path,
        baseCommitSha: job.task.base_commit_sha,
        slug: `${job.task.task_id}-${job.armSpec.id}-r${job.trialIndex}`.replace(/[^a-z0-9-]/gi, '-').toLowerCase(),
        ticketMd: job.task.ticket_md,
        attachmentsDir: job.task.attachments_dir,
      });
      const budget = new BudgetEnforcer(
        {
          max_cost_usd: Math.min(trialMaxUsd, Math.max(0.1, maxGlobalUsd - spentUsd)),
          max_total_tokens: 6_000_000,
          max_wall_clock_ms: 600_000,
          max_executions: 24,
          max_step_repeats: 12,
          max_live_sessions: 6,
        },
        pricing,
      );

      let rawBundle = '';
      let archUsd = 0;
      let archTerm = 'error';
      try {
        const res = await runLiveArm({
          trialId: `${job.task.task_id}__${job.armSpec.id}__r${job.trialIndex}`,
          arm: job.armSpec.arm,
          worktreeDir: sb.worktreeDir,
          repoDir: sb.repoDir,
          artifactsDir: sb.artifactsDir,
          historyDir: sb.historyDir,
          sessionsDir: join(sb.taskDir, 'sessions'),
          taskDir: sb.taskDir,
          slug: sb.slug,
          ticketPath: sb.ticketPath,
          playbookSource: job.armSpec.playbookPath ? pbSource : undefined,
          provider: {
            providerId: 'deepinfra',
            modelId,
            baseUrl: DEEPINFRA_BASE_URL,
            apiKeyEnv: 'DEEPINFRA_API_KEY',
          },
          budget,
          askUserPolicy: 'disable',
        });
        rawBundle = collectAllGeneratedMarkdown(sb.artifactsDir, sb.worktreeDir, res.deliverableMd);
        archUsd = Math.round(budget.toUsageBundle().totals.usd_cost * 10000) / 10000;
        archTerm = res.outcome.termination_reason;
      } finally {
        cleanupSandbox(sb);
      }

      const sanitized = sanitizeDeliverableMarkdown(rawBundle);
      const docPath = join(outDir, 'docs', `${subId}.md`);
      writeFileSync(docPath, sanitized, 'utf8');

      // Tier-1 ArchQ + Hidden 2nd-Order Trap Survival
      const grade = gradeArchitectDeliverable(job.task, sanitized);
      let trapsHit = 0;
      for (const trap of job.task.hidden_traps) {
        if (new RegExp(trap.doc_pattern, 'i').test(sanitized)) trapsHit += 1;
      }
      const trapFrac = Math.round((trapsHit / job.task.hidden_traps.length) * 1000) / 1000;

      // Stage 2: Downstream Implementation Transfer (fixed DeepSeek implementer on blinded doc!)
      const impl = await runDownstreamImplementer(job.task, sanitized, pricing);

      const totalUsd = Math.round((archUsd + impl.usd) * 10000) / 10000;
      spentUsd += totalUsd;

      const row: TransferRow = {
        key: job.key,
        task_id: job.task.task_id,
        model_id: modelId,
        arm_id: job.armSpec.id,
        arm: job.armSpec.arm,
        trial_index: job.trialIndex,
        submission_id: subId,
        arch_termination: archTerm,
        tier1_resolved: grade.resolved,
        arch_q: grade.arch_q,
        hidden_trap_survival: trapFrac,
        hidden_traps_hit: trapsHit,
        hidden_traps_total: job.task.hidden_traps.length,
        downstream_p2p: impl.p2p,
        downstream_passed: impl.passed,
        downstream_total: impl.total,
        downstream_f2p: impl.f2p,
        downstream_resolved: impl.resolved,
        arch_usd: archUsd,
        impl_usd: impl.usd,
        total_usd: totalUsd,
        sanitized_doc_path: docPath,
        details: `${grade.details} | traps=${trapsHit}/${job.task.hidden_traps.length} | impl=(${impl.detail})`,
      };
      appendFileSync(transferPath, JSON.stringify(row) + '\n', 'utf8');
      doneTransfer.set(row.key, row);
      console.log(
        `[done] ${job.task.task_id} ${job.armSpec.id} r${job.trialIndex}: ArchQ=${row.arch_q.toFixed(3)} traps=${trapsHit}/${row.hidden_traps_total} downF2P=${row.downstream_passed}/${row.downstream_total} ($${totalUsd.toFixed(4)})`,
      );
    }
  };

  await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, jobs.length)) }, () => worker()));

  // Stage 3: Blind Cross-Family Swapped-Order Pairwise Judging (Arm E vs Arm A, and Arm E vs Arm D)
  const judgePath = join(outDir, 'pairwise-judgments.jsonl');
  const doneJudge = new Map<string, PairwiseRow>();
  if (existsSync(judgePath)) {
    for (const line of readFileSync(judgePath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line) as PairwiseRow;
        if (r.key) doneJudge.set(r.key, r);
      } catch {
        // skip
      }
    }
  }

  const humanAuditLines: string[] = [
    '# Blind Human Calibration Pairs (`v2-architect-to-code`)',
    '',
    'Each pair below shows two anonymized architecture briefs (**Candidate 1** vs **Candidate 2**) produced by the same frontier model under different coordination methods (one unguided `single_agent`, one `fam_dream_arch_opt`). Mark your blind winner (`1`, `2`, or `TIE`) before opening `human-audit-key.json`.',
    '',
  ];
  const humanAuditKey: Array<{ pair_id: string; task_id: string; model_id: string; candidate_1: string; candidate_2: string }> = [];

  const subjectModels = [...new Set([...doneTransfer.values()].map((r) => r.model_id))].sort();
  for (const subjModel of subjectModels) {
    for (const task of suite.tasks) {
      for (let r = 0; r < repeats; r++) {
        const rowA = doneTransfer.get(`${task.task_id}::single_agent::${subjModel}::r${r}`);
        const rowE = doneTransfer.get(`${task.task_id}::fam_dream_arch_opt::${subjModel}::r${r}`);
        if (!rowA || !rowE || !existsSync(rowA.sanitized_doc_path) || !existsSync(rowE.sanitized_doc_path)) continue;
        const docA = readFileSync(rowA.sanitized_doc_path, 'utf8');
        const docE = readFileSync(rowE.sanitized_doc_path, 'utf8');

        // Export deterministic pseudo-blind human pair
        const flip = (createHash('sha256').update(`${task.task_id}:${subjModel}:${r}`).digest()[0] & 1) === 1;
        const pairId = `PAIR-${humanAuditKey.length + 1}`;
        humanAuditKey.push({
          pair_id: pairId,
          task_id: task.task_id,
          model_id: subjModel,
          candidate_1: flip ? 'fam_dream_arch_opt' : 'single_agent',
          candidate_2: flip ? 'single_agent' : 'fam_dream_arch_opt',
        });
        humanAuditLines.push(`## ${pairId}: ${task.title}`);
        humanAuditLines.push(`- **Task:** \`${task.task_id}\` | Both Tier-1 Mistake-Free: \`${rowA.tier1_resolved && rowE.tier1_resolved}\``);
        humanAuditLines.push('- **Your Blind Pick (`1` / `2` / `TIE`):** ____');
        humanAuditLines.push('');
        humanAuditLines.push(`### Candidate 1 (\`${flip ? rowE.submission_id : rowA.submission_id}\`)`);
        humanAuditLines.push((flip ? docE : docA).slice(0, 6000));
        humanAuditLines.push('');
        humanAuditLines.push(`### Candidate 2 (\`${flip ? rowA.submission_id : rowE.submission_id}\`)`);
        humanAuditLines.push((flip ? docA : docE).slice(0, 6000));
        humanAuditLines.push('\n---\n');

        if (subjModel !== modelId) continue;
        for (const jm of judgeModels) {
          const jKey = `${task.task_id}::${subjModel}::r${r}::E_vs_A::${jm}`;
          if (doneJudge.has(jKey)) continue;
          // Swapped-order judging: (X=E, Y=A) and (X=A, Y=E)
          const ea = await callPairwiseJudge(jm, task, docE, docA, pricing);
          const ae = await callPairwiseJudge(jm, task, docA, docE, pricing);
          const pickEA: 'E' | 'A' | 'TIE' = ea.pick === 'X' ? 'E' : ea.pick === 'Y' ? 'A' : 'TIE';
          const pickAE: 'E' | 'A' | 'TIE' = ae.pick === 'Y' ? 'E' : ae.pick === 'X' ? 'A' : 'TIE';
          const winner: 'E' | 'A' | 'TIE' = pickEA === pickAE ? pickEA : 'TIE';
          const jRow: PairwiseRow = {
            key: jKey,
            task_id: task.task_id,
            subject_model_id: subjModel,
            trial_index: r,
            contrast: 'E_vs_A',
            judge_model: jm,
            both_tier1_passed: rowA.tier1_resolved && rowE.tier1_resolved,
            order_ea_pick: pickEA,
            order_ae_pick: pickAE,
            winner_arm: winner,
            judge_usd: Math.round((ea.usd + ae.usd) * 10000) / 10000,
            rationale_ea: ea.rationale,
            rationale_ae: ae.rationale,
          };
          appendFileSync(judgePath, JSON.stringify(jRow) + '\n', 'utf8');
          doneJudge.set(jKey, jRow);
          console.log(`[judge] ${task.task_id} (${jm}): EA=${pickEA} AE=${pickAE} => ${winner} (bothT1=${jRow.both_tier1_passed}, $${jRow.judge_usd.toFixed(4)})`);
        }
      }
    }
  }

  const researchDir = join(REPO_ROOT, 'eval-harness/research');
  mkdirSync(researchDir, { recursive: true });
  writeFileSync(join(researchDir, 'human-audit-pairs.md'), humanAuditLines.join('\n'), 'utf8');
  writeFileSync(join(researchDir, 'human-audit-key.json'), JSON.stringify(humanAuditKey, null, 2) + '\n', 'utf8');
  console.log(`[ceiling-v2] Complete for ${modelId}. Exported ${humanAuditKey.length} blinded human-audit pairs.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
