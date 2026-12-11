import { describe, expect, it } from "vitest";
import { beginPinDrag, cancelPinDrag, finishPinDrag, movePinDrag } from "./taskPinOrder";

describe("pin order transaction", () => {
  it("moves only root identities with stable other-family relative order", () => {
    const state = beginPinDrag(["a", "b", "c"], "a", "repos", "keyboard");
    if (!state) throw new Error("missing source");
    expect(movePinDrag(state, 2).preview).toEqual(["b", "c", "a"]);
    expect(cancelPinDrag(movePinDrag(state, 1))).toEqual(["a", "b", "c"]);
    expect(finishPinDrag(state).changed).toBe(false);
    expect(finishPinDrag(movePinDrag(state, 1))).toEqual({ order: ["b", "a", "c"], changed: true });
    expect(beginPinDrag(["a"], "removed", "", "pointer")).toBeNull();
  });
  it("has clamped bounds and no product limit", () => {
    const order = Array.from({ length: 150 }, (_, i) => String(i));
    const state = beginPinDrag(order, "0", "", "pointer");
    if (!state) throw new Error("missing source");
    expect(movePinDrag(state, -1)).toBe(state);
    expect(movePinDrag(state, 1000).preview[149]).toBe("0");
    expect(movePinDrag(movePinDrag(state, 149), 0).preview).toEqual(order);
  });
});
