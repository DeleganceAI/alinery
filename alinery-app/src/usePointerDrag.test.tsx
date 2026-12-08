import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { usePointerDrag } from "./usePointerDrag";

afterEach(cleanup);

function Handle() {
  const { start } = usePointerDrag();
  return <button type="button" onPointerDown={(event) => start(event, { onMove: () => {}, onComplete: () => {} })} />;
}

const selectStartAllowed = () => document.dispatchEvent(new Event("selectstart", { cancelable: true }));

it("marks the page for the length of a drag, so nothing under the pointer is selected", () => {
  render(<Handle />);
  const dragging = () => document.documentElement.classList.contains("pointer-dragging");
  fireEvent.pointerDown(screen.getByRole("button"), { pointerId: 1 });
  expect(dragging()).toBe(true);
  fireEvent.pointerUp(window, { pointerId: 1 });
  expect(dragging()).toBe(false);
});

it("no text selection starts while a drag is in progress", () => {
  render(<Handle />);
  expect(selectStartAllowed()).toBe(true);
  fireEvent.pointerDown(screen.getByRole("button"), { pointerId: 1 });
  expect(selectStartAllowed()).toBe(false);
  fireEvent.pointerUp(window, { pointerId: 1 });
  expect(selectStartAllowed()).toBe(true);
});
