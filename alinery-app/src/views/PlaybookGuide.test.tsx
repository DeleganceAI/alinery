import { readFileSync } from "node:fs";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APPEARANCE } from "../appearance";
import * as ipc from "../ipc";
import { CURATED_PLAYBOOK_ARCHETYPES, ONBOARDING_GOALS } from "../onboarding";
import * as sessions from "../sync/sessions";
import * as tasks from "../sync/tasks";
import { fakeBoard } from "../test/boardHooks";
import type { AppConfig, BoardTask, NormalizedPlaybook, NormalizedStep, PlaybookRef, ScopedPlaybook } from "../types";
import { Grid } from "./Grid";
import { PlaybookGuide } from "./PlaybookGuide";
import { ANNOTATED_STEP, PROMPT_NOTES } from "./PlaybookLessons";

const settingsMocks = vi.hoisted(() => ({ readEffectiveConfig: vi.fn(), readRepoSettings: vi.fn(), writeRepoOverrides: vi.fn() }));
vi.mock("../recommendedPlaybook", async () => (await import("../test/recommendedPlaybook")).recommendedPlaybookFixture());
vi.mock("../sync/settings", async (actual) => ({ ...(await actual<typeof import("../sync/settings")>()), ...settingsMocks }));
const playbookMock = vi.hoisted(() => ({ readPlaybook: vi.fn<(reference: PlaybookRef) => Promise<ScopedPlaybook>>() }));
vi.mock("../sync/playbooks", async (actual) => ({ ...(await actual<typeof import("../sync/playbooks")>()), ...playbookMock }));
vi.mock("../sync/git", () => ({ listTaskPullRequests: async () => ({}) }));
vi.mock("../sync/providers", () => ({ listModels: async () => ["anthropic/claude-sonnet-4-5"] }));
vi.mock("../sync/board", async (actual) => (await import("../test/boardHooks")).boardHooks(await actual()));
vi.mock("../sync/execution", async (actual) => (await import("../test/executionFeed")).executionHooks(await actual()));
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

function previewDefinition(key: string, title: string): NormalizedPlaybook {
  const step = (name: string, autoAdvance = true): NormalizedStep => ({
    key: name.toLowerCase().replace(/ /g, "-"),
    title: name,
    short: name,
    is_coding_step: false,
    auto_advance_default: autoAdvance,
    inputs: [],
    outputs: [{ path: `${name.toLowerCase()}.md` }],
    model: "",
    harness: "vinculum",
    prompt: "",
  });
  const steps =
    key === "academic-survey"
      ? [
          { ...step("Queries"), outputs: [{ path: "query-*.md" }] },
          { ...step("Gather Candidate Sources"), inputs: [{ path: "query-*.md", mode: "each" as const }], outputs: [{ path: "source-*.md" }] },
          { ...step("Deduplicate and Dispatch Sources"), inputs: [{ path: "source-*.md", mode: "complete" as const }] },
        ]
      : [step("Clarify"), step("Investigate"), step("Decide", false), step("Plan"), step("Define Tests"), step("Build"), step("Prepare Review", false)];
  return { version: 2, key, title, description: "", default_model: "", default_harness: "vinculum", step: steps, preamble: "", section_order: [] };
}

