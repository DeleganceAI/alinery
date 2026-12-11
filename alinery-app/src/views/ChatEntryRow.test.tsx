import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACTOR, type ChatEntry, TYPE_LABEL } from "../chat/types";
import { ChatEntryRow } from "./ChatEntryRow";

vi.mock("../WindowChrome", () => ({ WindowControls: () => null }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ChatEntryRow", () => {
  it("approves with the extension request id, not the journal row id", () => {
    const onApprove = vi.fn();
    render(
      <ChatEntryRow
        entry={{
          id: "e9",
          actor: ACTOR.alinery,
          type: "approval",
          requestId: "ui-confirm",
          action: "Allow git push",
          detail: "",
        }}
        onApprove={onApprove}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    expect(onApprove).toHaveBeenCalledWith("ui-confirm", true);
    fireEvent.click(screen.getByRole("button", { name: "Deny" }));
    expect(onApprove).toHaveBeenCalledWith("ui-confirm", false);
  });

  it("labels a follow_up row as queued without actor labels", () => {
    expect(TYPE_LABEL.follow_up).toBe("Queued");
    const html = render(<ChatEntryRow entry={{ id: "f1", at: Date.now(), actor: ACTOR.you, type: "follow_up", text: "Continue." }} showActorLabels={false} />).container.innerHTML;
    expect(html).toContain("queued · after this turn");
    expect(html).toContain("Continue.");
  });

  it("marks a refused send as not sent and keeps its Copy button even where copy buttons are hidden", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const { container } = render(<ChatEntryRow entry={{ id: "p1", at: Date.now(), actor: ACTOR.you, type: "prompt", text: "Continue.", failed: true }} showCopyButton={false} />);
    expect(container.querySelector(".chat-status-bad")?.textContent).toBe("not sent");
    fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("Continue."));
    cleanup();
    const sent = render(<ChatEntryRow entry={{ id: "p2", at: Date.now(), actor: ACTOR.you, type: "prompt", text: "Continue." }} showCopyButton={false} />).container;
    expect(sent.textContent).not.toContain("not sent");
    expect(sent.querySelector("button[title='Copy message']")).toBeNull();
  });

  it("does not put the queued kicker on a prompt", () => {
    const html = render(<ChatEntryRow entry={{ id: "p1", at: Date.now(), actor: ACTOR.you, type: "prompt", text: "Continue." }} showActorLabels={false} />).container.innerHTML;
    expect(html).not.toContain("queued · after this turn");
  });

  it("renders image thumbnails and file chips on prompt and follow_up, including empty captions", () => {
    const attachments = [
      { kind: "image" as const, name: "shot.png", mimeType: "image/png", src: "data:image/png;base64,aa" },
      { kind: "file" as const, name: "notes.pdf" },
    ];
    const prompt = {
      id: "p1",
      at: Date.now(),
      actor: ACTOR.you,
      type: "prompt" as const,
      text: "Look",
      attachments,
    };
    const { container: promptNode } = render(<ChatEntryRow entry={prompt as ChatEntry} />);
    const promptImg = promptNode.querySelector(".chat-prompt-image img");
    expect(promptImg?.getAttribute("alt")).toBe("shot.png");
    expect(promptImg?.getAttribute("src")).toBe("data:image/png;base64,aa");
    expect(promptNode.querySelector(".chat-entry-chips")?.textContent).toContain("notes.pdf");

    const followUp = {
      id: "f1",
      at: Date.now(),
      actor: ACTOR.you,
      type: "follow_up" as const,
      text: "",
      attachments,
    };
    const { container: followNode } = render(<ChatEntryRow entry={followUp as ChatEntry} showActorLabels={false} />);
    expect(followNode.querySelector(".chat-text-body")).toBeNull();
    expect(followNode.querySelector(".chat-prompt-image img")?.getAttribute("alt")).toBe("shot.png");
    expect(followNode.querySelector(".chat-entry-chips")?.textContent).toContain("notes.pdf");
    expect(followNode.textContent).toContain("queued · after this turn");
  });

  it("copies prompt and assistant message bodies from the bubble action", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

    const attachments = [
      { kind: "image" as const, name: "shot.png", mimeType: "image/png", src: "data:image/png;base64,aa" },
      { kind: "file" as const, name: "notes.pdf" },
    ];
    render(<ChatEntryRow entry={{ id: "p1", at: Date.now(), actor: ACTOR.you, type: "prompt", text: "Look\nhere", attachments }} />);

    fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("Look\nhere\nAttached image: shot.png\nAttached file: notes.pdf"));
    expect(screen.getByRole("button", { name: "Copied message" })).toBeTruthy();

    cleanup();
    writeText.mockClear();
    render(<ChatEntryRow entry={{ id: "a1", at: Date.now(), actor: ACTOR.agent, type: "text", text: "Done." }} />);

    fireEvent.click(screen.getByRole("button", { name: "Copy message" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("Done."));
    const copyButton = screen.getByRole("button", { name: "Copied message" });
    const body = copyButton.closest(".chat-msg-body");
    expect(body).toBeTruthy();
    expect(copyButton.closest(".chat-msg-copy-row")).toBeTruthy();
    expect(body?.textContent).toBe("Done.");
  });
});

