import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { fakeBoard } from "../test/boardHooks";
import { TASK_PINS_STORAGE_KEY } from "./taskListPins";
import { useOrdinaryTaskListControls, useTaskListController } from "./useTaskListController";

vi.mock("../ipc", async () => (await import("../test/mockIpc")).mockIpc());
vi.mock("../sync/board", async (actual) => (await import("../test/boardHooks")).boardHooks(await actual()));
afterEach(() => {
  cleanup();
  fakeBoard.reset();
  window.localStorage.clear();
});
it("scope envelope never exposes old filters on even the first new-scope render", () => {
  const history: string[][] = [];
  const hook = renderHook(
    ({ scope }) => {
      const c = useOrdinaryTaskListControls(scope);
      history.push([scope, c.query, String(c.showSessions)]);
      return c;
    },
    { initialProps: { scope: "a" } },
  );
  act(() => hook.result.current.change("query", "old"));
  act(() => hook.result.current.change("showSessions", true));
  hook.rerender({ scope: "b" });
  expect(history.filter(([scope]) => scope === "b").every(([, query, sessions]) => query === "" && sessions === "false")).toBe(true);
});
it("retains pins/disclosure within the visit without connecting or enrolling removed identities", () => {
  const roots = [
    { repoKey: "/pinned", taskSlug: "root", recognition: { taskName: "Root", repositoryName: "pinned", serverLabel: "This computer" } },
    { repoKey: "/removed", taskSlug: "gone", recognition: { taskName: "Gone", repositoryName: "removed", serverLabel: "This computer" } },
  ];
  window.localStorage.setItem(TASK_PINS_STORAGE_KEY, JSON.stringify({ version: 1, roots }));
  const hook = renderHook(({ scopeKey, repos }) => useTaskListController({ scopeKey, repos, knownRepos: ["/a", "/b", "/pinned"], configuredHosts: {}, hostStates: {} }), {
    initialProps: { scopeKey: "a", repos: ["/a"] },
  });
  act(() => hook.result.current.setExpanded({ root: true }));
  act(() => hook.result.current.controls.change("query", "filter"));
  hook.rerender({ scopeKey: "b", repos: ["/b"] });
  expect(hook.result.current.pins.roots).toEqual(roots);
  expect(hook.result.current.expanded).toEqual({ root: true });
  expect(hook.result.current.controls.query).toBe("");
  expect(hook.result.current.readRepos).toEqual(["/b", "/pinned"]);
});

it("reloads the persisted ordinary sort on scope reset instead of the visit's initial default", () => {
  const hook = renderHook(({ scope }) => useOrdinaryTaskListControls(scope), { initialProps: { scope: "one" } });
  act(() => hook.result.current.change("sort", { field: "server", direction: "asc" }));
  act(() => hook.result.current.change("showArchived", true));
  hook.rerender({ scope: "two" });
  expect(hook.result.current.sort).toEqual({ field: "server", direction: "asc" });
  expect(hook.result.current.showArchived).toBe(false);
});
