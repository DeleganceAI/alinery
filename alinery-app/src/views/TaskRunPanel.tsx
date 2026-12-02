import { FastForward, Hand, Minus, Play, Plus, Square } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { confirmDanger } from "../confirm";
import { stepHasDestination } from "../PlaybookGraph";
import { isTurnActive } from "../sessionMessage";
import { executionControlsAvailable, ModelInput } from "../shared";
import { setStepContinuation } from "../sync/execution";
import { abortSession, promptSession } from "../sync/sessions";
import { readRunUsage, type SessionUsage, setAutoApproveAllForRepo, setMaxLiveSessionsForRepo, setRunPausedForRepo, setStepModelForRepo } from "../sync/tasks";
import { toast } from "../toast";
import type { ExecutionRecord, NormalizedStep, SessionObservation, Task, TaskExecutionReply } from "../types";
import { stepModelDisplay } from "./CreateTaskPage";
import { ProviderSetupDialog } from "./ProviderSetupDialog";
import { AUTO_APPROVE_ALL_WAIT_TITLE, StepContinuationToggle } from "./StepContinuationMode";

const LIVE: ExecutionRecord["lifecycle"][] = ["starting", "running", "finishing"];
const isLive = (execution: ExecutionRecord) => LIVE.includes(execution.lifecycle);
/** Outputs are ready and the session waits for the person to review them. */
const isWaiting = (execution: ExecutionRecord) => execution.lifecycle === "running" && !!execution.ready && !execution.receipt_id;
type Observations = Record<string, SessionObservation | undefined>;
/** Its session is open with no turn in progress: interrupted, or it ended a turn without publishing its outputs. */
const isStopped = (execution: ExecutionRecord, observations: Observations) => {
  const observation = observations[execution.owner_session_id];
  return isLive(execution) && !isWaiting(execution) && observation?.lifecycle.state === "live" && !isTurnActive({ observation });
};
/** Live and not known to be stopped or waiting; a session not observed yet counts as working. */
const isWorking = (execution: ExecutionRecord, observations: Observations) => isLive(execution) && !isWaiting(execution) && !isStopped(execution, observations);

/** Why the run cannot be steered from here, or `undefined` when it can. One line, shown once and as each control's title. */
export function runControlsUnavailable(task: Pick<Task, "archived" | "draft"> | null | undefined, view: TaskExecutionReply | null | undefined, error = ""): string | undefined {
  if (task?.archived) return "This task is archived, so its run cannot be changed.";
  if (task?.draft) return "A draft has no run to steer yet.";
  if (error) return "The run’s state could not be read, so its controls are off.";
  if (!view) return "The run’s state has not loaded yet.";
  if (view.state.history_only) return "This task uses an older execution format; its run is read-only.";
  if (view.state.engine_unavailable) return "This task’s playbook cannot run here, so its run cannot be changed.";
  if (!executionControlsAvailable(view)) return "Live status is unavailable, so the run cannot be changed from here.";
  return undefined;
}

/**
 * Steps that would still continue on their own: automatic ones, and a waiting step whose live execution holds a
 * one-time grant, which only a wait sent to that step clears. Endpoint steps always wait.
 */
function automaticSteps(view: TaskExecutionReply): NormalizedStep[] {
  const steps = view.definition.step;
  const granted = new Set(
    Object.values(view.state.executions ?? {})
      .filter((execution) => isLive(execution) && !execution.receipt_id && execution.permission?.kind === "human_granted")
      .map((execution) => execution.candidate.step_key),
  );
  return steps.filter((step) => stepHasDestination(steps, step) && (view.state.enabled_steps.includes(step.key) || granted.has(step.key)));
}

/**
 * Makes the run stop for review at the next step: Auto Approval All off, then every automatic step set to wait.
 * Once every step waits it is the way back: each step set to continue on its own.
 */
