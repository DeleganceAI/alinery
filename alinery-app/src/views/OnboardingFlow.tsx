import "../onboarding.css";
import { ArrowRight, Check, Coffee, Layers, ShieldCheck, Workflow, Zap } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ThinkingOrb } from "thinking-orbs";
import { ORB_SPEED } from "../Indicators";
import * as ipc from "../ipc";
import { BrandMark } from "../Logo";
import { ONBOARDING_STEPS, type OnboardingStepId, readSavedOnboardingStep, writeSavedOnboardingStep } from "../onboarding";
import { InlineStatus, ModelInput, repoName } from "../shared";
import { readEffectiveConfig, readRepoSettings, writeRepoOverrides } from "../sync/settings";
import { type WriteDraftArgs, writeDraftForRepo } from "../sync/tasks";
import { toast } from "../toast";
import type { AccountStatus, AppConfig, Config } from "../types";
import { FirstTask, type FirstTaskStatus } from "./FirstTask";

// `needle` pre-fills the accounts dialog search; it matches the host daemon's login row ids (`anthropic`, `openai-codex`, `xai`).
const PROVIDER_CARDS = [
  { name: "Claude", plan: "Claude Pro or Max", needle: "anthropic" },
  { name: "ChatGPT", plan: "Plus or Pro, via Codex", needle: "codex" },
  { name: "Grok", plan: "SuperGrok, via xAI", needle: "xai" },
  { name: "API keys", plan: "Any other provider", needle: "" },
] as const;

