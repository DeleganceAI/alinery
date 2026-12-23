import "../onboarding.css";
import { ArrowUp, Check, ChevronDown, Folder, FolderOpen, FolderPlus, GitBranch, Server, X } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { AddSshHostDialog, RefusalNotice } from "../AddSshHostDialog";
import { openFolderAsRepo } from "../folderSetup";
import { connectHost } from "../hostConnect";
import * as ipc from "../ipc";
import type { ProjectStart } from "../onboarding";
import { RemoteCredentialsForm } from "../RemoteCredentials";
import { isRemoteRepo, joinPath, machineOf, needsAccess, parentPath, repoDisplayPath, SETUP_PHASES } from "../remoteRepo";
import { Dialog, InlineStatus, LoadingState, repoName } from "../shared";
import type { AppConfig, RemoteDirEntry, RemoteHostView } from "../types";

export type SetupTab = "local" | "ssh";

/** What the screen says while the daemon comes up. The shell does both in one call, so they finish together. */
const OPENING_STEPS = ["Opening the project", "Getting ready to work"];
const ADD_HOST = "__add__";

type Way = "open" | "fresh" | null;
type Stage = "choose" | "connecting" | "access" | "creating" | "starting";

/**
 * Open a project on this computer or over SSH, or start fresh in a new local folder.
 * The caller decides whether onboarding runs. Nothing here stops anything running on a host.
 */