describe("ChatEntryRow markdown + copy", () => {
  it("renders finished agent text as markdown", () => {
    const html = render(<ChatEntryRow entry={{ id: "t1", at: Date.now(), actor: ACTOR.agent, type: "text", text: "## Heading\n\n- item **bold**" }} />).container.innerHTML;
    expect(html).toContain("<h2>Heading</h2>");
    expect(html).toContain("<li>");
    expect(html).toContain("<strong>bold</strong>");
  });

  it("streaming agent text stays plain and has no copy button", () => {
    const { container } = render(<ChatEntryRow entry={{ id: "t2", at: Date.now(), actor: ACTOR.agent, type: "text", text: "partial **chunk", streaming: true }} />);
    expect(container.querySelector(".chat-text-body")).toBeTruthy();
    expect(container.querySelector("button[title='Copy message']")).toBeNull();
  });

  it("copies the raw message text from the copy button", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const { container } = render(<ChatEntryRow entry={{ id: "t3", at: Date.now(), actor: ACTOR.agent, type: "text", text: "## Heading" }} />);
    const copyButton = container.querySelector("button[title='Copy message']");
    expect(copyButton).toBeTruthy();
    fireEvent.click(copyButton as HTMLButtonElement);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("## Heading"));
  });

  it("hides copy buttons when disabled", () => {
    const { container } = render(<ChatEntryRow entry={{ id: "t4", at: Date.now(), actor: ACTOR.agent, type: "text", text: "Copy me" }} showCopyButton={false} />);
    expect(container.querySelector("button[title='Copy message']")).toBeNull();
    expect(container.querySelector(".chat-msg-body")?.textContent).toBe("Copy me");
  });
});

describe("compaction row", () => {
  const entry: ChatEntry = { id: "c1", actor: ACTOR.vinculum, type: "compaction", text: "the folded summary body", reason: "manual" };

  it("stays collapsed until toggled, reports aria-expanded, and does not move scroll", () => {
    const scroller = document.createElement("div");
    scroller.scrollTop = 40;
    document.body.append(scroller);
    const view = render(<ChatEntryRow entry={entry} />, { container: scroller });
    const button = screen.getByRole("button", { name: "Context compacted · manual" });
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(view.container.textContent).not.toContain("the folded summary body");
    button.focus();
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(view.container.textContent).toContain("the folded summary body");
    expect(scroller.scrollTop).toBe(40);
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(view.container.textContent).not.toContain("the folded summary body");
    view.unmount();
    scroller.remove();
  });

  it.each([true, false])("does not call a compaction the agent when showActorLabels is %s", (showActorLabels) => {
    const view = render(<ChatEntryRow entry={entry} showActorLabels={showActorLabels} />);
    const article = view.container.querySelector("article");
    expect(article).not.toBeNull();
    expect(article?.getAttribute("aria-label") ?? "").not.toContain("Agent");
    expect(article?.className ?? "").not.toContain("chat-msg-agent");
    expect(view.container.querySelector(".chat-msg-who")).toBeNull();
    expect(view.container.textContent).not.toContain("Agent");
    expect(screen.getByRole("button", { name: "Context compacted · manual" })).toBeTruthy();
    view.unmount();
  });
});
