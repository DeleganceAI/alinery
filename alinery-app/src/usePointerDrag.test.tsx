import { fireEvent, render } from "@testing-library/react";
import { expect, test } from "vitest";
import { usePointerDrag } from "./usePointerDrag";

function Handle() {
  const { start } = usePointerDrag();
  return <div data-testid="h" onPointerDown={(ev) => start(ev, { onMove: () => {}, onComplete: () => {} })} />;
}

const selectStartAllowed = () => document.dispatchEvent(new Event("selectstart", { cancelable: true }));

test("no text selection starts while a drag is in progress", () => {
  const { getByTestId } = render(<Handle />);
  expect(selectStartAllowed()).toBe(true);
  fireEvent.pointerDown(getByTestId("h"), { pointerId: 1 });
  expect(selectStartAllowed()).toBe(false);
  fireEvent.pointerUp(window, { pointerId: 1 });
  expect(selectStartAllowed()).toBe(true);
});