export function SetupScreen({
  appConfig,
  hosts,
  initialTab = "local",
  repoError,
  refreshHosts,
  onOpen,
  onRemoveRepo,
  onClose,
}: {
  appConfig: AppConfig;
  hosts: RemoteHostView[];
  initialTab?: SetupTab;
  repoError: string;
  refreshHosts: () => Promise<void>;
  /** Make the repository active and wait for its daemon. `hostConnected` vouches for a remote host the polled state has not caught up with. */
  onOpen: (repoKey: string, hostConnected: boolean, projectStart?: ProjectStart) => Promise<boolean>;
  onRemoveRepo: (repoKey: string) => void;
  /** Given when the screen is a dialog over the board; the full screen has no way out. */
  onClose?: () => void;
}) {
  const [way, setWay] = useState<Way>(initialTab === "ssh" && !repoError ? "open" : null);
  const [name, setName] = useState("");
  const [parent, setParent] = useState("");
  const [projectError, setProjectError] = useState("");
  /** The row whose project last failed to open, so its reason shows there and not in the other one. Null is the list, or before this screen. */
  const [tried, setTried] = useState<Way>(null);
  const [created, setCreated] = useState<{ parent: string; name: string; root: string } | null>(null);
  const [tab, setTab] = useState<SetupTab>(initialTab);
  const [hostId, setHostId] = useState("");
  const [adding, setAdding] = useState(false);
  const [stage, setStage] = useState<Stage>("choose");
  const [phase, setPhase] = useState<string>(SETUP_PHASES[0]);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState("");
  const [localFolder, setLocalFolder] = useState("");
  const [dir, setDir] = useState("");
  const [entries, setEntries] = useState<RemoteDirEntry[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const alive = useRef(true);
  const initializedHere = useRef<string | null>(null);
  const addedHere = useRef(new Set<string>());
  const focusAdded = useRef(false);
  const connectRow = useRef<HTMLDivElement | null>(null);
  const projectName = useRef<HTMLInputElement>(null);
  const openButton = useRef<HTMLButtonElement>(null);
  const openPressed = useRef(false);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const fresh = way === "fresh";
  useEffect(() => {
    if (fresh && stage === "choose") projectName.current?.focus();
  }, [fresh, stage]);

  // Open project was gone while it opened, and focus with it.
  useEffect(() => {
    if (stage !== "choose") return;
    if (openPressed.current && document.activeElement === document.body) openButton.current?.focus();
    openPressed.current = false;
  }, [stage]);

  const host = tab === "ssh" ? hosts.find((candidate) => candidate.host_id === hostId) : undefined;

  // The Add SSH connection button goes once a host exists, and focus with it; hand it to the added host's next step.
  useEffect(() => {
    if (!focusAdded.current || !host) return;
    focusAdded.current = false;
    if (document.activeElement === document.body) connectRow.current?.querySelector("button")?.focus();
  }, [host]);
  const ready = host !== undefined && host.state === "connected" && !needsAccess(host);
  // Only an open "Open a project" shows a host.
  const remote = way === "open" && tab === "ssh";
  const known = appConfig.known_repos.filter((repo) => machineOf(repo) === (remote ? hostId : "") && (!remote || hostId !== ""));

  const load = useCallback(async (id: string, path: string, hidden: boolean) => {
    setBusy(true);
    setError("");
    try {
      const listing = await ipc.remoteListDir(id, path, hidden);
      if (!alive.current) return;
      setDir(listing.path);
      setEntries(listing.entries);
      setTruncated(listing.truncated);
    } catch (e) {
      if (alive.current) setError(String(e));
    } finally {
      if (alive.current) setBusy(false);
    }
  }, []);

  // A host that is ready lists its home folder, once.
  const home = host?.home ?? "/";
  useEffect(() => {
    if (ready && hostId) void load(hostId, home, false);
    else setDir("");
  }, [ready, hostId, home, load]);

  const pickLocal = async () => {
    const report = fresh ? setProjectError : setError;
    report("");
    try {
      const path = await ipc.pickRepoDialog();
      if (path && alive.current) {
        if (fresh) setParent(path);
        else setLocalFolder(path);
      }
    } catch (e) {
      report(String(e));
    }
  };

  const connectSelected = async () => {
    if (!host) return;
    setStage("connecting");
    setError("");
    try {
      const connected = await connectHost(host.host_id, host.destination, setPhase, () => alive.current);
      await refreshHosts();
      if (alive.current) setStage(needsAccess(connected) ? "access" : "choose");
    } catch (e) {
      // A first set-up that fails leaves no half-made host behind; a host that connected before stays listed.
      if (addedHere.current.delete(host.host_id)) {
        await ipc.remoteDiscardHost(host.host_id).catch(() => undefined);
        await refreshHosts();
        if (alive.current) setHostId("");
      }
      if (alive.current) {
        setError(String(e instanceof Error ? e.message : e));
        setStage("choose");
      }
    }
  };

  /** Daemon step: make the repository active. Returns to the choice with the reason when it does not open. */
  const start = async (repoKey: string, from: Way | "git") => {
    setTried(from === "git" ? "open" : from);
    setStage("starting");
    const remote = isRemoteRepo(repoKey);
    const opened = from === "fresh" || from === "git" ? await onOpen(repoKey, remote, from) : await onOpen(repoKey, remote);
    if (alive.current && !opened) setStage("choose");
  };

  const retryRoot = fresh && created?.parent === parent && created.name === name.trim() ? created.root : "";
  const createProject = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || stage !== "choose") return;
    setProjectError("");
    try {
      if (retryRoot) return await start(retryRoot, "fresh");
      setStage("creating");
      const { root } = await ipc.createProjectFolder(parent, name);
      // Opened even if this screen has gone meanwhile: nobody else knows about the folder.
      setCreated({ parent, name: name.trim(), root });
      await start(root, "fresh");
    } catch (e) {
      if (!alive.current) return;
      setProjectError(e instanceof Error ? e.message : String(e));
      setStage("choose");
    }
  };

  const openRepository = async () => {
    openPressed.current = true;
    setError("");
    setStage("starting");
    setChecking(true);
    try {
      const outcome = await openFolderAsRepo(tab === "ssh" ? hostId : null, tab === "ssh" ? dir : localFolder);
      if (!alive.current) return;
      setChecking(false);
      if (outcome.kind === "refused") {
        setError(outcome.message);
        setStage("choose");
        return;
      }
      if (outcome.kind === "cancelled") {
        setStage("choose");
        return;
      }
      const key = tab === "ssh" ? await ipc.remoteAddRepo(hostId, outcome.root) : outcome.root;
      if (outcome.initialized) initializedHere.current = key;
      await start(key, initializedHere.current === key ? "git" : "open");
    } catch (e) {
      if (alive.current) {
        setChecking(false);
        setError(String(e));
        setStage("choose");
      }
    }
  };

  const chooseHost = (value: string) => {
    if (value === ADD_HOST) {
      setAdding(true);
      return;
    }
    setHostId(value);
    setError("");
  };

  const canOpen = tab === "local" ? localFolder !== "" : ready && dir !== "";
  const title = "Where should Alinery work?";
  const making = stage === "creating";
  const failed =
    stage !== "choose" ? null : tried === "fresh" ? (
      retryRoot ? (
        <InlineStatus tone={repoError ? "error" : "info"} detail={repoError}>
          Alinery made the folder{repoError ? " but couldn't open it" : ""}. Choose Create project to {repoError ? "try opening it again" : "open it"}.
        </InlineStatus>
      ) : null
    ) : repoError ? (
      <InlineStatus tone="error" detail={repoError}>
        Couldn't open the project.
      </InlineStatus>
    ) : null;
  let form = null;
  if (way === "open") {
    form = (
      <div className="setup-way-body">
        <div className="setup-tabs chat-hatch" role="tablist" aria-label="Where the repository lives">
          {(
            [
              ["local", "This computer"],
              ["ssh", "SSH"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={`setup-tab${tab === id ? " active" : ""}`}
              disabled={stage !== "choose"}
              onClick={() => {
                setTab(id);
                setError("");
              }}
            >
              {id === "ssh" ? <Server size={14} strokeWidth={1.6} aria-hidden="true" /> : <FolderOpen size={14} strokeWidth={1.6} aria-hidden="true" />}
              {label}
            </button>
          ))}
        </div>

        {stage === "choose" && tab === "ssh" ? (
          <div className="remote-field">
            <label className="chat-dialog-field">
              <span>SSH host</span>
              <span className="field-select">
                <select aria-label="SSH host" value={hostId} onChange={(event) => chooseHost(event.target.value)} data-autofocus>
                  {hosts.length === 0 ? (
                    <option value="">No SSH hosts yet</option>
                  ) : (
                    <>
                      <option value="">Choose a host</option>
                      {hosts.map((candidate) => (
                        <option key={candidate.host_id} value={candidate.host_id}>
                          {candidate.label || candidate.host_id} ({candidate.destination})
                        </option>
                      ))}
                    </>
                  )}
                  <option value={ADD_HOST}>Add SSH connection…</option>
                </select>
                <ChevronDown size={16} strokeWidth={1.5} aria-hidden="true" />
              </span>
            </label>
            {host ? (
              <p className="dsc" aria-live="polite">
                {host.state === "connected" ? "Connected" : host.state === "connecting" ? "Connecting" : host.state === "reconnecting" ? "Reconnecting" : "Not connected"}
                {host.platform ? `, ${host.platform}` : ""}
              </p>
            ) : null}
          </div>
        ) : null}

        {stage === "choose" && tab === "ssh" && hosts.length === 0 ? (
          <div className="setup-connect">
            <button type="button" className="btn" onClick={() => setAdding(true)}>
              Add SSH connection…
            </button>
          </div>
        ) : null}

        {stage === "choose" && tab === "local" ? (
          <div className="remote-field">
            <span className="remote-field-label">Folder</span>
            <div className="setup-folder-row">
              <input className="remote-input" readOnly aria-label="Folder" value={localFolder} placeholder="No folder chosen" title={localFolder} />
              <button type="button" className="btn ghost" onClick={() => void pickLocal()} data-autofocus>
                Choose folder…
              </button>
            </div>
          </div>
        ) : null}

        {stage === "choose" && tab === "ssh" && host && !ready ? (
          <div className="setup-connect" ref={connectRow}>
            {host.state === "connected" ? (
              <button type="button" className="btn" onClick={() => setStage("access")}>
                Review what {host.label || host.host_id} may use
              </button>
            ) : (
              <button type="button" className="btn" disabled={host.state === "connecting"} onClick={() => void connectSelected()}>
                Connect to {host.label || host.host_id}
              </button>
            )}
            <p className="dsc">
              The first connection installs the Alinery runtime on the host and asks which credentials it may use. Closing this screen does not stop anything running there.
            </p>
          </div>
        ) : null}

        {stage === "choose" && tab === "ssh" && ready ? (
          <div className="remote-field">
            <span className="remote-field-label">Folder on {host?.label || hostId}</span>
            <div className="remote-path">
              <button
                type="button"
                className="iconbtn"
                title="Parent folder"
                aria-label="Parent folder"
                disabled={busy || dir === "/" || dir === ""}
                onClick={() => void load(hostId, parentPath(dir), showHidden)}
              >
                <ArrowUp size={14} strokeWidth={1.5} aria-hidden="true" />
              </button>
              <code className="remote-cwd" title={dir}>
                {dir}
              </code>
              <label className="remote-hidden">
                <input
                  type="checkbox"
                  checked={showHidden}
                  onChange={(event) => {
                    setShowHidden(event.target.checked);
                    void load(hostId, dir, event.target.checked);
                  }}
                />
                Hidden
              </label>
            </div>
            <ul className="remote-list" aria-label="Folders">
              {entries.map((item) => (
                <li key={item.name}>
                  <button type="button" className="remote-entry" disabled={busy} onClick={() => void load(hostId, joinPath(dir, item.name), showHidden)}>
                    <Folder size={14} strokeWidth={1.5} aria-hidden="true" />
                    <span className="remote-entry-name">{item.name}</span>
                    {item.git ? (
                      <span className="remote-git" title="Git repository">
                        <GitBranch size={12} strokeWidth={1.5} aria-hidden="true" /> git
                      </span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
            {entries.length === 0 && !busy ? <p className="dsc">No folders here.</p> : null}
            {truncated ? <p className="dsc">Showing the first {entries.length} folders.</p> : null}
          </div>
        ) : null}

        {stage === "connecting" && host ? (
          <div className="remote-body">
            <ol className="remote-progress" aria-label="Setup progress">
              {SETUP_PHASES.map((name, index) => {
                const at = Math.max(SETUP_PHASES.indexOf(phase), 0);
                return (
                  <li key={name} className={index < at ? "done" : index === at ? "on" : ""} aria-current={index === at ? "step" : undefined}>
                    {index < at ? <Check size={12} strokeWidth={2} aria-hidden="true" /> : <span aria-hidden="true">·</span>}
                    {name}
                    {index === at ? "…" : ""}
                  </li>
                );
              })}
            </ol>
            <LoadingState label={`${phase}…`} />
          </div>
        ) : null}

        {stage === "access" && host ? (
          <RemoteCredentialsForm
            hostId={host.host_id}
            hostLabel={host.label || host.host_id}
            confirmLabel="Continue"
            onCancel={() => setStage("choose")}
            onDone={async () => {
              await refreshHosts();
              if (alive.current) setStage("choose");
            }}
          />
        ) : null}

        {error ? <RefusalNotice message={error} /> : null}
        {tried === "open" && !error ? failed : null}
        {stage === "choose" ? (
          <>
            <p className="dsc">Alinery keeps tasks, artifacts, and playbook state in .alinery/ inside that folder.</p>
            <button type="button" className="btn onboarding-add-repo" ref={openButton} disabled={!canOpen} onClick={() => void openRepository()}>
              <FolderOpen size={16} strokeWidth={1.6} aria-hidden="true" />
              Open project
            </button>
          </>
        ) : null}
      </div>
    );
  } else if (fresh && stage !== "starting") {
    form = (
      <form className="setup-way-body" onSubmit={createProject}>
        <div className="remote-field">
          <label className="remote-field-label" htmlFor="setup-name">
            Project name
          </label>
          <input
            id="setup-name"
            className="remote-input remote-name-input"
            ref={projectName}
            value={name}
            disabled={making}
            placeholder="Invoice reminders"
            aria-invalid={projectError ? true : undefined}
            aria-describedby="setup-where"
            onChange={(event) => {
              setName(event.target.value);
              setProjectError("");
            }}
          />
          <div className="remote-path">
            <span key={projectError ? "error" : "path"} id="setup-where" className="dsc" role={projectError ? "alert" : undefined}>
              {projectError || (
                <>
                  Goes in <code>{joinPath(parent || "~/Alinery", name.trim() || "Invoice reminders")}</code>
                </>
              )}
            </span>
            <button type="button" className="btn ghost" disabled={making} onClick={() => void pickLocal()}>
              Change…
            </button>
          </div>
        </div>
        {tried === "fresh" ? failed : null}
        <button type="submit" className="btn" disabled={making || !name.trim()}>
          {making ? "Making the folder" : "Create project"}
        </button>
      </form>
    );
  }

  const body = (
    <div className="onboarding-body onboarding-body-focus" data-testid="setup-screen">
      <div className="onboarding-focus setup-focus">
        <h1 className="view-title">{title}</h1>
        <p className="onboarding-lede">Everything Alinery does happens inside one project folder. You can add more later.</p>
        <ul className="setup-ways">
          {(
            [
              ["open", FolderOpen, "Open a project", "You already have a folder with work in it."],
              ["fresh", FolderPlus, "Start fresh", "Alinery makes the folder and sets it up for you."],
            ] as const
          ).map(([id, Icon, label, description]) => (
            <li key={id}>
              <button
                type="button"
                className="setup-way"
                aria-expanded={way === id}
                data-autofocus={id === "open" && !way ? true : undefined}
                disabled={stage !== "choose"}
                onClick={(event) => {
                  event.currentTarget.focus();
                  setWay(way === id ? null : id);
                }}
              >
                <Icon size={20} strokeWidth={1.5} aria-hidden="true" />
                <span>
                  <b>{label}</b>
                  <span>{description}</span>
                </span>
              </button>
              {way === id ? form : null}
            </li>
          ))}
        </ul>
        {stage === "starting" ? (
          <ol className="remote-progress" aria-label="Opening the project">
            <li className={checking ? "on" : "done"}>
              {checking ? <span aria-hidden="true">·</span> : <Check size={12} strokeWidth={2} aria-hidden="true" />}
              {fresh ? "Making the folder" : "Checking the folder"}
              {checking ? "…" : ""}
            </li>
            {OPENING_STEPS.map((name, index) => (
              <li key={name} className={checking ? "" : index === 0 ? "on" : ""}>
                <span aria-hidden="true">·</span>
                {name}
                {!checking && index === 0 ? "…" : ""}
              </li>
            ))}
          </ol>
        ) : null}

        {tried ? null : failed}

        {stage === "choose" && known.length > 0 ? (
          <ul className="onboarding-repo-list" aria-label="Your projects">
            {known.map((repo) => (
              <li key={repo} className="onboarding-repo-row">
                <button
                  type="button"
                  className={`onboarding-repo${repo === appConfig.active_repo ? " active" : ""}`}
                  title={repoDisplayPath(repo)}
                  onClick={() => {
                    if (fresh) setWay(null);
                    void start(repo, null);
                  }}
                >
                  <strong>{repoName(repo)}</strong>
                  <span className="onboarding-repo-path">{repoDisplayPath(repo)}</span>
                </button>
                <button
                  type="button"
                  className="onboarding-repo-remove"
                  title={`Remove ${repoName(repo)} from Alinery (its files are untouched)`}
                  aria-label={`Remove ${repoName(repo)}`}
                  onClick={() => {
                    // Why it could not be removed belongs to neither row.
                    setTried(null);
                    onRemoveRepo(repo);
                  }}
                >
                  <X size={16} strokeWidth={1.5} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        ) : null}

        {onClose ? (
          <div className="onboarding-focus-actions">
            <button type="button" className="btn ghost onboarding-add-repo" onClick={onClose} disabled={making || stage === "starting"}>
              Cancel
            </button>
          </div>
        ) : null}
      </div>
      {adding ? (
        <AddSshHostDialog
          onClose={() => setAdding(false)}
          onAdded={(saved) => {
            addedHere.current.add(saved.host_id);
            focusAdded.current = true;
            setAdding(false);
            setTab("ssh");
            setHostId(saved.host_id);
            void refreshHosts();
          }}
        />
      ) : null}
    </div>
  );

  if (onClose) {
    return (
      <Dialog className="onboarding-overlay" ariaLabel={title} onClose={onClose} dismissOnBackdrop={!making} dismissOnEscape={!making}>
        <div className="view scroll onboarding-view">
          <div className="onboarding-shell">{body}</div>
        </div>
      </Dialog>
    );
  }
  return (
    <div className="view scroll nopad onboarding-view" data-testid="setup-screen-root">
      {body}
    </div>
  );
}
