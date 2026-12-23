import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { taskKey } from "../shared";
import { fakeBoard } from "../test/boardHooks";
import type * as IpcFixtures from "../test/mockIpc";
import type { BoardTask, Config, NormalizedPlaybook, ReviewHandoffResult, TaskExecutionReply } from "../types";
import { ReviewHandoffPage } from "./ReviewHandoffPage";

const sourceTask = {
  name: "Source",
  slug: "shared",
  requested_slug: "shared",
  parent_task: "",
  active_subtask: "",
  branch: "source",
  worktree: "/w/source",
  has_worktree: true,
  created: 1,
  archived: false,
  pr_url: "",
  linear_id: "",
  github_issue: "",
  playbook: "superdevelop",
  draft: false,
  auto_advance: [],
  repo_path: "/a",
  session_count: 0,
  playbook_title: "SuperDevelop",
  playbook_steps: [],
  updated: 1,
  current_phase: "research",
  current_step_title: "Research",
  current_column_key: "research-design",
  current_column_title: "Research & Design",
  latest_session_title: "",
  latest_session_column_key: "",
} as BoardTask;
const foreignTask: BoardTask = { ...sourceTask, name: "Foreign shared", repo_path: "/b", worktree: "/w/foreign" };
const otherTask: BoardTask = { ...foreignTask, name: "Other", slug: "other", worktree: "/w/other" };
const definition: NormalizedPlaybook = {
  version: 2,
  key: "retained",
  title: "Retained",
  description: "",
  default_model: "",
  default_harness: "vinculum",
  preamble: "",
  section_order: ["repair"],
  step: [
    {
      key: "repair",
      title: "Retained repair",
      short: "",
      inputs: [],
      outputs: [{ path: "repair.md" }],
      model: "",
      harness: "",
      is_coding_step: true,
      auto_advance_default: false,
      prompt: "Repair the findings.",
    },
  ],
};
const handoffRecord = {
  version: 1,
  direction: "outbound",
  source_task: "shared",
  source_session: "s1",
  source_artifact: "review/3-findings-1.md",
  target_task: "shared",
  target_artifact: "review-handoff-001.md",
  target_session: "target-session",
  target_phase: "repair",
  created_at_ms: 1,
};
const handoffResult: ReviewHandoffResult = {
  target_repo_path: "/b",
  target_artifact: "review-handoff-001.md",
  start: "not_requested",
  errors: [],
  target_session: {
    id: "target-session",
    worktree: "/w/foreign",
    created: 1,
    archived: false,
    phase: "repair",
    harness: "vinculum",
    model: "",
    playbook: "",
    generic: false,
    harness_resume_token: "",
  },
  source_record: handoffRecord,
  target_record: { ...handoffRecord, direction: "inbound" },
};
const mocks = vi.hoisted(() => ({
  getTaskExecution: vi.fn(),
  sendReviewHandoff: vi.fn(),
}));
const readEffectiveConfig = vi.hoisted(() => vi.fn());
vi.mock("../sync/settings", async (actual) => ({ ...(await actual<typeof import("../sync/settings")>()), readEffectiveConfig }));
vi.mock("../sync/artifacts", async (actual) => ({ ...(await actual<typeof import("../sync/artifacts")>()), sendReviewHandoff: mocks.sendReviewHandoff }));
vi.mock("../sync/board", async (actual) => (await import("../test/boardHooks")).boardHooks(await actual()));
vi.mock("../sync/execution", async (actual) => (await import("../test/executionFeed")).executionHooks(await actual()));
vi.mock("../ipc", async () => {
  // The hoisted IPC factory runs before shared.tsx finishes importing its dependencies.
  const { mockIpc } = await vi.importActual<typeof IpcFixtures>("../test/mockIpc");
  return mockIpc(mocks);
});

beforeEach(() => {
  vi.resetAllMocks();
  fakeBoard.set({ tasks: [sourceTask, foreignTask, otherTask] });
  readEffectiveConfig.mockResolvedValue({ defaults: { harness: "vinculum", model: "gpt-5" } } as Config);
  mocks.getTaskExecution.mockResolvedValue({ definition } as TaskExecutionReply);
});
afterEach(cleanup);

function renderPage(onConfirmed = vi.fn()) {
  return render(
    <ReviewHandoffPage
      source={{ source_repo_path: "/a", source_slug: "shared", source_session: "s1", source_artifact: "review/3-findings-1.md" }}
      repos={fakeBoard.repos()}
      activeRepo="/a"
      onCancel={() => {}}
      onConfirmed={onConfirmed}
    />,
  );
}
async function selectTarget(task: BoardTask = foreignTask) {
  await screen.findByRole("option", { name: new RegExp(task.name) });
  fireEvent.change(screen.getByLabelText("Target task"), { target: { value: taskKey(task) } });
  await screen.findByRole("option", { name: "Retained repair" });
}