beforeEach(() => {
  window.localStorage.clear();
  fakeBoard.reset();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  playbookMock.readPlaybook.mockImplementation(async (reference) => {
    const found = CURATED_PLAYBOOK_ARCHETYPES.find((item) => item.reference.key === reference.key) ?? CURATED_PLAYBOOK_ARCHETYPES[0];
    return {
      source: { reference: found.reference, path: null },
      definition: previewDefinition(found.reference.key, found.title),
      source_text: "+++ version = 2 +++",
      modified_at_ms: null,
    };
  });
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

describe("PlaybookGuide", () => {
  it("shows a failed preview without fabricated steps and reloads it on retry", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    playbookMock.readPlaybook.mockRejectedValueOnce(new Error("Bundled definition could not be read"));
    render(<PlaybookGuide appConfig={baseConfig} initialStep="playbooks" onClose={vi.fn()} onOpenCreateWithPlaybook={vi.fn()} />);
    const retry = await screen.findByRole("button", { name: "Retry preview" });
    expect(screen.queryByRole("region", { name: "SuperDevelop ring" })).toBeNull();
    fireEvent.click(retry);
    expect(await screen.findByRole("region", { name: "SuperDevelop ring" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Retry preview" })).toBeNull();
  });

  const flowProps = () => ({
    appConfig: baseConfig,
    onClose: vi.fn(),
    onOpenCreateWithPlaybook: vi.fn(),
  });
  const advanceDemo = async (milliseconds: number) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(milliseconds);
    });
  };

  it("pauses autoplay when selecting a ring node so its contract stays available", async () => {
    vi.useFakeTimers();
    render(<PlaybookGuide {...flowProps()} initialStep="playbooks" />);
    await act(async () => {});
    await advanceDemo(2600);
    fireEvent.click(within(screen.getByRole("region", { name: "SuperDevelop ring" })).getByRole("button", { name: "Plan" }));
    expect(screen.getByRole("button", { name: "Resume demo" })).toBeTruthy();
    await advanceDemo(6000);
    expect(screen.getByRole("region", { name: "Plan step contract" })).toBeTruthy();
    expect(screen.getByText("Step 4 of 7")).toBeTruthy();
  });

  it.each([
    { step: 1, precedingSteps: 0, duration: 2600 },
    { step: 3, precedingSteps: 2, duration: 3800 },
  ])("resumes step $step after only its remaining playback time", async ({ step, precedingSteps, duration }) => {
    vi.useFakeTimers();
    render(<PlaybookGuide {...flowProps()} initialStep="playbooks" />);
    await act(async () => {});
    for (let index = 0; index < precedingSteps; index += 1) await advanceDemo(2600);
    await advanceDemo(1000);
    fireEvent.click(screen.getByRole("button", { name: "Pause demo" }));
    await advanceDemo(10000);
    expect(screen.getByText(`Step ${step} of 7`)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Resume demo" }));
    await advanceDemo(500);
    fireEvent.click(screen.getByRole("button", { name: "Pause demo" }));
    await advanceDemo(5000);
    fireEvent.click(screen.getByRole("button", { name: "Resume demo" }));
    await advanceDemo(duration - 1501);
    expect(screen.getByText(`Step ${step} of 7`)).toBeTruthy();
    await advanceDemo(1);
    expect(screen.getByText(`Step ${step + 1} of 7`)).toBeTruthy();
  });

  it("returns from manual inspection to the active step when resuming", async () => {
    vi.useFakeTimers();
    render(<PlaybookGuide {...flowProps()} initialStep="playbooks" />);
    await act(async () => {});
    await advanceDemo(2600);
    await advanceDemo(900);
    fireEvent.click(within(screen.getByRole("region", { name: "SuperDevelop ring" })).getByRole("button", { name: "Plan" }));
    expect(screen.getByRole("region", { name: "Plan step contract" })).toBeTruthy();
    await advanceDemo(5000);
    fireEvent.click(screen.getByRole("button", { name: "Resume demo" }));
    expect(screen.getByRole("region", { name: "Investigate step contract" })).toBeTruthy();
    expect(screen.getByText("Step 2 of 7")).toBeTruthy();
    await advanceDemo(1699);
    expect(screen.getByText("Step 2 of 7")).toBeTruthy();
    await advanceDemo(1);
    expect(screen.getByRole("region", { name: "Decide step contract" })).toBeTruthy();
  });

  it("starts a fresh step duration when switching playbooks during a paused partial step", async () => {
    vi.useFakeTimers();
    render(<PlaybookGuide {...flowProps()} initialStep="playbooks" />);
    await act(async () => {});
    await advanceDemo(1000);
    fireEvent.click(screen.getByRole("button", { name: "Pause demo" }));
    fireEvent.click(screen.getByRole("radio", { name: /Academic Survey/i }));
    await act(async () => {});
    await advanceDemo(2599);
    expect(screen.getByText("Step 1 of 3")).toBeTruthy();
    await advanceDemo(1);
    expect(screen.getByText("Step 2 of 3")).toBeTruthy();
  });

  it("moves playbook selection and focus with the keyboard without restarting a paused demo", async () => {
    vi.useFakeTimers();
    render(<PlaybookGuide {...flowProps()} initialStep="playbooks" />);
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Pause demo" }));
    const radios = within(screen.getByRole("radiogroup", { name: "Explore starter playbooks" })).getAllByRole("radio");
    radios[0].focus();
    for (const [key, index] of [
      ["ArrowDown", 1],
      ["ArrowUp", 0],
      ["End", 3],
      ["Home", 0],
    ] as const) {
      fireEvent.keyDown(document.activeElement ?? radios[0], { key });
      expect(document.activeElement).toBe(radios[index]);
      expect(radios[index].getAttribute("aria-checked")).toBe("true");
      expect(radios[index].getAttribute("tabindex")).toBe("0");
      expect(radios.filter((radio) => radio.tabIndex === 0)).toEqual([radios[index]]);
      expect(screen.getByRole("button", { name: "Resume demo" })).toBeTruthy();
    }
    await advanceDemo(10000);
    expect(screen.getByText("Step 1 of 7")).toBeTruthy();
  });

  it("walks its four pages from the overview and opens task creation without executing a task", async () => {
    const props = flowProps();
    const createTask = vi.spyOn(tasks, "createTaskForRepo");
    const createSession = vi.spyOn(sessions, "createSession");
    render(<PlaybookGuide {...props} />);
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["01Overview", "02Components", "03Expertise", "04Library"]);
    expect(screen.getByTestId("onboarding-step-overview")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
    for (const page of ["learn", "agents", "playbooks"]) {
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
      expect(screen.getByTestId(`onboarding-step-${page}`)).toBeTruthy();
    }
    await act(async () => {});
    fireEvent.click(screen.getByRole("button", { name: "Use this playbook" }));
    expect(props.onOpenCreateWithPlaybook).toHaveBeenCalledWith({ scope: "bundled", key: "superdevelop" });
    expect(createTask).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByTestId("onboarding-step-agents")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(props.onClose).toHaveBeenCalledOnce();
  });

  it("autoplays every step, briefly shows human checkpoints, and loops without executing tasks", async () => {
    vi.useFakeTimers();
    const props = flowProps();
    const createTask = vi.spyOn(tasks, "createTaskForRepo");
    const createSession = vi.spyOn(sessions, "createSession");
    const openSession = vi.spyOn(sessions, "openSession");
    render(<PlaybookGuide {...props} initialStep="playbooks" />);
    await act(async () => {});
    expect(screen.getByText("Step 1 of 7")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Pause demo" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Simulate|Advance step|Approve|Reset/ })).toBeNull();
    await advanceDemo(2600);
    expect(screen.getByText("Step 2 of 7")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Pause demo" }));
    await advanceDemo(4000);
    expect(screen.getByText("Step 2 of 7")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Resume demo" }));
    await advanceDemo(2600);
    expect(screen.getByText(/Real runs wait for your approval/)).toBeTruthy();
    await advanceDemo(3799);
    expect(screen.getByText("Step 3 of 7")).toBeTruthy();
    await advanceDemo(1);
    expect(screen.getByText("Step 4 of 7")).toBeTruthy();
    for (const wave of [5, 6]) {
      await advanceDemo(2600);
      expect(screen.getByText(`Step ${wave} of 7`)).toBeTruthy();
    }
    await advanceDemo(2600);
    expect(screen.getByText("Step 7 of 7")).toBeTruthy();
    await advanceDemo(3800);
    expect(screen.getByText("Demo complete")).toBeTruthy();
    await advanceDemo(2799);
    expect(screen.getByText("Demo complete")).toBeTruthy();
    await advanceDemo(1);
    expect(screen.getByText("Step 1 of 7")).toBeTruthy();
    expect(props.onOpenCreateWithPlaybook).not.toHaveBeenCalled();
    expect(createTask).not.toHaveBeenCalled();
    expect(createSession).not.toHaveBeenCalled();
    expect(openSession).not.toHaveBeenCalled();
  });

  it("restarts when changing archetypes and keeps fan-out contracts inspectable", async () => {
    vi.useFakeTimers();
    render(<PlaybookGuide {...flowProps()} initialStep="playbooks" />);
    await act(async () => {});
    await advanceDemo(2600);
    fireEvent.click(screen.getByRole("radio", { name: /Academic Survey/i }));
    expect(screen.getByText("Step 1 of 3")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Pause demo" }));
    const graph = screen.getByRole("region", { name: "Academic Survey ring" });
    fireEvent.click(within(graph).getByRole("button", { name: "Gather Candidate Sources" }));
    expect(screen.getByText("each — spawns parallel sessions")).toBeTruthy();
    fireEvent.click(within(graph).getByRole("button", { name: "Deduplicate and Dispatch Sources" }));
    expect(screen.getByText("complete — waits for all upstream outputs")).toBeTruthy();
    await advanceDemo(4000);
    expect(screen.getByText("Step 3 of 3")).toBeTruthy();
  });

  it("clears autoplay timers when leaving, changing repositories, or unmounting", async () => {
    vi.useFakeTimers();
    const props = flowProps();
    const view = render(<PlaybookGuide {...props} initialStep="playbooks" />);
    await act(async () => {});
    await advanceDemo(1000);
    view.rerender(<PlaybookGuide {...props} appConfig={{ ...baseConfig, active_repo: "/other/repo" }} initialStep="playbooks" />);
    await act(async () => {});
    await advanceDemo(2599);
    expect(screen.getByText("Step 1 of 7")).toBeTruthy();
    await advanceDemo(1);
    expect(screen.getByText("Step 2 of 7")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: /Overview/ }));
    await advanceDemo(4000);
    fireEvent.click(screen.getByRole("tab", { name: /Library/ }));
    expect(screen.getByText("Step 1 of 7")).toBeTruthy();
    view.unmount();
    await advanceDemo(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("respects reduced motion until demo playback is explicitly requested", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
    render(<PlaybookGuide {...flowProps()} initialStep="playbooks" />);
    await act(async () => {});
    expect(screen.getByRole("radiogroup")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Resume demo" })).toBeTruthy();
    await advanceDemo(10000);
    expect(screen.getByText("Step 1 of 7")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Resume demo" }));
    await advanceDemo(2600);
    expect(screen.getByText("Step 2 of 7")).toBeTruthy();
  });

  it("explains what a playbook is beside the Academic Survey ring", async () => {
    render(<PlaybookGuide {...flowProps()} initialStep="overview" />);
    const body = screen.getByTestId("onboarding-step-overview");
    expect(within(body).getByRole("heading", { name: "A playbook is an expert's process, written down for agents" })).toBeTruthy();
    // One point each for the expert's process, artifacts, steering, the guarantee and trust.
    expect(body.querySelectorAll(".onboarding-points li")).toHaveLength(5);
    expect(within(body).getByText("Agents coordinate through files.")).toBeTruthy();
    expect(await within(body).findByRole("region", { name: "Academic Survey ring" })).toBeTruthy();
    // The legend names the three marks: a step, where a person steps in, and an artifact handoff.
    const legend = within(body).getByRole("list", { name: "How to read the ring" });
    expect(
      within(legend)
        .getAllByRole("listitem")
        .map((item) => item.querySelector("strong")?.textContent),
    ).toEqual(["A step", "You step in", "Artifact handoff"]);
  });

  it("shows the four components as four small drawings, with a link to the Learn page", async () => {
    render(<PlaybookGuide {...flowProps()} initialStep="learn" />);
    await act(async () => {});
    const body = screen.getByTestId("onboarding-step-learn");
    const blocks = within(body).getAllByRole("figure");
    expect(blocks.map((block) => block.querySelector("figcaption")?.textContent)).toEqual(["Fan out, then merge", "Parallel steps", "Loop back", "Human checkpoints"]);
    for (const block of blocks) expect(block.querySelectorAll("svg .nd").length).toBeGreaterThan(2);
    expect(blocks.map((block) => block.querySelectorAll(".hand").length)).toEqual([0, 0, 0, 1]);
    expect(
      within(body)
        .getByRole("link", { name: /alinery\.ai\/learn/ })
        .getAttribute("href"),
    ).toBe("https://alinery.ai/learn");
  });

  it("opens the agents page on a real step's prompt, with a comment beside each part it points at", async () => {
    // The comments are matched against the bundled prompt's own text, so this reads the real file.
    const source = readFileSync("src-tauri/playbooks/academic-survey/playbook.md", "utf8");
    const prompt = source.split(`<!-- alinery:step ${ANNOTATED_STEP} -->`)[1].split("<!-- alinery:step")[0];
    for (const note of PROMPT_NOTES) expect(prompt).toContain(`\n\n${note.starts}`);
    playbookMock.readPlaybook.mockImplementation(async (reference) => {
      const definition = previewDefinition(reference.key, "Academic Survey");
      const steps = [...definition.step, { ...definition.step[0], key: ANNOTATED_STEP, title: "Read and Evaluate One Source", prompt: prompt.replace(/^\s*## .*\n+/, "") }];
      return { source: { reference, path: null }, definition: { ...definition, step: steps }, source_text: "", modified_at_ms: null };
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      render(<PlaybookGuide {...flowProps()} initialStep="agents" />);
      await act(async () => {});
      const stage = screen.getByRole("region", { name: "Academic Survey step prompts" });
      expect(within(stage).getByText("Agent 4 of 4")).toBeTruthy();
      expect(within(stage).getByRole("heading", { name: "Read and Evaluate One Source" })).toBeTruthy();
      const notes = within(stage).getAllByRole("button");
      expect(notes.map((note) => note.querySelector("strong")?.textContent)).toEqual(PROMPT_NOTES.map((note) => note.label));
      const pressed = () => notes.map((note) => note.getAttribute("aria-pressed") === "true");
      expect(pressed()).toEqual([true, false, false, false, false]);
      // The highlight moves to the next comment by itself, until the person chooses one.
      act(() => void vi.advanceTimersByTime(3600));
      expect(pressed()).toEqual([false, true, false, false, false]);
      fireEvent.click(notes[4]);
      act(() => void vi.advanceTimersByTime(60000));
      expect(pressed()).toEqual([false, false, false, false, true]);
      // Another step shows its own prompt.
      fireEvent.click(within(screen.getByRole("region", { name: "Academic Survey ring" })).getByRole("button", { name: "Queries" }));
      expect(within(stage).getByRole("heading", { name: "Queries" })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("offers building a new playbook separately through the existing creation form", async () => {
    const props = flowProps();
    render(<PlaybookGuide {...props} initialStep="playbooks" />);
    await act(async () => {});
    const examples = screen.getByRole("radiogroup", { name: "Explore starter playbooks" });
    expect(within(examples).queryByText("Build a New Playbook")).toBeNull();
    expect(within(examples).getAllByRole("radio")).toHaveLength(4);
    expect(screen.queryByText("Make it your own")).toBeNull();
    // The dashed card under the examples opens the same form as the footer button.
    fireEvent.click(screen.getByRole("button", { name: "Build your own playbook" }));
    expect(props.onOpenCreateWithPlaybook).toHaveBeenCalledTimes(1);
    const footer = screen.getByRole("contentinfo");
    const builderButton = within(footer).getByRole("button", { name: "Build a new playbook" });
    expect(
      within(footer)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Back", "Build a new playbook", "Use this playbook"]);
    fireEvent.click(builderButton);
    const builder = CURATED_PLAYBOOK_ARCHETYPES.find((item) => item.reference.key === "build-playbook");
    expect(props.onOpenCreateWithPlaybook).toHaveBeenCalledWith({ scope: "bundled", key: "build-playbook" }, builder?.starterPreset);
    expect(props.onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId("onboarding-step-playbooks")).toBeTruthy();
    expect(screen.queryByLabelText("Starter task title")).toBeNull();
  });
});

describe("Empty Grid Playbook Starter Gate", () => {
  beforeEach(() => {});

  it("opens the new-task form with the picked goal's playbook, without creating a task", async () => {
    fakeBoard.set({ tasks: [] });
    const onCreate = vi.fn();
    render(<Grid allRepos={false} repoPaths={["/Users/dev/project"]} onOpen={vi.fn()} registerNav={vi.fn()} onCreate={onCreate} />);

    const gate = await screen.findByTestId("grid-starter-gate");
    for (const goal of ONBOARDING_GOALS) {
      fireEvent.click(within(gate).getByRole("button", { name: new RegExp(`^${goal.title}`) }));
      expect(onCreate).toHaveBeenLastCalledWith(goal.reference, goal.preset);
    }
    expect(onCreate).toHaveBeenCalledTimes(ONBOARDING_GOALS.length);
    expect(within(gate).queryByRole("button", { name: "New task" })).toBeNull();
    expect(within(gate).getByRole("link", { name: "Browse the Playbook Library" }).getAttribute("href")).toBe("https://alinery.ai/playbooks");
    expect(within(gate).queryByRole("button", { name: "How playbooks work" })).toBeNull();
  });

  it("keeps library and guide actions available independently of task creation", async () => {
    fakeBoard.set({ tasks: [] });
    const openUrl = vi.spyOn(ipc, "openUrl").mockResolvedValue();
    const onReplayOnboarding = vi.fn();
    render(<Grid allRepos={false} repoPaths={["/Users/dev/project"]} onOpen={vi.fn()} registerNav={vi.fn()} onReplayOnboarding={onReplayOnboarding} />);

    const gate = await screen.findByTestId("grid-starter-gate");
    expect((within(gate).getByRole("button", { name: /^Fix a bug/ }) as HTMLButtonElement).disabled).toBe(true);
    const libraryLink = within(gate).getByRole("link", { name: "Browse the Playbook Library" });
    expect(libraryLink.getAttribute("href")).toBe("https://alinery.ai/playbooks");
    fireEvent.click(libraryLink);
    expect(openUrl).toHaveBeenCalledExactlyOnceWith("https://alinery.ai/playbooks");
    fireEvent.click(within(gate).getByRole("button", { name: "How playbooks work" }));
    expect(onReplayOnboarding).toHaveBeenCalledOnce();
  });

  it("renders GridPlaybookStarterGate when repository has 0 tasks, and filter empty message when tasks are filtered out", async () => {
    fakeBoard.set({ tasks: [] });
    const onCreate = vi.fn();
    const onReplayOnboarding = vi.fn();

    const { unmount } = render(
      <Grid allRepos={false} repoPaths={["/Users/dev/project"]} onOpen={vi.fn()} registerNav={vi.fn()} onCreate={onCreate} onReplayOnboarding={onReplayOnboarding} />,
    );

    const gate = await screen.findByTestId("grid-starter-gate");
    expect(within(gate).getByRole("heading", { name: "What do you want to accomplish?" })).toBeTruthy();
    expect(screen.queryByText("No tasks match this grid configuration.")).toBeNull();

    fireEvent.click(within(gate).getByRole("button", { name: /^Build a software feature/ }));
    expect(onCreate).toHaveBeenCalledWith({ scope: "bundled", key: "superdevelop" }, expect.objectContaining({ name: "Build a new feature" }));

    fireEvent.click(within(gate).getByRole("button", { name: "How playbooks work" }));
    expect(onReplayOnboarding).toHaveBeenCalled();

    unmount();
    fakeBoard.reset();

    // Now test with 1 completed task that gets filtered out by the "active" filter
    const completedTask: BoardTask = {
      name: "Existing task",
      slug: "existing-task",
      requested_slug: "existing-task",
      branch: "existing-task",
      worktree: "/Users/dev/project/.alinery/worktrees/existing-task",
      has_worktree: true,
      created: 1000,
      archived: false,
      pr_url: "",
      linear_id: "",
      github_issue: "",
      playbook: "superdevelop",
      engine_version: 2,
      playbook_ref: { scope: "bundled", key: "superdevelop" },
      draft: false,
      auto_advance: [],
      repo_path: "/Users/dev/project",
      session_count: 1,
      playbook_title: "SuperDevelop",
      playbook_steps: [{ key: "research", title: "Research" }],
      updated: 2000,
      current_phase: "done",
      current_step_title: "Done",
      latest_session_title: "Done",
      latest_session_column_key: "done",
      current_column_key: "done",
      current_column_title: "Done",
    };
    fakeBoard.set({ tasks: [completedTask], activity: { "/Users/dev/project:existing-task": { status: "completed", active_session: null } } });

    render(<Grid allRepos={false} repoPaths={["/Users/dev/project"]} onOpen={vi.fn()} registerNav={vi.fn()} />);

    await screen.findByText("Existing task");
    fireEvent.click(screen.getByRole("button", { name: "Open grid settings" }));
    fireEvent.change(screen.getByLabelText("Filter"), { target: { value: "active" } });
    expect(await screen.findByText("No tasks match this grid configuration.")).toBeTruthy();
    expect(screen.queryByTestId("grid-starter-gate")).toBeNull();
  });
});
