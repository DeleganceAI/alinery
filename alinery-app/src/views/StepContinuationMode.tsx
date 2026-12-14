import { FastForward, Hand } from "lucide-react";
import { type ReactNode, useState } from "react";
import { setStepContinuation } from "../sync/execution";
import { toast } from "../toast";
import type { ExecutionRecord, TaskExecutionReply } from "../types";

/** Why the step toggles are off while Auto Approval All is on. */
export const AUTO_APPROVE_ALL_WAIT_TITLE = "Turn off Auto Approval All in task details to wait for review.";

type ToggleProps = {
  repo: string;
  slug: string;
  stepKey: string;
  /** The step's saved mode as the caller reads it. */
  automatic: boolean;
  /** Auto Approval All is on: every step continues and the toggles are off. */
  all: boolean;
  revision: bigint;
  ariaLabel: string;
  /** Why the toggle cannot change now; disables it and is its title. */
  unavailable?: string;
  /** One button showing the current choice, flipped by a click: the run panel's form, at the end of the step's line. */
  single?: boolean;
  children?: ReactNode;
};

/** One step's wait / continue choice. It applies each time the step runs in this task. */
export function StepContinuationToggle({ repo, slug, stepKey, automatic, all, revision, ariaLabel, unavailable, single, children }: ToggleProps) {
  const [saving, setSaving] = useState(false);
  const pressedAutomatic = all || automatic;
  const changeMode = async (enable: boolean) => {
    if (all || unavailable || saving || enable === pressedAutomatic) return;
    setSaving(true);
    try {
      // The one deliberate single-step path: this flip also sends every live session of the step the toggle note.
      await setStepContinuation(repo, slug, stepKey, enable, revision, true);
    } catch (error) {
      toast.error(String(error));
    } finally {
      setSaving(false);
    }
  };
  const disabled = all || saving || !!unavailable;
  if (single)
    return (
      <fieldset className="step-continuation-mode step-end" aria-label={ariaLabel}>
        {!pressedAutomatic && <span className="step-end-wall" aria-hidden="true" />}
        <button
          type="button"
          className="btn ghost small"
          aria-label="Wait for me"
          aria-pressed={!pressedAutomatic}
          title={
            unavailable ??
            (all
              ? AUTO_APPROVE_ALL_WAIT_TITLE
              : pressedAutomatic
                ? "Continues automatically when this step’s outputs pass validation. Click to wait for you instead. Also sends the running session a note."
                : "Waits for you when this step’s outputs are ready. Click to continue automatically. Also sends the running session a note.")
          }
          disabled={disabled}
          onClick={() => void changeMode(!pressedAutomatic)}
        >
          {pressedAutomatic ? <FastForward size={16} aria-hidden="true" /> : <Hand size={16} aria-hidden="true" />}
        </button>
      </fieldset>
    );
  return (
    <fieldset className="btn-group step-continuation-mode" aria-label={ariaLabel}>
      <button
        type="button"
        className="btn ghost small"
        aria-label="Wait for me"
        aria-pressed={!pressedAutomatic}
        title={
          unavailable ??
          (all
            ? AUTO_APPROVE_ALL_WAIT_TITLE
            : "Pause for review when this step’s outputs are ready. Applies each time this step runs in this task. Also sends the running session a note.")
        }
        disabled={disabled}
        onClick={() => void changeMode(false)}
      >
        <Hand size={16} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="btn ghost small"
        aria-label="Continue automatically"
        aria-pressed={pressedAutomatic}
        title={
          unavailable ??
          (all
            ? "Auto Approval All is enabled for this task."
            : "Continue automatically after this step’s outputs pass validation. Final steps stay open for review. Also sends the running session a note.")
        }
        disabled={disabled}
        onClick={() => void changeMode(true)}
      >
        <FastForward size={16} aria-hidden="true" />
      </button>
      {children}
    </fieldset>
  );
}

type Props = { repo: string; slug: string; execution: ExecutionRecord; view: TaskExecutionReply; children?: ReactNode };

export function StepContinuationMode({ repo, slug, execution, view, children }: Props) {
  const step = execution.candidate.step_key;
  const permission = execution.permission.kind;
  // A one-time grant applies to this execution; the toolbar still shows the step's saved mode.
  const automatic = permission === "automatic" || (permission === "human_granted" && view.state.enabled_steps.includes(step));
  return (
    <StepContinuationToggle
      repo={repo}
      slug={slug}
      stepKey={step}
      automatic={automatic}
      all={view.state.auto_approve_all === true}
      revision={view.revision ?? 0n}
      ariaLabel="Session continuation controls"
    >
      {children}
    </StepContinuationToggle>
  );
}
