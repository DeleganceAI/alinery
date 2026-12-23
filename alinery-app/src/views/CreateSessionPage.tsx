import { ChevronDown } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildPromptMessage, taskAttachmentDir } from "../chat/attachments";
import { askConfirm } from "../confirm";
import { type PastedImage, stagePastedImages } from "../pastedImages";
import { ExecutionAvailabilityNotice, executionControlsAvailable, InlineStatus, ModelInput, repoName, taskKey } from "../shared";
import { useRepoBoard } from "../sync/board";
import { useTaskExecution } from "../sync/execution";
import { addTaskAttachment } from "../sync/tasks";
import type { BoardTask, SessionTypeChoice, TaskExecutionReply } from "../types";
import { ProviderSetupDialog } from "./ProviderSetupDialog";

// Keyed by repository and task so even two tasks with the same slug never share a subscription's initial value.
function SelectedTaskExecution({ task, onUpdate }: { task: BoardTask; onUpdate: (reply: TaskExecutionReply | undefined, error: string, initial: boolean) => void }) {
  const { reply, error, ready } = useTaskExecution(task.repo_path, task.slug);
  const initial = useRef(true);
  useEffect(() => {
    if (!ready && !reply && !error) return;
    onUpdate(reply, error, initial.current);
    initial.current = false;
  }, [reply, error, ready, onUpdate]);
  return null;
}

