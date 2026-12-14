import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_APPEARANCE } from "../appearance";
import { fakeArtifacts } from "../test/artifactHooks";
import { fakeBoard } from "../test/boardHooks";
import { mockIpc } from "../test/mockIpc";
import type { AppearancePrefs, Task } from "../types";
import { TaskDetail } from "./TaskDetail";

const task = (over: Partial<Task> = {}): Task =>
  ({
    name: "A Task",
    slug: "a-task",
    requested_slug: "a-task",
    branch: "a-task-branch",
    worktree: "/w/a-task",
    has_worktree: true,
    created: 1,
    archived: false,
    pr_url: "",
    linear_id: "",
    github_issue: "",
    playbook: "superdevelop",
    draft: false,
    auto_advance: [],
    ...over,
  }) as Task;

vi.mock("../sync/artifacts", async (actual) => (await import("../test/artifactHooks")).artifactHooks(await actual()));
vi.mock("../sync/board", async (actual) => (await import("../test/boardHooks")).boardHooks(await actual()));
vi.mock("../ipc", () => mockIpc({}));

beforeEach(() => {
  fakeBoard.reset();

  fakeArtifacts.reset();
});

afterEach(cleanup);

const noop = () => {};

describe("TaskDetail artifact pane width", () => {
  it("applies the stored viewer width as a CSS variable", () => {
    render(
      <TaskDetail
        slug="a-task"
        repoPath="/r"
        initialTask={task()}
        onBack={noop}
        renderSession={() => null}
        onNewSession={noop}
        onOpenRelatedTask={noop}
        onDuplicate={noop}
        duplicating={false}
        registerNav={noop}
        appearance={{ ...DEFAULT_APPEARANCE, artifact_viewer_width: 480 }}
        onAppearanceChange={vi.fn()}
      />,
    );

    expect((document.querySelector(".detail.taskdetail") as HTMLElement).style.getPropertyValue("--artifact-width")).toBe("480px");
  });
});

describe("TaskDetail rollout Sessions width", () => {
  it.each([false, true])("passes normalized flat Sessions width in pane=%s and updates it live", async (pane) => {
    const show = (width: unknown) => (
      <TaskDetail
        slug="a-task"
        repoPath="/r"
        initialTask={task()}
        pane={pane ? { onFullView: noop } : undefined}
        onBack={noop}
        renderSession={() => null}
        onNewSession={noop}
        onOpenRelatedTask={noop}
        onDuplicate={noop}
        duplicating={false}
        registerNav={noop}
        appearance={{ ...DEFAULT_APPEARANCE, chat_max_width: width, ava_chat: { chat_max_width: "1200" } } as AppearancePrefs}
        onAppearanceChange={vi.fn()}
      />
    );
    const { container, rerender } = render(show("600"));
    if (!pane) fireEvent.click(screen.getByRole("button", { name: "Show rollout view" }));
    const root = () => container.querySelector<HTMLElement>(".rollout");
    await waitFor(() => expect(root()?.style.getPropertyValue("--rollout-max-width")).toBe("600px"));
    const original = root();
    for (const [value, css] of [
      ["none", "none"],
      ["1200", "1200px"],
      [undefined, "900px"],
      ["invalid", "900px"],
      ["900", "900px"],
    ]) {
      rerender(show(value));
      await waitFor(() => expect(root()?.style.getPropertyValue("--rollout-max-width")).toBe(css));
      expect(root()).toBe(original);
    }
  });
});
