import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTaskPinDrag } from "./useTaskPinDrag";

const commit = vi.fn();
const opened = vi.fn();
const cancelFrame = vi.fn();
let frames: FrameRequestCallback[] = [];
function Harness({ signature = "repos", names = ["a", "b", "c"] }: { signature?: string; names?: string[] }) {
  const collection = useRef<HTMLDivElement>(null);
  const [preview, setPreview] = useState<string[] | null>(null);
  const drag = useTaskPinDrag({
    order: names,
    repositorySignature: signature,
    collection,
    nameOf: (key) => key,
    onCommit: commit,
    onActiveChange: () => {},
    onPreview: setPreview,
  });
  return (
    <div ref={collection} data-testid="scroll">
      <div role="status">{drag.announcement}</div>
      {(preview ?? names).map((key) => (
        <div key={key} data-row-key={key} data-family-key={key}>
          <button type="button" data-control="reorder" onKeyDown={(e) => drag.onKeyDown(key, e)} onPointerDown={(e) => drag.onPointerDown(key, e)}>
            {key}
          </button>
          {/* biome-ignore lint/a11y/noStaticElementInteractions: stands in for the clickable task row. */}
          <div data-family-key={key} onPointerDown={(e) => drag.onRowPointerDown(key, e)} onClick={() => opened(key)}>
            child of {key}
          </div>
        </div>
      ))}
    </div>
  );
}
beforeEach(() => {
  frames = [];
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn((cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    }),
  );
  vi.stubGlobal("cancelAnimationFrame", cancelFrame);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});
describe("pin drag DOM ownership", () => {
  it("announces, retains handle focus, ignores held Space and commits once", () => {
    render(<Harness />);
    const handle = screen.getByRole("button", { name: "a" });
    handle.focus();
    fireEvent.keyDown(handle, { key: " " });
    expect(screen.getByRole("status").textContent).toContain("Picked up a family");
    fireEvent.keyDown(handle, { key: "ArrowDown" });
    expect(screen.getByRole("status").textContent).toContain("position 2 of 3");
    expect(document.activeElement).toBe(handle);
    fireEvent.keyDown(handle, { key: " ", repeat: true });
    expect(commit).not.toHaveBeenCalled();
    fireEvent.keyDown(handle, { key: " " });
    expect(commit).toHaveBeenCalledExactlyOnceWith(["b", "a", "c"]);
    expect(screen.getByRole("status").textContent).toContain("dropped");
  });
  it("cancels on Escape, source removal and repository replacement but not a rerender", () => {
    const view = render(<Harness />);
    const handle = screen.getByRole("button", { name: "a" });
    fireEvent.keyDown(handle, { key: " " });
    fireEvent.keyDown(handle, { key: "ArrowDown" });
    view.rerender(<Harness />);
    expect(screen.getByRole("status").textContent).toContain("position 2");
    fireEvent.keyDown(handle, { key: "Escape" });
    expect(commit).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toContain("cancelled");
    fireEvent.keyDown(handle, { key: " " });
    view.rerender(<Harness signature="new" />);
    expect(screen.getByRole("status").textContent).toContain("cancelled");
    fireEvent.keyDown(handle, { key: " " });
    view.rerender(<Harness signature="new" names={["b", "c"]} />);
    expect(commit).not.toHaveBeenCalled();
  });
  it("targets full family block midpoints, edge-scrolls collection, and distinguishes pointercancel/drop", () => {
    vi.stubGlobal("PointerEvent", MouseEvent);
    const view = render(<Harness />);
    const scroll = screen.getByTestId("scroll");
    Object.defineProperties(scroll, { scrollHeight: { value: 1000 }, clientHeight: { value: 100 } });
    vi.spyOn(scroll, "getBoundingClientRect").mockReturnValue({ top: 0, bottom: 100 } as DOMRect);
    for (const row of scroll.querySelectorAll<HTMLElement>("[data-family-key]")) {
      const index = ["a", "b", "c"].indexOf(row.dataset.familyKey ?? "");
      const isChild = !row.dataset.rowKey;
      vi.spyOn(row, "getBoundingClientRect").mockReturnValue({ top: index * 100 + (isChild ? 40 : 0), bottom: index * 100 + (isChild ? 100 : 40) } as DOMRect);
    }
    fireEvent.pointerDown(screen.getByRole("button", { name: "a" }), { button: 0, clientY: 10 });
    fireEvent.pointerMove(window, { clientY: 160 });
    expect(screen.getByRole("status").textContent).toContain("position 2 of 3");
    act(() => frames.shift()?.(0));
    expect(scroll.scrollTop).toBe(12);
    fireEvent.pointerCancel(window);
    expect(commit).not.toHaveBeenCalled();
    expect(cancelFrame).toHaveBeenCalled();
    fireEvent.pointerDown(screen.getByRole("button", { name: "a" }), { button: 0 });
    fireEvent.pointerMove(window, { clientY: 300 });
    fireEvent.pointerUp(window);
    expect(commit).toHaveBeenCalledExactlyOnceWith(["b", "c", "a"]);
    view.unmount();
    expect(cancelFrame).toHaveBeenCalled();
  });
  it("picks a family up from its row only once the pointer travels, and that drop opens nothing", () => {
    vi.stubGlobal("PointerEvent", MouseEvent);
    render(<Harness />);
    const row = screen.getByText("child of a");
    fireEvent.pointerDown(row, { button: 0, clientY: 10 });
    fireEvent.pointerMove(window, { clientY: 12 });
    fireEvent.pointerUp(window);
    fireEvent.click(row);
    expect(screen.getByRole("status").textContent).toBe("");
    expect(opened).toHaveBeenCalledExactlyOnceWith("a");
    fireEvent.pointerDown(row, { button: 0, clientY: 10 });
    fireEvent.pointerMove(window, { clientY: 300 });
    fireEvent.pointerUp(window);
    fireEvent.click(screen.getByText("child of a"));
    expect(commit).toHaveBeenCalledExactlyOnceWith(["b", "c", "a"]);
    expect(opened).toHaveBeenCalledTimes(1);
    fireEvent.pointerDown(screen.getByRole("button", { name: "b" }).parentElement as HTMLElement, { button: 0 });
    expect(screen.getByRole("status").textContent).toContain("dropped");
  });
});
