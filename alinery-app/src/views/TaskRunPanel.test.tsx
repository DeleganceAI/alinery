import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mockIpc } from "../test/mockIpc";
import type { ExecutionRecord, NormalizedStep, SessionObservation, Task, TaskExecutionReply } from "../types";
import { forgetRunSamples, ratePerMinute, runControlsUnavailable, TaskRunPanel, worked } from "./TaskRunPanel";

const spies = vi.hoisted(() => ({
  setStepContinuation: vi.fn(async () => undefined),
  setAutoApproveAllForRepo: vi.fn(async () => ({})),
  setMaxLiveSessionsForRepo: vi.fn(async () => ({})),
  setStepModelForRepo: vi.fn(async () => ({})),
  setRunPausedForRepo: vi.fn(async () => undefined),
  setRunCheckInForRepo: vi.fn(async () => undefined),
  readRunUsage: vi.fn(async (): Promise<unknown[]> => []),
  abortSession: vi.fn(async () => undefined),
  promptSession: vi.fn(async () => ({ submissionId: "", status: "" })),
  readEffectiveConfig: vi.fn(async () => ({ defaults: { harness: "vinculum", model: "" } })),
}));
vi.mock("../sync/settings", () => ({ readEffectiveConfig: spies.readEffectiveConfig }));
vi.mock("../sync/sessions", () => ({ abortSession: spies.abortSession, promptSession: spies.promptSession }));
vi.mock("../confirm", () => ({ confirmDanger: async () => true }));
vi.mock("../sync/execution", () => ({ setStepContinuation: spies.setStepContinuation }));
vi.mock("../sync/tasks", () => ({
  setAutoApproveAllForRepo: spies.setAutoApproveAllForRepo,
  setMaxLiveSessionsForRepo: spies.setMaxLiveSessionsForRepo,
  setStepModelForRepo: spies.setStepModelForRepo,
  setRunPausedForRepo: spies.setRunPausedForRepo,
  setRunCheckInForRepo: spies.setRunCheckInForRepo,
  readRunUsage: spies.readRunUsage,
}));
vi.mock("../ipc", () => mockIpc({}));
vi.mock("./ProviderSetupDialog", () => ({ ProviderSetupDialog: () => null }));
vi.mock("../shared", async (actual) => ({
  ...(await actual<typeof import("../shared")>()),
  ModelInput: ({ ariaLabel, value, onChange }: { ariaLabel: string; value: string; onChange: (v: string) => void }) => (
    <input aria-label={ariaLabel} value={value} onChange={(event) => onChange(event.target.value)} />
  ),
}));

const step = (key: string, title: string, inputs: string[], outputs: string[]): NormalizedStep => ({
  key,
  title,
  short: key,
  is_coding_step: false,
  auto_advance_default: false,
  inputs: inputs.map((path) => ({ path, mode: "single" })) as NormalizedStep["inputs"],
  outputs: outputs.map((path) => ({ path })),
  model: "",
  harness: "",
  prompt: "",
});

const execution = (id: string, stepKey: string, lifecycle: ExecutionRecord["lifecycle"], ready = false): ExecutionRecord =>
  ({
    id,
    candidate: { step_key: stepKey },
    owner_session_id: `s-${id}`,
    lifecycle,
    ready: ready ? { revision: 1, endpoint: false, destinations: [], roles: [] } : undefined,
    receipt_id: null,
    permission: { kind: "locked" },
  }) as unknown as ExecutionRecord;

function view(overrides: Partial<TaskExecutionReply["state"]> = {}): TaskExecutionReply {
  return {
    state: {
      version: 1,
      revision: 4,
      creation: "ready",
      creation_error: null,
      owning_lane: "",
      definition_identity: "x",
      reference: { scope: "bundled", key: "p" },
      max_live_sessions: 3,
      enabled_steps: ["plan"],
      auto_approve_all: false,
      launch_defaults: { harness: "vinculum", model: "" },
      executions: {
        e1: execution("e1", "plan", "completed"),
        e2: execution("e2", "plan", "completed"),
        e3: execution("e3", "build", "running"),
      },
      ...overrides,
    },
    definition: {
      version: 2,
      key: "p",
      title: "P",
      description: "",
      default_model: "",
      default_harness: "vinculum",
      preamble: "",
      section_order: [],
      step: [step("plan", "Plan", ["ticket.md"], ["plan.md"]), step("build", "Build", ["plan.md"], ["report.md"]), step("review", "Review", ["report.md"], ["notes.md"])],
    },
    live: { status: "available" },
    revision: 7n,
  };
}

