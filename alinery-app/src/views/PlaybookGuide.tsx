import "../onboarding.css";
import { ArrowRight, Pause, Play, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { BrandMark } from "../Logo";
import { CURATED_PLAYBOOK_ARCHETYPES, PLAYBOOK_GUIDE_STEPS, type PlaybookGuideStepId, type StarterTaskPreset } from "../onboarding";
import { PlaybookRing, PlaybookRingMark, RingReadout } from "../PlaybookRing";
import { InlineStatus, samePlaybookRef } from "../shared";
import { NoLibraryHost, readPlaybook } from "../sync/playbooks";
import type { AppConfig, NormalizedPlaybook, PlaybookRef } from "../types";
import { LearnPlaybooks, PlaybookOverview, StepAgentsLesson } from "./PlaybookLessons";

const INPUT_MODE_LABELS: Record<"single" | "each" | "complete", string> = {
  single: "single",
  each: "each — spawns parallel sessions",
  complete: "complete — waits for all upstream outputs",
};
const EMPTY_STEPS: NormalizedPlaybook["step"] = [];
const EXAMPLE_ARCHETYPES = CURATED_PLAYBOOK_ARCHETYPES.filter((item) => item.reference.key !== "build-playbook");
const BUILD_ARCHETYPE = CURATED_PLAYBOOK_ARCHETYPES.find((item) => item.reference.key === "build-playbook");
/** "How playbooks work": what a playbook is, its parts, the agent behind each step, and the starter library. Opened from the Playbooks page. */
export function PlaybookGuide({
  appConfig,
  initialStep = "overview",
  onClose,
  onOpenCreateWithPlaybook,
}: {
  appConfig: AppConfig;
  initialStep?: PlaybookGuideStepId;
  onClose: () => void;
  onOpenCreateWithPlaybook: (playbook: PlaybookRef, preset?: StarterTaskPreset) => void;
}) {
  const [step, setStep] = useState<PlaybookGuideStepId>(initialStep);
  const [selectedArchetypeKey, setSelectedArchetypeKey] = useState<string>(CURATED_PLAYBOOK_ARCHETYPES[0].reference.key);
  const [liveDefinitions, setLiveDefinitions] = useState<Record<string, NormalizedPlaybook>>({});
  const [definitionErrors, setDefinitionErrors] = useState<Record<string, string>>({});
  const [definitionRefresh, setDefinitionRefresh] = useState(0);
  const [selectedStepKey, setSelectedStepKey] = useState<string | null>(null);
  const [simStepIndex, setSimStepIndex] = useState<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [demoRevision, setDemoRevision] = useState(0);
  const demoClock = useRef({ key: "", elapsed: 0 });
  const selectionFromKeyboard = useRef(false);
  const [reducedMotion, setReducedMotion] = useState(() => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false);

  useEffect(() => {
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!media) return;
    const update = () => setReducedMotion(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  const selectedArchetype = useMemo(
    () => CURATED_PLAYBOOK_ARCHETYPES.find((item) => item.reference.key === selectedArchetypeKey) ?? CURATED_PLAYBOOK_ARCHETYPES[0],
    [selectedArchetypeKey],
  );
  // The bundled catalog is readable before repository selection; previews use its actual definitions.
  useEffect(() => {
    let cancelled = false;
    setDefinitionErrors({});
    void Promise.all(
      CURATED_PLAYBOOK_ARCHETYPES.map(async ({ reference }) => {
        try {
          const scoped = await readPlaybook(reference, appConfig.active_repo || undefined);
          return { key: reference.key, definition: scoped.definition, error: "" };
        } catch (error) {
          // Before any repository is open there is no daemon to read the bundled playbooks from: say so, not "NoLibraryHost: ...".
          return { key: reference.key, definition: null, error: error instanceof NoLibraryHost ? error.message : String(error) };
        }
      }),
    ).then((results) => {
      if (cancelled) return;
      const definitions: Record<string, NormalizedPlaybook> = {};
      const errors: Record<string, string> = {};
      for (const result of results) {
        if (result.definition) definitions[result.key] = result.definition;
        else errors[result.key] = result.error;
      }
      setLiveDefinitions(definitions);
      setDefinitionErrors(errors);
    });
    return () => {
      cancelled = true;
    };
  }, [appConfig.active_repo, definitionRefresh]);

  const activePlaybook = liveDefinitions[selectedArchetype.reference.key] ?? null;
  const playbookSteps = activePlaybook?.step ?? EMPTY_STEPS;

  // Ensure selectedStepKey always belongs to activePlaybook
  useEffect(() => {
    if (!playbookSteps.some((s) => s.key === selectedStepKey)) {
      setSelectedStepKey(playbookSteps[0]?.key ?? null);
    }
  }, [playbookSteps, selectedStepKey]);

  const [direction, setDirection] = useState<"forward" | "back">("forward");
  const goToStep = (next: PlaybookGuideStepId) => {
    const from = PLAYBOOK_GUIDE_STEPS.findIndex((item) => item.id === step);
    const to = PLAYBOOK_GUIDE_STEPS.findIndex((item) => item.id === next);
    setDirection(to < from ? "back" : "forward");
    setStep(next);
  };

  const handleSelectArchetype = (key: string, fromKeyboard = false) => {
    selectionFromKeyboard.current = fromKeyboard;
    setSelectedArchetypeKey(key);
    const nextDef = liveDefinitions[key];
    setSelectedStepKey(nextDef?.step[0]?.key ?? null);
    setSimStepIndex(0);
    if (key === selectedArchetypeKey) setDemoRevision((value) => value + 1);
    setPlaying(!reducedMotion && !fromKeyboard);
  };

  const currentSimStep = simStepIndex !== null && simStepIndex < playbookSteps.length ? playbookSteps[simStepIndex] : null;
  const simDuration = simStepIndex !== null && simStepIndex >= playbookSteps.length ? 2800 : currentSimStep?.auto_advance_default ? 2600 : 3800;
  // This preview only changes local state; real checkpoint approval remains explicit.
  useEffect(() => {
    setDemoRevision((value) => value + 1);
    setSimStepIndex(playbookSteps.length ? 0 : null);
    setSelectedStepKey(playbookSteps[0]?.key ?? null);
    setPlaying(step === "playbooks" && !reducedMotion && !selectionFromKeyboard.current);
    selectionFromKeyboard.current = false;
  }, [step, appConfig.active_repo, selectedArchetypeKey, playbookSteps, reducedMotion]);

  useEffect(() => {
    if (step !== "playbooks" || !playing || simStepIndex === null || playbookSteps.length === 0) return;
    const complete = simStepIndex >= playbookSteps.length;
    const key = `${demoRevision}:${simStepIndex}`;
    if (demoClock.current.key !== key) demoClock.current = { key, elapsed: 0 };
    const clock = demoClock.current;
    const startedAt = performance.now();
    const timer = window.setTimeout(
      () => {
        const next = complete ? 0 : simStepIndex + 1;
        setSimStepIndex(next);
        if (playbookSteps[next]) setSelectedStepKey(playbookSteps[next].key);
      },
      Math.max(0, simDuration - clock.elapsed),
    );
    return () => {
      window.clearTimeout(timer);
      clock.elapsed = Math.min(simDuration, clock.elapsed + performance.now() - startedAt);
    };
  }, [step, appConfig.active_repo, selectedArchetypeKey, playing, simStepIndex, simDuration, playbookSteps, demoRevision]);

  const stepIndex = PLAYBOOK_GUIDE_STEPS.findIndex((item) => item.id === step);
  const currentStepMeta = PLAYBOOK_GUIDE_STEPS[stepIndex] ?? PLAYBOOK_GUIDE_STEPS[0];
  const selectedStepIndex = Math.max(
    0,
    playbookSteps.findIndex((s) => s.key === selectedStepKey),
  );
  const selectedStep = playbookSteps[selectedStepIndex] ?? playbookSteps[0];

  const demoComplete = simStepIndex !== null && simStepIndex >= playbookSteps.length;
  const simStatusCopy = (() => {
    if (demoComplete && playing) return "Every step is complete. The preview will loop again.";
    if (!selectedStep) return "Select a step to see how work moves through the playbook.";
    if (!selectedStep.auto_advance_default) return "Real runs wait for your approval. This preview continues automatically.";
    if (selectedStep.inputs.some((input) => input.mode === "each")) return "Each matching artifact starts a parallel session. Their results feed the next step.";
    if (selectedStep.inputs.some((input) => input.mode === "complete")) return "This step waits for every upstream result before bringing the work together.";
    return "The agent creates an artifact, then hands the work to the next step.";
  })();

  return (
    <div className="view scroll onboarding-view" data-testid="playbook-guide">
      <div className="onboarding-shell">
        <header className="onboarding-header">
          <div className="onboarding-brand">
            <BrandMark />
            <span className="onboarding-brand-name">How playbooks work</span>
            <span className="onboarding-brand-sep" aria-hidden="true">
              /
            </span>
            <span className="onboarding-step-counter">
              Step {currentStepMeta.number} of 0{PLAYBOOK_GUIDE_STEPS.length}
            </span>
          </div>

          <div className="onboarding-steps" role="tablist" aria-label="Guide pages">
            {PLAYBOOK_GUIDE_STEPS.map((item, idx) => {
              const active = item.id === step;
              const completed = idx < stepIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-autofocus={active ? "" : undefined}
                  className={`onboarding-step-pill${active ? " active" : ""}${completed ? " completed" : ""}`}
                  onClick={() => goToStep(item.id)}
                >
                  <span className="onboarding-step-num">{item.number}</span>
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>

          <div className="onboarding-header-actions">
            <button type="button" className="btn ghost small" onClick={onClose}>
              Close
            </button>
          </div>
        </header>

        {step === "playbooks" && (
          <div className="onboarding-body onboarding-body-playbooks" data-dir={direction} data-testid="onboarding-step-playbooks">
            <div className="onboarding-playbook-rail">
              <h2>Choose a playbook to start with</h2>

              <div
                className="onboarding-archetype-list"
                role="radiogroup"
                aria-label="Explore starter playbooks"
                onKeyDown={(event) => {
                  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
                  event.preventDefault();
                  const currentIdx = EXAMPLE_ARCHETYPES.findIndex((item) => item.reference.key === selectedArchetypeKey);
                  const delta = event.key === "ArrowDown" ? 1 : -1;
                  const nextIdx =
                    event.key === "Home"
                      ? 0
                      : event.key === "End"
                        ? EXAMPLE_ARCHETYPES.length - 1
                        : currentIdx < 0
                          ? delta === 1
                            ? 0
                            : EXAMPLE_ARCHETYPES.length - 1
                          : (currentIdx + delta + EXAMPLE_ARCHETYPES.length) % EXAMPLE_ARCHETYPES.length;
                  handleSelectArchetype(EXAMPLE_ARCHETYPES[nextIdx].reference.key, true);
                  event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]')[nextIdx]?.focus();
                }}
              >
                {EXAMPLE_ARCHETYPES.map((archetype) => {
                  const selected = samePlaybookRef(archetype.reference, selectedArchetype.reference);
                  const def = liveDefinitions[archetype.reference.key];
                  return (
                    <button
                      key={archetype.reference.key}
                      type="button"
                      role="radio"
                      aria-checked={selected}
                      tabIndex={selected ? 0 : -1}
                      className={`onboarding-archetype-card${selected ? " selected" : ""}`}
                      onClick={() => handleSelectArchetype(archetype.reference.key)}
                    >
                      <div className="onboarding-archetype-top">
                        {def && <PlaybookRingMark steps={def.step} />}
                        <strong>{def?.title ?? archetype.title}</strong>
                        {def && <span className="onboarding-step-count">{def.step.length} steps</span>}
                      </div>
                      <span className="onboarding-card-detail">
                        <span>{archetype.checkpointNote}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
              {BUILD_ARCHETYPE && (
                <button
                  type="button"
                  className="onboarding-archetype-card onboarding-build-card"
                  onClick={() => onOpenCreateWithPlaybook(BUILD_ARCHETYPE.reference, BUILD_ARCHETYPE.starterPreset)}
                >
                  <div className="onboarding-archetype-top">
                    <Plus size={18} strokeWidth={1.5} aria-hidden="true" />
                    <strong>Build your own playbook</strong>
                  </div>
                </button>
              )}
            </div>

            {activePlaybook ? (
              <div className="onboarding-playbook-stage">
                <div className="onboarding-sim-bar">
                  <div className="onboarding-sim-title">
                    <span className="onboarding-step-ordinal">{selectedStep ? `Step ${selectedStepIndex + 1} of ${playbookSteps.length}` : "Playbook preview"}</span>
                    <h3>{demoComplete && playing ? "Demo complete" : (selectedStep?.title ?? activePlaybook.title)}</h3>
                  </div>
                  <button
                    type="button"
                    className="onboarding-demo-toggle"
                    onClick={() => {
                      if (!playing && currentSimStep) setSelectedStepKey(currentSimStep.key);
                      setPlaying((value) => !value);
                    }}
                    disabled={!playbookSteps.length}
                  >
                    {playing ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
                    {playing ? "Pause demo" : "Resume demo"}
                  </button>
                  <p className="onboarding-sim-copy">{simStatusCopy}</p>
                </div>

                <div className="onboarding-graph-frame">
                  <PlaybookRing
                    key={activePlaybook.key}
                    steps={playbookSteps}
                    label={`${activePlaybook.title} ring`}
                    selectedStepKey={selectedStep?.key ?? null}
                    onSelectStep={(key) => {
                      setPlaying(false);
                      setSelectedStepKey(key);
                    }}
                  >
                    {/* The bar above names the step being shown; the centre keeps the playbook at rest. */}
                    <RingReadout title={activePlaybook.title} steps={playbookSteps} activeKey={null} />
                  </PlaybookRing>
                </div>

                {selectedStep && (
                  <section className="onboarding-step-inspector" aria-label={`${selectedStep.title} step contract`} data-animated={(playing && !reducedMotion) || undefined}>
                    <div className="onboarding-step-content" key={`${activePlaybook.key}:${selectedStep.key}`}>
                      <div className="onboarding-step-inspector-header">
                        <div className="onboarding-step-inspector-title">
                          <span className="onboarding-step-ordinal">Step 0{selectedStepIndex + 1}</span>
                          <h3>{selectedStep.title}</h3>
                        </div>
                        <div className="onboarding-step-badges">
                          <span className={`pill ${selectedStep.auto_advance_default ? "onboarding-pill-accent" : "onboarding-pill-warning"}`}>
                            {selectedStep.auto_advance_default ? "Auto-advances" : "Human checkpoint"}
                          </span>
                          <span className="onboarding-step-kind">{selectedStep.is_coding_step ? "Code changes" : "Artifact work"}</span>
                        </div>
                      </div>

                      <div className="onboarding-contract-grid">
                        <div className="onboarding-contract-col">
                          <h4>Reads (inputs)</h4>
                          {selectedStep.inputs.length > 0 ? (
                            <ul className="onboarding-contract-list">
                              {selectedStep.inputs.map((input) => (
                                <li key={`${input.path}:${input.mode}`}>
                                  <code>{input.path}</code>
                                  {input.mode !== "single" && <span className="pill">{INPUT_MODE_LABELS[input.mode]}</span>}
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p className="onboarding-contract-empty">Reads initial task ticket (ticket.md)</p>
                          )}
                        </div>
                        <div className="onboarding-contract-col">
                          <h4>Writes (outputs)</h4>
                          {selectedStep.outputs.length > 0 ? (
                            <ul className="onboarding-contract-list">
                              {selectedStep.outputs.map((output) => (
                                <li key={output.path}>
                                  <code>{output.path}</code>
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p className="onboarding-contract-empty">No declared output artifacts</p>
                          )}
                        </div>
                      </div>

                      <details className="onboarding-prompt-preview">
                        <summary>View step prompt instructions</summary>
                        <p className="onboarding-artifact-path">Step: {selectedStep.key} · Artifacts: .alinery/tasks/&lt;slug&gt;/artifacts/</p>
                        <pre>{selectedStep.prompt}</pre>
                      </details>
                    </div>
                  </section>
                )}
              </div>
            ) : (
              <div className="onboarding-playbook-stage">
                {definitionErrors[selectedArchetype.reference.key] ? (
                  <>
                    <InlineStatus tone="error" detail={definitionErrors[selectedArchetype.reference.key]}>
                      Couldn't load the playbook preview.
                    </InlineStatus>
                    <button type="button" className="btn small" onClick={() => setDefinitionRefresh((value) => value + 1)}>
                      Retry preview
                    </button>
                  </>
                ) : (
                  <p role="status">Loading playbook preview…</p>
                )}
              </div>
            )}
          </div>
        )}

        {step === "overview" && (
          <div className="onboarding-body onboarding-body-overview" data-dir={direction} data-testid="onboarding-step-overview">
            <PlaybookOverview playbook={liveDefinitions["academic-survey"] ?? null} />
          </div>
        )}

        {step === "learn" && (
          <div className="onboarding-body onboarding-body-learn" data-dir={direction} data-testid="onboarding-step-learn">
            <LearnPlaybooks />
          </div>
        )}

        {step === "agents" && (
          <div className="onboarding-body onboarding-body-agents" data-dir={direction} data-testid="onboarding-step-agents">
            <StepAgentsLesson
              playbook={liveDefinitions["academic-survey"] ?? null}
              error={definitionErrors["academic-survey"]}
              onRetry={() => setDefinitionRefresh((value) => value + 1)}
            />
          </div>
        )}

        <footer className="onboarding-footer">
          <div className="onboarding-footer-left">
            {stepIndex > 0 && (
              <button type="button" className="btn ghost" onClick={() => goToStep(PLAYBOOK_GUIDE_STEPS[stepIndex - 1].id)}>
                Back
              </button>
            )}
          </div>
          <div className="onboarding-footer-right">
            {step === "playbooks" && (
              <button
                type="button"
                className="btn ghost"
                onClick={() => {
                  if (BUILD_ARCHETYPE) onOpenCreateWithPlaybook(BUILD_ARCHETYPE.reference, BUILD_ARCHETYPE.starterPreset);
                }}
                disabled={!BUILD_ARCHETYPE}
              >
                Build a new playbook
              </button>
            )}
            <button
              type="button"
              className="btn"
              onClick={() => {
                const next = PLAYBOOK_GUIDE_STEPS[stepIndex + 1];
                if (next) goToStep(next.id);
                else onOpenCreateWithPlaybook(selectedArchetype.reference);
              }}
            >
              {step === "playbooks" ? "Use this playbook" : "Continue"}
              <ArrowRight size={15} aria-hidden="true" />
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
