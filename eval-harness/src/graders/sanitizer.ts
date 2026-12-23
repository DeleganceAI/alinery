import { randomBytes } from 'node:crypto';
import type { CanonicalCodingSubmission } from '../types.ts';

const STRIP_PATTERNS: [RegExp, string][] = [
  // Depth-numbered Alinery artifact prefixes (e.g. `4-square-2.md` or `3-read-1/assessment.md`)
  [/\b\d+-[a-z0-9-]+-\d+\//g, ''],
  // Occurrence IDs (`e12/foo.md`, `seed/ticket.md`)
  [/\b(?:e\d+|seed)\/[a-zA-Z0-9._/-]+/g, '[artifact]'],
  // Alinery tool & assignment boilerplate
  [/\balinery_phase_complete\b/g, '[completion]'],
  [/\balinery_ask_user\b/g, '[question]'],
  [/xd:\/\/[a-zA-Z0-9._/-]+/g, '[uri]'],
  [/^##\s*Engine assignment[\s\S]*?(?=^##\s|\Z)/gm, ''],
  [/\bExecution\s+e\d+\s+of\s+step\s+[a-z0-9-]+\b/gi, '[step]'],
  // Session UUIDs & swarm mentions
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[id]'],
  [/(^|\s)@(?:coordinator|[a-z][a-z0-9_-]{1,23})\b/g, '$1[agent]'],
  // ISO timestamps
  [/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\b/g, '[timestamp]'],
];

/**
 * Uniform blinding sanitizer applied identically to deliverables from every arm (A–E)
 * so outer graders cannot identify which orchestration system produced a submission.
 */
export function sanitizeDeliverableMarkdown(raw: string): string {
  // Strip optional TOML +++ or YAML --- frontmatter
  let text = raw.replace(/^(?:\+\+\+|---)\r?\n[\s\S]*?\r?\n(?:\+\+\+|---)\r?\n/, '');
  for (const [pattern, replacement] of STRIP_PATTERNS) {
    text = text.replace(pattern, replacement);
  }
  return text.replace(/\n{3,}/g, '\n\n').trim() + (text.trim() ? '\n' : '');
}

/** Generate an opaque randomized submission ID (`sub_<16 hex chars>`) for blind grading. */
export function mintSubmissionId(): string {
  return `sub_${randomBytes(8).toString('hex')}`;
}

export function createCanonicalCodingSubmission(input: {
  patchDiff: string;
  deliverableMd: string;
  untrackedFiles: string[];
  modifiedFiles: string[];
  submissionId?: string;
}): CanonicalCodingSubmission {
  return {
    submission_id: input.submissionId ?? mintSubmissionId(),
    patch_diff: input.patchDiff,
    deliverable_md: sanitizeDeliverableMarkdown(input.deliverableMd),
    untracked_files: [...input.untrackedFiles].sort(),
    modified_files: [...input.modifiedFiles].sort(),
  };
}

/**
 * Simple deterministic blinding-leak check verifying that no forbidden orchestration tokens
 * survived sanitization in a deliverable.
 */
export function findBlindingLeaks(text: string): string[] {
  const checks: [string, RegExp][] = [
    ['alinery_phase_complete', /\balinery_phase_complete\b/],
    ['alinery_ask_user', /\balinery_ask_user\b/],
    ['xd_uri', /xd:\/\//],
    ['engine_assignment', /##\s*Engine assignment/i],
    ['execution_step_banner', /\bExecution\s+e\d+\s+of\s+step\b/i],
    ['depth_prefix', /\b\d+-[a-z0-9-]+-\d+\//],
    ['swarm_coordinator', /@coordinator\b/],
  ];
  const leaks: string[] = [];
  for (const [name, re] of checks) {
    if (re.test(text)) leaks.push(name);
  }
  return leaks;
}
