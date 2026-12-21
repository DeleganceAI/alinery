import { ChevronDown } from "lucide-react";
import type { KeyboardEvent } from "react";
import { useEffect, useMemo, useState } from "react";
import { repoDisplayPath, sameMachine } from "../remoteRepo";
import { InlineStatus, ModelInput, repoName, taskKey, vinculumDefaultModel } from "../shared";
import { sendReviewHandoff } from "../sync/artifacts";
import { useRepoBoard } from "../sync/board";
import { readTaskExecution } from "../sync/execution";
import { readEffectiveConfig } from "../sync/settings";
import type { NormalizedStep, ReviewHandoffResult, ReviewHandoffSource } from "../types";
import { ProviderSetupDialog } from "./ProviderSetupDialog";

export function ReviewHandoffPage({
  source,
  repos,
  activeRepo,
  onCancel,
  onConfirmed,
}: {
  source: ReviewHandoffSource;
  repos: string[];
  activeRepo: string;
  onCancel: () => void;
  onConfirmed: (result: ReviewHandoffResult) => void;
}) {
  const [pickModel, setPickModel] = useState(false);
  const [steps, setSteps] = useState<NormalizedStep[]>([]);
  const [taskId, setTaskId] = useState("");
  const [phase, setPhase] = useState("");
  const harness = "vinculum";
  const [model, setModel] = useState("");
  const [promptExtra, setPromptExtra] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [created, setCreated] = useState<ReviewHandoffResult | null>(null);

  const board = useRepoBoard(repos);
  const tasks = useMemo(
    () =>
      board.tasks.filter(
        (task) =>
          !task.archived &&
          !task.draft &&
          Boolean(task.worktree) &&
          // The artifact is copied between the two repos' files, so the target must be on the source's machine.
          sameMachine(task.repo_path, source.source_repo_path) &&
          !(task.slug === source.source_slug && task.repo_path === source.source_repo_path),
      ),
    [board.tasks, source.source_slug, source.source_repo_path],
  );
  useEffect(() => {
    setTaskId((current) => (tasks.some((task) => taskKey(task) === current) ? current : ""));
  }, [tasks]);

  const selectedTask = taskId ? tasks.find((task) => taskKey(task) === taskId) : null;

  useEffect(() => {
    let alive = true;
    setSteps([]);
    setPhase("");
    setModel("");
    // A failed send keeps its error: Confirm handoff stays disabled after it.
    if (!attempted) setErr("");
    if (!selectedTask) return;
    Promise.all([readTaskExecution(selectedTask.repo_path, selectedTask.slug), readEffectiveConfig(selectedTask.repo_path)])
      .then(([execution, config]) => {
        if (!alive) return;
        setSteps(execution.definition.step);
        setModel(vinculumDefaultModel(config.defaults));
      })
      .catch((error) => {
        if (alive) setErr(String(error));
      });
    return () => {
      alive = false;
    };
  }, [selectedTask?.repo_path, selectedTask?.slug]);

  const confirmDisabled = busy || attempted || !selectedTask || !selectedTask.worktree || !harness || !steps.some((step) => step.key === phase);
  const blockedReason = busy || attempted || err ? "" : !selectedTask ? "Select a target task first." : !phase ? "Select a target step first." : "";
  const sendHandoff = () => {
    if (confirmDisabled || !selectedTask) return;
    setBusy(true);
    setAttempted(true);
    setErr("");
    sendReviewHandoff({
      sourceRepoPath: source.source_repo_path,
      sourceSlug: source.source_slug,
      sourceSession: source.source_session,
      sourceArtifact: source.source_artifact,
      targetSlug: selectedTask.slug,
      targetRepoPath: selectedTask.repo_path,
      targetPhase: phase,
      harness,
      model,
      promptExtra,
    })
      .then((result) => {
        if (result.errors.length > 0 || result.start === "failed") setCreated(result);
        else onConfirmed(result);
      })
      .catch((e) => setErr(String(e)))
      .finally(() => setBusy(false));
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && !confirmDisabled) sendHandoff();
  };

  return (
    <div className="createpage" onKeyDown={onKey}>
      <div className="createform createform-page review-handoff-page">
        <h2 className="create-title">Send review findings to task</h2>
        <dl className="handoff-source">
          <dt>Source task</dt>
          <dd>{source.source_slug}</dd>
          <dt>Source repository</dt>
          <dd>{repoDisplayPath(source.source_repo_path)}</dd>
          <dt>Session</dt>
          <dd>{source.source_session}</dd>
          <dt>Artifact</dt>
          <dd>{source.source_artifact}</dd>
        </dl>
        <label className="create-field">
          <span>Target task</span>
          <span className="field-select">
            <select value={taskId} autoFocus onChange={(e) => setTaskId(e.target.value)}>
              <option value="">Select task…</option>
              {tasks.map((task) => (
                <option key={taskKey(task)} value={taskKey(task)}>
                  {task.name}
                  {` — ${repoName(task.repo_path)} (${repoDisplayPath(task.repo_path)})`} · {task.branch || "no branch"}
                  {task.pr_url ? ` · ${task.pr_url}` : ""}
                </option>
              ))}
            </select>
            <ChevronDown size={16} strokeWidth={1.5} aria-hidden="true" />
          </span>
        </label>
        <label className="create-field">
          <span>Target step</span>
          <span className="field-select">
            <select value={phase} disabled={!selectedTask || steps.length === 0} onChange={(e) => setPhase(e.target.value)}>
              <option value="">Select retained step…</option>
              {steps.map((step) => (
                <option key={step.key} value={step.key}>
                  {step.title}
                </option>
              ))}
            </select>
            <ChevronDown size={16} strokeWidth={1.5} aria-hidden="true" />
          </span>
        </label>
        <label className="create-field">
          <span>Model</span>
          <ModelInput harness="vinculum" value={model} onChange={setModel} onOpenPicker={() => setPickModel(true)} />
          {pickModel && <ProviderSetupDialog mode="manual" initialTab="models" unsignedOpensAccounts onPick={setModel} onClose={() => setPickModel(false)} />}
        </label>
        <label className="create-field">
          <span>Extra instructions</span>
          <textarea
            className="field-input"
            rows={4}
            value={promptExtra}
            placeholder="Optional instructions appended through {{PROMPT_EXTRA}}"
            onChange={(e) => setPromptExtra(e.target.value)}
          />
        </label>
        <label className="create-field">
          <span>Working directory</span>
          <input className="field-input mono" value={selectedTask?.worktree || activeRepo} readOnly />
        </label>
        <div className="create-field handoff-preview">
          <span>Preview</span>
          <div>
            Copies <span className="mono">{source.source_artifact}</span> into the selected task as the next <span className="mono">review-handoff-00N.md</span>.
          </div>
          <div>
            Creates one target session for <span className="mono">{phase || "—"}</span>.
          </div>
          <div>
            The selected step prompt receives the concrete <span className="mono">review-handoff-00N.md</span> path through{" "}
            <span className="mono">{`{{REVIEW_HANDOFF_FILE}}`}</span>.
          </div>
          <div>
            Extra instructions are optional; when present they are appended through <span className="mono">{`{{PROMPT_EXTRA}}`}</span>
            {promptExtra.trim() ? ": " : "."}
            {promptExtra.trim()}
          </div>
        </div>
        {err && (
          <InlineStatus tone="error" detail={err}>
            The handoff could not be confirmed. Inspect the target task before trying again.
          </InlineStatus>
        )}
        {created && (
          <InlineStatus tone="error" detail={created.errors.map((error) => `${error.stage}: ${error.message}`).join("\n")}>
            Session {created.target_session.id} was created in {repoDisplayPath(created.target_repo_path)}; start status: {created.start}.
          </InlineStatus>
        )}
        <div className="create-actions">
          <button type="button" className="btn" disabled={confirmDisabled} aria-describedby={blockedReason ? "handoff-blocked" : undefined} onClick={sendHandoff}>
            {busy ? "Sending…" : "Confirm handoff"}
          </button>
          {created && (
            <button type="button" className="btn" onClick={() => onConfirmed(created)}>
              Open created session
            </button>
          )}
          <button type="button" className="btn ghost" onClick={onCancel}>
            Cancel
          </button>
          {blockedReason && (
            <span id="handoff-blocked" className="hint">
              {blockedReason}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