export function WaitAtNextStepButton({ repo, slug, view, unavailable }: { repo: string; slug: string; view: TaskExecutionReply | null | undefined; unavailable?: string }) {
  const [saving, setSaving] = useState(false);
  const all = view?.state.auto_approve_all === true;
  const waits = view ? automaticSteps(view) : [];
  const flipped = !!view && !all && waits.length === 0;
  const steps = view?.definition.step ?? [];
  const targets = flipped ? steps.filter((step) => stepHasDestination(steps, step) && !view?.state.enabled_steps.includes(step.key)) : waits;
  const title =
    unavailable ?? (flipped ? "Let every step continue on its own when it finishes." : "Turn off Auto Approval All and make every step wait for your review when it finishes.");
  const run = async () => {
    if (!view || unavailable || saving) return;
    setSaving(true);
    try {
      // The engine refuses a wait while Auto Approval All is on, so that goes first; a step that becomes ready
      // between these calls can still continue once.
      if (all) await setAutoApproveAllForRepo(repo, slug, false);
      // Revision 0 skips the daemon's revision check, so each call stands alone after the one before it changed the row.
      for (const step of targets) await setStepContinuation(repo, slug, step.key, flipped, 0n);
    } catch (error) {
      toast.error(`Couldn't make every step ${flipped ? "continue" : "wait"}: ${String(error)}`);
    } finally {
      setSaving(false);
    }
  };
  const Icon = flipped ? FastForward : Hand;
  return (
    <button type="button" className="btn ghost small" disabled={!!unavailable || saving || (flipped && !targets.length)} title={title} onClick={() => void run()}>
      <Icon size={16} aria-hidden="true" />
      {flipped ? "Continue at every step" : "Wait at next step"}
    </button>
  );
}

function runState(view: TaskExecutionReply | null | undefined, observations: Observations): { tone: "waiting" | "running" | "idle"; text: string } {
  const executions = Object.values(view?.state.executions ?? {});
  const title = (key: string) => view?.definition.step.find((step) => step.key === key)?.title ?? key;
  const titles = (list: ExecutionRecord[]) => [...new Set(list.map((execution) => title(execution.candidate.step_key)))].join(", ");
  const paused = view?.state.paused === true;
  const waiting = executions.filter(isWaiting);
  if (waiting.length) return { tone: "waiting", text: `Waiting for you at ${titles(waiting)}` };
  const working = executions.filter((execution) => isWorking(execution, observations));
  if (working.length) return { tone: "running", text: `${paused ? "Paused, finishing" : "Running"}: ${titles(working)}` };
  const stopped = executions.filter((execution) => isStopped(execution, observations));
  if (stopped.length) return { tone: "idle", text: `${paused ? "Paused" : "Stopped"} at ${titles(stopped)}` };
  return { tone: "idle", text: paused ? "Paused" : "No sessions running" };
}

/** What Resume all sends each stopped session. */
const RESUME_PROMPT = "Continue where you left off.";

/**
 * Stop all pauses the run, so the engine starts no new session, then interrupts the current turn of every working one;
 * the sessions stay open and nothing is killed. Resume all, shown while the run is paused or a session is stopped,
 * lets the engine launch again and sends each stopped session a short prompt to carry on.
 */