describe("ReviewHandoffPage", () => {
  it("same-slug foreign repository target remains selectable and receives the selected handoff", async () => {
    const result = handoffResult;
    mocks.getTaskExecution.mockImplementation(async (slug: string, repo: string) => {
      if (repo !== "/b" || slug !== "shared") throw new Error("Wrong target repository");
      return { definition } as TaskExecutionReply;
    });
    mocks.sendReviewHandoff.mockResolvedValue(result);
    const onConfirmed = vi.fn();
    renderPage(onConfirmed);
    expect(screen.getByText("Select a target task first.")).toBeTruthy();
    await selectTarget();
    expect(screen.queryByRole("option", { name: /^Source/ })).toBeNull();
    expect(screen.getByRole("option", { name: /Foreign shared/ })).toBeTruthy();
    expect((screen.getByLabelText("Working directory") as HTMLInputElement).value).toBe("/w/foreign");
    expect((screen.getByRole("button", { name: "Confirm handoff" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Select a target step first.")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Target step"), { target: { value: "repair" } });
    expect(screen.queryByText(/^Select a target/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Confirm handoff" }));
    await waitFor(() => expect(onConfirmed).toHaveBeenCalledWith(result));
  });

  it("offers only targets on the source's machine", async () => {
    const remoteSource = { ...sourceTask, repo_path: "alinery+ssh://box-a1b2c3/srv/a", name: "Remote source" };
    const sameHost = { ...foreignTask, repo_path: "alinery+ssh://box-a1b2c3/srv/b", name: "Same host" };
    const otherHost = { ...foreignTask, repo_path: "alinery+ssh://other-00aa11/srv/c", name: "Other host", slug: "elsewhere" };
    const onThisMac = { ...foreignTask, name: "On this Mac", slug: "mac" };
    fakeBoard.set({ tasks: [remoteSource, sameHost, otherHost, onThisMac] });
    render(
      <ReviewHandoffPage
        source={{ source_repo_path: remoteSource.repo_path, source_slug: "shared", source_session: "s1", source_artifact: "review/3-findings-1.md" }}
        repos={fakeBoard.repos()}
        activeRepo={remoteSource.repo_path}
        onCancel={() => {}}
        onConfirmed={() => {}}
      />,
    );
    await screen.findByRole("option", { name: /Same host/ });
    expect(screen.queryByRole("option", { name: /Other host/ })).toBeNull();
    expect(screen.queryByRole("option", { name: /On this Mac/ })).toBeNull();
    expect(screen.getByText("box-a1b2c3:/srv/a")).toBeTruthy();
  });

  it("keeps a created session inspectable when the handoff reports a partial failure", async () => {
    const result: ReviewHandoffResult = {
      ...handoffResult,
      start: "failed",
      errors: [{ stage: "launch", code: "launch_failed", message: "Runner unavailable" }],
    };
    mocks.sendReviewHandoff.mockResolvedValue(result);
    const onConfirmed = vi.fn();
    renderPage(onConfirmed);
    await selectTarget();
    fireEvent.change(screen.getByLabelText("Target step"), { target: { value: "repair" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm handoff" }));
    await screen.findByText(/Runner unavailable/);
    expect(onConfirmed).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Confirm handoff" })).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: "Open created session" }));
    expect(onConfirmed).toHaveBeenCalledWith(result);
    expect(mocks.sendReviewHandoff).toHaveBeenCalledTimes(1);
  });

  it("keeps a failed send's error when the target changes, since the button stays disabled", async () => {
    mocks.sendReviewHandoff.mockRejectedValue("disk full");
    renderPage();
    await selectTarget();
    fireEvent.change(screen.getByLabelText("Target step"), { target: { value: "repair" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm handoff" }));
    await screen.findByText("disk full");
    fireEvent.change(screen.getByLabelText("Target task"), { target: { value: taskKey(otherTask) } });
    await screen.findByRole("option", { name: "Retained repair" });
    expect(screen.getByText("disk full")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Confirm handoff" })).toHaveProperty("disabled", true);
  });

  it("clears a leftover claude-owned default model from the selected target repository", async () => {
    readEffectiveConfig.mockResolvedValue({ defaults: { harness: "claude", model: "sonnet" } } as Config);
    renderPage();
    await selectTarget();
    expect((screen.getByLabelText("Model") as HTMLInputElement).value).toBe("");
  });

  it("retains an vinculum-owned default model from the selected target repository", async () => {
    renderPage();
    await selectTarget();
    expect((screen.getByLabelText("Model") as HTMLInputElement).value).toBe("gpt-5");
  });

  it("does not reuse the previous target's retained steps when the new target cannot load", async () => {
    mocks.getTaskExecution.mockImplementation(async (slug: string, repo: string) => {
      if (repo !== "/b" || slug === "other") throw new Error("Retained definition unavailable");
      return { definition } as TaskExecutionReply;
    });
    renderPage();
    await selectTarget();
    fireEvent.change(screen.getByLabelText("Target step"), { target: { value: "repair" } });
    expect((screen.getByRole("button", { name: "Confirm handoff" }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.change(screen.getByLabelText("Target task"), { target: { value: taskKey(otherTask) } });
    await screen.findByText("Error: Retained definition unavailable");
    expect(screen.queryByRole("option", { name: "Retained repair" })).toBeNull();
    expect((screen.getByRole("button", { name: "Confirm handoff" }) as HTMLButtonElement).disabled).toBe(true);
    expect(mocks.sendReviewHandoff).not.toHaveBeenCalled();
  });
});