/** First run on a host: connect a provider, then pick what to do first. How playbooks work is its own guide (`PlaybookGuide`). */
export function OnboardingFlow({
  appConfig,
  initialStep,
  onChangeRepo,
  onAddFiles,
  onOpenProviderSetup,
  onCompleteToWorkspace,
  onBusy,
  providerSetupOpen = false,
}: {
  appConfig: AppConfig;
  initialStep?: OnboardingStepId;
  /** Leave onboarding for the setup screen, to run it against another repository. */
  onChangeRepo: () => void;
  /** Offer to add the project's files to its history. False when they still are not in it. */
  onAddFiles: () => Promise<boolean>;
  onOpenProviderSetup: (tab: "models" | "accounts", onPick?: (model: string) => void, preselect?: string) => void;
  onCompleteToWorkspace: () => void;
  onBusy?: (kind: "create" | null) => void;
  providerSetupOpen?: boolean;
}) {
  const [step, setStep] = useState<OnboardingStepId>(() => initialStep ?? readSavedOnboardingStep());
  const [taskStatus, setTaskStatus] = useState<FirstTaskStatus>(null);
  const draft = useRef<WriteDraftArgs | null>(null);
  const [repoConfig, setRepoConfig] = useState<Config | null>(null);
  const [defaultModel, setDefaultModel] = useState<string>("");
  const [modelError, setModelError] = useState("");
  const [probeTick, setProbeTick] = useState<number>(0);

  // Browser checkout refreshes on focus; the explicit flow owns refresh while pairing.
  const [account, setAccount] = useState<AccountStatus | null>(null);
  const [planStage, setPlanStage] = useState<"pairing" | "checking" | null>(null);
  const planBusyRef = useRef(false);
  const [planError, setPlanError] = useState("");
  useEffect(() => {
    if (step !== "provider") return;
    let cancelled = false;
    const load = (fetch: () => Promise<AccountStatus>) =>
      void fetch().then(
        (status) => {
          if (!cancelled) setAccount(status);
        },
        () => {},
      );
    load(ipc.accountStatus);
    const onFocus = () => {
      if (!planBusyRef.current) load(ipc.accountRefresh);
    };
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
    };
  }, [step]);

  // One click from nothing to billing: pair the desktop with a new or existing account in the
  // browser, then send that same signed-in browser to the plans page for checkout.
  const startFounderPlan = async () => {
    planBusyRef.current = true;
    setPlanStage(account?.signedIn ? "checking" : "pairing");
    setPlanError("");
    try {
      if (!account?.signedIn) setAccount(await ipc.accountSignIn());
      setPlanStage("checking");
      // Pairing saves credentials before billing status is known.
      const status = await ipc.accountRefresh();
      setAccount(status);
      if (!status.signedIn || status.unavailable) throw new Error("Couldn't check your plan. Please try again.");
      if (!status.paid) await ipc.accountOpenPlans();
    } catch (error) {
      if (!/cancelled/i.test(String(error))) setPlanError(String(error));
    } finally {
      planBusyRef.current = false;
      setPlanStage(null);
    }
  };

  // Read the repository model without creating a reserved setup process with no attached client.
  useEffect(() => {
    if (step !== "provider" || !appConfig.active_repo) return;
    let cancelled = false;
    setModelError("");
    setRepoConfig(null);

    void readEffectiveConfig(appConfig.active_repo)
      .then((cfg) => {
        if (cancelled) return;
        setRepoConfig(cfg);
        setDefaultModel(cfg.defaults?.model ?? "");
      })
      .catch((error) => {
        if (!cancelled) setModelError(String(error));
      });

    return () => {
      cancelled = true;
    };
  }, [step, appConfig.active_repo, probeTick]);

  const [direction, setDirection] = useState<"forward" | "back">("forward");
  const goToStep = (next: OnboardingStepId) => {
    setDirection(next === "provider" ? "back" : "forward");
    setStep(next);
    writeSavedOnboardingStep(next);
  };

  const handleCommitDefaultModel = (nextModel: string) => {
    setModelError("");
    setDefaultModel(nextModel);
    if (!appConfig.active_repo || !repoConfig) return;
    const trimmed = nextModel.trim();
    setRepoConfig({ ...repoConfig, defaults: { ...repoConfig.defaults, model: trimmed } });
    void readRepoSettings(appConfig.active_repo)
      .then(({ overrides, revision }) => writeRepoOverrides(appConfig.active_repo, { ...overrides, defaults: { ...overrides.defaults, model: trimmed || null } }, revision))
      .catch((error) => setModelError(String(error)));
  };

  const skip = () => {
    if (draft.current) writeDraftForRepo(draft.current).catch((error) => toast.error(`Couldn't save your first task as a draft. ${error}`));
    onCompleteToWorkspace();
  };

  const stepIndex = ONBOARDING_STEPS.findIndex((item) => item.id === step);

  return (
    <div className="view scroll onboarding-view" data-testid="onboarding-flow">
      <div className="onboarding-shell">
        <header className="onboarding-header">
          <div className="onboarding-brand">
            <BrandMark />
            <span className="onboarding-brand-name">Alinery</span>
            <span className="onboarding-brand-sep" aria-hidden="true">
              /
            </span>
            <span className="onboarding-step-counter">
              Step {ONBOARDING_STEPS[stepIndex].number} of 0{ONBOARDING_STEPS.length}
            </span>
          </div>

          <div className="onboarding-steps" role="tablist" aria-label="Onboarding steps">
            {ONBOARDING_STEPS.map((item, idx) => {
              const active = item.id === step;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  disabled={taskStatus !== null}
                  data-autofocus={active ? "" : undefined}
                  className={`onboarding-step-pill${active ? " active" : ""}${idx < stepIndex ? " completed" : ""}`}
                  onClick={() => goToStep(item.id)}
                >
                  <span className="onboarding-step-num">{item.number}</span>
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>

          <div className="onboarding-header-actions">
            <button type="button" className="btn ghost small" onClick={skip}>
              Skip to Home
            </button>
          </div>
        </header>

        <FirstTask
          key={appConfig.active_repo}
          repo={appConfig.active_repo}
          active={step === "kickoff"}
          providerSetupOpen={providerSetupOpen}
          onSignIn={() => onOpenProviderSetup("accounts")}
          onAddFiles={onAddFiles}
          draft={draft}
          status={taskStatus}
          setStatus={setTaskStatus}
          onBusy={onBusy}
          onStarted={onCompleteToWorkspace}
        />

        {step === "provider" && (
          <div className="onboarding-body onboarding-body-models" data-dir={direction} data-testid="onboarding-step-provider">
            <div className="onboarding-model-setup">
              <h2>Pick a provider</h2>
              <p className="onboarding-lede">Agents run on an AI provider you connect. Start with one; you can add more at any time.</p>

              <section className="onboarding-plan-card" aria-labelledby="onboarding-plan-title" data-testid="onboarding-founder-plan">
                <div className="onboarding-plan-head">
                  <div className="onboarding-plan-title">
                    <span className="pill onboarding-pill-success">
                      <Check size={12} aria-hidden="true" />
                      Recommended
                    </span>
                    <h3 id="onboarding-plan-title">Alinery Founder plan</h3>
                    <p className="onboarding-readiness-detail">
                      Support the open source devs behind the project and get $5 of AI credits every month, worth ~30M tokens of DeepSeek V4.1 Flash (~360M / year).
                    </p>
                  </div>
                  <div className="onboarding-plan-price">
                    $7.99
                    <small>
                      <Coffee size={12} aria-hidden="true" />a coffee a month
                    </small>
                  </div>
                </div>
                <ul className="onboarding-plan-features">
                  <li>
                    <Zap size={15} aria-hidden="true" />
                    <span>
                      <strong>~30M tokens a month</strong>
                      of DeepSeek V4.1 Flash. Kimi, GLM, and more available too
                    </span>
                  </li>
                  <li>
                    <ShieldCheck size={15} aria-hidden="true" />
                    <span>
                      <strong>Zero Data Retention</strong>
                      Alinery-hosted models never store your prompts or outputs
                    </span>
                  </li>
                  <li>
                    <Workflow size={15} aria-hidden="true" />
                    <span>
                      <strong>Made for playbooks</strong>
                      Fast and cheap enough to run most steps
                    </span>
                  </li>
                </ul>
                <div className="onboarding-plan-actions">
                  {account?.paid ? (
                    <>
                      <span className="pill onboarding-pill-success">
                        <Check size={12} aria-hidden="true" />
                        Active
                      </span>
                      <span className="onboarding-readiness-detail">Signed in as {account.email ?? "your Alinery account"}.</span>
                      <button type="button" className="btn ghost small" onClick={() => void ipc.accountOpen().catch((error) => setPlanError(String(error)))}>
                        Manage billing
                      </button>
                    </>
                  ) : planStage ? (
                    <>
                      <span className="pill">
                        <ThinkingOrb state="searching" size={20} speed={ORB_SPEED} />
                        {planStage === "pairing" ? "Waiting for the browser…" : "Checking your plan…"}
                      </span>
                      {planStage === "pairing" && (
                        <button type="button" className="btn ghost small" onClick={() => void ipc.accountCancelSignIn().catch(() => {})}>
                          Cancel
                        </button>
                      )}
                    </>
                  ) : (
                    <>
                      <button type="button" className="btn onboarding-plan-cta" onClick={() => void startFounderPlan()}>
                        {account?.signedIn ? "Subscribe" : "Get the Founder plan"}
                        <ArrowRight size={14} aria-hidden="true" />
                      </button>
                      <span className="onboarding-readiness-detail">
                        {account?.signedIn ? `Opens billing for ${account.email ?? "your account"}.` : "Create your account in the browser; checkout opens right after."}
                      </span>
                    </>
                  )}
                </div>
                {planError && (
                  <InlineStatus tone="error" detail={planError}>
                    Couldn't finish setting up the plan.
                  </InlineStatus>
                )}
              </section>

              <div className="onboarding-provider-section">
                <p>Already paying for an AI subscription? Connect it and use it here.</p>
                <div className="onboarding-provider-grid">
                  {PROVIDER_CARDS.map((card) => (
                    <button key={card.name} type="button" className="onboarding-provider-card" onClick={() => onOpenProviderSetup("accounts", undefined, card.needle)}>
                      <strong>{card.name}</strong>
                      <span>{card.plan}</span>
                      <span className="onboarding-provider-connect">
                        Connect
                        <ArrowRight size={13} aria-hidden="true" />
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="onboarding-readiness-stack">
                <div className="onboarding-readiness-card">
                  <div className="onboarding-readiness-row onboarding-model-row">
                    <div className="onboarding-readiness-title">
                      <Layers size={16} aria-hidden="true" />
                      <strong>Default model</strong>
                    </div>
                    <ModelInput
                      harness="vinculum"
                      repoPath={appConfig.active_repo}
                      value={defaultModel}
                      onChange={setDefaultModel}
                      onCommit={handleCommitDefaultModel}
                      onOpenPicker={() =>
                        onOpenProviderSetup("models", (model) => {
                          setDefaultModel(model);
                          handleCommitDefaultModel(model);
                        })
                      }
                      ariaLabel="Default repository model"
                      placeholder="Default model"
                    />
                  </div>
                  {modelError && (
                    <div>
                      <InlineStatus tone="error" detail={modelError}>
                        Couldn't load or save the repository model.
                      </InlineStatus>
                      <button type="button" className="btn ghost small" onClick={() => setProbeTick((value) => value + 1)}>
                        Retry model settings
                      </button>
                    </div>
                  )}
                  <p className="onboarding-readiness-detail">
                    Once a provider is connected, this is the model every playbook step in {repoName(appConfig.active_repo)} uses unless a step overrides it.{" "}
                    <button type="button" className="btn ghost small" onClick={onChangeRepo}>
                      Change repository
                    </button>
                  </p>
                </div>
              </div>
            </div>
          </div>
        )}

        {step === "provider" && (
          <footer className="onboarding-footer">
            <div className="onboarding-footer-left" />
            <div className="onboarding-footer-right">
              <button type="button" className="btn" onClick={() => goToStep("kickoff")}>
                Continue
                <ArrowRight size={15} aria-hidden="true" />
              </button>
            </div>
          </footer>
        )}
      </div>
    </div>
  );
}
