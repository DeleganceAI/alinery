import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createdTask, journalItems } from "../chat/journalRows";
import type { ChatEntry } from "../chat/types";
import { ACTOR } from "../chat/types";
import { ChatTaskCard, OpenChatTaskContext } from "./ChatTaskCard";

vi.mock("../sync/board", () => ({ useBoardTask: () => ({ name: "Dashboard", playbook_title: "Superdevelop", current_step_title: "Clarify" }) }));

afterEach(cleanup);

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
      <OpenChatTaskContext.Provider value={open}>
        <ChatTaskCard task={task} />
      </OpenChatTaskContext.Provider>,
    );
    fireEvent.click(screen.getByRole("button", { name: /Dashboard.*Superdevelop · Clarify.*Open/ }));
    expect(open).toHaveBeenCalledWith(task);
  });
});