function StopResumeButtons({
  repo,
  slug,
  view,
  observations,
  unavailable,
}: {
  repo: string;
  slug: string;
  view: TaskExecutionReply | null | undefined;
  observations: Observations;
  unavailable?: string;
}) {
  const [busy, setBusy] = useState("");
  const paused = view?.state.paused === true;
  const executions = Object.values(view?.state.executions ?? {}).filter((execution) => execution.owner_session_id);
  const working = executions.filter((execution) => isWorking(execution, observations));
  const stopped = executions.filter((execution) => isStopped(execution, observations));
  const each = async (verb: "stop" | "resume", list: ExecutionRecord[], act: (execution: ExecutionRecord) => Promise<unknown>) => {
    if (busy) return;
    const count = `${list.length} ${list.length === 1 ? "session" : "sessions"}`;
    if (
      verb === "stop" &&
      !(await confirmDanger(
        list.length ? `Stop ${count}?` : "Pause the run?",
        "No new session starts until you resume. Each working session’s current turn is interrupted; the sessions stay open, and Resume all sessions sends each one a message to carry on.",
        "Stop all",
      ))
    )
      return;
    setBusy(verb);
    try {
      // The flag goes first on a stop, so a slot an interrupted session frees is not filled.
      if (paused !== (verb === "stop")) await setRunPausedForRepo(repo, slug, verb === "stop");
      const failed = (await Promise.allSettled(list.map(act))).filter((result) => result.status === "rejected").length;
      if (failed) toast.error(`Couldn't ${verb} ${failed} of ${count}.`);
    } catch (error) {
      toast.error(`Couldn't ${verb === "stop" ? "pause" : "resume"} the run: ${String(error)}`);
    } finally {
      setBusy("");
    }
  };
  const resumable = paused || stopped.length > 0;
  const stoppable = working.length > 0 || (!paused && executions.some(isLive));
  return (
    <>
      {resumable && (
        <button
          type="button"
          className="btn ghost small"
          disabled={!!unavailable || !!busy}
          title={unavailable ?? `Let new sessions start again and send “${RESUME_PROMPT}” to each stopped session`}
          onClick={() => void each("resume", stopped, (execution) => promptSession(repo, execution.owner_session_id, RESUME_PROMPT, undefined, execution.launch?.model))}
        >
          <Play size={16} aria-hidden="true" />
          {busy === "resume" ? "Resuming…" : "Resume all sessions"}
        </button>
      )}
      {(stoppable || !resumable) && (
        <button
          type="button"
          className="btn ghost small"
          disabled={!!unavailable || !!busy || !stoppable}
          title={unavailable ?? (stoppable ? "Start no new session and interrupt every working session’s current turn" : "No session is running")}
          onClick={() => void each("stop", working, (execution) => abortSession(repo, execution.owner_session_id))}
        >
          <Square size={16} aria-hidden="true" />
          {busy === "stop" ? "Stopping…" : "Stop all sessions"}
        </button>
      )}
    </>
  );
}

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
/** New text sent plus text received. What a call re-reads from the provider's cache is the same conversation sent again, so it is left out. */
const tokensOf = (usage: SessionUsage) => usage.input + usage.cacheWrite + usage.output;
type Share = { title: string; tokens: number; working: boolean };

/** What the run has used so far, and which steps used it. Dollars show only where a provider priced the call. */
function UsageMeter({ rows, shares }: { rows: SessionUsage[]; shares: Share[] }) {
  if (!rows.length) return null;
  const sum = (pick: (usage: SessionUsage) => number) => rows.reduce((total, usage) => total + pick(usage), 0);
  const cost = sum((usage) => usage.cost);
  const total = sum(tokensOf);
  const other = total - shares.reduce((used, share) => used + share.tokens, 0);
  const segments = [...shares, { title: "Other sessions", tokens: other, working: false }].filter((share) => share.tokens > 0);
  return (
    <div
      className="task-run-usage"
      title={`Summed from what each model call reported. ${compact.format(sum((usage) => usage.cacheRead))} more were re-read from the provider’s cache and are not counted, nor is a compaction’s summary.`}
    >
      <span className="task-run-usage-total">{compact.format(total)} tokens</span>
      {cost > 0 && <span className="task-run-meta">${cost.toFixed(2)}</span>}
      <span className="task-run-meta task-run-usage-split">
        {compact.format(sum((usage) => usage.input + usage.cacheWrite))} sent · {compact.format(sum((usage) => usage.output))} received
      </span>
      <div className="task-run-usage-bar" role="img" aria-label="Tokens by step">
        {segments.map((share) => (
          <span
            key={share.title}
            className={share.working ? "working" : undefined}
            style={{ flexGrow: share.tokens }}
            title={`${share.title}: ${compact.format(share.tokens)} (${Math.round((share.tokens / total) * 100)}%)`}
          />
        ))}
      </div>
    </div>
  );
}

