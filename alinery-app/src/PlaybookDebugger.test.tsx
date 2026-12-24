import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PlaybookDebugger, PlaybookWarnings } from "./PlaybookDebugger";
import type { NormalizedStep } from "./types";

vi.mock("./ipc", async () => {
  // The hoisted factory runs before static imports when shared.tsx imports the IPC boundary.
  const { mockIpc } = await import("./test/mockIpc");
  return mockIpc();
});
afterEach(cleanup);

const step = (key: string, inputs: string[], outputs: string[]): NormalizedStep => ({
  key,
  title: key,
  short: key,
  is_coding_step: false,
  auto_advance_default: true,
  inputs: inputs.map((path) => ({ path, mode: "single" })),
  outputs: outputs.map((path) => ({ path })),
  model: "",
  harness: "",
  prompt: "",
});

it("a warned playbook opens the simulator, which shows the failure and copies a fix prompt for it", async () => {
  const writeText = vi.fn((_text: string) => Promise.resolve());
  Object.assign(navigator, { clipboard: { writeText } });
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
    this.open = true;
  };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
    this.open = false;
  };
  const steps = [
    step("gather", ["ticket.md"], ["evidence.md"]),
    step("draft", ["evidence.md"], ["draft.md"]),
    step("decide", ["evidence.md", "draft.md"], ["ticket.md", "stop.md"]),
  ];
  render(<PlaybookWarnings steps={steps} name="Survey" />);
  fireEvent.click(screen.getByRole("button", { name: "Watch it in the simulator" }));
  expect(await screen.findByText("The simulator found a problem.")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Show me" }));
  expect(screen.getByText("Stopped at the failure: decide (session 2) was given the old copy (red arrow).").getAttribute("role")).toBe("status");
  expect(screen.getByText("draft.md (old copy)")).toBeTruthy();

  // The second of the two: the first is the warning's own prompt.
  fireEvent.click(screen.getAllByRole("button", { name: "Copy fix prompt for your AI" })[1]);
  expect(writeText.mock.calls[0][0]).toContain("Alinery simulated runs of this playbook");
  expect(writeText.mock.calls[0][0]).toContain('The step "decide" read an old draft.md with a new evidence.md.');
});

it("renders advisory simulator warnings in amber without reporting blocking problems", async () => {
  const steps: NormalizedStep[] = [
    { ...step("plan", ["ticket.md"], ["plan.md"]), title: "Plan" },
    { ...step("synth", ["plan.md"], ["final.md"]), title: "Synthesize" },
  ];
  render(<PlaybookDebugger steps={steps} name="Survey" />);
  expect(await screen.findByText("The simulator noted an advisory warning.")).toBeTruthy();
  expect(screen.getByText(/The terminal step "Synthesize" writes final output final\.md without ticket\.md in its inputs/)).toBeTruthy();
  expect(screen.getByText(/No problem found\./)).toBeTruthy();
  expect(screen.queryByText(/The simulator found a problem/)).toBeNull();
});
