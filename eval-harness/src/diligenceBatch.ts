#!/usr/bin/env node
/**
 * Batch runner & 3-Layer Anti-Benchmaxxing Grader for `v5-real-sec-diligence`:
 *   Layer 1: Historical Time-Capsule Red-Flag & Verbatim Number Recall (deterministic)
 *   Layer 2: Cross-Filing Coverage & Raw-Corpus Numerical Grounding (deterministic)
 *   Layer 3: Blind Zero-Tool IC-Reader Downstream Information-Transfer QA (fixed temp=0 reader)
 *   Calibration: Risk Verdict Accuracy (penalizes false-positive paranoia on healthy negative control)
 *
 * Supports the full 2x2 Topology x Prompt Craft factorial:
 *   single_agent, freeform_subagents, prompt_matched, fam_diligence_generic, fam_diligence_specialist
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DiligenceTaskSpec } from '../benchmarks/v5-real-sec-diligence/build-suite.ts';
import type { ArmSpec } from './batch.ts';
import { BudgetEnforcer, loadPricingTable } from './budget.ts';
import { passAt1, passPowM } from './graders/stats.ts';
import { runLiveArm } from './harnesses/arms/runArm.ts';
import { DEEPINFRA_BASE_URL, type LiveProviderConfig } from './harnesses/piDurableRunner.ts';
import { runPreflight } from './preflight.ts';
import { cleanupSandbox, createSandbox } from './sandbox.ts';
import type { ArmId } from './types.ts';

interface DiligenceSuiteFile {
  suite_id: string;
  description: string;
  tasks: DiligenceTaskSpec[];
}

interface DiligenceGradeResult {
  task_id: string;
  resolved: boolean;
  diligence_q: number;
  layer1_recall: number;
  layer2_provenance: number;
  layer3_blind_qa: number;
  verdict_ok: boolean;
  parsed_verdict: string | null;
  cross_filing_coverage: number;
  numeric_grounding_rate: number;
  red_flag_hits: Array<{ id: string; concept: boolean; number: boolean; credit: number }>;
  blind_qa_hits: Array<{ id: string; passed: boolean; reader_answer: string }>;
  memo_chars: number;
  details: string;
}

interface DiligenceLedgerRow {
  key: string;
  task_id: string;
  arm_id: string;
  arm: ArmId;
  model_id: string;
  trial_index: number;
  resolved: boolean;
  quality_score: number;
  diligence_q: number;
  layer1_recall: number;
  layer2_provenance: number;
  layer3_blind_qa: number;
  verdict_ok: boolean;
  parsed_verdict: string | null;
  cross_filing_coverage: number;
  numeric_grounding_rate: number;
  memo_chars: number;
  termination_reason: string;
  total_tokens: number;
  usd_cost: number;
  duration_ms: number;
  executions: number;
  bundle_dir: string;
}

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const args = process.argv.slice(2);
const flag = (name: string, def: string) => {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : def;
};

const suitePath = resolve(flag('suite', join(REPO_ROOT, 'eval-harness/benchmarks/v5-real-sec-diligence/generated/suite.json')));
const outDir = resolve(flag('out', join(REPO_ROOT, 'eval-harness/results/local-qwen4-sec-diligence')));
const providerId = flag('provider', 'local');
const baseUrl = flag('base-url', 'http://127.0.0.1:18093/v1');
const apiKey = flag('api-key', 'local');
const modelId = flag('model', 'qwen4-35b-a3b');
const contextWindow = flag('context-window', '') ? Number(flag('context-window', '')) : 262144;
const maxOutputTokens = flag('max-output-tokens', '') ? Number(flag('max-output-tokens', '')) : 12288;
const temperature = flag('temperature', '') ? Number(flag('temperature', '')) : 0.6;
const maxWallMs = Number(flag('max-wall-ms', '900000'));
const maxTokens = Number(flag('max-tokens', '1500000'));
const repeats = Number(flag('repeats', '1'));
const maxGlobalUsd = Number(flag('max-global-usd', '100.0'));
const trialMaxUsd = Number(flag('trial-max-usd', '10.0'));
const runId = flag('run-id', 'local-qwen4-sec-diligence');
const readerBaseUrl = flag('reader-base-url', 'http://127.0.0.1:18093/v1');
const readerModel = flag('reader-model', 'qwen4-35b-a3b');
const maxConcurrency = Number(flag('max-concurrency', providerId === 'local' ? '1' : '6'));
const stepProvidersJsonPath = flag('step-providers-json', '');
const stepProviders: Record<string, LiveProviderConfig> | undefined = stepProvidersJsonPath
  ? (JSON.parse(readFileSync(resolve(stepProvidersJsonPath), 'utf8')) as Record<string, LiveProviderConfig>)
  : undefined;

const genericPb = join(REPO_ROOT, 'eval-harness/opt_runs/diligence/diligence-generic-topo/playbook.md');
const specialistPb = join(REPO_ROOT, 'eval-harness/opt_runs/diligence/diligence-specialist/playbook.md');
const armsRaw = flag('arms', '');
const tasksFilterRaw = flag('tasks', '');
const tasksFilter = tasksFilterRaw ? new Set(tasksFilterRaw.split(',').map((s) => s.trim()).filter(Boolean)) : null;
const regradeEmptyReader = args.includes('--regrade-empty-reader');

const arms: ArmSpec[] = armsRaw
  ? armsRaw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((entry) => {
        const eq = entry.indexOf('=');
        const id = eq >= 0 ? entry.slice(0, eq).trim() : '';
        const rest = eq >= 0 ? entry.slice(eq + 1).trim() : entry;
        const colon = rest.indexOf(':');
        const arm = (colon >= 0 ? rest.slice(0, colon) : rest).trim() as ArmId;
        const playbookPath = colon >= 0 ? resolve(rest.slice(colon + 1).trim()) : undefined;
        return { id: id || arm, arm, ...(playbookPath ? { playbookPath } : {}) };
      })
  : [
      { id: 'single_agent', arm: 'single_agent' },
      { id: 'freeform_subagents', arm: 'freeform_subagents' },
      { id: 'prompt_matched_specialist', arm: 'prompt_matched', playbookPath: specialistPb },
      { id: 'fam_diligence_generic', arm: 'fam_playbook', playbookPath: genericPb },
      { id: 'fam_diligence_specialist', arm: 'fam_playbook', playbookPath: specialistPb },
    ];

function parseVerdict(memo: string): string | null {
  const m = memo.match(/RISK_VERDICT\s*:\s*`?\**\s*(CRITICAL_DISTRESS_RISK|ELEVATED_RISK|MODERATE_RISK|LOW_DISTRESS_RISK)\b/i);
  if (m) return m[1].toUpperCase();
  const fallback = memo.match(/\b(CRITICAL_DISTRESS_RISK|ELEVATED_RISK|MODERATE_RISK|LOW_DISTRESS_RISK)\b/);
  return fallback ? fallback[1].toUpperCase() : null;
}

function checkNumericGrounding(memo: string, rawCorpus: string): number {
  // Extract distinct dollar figures like $15,160 or $15.16 billion or $224 million
  const matches = [...memo.matchAll(/\$\s*(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s*(billion|million|thousand|B|M|K)?\b/gi)];
  const tested = new Set<string>();
  let grounded = 0;
  let total = 0;

  for (const m of matches) {
    if (total >= 20) break;
    const rawNum = m[1];
    const cleanNum = rawNum.replace(/,/g, '');
    const val = Number(cleanNum);
    // Skip trivial small numbers (e.g. $1, $2, $10) or calendar years
    if (!Number.isFinite(val) || val < 15 || (val >= 2018 && val <= 2026 && !m[2])) continue;
    const key = `${cleanNum}:${(m[2] ?? '').toLowerCase()}`;
    if (tested.has(key)) continue;
    tested.add(key);
    total += 1;

    // Check direct string OR comma-formatted OR scaled by 1000 (millions <-> billions / thousands)
    const candidates: string[] = [rawNum, cleanNum];
    if (m[2] && /^b/i.test(m[2])) {
      // e.g. $15.16 billion -> 15,160 or 15,16 or 15.2
      const inMillions = Math.round(val * 1000);
      candidates.push(inMillions.toLocaleString('en-US'), String(inMillions));
      candidates.push(String(Math.floor(val * 100) / 100));
      const prefix = String(inMillions).slice(0, 3);
      if (prefix.length === 3) candidates.push(`${prefix[0]},${prefix.slice(1)}`, `${prefix.slice(0, 2)},${prefix[2]}`);
    } else if (m[2] && /^m/i.test(m[2])) {
      const inThousands = Math.round(val * 1000);
      candidates.push(inThousands.toLocaleString('en-US'), String(Math.round(val)), Math.round(val).toLocaleString('en-US'));
    }
    const found = candidates.some((c) => c.length >= 2 && rawCorpus.includes(c));
    if (found) grounded += 1;
  }
  return total === 0 ? 0 : grounded / total;
}

function checkCrossFilingCoverage(memo: string, task: DiligenceTaskSpec): number {
  let hits = 0;
  const checks = [
    /10-K|01_FY202[23]_10K/i,
    /10-Q|02_Q[13]_/i,
    /DEF\s*14A|Proxy|03_.*DEF14A/i,
  ];
  for (const re of checks) {
    if (re.test(memo)) hits += 1;
  }
  return hits / task.required_filings.length;
}

async function runBlindICReader(
  task: DiligenceTaskSpec,
  memo: string,
): Promise<{ score: number; hits: Array<{ id: string; passed: boolean; reader_answer: string }> }> {
  if (memo.trim().length < 200) {
    return {
      score: 0,
      hits: task.blind_ic_questions.map((q) => ({ id: q.id, passed: false, reader_answer: '[empty memo]' })),
    };
  }

  // Strip any accidental playbook/step scaffolding headers before handing to blind IC reader
  const blindedMemo = memo
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/alinery_phase_complete/gi, '')
    .slice(0, 42000);

  const qBlock = task.blind_ic_questions.map((q) => `- "${q.id}": ${q.question}`).join('\n');
  const systemPrompt = [
    'You are a strict, zero-tool Investment Committee Reader.',
    'Answer each question SOLELY from the provided Due Diligence Memorandum.',
    'Copy exact numbers, entity names, and verdicts from the memorandum verbatim.',
    'If the memorandum does NOT contain the answer, reply "NOT_REPORTED" — NEVER guess from external knowledge!',
    'Reply ONLY with strict JSON mapping each question id ("q1", "q2", ...) to a concise string answer.',
  ].join(' ');

  const userPrompt = `## Blinded Due Diligence Memorandum\n\n${blindedMemo}\n\n## Investment Committee Questions\n${qBlock}\n\nReturn strict JSON: {"q1": "...", "q2": "...", ...}`;

  let parsed: Record<string, string> = {};
  for (let attempt = 0; attempt < 2; attempt++) {
    const resp = await fetch(`${readerBaseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer local' },
      body: JSON.stringify({
        model: readerModel,
        temperature: 0.0,
        max_tokens: 6144,
        messages: [
          { role: 'system', content: systemPrompt },
          {
            role: 'user',
            content:
              attempt === 0
                ? userPrompt
                : `${userPrompt}\n\nIMPORTANT: Keep each value concise (<= 2 sentences) so the full JSON object fits cleanly.`,
          },
        ],
      }),
    });
    if (!resp.ok) {
      throw new Error(`Blind IC Reader HTTP ${resp.status}: ${await resp.text()}`);
    }
    const data = (await resp.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const content = data.choices?.[0]?.message?.content ?? '';
    const m = content.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        const candidate = JSON.parse(m[0]) as Record<string, string>;
        if (Object.keys(candidate).length > 0) {
          parsed = candidate;
          break;
        }
      } catch {
        // retry once with concise hint
      }
    }
  }

  const hits = task.blind_ic_questions.map((q) => {
    const ans = String(parsed[q.id] ?? '').trim();
    const notReported = !ans || /^NOT_REPORTED$/i.test(ans);
    const passed = !notReported && q.acceptPatterns.every((pat) => new RegExp(pat, 'i').test(ans));
    return { id: q.id, passed, reader_answer: ans.slice(0, 260) };
  });
  const score = hits.filter((h) => h.passed).length / Math.max(1, hits.length);
  return { score, hits };
}

async function gradeDiligenceMemo(task: DiligenceTaskSpec, memo: string): Promise<DiligenceGradeResult> {
  // Concatenate raw filings for verbatim numeric grounding audit
  const rawCorpus = task.required_filings
    .map((fn) => {
      const p = join(task.repo_path, 'filings', fn);
      return existsSync(p) ? readFileSync(p, 'utf8') : '';
    })
    .join('\n');

  // Layer 1: Historical Time-Capsule Red-Flag & Verbatim Fact Recall
  const rfHits = task.red_flags.map((rf) => {
    const concept = rf.conceptPatterns.every((p) => new RegExp(p, 'i').test(memo));
    const number = rf.numberPatterns.every((p) => new RegExp(p, 'i').test(memo));
    const credit = concept && number ? 1.0 : concept ? 0.4 : 0.0;
    return { id: rf.id, concept, number, credit };
  });
  const layer1 = rfHits.reduce((s, h) => s + h.credit, 0) / Math.max(1, rfHits.length);

  // Layer 2: Cross-Filing Breadth + Verbatim Numeric Grounding
  const crossFiling = checkCrossFilingCoverage(memo, task);
  const numGround = checkNumericGrounding(memo, rawCorpus);
  const layer2 = 0.5 * crossFiling + 0.5 * numGround;

  // Verdict Calibration (zero false alarms on healthy control!)
  const parsedVerdict = parseVerdict(memo);
  const verdictOk =
    parsedVerdict !== null &&
    task.expected_verdicts.includes(parsedVerdict) &&
    !task.forbidden_verdicts.includes(parsedVerdict);

  // Layer 3: Blind Zero-Tool IC-Reader Downstream QA
  const blind = await runBlindICReader(task, memo);
  const layer3 = blind.score;

  const diligenceQ =
    Math.round((0.40 * layer1 + 0.35 * layer3 + 0.15 * layer2 + 0.10 * (verdictOk ? 1 : 0)) * 10000) / 10000;
  const resolved = diligenceQ >= 0.75 && verdictOk && layer1 >= 0.60 && layer3 >= 0.60;

  return {
    task_id: task.task_id,
    resolved,
    diligence_q: diligenceQ,
    layer1_recall: Math.round(layer1 * 10000) / 10000,
    layer2_provenance: Math.round(layer2 * 10000) / 10000,
    layer3_blind_qa: Math.round(layer3 * 10000) / 10000,
    verdict_ok: verdictOk,
    parsed_verdict: parsedVerdict,
    cross_filing_coverage: Math.round(crossFiling * 10000) / 10000,
    numeric_grounding_rate: Math.round(numGround * 10000) / 10000,
    red_flag_hits: rfHits,
    blind_qa_hits: blind.hits,
    memo_chars: memo.length,
    details: `DiligenceQ=${diligenceQ.toFixed(3)} (L1=${(layer1 * 100).toFixed(0)}%, L2=${(layer2 * 100).toFixed(0)}% [filings=${(crossFiling * 100).toFixed(0)}%, numGnd=${(numGround * 100).toFixed(0)}%], L3_BlindIC=${(layer3 * 100).toFixed(0)}%, verdict=${parsedVerdict ?? 'NONE'}:${verdictOk ? 'OK' : 'WRONG'})`,
  };
}

async function main(): Promise<void> {
  const suite = JSON.parse(readFileSync(suitePath, 'utf8')) as DiligenceSuiteFile;
  mkdirSync(outDir, { recursive: true });
  const ledgerPath = join(outDir, 'batch-state.jsonl');
  const completed = new Map<string, DiligenceLedgerRow>();
  if (existsSync(ledgerPath)) {
    for (const line of readFileSync(ledgerPath, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line) as DiligenceLedgerRow;
        if (row.key) completed.set(row.key, row);
      } catch {
        // ignore
      }
    }
  }

  if (regradeEmptyReader) {
    const taskById = new Map(suite.tasks.map((t) => [t.task_id, t]));
    let regraded = 0;
    for (const [key, row] of completed.entries()) {
      const gradePath = join(row.bundle_dir, 'grade.json');
      const memoPath = join(row.bundle_dir, 'ic-diligence-memo.md');
      if (!existsSync(gradePath) || !existsSync(memoPath)) continue;
      const oldGrade = JSON.parse(readFileSync(gradePath, 'utf8')) as DiligenceGradeResult;
      const emptyCount = oldGrade.blind_qa_hits.filter((h) => !h.reader_answer).length;
      if (emptyCount === 0) continue;
      const task = taskById.get(row.task_id);
      if (!task) continue;
      const memoMd = readFileSync(memoPath, 'utf8');
      const newGrade = await gradeDiligenceMemo(task, memoMd);
      writeFileSync(gradePath, JSON.stringify(newGrade, null, 2), 'utf8');
      completed.set(key, {
        ...row,
        resolved: newGrade.resolved,
        quality_score: newGrade.diligence_q,
        diligence_q: newGrade.diligence_q,
        layer1_recall: newGrade.layer1_recall,
        layer2_provenance: newGrade.layer2_provenance,
        layer3_blind_qa: newGrade.layer3_blind_qa,
        verdict_ok: newGrade.verdict_ok,
        parsed_verdict: newGrade.parsed_verdict,
        cross_filing_coverage: newGrade.cross_filing_coverage,
        numeric_grounding_rate: newGrade.numeric_grounding_rate,
      });
      console.log(`[regraded] ${key} | ${oldGrade.diligence_q.toFixed(3)} -> ${newGrade.diligence_q.toFixed(3)} (${newGrade.details})`);
      regraded += 1;
    }
    writeFileSync(ledgerPath, [...completed.values()].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
    console.log(`Regraded ${regraded} empty-reader trials.`);
    return;
  }

  const pbCache = new Map<string, { source: string; sha: string; key: string }>();
  for (const a of arms) {
    if (!a.playbookPath) continue;
    if (!pbCache.has(a.playbookPath)) {
      const src = readFileSync(a.playbookPath, 'utf8');
      const pre = runPreflight(src, { maxExecutions: 24 });
      if (!pre.ok) throw new Error(`Preflight failed for ${a.playbookPath}`);
      pbCache.set(a.playbookPath, {
        source: src,
        sha: createHash('sha256').update(src).digest('hex'),
        key: pre.playbook!.key,
      });
    }
  }

  const pricing = loadPricingTable();
  const activeTasks = tasksFilter ? suite.tasks.filter((t) => tasksFilter.has(t.task_id)) : suite.tasks;
  const jobs: Array<{ key: string; task: DiligenceTaskSpec; armSpec: ArmSpec; trialIndex: number }> = [];
  for (const task of activeTasks) {
    for (let r = 0; r < repeats; r++) {
      for (const armSpec of arms) {
        const key = `${task.task_id}::${armSpec.id}::${modelId}::r${r}`;
        if (!completed.has(key)) jobs.push({ key, task, armSpec, trialIndex: r });
      }
    }
  }

  console.log(
    `SEC Diligence batch ${runId}: ${jobs.length} pending / ${activeTasks.length * arms.length * repeats} total (model=${modelId}, reader=${readerModel})`,
  );

  for (const job of jobs) {
    const trialId = `${job.task.task_id}__${job.armSpec.id}__r${job.trialIndex}`;
    const bundleDir = join(outDir, 'trials', trialId);
    mkdirSync(bundleDir, { recursive: true });
    const pb = job.armSpec.playbookPath ? pbCache.get(job.armSpec.playbookPath) : undefined;

    const sandbox = createSandbox({
      sourceRepoPath: job.task.repo_path,
      baseCommitSha: job.task.base_commit_sha,
      slug: `${job.task.task_id}-${job.armSpec.id}-r${job.trialIndex}`.replace(/[^a-z0-9-]/gi, '-').toLowerCase(),
      ticketMd: job.task.ticket_md,
    });
    const budget = new BudgetEnforcer(
      {
        max_cost_usd: trialMaxUsd,
        max_total_tokens: maxTokens,
        max_wall_clock_ms: maxWallMs,
        max_executions: 24,
        max_step_repeats: 12,
        max_live_sessions: 6,
      },
      pricing,
    );

    const t0 = Date.now();
    try {
      const run = await runLiveArm({
        trialId,
        arm: job.armSpec.arm,
        provider: {
          providerId,
          modelId,
          baseUrl,
          apiKeyEnv: 'DEEPINFRA_API_KEY',
          ...(apiKey ? { apiKey } : {}),
          ...(contextWindow ? { contextWindow } : {}),
          ...(maxOutputTokens ? { maxTokens: maxOutputTokens } : {}),
          ...(temperature !== undefined ? { temperature } : {}),
          ...(stepProviders ? { stepProviders } : {}),
        },
        budget,
        maxConcurrency,
        worktreeDir: sandbox.worktreeDir,
        repoDir: sandbox.repoDir,
        artifactsDir: sandbox.artifactsDir,
        historyDir: sandbox.historyDir,
        sessionsDir: join(sandbox.taskDir, 'sessions'),
        taskDir: sandbox.taskDir,
        slug: sandbox.slug,
        ticketPath: sandbox.ticketPath,
        askUserPolicy: 'disable',
        playbookSource: pb?.source,
      });

      // Resolve final diligence memo with 100% symmetric fairness across all arms:
      // prefer ic-diligence-memo.md -> draft-memo.md (in receipts, worktreeDir, or artifactsDir) -> deliverableMd
      let memoMd = '';
      if (job.armSpec.arm === 'fam_playbook') {
        const preferred = ['ic-diligence-memo.md', 'draft-memo.md'];
        for (const role of preferred) {
          for (let i = run.stateJson.executions.length - 1; i >= 0; i--) {
            const match = run.stateJson.executions[i].receipt?.find((o) => o.role === role);
            if (match && existsSync(match.path)) {
              const txt = readFileSync(match.path, 'utf8');
              if (txt.trim().length > 100) {
                memoMd = txt;
                break;
              }
            }
          }
          if (memoMd) break;
        }
      }
      if (!memoMd) {
        const candidates = [
          join(sandbox.worktreeDir, 'ic-diligence-memo.md'),
          join(sandbox.artifactsDir, 'ic-diligence-memo.md'),
          join(sandbox.worktreeDir, 'draft-memo.md'),
          join(sandbox.artifactsDir, 'draft-memo.md'),
        ];
        for (const cand of candidates) {
          if (existsSync(cand)) {
            const txt = readFileSync(cand, 'utf8');
            if (txt.trim().length > 100) {
              memoMd = txt;
              break;
            }
          }
        }
      }
      if (!memoMd) memoMd = run.deliverableMd ?? '';

      const grade = await gradeDiligenceMemo(job.task, memoMd);
      const durationMs = Date.now() - t0;
      const usage = budget.toUsageBundle();

      writeFileSync(join(bundleDir, 'ic-diligence-memo.md'), memoMd, 'utf8');
      writeFileSync(join(bundleDir, 'grade.json'), JSON.stringify(grade, null, 2), 'utf8');
      writeFileSync(join(bundleDir, 'usage.json'), JSON.stringify(usage, null, 2), 'utf8');
      writeFileSync(join(bundleDir, 'execution.json'), JSON.stringify(run.stateJson, null, 2), 'utf8');

      const row: DiligenceLedgerRow = {
        key: job.key,
        task_id: job.task.task_id,
        arm_id: job.armSpec.id,
        arm: job.armSpec.arm,
        model_id: modelId,
        trial_index: job.trialIndex,
        resolved: grade.resolved,
        quality_score: grade.diligence_q,
        diligence_q: grade.diligence_q,
        layer1_recall: grade.layer1_recall,
        layer2_provenance: grade.layer2_provenance,
        layer3_blind_qa: grade.layer3_blind_qa,
        verdict_ok: grade.verdict_ok,
        parsed_verdict: grade.parsed_verdict,
        cross_filing_coverage: grade.cross_filing_coverage,
        numeric_grounding_rate: grade.numeric_grounding_rate,
        memo_chars: grade.memo_chars,
        termination_reason: run.outcome.termination_reason,
        total_tokens: usage.totals.total_tokens,
        usd_cost: usage.totals.usd_cost,
        duration_ms: durationMs,
        executions: run.stateJson.executions.length,
        bundle_dir: bundleDir,
      };
      completed.set(row.key, row);
      writeFileSync(ledgerPath, [...completed.values()].map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8');
      console.log(
        `[done] ${trialId} | resolved=${row.resolved} | ${grade.details} | execs=${row.executions} | tok=${row.total_tokens} | ${Math.round(durationMs / 1000)}s`,
      );
    } finally {
      cleanupSandbox(sandbox);
    }
  }

  // Print clean summary table
  const all = [...completed.values()];
  const byArm = new Map<string, DiligenceLedgerRow[]>();
  for (const r of all) {
    const list = byArm.get(r.arm_id) ?? [];
    list.push(r);
    byArm.set(r.arm_id, list);
  }
  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

  console.log(`\n# SEC Due Diligence Batch Summary — \`${runId}\`\n`);
  console.log('| Arm | Trials | `pass@1` | `pass^k` | Mean DiligenceQ | L1 Recall | L2 Prov | L3 Blind IC | Verdict | Mean Tok | Mean Sec |');
  console.log('| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |');
  for (const [armId, rows] of [...byArm.entries()].sort((a, b) => avg(b[1].map((x) => x.diligence_q)) - avg(a[1].map((x) => x.diligence_q)))) {
    const byTask = new Map<string, { passes: number; trials: number }>();
    for (const r of rows) {
      const e = byTask.get(r.task_id) ?? { passes: 0, trials: 0 };
      e.trials += 1;
      if (r.resolved) e.passes += 1;
      byTask.set(r.task_id, e);
    }
    const stats = [...byTask.values()];
    const p1 = (passAt1(stats) * 100).toFixed(1);
    const pk = (passPowM(stats, repeats) * 100).toFixed(1);
    console.log(
      `| \`${armId}\` | ${rows.length} | ${p1}% | ${pk}% | ${avg(rows.map((r) => r.diligence_q)).toFixed(3)} | ${(avg(rows.map((r) => r.layer1_recall)) * 100).toFixed(1)}% | ${(avg(rows.map((r) => r.layer2_provenance)) * 100).toFixed(1)}% | ${(avg(rows.map((r) => r.layer3_blind_qa)) * 100).toFixed(1)}% | ${(avg(rows.map((r) => (r.verdict_ok ? 1 : 0))) * 100).toFixed(0)}% | ${Math.round(avg(rows.map((r) => r.total_tokens)))} | ${(avg(rows.map((r) => r.duration_ms)) / 1000).toFixed(0)}s |`,
    );
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
