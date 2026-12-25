#!/usr/bin/env node
/**
 * RQ9 "System 1" Fast Decision Router Evaluator.
 *
 * Given a benchmark suite JSON, a catalog of candidate FAMs (with train-derived structural
 * descriptions — ZERO held-out leakage!), and one or more completed evaluation batch directories
 * containing all candidate FAMs + baselines on that suite:
 *   1. Makes ONE fast, zero-tool completion call per task to a local OpenAI-compatible router model
 *      (e.g., local/inkling-2-mini or qwen4-35b-a3b) to pick the best FAM arm_id for that task.
 *   2. Scores the routed portfolio strictly offline against the observed trials in the batch dirs
 *      (exact matched-trial counterfactual evaluation with zero extra execution variance!).
 *   3. Reports:
 *      - Single-agent baseline pass@1 & score
 *      - Best single universal FAM pass@1 & score
 *      - System 1 Routed FAM Portfolio pass@1 & score (and router token/latency overhead)
 *      - Oracle FAM Portfolio Ceiling pass@1 & score
 *      - % of Oracle Gap captured: (Routed - BestSingleFAM) / (Oracle - BestSingleFAM)
 *
 * Usage:
 *   node eval-harness/src/research/system1Router.ts \
 *     --suite eval-harness/benchmarks/v4-hard-systems/generated/heldout-6.json \
 *     --results eval-harness/results/local-qwen4-sys-heldout6 \
 *     --catalog eval-harness/opt_runs/coding-basis/router-catalog.json \
 *     --base-url http://127.0.0.1:18093/v1 \
 *     --model qwen4-35b-a3b \
 *     --out eval-harness/results/router-qwen4-sys-heldout6.json
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { analyzeRows, loadBatchRows } from './analyzePortfolio.ts';

interface CatalogEntry {
  arm_id: string;
  name: string;
  topology: string;
  best_for: string;
  avoid_when: string;
}

interface SuiteTask {
  task_id: string;
  repo_id?: string;
  ticket_md?: string;
  prompt?: string;
}

interface RouterDecision {
  task_id: string;
  chosen_arm_id: string;
  valid_choice: boolean;
  rationale: string;
  latency_ms: number;
  prompt_tokens: number;
  completion_tokens: number;
  routed_pass_rate: number;
  routed_score: number;
  oracle_pass_rate: number;
  oracle_score: number;
  oracle_winners: string[];
  hit_oracle_winner: boolean;
}

function parseArg(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : undefined;
}

function parseMultiArg(args: string[], flag: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === flag && args[i + 1]) out.push(args[++i]);
  }
  return out;
}

async function routeTask(
  baseUrl: string,
  model: string,
  task: SuiteTask,
  catalog: CatalogEntry[],
): Promise<{ chosen: string; rationale: string; valid: boolean; latencyMs: number; promptTok: number; compTok: number }> {
  const catalogBlock = catalog
    .map(
      (c) =>
        `- arm_id: "${c.arm_id}" (${c.name})\n  topology: ${c.topology}\n  best_for: ${c.best_for}\n  avoid_when: ${c.avoid_when}`,
    )
    .join('\n');

  const ticketText = (task.ticket_md ?? task.prompt ?? '').slice(0, 3500);
  const systemPrompt = [
    'You are a fast System-1 FAM Playbook Router.',
    'Given a software engineering task ticket and a catalog of Finite Agent Machine (FAM) playbook topologies,',
    'choose the SINGLE best `arm_id` from the catalog to maximize first-attempt test pass reliability.',
    'Reply ONLY with strict JSON: {"arm_id": "<exact arm_id from catalog>", "rationale": "<1 concise sentence>"}.',
  ].join(' ');

  const userPrompt = `## Candidate FAM Catalog\n${catalogBlock}\n\n## Task (${task.task_id})\n${ticketText}\n\nReturn strict JSON with the single best arm_id.`;

  const t0 = Date.now();
  const resp = await fetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer local' },
    body: JSON.stringify({
      model,
      temperature: 0.0,
      max_tokens: 2048,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
  });
  const latencyMs = Date.now() - t0;
  if (!resp.ok) {
    throw new Error(`Router HTTP ${resp.status}: ${await resp.text()}`);
  }
  const data = (await resp.json()) as {
    choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>;
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };
  const content = data.choices?.[0]?.message?.content ?? '';
  const validIds = new Set(catalog.map((c) => c.arm_id));

  let chosen = catalog[0].arm_id;
  let rationale = content.trim().slice(0, 200);
  let valid = false;

  const jsonMatch = content.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const parsed = JSON.parse(jsonMatch[0]) as { arm_id?: string; rationale?: string };
      if (parsed.arm_id && validIds.has(parsed.arm_id)) {
        chosen = parsed.arm_id;
        rationale = String(parsed.rationale ?? '').slice(0, 240);
        valid = true;
      }
    } catch {
      // fall back to substring scan
    }
  }
  if (!valid) {
    for (const c of catalog) {
      if (content.includes(c.arm_id)) {
        chosen = c.arm_id;
        valid = true;
        break;
      }
    }
  }

  return {
    chosen,
    rationale,
    valid,
    latencyMs,
    promptTok: data.usage?.prompt_tokens ?? 0,
    compTok: data.usage?.completion_tokens ?? 0,
  };
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const suitePath = parseArg(args, '--suite');
  const catalogPath = parseArg(args, '--catalog');
  const baseUrl = parseArg(args, '--base-url') ?? 'http://127.0.0.1:18093/v1';
  const model = parseArg(args, '--model') ?? 'qwen4-35b-a3b';
  const outPath = parseArg(args, '--out');
  const resultDirs = parseMultiArg(args, '--results');

  if (!suitePath || !catalogPath || resultDirs.length === 0) {
    console.error('Usage: system1Router.ts --suite <suite.json> --catalog <catalog.json> --results <dir> [--results <dir2>] [--base-url URL] [--model ID] [--out file.json]');
    process.exit(1);
  }

  const suite = JSON.parse(readFileSync(resolve(suitePath), 'utf8')) as { suite_id?: string; tasks: SuiteTask[] };
  const catalog = JSON.parse(readFileSync(resolve(catalogPath), 'utf8')) as CatalogEntry[];
  const rows = loadBatchRows(resultDirs.map((d) => resolve(d)));
  const allowedFamIds = new Set(catalog.map((c) => c.arm_id));
  const filteredRows = rows.filter((r) => !r.arm_id.startsWith('fam_') || allowedFamIds.has(r.arm_id));
  const analysis = analyzeRows(filteredRows);

  const armMap = new Map(analysis.arms.map((a) => [a.arm_id, a]));
  const decisions: RouterDecision[] = [];

  console.log(`=== System-1 Router Evaluation (router=${model}, suite=${suite.suite_id ?? suitePath}, catalog=${catalog.length} FAMs) ===\n`);
  for (const task of suite.tasks) {
    const r = await routeTask(baseUrl, model, task, catalog);
    const chosenArm = armMap.get(r.chosen);
    const cell = chosenArm?.by_task[task.task_id];
    const tw = analysis.portfolio.task_winners[task.task_id];
    const oraclePass = tw?.best_fam_pass ?? 0;
    const oracleScore = Math.max(
      0,
      ...catalog.map((c) => armMap.get(c.arm_id)?.by_task[task.task_id]?.mean_score ?? 0),
    );
    const routedPass = cell?.pass_rate ?? 0;
    const routedScore = cell?.mean_score ?? 0;
    const hit = oraclePass > 0 ? routedPass >= oraclePass : routedScore >= oracleScore - 1e-6;
    decisions.push({
      task_id: task.task_id,
      chosen_arm_id: r.chosen,
      valid_choice: r.valid,
      rationale: r.rationale,
      latency_ms: r.latencyMs,
      prompt_tokens: r.promptTok,
      completion_tokens: r.compTok,
      routed_pass_rate: routedPass,
      routed_score: routedScore,
      oracle_pass_rate: oraclePass,
      oracle_score: oracleScore,
      oracle_winners: tw?.winning_fams ?? [],
      hit_oracle_winner: hit,
    });
    console.log(
      `  ${task.task_id.padEnd(36)} -> ${r.chosen.padEnd(22)} | routed=${Math.round(routedPass * 100)}% (${Math.round(routedScore * 100)}%) | oracle=${Math.round(oraclePass * 100)}% [${(tw?.winning_fams ?? []).join(',')}] | ${r.latencyMs}ms`,
    );
  }

  const n = Math.max(1, decisions.length);
  const routedPass = decisions.reduce((s, d) => s + d.routed_pass_rate, 0) / n;
  const routedScore = decisions.reduce((s, d) => s + d.routed_score, 0) / n;
  const p = analysis.portfolio;
  const gapPass = p.oracle_pass_rate - p.best_single_fam_pass_rate;
  const gapScore = p.oracle_mean_score - p.best_single_fam_score;
  const gapCapturedPass = gapPass > 1e-6 ? (routedPass - p.best_single_fam_pass_rate) / gapPass : null;
  const gapCapturedScore = gapScore > 1e-6 ? (routedScore - p.best_single_fam_score) / gapScore : null;
  const meanLatencyMs = Math.round(decisions.reduce((s, d) => s + d.latency_ms, 0) / n);
  const meanRouterTok = Math.round(decisions.reduce((s, d) => s + d.prompt_tokens + d.completion_tokens, 0) / n);

  const summary = {
    suite_id: suite.suite_id ?? suitePath,
    router_model: model,
    catalog_fams: catalog.map((c) => c.arm_id),
    best_baseline_arm: p.best_baseline_arm,
    best_baseline_pass_rate: p.best_baseline_pass_rate,
    best_baseline_score: p.best_baseline_score,
    best_single_fam: p.best_single_fam,
    best_single_fam_pass_rate: p.best_single_fam_pass_rate,
    best_single_fam_score: p.best_single_fam_score,
    routed_pass_rate: Math.round(routedPass * 10000) / 10000,
    routed_score: Math.round(routedScore * 10000) / 10000,
    oracle_pass_rate: p.oracle_pass_rate,
    oracle_mean_score: p.oracle_mean_score,
    oracle_gap_captured_pass: gapCapturedPass !== null ? Math.round(gapCapturedPass * 10000) / 10000 : null,
    oracle_gap_captured_score: gapCapturedScore !== null ? Math.round(gapCapturedScore * 10000) / 10000 : null,
    router_hit_rate: Math.round((decisions.filter((d) => d.hit_oracle_winner).length / n) * 10000) / 10000,
    mean_router_latency_ms: meanLatencyMs,
    mean_router_tokens: meanRouterTok,
    decisions,
  };

  console.log('\n=== System-1 Router Summary ===');
  console.log(`  Best Baseline (${summary.best_baseline_arm ?? 'none'}): Pass@1=${(summary.best_baseline_pass_rate * 100).toFixed(1)}%  Score=${(summary.best_baseline_score * 100).toFixed(1)}%`);
  console.log(`  Best Single FAM (${summary.best_single_fam ?? 'none'}): Pass@1=${(summary.best_single_fam_pass_rate * 100).toFixed(1)}%  Score=${(summary.best_single_fam_score * 100).toFixed(1)}%`);
  console.log(`  System-1 Routed Portfolio   : Pass@1=${(summary.routed_pass_rate * 100).toFixed(1)}%  Score=${(summary.routed_score * 100).toFixed(1)}%  (${meanLatencyMs}ms, ${meanRouterTok} tok/task)`);
  console.log(`  Oracle FAM Portfolio Ceiling: Pass@1=${(summary.oracle_pass_rate * 100).toFixed(1)}%  Score=${(summary.oracle_mean_score * 100).toFixed(1)}%`);
  console.log(
    `  Oracle Gap Captured         : Pass=${gapCapturedPass !== null ? `${(gapCapturedPass * 100).toFixed(1)}%` : 'N/A (0 gap)'}  Score=${gapCapturedScore !== null ? `${(gapCapturedScore * 100).toFixed(1)}%` : 'N/A (0 gap)'}`,
  );

  if (outPath) {
    writeFileSync(resolve(outPath), JSON.stringify(summary, null, 2));
    console.log(`\nWrote router evaluation -> ${resolve(outPath)}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
