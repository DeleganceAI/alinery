import { createHash } from 'node:crypto';
import {
  type DocDiagnostic,
  type PlaybookDocument,
  parsePlaybookDocument,
  renderPlaybookMd,
  toPlaybook,
} from '../../playbook-engine/src/playbook-md.ts';
import { type Diagnostic, type Playbook, loopInputWarnings, validatePlaybook } from '../../playbook-engine/src/playbook.ts';
import { type Finding, type TraceReport, explore } from '../../playbook-engine/src/trace.ts';

export interface PreflightOptions {
  seeds?: string[];
  maxExecutions?: number;
  maxStates?: number;
  members?: number[];
  requireAutoAdvance?: boolean;
  maxSteps?: number;
  maxPromptTokensPerStep?: number;
  maxTotalPromptTokens?: number;
  baselineTotalPromptTokens?: number;
  maxTotalPromptRatio?: number;
  forbiddenTokens?: string[];
  allowlistTokens?: string[];
  minCompleteTo?: number;
}

export interface PreflightIssue {
  gate: 'parse' | 'roundtrip' | 'loop_inputs' | 'trace' | 'zero_hitl' | 'leakage' | 'complexity';
  severity: 'error' | 'warning';
  code: string;
  message: string;
  step?: string;
}

export interface PreflightReport {
  ok: boolean;
  sha256: string;
  document: PlaybookDocument | null;
  playbook: Playbook | null;
  docDiagnostics: DocDiagnostic[];
  engineDiagnostics: Diagnostic[];
  loopWarnings: Diagnostic[];
  traceReport: TraceReport | null;
  blockingFindings: Finding[];
  estimatedPromptTokens: {
    total: number;
    byStep: Record<string, number>;
  };
  issues: PreflightIssue[];
}

const DEFAULT_ALLOWLIST = new Set([
  'git',
  'diff',
  'test',
  'tests',
  'regression',
  'ticket',
  'artifact',
  'artifacts',
  'worktree',
  'playbook',
  'review',
  'verify',
  'verification',
  'patch',
  'commit',
  'branch',
  'markdown',
  'json',
  'toml',
]);

/** Fast, deterministic token estimate (~4 chars/token) for complexity gating and parsimony scoring. */
export function estimateTokens(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.ceil(trimmed.length / 4);
}

