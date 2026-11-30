import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createdTask, journalItems } from "../chat/journalRows";
import type { ChatEntry } from "../chat/types";
import { ACTOR } from "../chat/types";
import { ChatTaskCard, ChatTaskProposalCard, OpenChatTaskContext } from "./ChatTaskCard";

vi.mock("../WindowChrome", () => ({ WindowControls: () => null }));
vi.mock("../sync/board", () => ({ useBoardTask: () => ({ name: "Dashboard", playbook_title: "Superdevelop", current_step_title: "Clarify" }) }));

const createTaskForRepo = vi.hoisted(() => vi.fn(async (_a: unknown) => ({ task: { slug: "dash-board" }, errors: [] })));
vi.mock("../sync/tasks", () => ({ createTaskForRepo }));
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

describe("a task the agent made", () => {
  it("is read from the create call and its reply, and from no other call", () => {
    expect(createdTask(made, '{"task":{"slug":"dash-board","name":"x"},"errors":[]}')).toEqual({ repoPath: "/r", slug: "dash-board", name: 'Dash "board"' });
    expect(createdTask(made, "the daemon returned no task")).toBeNull();
    expect(createdTask(call("mcp__alinery__alinery_get_task", '{"repo":"/r"}'), '{"slug":"a"}')).toBeNull();
  });

  it("gets its own journal row, with the tool calls shown or hidden", () => {
    const entries = [made, reply('{"task":{"slug":"dash-board"}}')];
    const task = { repoPath: "/r", slug: "dash-board", name: 'Dash "board"' };
    expect(journalItems(entries, false).map((item) => item.kind)).toEqual(["work", "task"]);
    expect(journalItems(entries, false, () => false)).toEqual([{ kind: "task", key: "task:r1", task }]);
  });

  it("shows as a card that opens the task, only where a task can open beside the chat", () => {
    const open = vi.fn();
    const task = { repoPath: "/r", slug: "dash-board", name: 'Dash "board"' };
    const { rerender } = render(<ChatTaskCard task={task} />);
    expect(screen.queryByRole("button")).toBeNull();
    rerender(
      <OpenChatTaskContext.Provider value={{ repoPath: "/r", open }}>
        <ChatTaskCard task={task} />
      </OpenChatTaskContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Dashboard.*Superdevelop · Clarify.*Open/ }));
    expect(open).toHaveBeenCalledWith(task);
  });

  it("is offered as a card whose Create task makes and starts it, then is the task's card", async () => {
    const open = vi.fn();
    const offer = call("alinery_propose_task", '{"name":"Dash","description":"Build **it**.","playbook":{"scope":"bundled","key":"superdevelop"}}');
    const items = journalItems([offer, reply("Shown to the user")], false, () => false);
    expect(items).toEqual([
      { kind: "proposal", key: "proposal:c1", proposal: { name: "Dash", description: "Build **it**.", playbook: { scope: "bundled", key: "superdevelop" } } },
    ]);
    const item = items[0] as Extract<(typeof items)[number], { kind: "proposal" }>;
    render(
      <OpenChatTaskContext.Provider value={{ repoPath: "/r", open }}>
        <ChatTaskProposalCard id={item.key} proposal={item.proposal} />
      </OpenChatTaskContext.Provider>,
    );
    expect(await screen.findByText("SuperDevelop")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    const made = { repoPath: "/r", slug: "dash-board", name: "Dash" };
    await waitFor(() => expect(open).toHaveBeenCalledWith(made));
    expect(createTaskForRepo).toHaveBeenCalledWith({
      repoPath: "/r",
      request: { name: "Dash", description: "Build **it**.", playbook: { reference: { scope: "bundled", key: "superdevelop" }, source: "SOURCE" }, start: true },
    });
    // The offer is now the task: no second Create task, here or after a reload.
    expect(screen.queryByRole("button", { name: "Create task" })).toBeNull();
    expect(localStorage.getItem("alinery.chatProposalTask.proposal:c1")).toBe("dash-board");
  });
});
