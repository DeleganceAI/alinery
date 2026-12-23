import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APPEARANCE } from "../appearance";
import * as ipc from "../ipc";
import { ONBOARDING_STEPS, readSavedOnboardingStep, writeSavedOnboardingStep } from "../onboarding";
import type { AppConfig, RepoOverrides } from "../types";
import { OnboardingFlow } from "./OnboardingFlow";

const settingsMocks = vi.hoisted(() => ({ readEffectiveConfig: vi.fn(), readRepoSettings: vi.fn(), writeRepoOverrides: vi.fn() }));
vi.mock("../sync/settings", async (actual) => ({ ...(await actual<typeof import("../sync/settings")>()), ...settingsMocks }));
vi.mock("../sync/playbooks", async () => ({ readPlaybook: (await import("../test/bundledPlaybook")).bundledPlaybook }));
vi.mock("../sync/providers", () => ({ providerCatalog: async () => ({ models: [] }), listModels: async () => ["anthropic/claude-sonnet-4-5"] }));
vi.mock("../WindowChrome", () => ({
  ResizeHandles: () => null,
  WindowControls: () => null,
  useWindowFullscreen: () => false,
}));

const baseConfig: AppConfig = {
  active_repo: "/Users/dev/project",
  known_repos: ["/Users/dev/project"],
  appearance: DEFAULT_APPEARANCE,
};