/** Escape regex metacharacters for exact boundary matching of blocklisted benchmark identifiers. */
function escapeRegex(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Tier 0 Static Pre-Flight Gate (0 LLM tokens).
 * Checks:
 *  1. Canonical parse (`parsePlaybookDocument`), engine validation (`validatePlaybook`), and `renderPlaybookMd` round-trip.
 *  2. Zero `loopInputWarnings` (matching `playbook-engine/test/loop-inputs.test.ts`).
 *  3. Bounded model-checking via `trace.ts` `explore()` (rejecting `stale`, `stuck`, `ambiguity`, `never-runs`).
 *  4. Optional zero-HITL `auto_advance_default` enforcement.
 *  5. Leakage linter (rejecting Train/Dev benchmark identifiers) and complexity caps.
 */
export function runPreflight(source: string, opts: PreflightOptions = {}): PreflightReport {
  const sha256 = createHash('sha256').update(source).digest('hex');
  const issues: PreflightIssue[] = [];
  const parsed = parsePlaybookDocument(source);

  if (!parsed.document) {
    for (const d of parsed.diagnostics) {
      issues.push({
        gate: 'parse',
        severity: 'error',
        code: d.code,
        message: d.line ? `line ${d.line}: ${d.message}` : d.message,
      });
    }
    return {
      ok: false,
      sha256,
      document: null,
      playbook: null,
      docDiagnostics: parsed.diagnostics,
      engineDiagnostics: [],
      loopWarnings: [],
      traceReport: null,
      blockingFindings: [],
      estimatedPromptTokens: { total: 0, byStep: {} },
      issues,
    };
  }

  const doc = parsed.document;
  const playbook = toPlaybook(doc);
  const engineDiagnostics = validatePlaybook(playbook);
  for (const d of engineDiagnostics) {
    issues.push({
      gate: 'parse',
      severity: 'error',
      code: d.code,
      message: d.message,
      step: d.step,
    });
  }

  // Canonical round-trip check
  const rendered = renderPlaybookMd(doc);
  const reparsed = parsePlaybookDocument(rendered);
  if (!reparsed.document) {
    issues.push({
      gate: 'roundtrip',
      severity: 'error',
      code: 'render_roundtrip_failed',
      message: `renderPlaybookMd produced an invalid document: ${reparsed.diagnostics.map((d) => d.message).join('; ')}`,
    });
  }

  // Loop input freshness warnings
  const loopWarnings = loopInputWarnings(playbook);
  for (const w of loopWarnings) {
    issues.push({
      gate: 'loop_inputs',
      severity: 'error',
      code: w.code,
      message: w.message,
      step: w.step,
    });
  }

  // Bounded rollout search via trace.ts
  const maxExecutions = opts.maxExecutions ?? 24;
  const maxStates = opts.maxStates ?? 20_000;
  const traceReport = explore(playbook, {
    seeds: opts.seeds ?? ['ticket.md'],
    maxExecutions,
    maxStates,
    members: opts.members ?? [0, 1, 2],
  });

  const blockingKinds = new Set(['stale', 'stuck', 'ambiguity', 'never-runs']);
  const blockingFindings = traceReport.findings.filter((f) => blockingKinds.has(f.kind));
  for (const f of blockingFindings) {
    issues.push({
      gate: 'trace',
      severity: 'error',
      code: `trace_${f.kind}`,
      step: f.step,
      message: `${f.kind} at step "${f.step}": ${f.detail}${f.example ? ` (${f.example})` : ''}`,
    });
  }

  const minCompleteTo = opts.minCompleteTo ?? 8;
  if (traceReport.truncated && traceReport.completeTo < minCompleteTo) {
    issues.push({
      gate: 'trace',
      severity: 'warning',
      code: 'trace_truncated_early',
      message: `trace exploration truncated at completeTo=${traceReport.completeTo} (< ${minCompleteTo}) after ${traceReport.states} states`,
    });
  }

  // Zero-HITL check (when enabled, e.g. for optimized candidate playbooks)
  if (opts.requireAutoAdvance) {
    for (const s of doc.step) {
      if (!s.auto_advance_default) {
        issues.push({
          gate: 'zero_hitl',
          severity: 'error',
          code: 'manual_step_default',
          step: s.key,
          message: `step "${s.key}" has auto_advance_default = false in zero-HITL candidate`,
        });
      }
    }
  }

  // Complexity caps
  const byStep: Record<string, number> = {};
  let totalTokens = estimateTokens(doc.preamble);
  for (const s of doc.step) {
    const t = estimateTokens(s.prompt);
    byStep[s.key] = t;
    totalTokens += t;
    if (opts.maxPromptTokensPerStep !== undefined && t > opts.maxPromptTokensPerStep) {
      issues.push({
        gate: 'complexity',
        severity: 'error',
        code: 'step_prompt_too_long',
        step: s.key,
        message: `step "${s.key}" prompt is ~${t} tokens (cap: ${opts.maxPromptTokensPerStep})`,
      });
    }
  }

  if (opts.maxSteps !== undefined && doc.step.length > opts.maxSteps) {
    issues.push({
      gate: 'complexity',
      severity: 'error',
      code: 'too_many_steps',
      message: `playbook has ${doc.step.length} steps (cap: ${opts.maxSteps})`,
    });
  }

  const ratioCap =
    opts.baselineTotalPromptTokens !== undefined && opts.maxTotalPromptRatio !== undefined
      ? Math.ceil(opts.baselineTotalPromptTokens * opts.maxTotalPromptRatio)
      : undefined;
  const effectiveTotalCap =
    opts.maxTotalPromptTokens !== undefined && ratioCap !== undefined
      ? Math.min(opts.maxTotalPromptTokens, ratioCap)
      : (opts.maxTotalPromptTokens ?? ratioCap);

  if (effectiveTotalCap !== undefined && totalTokens > effectiveTotalCap) {
    issues.push({
      gate: 'complexity',
      severity: 'error',
      code: 'total_prompt_too_long',
      message: `total prompt size is ~${totalTokens} tokens (cap: ${effectiveTotalCap})`,
    });
  }

  // Benchmark leakage linter
  if (opts.forbiddenTokens && opts.forbiddenTokens.length > 0) {
    const allow = new Set([...DEFAULT_ALLOWLIST, ...(opts.allowlistTokens ?? []).map((x) => x.toLowerCase())]);
    const corpus = [doc.title, doc.description, doc.preamble, ...doc.step.map((s) => s.prompt)].join('\n');
    for (const raw of opts.forbiddenTokens) {
      const token = raw.trim();
      if (token.length < 3 || allow.has(token.toLowerCase())) continue;
      const pattern = new RegExp(`(?<![A-Za-z0-9_])${escapeRegex(token)}(?![A-Za-z0-9_])`, 'i');
      if (pattern.test(corpus)) {
        issues.push({
          gate: 'leakage',
          severity: 'error',
          code: 'benchmark_identifier_leak',
          message: `playbook references forbidden benchmark identifier "${token}"`,
        });
      }
    }
  }

  const ok = issues.every((i) => i.severity !== 'error');
  return {
    ok,
    sha256,
    document: doc,
    playbook,
    docDiagnostics: [],
    engineDiagnostics,
    loopWarnings,
    traceReport,
    blockingFindings,
    estimatedPromptTokens: { total: totalTokens, byStep },
    issues,
  };
}
