import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { StateJson } from '../../playbook-engine/src/state.ts';
import type {
  CapturedTrialBundle,
  EvalTraceSidecar,
  TimelineEvent,
  TrialManifest,
  TrialOutcome,
  UsageBundle,
} from './types.ts';

export interface WriteBundleInput {
  bundleDir: string;
  manifest: TrialManifest;
  outcome: TrialOutcome;
  timeline: TimelineEvent[];
  usage: UsageBundle;
  state: StateJson;
  trace: EvalTraceSidecar;
  playbookSource?: string;
  artifactsDir?: string;
  historyDir?: string;
  git?: {
    baseSha: string;
    patchDiff: string;
    statusText: string;
    stepDiffs?: Record<string, string>;
  };
  sessionTranscripts?: Record<string, unknown>;
}

/**
 * Atomically writes the complete per-trial capture bundle so partial or budget-killed
 * runs always preserve inspectable artifacts, execution state, diffs, and telemetry.
 */
export function writeTrialBundle(input: WriteBundleInput): CapturedTrialBundle {
  const dir = input.bundleDir;
  mkdirSync(dir, { recursive: true });

  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(input.manifest, null, 2) + '\n', 'utf8');
  writeFileSync(join(dir, 'outcome.json'), JSON.stringify(input.outcome, null, 2) + '\n', 'utf8');
  writeFileSync(
    join(dir, 'timeline.jsonl'),
    input.timeline.map((e) => JSON.stringify(e)).join('\n') + (input.timeline.length ? '\n' : ''),
    'utf8',
  );
  writeFileSync(join(dir, 'usage.json'), JSON.stringify(input.usage, null, 2) + '\n', 'utf8');
  writeFileSync(join(dir, 'execution.json'), JSON.stringify(input.state, null, 2) + '\n', 'utf8');
  writeFileSync(join(dir, 'eval-trace.json'), JSON.stringify(input.trace, null, 2) + '\n', 'utf8');

  if (input.playbookSource !== undefined) {
    writeFileSync(join(dir, 'playbook.md'), input.playbookSource, 'utf8');
  }

  if (input.artifactsDir && existsSync(input.artifactsDir)) {
    cpSync(input.artifactsDir, join(dir, 'artifacts'), { recursive: true });
  }

  if (input.historyDir && existsSync(input.historyDir)) {
    cpSync(input.historyDir, join(dir, 'snapshots'), { recursive: true });
  }

  if (input.git) {
    const gitDir = join(dir, 'git');
    mkdirSync(gitDir, { recursive: true });
    writeFileSync(join(gitDir, 'base_sha.txt'), input.git.baseSha + '\n', 'utf8');
    const maxPatchBytes = 2 * 1024 * 1024;
    const cappedPatch =
      input.git.patchDiff.length > maxPatchBytes
        ? input.git.patchDiff.slice(0, maxPatchBytes) + '\n# [TRUNCATED >2MB]\n'
        : input.git.patchDiff;
    writeFileSync(join(gitDir, 'final.patch'), cappedPatch, 'utf8');
    writeFileSync(join(gitDir, 'status.txt'), input.git.statusText + '\n', 'utf8');
    if (input.git.stepDiffs && Object.keys(input.git.stepDiffs).length > 0) {
      const stepDiffsDir = join(gitDir, 'step_diffs');
      mkdirSync(stepDiffsDir, { recursive: true });
      for (const [execId, patch] of Object.entries(input.git.stepDiffs)) {
        const capped = patch.length > maxPatchBytes ? patch.slice(0, maxPatchBytes) + '\n# [TRUNCATED >2MB]\n' : patch;
        writeFileSync(join(stepDiffsDir, `${execId}.patch`), capped, 'utf8');
      }
    }
  }

  if (input.sessionTranscripts && Object.keys(input.sessionTranscripts).length > 0) {
    const sessDir = join(dir, 'sessions');
    mkdirSync(sessDir, { recursive: true });
    for (const [sessionId, transcript] of Object.entries(input.sessionTranscripts)) {
      writeFileSync(join(sessDir, `${sessionId}.transcript.json`), JSON.stringify(transcript, null, 2) + '\n', 'utf8');
    }
  }

  return {
    bundleDir: dir,
    manifest: input.manifest,
    outcome: input.outcome,
    usage: input.usage,
    state: input.state,
    trace: input.trace,
  };
}