function LiveCap({ repo, slug, value, unavailable }: { repo: string; slug: string; value: number; unavailable?: string }) {
  const [draft, setDraft] = useState(String(value));
  const [saving, setSaving] = useState(false);
  // The write returns before the execution feed carries the new cap, so steps count from what was last written.
  const last = useRef(value);
  useEffect(() => {
    last.current = value;
    setDraft(String(value));
  }, [value]);
  const commit = async (next: number) => {
    if (unavailable || saving || !Number.isInteger(next) || next < 1 || next > 0xffffffff || next === last.current) {
      setDraft(String(last.current));
      return;
    }
    setDraft(String(next));
    setSaving(true);
    try {
      await setMaxLiveSessionsForRepo(repo, slug, next);
      last.current = next;
    } catch (error) {
      setDraft(String(last.current));
      toast.error(`Couldn't change how many sessions run at once: ${String(error)}`);
    } finally {
      setSaving(false);
    }
  };
  const disabled = !!unavailable || saving;
  return (
    <div className="task-run-row">
      <span className="task-run-label">Sessions at once</span>
      <div className="stepper task-run-stepper">
        <button
          type="button"
          className="stepper-btn"
          aria-label="Fewer sessions at once"
          title={unavailable}
          disabled={disabled || Number(draft) <= 1}
          onClick={() => void commit(last.current - 1)}
        >
          <Minus size={16} aria-hidden="true" />
        </button>
        <input
          className="stepper-value"
          type="number"
          min={1}
          inputMode="numeric"
          aria-label="Sessions at once"
          title={unavailable}
          disabled={disabled}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => void commit(Number(draft))}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
        <button type="button" className="stepper-btn" aria-label="More sessions at once" title={unavailable} disabled={disabled} onClick={() => void commit(last.current + 1)}>
          <Plus size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

type Props = {
  repo: string;
  slug: string;
  task: Task | null | undefined;
  view: TaskExecutionReply | null | undefined;
  /** By session id; tells a working session from a stopped one. */
  observations?: Observations;
  /** From `runControlsUnavailable`; the panel shows it once and turns its controls off. */
  unavailable?: string;
};

/** The run's steering controls: where it stands, how many sessions it may hold, and how each step continues. */
export function TaskRunPanel({ repo, slug, task, view, observations = {}, unavailable }: Props) {
  const [picking, setPicking] = useState<NormalizedStep | null>(null);
  const steps = view?.definition.step ?? [];
  const executions = Object.values(view?.state.executions ?? {});
  const all = view?.state.auto_approve_all === true;
  const inheritedModel = (step: NormalizedStep) =>
    stepModelDisplay({
      stepModel: step.model,
      playbookDefaultModel: view?.definition.default_model ?? "",
      taskModel: task?.launch_defaults?.model ?? "",
      productModel: "",
      override: undefined,
    }).value;
  const changeModel = async (step: NormalizedStep, value: string) => {
    // Picking what the step already inherits clears the override, as on the create page.
    const next = value.trim() === inheritedModel(step) ? "" : value.trim();
    try {
      await setStepModelForRepo(repo, slug, step.key, next);
    } catch (error) {
      toast.error(`Couldn't change the model for ${step.title}: ${String(error)}`);
    }
  };
  const state = runState(view, observations);
  // Read again when the run's state moves or a session's turn ends; there is no poll, so a long turn shows on its end.
  const [usage, setUsage] = useState<SessionUsage[]>([]);
  const usageKey = `${view?.revision ?? ""}:${executions.filter((execution) => isWorking(execution, observations)).length}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: usageKey is the trigger
  useEffect(() => {
    let current = true;
    readRunUsage(repo, slug)
      .then((rows) => current && setUsage(rows))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [repo, slug, usageKey]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another task's totals must not show while this one's load
  useEffect(() => setUsage([]), [repo, slug]);
  const usageBySession = new Map(usage.map((row) => [row.sessionId, row]));
  const stepTokens = (key: string) =>
    executions
      .filter((execution) => execution.candidate.step_key === key)
      .flatMap((execution) => [execution.owner_session_id, ...(execution.previous_session_ids ?? [])])
      .reduce((total, id) => total + (usageBySession.has(id) ? tokensOf(usageBySession.get(id) as SessionUsage) : 0), 0);
  return (
    <div className="task-run-pane">
      {unavailable && <p className="task-run-note">{unavailable}</p>}
      <div className={`task-run-status ${state.tone}`}>
        <span className="task-run-dot" aria-hidden="true" />
        <span className="task-run-state">{state.text}</span>
        <span className="task-run-meta">
          {[
            [executions.filter((execution) => isWorking(execution, observations)).length, "working"],
            [executions.filter((execution) => isStopped(execution, observations)).length, "stopped"],
            [executions.filter(isWaiting).length, "waiting"],
          ]
            .filter(([count]) => count)
            .map(([count, label]) => `${count} ${label}`)
            .join(" · ")}
        </span>
      </div>
      <UsageMeter
        rows={usage}
        shares={steps.map((step) => ({
          title: step.title,
          tokens: stepTokens(step.key),
          working: executions.some((execution) => execution.candidate.step_key === step.key && isWorking(execution, observations)),
        }))}
      />
      <div className="task-run-actions">
        <WaitAtNextStepButton repo={repo} slug={slug} view={view} unavailable={unavailable} />
        <StopResumeButtons repo={repo} slug={slug} view={view} observations={observations} unavailable={unavailable} />
      </div>
      {steps.length > 0 && (
        <section aria-label="Steps">
          <h4 className="task-run-heading">Steps</h4>
          {steps.map((step) => {
            const passes = executions.filter((execution) => execution.candidate.step_key === step.key).length;
            const working = executions.some((execution) => execution.candidate.step_key === step.key && isWorking(execution, observations));
            const gated = stepHasDestination(steps, step);
            const display = stepModelDisplay({
              stepModel: step.model,
              playbookDefaultModel: view?.definition.default_model ?? "",
              taskModel: task?.launch_defaults?.model ?? "",
              productModel: "",
              override: task?.step_models?.[step.key],
            });
            return (
              <div key={step.key} className={`task-run-step${working ? " working" : ""}`}>
                <div className="task-run-step-title">
                  <span className={working ? "task-run-working" : undefined} title={working ? "Working" : undefined}>
                    {step.title}
                  </span>
                  {passes > 0 && (
                    <span className="task-run-meta">
                      ×{passes}
                      {stepTokens(step.key) > 0 && ` · ${compact.format(stepTokens(step.key))}`}
                    </span>
                  )}
                  {!gated && <span className="task-run-meta task-run-end">Always waits for you</span>}
                </div>
                {gated && (
                  <StepContinuationToggle
                    repo={repo}
                    slug={slug}
                    stepKey={step.key}
                    automatic={view?.state.enabled_steps.includes(step.key) ?? false}
                    all={all}
                    revision={view?.revision ?? 0n}
                    ariaLabel={`${step.title} continuation`}
                    unavailable={unavailable}
                  />
                )}
                <div className={`task-run-model${gated ? "" : " wide"}`}>
                  {unavailable ? (
                    <span className="task-run-meta">{display.value || "Inherits"}</span>
                  ) : (
                    <ModelInput
                      harness="vinculum"
                      repoPath={repo}
                      prefillRemembered={false}
                      placeholder="Inherits"
                      ariaLabel={`${step.title} model`}
                      value={display.value}
                      onChange={(value) => void changeModel(step, value)}
                      onOpenPicker={() => setPicking(step)}
                    />
                  )}
                </div>
              </div>
            );
          })}
          {all && !unavailable && <p className="task-run-note">{AUTO_APPROVE_ALL_WAIT_TITLE}</p>}
        </section>
      )}
      {view && (
        <section aria-label="Limits">
          <h4 className="task-run-heading">Limits</h4>
          <LiveCap repo={repo} slug={slug} value={view.state.max_live_sessions} unavailable={unavailable} />
        </section>
      )}
      {picking && (
        <ProviderSetupDialog
          mode="manual"
          initialTab="models"
          unsignedOpensAccounts
          repo={repo}
          onPick={(next) => void changeModel(picking, next)}
          onClose={() => setPicking(null)}
        />
      )}
    </div>
  );
}
