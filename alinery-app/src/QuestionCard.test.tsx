import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuestionCard } from "./QuestionCard";
import type { AskedQuestion } from "./questionAnswers";

const option = (label: string) => ({ label, description: "", recommended: false });
const questions: AskedQuestion[] = [
  { question: "Which provider?", options: [option("GitHub"), option("Both")] },
  { question: "Anything else?", options: [] },
  { question: "Ship today?", options: [option("Yes"), option("No")] },
];

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("QuestionCard", () => {
  it("a pick moves on to a free-text question and stays there, keeping the answer", () => {
    render(<QuestionCard id="ask-advance" questions={questions} busy={false} onSend={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /GitHub/ }));
    act(() => vi.runAllTimers());
    // The typed row took focus before the second question was drawn; its focus handler must not write the first one back.
    expect(screen.getByText("Anything else?")).toBeDefined();
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Your own answer" }));
    fireEvent.click(screen.getByRole("button", { name: "Previous question" }));
    expect(screen.getByRole("button", { name: /GitHub/ }).getAttribute("aria-pressed")).toBe("true");
  });

  it("a dot clicked during a pick's beat is where the card stays", () => {
    render(<QuestionCard id="ask-beat" questions={questions} busy={false} onSend={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /GitHub/ }));
    fireEvent.click(screen.getByRole("button", { name: "Question 3" }));
    act(() => vi.runAllTimers());
    expect(screen.getByText("Ship today?")).toBeDefined();
  });

  it("leaves the keyboard where it is beside a list, and Tab still reaches it", () => {
    const { container } = render(<QuestionCard id="ask-quiet" questions={questions} busy={false} autoFocus={false} onSend={vi.fn()} />);
    act(() => vi.runAllTimers());
    expect(document.activeElement).toBe(document.body);
    expect(container.querySelector<HTMLElement>(".question-card")?.tabIndex).toBe(0);
  });

  it("collapses to one line and opens again with the answer kept", () => {
    render(<QuestionCard id="ask-collapse" questions={questions.slice(2)} busy={false} onSend={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: /Yes/ }));
    fireEvent.click(screen.getByRole("button", { name: "Collapse question" }));
    expect(screen.queryByRole("button", { name: /Yes/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Ship today\?/ }));
    expect(screen.getByRole("button", { name: /Yes/ }).getAttribute("aria-pressed")).toBe("true");
  });
});