beforeEach(() => {
  window.localStorage.clear();
  settingsMocks.readEffectiveConfig.mockResolvedValue({
    notifications: {
      enabled: true,
      sound: true,
      bounce: false,
      banner: true,
      dock_badge: true,
      dock_badge_input_waits: true,
      dock_badge_approval_waits: true,
      dock_badge_failures: true,
      dock_badge_completions: true,
    },
    github: { token: "" },
    defaults: { harness: "vinculum", model: "anthropic/claude-sonnet-4-5", playbook: { scope: "bundled", key: "superdevelop" }, draft_autosave: true },
    provenance: {
      github_token: "global",
      defaults: {
        harness: "global",
        model: "global",
        thinking: "global",
        playbook: "global",
        draft_autosave: "global",
      },
    },
    backup: {
      destination: "",
      enabled: false,
      retention: 5,
      trigger_pre_archive: false,
      trigger_post_artifact_change: false,
      trigger_post_push_commit: false,
    },
    telemetry: { enabled: false, prompted: false, install_id: "", endpoint: "" },
  });
  vi.spyOn(ipc, "readModelFavorites").mockResolvedValue([]);
  vi.spyOn(ipc, "accountStatus").mockResolvedValue({ signedIn: false, email: null, plan: null, paid: false, unavailable: false });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

describe("onboarding step persistence", () => {
  it("persists the step and rejects prototype keys", () => {
    expect(readSavedOnboardingStep()).toBe("provider");
    expect(ONBOARDING_STEPS.map((step) => step.id)).toEqual(["provider", "kickoff"]);

    writeSavedOnboardingStep("kickoff");
    expect(readSavedOnboardingStep()).toBe("kickoff");

    // The playbook pages are their own guide now: a run saved on one resumes after the provider.
    for (const retired of ["goal", "overview", "learn", "agents", "playbooks", "launch"]) {
      window.localStorage.setItem("alinery.onboardingStep.v1", retired);
      expect(readSavedOnboardingStep()).toBe("kickoff");
    }
    for (const unknown of ["models", "workspace", "toString"]) {
      window.localStorage.setItem("alinery.onboardingStep.v1", unknown);
      expect(readSavedOnboardingStep()).toBe("provider");
    }
  });
});

describe("OnboardingFlow", () => {
  const flowProps = () => ({
    appConfig: baseConfig,
    onChangeRepo: vi.fn(),
    onAddFiles: vi.fn(),
    onOpenProviderSetup: vi.fn(),
    onCompleteToWorkspace: vi.fn(),
  });

  it.each(["openai/private-deployment", ""])("preserves unrelated repository overrides when choosing model %j", async (model) => {
    const effective = await settingsMocks.readEffectiveConfig(baseConfig.active_repo);
    const original: RepoOverrides = {
      github: { token: "repository-credential-fixture" },
      defaults: { thinking: "high", playbook: { scope: "repo", key: "custom" }, draft_autosave: false },
      backup: { destination: "/backup", enabled: false, retention: 13 },
    };
    let persisted = structuredClone(original);
    settingsMocks.readRepoSettings.mockResolvedValue({ overrides: original, effective, revision: 3n });
    let sentRevision: bigint | undefined;
    settingsMocks.writeRepoOverrides.mockImplementation(async (_repo: string, overrides: RepoOverrides, revision?: bigint) => {
      persisted = structuredClone(overrides);
      sentRevision = revision;
      return undefined;
    });
    let pick: ((value: string) => void) | undefined;
    render(
      <OnboardingFlow
        appConfig={baseConfig}
        initialStep="provider"
        onChangeRepo={vi.fn()}
        onAddFiles={vi.fn()}
        onOpenProviderSetup={(_tab, onPick) => {
          pick = onPick;
        }}
        onCompleteToWorkspace={vi.fn()}
      />,
    );
    await waitFor(() => expect(screen.getByLabelText("Default repository model")).toHaveProperty("value", effective.defaults.model));
    fireEvent.click(screen.getByRole("combobox", { name: "Default repository model" }));
    act(() => pick?.(model));
    await waitFor(() => expect(persisted.defaults.model).toBe(model || null));
    expect(persisted.github).toEqual(original.github);
    expect(persisted.backup).toEqual(original.backup);
    expect(persisted.defaults).toEqual({ ...original.defaults, model: model || null });
    expect(sentRevision).toBe(3n);
  });

  it("takes a signed-out user from the Founder plan card to sign-in and then billing", async () => {
    const signIn = vi.spyOn(ipc, "accountSignIn").mockResolvedValue({ signedIn: true, email: "dev@example.com", plan: null, paid: false, unavailable: false });
    const refresh = vi.spyOn(ipc, "accountRefresh").mockResolvedValue({ signedIn: true, email: "dev@example.com", plan: null, paid: false, unavailable: false });
    const openPlans = vi.spyOn(ipc, "accountOpenPlans").mockResolvedValue(undefined);
    const onOpenProviderSetup = vi.fn();
    render(
      <OnboardingFlow
        appConfig={baseConfig}
        initialStep="provider"
        onChangeRepo={vi.fn()}
        onAddFiles={vi.fn()}
        onOpenProviderSetup={onOpenProviderSetup}
        onCompleteToWorkspace={vi.fn()}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Get the Founder plan" }));
    await waitFor(() => expect(openPlans).toHaveBeenCalledTimes(1));
    expect(signIn).toHaveBeenCalledTimes(1);
    expect(refresh).toHaveBeenCalledTimes(1);
    // Paired but unpaid: the card now offers checkout directly, no second sign-in.
    expect(await screen.findByRole("button", { name: "Subscribe" })).toBeTruthy();
    expect(screen.getByText("Opens billing for dev@example.com.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /^Claude/ }));
    expect(onOpenProviderSetup).toHaveBeenLastCalledWith("accounts", undefined, "anthropic");
  });

  it.each([false, true])("refreshes a paid subscriber before offering billing (already signed in: %s)", async (signedIn) => {
    const paired = { signedIn: true, email: "subscriber@example.com", plan: null, paid: false, unavailable: false };
    if (signedIn) vi.mocked(ipc.accountStatus).mockResolvedValue(paired);
    const signIn = vi.spyOn(ipc, "accountSignIn").mockResolvedValue(paired);
    const paid = { ...paired, plan: "founder", paid: true };
    let finishRefresh!: (status: typeof paid) => void;
    const refresh = vi.spyOn(ipc, "accountRefresh").mockReturnValue(new Promise((resolve) => (finishRefresh = resolve)));
    const openPlans = vi.spyOn(ipc, "accountOpenPlans").mockResolvedValue(undefined);
    render(<OnboardingFlow {...flowProps()} initialStep="provider" />);
    fireEvent.click(await screen.findByRole("button", { name: signedIn ? "Subscribe" : "Get the Founder plan" }));
    await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    expect(openPlans).not.toHaveBeenCalled();
    expect(screen.getByText("Checking your plan…")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    await act(async () => finishRefresh(paid));
    expect(await screen.findByText("Active")).toBeTruthy();
    expect(signIn).toHaveBeenCalledTimes(signedIn ? 0 : 1);
    expect(openPlans).not.toHaveBeenCalled();
  });

  it("still lets users cancel browser pairing before checking their plan", async () => {
    let cancel!: (error: Error) => void;
    vi.spyOn(ipc, "accountSignIn").mockReturnValue(new Promise((_resolve, reject) => (cancel = reject)));
    const cancelSignIn = vi.spyOn(ipc, "accountCancelSignIn").mockImplementation(async () => cancel(new Error("Sign-in cancelled")));
    const refresh = vi.spyOn(ipc, "accountRefresh");
    const openPlans = vi.spyOn(ipc, "accountOpenPlans");
    render(<OnboardingFlow {...flowProps()} initialStep="provider" />);
    fireEvent.click(await screen.findByRole("button", { name: "Get the Founder plan" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(await screen.findByRole("button", { name: "Get the Founder plan" })).toBeTruthy();
    expect(cancelSignIn).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
    expect(openPlans).not.toHaveBeenCalled();
  });

  it.each(["unavailable", "signed out", "request failed"])("keeps billing closed when the plan refresh is %s", async (outcome) => {
    const paired = { signedIn: true, email: "subscriber@example.com", plan: null, paid: false, unavailable: false };
    vi.spyOn(ipc, "accountSignIn").mockResolvedValue(paired);
    const refresh = vi.spyOn(ipc, "accountRefresh").mockImplementation(async () => {
      if (outcome === "request failed") throw new Error("Plan service offline");
      return { ...paired, signedIn: outcome !== "signed out", unavailable: outcome === "unavailable" };
    });
    const openPlans = vi.spyOn(ipc, "accountOpenPlans").mockResolvedValue(undefined);
    render(<OnboardingFlow {...flowProps()} initialStep="provider" />);
    fireEvent.click(await screen.findByRole("button", { name: "Get the Founder plan" }));
    expect(await screen.findByText(outcome === "request failed" ? /Plan service offline/ : /Couldn't check your plan/)).toBeTruthy();
    expect(openPlans).not.toHaveBeenCalled();
    refresh.mockResolvedValue({ ...paired, plan: "founder", paid: true });
    fireEvent.click(screen.getByRole("button", { name: outcome === "signed out" ? "Get the Founder plan" : "Subscribe" }));
    expect(await screen.findByText("Active")).toBeTruthy();
    expect(openPlans).not.toHaveBeenCalled();
  });

  it("asks for a provider first, with subscriptions and API keys one click away", async () => {
    const props = flowProps();
    render(<OnboardingFlow {...props} initialStep="provider" />);
    fireEvent.click(screen.getByRole("button", { name: /^API keys/ }));
    expect(props.onOpenProviderSetup).toHaveBeenCalledWith("accounts", undefined, "");
    expect(screen.getByRole("heading", { name: "Pick a provider" })).toBeTruthy();
    await act(async () => {});
  });

  it("previews the chosen playbook before sign-in, returns by the provider pill and skips explicitly", async () => {
    const props = flowProps();
    render(<OnboardingFlow {...props} />);
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["01Provider", "02First task"]);
    expect(screen.getByTestId("onboarding-step-provider")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Change repository" }));
    expect(props.onChangeRepo).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByTestId("onboarding-step-kickoff")).toBeTruthy();
    expect(readSavedOnboardingStep()).toBe("kickoff");
    expect(await screen.findByRole("heading", { name: "What do you want to do first?" })).toBeTruthy();
    expect(await screen.findAllByRole("radio")).toHaveLength(4);
    fireEvent.click(screen.getByRole("radio", { name: /^Fix something/ }));
    expect(screen.getByRole("region", { name: "Bug Hunting, 5 steps" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Sign in to a provider" }));
    expect(props.onOpenProviderSetup).toHaveBeenLastCalledWith("accounts");
    expect(props.onCompleteToWorkspace).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Skip to Home" })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: /Provider/ }));
    expect(screen.getByTestId("onboarding-step-provider")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Skip to Home" }));
    expect(props.onCompleteToWorkspace).toHaveBeenCalledOnce();
    await act(async () => {});
  });
});
