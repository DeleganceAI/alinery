import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createdTask, journalItems } from "../chat/journalRows";
import type { ChatEntry } from "../chat/types";
import { ACTOR } from "../chat/types";
import { ChatTaskCard, OpenChatTaskContext } from "./ChatTaskCard";

vi.mock("../WindowChrome", () => ({ WindowControls: () => null }));
vi.mock("../sync/board", () => ({
  useBoardTask: () => ({ name: "Dashboard", playbook_title: "Superdevelop", current_step_title: "Clarify" }),
  useTaskActivityMap: () => ({ "/r:dash-board": { status: "waiting_for_input", active_session: null } }),
}));
vi.mock("./ChatModelBar", () => ({
  ChatModelBar: ({ model, onPickModel }: { model: string; onPickModel: (m: string) => void }) => (
    <button type="button" onClick={() => onPickModel("other/model")}>
      {model}
    </button>
  ),
}));

const createTaskForRepo = vi.hoisted(() => vi.fn(async (_a: unknown) => ({ task: { slug: "dash-board" }, errors: [] })));
vi.mock("../sync/tasks", () => ({ createTaskForRepo }));
const taskSourceBranchesForRepo = vi.hoisted(() =>
  vi.fn(async (repo: string) => ({
    branches:
      repo === "/other"
        ? [
            { full_ref: "refs/heads/dev", name: "dev" },
            { full_ref: "refs/heads/main", name: "main" },
          ]
        : [
            { full_ref: "refs/heads/main", name: "main" },
            { full_ref: "refs/heads/release", name: "release" },
          ],
    head: { kind: "branch", full_ref: repo === "/other" ? "refs/heads/dev" : "refs/heads/main", name: repo === "/other" ? "dev" : "main" },
    selected: null,
  })),
);
vi.mock("../sync/git", () => ({ taskSourceBranchesForRepo }));
const promptChatThread = vi.hoisted(() => vi.fn(async (..._a: unknown[]) => ({})));
vi.mock("../sync/chat", () => ({ promptChatThread }));
vi.mock("../sync/settings", () => ({ useRepoSettings: () => ({ settings: { effective: { defaults: { model: "the/model" } } } }) }));
vi.mock("../sync/playbooks", () => ({
  readPlaybook: async () => ({ source: { reference: { scope: "bundled", key: "superdevelop" } }, source_text: "SOURCE", definition: { title: "SuperDevelop", step: [] } }),
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.clearAllMocks();
});

const call = (tool: string, args: string): Extract<ChatEntry, { type: "tool_call" }> =>
  ({ id: "c1", actor: ACTOR.agent, ts: 0, type: "tool_call", tool, args, status: "ok" }) as never;
const reply = (text: string): ChatEntry => ({ id: "r1", actor: ACTOR.agent, ts: 0, type: "tool_result", tool: "tool", text, status: "ok" }) as never;
const made = call("mcp__alinery__alinery_create_task", '{"repo":"/r","name":"Dash \\"board\\"","start":true}');

const context = (open = vi.fn(), openPage = vi.fn(), openEditor = vi.fn()) => ({
  repoPath: "/r",
  threadId: "t1",
  open,
  openPage,
  openEditor,
  openProviders: vi.fn(),
  knownRepos: ["/r", "/other"],
});
const task = { repoPath: "/r", slug: "dash-board", name: 'Dash "board"' };

describe("a task in the conversation", () => {
  it("is read from the create call and its reply, and from no other call", () => {
    expect(createdTask(made, '{"task":{"slug":"dash-board","name":"x"},"errors":[]}')).toEqual(task);
    expect(createdTask(made, "the daemon returned no task")).toBeNull();
    expect(createdTask(call("mcp__alinery__alinery_get_task", '{"repo":"/r"}'), '{"slug":"a"}')).toBeNull();
  });

  it("gets its own journal row, with the tool calls shown or hidden", () => {
    const entries = [made, reply('{"task":{"slug":"dash-board"}}')];
    expect(journalItems(entries, false).map((item) => item.kind)).toEqual(["work", "task"]);
    expect(journalItems(entries, false, () => false)).toEqual([{ kind: "task", key: "task:c1", offer: { name: 'Dash "board"', description: "", playbook: undefined }, task }]);
  });

  it("shows a made task closed, with both ways to open it, only where a task can open beside the chat", () => {
    const open = vi.fn();
    const openPage = vi.fn();
    const card = <ChatTaskCard id="task:c1" offer={{ name: "Dash", description: "Build it. Then test." }} task={task} />;
    const { rerender } = render(card);
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<OpenChatTaskContext.Provider value={context(open, openPage)}>{card}</OpenChatTaskContext.Provider>);
    expect(screen.getByRole("button", { name: /Superdevelop · Clarify.*Waiting on you.*Dashboard/ }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText(/Build it/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "View here" }));
    expect(open).toHaveBeenCalledWith({ ...task, name: "Dash" });
    fireEvent.click(screen.getByRole("button", { name: "Open in Tasks" }));
    expect(openPage).toHaveBeenCalledWith({ ...task, name: "Dash" });
    // A made task is what it is: the row is only for the repository and branch still to be chosen.
    expect(screen.queryByRole("combobox", { name: "Repository" })).toBeNull();
  });

  it("is offered open, and Create task makes and starts it, tells the agent, and leaves the task's card", async () => {
    const open = vi.fn();
    const offer = call("alinery_propose_task", '{"name":"Dash","description":"Build **it**.","playbook":{"scope":"bundled","key":"superdevelop"}}');
    const items = journalItems([offer, reply("Shown to the user")], false, () => false);
    expect(items).toEqual([
      { kind: "task", key: "task:c1", offer: { name: "Dash", description: "Build **it**.", playbook: { scope: "bundled", key: "superdevelop" } }, task: undefined },
    ]);
    const item = items[0] as Extract<(typeof items)[number], { kind: "task" }>;
    render(
      <OpenChatTaskContext.Provider value={context(open)}>
        <ChatTaskCard id={item.key} offer={item.offer} />
      </OpenChatTaskContext.Provider>,
    );
    expect(await screen.findByText("SuperDevelop")).toBeTruthy();
    expect(screen.getByText("Proposed task")).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Starting branch" })).toHaveProperty("value", "refs/heads/main"));
    expect(screen.getByRole("combobox", { name: "Repository" })).toHaveProperty("value", "/r");
    fireEvent.click(screen.getByRole("button", { name: "Revise with Ava" }));
    expect(promptChatThread).toHaveBeenCalledWith("/r", "t1", expect.stringContaining('revise the proposed task "Dash"'));
    fireEvent.click(screen.getByRole("button", { name: "the/model" }));
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    const created = { repoPath: "/r", slug: "dash-board", name: "Dash" };
    await waitFor(() => expect(open).toHaveBeenCalledWith(created));
    expect(createTaskForRepo).toHaveBeenCalledWith({
      repoPath: "/r",
      request: {
        name: "Dash",
        description: "Build **it**.",
        playbook: { reference: { scope: "bundled", key: "superdevelop" }, source: "SOURCE" },
        launch_defaults: { harness: "vinculum", model: "other/model" },
        base_ref: "refs/heads/main",
        start: true,
      },
    });
    expect(promptChatThread).toHaveBeenCalledWith("/r", "t1", expect.stringContaining('"Dash" now exists as task dash-board and is running'));
    // The offer is now the task: no second Create task, here or after a reload.
    expect(screen.queryByRole("button", { name: "Create task" })).toBeNull();
    expect(screen.getByRole("button", { name: "View here" })).toBeTruthy();
    expect(localStorage.getItem("alinery.chatProposalTask.task:c1")).toBe("dash-board");
    expect(localStorage.getItem("alinery.chatProposalTaskRepo.task:c1")).toBe("/r");
  });

  it("shows the repository and starting branch it will use, and both can be changed before creating", async () => {
    const open = vi.fn();
    const openEditor = vi.fn();
    const offer = call("alinery_propose_task", '{"name":"Dash","description":"Build it.","playbook":{"scope":"bundled","key":"superdevelop"}}');
    const items = journalItems([offer, reply("Shown to the user")], false, () => false);
    const item = items[0] as Extract<(typeof items)[number], { kind: "task" }>;
    render(
      <OpenChatTaskContext.Provider value={context(open, vi.fn(), openEditor)}>
        <ChatTaskCard id={item.key} offer={item.offer} />
      </OpenChatTaskContext.Provider>,
    );
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Starting branch" })).toHaveProperty("value", "refs/heads/main"));
    expect(screen.getByRole("combobox", { name: "Repository" })).toHaveProperty("value", "/r");
    // The same options the create page offers: the known repositories, and the chosen repository's branches.
    expect(Array.from(screen.getByRole("combobox", { name: "Repository" }).querySelectorAll("option")).map((option) => option.textContent)).toEqual(["/r", "/other"]);
    expect(Array.from(screen.getByRole("combobox", { name: "Starting branch" }).querySelectorAll("option")).map((option) => option.textContent)).toEqual([
      "main — current",
      "release",
    ]);
    // A changed repository reads its own branches and starts on its own HEAD.
    fireEvent.change(screen.getByRole("combobox", { name: "Repository" }), { target: { value: "/other" } });
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Starting branch" })).toHaveProperty("value", "refs/heads/dev"));
    expect(taskSourceBranchesForRepo).toHaveBeenLastCalledWith("/other", null);
    fireEvent.change(screen.getByRole("combobox", { name: "Starting branch" }), { target: { value: "refs/heads/main" } });
    // The editor opens on what the card is set to, not on its own defaults.
    fireEvent.click(screen.getByRole("button", { name: "Open in editor" }));
    expect(openEditor).toHaveBeenCalledWith(expect.objectContaining({ name: "Dash" }), { repoPath: "/other", baseRef: "refs/heads/main" });
    await waitFor(() => expect(screen.getByRole("button", { name: "Create task" })).not.toHaveProperty("disabled", true));
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(open).toHaveBeenCalledWith({ repoPath: "/other", slug: "dash-board", name: "Dash" }));
    expect(createTaskForRepo).toHaveBeenCalledWith(
      expect.objectContaining({
        repoPath: "/other",
        request: expect.objectContaining({ base_ref: "refs/heads/main", start: true }),
      }),
    );
  });
});
