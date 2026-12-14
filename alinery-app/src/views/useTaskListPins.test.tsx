import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type PinnedRootPreference, TASK_PINS_STORAGE_KEY } from "./taskListPins";
import { useTaskListPins } from "./useTaskListPins";

const pin = (taskSlug = "root"): PinnedRootPreference => ({ repoKey: "/r", taskSlug, recognition: { taskName: taskSlug, repositoryName: "r", serverLabel: "This computer" } });
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
describe("personal pin controller", () => {
  it("never writes on mount and remounts committed order", () => {
    let raw: string | null = null;
    const setItem = vi.fn((_k, value) => {
      raw = value;
    });
    const storage = () => ({ getItem: () => raw, setItem });
    const first = renderHook(() => useTaskListPins([], false, storage));
    expect(setItem).not.toHaveBeenCalled();
    act(() => first.result.current.commit([pin()]));
    expect(setItem).toHaveBeenCalledTimes(1);
    first.unmount();
    const second = renderHook(() => useTaskListPins([], false, storage));
    expect(second.result.current.roots).toEqual([pin()]);
    expect(setItem).toHaveBeenCalledTimes(1);
  });
  it.each(["{", JSON.stringify({ version: 2, roots: [] })])("keeps failed reads session-only, preserving bytes %s", (raw) => {
    const setItem = vi.fn();
    const storage = () => ({ getItem: () => raw, setItem });
    const hook = renderHook(() => useTaskListPins([], false, storage));
    act(() => hook.result.current.commit([pin()]));
    act(() => hook.result.current.retrySave());
    expect(hook.result.current.roots).toEqual([pin()]);
    expect(hook.result.current.readWarning).toContain("for this visit only");
    expect(setItem).not.toHaveBeenCalled();
  });
  it("keeps failed writes and retries the latest complete state", () => {
    let denied = true;
    const setItem = vi.fn(() => {
      if (denied) throw new Error("quota");
    });
    const hook = renderHook(() => useTaskListPins([], false, () => ({ getItem: () => null, setItem })));
    act(() => hook.result.current.commit([pin()]));
    act(() => hook.result.current.commit([pin(), pin("b")]));
    expect(hook.result.current.saveFailed).toBe(true);
    denied = false;
    act(() => hook.result.current.retrySave());
    expect(hook.result.current.saveFailed).toBe(false);
    expect(setItem).toHaveBeenLastCalledWith(TASK_PINS_STORAGE_KEY, JSON.stringify({ version: 1, roots: [pin(), pin("b")] }));
  });
  it("debounces recognition, coalesces explicit saves and defers across dragging", () => {
    vi.useFakeTimers();
    const setItem = vi.fn();
    const storage = () => ({ getItem: () => JSON.stringify({ version: 1, roots: [pin()] }), setItem });
    const renamed = { ...pin(), recognition: { ...pin().recognition, taskName: "New" } };
    const hook = renderHook(({ current, dragging }) => useTaskListPins(current, dragging, storage), { initialProps: { current: [pin()], dragging: false } });
    hook.rerender({ current: [renamed], dragging: false });
    act(() => vi.advanceTimersByTime(499));
    expect(setItem).not.toHaveBeenCalled();
    hook.rerender({ current: [renamed], dragging: true });
    act(() => vi.advanceTimersByTime(1000));
    expect(setItem).not.toHaveBeenCalled();
    hook.rerender({ current: [renamed], dragging: false });
    act(() => vi.advanceTimersByTime(500));
    expect(setItem).toHaveBeenCalledTimes(1);
    hook.rerender({ current: [], dragging: false });
    act(() => vi.advanceTimersByTime(500));
    expect(hook.result.current.roots[0].recognition.taskName).toBe("New");
    expect(setItem).toHaveBeenCalledTimes(1);
    hook.rerender({ current: [{ ...renamed, recognition: { ...renamed.recognition, taskName: "Newest" } }], dragging: false });
    act(() => hook.result.current.commit([...hook.result.current.roots, pin("b")]));
    act(() => vi.advanceTimersByTime(1000));
    expect(setItem).toHaveBeenCalledTimes(2);
  });
});

it("does not rewrite duplicate recovery through an automatic recognition refresh", () => {
  vi.useFakeTimers();
  const setItem = vi.fn();
  const original = JSON.stringify({ version: 1, roots: [pin(), pin()] });
  const storage = () => ({ getItem: () => original, setItem });
  const current = [{ ...pin(), recognition: { ...pin().recognition, taskName: "Renamed" } }];
  const hook = renderHook(() => useTaskListPins(current, false, storage));
  act(() => vi.advanceTimersByTime(1000));
  expect(setItem).not.toHaveBeenCalled();
  act(() => hook.result.current.commit([...hook.result.current.roots, pin("b")]));
  expect(setItem).toHaveBeenCalledTimes(1);
});
