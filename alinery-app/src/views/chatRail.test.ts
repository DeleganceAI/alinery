import { describe, expect, it } from "vitest";
import type { ChatThread, SessionObservation } from "../types";
import { archiveBatchCopy, archiveFailureCopy, isRecoverable, shiftRange, visibleThreadKeys } from "./chatRail";

function thread(id: string, extra: { ended_at?: number | null; started_at?: number | null; archived?: boolean } = {}): ChatThread {
  return {
    repo_path: "/repo",
    name: null,
    branch_label: "main",
    checkout: true,
    session: {
      id,
      worktree: "/repo",
      created: 1,
      archived: extra.archived ?? false,
      phase: "",
      harness: "vinculum",
      model: "",
      playbook: "",
      generic: true,
      harness_resume_token: "",
      started_at: extra.started_at,
      ended_at: extra.ended_at,
    },
  };
}

function observation(process: "alive" | "starting" | "exited"): SessionObservation {
  return {
    lifecycle: { state: process === "alive" ? "live" : "live_exited" },
    checkpoint: {},
    state: {
      process: process === "exited" ? { state: "exited", code: 0 } : { state: process },
      agent: { state: "idle" },
      playbook: { state: "in_progress" },
      adapter: "vinculum",
      message_adapter: "vinculum_bracketed_paste",
      compactions: [],
      compactionFailure: null,
    },
  };
}

