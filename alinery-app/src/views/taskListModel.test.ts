import { describe, expect, it, vi } from "vitest";
import type { BoardTask } from "../types";
import { DEFAULT_TASK_SORT, flattenTaskRows, lineageKey, projectTaskCollection, readTaskSort, sessionIdentityKey, taskIdentityKey } from "./taskListModel";

vi.mock("../ipc", async () => (await import("../test/mockIpc")).mockIpc());
const task = (slug: string, parent_task = "", repo_path = "/r"): BoardTask => ({ slug, name: slug, created: 1, updated: 1, parent_task, repo_path, session_count: 0 }) as BoardTask;
describe("ordinary collection primitives", () => {
  it("uses lossless qualified identities separate from session identity", () => {
    expect(taskIdentityKey("a:b", "c")).not.toBe(taskIdentityKey("a", "b:c"));
    expect(sessionIdentityKey({ repo_path: "/r", task_slug: "a", id: "s" })).not.toBe(taskIdentityKey("/r", "a"));
  });
  it("deduplicates cycles and preserves orphan context", () => {
    const a = task("a", "b");
    expect(
      flattenTaskRows([a, a, task("b", "a"), task("orphan", "missing")])
        .map((r) => r.task.slug)
        .sort(),
    ).toEqual(["a", "b", "orphan"]);
  });
  it("defaults by field and retains playbook option", () => {
    window.localStorage.clear();
    expect(readTaskSort()).toEqual(DEFAULT_TASK_SORT);
    const t = task("a");
    const p = projectTaskCollection({
      tasks: [t],
      query: "",
      statusFilter: "",
      playbookFilter: "Gone",
      showSessions: false,
      sort: DEFAULT_TASK_SORT,
      activity: {},
      sessionsByTask: new Map(),
    });
    expect(p.playbookOptions).toContain("Gone");
    expect(p.visibleRows).toHaveLength(0);
    expect(lineageKey(t)).toBe(taskIdentityKey("/r", "a"));
  });
});

it("preserves every saved field/direction and rejects invalid defaults", () => {
  for (const field of ["name", "status", "active", "playbook", "sessions", "created", "updated", "repository", "server"])
    for (const direction of ["asc", "desc"]) {
      window.localStorage.setItem("alinery:task-list:sort", JSON.stringify({ field, direction }));
      expect(readTaskSort()).toEqual({ field, direction });
    }
  for (const saved of ["{", JSON.stringify({ field: "removed", direction: "asc" }), JSON.stringify({ field: "server", direction: "up" })]) {
    window.localStorage.setItem("alinery:task-list:sort", saved);
    expect(readTaskSort()).toEqual(DEFAULT_TASK_SORT);
  }
  window.localStorage.clear();
});
it("sorts final repository/server labels in either direction with stable primary-only ties", () => {
  const tasks = [task("b", "", "/b"), task("a", "", "/a")];
  const locations = new Map(
    tasks.map((t) => [
      t.repo_path,
      {
        repoKey: t.repo_path,
        hostId: null,
        path: t.repo_path,
        repositoryLabel: t.slug === "a" ? "Repo 2" : "Repo 10",
        serverLabel: t.slug === "a" ? "Host 2" : "Host 10",
        fullContext: "",
      },
    ]),
  );
  for (const field of ["repository", "server"] as const)
    for (const direction of ["asc", "desc"] as const) {
      const projected = projectTaskCollection({
        tasks,
        query: "",
        statusFilter: "",
        playbookFilter: "",
        showSessions: false,
        sort: { field, direction },
        activity: {},
        sessionsByTask: new Map(),
        locations,
      });
      expect(projected.rows.map((r) => r.task.slug)).toEqual(direction === "asc" ? ["a", "b"] : ["b", "a"]);
    }
});

it("reserves all pinned lineage before archive/filter/collapse including a missing root and cross-repo slugs", () => {
  const tasks = [task("root"), { ...task("child", "root"), archived: true }, task("leaf", "child"), task("root", "", "/other")];
  const pins = [{ repoKey: "/r", taskSlug: "root", recognition: { taskName: "Saved", repositoryName: "r", serverLabel: "This computer" } }];
  const project = (all = tasks, expanded = {}) =>
    projectTaskCollection({
      tasks: all,
      query: "no match",
      statusFilter: "",
      playbookFilter: "",
      showSessions: false,
      showArchived: false,
      sort: DEFAULT_TASK_SORT,
      activity: {},
      sessionsByTask: new Map(),
      pins,
      ordinaryRepos: ["/r", "/other"],
      expanded,
    });
  const collapsed = project();
  expect(collapsed.pinnedRows.map((r) => r.key)).toEqual([taskIdentityKey("/r", "root")]);
  expect(collapsed.ordinaryTotal).toBe(1);
  const open = project(tasks, { [taskIdentityKey("/r", "root")]: true, [taskIdentityKey("/r", "child")]: true });
  expect(open.pinnedRows).toHaveLength(3);
  const missing = project(tasks.slice(1));
  expect(missing.pinnedRows[0]).toMatchObject({ kind: "unavailable", reason: "no-snapshot" });
  expect(missing.ordinaryTotal).toBe(1);
});
it("keeps a saved root now parented unavailable, without retargeting or leaking its subtree", () => {
  const pins = [{ repoKey: "/r", taskSlug: "root", recognition: { taskName: "Root", repositoryName: "r", serverLabel: "This computer" } }];
  const p = projectTaskCollection({
    tasks: [task("parent"), task("root", "parent"), task("child", "root")],
    pins,
    query: "",
    statusFilter: "",
    playbookFilter: "",
    showSessions: false,
    sort: DEFAULT_TASK_SORT,
    activity: {},
    sessionsByTask: new Map(),
  });
  expect(p.pinnedRows).toMatchObject([{ kind: "unavailable", reason: "not-root" }]);
  expect(p.ordinaryRows.map((r) => r.key)).toEqual([taskIdentityKey("/r", "parent")]);
});