export function CreateSessionPage({
  allRepos,
  repos,
  activeRepo,
  initialTask,
  onCancel,
  onCreated,
}: {
  allRepos: boolean;
  repos: string[];
  activeRepo: string;
  initialTask?: { repo_path: string; slug: string };
  onCancel: () => void;
  onCreated: (task: BoardTask, choice: SessionTypeChoice, harness: string, model: string, prompt?: string) => Promise<void>;
}) {
  const [taskId, setTaskId] = useState("");
  // The tasks to pick from are the repo streams' task rows.
  const board = useRepoBoard(repos);
  const available = useMemo(() => board.tasks.filter((item) => !item.archived && !item.draft), [board.tasks]);
  const tasks = available;
  const [snapshot, setSnapshot] = useState<{ taskId: string; reply?: TaskExecutionReply; error: string }>();
  const [selection, setSelection] = useState("auxiliary");
  const [harness, setHarness] = useState("vinculum");
  const [model, setModel] = useState("");
  const [prompt, setPrompt] = useState("");
  const [pickModel, setPickModel] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [decisionPending, setDecisionPending] = useState(false);
  const decisionRef = useRef(false);
  const [images, setImages] = useState<PastedImage[]>([]);
  const imagesRef = useRef<PastedImage[]>([]);
  const savedImages = useRef(new Map<string, string>());
  const launchingRef = useRef(false);
  const [pasteErrors, setPasteErrors] = useState<string[]>([]);
  const updateImages = (next: PastedImage[]) => {
    imagesRef.current = next;
    setImages(next);
  };
  const clearImages = () => {
    for (const image of imagesRef.current) URL.revokeObjectURL(image.previewUrl);
    updateImages([]);
    savedImages.current.clear();
    setPasteErrors([]);
  };
  useEffect(
    () => () => {
      for (const image of imagesRef.current) URL.revokeObjectURL(image.previewUrl);
    },
    [],
  );
  useEffect(() => {
    setTaskId((current) => {
      const requested = available.find((item) => item.repo_path === initialTask?.repo_path && item.slug === initialTask?.slug);
      return requested ? taskKey(requested) : available.some((item) => taskKey(item) === current) ? current : available[0] ? taskKey(available[0]) : "";
    });
  }, [available, initialTask?.repo_path, initialTask?.slug]);
  const task = tasks.find((candidate) => taskKey(candidate) === taskId);
  const exactTaskLoaded = !!task && snapshot?.taskId === taskId;
  const executionView = exactTaskLoaded ? snapshot.reply : undefined;
  const executionError = exactTaskLoaded ? snapshot.error : "";
  const records = Object.values(executionView?.state.executions ?? {});
  const [mode, executionId] = selection.split(":");
  const execution = records.find((record) => record.id === executionId);
  const step = executionView?.definition.step.find((candidate) => candidate.key === execution?.candidate.step_key);
  const auxiliary = selection === "auxiliary";
  const existing = mode === "existing";
  const effectiveHarness = auxiliary ? harness : "vinculum";
  const executionAvailable = !executionError && executionControlsAvailable(executionView);

  const updateExecution = useCallback(
    (reply: TaskExecutionReply | undefined, error: string, initial: boolean) => {
      setSnapshot({ taskId, reply, error });
      if (initial) {
        const queued = Object.values(reply?.state.executions ?? {}).find((record) => record.lifecycle === "queued");
        setSelection(queued ? `existing:${queued.id}` : "auxiliary");
        setModel("");
      }
    },
    [taskId],
  );

  const changeContext = async (apply: () => void) => {
    if (decisionRef.current || launchingRef.current) return;
    if (!prompt && !imagesRef.current.length) {
      apply();
      return;
    }
    decisionRef.current = true;
    setDecisionPending(true);
    try {
      const answer = await askConfirm({
        title: "Change session settings?",
        body: "Discard the additional instructions and pasted images before changing the task or execution?",
        choices: [
          { key: "discard", label: "Discard edits" },
          { key: "cancel", label: "Cancel", tone: "ghost" },
        ],
        cancelKey: "cancel",
        defaultKey: "cancel",
      });
      if (answer === "discard") {
        setPrompt("");
        clearImages();
        apply();
      }
    } finally {
      decisionRef.current = false;
      setDecisionPending(false);
    }
  };

  const selectionAvailable =
    auxiliary ||
    (execution && (mode === "manual" || (existing && execution.lifecycle === "queued") || (mode === "recover" && execution.shutdown_confirmed && !execution.receipt_id)));
  const disabled = busy || decisionPending || !task?.worktree || !exactTaskLoaded || !executionAvailable || !selectionAvailable;
  const launch = async () => {
    if (disabled || !task || launchingRef.current) return;
    let choice: SessionTypeChoice;
    if (auxiliary) choice = { kind: "auxiliary" };
    else if (existing && execution) choice = { kind: "existing", session_id: execution.owner_session_id };
    else if (execution)
      choice =
        mode === "recover"
          ? { kind: "primary", step_key: execution.candidate.step_key, execution_id: execution.id }
          : { kind: "primary", step_key: execution.candidate.step_key, input_occurrence_ids: Object.values(execution.candidate.inputs).flat() };
    else return;
    launchingRef.current = true;
    setBusy(true);
    setError("");
    try {
      let instructions = prompt;
      if (effectiveHarness !== "no-harness" && !existing) {
        const copied: { name: string }[] = [];
        for (const image of imagesRef.current) {
          let name = savedImages.current.get(image.id);
          if (!name) {
            name = await addTaskAttachment(task.repo_path, task.slug, image.name, new Uint8Array(await image.file.arrayBuffer()));
            savedImages.current.set(image.id, name);
          }
          copied.push({ name });
        }
        instructions = buildPromptMessage(instructions, copied, taskAttachmentDir(task.repo_path, task.slug));
      }
      await onCreated(
        task,
        choice,
        effectiveHarness,
        effectiveHarness === "no-harness" || existing ? "" : model,
        effectiveHarness === "no-harness" || existing || !instructions ? undefined : instructions,
      );
    } catch (cause) {
      setError(String(cause));
    } finally {
      launchingRef.current = false;
      setBusy(false);
    }
  };

  return (
    <div
      className="createpage"
      onKeyDown={(event) => {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void launch();
      }}
    >
      {task && <SelectedTaskExecution key={taskId} task={task} onUpdate={updateExecution} />}
      <div className="createform createform-page">
        <h2 className="create-title">New session</h2>
        <label className="create-field">
          <span>Task</span>
          <span className="field-select">
            <select
              value={taskId}
              disabled={busy || decisionPending}
              onChange={(event) => {
                const next = event.target.value;
                void changeContext(() => setTaskId(next));
              }}
            >
              <option value="">Select task…</option>
              {tasks.map((item) => (
                <option key={taskKey(item)} value={taskKey(item)} disabled={!item.worktree}>
                  {item.name}
                  {allRepos ? ` — ${repoName(item.repo_path)}` : ""}
                  {!item.worktree ? " (worktree removed)" : ""}
                </option>
              ))}
            </select>
            <ChevronDown size={16} strokeWidth={1.5} aria-hidden="true" />
          </span>
        </label>
        <label className="create-field">
          <span>Session type</span>
          <span className="field-select">
            <select
              value={selection}
              disabled={!task || !exactTaskLoaded || busy || decisionPending}
              onChange={(event) => {
                const next = event.target.value;
                void changeContext(() => {
                  setSelection(next);
                  setModel("");
                });
              }}
            >
              {executionView && (
                <optgroup label={executionView.definition.title} disabled={!executionAvailable}>
                  {records.flatMap((record) => {
                    const title = executionView.definition.step.find((item) => item.key === record.candidate.step_key)?.title ?? record.candidate.step_key;
                    const options = [];
                    if (record.lifecycle === "queued")
                      options.push(
                        <option key={`existing:${record.id}`} value={`existing:${record.id}`}>
                          Start queued · {title} · {record.id}
                        </option>,
                      );
                    if (record.shutdown_confirmed && !record.receipt_id)
                      options.push(
                        <option key={`recover:${record.id}`} value={`recover:${record.id}`}>
                          Recover · {title} · {record.id}
                        </option>,
                      );
                    options.push(
                      <option key={`manual:${record.id}`} value={`manual:${record.id}`}>
                        Independent execution · {title} · binding {record.id}
                      </option>,
                    );
                    return options;
                  })}
                </optgroup>
              )}
              <option value="auxiliary">Auxiliary session (outside task graph)</option>
              {exactTaskLoaded && !selectionAvailable && (
                <option value={selection} disabled>
                  Selected execution is no longer available
                </option>
              )}
            </select>
            <ChevronDown size={16} strokeWidth={1.5} aria-hidden="true" />
          </span>
        </label>
        {executionView && <ExecutionAvailabilityNotice view={executionView} repo={task?.repo_path} />}
        {auxiliary && (
          <label className="create-field">
            <span>Auxiliary harness</span>
            <span className="field-select">
              <select
                value={harness}
                disabled={busy || decisionPending}
                onChange={(event) => {
                  const next = event.target.value;
                  void changeContext(() => setHarness(next));
                }}
              >
                <option value="no-harness">Terminal</option>
                <option value="vinculum">Vinculum</option>
              </select>
              <ChevronDown size={16} strokeWidth={1.5} aria-hidden="true" />
            </span>
          </label>
        )}
        {auxiliary && <p className="hint">Auxiliary sessions do not acquire graph execution claims or advance task progress.</p>}
        {execution && mode === "recover" && executionAvailable && (
          <p className="hint">The replacement session keeps this execution’s assignments and completion permission. It must report readiness again before the step can finish.</p>
        )}
        {execution && mode === "manual" && (
          <p className="hint">This independent execution uses the selected input occurrences. The daemon reserves new output paths; it does not complete the original execution.</p>
        )}
        {execution && !auxiliary && (
          <section className="execution-binding" aria-label="Execution binding">
            {execution.error && <InlineStatus tone="warning">{execution.error}</InlineStatus>}
            <div className="execution-row">
              <span>Execution</span>
              <p>
                {execution.id} · {execution.lifecycle} · Current owner {execution.owner_session_id}
              </p>
            </div>
            <div className="execution-row">
              <span>Bound inputs</span>
              <ul aria-label="Bound inputs">
                {Object.entries(execution.candidate.inputs).flatMap(([selector, ids]) =>
                  ids.map((id) => (
                    <li key={`${selector}:${id}`}>
                      <code>{selector}</code> ← <code>{executionView?.state.occurrences?.[id]?.relative_path ?? id}</code> · occurrence {id}
                    </li>
                  )),
                )}
              </ul>
            </div>
            <div className="execution-row">
              <span>Assigned outputs</span>
              <ul aria-label="Assigned outputs">
                {mode === "manual"
                  ? step?.outputs.map((output) => (
                      <li key={output.path}>
                        <code>{output.path}</code> · new assignment reserved on creation
                      </li>
                    ))
                  : execution.outputs.map((output) => (
                      <li key={output.relative_path}>
                        <code>{output.selector}</code> → <code>{output.relative_path}</code>
                      </li>
                    ))}
              </ul>
            </div>
          </section>
        )}
        {executionAvailable && records.length === 0 && <p className="hint">No eligible executions are reserved. Required graph inputs may be unsatisfied.</p>}
        {step && !auxiliary && (
          <details className="session-instructions">
            <summary>Retained step instructions</summary>
            <pre className="mono">{step.prompt}</pre>
          </details>
        )}
        {executionView && executionView.definition.step.length > 0 && !executionAvailable && auxiliary && (
          <details className="session-instructions">
            <summary>Retained playbook instructions</summary>
            {executionView.definition.step.map((savedStep) => (
              <section key={savedStep.key}>
                <h3>{savedStep.title}</h3>
                <pre className="mono">{savedStep.prompt}</pre>
              </section>
            ))}
          </details>
        )}
        {effectiveHarness !== "no-harness" && !existing && (
          <label className="create-field">
            <span>Model override (empty = authored precedence)</span>
            <ModelInput harness="vinculum" value={model} onChange={setModel} prefillRemembered={false} repoPath={task?.repo_path} onOpenPicker={() => setPickModel(true)} />
          </label>
        )}
        {pickModel && <ProviderSetupDialog mode="manual" initialTab="models" unsignedOpensAccounts repo={task?.repo_path} onPick={setModel} onClose={() => setPickModel(false)} />}
        <label className="create-field">
          <span>Working directory</span>
          <input className="field-input mono" value={task?.worktree || activeRepo} readOnly />
        </label>
        <label className="create-field">
          <span>Additional instructions</span>
          <textarea
            className="field-input"
            rows={8}
            value={prompt}
            disabled={effectiveHarness === "no-harness" || existing || busy || decisionPending}
            onChange={(event) => setPrompt(event.target.value)}
            onPaste={(event) => {
              if (effectiveHarness === "no-harness" || existing || launchingRef.current || decisionRef.current) return;
              const { added, errors, hasImage } = stagePastedImages(event.clipboardData, imagesRef.current);
              if (!hasImage) return;
              if (!event.clipboardData.getData("text/plain")) event.preventDefault();
              setPasteErrors(errors);
              if (added.length) updateImages([...imagesRef.current, ...added]);
            }}
          />
        </label>
        {images.map((image) => (
          <div key={image.id} className="attachment-row">
            {image.previewUnavailable ? (
              <span className="hint">Preview unavailable</span>
            ) : (
              <img
                className="attachment-thumbnail"
                src={image.previewUrl}
                alt={`Preview of ${image.name}`}
                onError={() => updateImages(imagesRef.current.map((item) => (item.id === image.id ? { ...item, previewUnavailable: true } : item)))}
              />
            )}
            <span className="attachment-row-name">{image.name}</span>
            <button
              type="button"
              className="btn ghost small"
              disabled={busy || decisionPending}
              aria-label={`Remove ${image.name}`}
              onClick={() => {
                URL.revokeObjectURL(image.previewUrl);
                updateImages(imagesRef.current.filter((item) => item.id !== image.id));
              }}
            >
              Remove
            </button>
          </div>
        ))}
        {pasteErrors.length > 0 && <InlineStatus tone="error">{pasteErrors.join("\n")}</InlineStatus>}
        {effectiveHarness !== "no-harness" && !existing && <p className="hint">Paste images into Additional instructions. Images are saved as task attachments when you launch.</p>}
        <p className="hint">
          Instructions supplement the retained step prompt. The daemon appends authoritative input/output assignments and completion rules. Existing queued sessions retain their
          recorded launch choices.
        </p>
        {executionError && (
          <InlineStatus tone="error" detail={executionError}>
            Could not load retained execution state. Session creation is unavailable.
          </InlineStatus>
        )}
        {error && (
          <InlineStatus tone="error" detail={error}>
            Could not create or start the session.
          </InlineStatus>
        )}
        <div className="create-actions">
          <button type="button" className="btn" disabled={disabled} onClick={() => void launch()}>
            {busy ? "Launching…" : "Launch"}
          </button>
          <button type="button" className="btn ghost" disabled={busy} onClick={onCancel}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
