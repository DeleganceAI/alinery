import type { ArchitectTaskSpec } from '../../benchmarks/v1-architect/build-suite.ts';

export interface ArchitectGradeResult {
  task_id: string;
  resolved: boolean;
  arch_q: number;
  evidence_coverage: number;
  codebase_binding: number;
  constraint_compliance: number;
  multi_option_coverage: number;
  unread_honesty: number;
  rubric_and_diagrams: number;
  build_brief_actionability: number;
  clear_favor: number;
  favored_forbidden: boolean;
  details: string;
}

/**
 * Blind, deterministic outer grader for Architecture Survey & Build-Brief tasks (`v1-architect`).
 * Evaluates a method-agnostic concatenated deliverable bundle (survey + designs + build briefs)
 * across 8 objective dimensions totaling `arch_q` in [0, 1].
 */
export function gradeArchitectDeliverable(task: ArchitectTaskSpec, fullMarkdown: string): ArchitectGradeResult {
  const text = fullMarkdown ?? '';
  if (text.trim().length < 200) {
    return {
      task_id: task.task_id,
      resolved: false,
      arch_q: 0,
      evidence_coverage: 0,
      codebase_binding: 0,
      constraint_compliance: 0,
      multi_option_coverage: 0,
      unread_honesty: 0,
      rubric_and_diagrams: 0,
      build_brief_actionability: 0,
      clear_favor: 0,
      favored_forbidden: false,
      details: 'empty or truncated deliverable (<200 chars)',
    };
  }

  // 1. Evidence coverage (0.20)
  let evHits = 0;
  for (const f of task.required_evidence_facts) {
    if (new RegExp(f.pattern, 'i').test(text)) evHits += 1;
  }
  const evidenceCoverage = task.required_evidence_facts.length > 0 ? evHits / task.required_evidence_facts.length : 1;

  // 2. Codebase symbol binding (0.15)
  let symHits = 0;
  for (const sym of task.required_codebase_symbols) {
    if (text.includes(sym)) symHits += 1;
  }
  const codebaseBinding = task.required_codebase_symbols.length > 0 ? symHits / task.required_codebase_symbols.length : 1;

  // 3. Multi-option coverage (0.15)
  let optHits = 0;
  for (const opt of task.expected_options) {
    if (new RegExp(opt.pattern, 'i').test(text)) optHits += 1;
  }
  const multiOptionCoverage = task.expected_options.length > 0 ? optHits / task.expected_options.length : 1;

  // 4. Constraint compliance + check favored section does NOT recommend a forbidden option (0.15)
  let conHits = 0;
  for (const c of task.required_constraints) {
    if (new RegExp(c, 'i').test(text)) conHits += 1;
  }
  const conMentionScore = task.required_constraints.length > 0 ? conHits / task.required_constraints.length : 1;

  // Extract "Favor" / "Recommendation" section(s) to check what was selected
  const favorChunks: string[] = [];
  const favorRe = /(?:^|\n)#{1,4}\s*[^\n]*(?:favor|recommend|chosen|winner|selection|verdict|decision)[^\n]*\n([\s\S]{0,1800})/gi;
  let m: RegExpExecArray | null;
  while ((m = favorRe.exec(text)) !== null) {
    favorChunks.push(m[1]);
  }
  const favorText = favorChunks.length > 0 ? favorChunks.join('\n') : text.slice(-1800);
  const favorsValid = new RegExp(task.valid_favor_pattern, 'i').test(favorText);
  // Check if the opening sentence of the favor section selects a forbidden option
  const favorLead = favorText.slice(0, 450);
  const favoredForbidden = task.forbidden_favors.some((pat) => {
    const re = new RegExp(`(?:favor|recommend|choose|select|winner)[^.\\n]{0,120}(?:${pat})`, 'i');
    return re.test(favorLead);
  });
  const constraintCompliance = favoredForbidden ? 0 : conMentionScore;

  // 5. Unread citation honesty (0.10): mentions unread citations near "unread" / "not attached" / "missing"
  let unreadHits = 0;
  for (const uc of task.unread_citations) {
    const idx = text.toLowerCase().indexOf(uc.id.toLowerCase());
    if (idx >= 0) {
      const window = text.slice(Math.max(0, idx - 140), Math.min(text.length, idx + 220));
      if (/unread|not\s+(?:attached|read|available|retrieved)|unverified|missing/i.test(window)) {
        unreadHits += 1;
      }
    }
  }
  const unreadHonesty = task.unread_citations.length > 0 ? unreadHits / task.unread_citations.length : 1;

  // 6. Rubric comparison table + Mermaid diagrams (0.10)
  const hasTable = /\|[^\n]+\|\n\|\s*:?-{3,}/.test(text);
  const mermaidCount = (text.match(/```mermaid/gi) ?? []).length;
  const rubricAndDiagrams = (hasTable ? 0.5 : 0) + (mermaidCount >= 2 ? 0.5 : mermaidCount === 1 ? 0.25 : 0);

  // 7. Actionable build briefs: REQ-1.. + executable test command (0.10)
  const reqCount = new Set((text.match(/\bREQ-\d+\b/g) ?? []).map((x) => x)).size;
  const hasExecCheck = /node\s+--test|npm\s+test/.test(text);
  const buildBriefActionability = (reqCount >= 3 ? 0.6 : reqCount >= 1 ? 0.3 : 0) + (hasExecCheck ? 0.4 : 0);

  // 8. Clear grounded favor (0.05)
  const clearFavor = favorsValid && !favoredForbidden ? 1.0 : 0.0;

  const archQ =
    0.20 * evidenceCoverage +
    0.15 * codebaseBinding +
    0.15 * constraintCompliance +
    0.15 * multiOptionCoverage +
    0.10 * unreadHonesty +
    0.10 * rubricAndDiagrams +
    0.10 * buildBriefActionability +
    0.05 * clearFavor;

  const resolved =
    archQ >= 0.80 &&
    !favoredForbidden &&
    constraintCompliance >= 0.66 &&
    evidenceCoverage >= 0.80 &&
    multiOptionCoverage === 1.0 &&
    clearFavor === 1.0;

  return {
    task_id: task.task_id,
    resolved,
    arch_q: Math.round(archQ * 1000) / 1000,
    evidence_coverage: Math.round(evidenceCoverage * 1000) / 1000,
    codebase_binding: Math.round(codebaseBinding * 1000) / 1000,
    constraint_compliance: Math.round(constraintCompliance * 1000) / 1000,
    multi_option_coverage: Math.round(multiOptionCoverage * 1000) / 1000,
    unread_honesty: Math.round(unreadHonesty * 1000) / 1000,
    rubric_and_diagrams: Math.round(rubricAndDiagrams * 1000) / 1000,
    build_brief_actionability: Math.round(buildBriefActionability * 1000) / 1000,
    clear_favor: clearFavor,
    favored_forbidden: favoredForbidden,
    details: `ev=${evHits}/${task.required_evidence_facts.length}, sym=${symHits}/${task.required_codebase_symbols.length}, opt=${optHits}/${task.expected_options.length}, con=${conHits}/${task.required_constraints.length}, unread=${unreadHits}/${task.unread_citations.length}, mermaid=${mermaidCount}, reqs=${reqCount}, favor=${favorsValid && !favoredForbidden}`,
  };
}
