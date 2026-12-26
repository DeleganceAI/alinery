import { createHash } from 'node:crypto';
import { parsePlaybookDocument, toPlaybook } from '../../playbook-engine/src/playbook-md.ts';
import { matches } from '../../playbook-engine/src/playbook.ts';
import { ZERO_HITL_DIRECTIVE } from './controller.ts';

export interface AblationCompileContext {
  taskName: string;
  taskSlug: string;
  worktree: string;
  artifactsDir: string;
  ticketFile: string;
  maxConcurrency: number;
  promptExtra?: string;
}

export interface CompiledAblationPrompt {
  playbookKey: string;
  playbookSha256: string;
  prompt: string;
  promptSha256: string;
  stepCount: number;
  edgeCount: number;
}

const COMPLETION_REPLACEMENT =
  'write your assigned output files and report completion with their exact paths to the coordinator';

/**
 * Mechanical, 100% deterministic compiler from a v2 `playbook.md` to Arm D's
 * Prompt-Matched Coordinator Ablation prompt.
 *
 * Guarantees zero cherry-picking between Arm D (coordinator following checklist)
 * and Arm E (Alinery FAM engine enforcing the same playbook):
 *  1. Fixed generic coordinator header with identical concurrency cap & Zero-HITL directive.
 *  2. Mechanically serialized step/input/output/edge table via `matches()`.
 *  3. Verbatim preamble & step prompts, substituting only task-invariant `PROMPT_TOKENS`
 *     and mapping `alinery_phase_complete` wording to coordinator handoff wording.
 */
export function compilePlaybookToAblationPrompt(
  playbookSource: string,
  ctx: AblationCompileContext,
): CompiledAblationPrompt {
  const parsed = parsePlaybookDocument(playbookSource);
  if (!parsed.document) {
    throw new Error(
      `Cannot compile invalid playbook for Arm D: ${parsed.diagnostics.map((d) => d.message).join('; ')}`,
    );
  }

  const doc = parsed.document;
  const pb = toPlaybook(doc);
  const playbookSha256 = createHash('sha256').update(playbookSource).digest('hex');

  // Derive mechanical producer -> consumer edges using playbook.ts matches()
  const edges: { from: string; output: string; to: string; input: string; mode: string }[] = [];
  for (const producer of pb.steps) {
    for (const out of producer.outputs) {
      for (const consumer of pb.steps) {
        for (const inp of consumer.inputs) {
          if (matches(inp.path, out.path) || matches(out.path, inp.path)) {
            edges.push({
              from: producer.key,
              output: out.path,
              to: consumer.key,
              input: inp.path,
              mode: inp.mode,
            });
          }
        }
      }
    }
  }

  const combinedExtra = [ZERO_HITL_DIRECTIVE, ctx.promptExtra ?? ''].filter(Boolean).join('\n\n');
  const invariantTokens: Record<string, string> = {
    TASK_NAME: ctx.taskName,
    TASK_SLUG: ctx.taskSlug,
    WORKTREE: ctx.worktree,
    PLAYBOOK_KEY: doc.key,
    TICKET_FILE: ctx.ticketFile,
    PROMPT_EXTRA: combinedExtra,
    ARTIFACTS_DIR: ctx.artifactsDir,
  };

  const replaceInvariantTokens = (text: string): string => {
    let out = text.replace(/(?<!\\)\{\{(\w+)\}\}/g, (match, name: string) => {
      return Object.prototype.hasOwnProperty.call(invariantTokens, name) ? invariantTokens[name] : match;
    });
    // Single mechanical replacement mapping engine completion calls to coordinator completion reporting
    out = out.replace(/\balinery_phase_complete\b/g, COMPLETION_REPLACEMENT);
    out = out.replace(/request the supplied completion operation/gi, COMPLETION_REPLACEMENT);
    return out;
  };

  const headerLines = [
    '# Coordinator Process Instructions (Prompt-Matched Ablation — Arm D)',
    '',
    'You are the autonomous coordinator for this task. Follow the process checklist below faithfully using your worker-spawning tools.',
    '',
    '## Runtime Environment',
    `- Worktree directory: \`${ctx.worktree}\``,
    `- Artifacts directory: \`${ctx.artifactsDir}\``,
    `- Initial ticket file: \`${ctx.ticketFile}\``,
    `- Maximum concurrent live workers: \`${ctx.maxConcurrency}\``,
    '',
    '## Generic Coordination Rules',
    '1. Spawn one fresh worker session per step invocation, passing the verbatim step instructions below along with exact concrete input file paths and exact output file paths/patterns under the artifacts directory.',
    '2. Never start a step until all required `single` inputs are written and finished; for `each` wildcard inputs, spawn one worker per matching file; for `complete` wildcard inputs, wait until every producer/worker for that collection has finished before starting the merge step.',
    '3. Coding exclusivity: run at most ONE `is_coding_step = true` worker at a time and wait for it to finish completely before starting another coding worker.',
    '4. Required outputs & loops: verify every `required = true` output exists and is nonempty (and at least one valid assigned output exists overall) before accepting a step. On loop iterations, assign fresh output filenames rather than overwriting prior occurrences.',
    '5. When no further steps are eligible and the final deliverable/stopping report is complete, conclude cleanly.',
    '',
    `## Autonomous Mode Directive`,
    ZERO_HITL_DIRECTIVE,
    '',
  ];

  const tableLines = [
    `## Process Graph: ${doc.title} (\`${doc.key}\`)`,
    '',
    '| Step Key | Title | Coding Step | Inputs | Outputs |',
    '| :--- | :--- | :--- | :--- | :--- |',
    ...doc.step.map((s) => {
      const inputsStr = s.inputs.length
        ? s.inputs.map((i) => `\`${i.mode}(${i.path})\``).join(', ')
        : '_none (runs from seed)_';
      const outputsStr = s.outputs
        .map((o) => `\`${o.path}${o.required ? ' [required]' : ''}\``)
        .join(', ');
      return `| \`${s.key}\` | ${s.title} | \`${s.is_coding_step}\` | ${inputsStr} | ${outputsStr} |`;
    }),
    '',
    '### Derived Artifact Dependencies',
    ...(edges.length > 0
      ? edges.map((e) => `- \`${e.from}\` publishes \`${e.output}\` -> \`${e.to}\` consumes \`${e.mode}(${e.input})\``)
      : ['- (no internal step-to-step artifact edges)']),
    '',
  ];

  const bodyLines: string[] = ['## Verbatim Step Prompt Library', ''];
  if (doc.preamble.trim()) {
    bodyLines.push('### Preamble', '', replaceInvariantTokens(doc.preamble.trim()), '');
  }

  for (const s of doc.step) {
    bodyLines.push(`### Step \`${s.key}\` — ${s.title}`);
    bodyLines.push(`- \`is_coding_step\`: \`${s.is_coding_step}\``);
    bodyLines.push(`- Note: fill step-local placeholders (\`{{PHASE_KEY}}\`, \`{{PHASE_TITLE}}\`, \`{{ARTIFACT_FILE}}\`) when spawning this worker.`);
    bodyLines.push('');
    bodyLines.push(replaceInvariantTokens(s.prompt.trim()));
    bodyLines.push('');
  }

  const prompt = [...headerLines, ...tableLines, ...bodyLines].join('\n');
  const promptSha256 = createHash('sha256').update(prompt).digest('hex');

  return {
    playbookKey: doc.key,
    playbookSha256,
    prompt,
    promptSha256,
    stepCount: doc.step.length,
    edgeCount: edges.length,
  };
}
