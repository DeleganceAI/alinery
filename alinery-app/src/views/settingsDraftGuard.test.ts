import { fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { ConfirmHost } from "../confirm";
import type * as IpcFixtures from "../test/mockIpc";
import { confirmDiscardSettingsDraft, customSystemPromptDirty } from "./settingsDraftGuard";

vi.mock("../ipc", async () => {
  const { mockIpc } = await vi.importActual<typeof IpcFixtures>("../test/mockIpc");
  return mockIpc();
});

describe("customSystemPromptDirty", () => {
  it("compares exact strings only after globals have loaded", () => {
    expect(customSystemPromptDirty(undefined, "draft")).toBe(false);
    expect(customSystemPromptDirty("same", "same")).toBe(false);
    expect(customSystemPromptDirty("same", "Same")).toBe(true);
    expect(customSystemPromptDirty("text\n", "text")).toBe(true);
    expect(customSystemPromptDirty("", " ")).toBe(true);
  });
});

describe("confirmDiscardSettingsDraft", () => {
  it("cancels when no confirmation host is mounted", async () => {
    await expect(confirmDiscardSettingsDraft()).resolves.toBe(false);
  });

  it("uses danger/ghost choices, focuses cancel, and answers true only for discard", async () => {
    render(createElement(ConfirmHost));
    const answer = confirmDiscardSettingsDraft();
    expect(await screen.findByText("Discard unsaved settings?")).toBeTruthy();
    expect(screen.getByText("The custom system prompt has not been saved.")).toBeTruthy();
    const discard = screen.getByRole("button", { name: "Discard" });
    const cancel = screen.getAllByRole("button", { name: "Cancel" }).find((button) => button.classList.contains("ghost"));
    if (!cancel) throw new Error("Cancel is missing");
    expect(discard.className).toContain("danger");
    expect(cancel?.className).toContain("ghost");
    expect(cancel.hasAttribute("data-autofocus")).toBe(true);
    expect(discard.hasAttribute("data-autofocus")).toBe(false);
    fireEvent.click(discard);
    await expect(answer).resolves.toBe(true);

    const cancelled = confirmDiscardSettingsDraft();
    const buttons = await screen.findAllByRole("button", { name: "Cancel" });
    const cancelAgain = buttons.find((button) => button.classList.contains("ghost"));
    if (!cancelAgain) throw new Error("Cancel is missing");
    fireEvent.click(cancelAgain);
    await expect(cancelled).resolves.toBe(false);
  });
});