describe("chatRail", () => {
  it("returns only the clicked key when there is no anchor, the key is not visible, or the anchor is stale", () => {
    expect(shiftRange(["a", "b", "c"], null, "b")).toEqual(["b"]);
    expect(shiftRange(["a", "b"], "a", "z")).toEqual(["z"]);
    expect(shiftRange(["a", "b"], "missing", "a")).toEqual(["a"]);
  });

  it("selects an inclusive range in visible order from either end", () => {
    const keys = ["a", "b", "c", "d"];
    expect(shiftRange(keys, "b", "d")).toEqual(["b", "c", "d"]);
    expect(shiftRange(keys, "d", "b")).toEqual(["b", "c", "d"]);
  });

  it("lists pinned keys, then expanded repo rows, and skips a collapsed repo", () => {
    expect(
      visibleThreadKeys(
        ["p1", "p2"],
        [
          { path: "/a", rowKeys: ["a1"] },
          { path: "/b", rowKeys: ["b1", "b2"] },
          { path: "/c", rowKeys: [] },
        ],
        new Set(["/b"]),
      ),
    ).toEqual(["p1", "p2", "a1"]);
  });

  it("recovers only an exited thread that is not archived and has no live process", () => {
    expect(isRecoverable(thread("fresh", { started_at: null, ended_at: null }), null)).toBe(false);
    expect(isRecoverable(thread("arch", { started_at: 1, ended_at: 2, archived: true }), null)).toBe(false);
    expect(isRecoverable(thread("live", { started_at: 1, ended_at: 2 }), observation("alive"))).toBe(false);
    expect(isRecoverable(thread("starting", { started_at: 1, ended_at: 2 }), observation("starting"))).toBe(false);
    expect(isRecoverable(thread("done", { started_at: 1, ended_at: 2 }), null)).toBe(true);
    expect(isRecoverable(thread("done", { started_at: 1, ended_at: 2 }), undefined)).toBe(true);
    expect(isRecoverable(thread("done", { started_at: 1, ended_at: 2 }), observation("exited"))).toBe(true);
  });

  it("builds all-in-repo archive copy, including pinned and running sentences", () => {
    expect(archiveBatchCopy({ mode: "all-in-repo", repoName: "repo", threads: [] })).toBeNull();
    expect(
      archiveBatchCopy({
        mode: "all-in-repo",
        repoName: "repo",
        threads: [
          { label: "A", repo: "repo", running: true, pinned: true, archived: false },
          { label: "B", repo: "repo", running: true, pinned: true, archived: false },
        ],
      }),
    ).toEqual({
      title: "Archive all chats",
      accept: "Stop and archive all",
      body: "Archive 2 threads in repo. Includes 2 pinned threads. 2 still have a running Ava process, and archiving stops them. Conversations are kept and can be resumed. Worktrees are kept.",
    });
    expect(
      archiveBatchCopy({
        mode: "all-in-repo",
        repoName: "repo",
        threads: [{ label: "A", repo: "repo", running: true, pinned: true, archived: false }],
      }),
    ).toEqual({
      title: "Archive all chats",
      accept: "Stop and archive all",
      body: "Archive 1 thread in repo. Includes 1 pinned thread. 1 still has a running Ava process, and archiving stops it. Conversations are kept and can be resumed. Worktrees are kept.",
    });
    expect(
      archiveBatchCopy({
        mode: "all-in-repo",
        repoName: "repo",
        threads: [{ label: "A", repo: "repo", running: false, pinned: false, archived: false }],
      }),
    ).toMatchObject({ accept: "Archive all", body: "Archive 1 thread in repo. Conversations are kept and can be resumed. Worktrees are kept." });
  });

  it("builds selection archive copy, listing at most eight names and leaving archived threads out of the count", () => {
    const named = (label: string, repo = "repo", archived = false) => ({ label, repo, running: false, pinned: false, archived });
    const two = archiveBatchCopy({ mode: "selection", repoName: "repo", threads: [named("A"), named("B")] });
    expect(two?.title).toBe("Archive chats");
    expect(two?.accept).toBe("Archive");
    expect(two?.body.startsWith("Archive 2 threads in repo.: “A” in repo; : “B” in repo")).toBe(true);
    expect(two?.body).toContain("Conversations are kept and can be resumed. Worktrees are kept.");

    const eight = archiveBatchCopy({
      mode: "selection",
      repoName: "repo",
      threads: Array.from({ length: 8 }, (_, index) => named(`N${index}`)),
    });
    expect(eight?.body).toContain(": “N0” in repo; : “N1” in repo");
    expect(eight?.body).toContain(": “N7” in repo");

    const nine = archiveBatchCopy({
      mode: "selection",
      repoName: "repo",
      threads: Array.from({ length: 9 }, (_, index) => named(`N${index}`)),
    });
    expect(nine?.body.startsWith("Archive 9 threads in repo.")).toBe(true);
    expect(nine?.body).not.toContain(": “");

    const across = archiveBatchCopy({ mode: "selection", repoName: "", threads: [named("A", "one"), named("B", "two")] });
    expect(across?.body.startsWith("Archive 2 threads across 2 repositories.")).toBe(true);

    const mixed = archiveBatchCopy({ mode: "selection", repoName: "repo", threads: [named("A"), named("Old", "repo", true)] });
    expect(mixed?.body.startsWith("Archive 1 thread in repo.")).toBe(true);
    expect(mixed?.body).toContain("1 archived thread in the selection is left as it is.");
    expect(mixed?.body).not.toContain("Old");
    expect(mixed?.body).not.toContain("Includes");

    const manyArchived = archiveBatchCopy({
      mode: "selection",
      repoName: "repo",
      threads: [named("A"), named("Old", "repo", true), named("Older", "repo", true)],
    });
    expect(manyArchived?.body).toContain("2 archived threads in the selection are left as they are.");

    expect(archiveBatchCopy({ mode: "selection", repoName: "repo", threads: [named("Old", "repo", true)] })).toBeNull();
  });

  it("builds the archive failure sentence and joins labels with a comma", () => {
    expect(archiveFailureCopy([], ["A"])).toBe("Could not archive A. Try those again.");
    expect(archiveFailureCopy(["A"], ["B"])).toBe("Archived A. Could not archive B. Try those again.");
    expect(archiveFailureCopy(["A"], [])).toBeNull();
    expect(archiveFailureCopy(["A", "B"], ["C", "D"])).toBe("Archived A, B. Could not archive C, D. Try those again.");
  });
});
