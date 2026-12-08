import "./onboarding.css";
import { GoalGrid } from "./GoalGrid";
import type { TaskPreset } from "./onboarding";
import { PlaybookLibraryLink } from "./PlaybookLibraryLink";
import type { PlaybookRef } from "./types";

/** The empty task list and board: pick a goal and the new-task form opens with a playbook that fits. */
export function PlaybookStarterDeck({
  onCreate,
  onReplayOnboarding,
}: {
  onCreate?: (initialPlaybook?: PlaybookRef, initialPreset?: TaskPreset) => void;
  onReplayOnboarding?: () => void;
}) {
  return (
    <section className="grid-starter-gate" data-testid="grid-starter-gate" aria-label="Start a first task">
      <div className="grid-starter-header">
        <div>
          <h3>What do you want to accomplish?</h3>
          <p className="grid-starter-subtitle">Pick one and a new task opens with a playbook that fits. You fill in the details before anything runs.</p>
        </div>
      </div>
      <GoalGrid disabled={!onCreate} onPick={(goal) => onCreate?.(goal.reference, goal.preset)} />
      <div className="grid-starter-footer">
        <PlaybookLibraryLink className="small grid-starter-utility" />
        {onReplayOnboarding && (
          <button type="button" className="btn ghost small grid-starter-utility" onClick={onReplayOnboarding}>
            How playbooks work
          </button>
        )}
      </div>
    </section>
  );
}
