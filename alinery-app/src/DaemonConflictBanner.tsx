import { ChevronDown, CircleAlert, TriangleAlert, X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { copyTextToClipboard } from "./chat/CopyMessage";
import { confirmDanger } from "./confirm";
import * as ipc from "./ipc";
import { isRemoteRepo } from "./remoteRepo";
import { repoName } from "./shared";
import { REPO_SCOPE, useEntity, useScope } from "./sync/hooks";
import { decideJoin, JOIN_REQUESTS_KEY } from "./sync/members";
import { toast } from "./toast";
import type { DaemonConflict, DaemonOwnerConflict } from "./types";

const HOST_GUARD_WARNING =
  "Alinery could not identify its own executable, so this daemon cannot tell the app from other local processes. Use the confirmed Restart daemon / Stop all sessions action in Settings → Chat to restore that check. Sessions are not affected.";

export function HostGuardWarning({ visible }: { visible: boolean }) {
  const [dismissed, setDismissed] = useState(false);
  if (!visible || dismissed) return null;
  return (
    <div className="daemon-host-warning" role="alert">
      <span>{HOST_GUARD_WARNING}</span>
      <button type="button" className="iconbtn" aria-label="Dismiss notice" title="Dismiss notice" onClick={() => setDismissed(true)}>
        <X size={14} strokeWidth={1.5} aria-hidden="true" />
      </button>
    </div>
  );
}

/** One muted line under the top bar: what is unavailable, plus one action. Technical
 *  evidence, when there is no dialog to hold it, sits behind a collapsed Details.
 *  Dismissible: `resetKey` identifies the condition, so a *different* conflict re-shows
 *  after a dismissal but the same one stays closed. `dismissible={false}` keeps a
 *  time-sensitive prompt (a join request) on screen. */
function RepoStatusStrip({
  tone,
  children,
  action,
  details,
  resetKey,
  dismissible = true,
}: {
  tone: "warning" | "error";
  children: ReactNode;
  action?: ReactNode;
  details?: ReactNode;
  resetKey?: string;
  dismissible?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const detailsId = useId();
  // A new condition (different owners/issues) brings the strip back after a dismissal.
  const [seenKey, setSeenKey] = useState(resetKey);
  if (seenKey !== resetKey) {
    setSeenKey(resetKey);
    setDismissed(false);
  }
  const Icon = tone === "error" ? CircleAlert : TriangleAlert;
  if (dismissed) return null;
  return (
    <div className={`repo-strip ${tone}`} role="status">
      <div className="repo-strip-row">
        <Icon size={14} strokeWidth={2} aria-hidden="true" className="repo-strip-icon" />
        <span className="repo-strip-text">{children}</span>
        {details && (
          <button type="button" className="btn ghost small repo-strip-toggle" aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen((value) => !value)}>
            Details
            <ChevronDown size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
        )}
        {action}
        {dismissible && (
          <button type="button" className="iconbtn" aria-label="Dismiss notice" title="Dismiss notice" onClick={() => setDismissed(true)}>
            <X size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
        )}
      </div>
      {details && open && (
        <div id={detailsId} className="repo-strip-details">
          {details}
        </div>
      )}
    </div>
  );
}

const EVIDENCE_NOTE = "Sessions started after this check also stop. Lock files are released when their owner stops; deleting them doesn't force access.";

/** Copyable monospace evidence plus one line of guidance. */
function EvidenceBlock({ text }: { text: string }) {
  const copy = () =>
    copyTextToClipboard(text).then(
      () => toast.success("Details copied", "short"),
      () => toast.error("Couldn't copy the details"),
    );
  return (
    <>
      <pre className="repo-evidence">{text}</pre>
      <div className="repo-evidence-foot">
        <span>{EVIDENCE_NOTE}</span>
        <button type="button" className="btn ghost small" onClick={() => void copy()}>
          Copy details
        </button>
      </div>
    </>
  );
}

const KEY_WIDTH = 12;
const row = (key: string, value: string) => `${key.padEnd(KEY_WIDTH)}${value}`;

// Rust reports one held lease from several probes (repository lease, lane lease,
// availability check), each as a full sentence. Collapse those into one path list and
// keep anything else verbatim.
const HELD_LEASE = /project owner is still (?:running \((.+?)\)|answering (.+?)); stop it before opening this project here/g;

export function conflictEvidence(conflict: DaemonConflict): { held: string[]; issues: string[] } {
  const held = new Set<string>();
  const issues = new Set<string>();
  for (const issue of conflict.issues) {
    for (const match of issue.matchAll(HELD_LEASE)) held.add(match[1] ?? match[2]);
    const rest = issue.replace(HELD_LEASE, "").replace(/^[;\s]+|[;\s]+$/g, "");
    if (rest) issues.add(rest);
  }
  return { held: [...held], issues: [...issues] };
}

function evidenceText(conflict: DaemonConflict): string {
  const { held, issues } = conflictEvidence(conflict);
  const lines = [row("Repository", conflict.repo), row("This app", `protocol ${conflict.app_protocol} · config ${conflict.app_config_identity}`)];
  for (const owner of conflict.owners) {
    const identity = [owner.lane ? `lane ${owner.lane}` : "default lane", owner.pid !== null && `PID ${owner.pid}`, owner.protocol !== null && `protocol ${owner.protocol}`];
    lines.push("", row("Owner", identity.filter(Boolean).join(" · ")));
    if (owner.build_id !== null) lines.push(row("Build", owner.build_id));
    if (owner.app_config_identity !== null) lines.push(row("Config", owner.app_config_identity));
    const { impact } = owner;
    const sessions =
      impact.status === "unknown"
        ? `unknown (${impact.detail})`
        : impact.sessions.length
          ? `${impact.sessions.length} live: ${impact.sessions.map((session) => (session.name ? `${session.name} (${session.id})` : session.id)).join(", ")}`
          : "none live";
    lines.push(row("Sessions", sessions));
    if (owner.takeover_unavailable) lines.push(row("Takeover", owner.takeover_unavailable));
  }
  if (held.length || issues.length) lines.push("");
  held.forEach((path, index) => {
    lines.push(row(index === 0 ? "Held locks" : "", path));
  });
  issues.forEach((issue, index) => {
    lines.push(row(index === 0 ? "Issues" : "", issue));
  });
  return lines.join("\n");
}

/** Dialog sentence and accept label, both naming what the takeover stops. */
function takeoverPrompt(owner: DaemonOwnerConflict): { sentence: string; accept: string } {
  if (owner.impact.status === "unknown") {
    return { sentence: "This repository is open in another Alinery window. Taking over stops all of its sessions.", accept: "Stop all sessions and take over" };
  }
  const count = owner.impact.sessions.length;
  if (count === 0) return { sentence: "This repository is open in another Alinery window (no live sessions). Taking over stops its session service.", accept: "Take over" };
  const noun = count === 1 ? "session" : "sessions";
  return {
    sentence: `This repository is open in another Alinery window (${count} live ${noun}). Taking over stops ${count === 1 ? "it" : "them"}.`,
    accept: `Stop ${count} ${noun} and take over`,
  };
}

/** Takes over every daemon that owns `repo` on this computer, one confirmed owner at a time; the last one's takeover starts this
 *  build's daemon. Each dialog names what that owner's takeover stops, since a conflicted daemon's sessions are counted only here.
 *  A reconfirm (its sessions changed after the dialog) asks again. False once a dialog is declined. Throws when the owners are gone
 *  and this build's daemon still may not start (the conflict's issues say why, such as sessions from an older Alinery). */
export async function takeOverEveryOwner(repo: string, lanes: string[]): Promise<boolean> {
  const name = repoName(repo);
  let blocked: DaemonConflict | null = null;
  for (const lane of lanes) {
    let preview = await ipc.prepareRepoTakeover(repo, lane);
    for (;;) {
      const { sentence, accept } = takeoverPrompt(preview.owner);
      if (!(await confirmDanger(`Take over ${name}?`, <p>{sentence}</p>, accept))) {
        await ipc.cancelRepoTakeover(preview.confirmation_id);
        return false;
      }
      const outcome = await ipc.confirmRepoTakeover(preview.confirmation_id);
      if (outcome.status !== "reconfirm") {
        blocked = outcome.status === "blocked" ? outcome.conflict : null;
        break;
      }
      preview = outcome.preview;
    }
  }
  if (blocked) throw new Error(`${conflictEvidence(blocked).issues[0] ?? "another owner still holds it"}. Open ${name} to resolve it.`);
  return true;
}

/** Back up and reset, from the repo's banner or its Runtime row: zips every task and its sessions next to the repository, then
 *  clears them, once the user confirms. The shell refuses while any daemon answers. False when declined. */
export async function backUpAndReset(repo: string, outdated: boolean): Promise<boolean> {
  const name = repoName(repo);
  const accepted = await confirmDanger(
    `Back up and reset ${name}?`,
    <>
      {outdated && (
        <p>
          {name} has sessions from an older version of Alinery, which this version can't open. After the reset, the older agent named in this project's settings and playbooks, in
          your own playbooks, and in your model favorites and default model is changed to Vinculum.
        </p>
      )}
      <p>
        Every task and its sessions are saved to a zip next to the repository folder, then cleared, so {name} opens with no tasks. Settings and playbooks stay, and so do worktrees
        and their branches, with any uncommitted work.
      </p>
      <p>The zip is a regular Alinery backup of this repository. Nothing is cleared unless it is written and reads back whole.</p>
    </>,
    "Back up and reset",
  );
  if (!accepted) return false;
  try {
    const archive = await ipc.resetRepoState(repo);
    toast.success(`Reset ${name}. Backup saved to ${archive}`);
  } catch (cause) {
    toast.error(`Couldn't reset ${name}: ${String(cause)}`);
  }
  return true;
}

// A conflict prompts once per owner process for the life of the app: polling may drop
// and re-raise the same conflict, and a cancelled dialog must not keep coming back.
const prompted = new Set<string>();

/** Test seam: forget which owners already prompted. */
export function resetTakeoverPrompts() {
  prompted.clear();
}

export function DaemonConflictBanner({ conflict, onRefresh }: { conflict: DaemonConflict | null; onRefresh: () => void }) {
  if (!conflict) return null;
  // No owner to restart: a daemon someone else started, which refuses this app's token.
  const Conflict = !isRemoteRepo(conflict.repo) ? SelectedRepoConflict : conflict.owners.length === 0 ? SomeoneElsesDaemon : RemoteDaemonConflict;
  return <Conflict key={conflict.repo} conflict={conflict} onRefresh={onRefresh} />;
}

/** Who a restart would take a daemon from, or null when this person started it (or nobody says). */
export function otherStarter(starter: { started_by: string; mine: boolean } | null | undefined): string | null {
  if (!starter || starter.mine || !starter.started_by) return null;
  return starter.started_by;
}

/** A restart of a daemon someone else started stops their sessions and drops everyone they let in: one more yes, naming them. */
export async function confirmRestartingOthers(who: string | null, name: string): Promise<boolean> {
  if (!who) return true;
  return confirmDanger(
    `Restart the daemon ${who} started?`,
    <p>
      {who} started the daemon for {name}. Restarting it stops their sessions, and everyone using it has to ask to join again. Check with them first.
    </p>,
    "Restart it anyway",
  );
}

/**
 * Asks, then restarts a remote repo's daemon that another Alinery version started, from this app's runtime. That ends its
 * sessions, so it is always confirmed with their count. Returns whether it ran. The banner and the end of connecting a
 * host both offer it.
 */
export async function restartRemoteDaemon(conflict: DaemonConflict): Promise<boolean> {
  const name = repoName(conflict.repo);
  const impact = conflict.owners[0]?.impact;
  const live = impact?.status === "known" ? impact.sessions.length : null;
  const who = otherStarter(conflict.starter);
  const accepted = await confirmDanger(
    `Restart the daemon for ${name}?`,
    <>
      <p>
        {who ? `${who} started it with another Alinery version` : "Another Alinery version started it"}, so this app can't use it until it restarts on this version.{" "}
        {live === null
          ? "Its sessions could not be counted. Restarting stops all of them."
          : live === 0
            ? "No live sessions."
            : `Restarting stops ${live} live session${live === 1 ? "" : "s"}.`}
      </p>
      <details className="takeover-details">
        <summary>Details</summary>
        <EvidenceBlock text={evidenceText(conflict)} />
      </details>
    </>,
    live === null ? "Stop all sessions and restart" : live === 0 ? "Restart daemon" : `Stop ${live} session${live === 1 ? "" : "s"} and restart`,
  );
  if (!accepted || !(await confirmRestartingOthers(who, name))) return false;
  try {
    await ipc.stopDaemon(conflict.repo);
    toast.success(`Restarted the daemon for ${name}`);
  } catch (cause) {
    toast.error(`Couldn't restart the daemon for ${name}: ${String(cause)}`);
  }
  return true;
}

/** A remote repo's daemon that this app cannot use (another Alinery version started it). There is
 *  no other window to take over from; only restarting it replaces it, and that ends its sessions. */
function RemoteDaemonConflict({ conflict, onRefresh }: { conflict: DaemonConflict; onRefresh: () => void }) {
  const [pending, setPending] = useState(false);
  const restart = async () => {
    setPending(true);
    try {
      if (await restartRemoteDaemon(conflict)) onRefresh();
    } finally {
      setPending(false);
    }
  };
  return (
    <RepoStatusStrip
      tone="warning"
      resetKey={`${conflict.repo}:${conflict.owners.map((o) => `${o.lane}:${o.pid}`).join(",")}`}
      details={<EvidenceBlock text={evidenceText(conflict)} />}
      action={
        <button type="button" className="btn small" disabled={pending} onClick={() => void restart()}>
          Restart daemon…
        </button>
      }
    >
      {repoName(conflict.repo)}'s daemon on the host was started by another Alinery version · showing saved progress
    </RepoStatusStrip>
  );
}

/** A remote repo's daemon someone else started (a coworker on a shared box, or another Alinery build): it refuses this app's token,
 *  so this app can neither use nor stop it. Its members can let this app in, without a restart. */
function SomeoneElsesDaemon({ conflict, onRefresh }: { conflict: DaemonConflict; onRefresh: () => void }) {
  const [waiting, setWaiting] = useState(false);
  const name = repoName(conflict.repo);
  const starter = conflict.starter;
  const who = starter?.mine ? "another Alinery on this computer" : starter?.started_by || "someone else";
  const join = async () => {
    setWaiting(true);
    toast.info(`Asked to join ${name}'s daemon. Anyone using it can let you in.`);
    try {
      await ipc.remoteJoinDaemon(conflict.repo);
      toast.success(`Joined ${name}'s daemon`);
      onRefresh();
    } catch (cause) {
      toast.error(`Couldn't join ${name}'s daemon: ${String(cause)}`);
    } finally {
      setWaiting(false);
    }
  };
  return (
    <RepoStatusStrip
      tone="warning"
      resetKey={`${conflict.repo}:${conflict.starter?.started_by ?? ""}:${conflict.issues.join("|")}`}
      details={<pre className="repo-evidence">{conflict.issues.join("\n")}</pre>}
      action={
        conflict.joinable && (
          <button type="button" className="btn small" disabled={waiting} onClick={() => void join()}>
            {waiting ? "Waiting for a yes…" : "Ask to join"}
          </button>
        )
      }
    >
      {name}'s daemon was started by {who}
      {starter?.os_user ? ` (as ${starter.os_user})` : ""} · showing saved progress
    </RepoStatusStrip>
  );
}

/** Requests to join the open repo's daemon, for anyone using it to answer. A yes gives the asker everything this app can do here. */
export function JoinRequestsBanner({ repo }: { repo: string }) {
  const replica = useScope(repo, REPO_SCOPE);
  const entity = useEntity(replica, JOIN_REQUESTS_KEY);
  const [busy, setBusy] = useState(false);
  const requests = entity?.value.case === "joinRequests" ? entity.value.value.requests : [];
  const first = requests[0];
  if (!first) return null;
  const name = repoName(repo);
  const decide = async (approve: boolean) => {
    if (
      approve &&
      !(await confirmDanger(
        `Let ${first.label} use ${name}'s daemon?`,
        <p>
          They can see and do everything here that you can, including terminals and agents, which run as this daemon's login with its sign-ins. Only say yes to a request you
          expect.
        </p>,
        "Let them in",
      ))
    )
      return;
    setBusy(true);
    try {
      await decideJoin(repo, first.id, approve);
    } catch (cause) {
      toast.error(`Couldn't answer ${first.label}: ${String(cause)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <RepoStatusStrip
      tone="warning"
      dismissible={false}
      resetKey={`join:${repo}`}
      action={
        <>
          <button type="button" className="btn small" disabled={busy} onClick={() => void decide(true)}>
            Let in…
          </button>
          <button type="button" className="btn ghost small" disabled={busy} onClick={() => void decide(false)}>
            Decline
          </button>
        </>
      }
    >
      {first.label} asks to use {name}'s daemon{requests.length > 1 ? ` (${requests.length - 1} more waiting)` : ""}
    </RepoStatusStrip>
  );
}

function SelectedRepoConflict({ conflict, onRefresh }: { conflict: DaemonConflict; onRefresh: () => void }) {
  const [pending, setPending] = useState(false);
  const [remaining, setRemaining] = useState<{ source: DaemonConflict; value: DaemonConflict | null } | null>(null);
  const operation = useRef<{ disposed: boolean; confirmationId: string | null; dialog: AbortController } | null>(null);
  const strip = useRef<HTMLButtonElement>(null);
  const displayed = remaining?.source === conflict ? remaining.value : conflict;
  const name = repoName(conflict.repo);
  // One owner per confirmation: a partial takeover leaves the next owner for another click.
  const target = displayed?.owners.find((owner) => !owner.takeover_unavailable);

  useEffect(
    () => () => {
      const current = operation.current;
      if (!current) return;
      current.disposed = true;
      current.dialog.abort();
      if (current.confirmationId) {
        // Backend expiry remains the backstop if IPC disappears during teardown.
        void ipc.cancelRepoTakeover(current.confirmationId).catch(() => {});
        current.confirmationId = null;
      }
    },
    [],
  );

  const takeOver = async (owner: DaemonOwnerConflict) => {
    if (operation.current || owner.takeover_unavailable) return;
    const current = { disposed: false, confirmationId: null as string | null, dialog: new AbortController() };
    operation.current = current;
    setPending(true);
    try {
      let preview = await ipc.prepareRepoTakeover(conflict.repo, owner.lane);
      for (;;) {
        current.confirmationId = preview.confirmation_id;
        if (current.disposed) return;
        if (preview.repo !== conflict.repo) throw new Error("Takeover preview belongs to another repository. Select the owner again.");
        prompted.add(`${preview.repo}\0${preview.owner.lane}\0${preview.owner.pid}`);
        const { sentence, accept } = takeoverPrompt(preview.owner);
        const owners = (displayed ?? conflict).owners.map((candidate) => (candidate.lane === preview.owner.lane ? preview.owner : candidate));
        const accepted = await confirmDanger(
          `Take over ${name}?`,
          <>
            <p>{sentence}</p>
            <details className="takeover-details">
              <summary>Details</summary>
              <EvidenceBlock text={evidenceText({ ...(displayed ?? conflict), owners })} />
            </details>
          </>,
          accept,
          current.dialog.signal,
        );
        if (current.disposed) return;
        if (!accepted) {
          const id = current.confirmationId;
          current.confirmationId = null;
          await ipc.cancelRepoTakeover(id);
          return;
        }
        current.confirmationId = null; // Confirm consumes the handle even on failure.
        const outcome = await ipc.confirmRepoTakeover(preview.confirmation_id);
        if (outcome.status === "reconfirm") {
          preview = outcome.preview;
          current.confirmationId = preview.confirmation_id;
        }
        if (current.disposed) return;
        onRefresh();
        if (outcome.status === "reconfirm") continue;
        if (outcome.status === "blocked") {
          setRemaining({ source: conflict, value: outcome.conflict });
          toast.info(`Stopped one owner. ${name} is still open elsewhere; take it over separately.`);
        } else {
          setRemaining({ source: conflict, value: null });
          toast.success(`Took over ${name}`);
        }
        return;
      }
    } catch (cause) {
      if (!current.disposed) {
        toast.error(`Couldn't take over ${name}: ${String(cause)}`);
        onRefresh();
      }
    } finally {
      if (current.confirmationId) {
        void ipc.cancelRepoTakeover(current.confirmationId).catch(() => {});
        current.confirmationId = null;
      }
      if (!current.disposed) {
        operation.current = null;
        setPending(false);
        // Dismissal restores focus to the compact recovery action, including an automatic prompt.
        requestAnimationFrame(() => {
          if (!current.disposed && !operation.current) strip.current?.focus();
        });
      }
    }
  };

  const repair = async (slugs: string[]) => {
    const accepted = await confirmDanger(
      `Repair ${name}?`,
      <>
        <p>
          {slugs.length === 1 ? "One task's" : "Some tasks'"} saved progress was written by another version of Alinery, or is missing a setting this version needs. Repair converts
          it so the task opens; runs this version can't continue show as history. Your tasks, files and artifacts aren't changed, and a copy of each original file stays next to it.
        </p>
        <p>
          {slugs.length === 1 ? "Task" : "Tasks"}: {slugs.join(", ")}
        </p>
      </>,
      "Repair",
    );
    if (!accepted) return;
    setPending(true);
    try {
      for (const slug of slugs) await ipc.repairTaskState(conflict.repo, slug);
      toast.success(`Repaired ${name}`);
    } catch (cause) {
      toast.error(`Couldn't repair ${name}: ${String(cause)}`);
    } finally {
      setPending(false);
      onRefresh();
    }
  };

  const reset = async () => {
    setPending(true);
    try {
      await backUpAndReset(conflict.repo, conflict.outdated);
    } finally {
      setPending(false);
      onRefresh();
    }
  };
  const resetButton = isRemoteRepo(conflict.repo) ? null : (
    <button type="button" className="btn ghost small" disabled={pending} onClick={() => void reset()}>
      Back up and reset…
    </button>
  );

  // Auto-open once per conflict: the first takeable owner this mount sees, and never an owner
  // that already prompted. A partial takeover's next owner waits for an explicit click.
  const autoPrompted = useRef(false);
  const promptKey = target && `${conflict.repo}\0${target.lane}\0${target.pid}`;
  const willPrompt = !autoPrompted.current && !!promptKey && !prompted.has(promptKey);
  // takeOver closes over this render's conflict; the owner identity is the trigger, not the closure.
  // biome-ignore lint/correctness/useExhaustiveDependencies: promptKey is the prompt identity.
  useEffect(() => {
    if (!willPrompt || !target || !promptKey) return;
    autoPrompted.current = true;
    prompted.add(promptKey);
    void takeOver(target);
  }, [promptKey]);

  if (!displayed) return null;
  if (target) {
    // The strip is the dismissed dialog, collapsed: hidden while the dialog is (about to be)
    // up, and the whole line reopens it. It leaves only when the conflict or takeover ends.
    if (pending || willPrompt) return null;
    return (
      <div className="repo-strip warning" role="status">
        <button ref={strip} type="button" className="repo-strip-row repo-strip-reopen" onClick={() => void takeOver(target)}>
          <TriangleAlert size={14} strokeWidth={2} aria-hidden="true" className="repo-strip-icon" />
          <span className="repo-strip-text">{name} is open elsewhere · showing saved progress</span>
          <span className="btn small repo-strip-action">Take over</span>
        </button>
      </div>
    );
  }
  const blockingIssues = displayed.owners.length === 0 && conflictEvidence(displayed).issues.length > 0;
  const repairable = displayed.owners.length === 0 ? displayed.repairable_tasks : [];
  if (repairable.length > 0) {
    const count = repairable.length;
    return (
      <RepoStatusStrip
        tone="error"
        resetKey={`${conflict.repo}:repair:${repairable.join(",")}`}
        details={<EvidenceBlock text={evidenceText(displayed)} />}
        action={
          <>
            <button type="button" className="btn small" disabled={pending} onClick={() => void repair(repairable)}>
              Repair…
            </button>
            {resetButton}
          </>
        }
      >
        {name} can't be opened because {count === 1 ? "one task's" : `${count} tasks'`} saved progress is damaged
      </RepoStatusStrip>
    );
  }
  if (displayed.owners.length === 0 && displayed.outdated) {
    return (
      <RepoStatusStrip tone="error" resetKey={`${conflict.repo}:outdated`} details={<EvidenceBlock text={evidenceText(displayed)} />} action={resetButton}>
        {name} has sessions from an older version of Alinery · back up and reset to open it here
      </RepoStatusStrip>
    );
  }
  return (
    <RepoStatusStrip
      tone={blockingIssues ? "error" : "warning"}
      resetKey={`${conflict.repo}:${displayed.owners.map((o) => `${o.lane}:${o.pid}`).join(",")}:${blockingIssues}`}
      details={<EvidenceBlock text={evidenceText(displayed)} />}
      action={blockingIssues ? resetButton : undefined}
    >
      {blockingIssues ? `${name} can't be opened here · showing saved progress` : `${name} is open elsewhere · showing saved progress · quit the other window to work here`}
    </RepoStatusStrip>
  );
}

// B6 / #132: a *second GUI* on the same folder. Distinct from the conflict above —
// there the daemon is unusable; here the daemon is fine and the other alinery is using it.
// Two windows over one working tree quietly fight over task.md, worktrees and the
// reconciler, so the second one refuses-and-explains rather than pretending it is alone.
//
// The remedy is deliberately *not* a takeover button: nothing is wedged and nothing needs
// reclaiming. Pick another folder, or quit the other alinery — the flock is kernel-released,
// so the strip disappears on its own within a poll.
export function RepoBusyBanner({ repo, onPickRepo }: { repo: string; onPickRepo: () => void }) {
  return (
    <RepoStatusStrip
      tone="warning"
      resetKey={`busy:${repo}`}
      action={
        <button type="button" className="btn small" onClick={onPickRepo}>
          Open another repo…
        </button>
      }
    >
      {repoName(repo)} is open in another Alinery window · quit it, or open a different repository here
    </RepoStatusStrip>
  );
}
