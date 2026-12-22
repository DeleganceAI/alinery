import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ArtifactCommentsPanel, focusCommentOpener } from "./ArtifactCommentsPanel";
import type { ArtifactComment } from "./ArtifactMarkdown";

vi.mock("./WindowChrome", () => ({ WindowControls: () => null }));

afterEach(cleanup);

const anchor = { anchor_id: "p:3-3:aa", anchor_kind: "p", anchor_label: "Ship it.", anchor_excerpt: "Ship it.", line_start: 3, line_end: 3 };
const later = { ...anchor, anchor_id: "p:9-9:bb", anchor_excerpt: "Later block.", line_start: 9, line_end: 9 };
const comment = (id: string, at: typeof anchor, body: string, created_at_ms: number, author?: string): ArtifactComment => ({
  id,
  artifact: "a.md",
  ...at,
  body,
  created_at_ms,
  author,
});

function panel(props: Partial<Parameters<typeof ArtifactCommentsPanel>[0]> = {}) {
  return (
    <ArtifactCommentsPanel
      comments={[]}
      active={null}
      body=""
      canSave={false}
      placeholder="Add a comment..."
      inputRef={createRef<HTMLTextAreaElement>()}
      focused={null}
      onBodyChange={() => {}}
      onKeyDown={() => {}}
      onSave={() => {}}
      onDiscard={() => {}}
      onClose={() => {}}
      {...props}
    />
  );
}

describe("ArtifactCommentsPanel", () => {
  it("keeps the text being typed itself, and hands it to the page before a save", () => {
    const calls: string[] = [];
    // A page that never catches up: `body` stays empty whatever is typed.
    render(panel({ active: anchor, onBodyChange: (body) => calls.push(`body:${body}`), onSave: () => calls.push("save") }));
    const input = screen.getByLabelText("Comment") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "Which release?" } });
    expect(input.value).toBe("Which release?");
    calls.length = 0;
    fireEvent.click(screen.getByRole("button", { name: "Save comment" }));
    expect(calls).toEqual(["body:Which release?", "save"]);
  });

  it("names a comment on the whole artifact, with no part of it to go to", () => {
    const whole = { anchor_id: "", anchor_kind: "", anchor_label: "", anchor_excerpt: "", line_start: 0, line_end: 0 };
    render(panel({ comments: [comment("c1", whole, "Good to go.", 1), comment("c2", anchor, "Which release?", 2)], active: whole }));
    expect(screen.getAllByTitle("Show in the artifact").length).toBe(1);
    // Escape in its reply, which took the Reply button's place, comes back to the heading.
    focusCommentOpener(null);
    expect(document.activeElement).toBe(screen.getByText("Whole artifact"));
  });

  it("saves on Enter, and starts a new line with Shift or Cmd", () => {
    const onSave = vi.fn();
    render(panel({ active: anchor, onSave }));
    const input = screen.getByLabelText("Comment") as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: "One" } });
    // Shift+Enter is the textarea's own new line; Cmd+Enter is put in here.
    expect(fireEvent.keyDown(input, { key: "Enter", shiftKey: true })).toBe(true);
    input.setSelectionRange(3, 3);
    fireEvent.keyDown(input, { key: "Enter", metaKey: true });
    expect(input.value).toBe("One\n");
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSave).toHaveBeenCalledOnce();
  });

  it("groups comments at one anchor into a thread in document order, replies oldest first", () => {
    const onOpen = vi.fn();
    render(
      panel({
        comments: [comment("c3", later, "On the later block", 5), comment("c2", anchor, "A reply", 20, "sam@example.com"), comment("c1", anchor, "The first word", 10)],
        onOpen,
      }),
    );
    const threads = document.querySelectorAll<HTMLElement>(".comment-thread");
    expect([...threads].map((thread) => thread.dataset.thread)).toEqual(["p:3-3:aa", "p:9-9:bb"]);
    const bodies = [...threads[0].querySelectorAll(".comment-body")].map((body) => body.textContent);
    expect(bodies).toEqual(["The first word", "A reply"]);
    expect(threads[0].querySelectorAll(".comment-entry.reply").length).toBe(1);
    expect(within(threads[0]).getByText("You")).toBeDefined();
    expect(within(threads[0]).getByText("sam")).toBeDefined();

    fireEvent.click(within(threads[0]).getByRole("button", { name: "Reply" }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ anchor_id: "p:3-3:aa" }));
  });

  it("writes inside the thread it replies to, and gives a new anchor its own card", () => {
    const { rerender } = render(panel({ comments: [comment("c1", anchor, "The first word", 10)], active: anchor, body: "x", canSave: true }));
    expect(within(document.querySelector<HTMLElement>(".comment-thread") as HTMLElement).getByPlaceholderText("Reply...")).toBeDefined();

    rerender(panel({ comments: [comment("c1", anchor, "The first word", 10)], active: later }));
    const threads = document.querySelectorAll<HTMLElement>(".comment-thread");
    expect(threads.length).toBe(2);
    expect(within(threads[1]).getByPlaceholderText("Add a comment...")).toBeDefined();
    expect(within(threads[1]).getByText("Later block.")).toBeDefined();
  });

  it("offers to remove the user's own comments, not a teammate's", () => {
    const onDelete = vi.fn();
    const mine = comment("c1", anchor, "Mine.", 1000);
    render(panel({ comments: [mine, comment("c2", anchor, "Theirs.", 2000, "ada@example.com")], onDelete }));
    const remove = screen.getAllByRole("button", { name: "Remove comment" });
    expect(remove).toHaveLength(1);
    fireEvent.click(remove[0]);
    expect(onDelete).toHaveBeenCalledWith(mine);
  });

  it("lists a draft left on another anchor, to resume or discard", () => {
    const onOpen = vi.fn();
    const onDiscardDraft = vi.fn();
    render(panel({ drafts: [{ ...later, body: "half a thought" }], onOpen, onDiscardDraft }));
    expect(screen.getByText("half a thought")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ anchor_id: "p:9-9:bb" }));
    fireEvent.click(screen.getByRole("button", { name: "Discard" }));
    expect(onDiscardDraft).toHaveBeenCalledWith("p:9-9:bb");
  });
});
