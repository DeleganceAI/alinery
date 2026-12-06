import "./onboarding.css";
import { ArrowRight } from "lucide-react";
import { ONBOARDING_GOALS, type OnboardingGoal } from "./onboarding";

/** The "What do you want to accomplish?" cards: onboarding's second step, the empty task list and board, and the empty chat. */
export function GoalGrid({ onPick, disabled }: { onPick: (goal: OnboardingGoal) => void; disabled?: boolean }) {
  return (
    <ul className="onboarding-goal-grid" aria-label="Common first tasks">
      {ONBOARDING_GOALS.map((goal) => (
        <li key={goal.title}>
          <button type="button" className="onboarding-provider-card" disabled={disabled} onClick={() => onPick(goal)}>
            <strong>{goal.title}</strong>
            <span>{goal.detail}</span>
            <span className="onboarding-provider-connect">
              {goal.playbookTitle} playbook
              <ArrowRight size={13} aria-hidden="true" />
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
