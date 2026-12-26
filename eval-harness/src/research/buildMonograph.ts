#!/usr/bin/env node
/**
 * Auto-Generated Living Research Monograph Compiler (`npm --prefix eval-harness run monograph`).
 * Reads `eval-harness/research/questions.json` + `eval-harness/research/summary.json`,
 * generates `eval-harness/report/alinery-research-monograph.tex` with live pgfplots charts
 * (Before/After Model Ladder, Cost-Quality Pareto Arrows, Skipped Micro-Action Breakdown,
 * Model x Playbook Affinity Matrix, RQ3 Optimization & Zero-Shot Transfer, RQ6 Ceiling Quality),
 * and compiles `eval-harness/report/alinery-research-monograph.pdf` via `tectonic`.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { ArmLedgerStats, CeilingSummary, ContextCliffPoint, ModelDomainPoint } from './backfillLedger.ts';

const ROOT = resolve(import.meta.dirname, '..', '..');
const RESEARCH_DIR = join(ROOT, 'research');
const REPORT_DIR = join(ROOT, 'report');

interface ResearchQuestion {
  id: string;
  short_title: string;
  question: string;
  falsification_criterion: string;
  status: string;
  verdict_summary: string;
  linked_runs: string[];
}

interface SummaryFile {
  generated_at: string;
  total_runs: number;
  total_trials: number;
  total_usd: number;
  batch_usd: number;
  ceiling_usd: number;
  models_tested: string[];
  model_ladder: ModelDomainPoint[];
  ceiling: CeilingSummary;
  context_cliff?: ContextCliffPoint[];
  runs: Array<{
    run_id: string;
    domain: string;
    suite: string;
    model_id: string;
    model_short: string;
    total_trials: number;
    total_usd: number;
    num_tasks: number;
    arms: Array<Omit<ArmLedgerStats, 'by_task'>>;
  }>;
}

const MODEL_ORDER = [
  'Inkling-2-Mini',
  'Qwen4-35B-A3B',
  'DeepSeek-V4.1-Flash',
  'Gemini-3.7-Flash',
  'DeepSeek-V4-Pro',
  'Qwen4-Max',
  'Claude-Sonnet-5.5',
  'Claude-Opus-5.5',
];

const MODEL_TICK: Record<string, string> = {
  'Inkling-2-Mini': 'Inkling-2M',
  'Qwen4-35B-A3B': 'Qwen4-35B',
  'DeepSeek-V4.1-Flash': 'DS-V4.1F',
  'Gemini-3.7-Flash': 'Gem-3.7F',
  'DeepSeek-V4-Pro': 'DS-V4Pro',
  'Qwen4-Max': 'Qwen4-Max',
  'Claude-Sonnet-5.5': 'Sonnet-5.5',
  'Claude-Opus-5.5': 'Opus-5.5',
};

function esc(s: string): string {
  return s
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([#$%&_{}])/g, '\\$1')
    .replace(/~/g, '\\textasciitilde{}')
    .replace(/\^/g, '\\textasciicircum{}');
}

function pct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '---';
  return `${(v * 100).toFixed(digits)}\\%`;
}

function usd(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return '---';
  return `\\$${v.toFixed(4)}`;
}

function statusBadge(status: string): string {
  switch (status) {
    case 'SUPPORTED':
      return '\\textcolor{teal}{\\textbf{SUPPORTED}}';
    case 'FALSIFIED':
      return '\\textcolor{crimson}{\\textbf{FALSIFIED}}';
    case 'PARTIAL':
      return '\\textcolor{amber}{\\textbf{PARTIAL / NUANCED}}';
    case 'IN_PROGRESS':
      return '\\textcolor{amber}{\\textbf{IN PROGRESS}}';
    default:
      return '\\textcolor{slate}{\\textbf{PLANNED}}';
  }
}

function sortModels(models: string[]): string[] {
  return [...models].sort((a, b) => {
    const ia = MODEL_ORDER.indexOf(a);
    const ib = MODEL_ORDER.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.localeCompare(b);
  });
}

function buildBeforeAfterChart(ladder: ModelDomainPoint[], domain: 'coding' | 'survey' | 'architect', title: string): string {
  const pts = ladder
    .filter((p) => p.domain === domain && p.arm_a_pass1 !== null && p.best_fam_pass1 !== null)
    .sort((a, b) => {
      const ia = MODEL_ORDER.indexOf(a.model_short);
      const ib = MODEL_ORDER.indexOf(b.model_short);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
  if (pts.length === 0) return '';

  const coords = pts.map((p) => MODEL_TICK[p.model_short] ?? p.model_short);
  const aCoords = pts.map((p) => `(${MODEL_TICK[p.model_short] ?? p.model_short},${((p.arm_a_pass1 ?? 0) * 100).toFixed(1)})`).join(' ');
  const eCoords = pts.map((p) => `(${MODEL_TICK[p.model_short] ?? p.model_short},${((p.best_fam_pass1 ?? 0) * 100).toFixed(1)})`).join(' ');

  return `\\begin{tikzpicture}
\\begin{axis}[
  ybar,
  bar width=${pts.length >= 4 ? '7pt' : '11pt'},
  width=0.32\\textwidth,
  height=4.5cm,
  ymin=0, ymax=118,
  ylabel={\\scriptsize \\texttt{pass@1} (\\%)},
  title={\\scriptsize\\bfseries ${title}},
  symbolic x coords={${coords.join(',')}},
  xtick=data,
  x tick label style={font=\\tiny, rotate=${pts.length >= 3 ? '22' : '0'}, anchor=${pts.length >= 3 ? 'east' : 'north'}},
  yticklabel style={font=\\tiny},
  legend style={at={(0.5,1.22)}, anchor=south, legend columns=2, font=\\tiny, draw=bordergray},
  nodes near coords,
  nodes near coords style={font=\\tiny, above},
  ymajorgrids=true,
  grid style=dashed,
  enlarge x limits=0.22,
]
\\addplot[fill=slate!65, draw=slate] coordinates {${aCoords}};
\\addplot[fill=teal!85, draw=teal!90!black] coordinates {${eCoords}};
\\legend{Arm A (No Playbook), Arm E (Playbook)}
\\end{axis}
\\end{tikzpicture}`;
}

function buildParetoPlot(ladder: ModelDomainPoint[]): string {
  // Average across available Diagnostic Core domains per model for Arm A vs Arm E
  const byModel = new Map<string, { aPass: number[]; aUsd: number[]; ePass: number[]; eUsd: number[] }>();
  for (const p of ladder) {
    if (p.arm_a_pass1 === null || p.best_fam_pass1 === null || !p.arm_a_usd || !p.best_fam_usd) continue;
    const entry = byModel.get(p.model_short) ?? { aPass: [], aUsd: [], ePass: [], eUsd: [] };
    entry.aPass.push(p.arm_a_pass1 * 100);
    entry.aUsd.push(p.arm_a_usd);
    entry.ePass.push(p.best_fam_pass1 * 100);
    entry.eUsd.push(p.best_fam_usd);
    byModel.set(p.model_short, entry);
  }
  const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  const models = sortModels([...byModel.keys()]);
  if (models.length === 0) return '';

  const aPts: string[] = [];
  const ePts: string[] = [];
  const arrows: string[] = [];
  const CUSTOM_OFFSET: Record<string, { anchor: string; dx: number; dy: number }> = {
    'Inkling-2-Mini': { anchor: 'north east', dx: 0.94, dy: -3 },
    'Qwen4-35B-A3B': { anchor: 'south west', dx: 1.06, dy: 4 },
    'DeepSeek-V4.1-Flash': { anchor: 'south west', dx: 1.06, dy: 3 },
    'Gemini-3.7-Flash': { anchor: 'south west', dx: 1.06, dy: 2 },
    'Claude-Sonnet-5.5': { anchor: 'south west', dx: 1.06, dy: 2 },
  };
  for (const m of models) {
    const d = byModel.get(m)!;
    const ax = Math.max(0.005, avg(d.aUsd));
    const ay = avg(d.aPass);
    const ex = Math.max(0.005, avg(d.eUsd));
    const ey = avg(d.ePass);
    const lbl = MODEL_TICK[m] ?? m;
    aPts.push(`(${ax.toFixed(4)},${ay.toFixed(1)})`);
    ePts.push(`(${ex.toFixed(4)},${ey.toFixed(1)})`);
    arrows.push(
      `\\draw[->, >=Stealth, thick, navy!70] (axis cs:${ax.toFixed(4)},${ay.toFixed(1)}) -- (axis cs:${ex.toFixed(4)},${ey.toFixed(1)});`,
    );
    const off = CUSTOM_OFFSET[m] ?? { anchor: 'west', dx: 1.08, dy: 2 };
    arrows.push(
      `\\node[font=\\tiny, anchor=${off.anchor}, text=navy] at (axis cs:${(ex * off.dx).toFixed(4)},${Math.min(107, Math.max(2, ey + off.dy)).toFixed(1)}) {\\textbf{${esc(lbl)}}};`,
    );
  }

  return `\\begin{tikzpicture}
\\begin{axis}[
  xmode=log,
  width=0.94\\textwidth,
  height=5.2cm,
  xlabel={\\scriptsize Mean Cost per Trial (USD, log scale)},
  ylabel={\\scriptsize Mean Diagnostic Core \\texttt{pass@1} (\\%)},
  title={\\small\\bfseries Cost-Quality Pareto Arrows: Arm A (\\textcolor{slate}{circle}) $\\to$ Best FAM Playbook Arm E (\\textcolor{teal}{square}) Across Models},
  ymin=-5, ymax=112,
  xmin=0.004, xmax=5.0,
  grid=both,
  grid style={dashed, gray!35},
  tick label style={font=\\scriptsize},
  legend style={at={(0.98,0.04)}, anchor=south east, font=\\scriptsize, draw=bordergray},
]
\\addplot[only marks, mark=*, mark size=3pt, color=slate] coordinates {${aPts.join(' ')}};
\\addplot[only marks, mark=square*, mark size=3.2pt, color=teal] coordinates {${ePts.join(' ')}};
${arrows.join('\n')}
\\legend{Arm A: Single Agent (No Playbook), Arm E: Best FAM Playbook}
\\end{axis}
\\end{tikzpicture}`;
}

function buildSkippedActionsFigure(summary: SummaryFile): string {
  // Aggregate micro-action omission rates across ALL models for Arm A, Arm B, Arm D, and Best Optimized FAM Arm E
  // Panel (a): v1-architect micro-action drop rates
  // Panel (b): v1-survey micro-action drop rates
  const collect = (domain: string, filterFn: (arm: Omit<ArmLedgerStats, 'by_task'>) => boolean) => {
    const matched: Array<Omit<ArmLedgerStats, 'by_task'>> = [];
    for (const r of summary.runs) {
      if (r.domain !== domain || r.model_id.startsWith('agy/')) continue;
      for (const a of r.arms) {
        if (filterFn(a)) matched.push(a);
      }
    }
    return matched;
  };
  const meanKey = (list: Array<Omit<ArmLedgerStats, 'by_task'>>, k: keyof ArmLedgerStats['micro_actions']) => {
    const vals = list.map((a) => a.micro_actions[k]).filter((v): v is number => typeof v === 'number');
    if (vals.length === 0) return 0;
    return (vals.reduce((x, y) => x + y, 0) / vals.length) * 100;
  };

  const archA = collect('architect', (a) => a.arm === 'single_agent');
  const archB = collect('architect', (a) => a.arm === 'freeform_subagents');
  const archE = collect('architect', (a) => a.arm_id === 'fam_dream_arch_opt');

  const survA = collect('survey', (a) => a.arm === 'single_agent');
  const survB = collect('survey', (a) => a.arm === 'freeform_subagents');
  const survE = collect('survey', (a) => a.arm_id === 'survey_opt_joint');

  return `\\begin{tikzpicture}
\\begin{axis}[
  ybar,
  bar width=5pt,
  width=0.45\\textwidth,
  height=4.5cm,
  ymin=0, ymax=102,
  ylabel={\\scriptsize Omission / Failure (\\%)},
  title={\\scriptsize\\bfseries (a) \\texttt{v1-architect}: Micro-Actions Skipped (Lower = Better)},
  symbolic x coords={Unread, Diagrams, Briefs, Constr, Evid},
  xtick=data,
  x tick label style={font=\\tiny},
  yticklabel style={font=\\tiny},
  legend style={at={(0.98,0.97)}, anchor=north east, font=\\tiny, draw=bordergray},
  nodes near coords,
  nodes near coords style={font=\\tiny, above},
  ymajorgrids=true,
  grid style=dashed,
]
\\addplot[fill=crimson!75, draw=crimson] coordinates {
  (Unread,${meanKey(archA, 'missed_unread_honesty_rate').toFixed(0)})
  (Diagrams,${meanKey(archA, 'missed_diagrams_rate').toFixed(0)})
  (Briefs,${meanKey(archA, 'missed_briefs_rate').toFixed(0)})
  (Constr,${meanKey(archA, 'constraint_fail_rate').toFixed(0)})
  (Evid,${meanKey(archA, 'missed_evidence_rate').toFixed(0)})
};
\\addplot[fill=amber!80, draw=amber!85!black] coordinates {
  (Unread,${meanKey(archB, 'missed_unread_honesty_rate').toFixed(0)})
  (Diagrams,${meanKey(archB, 'missed_diagrams_rate').toFixed(0)})
  (Briefs,${meanKey(archB, 'missed_briefs_rate').toFixed(0)})
  (Constr,${meanKey(archB, 'constraint_fail_rate').toFixed(0)})
  (Evid,${meanKey(archB, 'missed_evidence_rate').toFixed(0)})
};
\\addplot[fill=teal!85, draw=teal] coordinates {
  (Unread,${meanKey(archE, 'missed_unread_honesty_rate').toFixed(0)})
  (Diagrams,${meanKey(archE, 'missed_diagrams_rate').toFixed(0)})
  (Briefs,${meanKey(archE, 'missed_briefs_rate').toFixed(0)})
  (Constr,${meanKey(archE, 'constraint_fail_rate').toFixed(0)})
  (Evid,${meanKey(archE, 'missed_evidence_rate').toFixed(0)})
};
\\legend{Arm A (Single), Arm B (Freeform), Arm E (Arch-Opt)}
\\end{axis}
\\end{tikzpicture}%
\\hfill%
\\begin{tikzpicture}
\\begin{axis}[
  ybar,
  bar width=5pt,
  width=0.45\\textwidth,
  height=4.5cm,
  ymin=0, ymax=105,
  ylabel={\\scriptsize Omission / Error (\\%)},
  title={\\scriptsize\\bfseries (b) \\texttt{v1-survey}: Micro-Actions Skipped / Hallucinated (Lower = Better)},
  symbolic x coords={LowPrec, W23Miss, FactMiss, GoldMiss, Halluc},
  xtick=data,
  x tick label style={font=\\tiny},
  yticklabel style={font=\\tiny},
  legend style={at={(0.98,0.97)}, anchor=north east, font=\\tiny, draw=bordergray},
  nodes near coords,
  nodes near coords style={font=\\tiny, above},
  ymajorgrids=true,
  grid style=dashed,
]
\\addplot[fill=crimson!75, draw=crimson] coordinates {
  (LowPrec,${meanKey(survA, 'low_precision_rate').toFixed(0)})
  (W23Miss,${meanKey(survA, 'missed_wave23_rate').toFixed(0)})
  (FactMiss,${meanKey(survA, 'missed_facts_rate').toFixed(0)})
  (GoldMiss,${meanKey(survA, 'missed_gold_rate').toFixed(0)})
  (Halluc,${meanKey(survA, 'hallucination_trial_rate').toFixed(0)})
};
\\addplot[fill=amber!80, draw=amber!85!black] coordinates {
  (LowPrec,${meanKey(survB, 'low_precision_rate').toFixed(0)})
  (W23Miss,${meanKey(survB, 'missed_wave23_rate').toFixed(0)})
  (FactMiss,${meanKey(survB, 'missed_facts_rate').toFixed(0)})
  (GoldMiss,${meanKey(survB, 'missed_gold_rate').toFixed(0)})
  (Halluc,${meanKey(survB, 'hallucination_trial_rate').toFixed(0)})
};
\\addplot[fill=teal!85, draw=teal] coordinates {
  (LowPrec,${meanKey(survE, 'low_precision_rate').toFixed(0)})
  (W23Miss,${meanKey(survE, 'missed_wave23_rate').toFixed(0)})
  (FactMiss,${meanKey(survE, 'missed_facts_rate').toFixed(0)})
  (GoldMiss,${meanKey(survE, 'missed_gold_rate').toFixed(0)})
  (Halluc,${meanKey(survE, 'hallucination_trial_rate').toFixed(0)})
};
\\legend{Arm A (Single), Arm B (Freeform), Arm E (Survey-Opt)}
\\end{axis}
\\end{tikzpicture}`;
}

function buildLadderTable(ladder: ModelDomainPoint[]): string {
  const rows = [...ladder].sort((a, b) => {
    const domOrder: Record<string, number> = { coding: 0, survey: 1, architect: 2 };
    const d = (domOrder[a.domain] ?? 9) - (domOrder[b.domain] ?? 9);
    if (d !== 0) return d;
    const ia = MODEL_ORDER.indexOf(a.model_short);
    const ib = MODEL_ORDER.indexOf(b.model_short);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });

  const lines = rows.map((p) => {
    const delta =
      p.delta_pass1_vs_a === null
        ? '---'
        : `${p.delta_pass1_vs_a >= 0 ? '+' : ''}${(p.delta_pass1_vs_a * 100).toFixed(1)}\\,pp`;
    const deltaBold = p.delta_pass1_vs_a !== null && p.delta_pass1_vs_a > 0 ? `\\textcolor{teal}{\\textbf{${delta}}}` : delta;
    return `${esc(p.domain)} & \\texttt{${esc(p.model_short)}} & ${pct(p.arm_a_pass1)} & ${pct(p.arm_d_pass1)} & \\textbf{${pct(p.best_fam_pass1)}} & ${pct(p.best_fam_passk)} & ${deltaBold} & \\texttt{${esc(p.best_fam_arm_id ?? '---')}} & ${usd(p.arm_a_usd)} / ${usd(p.best_fam_usd)} \\\\`;
  });

  return `\\begin{table}[ht!]
\\centering
\\caption{Cross-Model Before/After Diagnostic Core Matrix (Arm A Single Agent vs.\\ Arm D Checklist vs.\\ Best Arm E Playbook).}
\\label{tab:model-ladder}
\\scriptsize\\setlength{\\tabcolsep}{3.2pt}
\\begin{tabularx}{\\textwidth}{@{}ll r r r r r >{\\raggedright\\arraybackslash}X r@{}}
\\toprule
\\textbf{Domain} & \\textbf{Model} & \\textbf{Arm A} & \\textbf{Arm D} & \\textbf{Best FAM} & \\textbf{FAM \\texttt{p\\textasciicircum k}} & \\textbf{$\\Delta$ vs A} & \\textbf{Best Playbook} & \\textbf{USD (A / E)} \\\\
\\midrule
${lines.join('\n')}
\\bottomrule
\\end{tabularx}
\\end{table}`;
}

function buildCeilingSection(ceiling: CeilingSummary): string {
  if (!ceiling.has_data) {
    return `\\begin{keybox}{Phase 2 Protocol Ready --- Testing the Bitter Lesson \\& Ceiling Quality (RQ6)}
Phase 2 tests whether playbooks still raise \\textbf{ceiling quality} even when frontier models make \\textbf{zero checklist mistakes}. Each \\texttt{v2-architect-to-code} task combines:
\\begin{enumerate}
  \\item \\textbf{Hidden Second-Order Traps:} Unannounced crash-recovery windows, concurrent writer races, and cross-module invariants not hinted at in the ticket.
  \\item \\textbf{Downstream Implementation Transfer (Objective Metric):} Blinded architecture briefs from Arm~A vs.\\ Arm~E are handed to the exact same fixed implementer model on the actual repo and graded against hidden adversarial tests.
  \\item \\textbf{Tier-2 Blind Cross-Family Pairwise Judge + Human Anchor:} On mistake-free Tier-1 pairs, swapped-order A/B judging across independent judge families + exported blinded pairs (\\texttt{research/human-audit-pairs.md}) for human calibration.
\\end{enumerate}
\\emph{Status:} Ready to run in Phase~2; this section auto-populates on the next \\texttt{npm run monograph}.
\\end{keybox}`;
  }

  const tLines = ceiling.by_model_arm
    .map(
      (r) =>
        `\\texttt{${esc(r.model_short)}} & \\texttt{${esc(r.arm_id)}} & ${r.n} & ${pct(r.tier1_pass_rate)} & ${r.arch_q.toFixed(3)} & \\textbf{${pct(r.hidden_trap_survival)}} & \\textbf{${pct(r.downstream_pass_rate)}} & ${pct(r.downstream_f2p)} & ${usd(r.mean_usd)} \\\\`,
    )
    .join('\n');

  const pLines = ceiling.pairwise_summary
    .map(
      (r) =>
        `\\texttt{${esc(r.model_short)}} & ${esc(r.contrast)} & ${r.total_judgments} & ${r.arm_e_wins}--${r.arm_a_wins}--${r.ties} & \\textbf{${pct(r.arm_e_win_rate)}} & ${r.mistake_free_pairs} & \\textbf{${pct(r.mistake_free_e_win_rate)}} \\\\`,
    )
    .join('\n');

  const pairwiseBlock =
    ceiling.pairwise_summary.length > 0
      ? `\\begin{table}[ht!]
\\centering
\\caption{Phase 2 Tier-2 Blind Cross-Family Pairwise Judgments (Swapped A/B Order; Overall \\& Zero-Mistake Subset).}
\\label{tab:ceiling-pairwise}
\\scriptsize\\setlength{\\tabcolsep}{4pt}
\\begin{tabular}{@{}ll r c r r r@{}}
\\toprule
\\textbf{Subject Model} & \\textbf{Contrast} & \\textbf{Judgments} & \\textbf{E--A--Tie} & \\textbf{Arm E Win Rate} & \\textbf{Zero-Mistake Pairs} & \\textbf{Zero-Mistake E Win} \\\\
\\midrule
${pLines}
\\bottomrule
\\end{tabular}
\\end{table}`
      : `\\emph{Status:} Partial Phase~2 transfer trials completed before the initial \\$100 DeepInfra spending limit was reached; remaining barrier-fixed Arm~E trials and swapped-order cross-family pairwise judgments (\\texttt{Qwen4-Max} + \\texttt{DeepSeek-V4-Pro}) are queued to resume automatically upon credit top-up.`;

  return `To test the \\textbf{Bitter Lesson} directly, Phase~2 evaluates \\texttt{v2-architect-to-code} across three orthogonal ceiling-quality metrics: (1)~\\textbf{Hidden Second-Order Trap Survival} (unannounced concurrency/crash edge cases), (2)~\\textbf{Downstream Implementation Transfer} (handing each blinded architecture doc to a fixed implementer model and grading the resulting code against hidden adversarial unit tests), and (3)~\\textbf{Tier-2 Blind Cross-Family Pairwise Win-Rate} with swapped A/B ordering.

\\begin{table}[ht!]
\\centering
\\caption{Phase 2 Bitter Lesson \\& Ceiling Quality: Downstream Implementation Transfer \\& Hidden Second-Order Traps.}
\\label{tab:ceiling-transfer}
\\scriptsize\\setlength{\\tabcolsep}{3.5pt}
\\begin{tabular}{@{}ll r r r r r r r@{}}
\\toprule
\\textbf{Model} & \\textbf{Arm} & \\textbf{N} & \\textbf{Tier-1 Pass} & \\textbf{ArchQ} & \\textbf{2nd-Order Traps} & \\textbf{Downstream Pass} & \\textbf{Downstream F2P} & \\textbf{Mean USD} \\\\
\\midrule
${tLines}
\\bottomrule
\\end{tabular}
\\end{table}

${pairwiseBlock}`;
}

function fmtKTok(tok: number): string {
  return `${(tok / 1000).toFixed(0)}k`;
}

function buildAgyDeepSection(summary: SummaryFile): string {
  const agySurveyRuns = summary.runs.filter((r) => r.domain === 'survey' && r.model_id.startsWith('agy/'));
  const deepCitationRuns = summary.runs.filter((r) => r.domain === 'deep_citation');
  const deepArchRuns = summary.runs.filter((r) => r.domain === 'deep_arch_to_code');

  if (agySurveyRuns.length === 0 && deepCitationRuns.length === 0 && deepArchRuns.length === 0) {
    return '';
  }

  const armOrder: Record<string, number> = { agy_single: 0, agy_swarm: 1, agy_fam: 2 };
  const sortArms = (arms: Array<Omit<ArmLedgerStats, 'by_task'>>) =>
    [...arms].sort((a, b) => (armOrder[a.arm_id] ?? 9) - (armOrder[b.arm_id] ?? 9) || a.arm_id.localeCompare(b.arm_id));

  const surveyLines: string[] = [];
  for (const r of agySurveyRuns) {
    for (const a of sortArms(r.arms)) {
      const prec = 1 - (a.micro_actions.low_precision_rate ?? 0);
      const w23 = 1 - (a.micro_actions.missed_wave23_rate ?? 0);
      surveyLines.push(
        `\\texttt{${esc(r.model_short)}} & \\texttt{${esc(a.arm_id)}} & ${a.n} & \\textbf{${pct(a.pass_at_1)}} & ${a.primary_score.toFixed(3)} & ${pct(prec)} & ${pct(w23)} & ${fmtKTok(a.mean_tokens)} & ${a.mean_sec.toFixed(0)}s \\\\`,
      );
    }
  }

  const deepCLines: string[] = [];
  for (const r of deepCitationRuns) {
    const tag = r.run_id.endsWith('-p10')
      ? ' (P10)'
      : r.run_id === 'deep-c-citation-neon-4'
        ? ' (pre-P10)'
        : '';
    for (const a of sortArms(r.arms)) {
      const label = a.arm_id === 'agy_fam' && tag ? `${a.arm_id}${tag}` : a.arm_id;
      const verd = 1 - (a.micro_actions.verdict_err_rate ?? 0);
      const hom = 1 - (a.micro_actions.homonym_miss_rate ?? 0);
      const flaw = 1 - (a.micro_actions.flaw_miss_rate ?? 0);
      deepCLines.push(
        `\\texttt{${esc(r.model_short)}} & \\texttt{${esc(label)}} & ${a.n} & \\textbf{${pct(a.pass_at_1)}} & \\textbf{${a.primary_score.toFixed(3)}} & ${pct(verd)} & ${pct(hom)} & ${pct(flaw)} & ${fmtKTok(a.mean_tokens)} & ${a.mean_sec.toFixed(0)}s \\\\`,
      );
    }
  }

  const deepBLines: string[] = [];
  for (const r of deepArchRuns) {
    for (const a of sortArms(r.arms)) {
      const dsPass = 1 - (a.micro_actions.downstream_fail_rate ?? 0);
      const specKb = ((a.micro_actions.mean_spec_chars ?? 0) / 1024).toFixed(1);
      deepBLines.push(
        `\\texttt{${esc(r.model_short)}} & \\texttt{${esc(a.arm_id)}} & ${a.n} ($k{=}3$) & \\textbf{${pct(dsPass)}} & ${pct(a.primary_score)} & ${specKb}\\,KB & ${fmtKTok(a.mean_tokens)} & ${usd(a.mean_usd)} \\\\`,
      );
    }
  }

  return `\\FloatBarrier
\\section{Frontier Head-to-Head: Single Agent vs.\\ Real \\texttt{/swarm} vs.\\ Alinery FAM on Zero-Leakage Deep Benchmarks}

To test whether earlier gains depended on checklist-format proxies or weaker API models, we built an \\texttt{agy} CLI harness comparing \\textbf{Arm~A} (\\texttt{agy\\_single}), \\textbf{Arm~C} (\\texttt{agy\\_swarm}, real Antigravity \\texttt{/swarm}), and \\textbf{Arm~E} (\\texttt{agy\\_fam}, Alinery's real \\texttt{playbook-engine} orchestrating fresh \\texttt{agy} workers) across three benchmarks --- including two zero-format-leakage deep suites grounded in real production Alinery tasks:
\\begin{itemize}[topsep=2pt, itemsep=2pt]
  \\item \\textbf{Deep Track~C (\\texttt{v2-deep-citation-assurance}):} 50 long-form multi-section documents (\\textbf{379.5\\,KB / $\\approx$97k tokens}), 6 novelty claims per task, title-homonym traps, buried Section~4.3 methodological flaws + Wave-2 refutations, unpublished internal notes (\\texttt{INT-*}), and paywalled stubs. Identical JSON verdict schema given verbatim to all arms; zero prose-format proxies.
  \\item \\textbf{Deep Track~B (\\texttt{v3-deep-arch-to-code}):} Realistic 10-file Node.js services (leased job queue + double-entry ledger) with invariants buried in source code (no \\texttt{CONVENTIONS.md} cheat-sheet, zero format proxies), graded 100\\% objectively via $k{=}3$ independent \\texttt{Qwen4-35B-A3B} downstream implementers against hidden adversarial test suites.
\\end{itemize}

${
  surveyLines.length > 0
    ? `\\begin{table}[ht!]
\\centering
\\caption{Frontier \\texttt{v1-survey} (\\texttt{diag-4}) Head-to-Head: \\texttt{agy\\_single} vs.\\ Real \\texttt{/swarm} vs.\\ Alinery \\texttt{agy\\_fam} (\\texttt{Claude-Opus-5.5} partial before 5h quota cap).}
\\label{tab:agy-survey}
\\scriptsize\\setlength{\\tabcolsep}{4pt}
\\begin{tabular}{@{}ll r r r r r r r@{}}
\\toprule
\\textbf{Model} & \\textbf{Arm} & \\textbf{N} & \\textbf{\\texttt{pass@1}} & \\textbf{Q} & \\textbf{Precision} & \\textbf{W2--3 Recall} & \\textbf{Mean Tok} & \\textbf{Mean Time} \\\\
\\midrule
${surveyLines.join('\n')}
\\bottomrule
\\end{tabular}
\\end{table}`
    : ''
}

${
  deepCLines.length > 0
    ? `\\begin{table}[ht!]
\\centering
\\caption{Deep Track~C (\\texttt{v2-deep-citation-assurance}, 50 docs / $\\approx$97k tokens, Zero Format Leakage): \\texttt{agy\\_single} vs.\\ \\texttt{/swarm} vs.\\ \\texttt{agy\\_fam}. Note: \\texttt{agy\\_swarm} token totals reflect coordinator tokens reported by \\texttt{agy} CLI (excluding spawned worker sub-sessions).}
\\label{tab:deep-c}
\\scriptsize\\setlength{\\tabcolsep}{3.5pt}
\\begin{tabular}{@{}ll r r r r r r r r@{}}
\\toprule
\\textbf{Model} & \\textbf{Arm} & \\textbf{N} & \\textbf{Pass} & \\textbf{DeepQ} & \\textbf{Verdict} & \\textbf{Homonym} & \\textbf{Flaws} & \\textbf{Mean Tok} & \\textbf{Time} \\\\
\\midrule
${deepCLines.join('\n')}
\\bottomrule
\\end{tabular}
\\end{table}`
    : ''
}

${
  deepBLines.length > 0
    ? `\\begin{table}[ht!]
\\centering
\\caption{Deep Track~B (\\texttt{v3-deep-arch-to-code}, 10-File Services, Zero Format Proxies): Objective $k{=}3$ \\texttt{Qwen4-35B} Downstream Transfer.}
\\label{tab:deep-b}
\\scriptsize\\setlength{\\tabcolsep}{4pt}
\\begin{tabular}{@{}ll c r r r r r@{}}
\\toprule
\\textbf{Architect Model} & \\textbf{Arm} & \\textbf{Specs} & \\textbf{Downstream Pass} & \\textbf{Mean F2P} & \\textbf{Spec Size} & \\textbf{Arch Tok} & \\textbf{Impl USD} \\\\
\\midrule
${deepBLines.join('\n')}
\\bottomrule
\\end{tabular}
\\end{table}`
    : ''
}

\\FloatBarrier
\\begin{keybox}{Strict Scientific Synthesis --- The Frontier Context-Regime Boundary}
\\begin{enumerate}[topsep=2pt, itemsep=2pt]
  \\item \\textbf{Bitter Lesson Confirmed Inside Single-Context Frontier Capacity:} When a zero-leakage task fits cleanly inside a frontier model's single-session context window (\\texttt{v2-deep-citation-assurance} at 97k tokens, or \\texttt{v3-deep-arch-to-code} at 10 files), unguided \\texttt{agy\\_single} on \\texttt{Claude-Opus-5.5}, \\texttt{Gemini-4-Neon}, and \\texttt{Gemini-4-Hydrogen} \\textbf{matches or slightly exceeds} \\texttt{agy\\_fam} in quality while using \\textbf{4.5--6$\\times$ fewer tokens} and \\textbf{3--5$\\times$ less wall-clock time}.
  \\item \\textbf{Ad-Hoc \\texttt{/swarm} Underperforms \\texttt{single\\_agent} on Strict Precision \\& Reliability:} On \\texttt{v1-survey}, real \\texttt{/swarm} actively \\emph{degraded} citation precision vs.\\ \\texttt{agy\\_single} on both \\texttt{Neon} and \\texttt{Opus-5.5} (workers return unfiltered candidates that coordinators merge uncritically), and suffered a silent coordinator premature exit on \\texttt{Neon} Deep Track~C (\\texttt{deep-ca-02}: 105-byte empty output).
  \\item \\textbf{Where Alinery FAM Still Wins --- and Two Newly Discovered FAM Failure Modes:} On \\texttt{v1-survey}, engine-enforced per-source gates lifted \\texttt{Neon} precision to 100\\%. On Deep Track~C, pre-P10 \\texttt{agy\\_fam} failed completely (0.000) due to \\emph{telephone-game schema loss} across hops; pinning \\texttt{ticket.md} directly into \\texttt{synthesize-wave} (\\textbf{Design Principle~\\#10}) restored \\texttt{Neon} \\texttt{agy\\_fam} to 1.000 / 0.979 (2/2 pass). Remaining FAM dips on \\texttt{Opus-5.5} (0.804) and \\texttt{Hydrogen} exposed a second topology bug: aggressive \\texttt{plan-wave} triage pruning drops subtle flaw/homonym/paywall sources before synthesis.
  \\item \\textbf{The Production Scale Frontier ($>$500k--5M Tokens):} Real production Alinery \\texttt{academic-survey} runs span \\textbf{507--551 executions and 3.15M--4.91M tokens} (30--50$\\times$ larger than Deep Track~C). Testing beyond the single-context cliff where single-session compaction becomes mandatory is the decisive next research milestone.
\\end{enumerate}
\\end{keybox}`;
}

function buildContextCliffSection(points: ContextCliffPoint[]): string {
  if (!points || points.length === 0) return '';

  const findPt = (runId: string, scale: 'S1' | 'S2' | 'S3' | 'S4', armId: string) =>
    points.find((p) => p.run_id === runId && p.scale === scale && p.arm_id === armId);

  const coordsFor = (runId: string, armId: string, scales: Array<'S1' | 'S2' | 'S3'>, fn: (p: ContextCliffPoint) => string) =>
    scales
      .map((sc) => {
        const p = findPt(runId, sc, armId);
        return p ? `(${sc},${fn(p)})` : null;
      })
      .filter(Boolean)
      .join(' ');

  const s123: Array<'S1' | 'S2' | 'S3'> = ['S1', 'S2', 'S3'];
  const gemA_Q = coordsFor('cliff-di-gemma4-31b', 'single_agent', s123, (p) => (p.quality_score * 100).toFixed(1));
  const gemE_Q = coordsFor('cliff-di-gemma4-31b', 'fam_playbook', s123, (p) => (p.quality_score * 100).toFixed(1));
  const ossA_Q = coordsFor('cliff-di-gpt-oss-120b', 'single_agent', s123, (p) => (p.quality_score * 100).toFixed(1));
  const ossE_Q = coordsFor('cliff-di-gpt-oss-120b', 'fam_playbook', s123, (p) => (p.quality_score * 100).toFixed(1));
  const dsD_Q = coordsFor('cliff-di-deepseek-v41f', 'prompt_matched', s123, (p) => (p.quality_score * 100).toFixed(1));

  const gemA_T = coordsFor('cliff-di-gemma4-31b', 'single_agent', s123, (p) => (p.total_tokens / 1_000_000).toFixed(2));
  const gemE_T = coordsFor('cliff-di-gemma4-31b', 'fam_playbook', s123, (p) => (p.total_tokens / 1_000_000).toFixed(2));
  const dsD_T = coordsFor('cliff-di-deepseek-v41f', 'prompt_matched', s123, (p) => (p.total_tokens / 1_000_000).toFixed(2));
  const dsE_T = coordsFor('cliff-di-deepseek-v41f', 'fam_playbook', s123, (p) => (p.total_tokens / 1_000_000).toFixed(2));

  // Build compact summary table grouped by (run_id, arm_id) across S1..S4
  const runOrder = [
    'cliff-di-gemma4-31b',
    'cliff-di-gpt-oss-120b',
    'cliff-di-deepseek-v41f',
    'cliff-di-glm53-flash',
    'cliff-di-qwen4-35b',
    'cliff-agy-neon-4',
    'cliff-pure-qwen4-35b',
    'cliff-pure-deepseek-v41f',
    'cliff-pure-glm53-flash',
  ];
  const armOrder: Record<string, number> = {
    single_agent: 0,
    agy_single: 0,
    prompt_matched: 1,
    agy_swarm: 1,
    fam_playbook: 2,
    agy_fam: 2,
  };
  const ctxLabel: Record<string, string> = {
    'Gemma-4-31B': '256k',
    'gpt-oss-120b-Ultra': '128k',
    'Qwen4-35B-A3B': '256k',
    'DeepSeek-V4.1-Flash': '1M',
    'GLM-5.3-Flash': '1M',
    'Gemini-4-Neon (agy)': '1M+',
  };

  const keys = [...new Set(points.map((p) => `${p.run_id}::${p.arm_id}`))].sort((a, b) => {
    const [ra, aa] = a.split('::');
    const [rb, ab] = b.split('::');
    const ir = (runOrder.indexOf(ra) === -1 ? 99 : runOrder.indexOf(ra)) - (runOrder.indexOf(rb) === -1 ? 99 : runOrder.indexOf(rb));
    if (ir !== 0) return ir;
    return (armOrder[aa] ?? 9) - (armOrder[ab] ?? 9);
  });

  const fmtCell = (p: ContextCliffPoint | undefined) => {
    if (!p) return '---';
    const q = p.quality_score.toFixed(3);
    const tokM = p.total_tokens >= 1_000_000 ? `${(p.total_tokens / 1_000_000).toFixed(1)}M` : `${Math.round(p.total_tokens / 1000)}k`;
    return p.resolved ? `\\textbf{${q}} (${tokM})` : `\\textcolor{crimson}{${q}} (${tokM})`;
  };

  const tRows = keys.map((k) => {
    const [runId, armId] = k.split('::');
    const sample = points.find((p) => p.run_id === runId && p.arm_id === armId)!;
    const mode = sample.pure_reading ? 'Pure-Read' : runId.startsWith('cliff-agy') ? 'agy CLI' : 'Std+bash';
    const s1 = findPt(runId, 'S1', armId);
    const s2 = findPt(runId, 'S2', armId);
    const s3 = findPt(runId, 'S3', armId);
    const s4 = findPt(runId, 'S4', armId);
    const totalUsd = [s1, s2, s3, s4].reduce((s, p) => s + (p?.usd_cost ?? 0), 0);
    return `\\texttt{${esc(sample.model_short)}} (${ctxLabel[sample.model_short] ?? '?'}) & ${mode} & \\texttt{${esc(armId)}} & ${fmtCell(s1)} & ${fmtCell(s2)} & ${fmtCell(s3)} & ${fmtCell(s4)} & ${usd(totalUsd)} \\\\`;
  });

  return `\\FloatBarrier
\\section{Context-Cliff Scaling Curves (S1 $\\to$ S4) Across Six Model Families (RQ8)}

To test whether Alinery's sharded Map-Reduce FAMs (\\texttt{sharded-citation-audit}: 3 steps, manifest-pinned coverage + Principle~\\#10 \\texttt{ticket.md} pinning) plateau in quality while single-session approaches degrade as active context grows, we scaled a regex-proof quantitative citation-assurance corpus linearly across four scale points using an identical JSON schema and grader: \\textbf{S1} (6 claims, 75k corpus / 20k active), \\textbf{S2} (24 claims, 308k / 83k active), \\textbf{S3} (60 claims, 768k / 208k active), and \\textbf{S4} (120 claims, 1.54M / 416k active). We evaluated \\textbf{6 distinct model families} spanning 128k, 256k, and 1M+ windows, in both standard (\\texttt{bash}-enabled) and \\textbf{Pure-Reading} (\\texttt{--no-bash}, \\texttt{search\\_corpus} + \\texttt{read} only) modes.

\\begin{figure}[ht!]
\\centering
\\begin{tikzpicture}
\\begin{axis}[
  width=0.43\\textwidth,
  height=4.5cm,
  ymin=-5, ymax=112,
  ylabel={\\scriptsize \\texttt{DeepQ} Quality (\\%)},
  xlabel={\\scriptsize Benchmark Scale (Active Working-Set Tokens)},
  title={\\scriptsize\\bfseries (a) Quality vs.\\ Scale: FAM Plateau vs.\\ Single-Session Cliff},
  symbolic x coords={S1,S2,S3},
  xticklabels={S1 (20k), S2 (83k), S3 (208k)},
  xtick=data,
  tick label style={font=\\tiny},
  legend style={at={(0.03,0.04)}, anchor=south west, font=\\tiny, draw=bordergray, fill=white, fill opacity=0.9},
  ymajorgrids=true,
  grid style=dashed,
]
\\addplot[color=teal, very thick, mark=square*] coordinates {${gemE_Q}};
\\addplot[color=crimson, very thick, dashed, mark=triangle*] coordinates {${gemA_Q}};
\\addplot[color=navy, thick, mark=*] coordinates {${ossE_Q}};
\\addplot[color=amber!90!black, thick, dashed, mark=diamond*] coordinates {${ossA_Q}};
\\addplot[color=slate, thick, dotted, mark=x] coordinates {${dsD_Q}};
\\legend{Gemma-4 FAM, Gemma-4 Single, gpt-oss-120b FAM, gpt-oss-120b Single, DeepSeek Arm D}
\\end{axis}
\\end{tikzpicture}%
\\hfill%
\\begin{tikzpicture}
\\begin{axis}[
  width=0.43\\textwidth,
  height=4.5cm,
  ymin=0, ymax=11.5,
  ylabel={\\scriptsize Cumulative Tokens (Millions)},
  xlabel={\\scriptsize Benchmark Scale (Active Working-Set Tokens)},
  title={\\scriptsize\\bfseries (b) Token Scaling: $O(N^2)$ Single-Session vs.\\ $O(N)$ Sharded FAM},
  symbolic x coords={S1,S2,S3},
  xticklabels={S1 (20k), S2 (83k), S3 (208k)},
  xtick=data,
  tick label style={font=\\tiny},
  legend style={at={(0.03,0.96)}, anchor=north west, font=\\tiny, draw=bordergray, fill=white, fill opacity=0.9},
  ymajorgrids=true,
  grid style=dashed,
]
\\addplot[color=crimson, very thick, dashed, mark=triangle*] coordinates {${gemA_T}};
\\addplot[color=teal, very thick, mark=square*] coordinates {${gemE_T}};
\\addplot[color=slate, thick, dotted, mark=x] coordinates {${dsD_T}};
\\addplot[color=navy, thick, mark=*] coordinates {${dsE_T}};
\\legend{Gemma-4 Single (10.2M!), Gemma-4 FAM (0.96M), DeepSeek Arm D (10.2M!), DeepSeek FAM (7.2M)}
\\end{axis}
\\end{tikzpicture}
\\caption{Context-cliff scaling across S1 $\\to$ S3. On \\texttt{Gemma-4-31B} (256k), \\texttt{single\\_agent} collapses ($1.000 \\to 0.833 \\to 0.000$) while blowing up to 10.16M tokens (\\$2.03), whereas sharded Alinery FAM plateaus ($1.000 \\to 1.000 \\to 0.913$) at 957k tokens (\\$0.196 --- \\textbf{10.4$\\times$ cheaper}). On \\texttt{gpt-oss-120b} (128k), FAM achieves 90/90 (100\\%) claim verdicts while single-session arms collapse to 0.000.}
\\label{fig:context-cliff}
\\end{figure}

\\begin{table}[ht!]
\\centering
\\caption{Full Context-Cliff Matrix (\\texttt{v3-context-cliff}, S1 $\\to$ S4): \\texttt{DeepQ} (Cumulative Tokens) Across Six Model Families.}
\\label{tab:context-cliff}
\\tiny\\setlength{\\tabcolsep}{2.6pt}
\\begin{tabularx}{\\textwidth}{@{}l l l c c c c r@{}}
\\toprule
\\textbf{Model (Ctx)} & \\textbf{Mode} & \\textbf{Arm} & \\textbf{S1 (20k act)} & \\textbf{S2 (83k act)} & \\textbf{S3 (208k act)} & \\textbf{S4 (416k act)} & \\textbf{USD} \\\\
\\midrule
${tRows.join('\n')}
\\bottomrule
\\end{tabularx}
\\end{table}

\\FloatBarrier
\\begin{keybox}{Mechanistic Synthesis of RQ8 \\& Explicit Future Work (Agent Memory)}
\\begin{enumerate}[topsep=2pt, itemsep=2pt]
  \\item \\textbf{Plateau Hypothesis Confirmed on Context-Bounded / Full-Reading Runs:} Whenever an agent genuinely accumulates document context across turns (\\texttt{Gemma-4-31B} 256k, \\texttt{gpt-oss-120b-Ultra} 128k, and \\texttt{DeepSeek-V4.1-Flash} Arm~D), single-session loops suffer both \\emph{quality collapse} and \\emph{quadratic $O(N^2)$ token blowup} (\\texttt{Gemma-4}: 1.000 $\\to$ 0.833 $\\to$ 0.000 at 10.16M tok / \\$2.03), whereas Alinery's 3-step sharded FAM stays flat (1.000 $\\to$ 1.000 $\\to$ 0.913 at 957k tok / \\$0.196 --- \\textbf{10.4$\\times$ cheaper} and \\textbf{10.6$\\times$ fewer tokens}).
  \\item \\textbf{Honest Boundary --- Script \\& Snippet Bypass on Synthetic Corpora:} Strong coding/search models (\\texttt{Qwen4-35B}, \\texttt{DeepSeek-V4.1-Flash}, \\texttt{GLM-5.3-Flash}, \\texttt{Gemini-4-Neon}) stayed at 1.000 even at S3/S4 by avoiding full-document loading --- writing short \\texttt{bash} parsers when shell access existed (\\texttt{Neon} S3: 110k tok for 208k active), or issuing targeted substring queries via \\texttt{search\\_corpus} in Pure-Reading mode (\\texttt{Qwen4} S4: 2.27M tok for 416k active). Demonstrating a cliff on frontier 1M-context models requires non-greppable, genuinely heterogeneous real-world documents where no short snippet isolates the answer.
  \\item \\textbf{Deferred Future Comparison Arm --- Specialized Agent Memory:} This monograph holds the arm set fixed to \\texttt{single\\_agent}, \\texttt{freeform\\_subagents}, real \\texttt{/swarm}, \\texttt{prompt\\_matched}, and \\texttt{fam\\_playbook}. Comparing Alinery FAMs against \\textbf{specialized external agent memory systems} (episodic vector/graph RAG, structured persistent scratchpads, and MemGPT/Letta-style paged memory) on non-greppable $>$1M-token real corpora is explicitly logged as the next research frontier.
\\end{enumerate}
\\end{keybox}`;
}

function buildLocalStrixHaloSection(summary: SummaryFile): string {
  const byId = new Map(summary.runs.map((r) => [r.run_id, r]));
  const getArm = (runId: string, armId: string) => byId.get(runId)?.arms.find((a) => a.arm_id === armId);

  const qTrain = byId.get('local-qwen4-survey-train4-basis');
  const qGen1 = byId.get('local-qwen4-survey-train4-gen1');
  const qGen2 = byId.get('local-qwen4-survey-train4-gen2');
  const qHeld = byId.get('local-qwen4-survey-heldout4');
  const iTrain = byId.get('local-inkling-survey-train4-transfer');
  const iHeld = byId.get('local-inkling-survey-heldout4');
  if (!qTrain || !qGen1 || !qGen2 || !qHeld) return '';

  const p1 = (runId: string, armId: string) => Math.round((getArm(runId, armId)?.pass_at_1 ?? 0) * 1000) / 10;
  const qsc = (runId: string, armId: string) => (getArm(runId, armId)?.primary_score ?? 0).toFixed(3);
  const pk = (runId: string, armId: string) => pct(getArm(runId, armId)?.pass_pow_k);
  const tokK = (runId: string, armId: string) => {
    const t = getArm(runId, armId)?.mean_tokens;
    return t ? `${Math.round(t / 1000)}k` : '---';
  };
  const secS = (runId: string, armId: string) => {
    const s = getArm(runId, armId)?.mean_sec;
    return s ? `${Math.round(s)}s` : '---';
  };

  // Hill-climbing curve points (Qwen4 v1-survey train-4-disjoint + heldout-4-disjoint)
  const hcPlot = `\\begin{tikzpicture}
\\begin{axis}[
  width=0.49\\textwidth,
  height=2.25in,
  ybar,
  bar width=6.5pt,
  ymin=0, ymax=122,
  ylabel={\\scriptsize \\texttt{pass@1} (\\%)},
  symbolic x coords={Base A, Gen-0, Gen-1, Gen-2, Held-Out},
  xtick=data,
  x tick label style={font=\\tiny, rotate=18, anchor=east},
  y tick label style={font=\\tiny},
  legend style={font=\\tiny, at={(0.02,0.98)}, anchor=north west, draw=bordergray, fill=white, fill opacity=0.92},
  grid=major,
  major grid style={dotted, bordergray},
  nodes near coords,
  nodes near coords style={font=\\tiny, rotate=90, anchor=west},
  every node near coord/.append style={/pgf/number format/fixed, /pgf/number format/precision=0},
  title={\\scriptsize (a) Qwen4-35B Closed-Loop Hill-Climb (\\texttt{v1-survey})},
  title style={font=\\scriptsize\\bfseries, yshift=-3pt}
]
\\addplot[fill=teal!80, draw=teal!90!black] coordinates {
  (Base A, ${p1('local-qwen4-survey-train4-basis', 'single_agent')})
  (Gen-0, ${p1('local-qwen4-survey-train4-basis', 'fam_survey_min2')})
  (Gen-1, ${p1('local-qwen4-survey-train4-gen1', 'fam_gen1_min2_strict')})
  (Gen-2, ${p1('local-qwen4-survey-train4-gen2', 'fam_gen2_min2_chain')})
  (Held-Out, ${p1('local-qwen4-survey-heldout4', 'fam_gen2_min2_chain')})
};
\\addplot[fill=navy!75, draw=navy] coordinates {
  (Base A, ${p1('local-qwen4-survey-train4-basis', 'freeform_subagents')})
  (Gen-0, ${p1('local-qwen4-survey-train4-basis', 'fam_survey_ledger_gate')})
  (Gen-1, ${p1('local-qwen4-survey-train4-gen1', 'fam_gen1_ledger_strict')})
  (Gen-2, ${p1('local-qwen4-survey-train4-gen2', 'fam_gen2_ledger_chain')})
  (Held-Out, ${p1('local-qwen4-survey-heldout4', 'fam_gen2_ledger_chain')})
};
\\legend{2-Step FAM (\\texttt{min2}), 3-Step FAM (\\texttt{ledger})}
\\end{axis}
\\end{tikzpicture}`;

  // Cross-model causal ablation bar chart on frozen heldout-4-disjoint (Qwen4 vs Inkling)
  const xferPlot = `\\begin{tikzpicture}
\\begin{axis}[
  width=0.49\\textwidth,
  height=2.25in,
  ybar,
  bar width=6.5pt,
  ymin=0, ymax=122,
  ylabel={\\scriptsize Frozen Held-Out \\texttt{pass@1} (\\%)},
  symbolic x coords={Arm A, Arm D (Gen-2), FAM 2-Step, FAM 3-Step},
  xtick=data,
  x tick label style={font=\\tiny, rotate=18, anchor=east},
  y tick label style={font=\\tiny},
  legend style={font=\\tiny, at={(0.02,0.98)}, anchor=north west, draw=bordergray, fill=white, fill opacity=0.92},
  grid=major,
  major grid style={dotted, bordergray},
  nodes near coords,
  nodes near coords style={font=\\tiny, rotate=90, anchor=west},
  every node near coord/.append style={/pgf/number format/fixed, /pgf/number format/precision=0},
  title={\\scriptsize (b) Frozen Held-Out \\& Zero-Shot Transfer (\\texttt{heldout-4})},
  title style={font=\\scriptsize\\bfseries, yshift=-3pt}
]
\\addplot[fill=navy!80, draw=navy] coordinates {
  (Arm A, ${p1('local-qwen4-survey-heldout4', 'single_agent')})
  (Arm D (Gen-2), ${p1('local-qwen4-survey-heldout4', 'prompt_matched_gen2')})
  (FAM 2-Step, ${p1('local-qwen4-survey-heldout4', 'fam_gen2_min2_chain')})
  (FAM 3-Step, ${p1('local-qwen4-survey-heldout4', 'fam_gen2_ledger_chain')})
};
\\addplot[fill=amber!85, draw=amber!90!black] coordinates {
  (Arm A, ${p1('local-inkling-survey-heldout4', 'single_agent')})
  (Arm D (Gen-2), ${p1('local-inkling-survey-heldout4', 'prompt_matched_gen2')})
  (FAM 2-Step, ${p1('local-inkling-survey-heldout4', 'fam_gen2_min2_chain')})
  (FAM 3-Step, ${p1('local-inkling-survey-heldout4', 'fam_gen2_ledger_chain')})
};
\\legend{\\texttt{Qwen4-35B-A3B} ($k=2$), \\texttt{Inkling-2-Mini} (0-shot)}
\\end{axis}
\\end{tikzpicture}`;

  // Load optional router summaries
  const loadRouter = (rel: string) => {
    const p = join(ROOT, 'results', rel);
    if (!existsSync(p)) return null;
    try {
      return JSON.parse(readFileSync(p, 'utf8')) as {
        router_model: string;
        best_single_fam: string;
        best_single_fam_pass_rate: number;
        routed_pass_rate: number;
        routed_score: number;
        oracle_pass_rate: number;
        mean_router_latency_ms: number;
        mean_router_tokens: number;
        decisions: Array<{ valid_choice: boolean }>;
      };
    } catch {
      return null;
    }
  };
  const rQSurvey = loadRouter('local-qwen4-survey-train4-basis/router-qwen4.json');
  const rISurvey = loadRouter('local-qwen4-survey-train4-basis/router-inkling.json');
  const rQBug = loadRouter('local-qwen4-bughunt-train3-basis/router-qwen4.json');
  const rIBug = loadRouter('local-qwen4-bughunt-train3-basis/router-inkling.json');

  const routerRows: string[] = [];
  const fmtRouterRow = (suiteLabel: string, r: ReturnType<typeof loadRouter>) => {
    if (!r) return;
    const valid = r.decisions.filter((d) => d.valid_choice).length;
    routerRows.push(
      `${esc(suiteLabel)} & \\texttt{${esc(r.router_model)}} & ${valid}/${r.decisions.length} & ${pct(r.best_single_fam_pass_rate)} & \\textbf{${pct(r.routed_pass_rate)}} & ${pct(r.oracle_pass_rate)} & ${(r.mean_router_latency_ms / 1000).toFixed(1)}s (${r.mean_router_tokens} tok) \\\\`,
    );
  };
  fmtRouterRow('v1-survey (5 Gen-0 FAMs)', rQSurvey);
  fmtRouterRow('v1-survey (5 Gen-0 FAMs)', rISurvey);
  fmtRouterRow('v3-bug-hunt (5 Audit FAMs)', rQBug);
  fmtRouterRow('v3-bug-hunt (5 Audit FAMs)', rIBug);

  // Build v4-hard-systems / RQ11 Mixed-Model table rows
  const typeRows: string[] = [];
  const addTypeRow = (label: string, runId: string, armId: string) => {
    const a = getArm(runId, armId);
    if (!a) return;
    typeRows.push(
      `${label} & ${a.n} & \\textbf{${pct(a.pass_at_1)}} & ${(a.primary_score * 100).toFixed(1)}\\% & ${pct(a.cfr_rate)} & ${tokK(runId, armId)} & ${secS(runId, armId)} \\\\`,
    );
  };
  addTypeRow('\\texttt{Qwen4-35B-A3B} \\texttt{single\\_agent}', 'local-qwen4-v4sys-type4', 'single_agent');
  addTypeRow('\\texttt{Qwen4-35B-A3B} \\texttt{fam\\_min2}', 'local-qwen4-v4sys-type4', 'fam_min2');
  addTypeRow('\\texttt{Qwen4-35B-A3B} \\texttt{fam\\_tdd\\_first}', 'local-qwen4-v4sys-type4', 'fam_tdd_first');
  addTypeRow('\\texttt{Inkling-2-Mini} \\texttt{single\\_agent}', 'local-inkling-v4sys-type4', 'single_agent');
  addTypeRow('\\texttt{Inkling-2-Mini} \\texttt{fam\\_min2}', 'local-inkling-v4sys-type4', 'fam_min2');
  addTypeRow('\\textbf{Mixed FAM (\\texttt{Inkling} impl $\\to$ \\texttt{Qwen4} verify)}', 'local-mixed-v4sys-type4', 'fam_min2_mixed');

  const localRuns = summary.runs.filter((r) => r.run_id.startsWith('local-'));
  const localTrials = localRuns.reduce((s, r) => s + r.total_trials, 0);

  return `\\clearpage
\\section{Local Strix Halo Campaign: Hill-Climbing, Core Basis, System-1 Routing \\& Mixed-Model FAMs (RQ9--RQ11)}

To run deep multi-generation hill-climbing and portfolio coverage sweeps at \\$0.00 marginal API cost, we deployed two modern open-weight models locally on a 128\\,GB AMD Strix Halo workstation (Radeon 8060S Vulkan iGPU, 68--71\\,GB combined GTT, sequential solo-GPU scheduling to eliminate memory-bus contention): \\texttt{Qwen4-35B-A3B} Q8\\_0 (300K context, MTP draft-3, 74--98 tok/s) and \\texttt{Inkling-2-Mini} UD-Q4\\_K\\_XL (64K context, 31--36 tok/s, \\texttt{--reasoning-budget 512}). Across \\textbf{${localRuns.length} local batches (${localTrials} live trials, \\$0.00)}, we evaluated four suites including a brand-new 12-task systems/compiler benchmark (\\texttt{v4-hard-systems}: Raft consensus, 3VL/SSI SQL, and Hindley-Milner/ADT/ESM/Salsa \\texttt{type-bundler}).

\\begin{figure}[ht!]
\\centering
${hcPlot}%
\\hfill%
${xferPlot}
\\caption{(a) Authentic Gen-0 $\\to$ Gen-1 (over-pruning regression) $\\to$ Gen-2 (wave-asymmetric citation chain) closed-loop hill-climbing on \\texttt{v1-survey/train-4-disjoint} plus frozen \\texttt{heldout-4-disjoint}. (b) Zero-leakage frozen held-out validation \\& zero-shot cross-model transfer onto smaller \\texttt{Inkling-2-Mini}, including the exact \\texttt{prompt\\_matched\\_gen2} causal ablation.}
\\label{fig:local-hillclimb}
\\end{figure}

\\subsection{Closed-Loop Hill-Climbing \\& Cross-Model Causal Ablation (RQ10)}

On a strictly disjoint 4/4 split of \\texttt{v1-survey} (zero task overlap between \\texttt{train-4-disjoint} and \\texttt{heldout-4-disjoint}):
\\begin{itemize}[topsep=2pt, itemsep=1.5pt]
  \\item \\textbf{Stage 1 (Gen-0) \\& Failure Diagnosis:} On \\texttt{train-4-disjoint}, \\texttt{Qwen4} \\texttt{single\\_agent} and \\texttt{freeform\\_subagents} both scored \\textbf{0.0\\% \\texttt{pass@1}} (\\texttt{Q}=0.610 / 0.634, precision 15--17\\%). Our 3-step non-fanout \\texttt{fam\\_survey\\_ledger\\_gate} hit \\textbf{75.0\\%} (\\texttt{Q}=0.959), tying 4-step fan-out \\texttt{fam\\_lit\\_review} (75.0\\%, \\texttt{Q}=0.944) at half the latency, while naive 2-step \\texttt{fam\\_survey\\_min2} scored 0.0\\% because its draft appendix dumped rejected \\texttt{Pxxx} IDs.
  \\item \\textbf{Gen-1 Authentic Over-Pruning Regression:} Tightening precision uniformly across all waves raised precision to 95.8--100.0\\% (lifting sparse topics 0.0 $\\to$ 1.0), \\emph{but over-pruned Wave 2--3 transitive references} (\\texttt{w23} dropped 100\\% $\\to$ 66.6\\%, leaving both Gen-1 mutants at 50.0\\%).
  \\item \\textbf{Gen-2 Wave-Asymmetric Citation Chain Breakthrough:} Separating Wave-1 (strict primary-topic seed filter) from Waves 2--3 (mandatory transitive closure over \\texttt{References}) plus a programmatic \\texttt{grep -oE 'P[0-9]\\{3\\}'} zero-leakage gate lifted \\textbf{both} 2-step \\texttt{fam\\_gen2\\_min2\\_chain} and 3-step \\texttt{fam\\_gen2\\_ledger\\_chain} to \\textbf{100.0\\% (4/4, \\texttt{Q}=1.000)} on train --- in just \\textbf{121s} for the 2-step loop.
  \\item \\textbf{Frozen Held-Out \\& Zero-Shot Cross-Model Transfer (Table~\\ref{tab:local-heldout}):} On completely unseen \\texttt{heldout-4-disjoint}, \\texttt{fam\\_gen2\\_min2\\_chain} hit \\textbf{100.0\\% \\texttt{pass\\textasciicircum2}} (\\texttt{Q}=0.988, 100\\% precision, 121k tok / 138s) on \\texttt{Qwen4} --- beating even the exact prompt-matched ablation \\texttt{prompt\\_matched\\_gen2} (87.5\\% / 75.0\\% \\texttt{pass\\textasciicircum2}, 184k tok / 199s) by +25\\,pp reliability at 34\\% fewer tokens. Deployed \\textbf{zero-shot} onto smaller \\texttt{Inkling-2-Mini}, \\texttt{fam\\_gen2\\_min2\\_chain} hit \\textbf{100.0\\% (8/8 across train+heldout, \\texttt{Q}=1.000, 276k tok)}, while \\texttt{prompt\\_matched\\_gen2} \\emph{collapsed to 25.0\\% (\\texttt{Q}=0.250, 4/4 timeouts, 369k tok)} --- proving engine context isolation becomes \\emph{more} decisive as model size shrinks, even under an identical optimized prompt.
\\end{itemize}

\\begin{table}[ht!]
\\centering
\\caption{Frozen Zero-Leakage Held-Out Validation \\& Cross-Model Transfer (\\texttt{v1-survey/heldout-4-disjoint}).}
\\label{tab:local-heldout}
\\scriptsize\\setlength{\\tabcolsep}{4pt}
\\begin{tabularx}{\\textwidth}{@{}>{\\raggedright\\arraybackslash}X l r r r r r r@{}}
\\toprule
\\textbf{Arm (\\texttt{v1-survey/heldout-4-disjoint})} & \\textbf{Model} & \\textbf{N} & \\textbf{\\texttt{pass@1}} & \\textbf{\\texttt{pass\\textasciicircum k}} & \\textbf{Mean Q} & \\textbf{Tokens} & \\textbf{Time} \\\\
\\midrule
\\texttt{single\\_agent} & \\texttt{Qwen4-35B} & 8 & ${pct(getArm('local-qwen4-survey-heldout4', 'single_agent')?.pass_at_1)} & ${pk('local-qwen4-survey-heldout4', 'single_agent')} & ${qsc('local-qwen4-survey-heldout4', 'single_agent')} & ${tokK('local-qwen4-survey-heldout4', 'single_agent')} & ${secS('local-qwen4-survey-heldout4', 'single_agent')} \\\\
\\texttt{freeform\\_subagents} & \\texttt{Qwen4-35B} & 8 & ${pct(getArm('local-qwen4-survey-heldout4', 'freeform_subagents')?.pass_at_1)} & ${pk('local-qwen4-survey-heldout4', 'freeform_subagents')} & ${qsc('local-qwen4-survey-heldout4', 'freeform_subagents')} & ${tokK('local-qwen4-survey-heldout4', 'freeform_subagents')} & ${secS('local-qwen4-survey-heldout4', 'freeform_subagents')} \\\\
\\texttt{fam\\_survey\\_min2} (Gen-0 2-step) & \\texttt{Qwen4-35B} & 8 & ${pct(getArm('local-qwen4-survey-heldout4', 'fam_survey_min2')?.pass_at_1)} & ${pk('local-qwen4-survey-heldout4', 'fam_survey_min2')} & ${qsc('local-qwen4-survey-heldout4', 'fam_survey_min2')} & ${tokK('local-qwen4-survey-heldout4', 'fam_survey_min2')} & ${secS('local-qwen4-survey-heldout4', 'fam_survey_min2')} \\\\
\\texttt{prompt\\_matched\\_gen2} (exact Gen-2 prompt, no FAM) & \\texttt{Qwen4-35B} & 8 & ${pct(getArm('local-qwen4-survey-heldout4', 'prompt_matched_gen2')?.pass_at_1)} & ${pk('local-qwen4-survey-heldout4', 'prompt_matched_gen2')} & ${qsc('local-qwen4-survey-heldout4', 'prompt_matched_gen2')} & ${tokK('local-qwen4-survey-heldout4', 'prompt_matched_gen2')} & ${secS('local-qwen4-survey-heldout4', 'prompt_matched_gen2')} \\\\
\\textbf{\\texttt{fam\\_gen2\\_min2\\_chain} (2-step hill-climbed FAM)} & \\texttt{Qwen4-35B} & 8 & \\textbf{${pct(getArm('local-qwen4-survey-heldout4', 'fam_gen2_min2_chain')?.pass_at_1)}} & \\textbf{${pk('local-qwen4-survey-heldout4', 'fam_gen2_min2_chain')}} & \\textbf{${qsc('local-qwen4-survey-heldout4', 'fam_gen2_min2_chain')}} & \\textbf{${tokK('local-qwen4-survey-heldout4', 'fam_gen2_min2_chain')}} & \\textbf{${secS('local-qwen4-survey-heldout4', 'fam_gen2_min2_chain')}} \\\\
\\texttt{fam\\_gen2\\_ledger\\_chain} (3-step hill-climbed FAM) & \\texttt{Qwen4-35B} & 8 & ${pct(getArm('local-qwen4-survey-heldout4', 'fam_gen2_ledger_chain')?.pass_at_1)} & ${pk('local-qwen4-survey-heldout4', 'fam_gen2_ledger_chain')} & ${qsc('local-qwen4-survey-heldout4', 'fam_gen2_ledger_chain')} & ${tokK('local-qwen4-survey-heldout4', 'fam_gen2_ledger_chain')} & ${secS('local-qwen4-survey-heldout4', 'fam_gen2_ledger_chain')} \\\\
\\midrule
\\texttt{single\\_agent} & \\texttt{Inkling-2-Mini} & 4 & ${pct(getArm('local-inkling-survey-heldout4', 'single_agent')?.pass_at_1)} & ${pk('local-inkling-survey-heldout4', 'single_agent')} & ${qsc('local-inkling-survey-heldout4', 'single_agent')} & ${tokK('local-inkling-survey-heldout4', 'single_agent')} & ${secS('local-inkling-survey-heldout4', 'single_agent')} \\\\
\\texttt{prompt\\_matched\\_gen2} (exact Gen-2 prompt, no FAM) & \\texttt{Inkling-2-Mini} & 4 & ${pct(getArm('local-inkling-survey-heldout4', 'prompt_matched_gen2')?.pass_at_1)} & ${pk('local-inkling-survey-heldout4', 'prompt_matched_gen2')} & ${qsc('local-inkling-survey-heldout4', 'prompt_matched_gen2')} & ${tokK('local-inkling-survey-heldout4', 'prompt_matched_gen2')} & ${secS('local-inkling-survey-heldout4', 'prompt_matched_gen2')} \\\\
\\textbf{\\texttt{fam\\_gen2\\_min2\\_chain} (0-shot transfer)} & \\texttt{Inkling-2-Mini} & 4 & \\textbf{${pct(getArm('local-inkling-survey-heldout4', 'fam_gen2_min2_chain')?.pass_at_1)}} & \\textbf{${pk('local-inkling-survey-heldout4', 'fam_gen2_min2_chain')}} & \\textbf{${qsc('local-inkling-survey-heldout4', 'fam_gen2_min2_chain')}} & \\textbf{${tokK('local-inkling-survey-heldout4', 'fam_gen2_min2_chain')}} & \\textbf{${secS('local-inkling-survey-heldout4', 'fam_gen2_min2_chain')}} \\\\
\\texttt{fam\\_gen2\\_ledger\\_chain} (0-shot transfer) & \\texttt{Inkling-2-Mini} & 4 & ${pct(getArm('local-inkling-survey-heldout4', 'fam_gen2_ledger_chain')?.pass_at_1)} & ${pk('local-inkling-survey-heldout4', 'fam_gen2_ledger_chain')} & ${qsc('local-inkling-survey-heldout4', 'fam_gen2_ledger_chain')} & ${tokK('local-inkling-survey-heldout4', 'fam_gen2_ledger_chain')} & ${secS('local-inkling-survey-heldout4', 'fam_gen2_ledger_chain')} \\\\
\\bottomrule
\\end{tabularx}
\\end{table}

\\subsection{Core FAM Basis, System-1 Routing (RQ9) \\& Mixed-Model FAM Pilot (RQ11)}

Across four distinct benchmarks on \\texttt{Qwen4-35B-A3B}, we also measured \\textbf{Core FAM Basis overlap}, \\textbf{System-1 fast routing}, and \\textbf{heterogeneous mixed-model execution}:
\\begin{itemize}[topsep=2pt, itemsep=1.5pt]
  \\item \\textbf{Cross-Benchmark Core Basis (\\texttt{v3-bug-hunt} vs.\\ \\texttt{v1-survey} vs.\\ \\texttt{v4-hard-systems}):} On \\texttt{v3-bug-hunt/train-3} (non-oracle 8-module repos), generic loops (\\texttt{fam\\_min2}, \\texttt{fam\\_plan\\_impl\\_verify}) missed the same cross-tenant cache security bug on \\texttt{audit-02} as \\texttt{single\\_agent} (66.7\\%), while repro-first \\texttt{fam\\_tdd\\_first} (297k tok), fan-out \\texttt{fam\\_parallel\\_explore} (513k), \\texttt{fam\\_repo\\_audit\\_v2} (657k), and \\texttt{freeform\\_subagents} (136k) all hit 100\\%. On \\texttt{v3-bug-hunt/heldout-3} ($k=2$, 30 trials) and \\texttt{v4-hard-systems/train-6} (Raft/SQL, 6 trials), \\texttt{Qwen4} saturated at 100\\% solo --- confirming that \\textbf{a tiny $k=2$--$3$ domain-level Core Basis} (2-step wave-asymmetric research, repro-first/fan-out audit, and minimal implement-verify) covers our verified FAM wins without needing a huge playbook library.
  \\item \\textbf{System-1 Router Verdict (Table~\\ref{tab:local-router}):} With \\texttt{max\\_tokens=2048} (preventing thinking-token truncation), \\emph{both} \\texttt{Qwen4-35B-A3B} and smaller \\texttt{Inkling-2-Mini} achieved \\textbf{100.0\\% Oracle routing} across all 14/14 valid decisions: capturing \\textbf{100.0\\% of the +25\\,pp Gen-0 survey Oracle gap} (75\\% best single Gen-0 FAM $\\to$ \\textbf{100.0\\% routed, \\texttt{Q}=0.981} in 10--16s / 1.4k tok) and routing 3/3 \\texttt{v3-bug-hunt} repos to 100\\%-passing audit FAMs (\\texttt{Inkling} even selected the 2.2$\\times$ leaner \\texttt{fam\\_tdd\\_first}). \\emph{Scientific caveat:} because catalog capability notes were authored from train traces and Gen-2 hill-climbing subsequently collapsed the held-out survey Oracle gap to 0\\,pp via one universal 2-step FAM, this confirms \\textbf{a fast System-1 router over a compact $k=2$--$3$ domain Core Basis} (plus hill-climbed per-domain defaults) rather than large overlapping intra-domain libraries.
  \\item \\textbf{Honest Boundary on Hard Algorithmic Coding \\& Mixed-Model Pilot (Table~\\ref{tab:local-rq11}):} On the unseen \\texttt{v4-hard-systems/type-bundler} compiler tasks (HM let-polymorphism, nested ADT exhaustiveness, cyclic ESM live bindings, Salsa incremental cache), \\texttt{Qwen4} \\texttt{single\\_agent} broke at 50.0\\% (2/4) and \\texttt{Inkling} at 25.0\\% (1/4). Generic coding FAMs did not manufacture missing algorithmic insight (and slowed \\texttt{Inkling} into 4/4 wall-clock timeouts at 0\\%), but pairing \\texttt{Inkling-2-Mini} (Step~1 \\texttt{implement}) with \\texttt{Qwen4-35B-A3B} (Step~2 \\texttt{verify}) in \\texttt{fam\\_min2\\_mixed} rescued \\texttt{sys-type-01} (67\\% $\\to$ 100\\%) and beat homogeneous \\texttt{Inkling} \\texttt{fam\\_min2} by +25.0\\,pp.
\\end{itemize}

${routerRows.length > 0 ? `\\begin{table}[ht!]
\\centering
\\caption{RQ9 System-1 Fast Decision Router Evaluation (1 Zero-Tool Local Call per Task, \\texttt{max\\_tokens=2048}).}
\\label{tab:local-router}
\\scriptsize\\setlength{\\tabcolsep}{4pt}
\\begin{tabularx}{\\textwidth}{@{}>{\\raggedright\\arraybackslash}X l r r r r r@{}}
\\toprule
\\textbf{Suite \\& Candidate Portfolio} & \\textbf{Router Model} & \\textbf{Valid} & \\textbf{Best 1-FAM} & \\textbf{Routed} & \\textbf{Oracle} & \\textbf{Overhead} \\\\
\\midrule
${routerRows.join('\n')}
\\bottomrule
\\end{tabularx}
\\end{table}` : ''}

${typeRows.length > 0 ? `\\begin{table}[ht!]
\\centering
\\caption{RQ11 Hard Compiler/Type-System Capability Boundary \\& Mixed-Model FAM Pilot (\\texttt{v4-hard-systems/heldout-4-unseen}).}
\\label{tab:local-rq11}
\\scriptsize\\setlength{\\tabcolsep}{4pt}
\\begin{tabularx}{\\textwidth}{@{}>{\\raggedright\\arraybackslash}X r r r r r r@{}}
\\toprule
\\textbf{Model \\& Arm (\\texttt{type-bundler}, 4 Unseen Tasks)} & \\textbf{N} & \\textbf{\\texttt{pass@1}} & \\textbf{Mean F2P} & \\textbf{CFR} & \\textbf{Tokens} & \\textbf{Time} \\\\
\\midrule
${typeRows.join('\n')}
\\bottomrule
\\end{tabularx}
\\end{table}` : ''}`;
}

function buildSecDiligenceSection(summary: SummaryFile): string {
  const secRuns = summary.runs.filter((r) => r.domain === 'sec_diligence');
  if (secRuns.length === 0) return '';

  interface RawSecRow {
    task_id: string;
    arm_id: string;
    resolved: boolean;
    diligence_q: number;
    layer1_recall: number;
    layer2_provenance: number;
    layer3_blind_qa: number;
    verdict_ok: boolean;
    parsed_verdict: string | null;
    total_tokens: number;
    duration_ms: number;
    executions: number;
  }

  const loadRows = (runId: string): RawSecRow[] => {
    const p = join(ROOT, 'results', runId, 'batch-state.jsonl');
    if (!existsSync(p)) return [];
    return readFileSync(p, 'utf8')
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as RawSecRow);
  };

  const qRows = loadRows('local-qwen4-sec-diligence');
  if (qRows.length === 0) return '';
  const v2Rows = loadRows('local-qwen4-sec-diligence-v2-costco');
  const iRows = loadRows('local-inkling-sec-diligence');

  const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const armOrder = ['single_agent', 'prompt_matched_specialist', 'fam_diligence_generic', 'fam_diligence_specialist'];
  const armShort: Record<string, string> = {
    single_agent: 'Single',
    prompt_matched_specialist: 'Arm D',
    fam_diligence_generic: 'FAM-Gen',
    fam_diligence_specialist: 'FAM-Spec',
  };
  const armLabel: Record<string, string> = {
    single_agent: '\\texttt{single\\_agent} (No Topo, Naive)',
    prompt_matched_specialist: '\\texttt{prompt\\_matched\\_specialist} (No Engine, Spec)',
    fam_diligence_generic: '\\texttt{fam\\_diligence\\_generic} (FAM Topo, Generic)',
    fam_diligence_specialist: '\\textbf{\\texttt{fam\\_diligence\\_specialist} (FAM Topo + Spec)}',
  };

  const statFor = (rows: RawSecRow[], armId: string, predicate?: (r: RawSecRow) => boolean) => {
    const sub = rows.filter((r) => r.arm_id === armId && (!predicate || predicate(r)));
    return {
      n: sub.length,
      dq: avg(sub.map((r) => r.diligence_q)),
      l1: avg(sub.map((r) => r.layer1_recall)),
      l2: avg(sub.map((r) => r.layer2_provenance)),
      l3: avg(sub.map((r) => r.layer3_blind_qa)),
      verdict: avg(sub.map((r) => (r.verdict_ok ? 1 : 0))),
      pass: avg(sub.map((r) => (r.resolved ? 1 : 0))),
      tok: avg(sub.map((r) => r.total_tokens)),
      sec: avg(sub.map((r) => r.duration_ms)) / 1000,
    };
  };
  const isCrisis = (r: RawSecRow) => r.task_id !== 'dd-04-summit-warehouse';
  const taskScore = (rows: RawSecRow[], taskId: string, armId: string) =>
    Math.round((rows.find((r) => r.task_id === taskId && r.arm_id === armId)?.diligence_q ?? 0) * 1000) / 10;

  const crisisPlot = `\\begin{tikzpicture}
\\begin{axis}[
  width=0.49\\textwidth,
  height=1.88in,
  ybar,
  bar width=7.5pt,
  ymin=40, ymax=108,
  ylabel={\\scriptsize Pre-Crisis Score (\\%)},
  symbolic x coords={Single, Arm D, FAM-Gen, FAM-Spec},
  xtick=data,
  x tick label style={font=\\tiny},
  y tick label style={font=\\tiny},
  legend style={font=\\tiny, at={(0.02,0.98)}, anchor=north west, draw=bordergray, fill=white, fill opacity=0.92},
  grid=major,
  major grid style={dotted, bordergray},
  nodes near coords,
  nodes near coords style={font=\\tiny, rotate=90, anchor=west},
  every node near coord/.append style={/pgf/number format/fixed, /pgf/number format/precision=1},
  title={\\scriptsize (a) Crisis Filings (SVB+SMCI+WeWork): 2$\\times$2},
  title style={font=\\scriptsize\\bfseries, yshift=-3pt}
]
\\addplot[fill=teal!80, draw=teal!90!black] coordinates {
  ${armOrder.map((a) => `(${armShort[a]}, ${(statFor(qRows, a, isCrisis).l3 * 100).toFixed(1)})`).join(' ')}
};
\\addplot[fill=navy!75, draw=navy] coordinates {
  ${armOrder.map((a) => `(${armShort[a]}, ${(statFor(qRows, a, isCrisis).dq * 100).toFixed(1)})`).join(' ')}
};
\\legend{L3 Blind IC Transfer (18 Qs), Composite \\texttt{DiligenceQ}}
\\end{axis}
\\end{tikzpicture}`;

  const companyPlot = `\\begin{tikzpicture}
\\begin{axis}[
  width=0.49\\textwidth,
  height=1.88in,
  ybar,
  bar width=4.3pt,
  ymin=45, ymax=114,
  ylabel={\\scriptsize \\texttt{DiligenceQ} (\\%)},
  symbolic x coords={SVB, SMCI, WeWork, Costco},
  xtick=data,
  x tick label style={font=\\tiny},
  y tick label style={font=\\tiny},
  legend style={font=\\tiny, at={(0.02,0.98)}, anchor=north west, draw=bordergray, fill=white, fill opacity=0.92, legend columns=2},
  grid=major,
  major grid style={dotted, bordergray},
  nodes near coords,
  nodes near coords style={font=\\tiny, rotate=90, anchor=west},
  every node near coord/.append style={/pgf/number format/fixed, /pgf/number format/precision=0},
  title={\\scriptsize (b) Per-Company \\texttt{DiligenceQ} (All 4 SEC Data Rooms)},
  title style={font=\\scriptsize\\bfseries, yshift=-3pt}
]
\\addplot[fill=slate!65, draw=slate] coordinates {
  (SVB, ${taskScore(qRows, 'dd-01-pacific-bancorp', 'single_agent')})
  (SMCI, ${taskScore(qRows, 'dd-02-stratos-compute', 'single_agent')})
  (WeWork, ${taskScore(qRows, 'dd-03-flexspace-holdings', 'single_agent')})
  (Costco, ${taskScore(qRows, 'dd-04-summit-warehouse', 'single_agent')})
};
\\addplot[fill=amber!80, draw=amber!90!black] coordinates {
  (SVB, ${taskScore(qRows, 'dd-01-pacific-bancorp', 'prompt_matched_specialist')})
  (SMCI, ${taskScore(qRows, 'dd-02-stratos-compute', 'prompt_matched_specialist')})
  (WeWork, ${taskScore(qRows, 'dd-03-flexspace-holdings', 'prompt_matched_specialist')})
  (Costco, ${taskScore(qRows, 'dd-04-summit-warehouse', 'prompt_matched_specialist')})
};
\\addplot[fill=navy!70, draw=navy] coordinates {
  (SVB, ${taskScore(qRows, 'dd-01-pacific-bancorp', 'fam_diligence_generic')})
  (SMCI, ${taskScore(qRows, 'dd-02-stratos-compute', 'fam_diligence_generic')})
  (WeWork, ${taskScore(qRows, 'dd-03-flexspace-holdings', 'fam_diligence_generic')})
  (Costco, ${taskScore(qRows, 'dd-04-summit-warehouse', 'fam_diligence_generic')})
};
\\addplot[fill=teal!85, draw=teal!90!black] coordinates {
  (SVB, ${taskScore(qRows, 'dd-01-pacific-bancorp', 'fam_diligence_specialist')})
  (SMCI, ${taskScore(qRows, 'dd-02-stratos-compute', 'fam_diligence_specialist')})
  (WeWork, ${taskScore(qRows, 'dd-03-flexspace-holdings', 'fam_diligence_specialist')})
  (Costco, ${taskScore(qRows, 'dd-04-summit-warehouse', 'fam_diligence_specialist')})
};
\\legend{Single, Arm D, FAM-Gen, FAM-Spec}
\\end{axis}
\\end{tikzpicture}`;

  const tableRows = armOrder.map((a) => {
    const all = statFor(qRows, a);
    const cr = statFor(qRows, a, isCrisis);
    const isTop = a === 'fam_diligence_specialist';
    const b = (s: string) => (isTop ? `\\textbf{${s}}` : s);
    return `${armLabel[a]} & ${b(all.dq.toFixed(3))} & ${b(cr.dq.toFixed(3))} & ${b(pct(all.l1))} & ${b(pct(all.l2))} & ${b(pct(all.l3))} & ${b(pct(cr.l3))} & ${b(pct(all.verdict, 0))} & ${(all.tok / 1_000_000).toFixed(2)}M \\\\`;
  });

  const v2Costco = v2Rows[0];
  const v2Note = v2Costco
    ? ` Closing the loop via Design Principle~\\#3, replacing the unbounded \\texttt{verify $\\leftrightarrow$ revise} loop with an acyclic single-revision gate (\\texttt{diligence-specialist-v2}, \\texttt{completeTo=8}) lifted Costco from 0.887 (9~execs, 2.26M tok) to \\textbf{${v2Costco.diligence_q.toFixed(3)} (${v2Costco.executions}~execs, ${(v2Costco.total_tokens / 1_000_000).toFixed(2)}M tok, 100\\% L2/L3, -34\\% tokens)}.`
    : '';
  const inklingNote =
    iRows.length > 0
      ? ` \\textbf{Honest 64K-Context Small-Model Floor (\\texttt{Inkling-2-Mini}):} On 338k-token SVB (5.3$\\times$ its 64K window), \\texttt{single\\_agent} compacted at 44.8k tokens and exited silently with 0~bytes (0.000), while \\texttt{fam\\_diligence\\_generic} hit the 20m cap inside filing~\\#1 at 32~tok/s (0.175).`
      : '';

  return `\\clearpage
\\section{Real-World Unverifiable Knowledge Work: SEC EDGAR Due Diligence (RQ12)}

To move beyond synthetic or gameable benchmarks (anti-benchmaxxing), we built \\texttt{v5-real-sec-diligence} from \\textbf{12 official SEC EDGAR filings} (Form~10-K, Form~10-Q, and DEF~14A Proxy Statements totaling \\textbf{1.15M real tokens}), fully \\textbf{entity-anonymized} (zero name/ticker/executive leaks verified programmatically) and \\textbf{time-capsuled} weeks before real historical corporate events: \\textbf{Pacific Venture Bancorp} (anonymized SVB, 338k tokens, cutoff 14~days pre-collapse), \\textbf{Stratos Compute} (anonymized SMCI, 279k tokens, pre-Hindenburg/EY resignation), \\textbf{FlexSpace Holdings} (anonymized WeWork, 431k tokens, 1.65$\\times$ \\texttt{Qwen4}'s 262K window, pre-going-concern), and a \\textbf{healthy negative control}, \\textbf{Summit Warehouse Club} (anonymized Costco, 104k tokens, penalizing cry-wolf distress paranoia). Tickets contain \\emph{zero} case-specific hints.

Every memorandum is graded blindly across \\textbf{three anti-benchmaxxing layers}: (\\textbf{L1}, 40\\%) deterministic verbatim historical red-flag \\& figure recall; (\\textbf{L2}, 15\\%) cross-filing coverage \\& raw-corpus numeric grounding (verifying sampled dollar figures against raw filings); (\\textbf{L3}, 35\\%) \\textbf{Blind Zero-Tool Investment Committee Reader} downstream transfer (a fixed \\texttt{temp=0} reader with \\emph{no access to the data room} answers 6 concrete quantitative IC questions solely from the blinded memo); and (\\textbf{Calibration}, 10\\%) risk-verdict accuracy. We ran the complete 4$\\times$4 \\textbf{16-trial 2$\\times$2 \\texttt{Topology $\\times$ Prompt Craft} factorial} on \\texttt{Qwen4-35B-A3B} (262K ctx, serialized single-slot KV-cache parity, \\$0.00 local) across all four companies.

\\begin{figure}[ht!]
\\centering
${crisisPlot}%
\\hfill%
${companyPlot}
\\caption{(a) Across all three real pre-crisis SEC data rooms (SVB + SMCI + WeWork, 1.05M tokens), \\texttt{Topology $\\times$ Prompt Craft} is super-additive: neither pure generic topology (\\texttt{FAM-Gen}, 72.2\\% L3) nor specialist prompt without engine enforcement (\\texttt{Arm~D}, 83.3\\% L3, 50\\% verdicts) matches \\texttt{FAM-Spec} (\\textbf{94.4\\% L3 Blind IC Transfer [17/18]}, +16.6\\,pp over \\texttt{single\\_agent}). (b) Per-company breakdown across all 4 data rooms (\\texttt{FAM-Spec} won every crisis company: SVB 0.862, SMCI 0.860, WeWork 1.000).}
\\label{fig:sec-diligence}
\\end{figure}

\\begin{table}[ht!]
\\centering
\\caption{Real-World SEC EDGAR Due Diligence 2$\\times$2 Factorial (\\texttt{local-qwen4-sec-diligence}, All 16 Trials / 1.15M Real Tokens).}
\\label{tab:sec-diligence}
\\scriptsize\\setlength{\\tabcolsep}{3.5pt}
\\begin{tabularx}{\\textwidth}{@{}>{\\raggedright\\arraybackslash}X r r r r r r r r@{}}
\\toprule
\\textbf{Arm (2$\\times$2 \\texttt{Topology $\\times$ Prompt Craft})} & \\textbf{All Q} & \\textbf{Crisis Q} & \\textbf{L1} & \\textbf{L2 Prov} & \\textbf{All L3} & \\textbf{Crisis L3} & \\textbf{Verdict} & \\textbf{Mean Tok} \\\\
\\midrule
${tableRows.join('\n')}
\\bottomrule
\\end{tabularx}
\\end{table}

\\begin{keybox}{What Real-World SEC Due Diligence Teaches Us (RQ12)}
\\begin{enumerate}[topsep=2pt, itemsep=1.5pt]
  \\item \\textbf{Super-Additive 2$\\times$2 Replicates Across All 3 Pre-Crisis SEC Corpora (1.05M Tokens):} \\texttt{fam\\_diligence\\_specialist} won \\emph{every} crisis company (SVB 0.862, SMCI 0.860, WeWork \\textbf{1.000} $\\to$ \\textbf{0.907} Crisis Q) and hit \\textbf{94.4\\% (17/18) Blind Zero-Tool IC Transfer} vs.\\ 77.8\\% for \\texttt{single\\_agent} (+16.6\\,pp), 83.3\\% for \\texttt{prompt\\_matched\\_specialist}, and 72.2\\% for \\texttt{fam\\_diligence\\_generic}. It was the \\emph{only} arm to surface SVB's DEF~14A Chief Risk Officer (\\texttt{Elena R.\\ Morales}) \\emph{and} SVB's 10-K swap collapse (\\$10,700M $\\to$ \\$550M notional), nailed 6/6 on SMCI at 15\\% fewer tokens than \\texttt{single\\_agent}, and achieved a spotless 1.000 on 431k-token WeWork.
  \\item \\textbf{Why Engine Enforcement Beat \\texttt{prompt\\_matched} Under Identical Prompts:} Without \\texttt{alinery\\_phase\\_complete} output contracts, \\texttt{prompt\\_matched\\_specialist} dropped to 50\\% verdict accuracy (misclassifying SVB 14~days pre-collapse as \\texttt{MODERATE\\_RISK}, 0.607 Q, 85\\% numeric grounding) and burned 2.43M tokens on SMCI, while \\texttt{fam\\_diligence\\_generic} achieved the lowest mean token usage overall (\\textbf{1.50M tok}, 28\\% fewer tokens than \\texttt{single\\_agent} on 431k-token WeWork at tied 0.996 Q).
  \\item \\textbf{Zero False Alarms + Closed-Loop Principle~\\#3 Verification:} All four arms classified healthy Costco as \\texttt{LOW\\_DISTRESS\\_RISK} (0\\% cry-wolf rate).${v2Note}${inklingNote}
\\end{enumerate}
\\end{keybox}`;
}

function buildCompleteRunLedgerTable(summary: SummaryFile): string {
  const lines = summary.runs.map((r) => {
    const best = [...r.arms].sort(
      (a, b) =>
        b.pass_at_1 - a.pass_at_1 ||
        b.primary_score - a.primary_score ||
        a.mean_usd - b.mean_usd ||
        a.mean_tokens - b.mean_tokens,
    )[0];
    return `\\texttt{${esc(r.run_id)}} & ${esc(r.domain)} & \\texttt{${esc(r.model_short)}} & ${r.total_trials} & ${usd(r.total_usd)} & \\texttt{${esc(best?.arm_id ?? '---')}} (${pct(best?.pass_at_1)}) \\\\`;
  });
  return `{\\tiny\\setlength{\\tabcolsep}{3pt}
\\begin{longtable}{@{}>{\\raggedright\\arraybackslash}p{1.75in} p{0.82in} p{1.28in} r r >{\\raggedright\\arraybackslash}p{1.75in}@{}}
\\caption{Complete Append-Only Experiment Ledger (${summary.total_runs} Runs, ${summary.total_trials} Total Trials, \\$${summary.total_usd.toFixed(2)} Spent).}\\label{tab:full-ledger}\\\\
\\toprule
\\textbf{Run ID} & \\textbf{Domain} & \\textbf{Model} & \\textbf{Trials} & \\textbf{USD} & \\textbf{Top Arm (\\texttt{pass@1})} \\\\
\\midrule
\\endfirsthead
\\multicolumn{6}{c}{\\tablename\\ \\thetable\\ --- \\textit{Continued from previous page}} \\\\
\\toprule
\\textbf{Run ID} & \\textbf{Domain} & \\textbf{Model} & \\textbf{Trials} & \\textbf{USD} & \\textbf{Top Arm (\\texttt{pass@1})} \\\\
\\midrule
\\endhead
\\midrule
\\multicolumn{6}{r}{\\textit{Continued on next page}} \\\\
\\endfoot
\\bottomrule
\\endlastfoot
${lines.join('\n')}
\\midrule
\\textbf{Grand Total} & \\textbf{${summary.total_runs} Runs} & \\textbf{${summary.models_tested.length} Models} & \\textbf{${summary.total_trials}} & \\textbf{\\$${summary.total_usd.toFixed(2)}} & \\textbf{Auto-synced from \\texttt{ledger.jsonl}} \\\\
\\end{longtable}}`;
}

function main() {
  const qPath = join(RESEARCH_DIR, 'questions.json');
  const sPath = join(RESEARCH_DIR, 'summary.json');
  if (!existsSync(qPath) || !existsSync(sPath)) {
    throw new Error('Run `npm --prefix eval-harness run ledger` first.');
  }
  const qData = JSON.parse(readFileSync(qPath, 'utf8')) as {
    budget_authorized_usd: number;
    questions: ResearchQuestion[];
  };
  const summary = JSON.parse(readFileSync(sPath, 'utf8')) as SummaryFile;

  const rqRows = qData.questions
    .map(
      (q) =>
        `\\textbf{${esc(q.id)}} & \\textbf{${esc(q.short_title)}} & ${statusBadge(q.status)} & ${esc(q.verdict_summary)} \\\\`,
    )
    .join('\n\\midrule\n');

  const codingChart = buildBeforeAfterChart(summary.model_ladder, 'coding', '(a) Hard Coding (Diag-4)');
  const surveyChart = buildBeforeAfterChart(summary.model_ladder, 'survey', '(b) Multi-Wave Survey');
  const archChart = buildBeforeAfterChart(summary.model_ladder, 'architect', '(c) Grounded Architecture');
  const paretoChart = buildParetoPlot(summary.model_ladder);
  const skippedChart = buildSkippedActionsFigure(summary);
  const ladderTable = buildLadderTable(summary.model_ladder);
  const ceilingSection = buildCeilingSection(summary.ceiling);
  const agyDeepSection = buildAgyDeepSection(summary);
  const contextCliffSection = buildContextCliffSection(summary.context_cliff ?? []);
  const localStrixSection = buildLocalStrixHaloSection(summary);
  const secDiligenceSection = buildSecDiligenceSection(summary);
  const ledgerTable = buildCompleteRunLedgerTable(summary);

  const tex = `\\documentclass[10pt,letterpaper]{article}

\\usepackage[margin=0.75in]{geometry}
\\usepackage{amsmath,amssymb}
\\usepackage{array}
\\usepackage{booktabs}
\\usepackage{longtable}
\\usepackage{tabularx}
\\usepackage{multirow}
\\usepackage{xcolor}
\\usepackage{hyperref}
\\usepackage{microtype}
\\usepackage{graphicx}
\\usepackage{pgfplots}
\\pgfplotsset{compat=1.18}
\\usepackage{tikz}
\\usetikzlibrary{arrows.meta,positioning}
\\usepackage{tcolorbox}
\\tcbuselibrary{breakable}
\\usepackage{enumitem}
\\usepackage{placeins}
\\usepackage{titlesec}
\\usepackage{fancyhdr}

\\definecolor{navy}{HTML}{1B365D}
\\definecolor{teal}{HTML}{0E7C7B}
\\definecolor{amber}{HTML}{D97706}
\\definecolor{crimson}{HTML}{B91C1C}
\\definecolor{slate}{HTML}{475569}
\\definecolor{lightgray}{HTML}{F8FAFC}
\\definecolor{tintteal}{HTML}{F0FDFA}
\\definecolor{bordergray}{HTML}{CBD5E1}

\\hypersetup{
  colorlinks=true,
  linkcolor=navy,
  urlcolor=teal,
  pdftitle={Alinery Playbooks — Living Research Monograph},
  pdfauthor={Alinery Evaluation Framework}
}

\\titleformat{\\section}{\\large\\bfseries\\color{navy}}{\\thesection}{0.6em}{}[\\vspace{-0.15em}\\color{bordergray}\\titlerule]
\\titleformat{\\subsection}{\\normalsize\\bfseries\\color{navy!85!black}}{\\thesubsection}{0.5em}{}
\\setlist{nosep,leftmargin=1.4em}

\\pagestyle{fancy}
\\fancyhf{}
\\fancyhead[L]{\\small\\color{slate}\\textsc{Alinery Playbooks --- Living Research Monograph}}
\\fancyhead[R]{\\small\\color{slate}Auto-compiled from \\texttt{research/ledger.jsonl}}
\\fancyfoot[C]{\\small\\color{slate}\\thepage}
\\renewcommand{\\headrulewidth}{0.4pt}

\\newtcolorbox{keybox}[1]{
  breakable,
  colback=lightgray,
  colframe=navy,
  boxrule=0.8pt,
  arc=3pt,
  left=8pt,right=8pt,top=5pt,bottom=5pt,
  title={\\textbf{#1}},
  coltitle=white,
  colbacktitle=navy,
  fonttitle=\\small\\bfseries,
  fontupper=\\small
}

\\begin{document}

\\begin{center}
  {\\LARGE\\bfseries\\color{navy} Alinery Playbooks: Living Empirical Research Monograph}\\\\[0.45em]
  {\\normalsize\\color{slate} Multi-Model Capability Ladder, Skipped-Action Diagnostics, Closed-Loop Optimization,\\\\
  and the Bitter Lesson Ceiling-Quality Test}\\\\[0.35em]
  {\\small\\color{slate} Generated: ${esc(summary.generated_at.slice(0, 10))} \\quad$\\cdot$\\quad Runs: \\textbf{${summary.total_runs}} \\quad$\\cdot$\\quad Live Trials: \\textbf{${summary.total_trials}} \\quad$\\cdot$\\quad Models: \\textbf{${summary.models_tested.length}} \\quad$\\cdot$\\quad Spend: \\textbf{\\$${summary.total_usd.toFixed(2)} / \\$${qData.budget_authorized_usd.toFixed(0)}}}
\\end{center}

\\vspace{0.2em}

\\begin{keybox}{Living Research Tracker --- All Twelve Core Questions (\\texttt{RQ1--RQ12})}
This monograph is auto-generated directly from \\texttt{eval-harness/research/questions.json} and \\texttt{eval-harness/research/ledger.jsonl} via \\texttt{npm --prefix eval-harness run monograph}. Every run appends to the git-versioned ledger so no experiment, spend dollar, or hypothesis verdict is ever lost.
\\end{keybox}

{\\tiny\\setlength{\\tabcolsep}{2.5pt}\\renewcommand{\\arraystretch}{0.88}
\\begin{longtable}{@{}l >{\\raggedright\\arraybackslash}p{1.15in} l >{\\raggedright\\arraybackslash}p{4.35in}@{}}
\\caption{Master Research Question \\& Falsification Scorecard (Auto-Synced from \\texttt{research/questions.json}).}\\label{tab:rq-scorecard}\\\\
\\toprule
\\textbf{ID} & \\textbf{Research Question} & \\textbf{Status} & \\textbf{Current Empirical Verdict \\& Linked Evidence} \\\\
\\midrule
\\endfirsthead
\\multicolumn{4}{c}{\\tablename\\ \\thetable\\ --- \\textit{Continued from previous page}} \\\\
\\toprule
\\textbf{ID} & \\textbf{Research Question} & \\textbf{Status} & \\textbf{Current Empirical Verdict \\& Linked Evidence} \\\\
\\midrule
\\endhead
\\midrule
\\multicolumn{4}{r}{\\textit{Continued on next page}} \\\\
\\endfoot
\\bottomrule
\\endlastfoot
${rqRows}
\\end{longtable}}

\\FloatBarrier
\\section{Before/After Model Comparison \\& Cost-Quality Pareto Frontier (RQ1 \\& RQ4)}

Every model is evaluated head-to-head on identical isolated worktrees, tools, and synchronous budget caps: \\textbf{Arm~A} (\\texttt{single\\_agent}, no playbook), \\textbf{Arm~B} (\\texttt{freeform\\_subagents}), \\textbf{Arm~D} (\\texttt{prompt\\_matched} checklist compiled into prose without the FAM engine), and \\textbf{Arm~E} (\\texttt{fam\\_playbook}, full Finite Agent Machine engine).

\\begin{figure}[ht!]
\\centering
${codingChart}%
\\hfill%
${surveyChart}%
\\hfill%
${archChart}
\\caption{Before (Arm~A \\texttt{single\\_agent}) vs.\\ After (Best Arm~E FAM Playbook) strict \\texttt{pass@1} across all models tested on each domain's matched Diagnostic Core.}
\\label{fig:before-after}
\\end{figure}

\\begin{figure}[ht!]
\\centering
${paretoChart}
\\caption{Quality-vs-Cost Pareto Arrows across all tested models (averaged over shared Diagnostic Core domains). Each arrow tracks a model moving from Arm~A (no playbook) to its best FAM Playbook (Arm~E). Up-and-left dominates.}
\\label{fig:pareto}
\\end{figure}

${ladderTable}

\\FloatBarrier
\\section{Measuring Skipped Micro-Actions \\& Failure Modes}

To show \\emph{why} playbooks shift reliability, every deterministic outer grader logs fine-grained micro-action omission rates (skipped unread-citation disclosures, omitted Mermaid diagrams, skipped \\texttt{REQ-*} build briefs, missed Wave 2--3 citation hops, hallucinated paper IDs, and constraint violations).

\\begin{figure}[ht!]
\\centering
${skippedChart}
\\caption{Exact micro-actions skipped or hallucinated across all evaluated models (lower is better). Playbooks collapse omitted deliverables, missed citation waves, and hallucinations toward 0\\%.}
\\label{fig:skipped}
\\end{figure}

\\FloatBarrier
\\section{Model $\\times$ Playbook Affinity \\& Per-Model Tuning 2$\\times$2 Cross-Eval (RQ5)}

Phase~3 tested whether specializing playbooks per model beats balanced universal topologies, alongside two real engine-level model affinities discovered in trace inspection:
\\begin{itemize}[topsep=2pt, itemsep=2pt]
  \\item \\textbf{P0 Anthropic Parallel Tool-Call Race (GitHub Issue \\#461):} \\texttt{Claude-Sonnet-5.5} batches \\texttt{["bash", "alinery\\_phase\\_complete"]} concurrently in the same assistant turn, causing \\texttt{alinery\\_phase\\_complete} to accept before wildcard fan-out files (\\texttt{architecture-requests/*.md}) finish writing. Adding a per-session mutating-tool barrier in \\texttt{piDurableRunner.ts} lifted \\texttt{Claude-Sonnet-5.5} \\texttt{fam\\_dream\\_arch\\_opt} from \\textbf{66.7\\% / 0.768 ArchQ} to \\textbf{100.0\\% / 1.000 ArchQ} on 3/3 fresh runs (33\\% cheaper than Arm~D).
  \\item \\textbf{2$\\times$2 Survey Tuning Cross-Eval (\\texttt{heldout-6}, \\texttt{DeepSeek-V4.1-Flash} $\\times$ \\texttt{Qwen4-35B-A3B}):} Aggressive precision pruning (\\texttt{survey\\_deepseek\\_tuned}) hit \\textbf{100.0\\% precision} on both models but over-pruned Wave 2--3 recall (44.4\\% / 61.1\\%, yielding 41.7\\% / 58.3\\% \\texttt{pass@1}). Mandatory 3-wave citation chasing (\\texttt{survey\\_qwen\\_tuned}) lifted Wave 2--3 recall to 97.2\\% / 88.9\\% (50.0\\% / 66.7\\% \\texttt{pass@1}), beating precision-only on both models --- yet \\textbf{balanced universal \\texttt{survey\\_opt\\_joint} beat both single-axis specialists} (66.7\\% DeepSeek, 75.0\\% Qwen, 87.5\\% Inkling, 100.0\\% Gemini).
  \\item \\textbf{Lean Coding Tuning on \\texttt{Inkling-2-Mini} (\\texttt{heldout-6}):} Trace-derived 3-step \\texttt{coding\\_inkling\\_tuned} hit \\textbf{50.0\\% \\texttt{pass@1} / 50.0\\% \\texttt{pass\\textasciicircum2}} (solving \\texttt{kv-03}, \\texttt{kv-04}, and hardest \\texttt{tpl-04} 2/2) at \\textbf{\\$0.035/trial} (2.3$\\times$ cheaper than 6-step \\texttt{fam\\_dream\\_dev\\_opt}), though 6-step parallel codebase discovery still topped Inkling overall (58.3\\% \\texttt{pass@1}) by preventing template-engine stalls on \\texttt{tpl-02}.
\\end{itemize}

\\FloatBarrier
\\section{The Bitter Lesson \\& Ceiling Quality Beyond Mistake Reduction (RQ6)}

${ceilingSection}

\\vspace{0.3em}
\\noindent\\textbf{Nuanced Bitter Lesson Synthesis:} Across \\texttt{Claude-Opus-5.5}, \\texttt{Claude-Sonnet-5.5}, and \\texttt{Gemini-3.7-Flash} (20 architecture-to-code trials), Arm~E achieved \\textbf{10/10 (100\\%) Tier-1 reliability} vs.\\ 6/10 (60\\%) for Arm~A, and beat Arm~A on \\textbf{objective Downstream Implementation Transfer} (\\textbf{36.4\\% vs.\\ 21.2\\% F2P} across 33 hidden adversarial tests, and the \\textbf{only full hidden-suite solves: 2/10 vs.\\ 0/10} --- including \\texttt{Claude-Opus-5.5} \\texttt{a2c-01}: \\textbf{4/4 vs.\\ 0/4} when \\emph{both} scored 1.000 ArchQ, and \\texttt{Gemini-3.7-Flash} \\texttt{a2c-03}: \\textbf{3/3 vs.\\ 0/3}). Conversely, prose pairwise judges (\\texttt{DeepSeek-V4-Pro} / \\texttt{Qwen4-Max}) frequently preferred \\texttt{single\\_agent} because \\texttt{DreamArchitect-Opt}'s terminal \\texttt{architecture-survey.md} linked to separate \\texttt{build-briefs/brief.md} files rather than inlining the favored brief into one self-contained document --- motivating Design Principle~\\#9 below.

${agyDeepSection}

${contextCliffSection}

${localStrixSection}

${secDiligenceSection}

\\FloatBarrier
\\section{Eleven Empirical Principles of Good Playbook Design}

\\begin{enumerate}[topsep=1.5pt, itemsep=0.8pt]
  \\item \\textbf{Optimize Critical-Path Hop Depth First:} Keep serial depth to 3--6 stages; fusing serial prose hops delivered the largest quality gains and 2--5$\\times$ lower cost.
  \\item \\textbf{Spend Context Isolation on Verification \\& Parallel Fan-Out:} Fresh contexts pay off most on \\texttt{author $\\neq$ verifier} separation and parallel \\texttt{[each]} per-item audits/reads.
  \\item \\textbf{Give Every Loop and Fan-Out an Explicit Early-Exit Branch:} Adding \\texttt{finish-empty} and bounded repair caps (\\texttt{round < 3}) eliminated silent budget exhaustion.
  \\item \\textbf{Pass Machine-Shaped Contracts Between Steps:} Numbered requirements (\\texttt{REQ-*}), constraints (\\texttt{CON-*}), change orders (\\texttt{S-*}), and executable test commands beat long narrative handoffs.
  \\item \\textbf{Bound Fan-Out Cardinality \\& Prune Dead Branches:} Cap wave expansion and gate offline/unavailable lanes to prevent 2--3M token waste.
  \\item \\textbf{Never Deploy HITL Playbooks Unmodified for Zero-HITL:} Compress conversational rituals 5--10$\\times$ into autonomous contracts with deterministic defaults.
  \\item \\textbf{Pin \\texttt{\\{\\{WORKTREE\\}\\}} Explicitly in Every Coding Step:} Eliminated 42\\% worktree-drift failures on multi-module audits (58.3\\% $\\to$ 100.0\\% \\texttt{pass\\textasciicircum2}).
  \\item \\textbf{Write Explicit Step-Completion Contracts for Smaller Models:} Ending each prompt with an explicit \`\`write X, then call \\texttt{alinery\\_phase\\_complete}'' contract lifted weak-model first-try acceptance from 69.4\\% to 100.0\\%.
  \\item \\textbf{Inline the Favored Handoff Into the Terminal Artifact:} Never make the final synthesis file merely link out to earlier step artifacts; inlining the chosen build brief/summary prevents fragmented handoffs for both humans and downstream agents.
  \\item \\textbf{Pin \\texttt{ticket.md} Directly Into Terminal Synthesis (No Telephone-Game Schema Loss):} Always bind the original user ticket into the final synthesis/exit step; omitting it caused 0\\% JSON compliance on Deep Track~C, while pinning it restored \\texttt{Neon} \\texttt{agy\\_fam} from 0.000 $\\to$ 1.000 / 0.979.
  \\item \\textbf{Use Wave-Asymmetric Filtering \\& Programmatic Output Audits in Minimal Loops:} Filter noisy Wave-1 search seeds tightly while transitively preserving all cited Wave 2--3 references, and verify final deliverables with programmatic shell checks (e.g., \\texttt{grep -oE 'P[0-9]\\{3\\}'} zero-leakage audits). This single pattern turned a minimal 2-step FAM into a 100\\% held-out winner across both \\texttt{Qwen4-35B} and zero-shot \\texttt{Inkling-2-Mini}.
\\end{enumerate}

\\vspace{0.12em}
\\begin{keybox}{Design Note --- Structural Finish Conditions \\& Guaranteed Test-Time Compute Allocation}
\\footnotesize
A central behavioral difference observed across all ${summary.total_trials.toLocaleString()} trials is \\textbf{how finish conditions govern test-time compute}. Naive agents (Arm~A), free-form subagents (Arm~B), prose checklists (Arm~D), and ad-hoc \\texttt{/swarm} coordinators (Arm~C) all terminate via \\textbf{subjective LLM self-stopping}: the model can exit whenever it \\emph{feels} done, even with 70--95\\% of its budget unspent. Empirically, this produces systematic \\emph{under-spending and premature stopping}:
\\begin{itemize}[topsep=2pt, itemsep=1.5pt]
  \\item On \\texttt{v1-architect}, \\texttt{Claude-Sonnet-5.5} Arm~A stopped early at \\$0.16 (25\\% \\texttt{pass@1}, skipping unread disclosures, diagrams, and \\texttt{REQ-*} briefs), and \\texttt{Gemini-3.7-Flash} Arm~A stopped at \\$0.10 (0\\% \\texttt{pass@1}). On Phase~2 \\texttt{v2-architect-to-code}, \\texttt{Opus-5.5} Arm~A stopped at \\$0.46 (0/4 downstream F2P on \\texttt{a2c-01}).
  \\item On \\texttt{v1-survey}, \\texttt{Gemini-4-Neon} \\texttt{agy\\_single} stopped at 38k tokens (75\\%, 64\\% prec) and \\texttt{agy\\_swarm} at 78k coord tokens (0\\%, 27\\% prec); on Deep Track~C (\\texttt{deep-ca-02}), \\texttt{Neon} \\texttt{agy\\_swarm} exited at 36k tokens / 67s with a 105-byte stub (0.000). On \\texttt{gpt-oss-120b}, Arm~A/D exited early with empty JSON across all scales.
\\end{itemize}
By contrast, an Alinery FAM enforces \\textbf{structural finish conditions}: execution cannot conclude until every step, \\texttt{[each]} fan-out member, and verifier gate publishes an engine-accepted artifact. Consequently, \\textbf{Alinery automatically commits test-time compute to do a thorough job} (\\texttt{Sonnet-5.5} arch: \\$1.73 $\\to$ 100\\%, \\texttt{Opus-5.5} \\texttt{a2c-01}: \\$3.61 $\\to$ 4/4 F2P, \\texttt{Neon} survey: 249k tok $\\to$ 100\\% / 100\\% prec, \\texttt{gpt-oss-120b}: 90/90 verdicts) rather than relying on the model's willpower to keep working. \\emph{Trade-off (noted neutrally):} this same compute floor imposes a 4--6$\\times$ token overhead on tasks that already fit cleanly inside a frontier model's single pass, whereas past a model's context cliff (\\texttt{Gemma-4-31B} S2/S3) sharded FAM's linear $O(N)$ spend flips to \\textbf{3.2--10.4$\\times$ cheaper} than single-agent's $O(N^2)$ loop.
\\end{keybox}

\\newpage
\\section{Complete Append-Only Experiment Ledger}

${ledgerTable}

\\end{document}
`;

  const texPath = join(REPORT_DIR, 'alinery-research-monograph.tex');
  const pdfPath = join(REPORT_DIR, 'alinery-research-monograph.pdf');
  writeFileSync(texPath, tex, 'utf8');
  console.log(`[monograph] Wrote ${texPath}`);

  const env = { ...process.env, PATH: `${process.env.HOME}/.local/bin:${process.env.PATH ?? ''}` };
  execFileSync('tectonic', ['--chatter=minimal', texPath], { stdio: 'inherit', env });
  console.log(`[monograph] Compiled ${pdfPath}`);
}

main();