const task = { archived: false, draft: false, step_models: {}, launch_defaults: { harness: "vinculum", model: "" } } as unknown as Task;

beforeEach(() => {
  for (const spy of Object.values(spies)) spy.mockClear();
});
afterEach(() => {
  cleanup();
  forgetRunSamples();
});

describe("TaskRunPanel", () => {
  it("shows one row per step with pass counts, and an endpoint step has no toggle", () => {
    render(<TaskRunPanel repo="/repo" slug="t" task={task} view={view()} />);
    expect(screen.getByText("Running: Build")).toBeDefined();
    expect(screen.getByText("×2")).toBeDefined();
    expect(screen.getByText("×1")).toBeDefined();
    expect(screen.getByRole("group", { name: "Plan continuation" })).toBeDefined();
    expect(screen.getByRole("group", { name: "Build continuation" })).toBeDefined();
    expect(screen.queryByRole("group", { name: "Review continuation" })).toBeNull();
    expect(screen.getByRole("img", { name: "Last step: the run ends here" })).toBeDefined();
    expect(screen.getByRole("img", { name: "1 of 3 sessions working" })).toBeDefined();
  });

  it("a step with no model of its own shows the Settings default model", async () => {
    spies.readEffectiveConfig.mockResolvedValueOnce({ defaults: { harness: "vinculum", model: "acme/default" } });
    render(<TaskRunPanel repo="/repo" slug="t" task={task} view={view()} />);
    await waitFor(() => expect((screen.getByLabelText("Plan model") as HTMLInputElement).value).toBe("acme/default"));
  });

  it("says where the run waits for the person first", () => {
    render(
      <TaskRunPanel repo="/repo" slug="t" task={task} view={view({ executions: { e1: execution("e1", "plan", "running", true), e2: execution("e2", "build", "running") } })} />,
    );
    expect(screen.getByText("Waiting for you at Plan")).toBeDefined();
  });

  it("the per-step toggle's title says the flip also sends the running session a note", () => {
    render(<TaskRunPanel repo="/repo" slug="t" task={task} view={view()} />);
    const flip = within(screen.getByRole("group", { name: "Plan continuation" })).getByRole("button", { name: "Wait for me" });
    expect(flip.getAttribute("title")).toBe(
      "Continues automatically when this step’s outputs pass validation. Click to wait for you instead. Also sends the running session a note.",
    );
    cleanup();
    render(<TaskRunPanel repo="/repo" slug="t" task={task} view={view({ enabled_steps: [] })} />);
    const wait = within(screen.getByRole("group", { name: "Plan continuation" })).getByRole("button", { name: "Wait for me" });
    expect(wait.getAttribute("title")).toBe("Waits for you when this step’s outputs are ready. Click to continue automatically. Also sends the running session a note.");
  });

  it("sets one step to wait with its key", async () => {
    render(<TaskRunPanel repo="/repo" slug="t" task={task} view={view()} />);
    fireEvent.click(within(screen.getByRole("group", { name: "Plan continuation" })).getByRole("button", { name: "Wait for me" }));
    await waitFor(() => expect(spies.setStepContinuation).toHaveBeenCalledWith("/repo", "t", "plan", false, 7n, true));
  });

  it("Wait at next step turns Auto Approval All off, then sets each automatic non-endpoint step to wait", async () => {
    const order: string[] = [];
    spies.setAutoApproveAllForRepo.mockImplementationOnce(async () => {
      order.push("all-off");
      return {};
    });
    spies.setStepContinuation.mockImplementation(async (...args: unknown[]) => {
      order.push(`wait:${String(args[2])}`);
    });
    render(<TaskRunPanel repo="/repo" slug="t" task={task} view={view({ auto_approve_all: true, enabled_steps: ["plan", "build", "review"] })} />);
    fireEvent.click(screen.getByRole("button", { name: "Wait at next step" }));
    await waitFor(() => expect(order).toEqual(["all-off", "wait:plan", "wait:build"]));
    expect(spies.setAutoApproveAllForRepo).toHaveBeenCalledWith("/repo", "t", false);
    expect(spies.setStepContinuation).toHaveBeenCalledWith("/repo", "t", "plan", false, 0n);
  });

  it("once every step waits, the button flips and sets each non-endpoint step to continue", async () => {
    render(<TaskRunPanel repo="/repo" slug="t" task={task} view={view({ enabled_steps: ["review"] })} />);
    expect(screen.queryByRole("button", { name: "Wait at next step" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Continue at every step" }));
    await waitFor(() => expect(spies.setStepContinuation).toHaveBeenCalledWith("/repo", "t", "build", true, 0n));
    expect(spies.setStepContinuation).toHaveBeenCalledWith("/repo", "t", "plan", true, 0n);
    expect(spies.setStepContinuation).not.toHaveBeenCalledWith("/repo", "t", "review", true, 0n);
  });

  it("the stepper commits the cap through the wrapper", async () => {
    render(<TaskRunPanel repo="/repo" slug="t" task={task} view={view()} />);
    fireEvent.click(screen.getByRole("button", { name: "Raise max sessions" }));
    await waitFor(() => expect(spies.setMaxLiveSessionsForRepo).toHaveBeenCalledWith("/repo", "t", 4));
    const input = screen.getByRole("spinbutton", { name: "Max sessions" });
    fireEvent.change(input, { target: { value: "0" } });
    fireEvent.blur(input);
    expect(spies.setMaxLiveSessionsForRepo).toHaveBeenCalledTimes(1);
  });

  it("a second step counts from the cap just written, not the one the feed still shows", async () => {
    render(<TaskRunPanel repo="/repo" slug="t" task={task} view={view()} />);
    const more = screen.getByRole("button", { name: "Raise max sessions" });
    fireEvent.click(more);
    await waitFor(() => expect((more as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(more);
    await waitFor(() => expect(spies.setMaxLiveSessionsForRepo).toHaveBeenLastCalledWith("/repo", "t", 5));
  });

  it("Wait at next step also clears a one-time grant on a step that already waits", async () => {
    const granted = { ...execution("e9", "build", "running"), permission: { kind: "human_granted" } } as unknown as ExecutionRecord;
    render(<TaskRunPanel repo="/repo" slug="t" task={task} view={view({ enabled_steps: [], executions: { e9: granted } })} />);
    fireEvent.click(screen.getByRole("button", { name: "Wait at next step" }));
    await waitFor(() => expect(spies.setStepContinuation).toHaveBeenCalledWith("/repo", "t", "build", false, 0n));
  });

  it("an archived task shows why and turns every control off", () => {
    const archived = { ...task, archived: true } as Task;
    const reason = runControlsUnavailable(archived, view());
    render(<TaskRunPanel repo="/repo" slug="t" task={archived} view={view()} unavailable={reason} />);
    expect(screen.getByText("This task is archived, so its run cannot be changed.")).toBeDefined();
    expect((screen.getByRole("button", { name: "Wait at next step" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Raise max sessions" }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(screen.getByRole("group", { name: "Plan continuation" })).getByRole("button", { name: "Wait for me" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("textbox", { name: "Plan model" })).toBeNull();
  });

  it("a step model change goes through the wrapper", async () => {
    render(<TaskRunPanel repo="/repo" slug="t" task={task} view={view()} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Build model" }), { target: { value: "provider/m" } });
    await waitFor(() => expect(spies.setStepModelForRepo).toHaveBeenCalledWith("/repo", "t", "build", "provider/m"));
  });

  it("Stop all sessions interrupts each working session, and not one that waits for review", async () => {
    render(
      <TaskRunPanel repo="/repo" slug="t" task={task} view={view({ executions: { e1: execution("e1", "plan", "running", true), e2: execution("e2", "build", "running") } })} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Stop all sessions" }));
    await waitFor(() => expect(spies.abortSession).toHaveBeenCalledWith("/repo", "s-e2"));
    expect(spies.setRunPausedForRepo).toHaveBeenCalledWith("/repo", "t", true);
    expect(spies.abortSession).toHaveBeenCalledTimes(1);
  });

  it("a stopped session brings up Resume all, which prompts it to continue and leaves an unpaused run alone", async () => {
    const idle = { lifecycle: { state: "live" }, state: { process: { state: "running" }, agent: { state: "idle" } } } as unknown as SessionObservation;
    render(<TaskRunPanel repo="/repo" slug="t" task={task} view={view()} observations={{ "s-e3": idle }} />);
    expect(screen.getByText("Stopped at Build")).toBeDefined();
    expect(screen.getByText("1 stopped")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Resume all sessions" }));
    await waitFor(() => expect(spies.promptSession).toHaveBeenCalledWith("/repo", "s-e3", "Continue where you left off.", undefined, undefined));
    expect(spies.setRunPausedForRepo).not.toHaveBeenCalled();
  });

  it("a paused run with nothing stopped still offers Resume all, which only lifts the pause", async () => {
    render(<TaskRunPanel repo="/repo" slug="t" task={task} view={view({ paused: true, executions: {} })} />);
    expect(screen.getByText("Paused")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Resume all sessions" }));
    await waitFor(() => expect(spies.setRunPausedForRepo).toHaveBeenCalledWith("/repo", "t", false));
    expect(spies.promptSession).not.toHaveBeenCalled();
  });

  it("shows the run's tokens with what came from cache, the sessions working of those allowed, and each step's share beside its passes", async () => {
    spies.readRunUsage.mockResolvedValueOnce([
      { sessionId: "s-e1", input: 1000, output: 200, cacheRead: 300, cacheWrite: 0, cost: 0, unpriced: 1500 },
      { sessionId: "s-e3", input: 2000, output: 500, cacheRead: 0, cacheWrite: 0, cost: 0, unpriced: 2500 },
    ]);
    render(<TaskRunPanel repo="/repo" slug="t" task={task} view={view()} />);
    expect(await screen.findByText("4K")).toBeDefined();
    expect(screen.getByText("300 from cache")).toBeDefined();
    expect(screen.getByRole("img", { name: "1 of 3 sessions working" }).querySelectorAll(".lit").length).toBe(1);
    expect(screen.getByText("×2 · 1.5K")).toBeDefined();
    expect(screen.getByText("×1 · 2.5K")).toBeDefined();
  });

  it("sets a check-in from a preset or a typed amount on top of what is used, shows its progress with a way to clear it, and names it when it pauses the run", async () => {
    spies.readRunUsage.mockResolvedValueOnce([{ sessionId: "s-e3", input: 2000, output: 500, cacheRead: 0, cacheWrite: 0, cost: 0 }]);
    const { rerender } = render(<TaskRunPanel repo="/repo" slug="t" task={task} view={view()} />);
    await screen.findByText("500 received");
    fireEvent.click(screen.getByRole("button", { name: "token check-in after another 1M" }));
    await waitFor(() => expect(spies.setRunCheckInForRepo).toHaveBeenCalledWith("/repo", "t", 1_002_500, 0));
    const field = screen.getByRole("textbox", { name: "time check-in after another amount" });
    fireEvent.change(field, { target: { value: "nonsense" } });
    fireEvent.blur(field);
    expect(spies.setRunCheckInForRepo).toHaveBeenCalledTimes(1);
    const millions = screen.getByRole("textbox", { name: "token check-in after another amount" });
    fireEvent.change(millions, { target: { value: "2.5" } });
    fireEvent.blur(millions);
    await waitFor(() => expect(spies.setRunCheckInForRepo).toHaveBeenLastCalledWith("/repo", "t", 2_502_500, 0));
    rerender(<TaskRunPanel repo="/repo" slug="t" task={task} view={view({ check_in: { tokens: 2_000_000, at_ms: 5 } })} />);
    expect(screen.getByText("Pauses at 2M tokens")).toBeDefined();
    expect(screen.getByText("2M left")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Clear token check-in" }));
    await waitFor(() => expect(spies.setRunCheckInForRepo).toHaveBeenLastCalledWith("/repo", "t", 0, 5));
    rerender(<TaskRunPanel repo="/repo" slug="t" task={task} view={view({ paused: true, check_in_hit: "tokens", executions: {} })} />);
    expect(screen.getByText("Token check-in reached")).toBeDefined();
  });

  it("reads the token rate from the last minute, and lets it fall away smoothly once tokens stop", () => {
    expect(ratePerMinute([])).toBe(0);
    expect(ratePerMinute([[0, 5]])).toBe(0);
    const samples: [number, number][] = [
      [0, 0],
      [100_000, 1000],
      [130_000, 4000],
    ];
    // The minute from 70s: 1000 * 70/100 = 700 at its start, 4000 at its end.
    expect(ratePerMinute(samples)).toBe(3300);
    // No new tokens: the minute slides on and the rate shrinks with it, not to 0 at once.
    expect(ratePerMinute(samples, 160_000)).toBe(3000);
    expect(ratePerMinute(samples, 175_000)).toBe(1500);
    expect(ratePerMinute(samples, 190_000)).toBe(0);
    // Less than a minute of readings: the rate is over what there is.
    expect(
      ratePerMinute([
        [0, 0],
        [30_000, 3000],
      ]),
    ).toBe(6000);
  });

  it("counts the run's clock from the time sessions worked: overlaps once, gaps not at all, a working one up to now", () => {
    expect(
      worked(
        [
          [0, 60],
          [30, 90],
          [1000, 1010],
          [2000, null],
        ],
        2005,
      ),
    ).toBe(105);
  });
});
