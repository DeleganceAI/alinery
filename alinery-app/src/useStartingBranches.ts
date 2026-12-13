// The starting branches a task may be created from: the repository's local branches, what HEAD is, and the one the
// form is on. The create page and the chat's task card offer the same choices and read them the same way, so the
// reading and the options live here.
import { useEffect, useRef, useState } from "react";
import { taskSourceBranchesForRepo } from "./sync/git";
import type { TaskSourceBranches } from "./types";

export type StartingBranchOption = { value: string; label: string };

export type StartingBranchChoices = {
  options: StartingBranchOption[];
  /** The label of the chosen base ref while it is not one of the options. */
  unavailableLabel: string;
  /** Whether the shown choices are current and a committed one of them is chosen. */
  ready: boolean;
  /** "" when ready; otherwise what the user has to do before a task can be created. */
  problem: string;
};

/** The base ref a form starts on before the user picks: HEAD's branch, or the detached commit HEAD is. */
function headBaseRef(snapshot: TaskSourceBranches): string {
  return snapshot.head.kind === "detached" ? snapshot.head.oid : snapshot.head.full_ref;
}

/** The options of a starting-branch select and what to say around them. `fresh` is false while the snapshot is not the
 * answer to the latest read of this repository, so nothing may create a task from what it shows. */
export function startingBranchChoices(
  snapshot: TaskSourceBranches | null,
  baseRef: string | null,
  status: { loading: boolean; error: string; fresh: boolean },
): StartingBranchChoices {
  const head = snapshot?.head;
  const options: StartingBranchOption[] =
    snapshot?.branches.map((branch) => ({
      value: branch.full_ref,
      label: `${branch.name}${head?.kind === "branch" && head.full_ref === branch.full_ref ? " — current" : ""}`,
    })) ?? [];
  if (head?.kind === "detached") options.push({ value: head.oid, label: `Detached HEAD · ${head.oid.slice(0, 12)}` });
  const savedDetached = snapshot?.selected;
  if (savedDetached?.available && /^[a-fA-F0-9]{40}$|^[a-fA-F0-9]{64}$/.test(savedDetached.base_ref) && !options.some((option) => option.value === savedDetached.base_ref)) {
    options.push({ value: savedDetached.base_ref, label: `Selected detached commit · ${savedDetached.base_ref.slice(0, 12)}` });
  }
  const ready = !status.loading && !status.error && status.fresh && baseRef !== null && options.some((option) => option.value === baseRef);
  const unavailableLabel = head?.kind === "unborn" && head.full_ref === baseRef ? `${head.name} — no commits` : `${baseRef || "(empty saved source)"} — unavailable`;
  const problem = status.loading
    ? "Loading starting branches…"
    : status.error
      ? `Couldn't read starting branches: ${status.error}`
      : !ready
        ? head?.kind === "unborn" && !options.length
          ? "Make an initial commit before creating a task."
          : "Choose an available committed starting branch."
        : "";
  return { options, unavailableLabel, ready, problem };
}

/**
 * The starting branches of `repoPath` and the base ref a form is on: the repository's HEAD until the user picks
 * another. `""` reads nothing (a form with no repository yet). `refresh(true)` reads again and forgets the pick —
 * a repository change or a cleared draft — and `refresh(false)` re-reads and keeps it, for a retry. `fresh` is false
 * while an answer is outstanding or superseded.
 */
export function useStartingBranches(
  repoPath: string,
  savedBaseRef: string | null,
): {
  baseRef: string | null;
  pickBaseRef: (next: string) => void;
  choices: StartingBranchChoices;
  loading: boolean;
  error: string;
  fresh: boolean;
  refresh: (reset: boolean) => void;
} {
  const [snapshot, setSnapshot] = useState<TaskSourceBranches | null>(null);
  const [baseRef, setBaseRef] = useState<string | null>(savedBaseRef);
  const baseRefRef = useRef(baseRef);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const request = useRef(0);
  const snapshotRequest = useRef(-1);

  useEffect(() => {
    if (!repoPath) return;
    let alive = true;
    const mine = ++request.current;
    const selected = baseRefRef.current;
    setLoading(true);
    setError("");
    taskSourceBranchesForRepo(repoPath, selected).then(
      (found) => {
        if (!alive || mine !== request.current) return;
        snapshotRequest.current = mine;
        setSnapshot(found);
        if (selected === null) {
          const initial = headBaseRef(found);
          baseRefRef.current = initial;
          setBaseRef(initial);
        }
        setLoading(false);
      },
      (failure) => {
        if (!alive || mine !== request.current) return;
        setError(String(failure));
        setLoading(false);
        setSnapshot(null);
      },
    );
    return () => {
      alive = false;
    };
  }, [repoPath, revision]);

  const refresh = (reset: boolean) => {
    // A read already in flight for this repository may not answer the fresh one.
    request.current += 1;
    setSnapshot(null);
    setLoading(true);
    setError("");
    if (reset) {
      baseRefRef.current = null;
      setBaseRef(null);
    }
    setRevision((n) => n + 1);
  };

  const pickBaseRef = (next: string) => {
    baseRefRef.current = next;
    setBaseRef(next);
  };

  const fresh = snapshotRequest.current === request.current;
  return {
    baseRef,
    pickBaseRef,
    choices: startingBranchChoices(snapshot, baseRef, { loading, error, fresh }),
    loading,
    error,
    fresh,
    refresh,
  };
}
