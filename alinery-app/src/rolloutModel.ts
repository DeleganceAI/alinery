import { isTurnActive } from "./sessionMessage";
import type { ExecutionRecord, NormalizedStep, SessionDisplayMeta, SessionObservation, TaskExecutionState } from "./types";
import { sessionIsRecoverable } from "./vinculumHarness";

// The rollout is a task's sessions in the order they ran: one row per moment, and a row holds more than one session
// only when their running times overlap (a fan-out, or an auxiliary session opened beside a running step). It is a
// projection for reading; the session view stays the ground truth.

export type RolloutArtifact = { path: string; pending: boolean };
export type RolloutEntry = {
  session: SessionDisplayMeta;
  execution?: ExecutionRecord;
  /** 1-based position of the step in the playbook. Absent for a session that is not a playbook step. */
  stepNumber?: number;
  title: string;
  auxiliary: boolean;
  start: number;
  /** Epoch seconds; null while the session is still running. */
  end: number | null;
  artifacts: RolloutArtifact[];
  /** Set while the step's work is assessed and waits for the person to continue it: where it goes next. */
  review?: string;
};
export type RolloutRow = RolloutEntry[];

const LIVE: ExecutionRecord["lifecycle"][] = ["starting", "running", "finishing"];
export const isLive = (execution: ExecutionRecord) => LIVE.includes(execution.lifecycle);
/** Outputs are ready and the session waits for the person to review them. */
export const isWaiting = (execution: ExecutionRecord) => execution.lifecycle === "running" && !!execution.ready && !execution.receipt_id;
export type Observations = Record<string, SessionObservation | undefined>;
/** Its session is open with no turn in progress: interrupted, or it ended a turn without publishing its outputs. */
export const isStopped = (execution: ExecutionRecord, observations: Observations) => {
  const observation = observations[execution.owner_session_id];
  return isLive(execution) && !isWaiting(execution) && observation?.lifecycle.state === "live" && !isTurnActive({ observation });
};
/** Live and not known to be stopped or waiting; a session not observed yet counts as working. */
export const isWorking = (execution: ExecutionRecord, observations: Observations) => isLive(execution) && !isWaiting(execution) && !isStopped(execution, observations);

/** Its step stopped before it was accepted and the conversation is on disk: only the person can bring it back. */
export const recoverable = (entry: Pick<RolloutEntry, "session" | "execution">) =>
  !entry.session.archived && sessionIsRecoverable(entry.session.harness, entry.session.id, entry.execution);

/**
 * An idle session of this step will not move without the person: the step waits for them, so the engine sends it no
 * reminder, or its reminders are used up. A step that is ready for review is waiting on them for something else.
 */
export function needsNudge(execution: ExecutionRecord | undefined, sessionId: string): boolean {
  if (!execution || execution.owner_session_id !== sessionId || execution.lifecycle !== "running" || execution.receipt_id || execution.ready) return false;
  return execution.permission.kind !== "automatic" || execution.nudges_spent === true;
}

const startOf = (session: SessionDisplayMeta) => session.started_at ?? session.created;

export function buildRollout(
  sessions: SessionDisplayMeta[],
  state: TaskExecutionState | null | undefined,
  steps: NormalizedStep[],
  isLive: (session: SessionDisplayMeta) => boolean,
  /** Whether a file is on disk. A step waiting for review has written its file before the engine records it as published. */
  exists: (path: string) => boolean = () => false,
  /** Every artifact of the task. A step that wrote more than it owed (a PDF beside its `result.md`) shows those files too. */
  written: string[] = [],
): RolloutRow[] {
  const executions = Object.values(state?.executions ?? {});
  const occurrences = Object.values(state?.occurrences ?? {});
  // What some step owes or published: never another step's extra file, even when two steps write into one folder.
  const claimed = new Set([...occurrences.map((occurrence) => occurrence.relative_path), ...executions.flatMap((record) => record.outputs.map((output) => output.relative_path))]);
  // By folder, once: a large task has a thousand files and hundreds of sessions, and this runs on every render.
  const extras = new Map<string, string[]>();
  for (const path of written) {
    if (claimed.has(path)) continue;
    const folder = path.slice(0, path.lastIndexOf("/") + 1);
    extras.set(folder, [...(extras.get(folder) ?? []), path]);
  }
  const entries = [...sessions]
    .sort((left, right) => startOf(left) - startOf(right) || left.id.localeCompare(right.id))
    .map<RolloutEntry>((session) => {
      const execution = executions.find((record) => record.owner_session_id === session.id || record.previous_session_ids.includes(session.id));
      const stepKey = execution?.candidate.step_key ?? (session.generic ? "" : session.phase);
      const stepIndex = stepKey ? steps.findIndex((step) => step.key === stepKey) : -1;
      const auxiliary = !execution && (session.generic || session.subtask_manager === true || stepIndex < 0);
      const artifacts: RolloutArtifact[] = [];
      // A superseded attempt published nothing: the outputs belong to the session that owns the execution now.
      if (execution && execution.owner_session_id === session.id) {
        for (const occurrence of occurrences) {
          if (occurrence.producer_execution_id === execution.id && !artifacts.some((item) => item.path === occurrence.relative_path))
            artifacts.push({ path: occurrence.relative_path, pending: false });
        }
        if (!execution.receipt_id) {
          for (const output of execution.outputs) {
            if (!artifacts.some((item) => item.path === output.relative_path)) artifacts.push({ path: output.relative_path, pending: !exists(output.relative_path) });
          }
        }
      }
      // Only an output in a folder says whose the neighbours are: the top level is every step's.
      const folders = new Set(artifacts.map((item) => item.path.slice(0, item.path.lastIndexOf("/") + 1)).filter(Boolean));
      for (const folder of folders) for (const path of extras.get(folder) ?? []) artifacts.push({ path, pending: false });
      const start = startOf(session);
      const ready = execution?.owner_session_id === session.id && isWaiting(execution) ? execution.ready : undefined;
      return {
        session,
        execution,
        stepNumber: stepIndex >= 0 ? stepIndex + 1 : undefined,
        title: session.subtask_manager ? "Sub-task manager" : (steps[stepIndex]?.title ?? (stepKey || (session.generic ? "Auxiliary" : "Session"))),
        auxiliary,
        start,
        end: session.ended_at ?? (isLive(session) ? null : (session.status_changed_at ?? session.activity_at ?? start)),
        artifacts,
        ...(ready && {
          review: ready.endpoint ? "ready to finish" : `continues to ${ready.destinations.map((key) => steps.find((step) => step.key === key)?.title ?? key).join(", ")}`,
        }),
      };
    });

  const rows: RolloutRow[] = [];
  let rowEnd = 0;
  for (const entry of entries) {
    const row = rows[rows.length - 1];
    // A step that consumed this row's work, or a retry of one of its sessions, came after it even when the
    // earlier session was still shutting down as it started.
    const follows = row?.some((other) => entry.session.resume_of === other.session.id || (other.execution && entry.execution?.parent_execution_ids.includes(other.execution.id)));
    if (row && !follows && entry.start < rowEnd) row.push(entry);
    else {
      rows.push([entry]);
      rowEnd = 0;
    }
    rowEnd = Math.max(rowEnd, entry.end ?? Number.POSITIVE_INFINITY);
  }
  return rows;
}

/** Which session of a parallel row is shown wide: one waiting on the user, else the newest playbook step, else the newest. */
export function defaultFocus(row: RolloutRow, needsUser: (entry: RolloutEntry) => boolean): string {
  return (row.find(needsUser) ?? [...row].reverse().find((entry) => !entry.auxiliary) ?? row[row.length - 1]).session.id;
}

export function formatElapsed(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}
