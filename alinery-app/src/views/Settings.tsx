import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  Copy,
  EllipsisVertical,
  ExternalLink,
  Minus,
  Monitor,
  Moon,
  Plus,
  Sun,
  Trash2,
} from "lucide-react";
import { type CSSProperties, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { ThinkingOrb } from "thinking-orbs";
import {
  ARTIFACT_FONT_MAX,
  ARTIFACT_FONT_MIN,
  ARTIFACT_VIEWER_WIDTH_MAX,
  ARTIFACT_VIEWER_WIDTH_MIN,
  applyAppearance,
  CHAT_FONT_DEFAULT,
  CHAT_FONT_MAX,
  CHAT_FONT_MIN,
  CHAT_RAIL_FONT_DEFAULT,
  COMPACTION_PERCENT_MAX,
  COMPACTION_PERCENT_MIN,
  COMPACTION_TOKENS_MAX,
  COMPACTION_TOKENS_MIN,
  DEFAULT_APPEARANCE,
  normalizeArtifactViewerWidth,
  normalizeChatFontSize,
  normalizeChatMaxWidth,
  normalizeChatRailDensity,
  normalizeChatRailFontSize,
  normalizeChatView,
  normalizeCompactionBasis,
  normalizeCompactionPercent,
  normalizeCompactionTokens,
  TERMINAL_FONT_MAX,
  TERMINAL_FONT_MIN,
  UI_SCALE_STEPS,
} from "../appearance";
import { copyTextToClipboard } from "../chat/CopyMessage";
import { confirmDanger } from "../confirm";
import { takeOverEveryOwner } from "../DaemonConflictBanner";
import { createGridViewId, gridViewShortcut, MAX_GRID_VIEWS, nextGridViewName, normalizeGridViews, withGridViewSlots } from "../gridViews";
import { ORB_STATE } from "../Indicators";
import * as ipc from "../ipc";
import { NumberField } from "../NumberField";
import { isRemoteRepo } from "../remoteRepo";
import { Checkbox, EmptyState, InlineStatus, LoadingState, ModelInput, playbookRefKey, repoName, samePlaybookRef, vinculumDefaultModel } from "../shared";
import { startupViewOptions } from "../startupView";
import { useLiveSessionsByRepo } from "../sync/hooks";
import { type McpStatus as MachineMcpStatus, McpState, machineMcpStatus } from "../sync/mcp";
import { useOverlay } from "../sync/overlay";
import { listPlaybookCatalog } from "../sync/playbooks";
import { clearRepoOverride, SettingsConflict, useRepoSettings, writeRepoOverrides } from "../sync/settings";
import * as storageApi from "../sync/storage";
import { effectiveThinking, THINKING_LEVELS } from "../thinking";
import { type ToastLength, toast } from "../toast";
import type {
  AppearancePrefs,
  BackupListItem,
  ChatCompactionBasis,
  ChatMaxWidth,
  ChatRailDensity,
  ChatViewPrefs,
  ChoiceProvenance,
  Config,
  ConnectionStatus,
  GlobalSettings,
  GridViewDefinition,
  HarnessChoice,
  PlaybookCatalog,
  PurgeFailure,
  RemoteSettingsSyncFailure,
  RepoBackupOverrides,
  RepoOverrides,
  SettingSource,
  SettingsSectionKey,
  StorageInfo,
  UpdateStatus,
} from "../types";
import type { McpStatus } from "../useMcpStatus";
import { ProviderSetupDialog } from "./ProviderSetupDialog";
import { RemoteHostsSettings } from "./RemoteHostsSettings";
import { MCP_STATE, RuntimePanel } from "./RuntimePanel";
import "./Settings.css";
import { SettingsSpecs } from "./SettingsSpecs";
import { confirmDiscardSettingsDraft, customSystemPromptDirty } from "./settingsDraftGuard";
import { groupOf, matchSettings, SETTINGS_GROUPS, visibleGroups } from "./settingsIndex";
import { VinculumCustomizations } from "./VinculumCustomizations";

const NO_REPOS: string[] = [];

/** Kebab menu for a connected row: the actions that only make sense once a connection exists.
 *  Follows RepoSelect's dropdown idiom — outside click and Escape close it, Escape returns focus. */
function ConnectionMenu({ label, busy, onReconnect, onRemove }: { label: string; busy: boolean; onReconnect: () => void; onRemove?: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const menu = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>("button")?.focus();
    const onDown = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    // Tabbing out has to close it too. Without this the popup stays mounted over the row below,
    // and since Enter fires click rather than mousedown, a keyboard user can leave two menus open.
    const onFocusOut = (e: FocusEvent) => {
      if (!box.current?.contains(e.relatedTarget as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    box.current?.addEventListener("focusout", onFocusOut);
    const boxEl = box.current;
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      boxEl?.removeEventListener("focusout", onFocusOut);
    };
  }, [open]);

  // Arrow keys, because aria-haspopup promises a menu and RepoSelect's idiom has them.
  const onMenuKey = (e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = Array.from(menu.current?.querySelectorAll<HTMLElement>("button") ?? []);
    if (items.length === 0) return;
    const at = items.findIndex((el) => el === document.activeElement);
    const next = e.key === "ArrowDown" ? (at + 1 + items.length) % items.length : (at - 1 + items.length) % items.length;
    items[next]?.focus();
  };

  // Focus goes back to the trigger, which is why the trigger must not be the thing `busy` disables:
  // focusing a button that this same commit disables drops focus to <body> for the whole OAuth wait.
  const run = (action: () => void) => () => {
    setOpen(false);
    trigger.current?.focus();
    action();
  };

  return (
    <div className="connection-menu" ref={box}>
      <button
        type="button"
        ref={trigger}
        className="connection-menu-trigger"
        aria-label={`${label} connection actions`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <EllipsisVertical size={16} strokeWidth={2} aria-hidden="true" />
      </button>
      {open && (
        // biome-ignore lint/a11y/useSemanticElements: a menu of buttons is the pattern RepoSelect uses.
        <div className="repo-menu connection-menu-list" role="menu" ref={menu} onKeyDown={onMenuKey}>
          <button type="button" role="menuitem" className="repo-opt-main" disabled={busy} onClick={run(onReconnect)}>
            Reconnect
          </button>
          {/* The backend marks credentials Alinery owns as removable; GitHub belongs to gh. */}
          {onRemove && (
            <button type="button" role="menuitem" className="repo-opt-main danger" disabled={busy} onClick={run(onRemove)}>
              Remove connection
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export const SECTIONS = SETTINGS_GROUPS.map(({ key, label }) => ({ key, label }));

type SettingsScope = { kind: "global" } | { kind: "repo"; repoPath: string };
type ChoiceKey = "defaults";
type ChoiceBoolField = "draft_autosave";

const SETTINGS_SCOPE_EMPTY_TITLE = "Select a repo to see these settings";
const GLOBAL_SOURCE: SettingSource = "global";
const REPO_SOURCE: SettingSource = "repository";

const SCALE_MIN = UI_SCALE_STEPS[0];
const SCALE_MAX = UI_SCALE_STEPS[UI_SCALE_STEPS.length - 1];

/** Range inputs can't paint their own filled portion; .scale-slider reads this. */
const sliderPos = (value: number, min: number, max: number): CSSProperties => ({ "--slider-pos": (value - min) / (max - min) }) as CSSProperties;

const EMPTY_OVERRIDES: RepoOverrides = {
  github: {},
  defaults: {},
  backup: {},
};

/** The effective values a write sets, shown before the daemon's row arrives. A cleared override is left for the row to answer: its value is the global tier's, which the daemon owns. */
function withWritten(cfg: Config, prev: RepoOverrides, next: RepoOverrides): Config {
  const out: Config = {
    ...cfg,
    github: { ...cfg.github },
    defaults: { ...cfg.defaults },
    backup: { ...cfg.backup },
    provenance: { ...cfg.provenance, defaults: { ...cfg.provenance.defaults } },
  };
  const changed = (a: unknown, b: unknown) => b != null && JSON.stringify(a ?? null) !== JSON.stringify(b);
  if (changed(prev.github?.token, next.github?.token)) {
    out.github.token = next.github.token as string;
    out.provenance.github_token = REPO_SOURCE;
  }
  for (const [field, value] of Object.entries(next.defaults ?? {})) {
    if (!changed((prev.defaults as Record<string, unknown>)?.[field], value)) continue;
    (out.defaults as Record<string, unknown>)[field] = value;
    (out.provenance.defaults as Record<string, string>)[field] = REPO_SOURCE;
  }
  for (const [field, value] of Object.entries(next.backup ?? {})) {
    if (changed((prev.backup as Record<string, unknown>)?.[field], value)) (out.backup as Record<string, unknown>)[field] = value;
  }
  return out;
}

/** Full host mcpServers envelope for Claude Desktop / Cursor / other command+args hosts.
 *  No `args`: one process now serves every repo, and `repo` is a per-call tool argument
 *  (a path from `alinery_list_repos`), not a launch flag. */
function stdioHostConfigJson(binaryPath: string, args: string[]): string {
  return JSON.stringify(
    {
      mcpServers: {
        alinery: {
          command: binaryPath,
          args,
        },
      },
    },
    null,
    2,
  );
}

/** True when the binary is known for Copy config (repo is a per-call tool argument, not an install prerequisite). */
function mcpInstallReady(mcp: McpStatus): boolean {
  return !!mcp.binary_path;
}

const allGlobalChoiceSource: ChoiceProvenance = {
  harness: GLOBAL_SOURCE,
  model: GLOBAL_SOURCE,
  thinking: GLOBAL_SOURCE,
  playbook: GLOBAL_SOURCE,
  draft_autosave: GLOBAL_SOURCE,
};

function globalAsConfig(global: GlobalSettings): Config {
  return {
    notifications: global.notifications,
    github: global.github,
    defaults: global.defaults,
    provenance: {
      github_token: GLOBAL_SOURCE,
      defaults: allGlobalChoiceSource,
    },
    backup: global.backup,
    telemetry: global.telemetry,
  };
}

// MiB, always two fraction digits — sub-MB must read "0.00 MB", never "0 MB".
// Mirrors alinery-core's `format_mb`; keep the divisor and precision identical.
const formatMb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(2)} MB`;
const CUSTOM_SYSTEM_PROMPT_MAX_CHARS = 20_000;
// The limit counts characters (Unicode code points), not UTF-16 code units: an astral character
// such as an emoji is one character, so the "20,000 characters" copy stays literally true.
const customSystemPromptChars = (text: string) => [...text].length;

function globalSaveDelta(base: GlobalSettings | null, next: GlobalSettings): Partial<GlobalSettings> {
  if (!base) return next;
  const delta: Partial<GlobalSettings> = {};
  for (const key of Object.keys(next) as (keyof GlobalSettings)[]) {
    if (!Object.is(base[key], next[key])) Object.assign(delta, { [key]: next[key] });
  }
  return delta;
}

export function Settings({
  mcp,
  activeRepo,
  knownRepos,
  appearance,
  onAppearanceChange,
  onGlobalSettingsChange,
  onNotificationsChange,
  onCustomSystemPromptDirtyChange,
  remoteHostLabels = {},
  initialSection,
  update = null,
  updateChecking = false,
  updating = false,
  onCheckNow,
  onUpgrade,
  onClearUpdateOffer,
}: {
  // No `daemon` prop: the Sessions section is scope-driven and probes each repo itself.
  mcp: McpStatus;
  activeRepo: string;
  knownRepos: string[];
  appearance: AppearancePrefs;
  onAppearanceChange: (next: AppearancePrefs) => void;
  onGlobalSettingsChange?: (next: GlobalSettings) => void;
  onNotificationsChange: (next: GlobalSettings["notifications"]) => void;
  onCustomSystemPromptDirtyChange?: (dirty: boolean) => void;
  /** Configured SSH host labels keyed by host id; a failure with no label falls back to its id. */
  remoteHostLabels?: Record<string, string>;
  initialSection?: SettingsSectionKey;
  update?: UpdateStatus | null;
  updateChecking?: boolean;
  updating?: boolean;
  onCheckNow?: () => Promise<UpdateStatus>;
  onUpgrade?: () => void;
  onClearUpdateOffer?: () => void;
}) {
  const [scope, setScope] = useState<SettingsScope>({ kind: "global" });
  const [global, setGlobal] = useState<GlobalSettings | null>(null);
  const [cfg, setCfg] = useState<Config | null>(null);
  const [gridViewDrafts, setGridViewDrafts] = useState<Record<string, string>>({});
  const [gridViewErrors, setGridViewErrors] = useState<Record<string, string>>({});
  const [focusGridViewId, setFocusGridViewId] = useState("");
  const globalSaveQueue = useRef<Promise<void>>(Promise.resolve());
  const confirmedGlobal = useRef<GlobalSettings | null>(null);
  const [globalSavePending, setGlobalSavePending] = useState(0);
  const [customPromptDraft, setCustomPromptDraft] = useState<string | null>(null);
  const customPromptDraftRef = useRef<string | null>(null);
  const [confirmedCustomPrompt, setConfirmedCustomPrompt] = useState<string | null>(null);
  const [remoteSyncFailures, setRemoteSyncFailures] = useState<RemoteSettingsSyncFailure[]>([]);
  const [overrides, setOverrides] = useState<RepoOverrides>(EMPTY_OVERRIDES);
  // A repository's values come from the daemon's settings row. A write shows at once through the overlay and is
  // dropped once the row has passed the write's cursor.
  const repoRead = useRepoSettings(scope.kind === "repo" ? scope.repoPath : "");
  const written = useOverlay<{ cfg: Config; overrides: RepoOverrides }>();
  const repoBase = useMemo(() => (repoRead.settings ? { cfg: repoRead.settings.effective, overrides: repoRead.settings.overrides } : undefined), [repoRead.settings]);
  const repoShown = repoBase ? written.overlay.read(repoBase, repoRead.cursor) : undefined;
  useEffect(() => {
    if (scope.kind !== "repo") return;
    // Until the repository's row arrives nothing of another repository is shown, or written over.
    setCfg(repoShown?.cfg ?? null);
    setOverrides(repoShown?.overrides ?? EMPTY_OVERRIDES);
  }, [repoShown, scope.kind]);
  const repoError = scope.kind === "repo" ? repoRead.error : undefined;
  useEffect(() => {
    if (repoError) toast.error(`Couldn't load settings: ${repoError}`);
  }, [repoError]);
  const shownCustomPrompt = customPromptDraft ?? global?.custom_system_prompt ?? "";
  const shownCustomPromptChars = customSystemPromptChars(shownCustomPrompt);
  // Optimistic global state is not durable. Until the shell confirms the write, the last
  // confirmed prompt remains the dirty baseline and therefore keeps navigation protected.
  const customPromptIsDirty = customSystemPromptDirty(confirmedCustomPrompt ?? undefined, shownCustomPrompt);
  useEffect(() => {
    onCustomSystemPromptDirtyChange?.(customPromptIsDirty);
    return () => onCustomSystemPromptDirtyChange?.(false);
  }, [customPromptIsDirty, onCustomSystemPromptDirtyChange]);
  useEffect(() => {
    const unsubscribe = ipc.onGlobalSettingsRemoteSync((failures) => {
      setRemoteSyncFailures(failures);
    });
    return () => {
      if (typeof unsubscribe === "function") unsubscribe();
    };
  }, []);
  const report = (text: string, length?: ToastLength) => toast.success(text, length);
  const reportError = (e: unknown, what = "The action failed") => toast.error(`${what}: ${String(e)}`);
  const [storage, setStorage] = useState<StorageInfo | null>(null);
  const [storageErr, setStorageErr] = useState("");
  const [purgeBusy, setPurgeBusy] = useState(false);
  const [purgeErrors, setPurgeErrors] = useState<PurgeFailure[]>([]);
  // Groups that have come near the screen. Each loads its data the first time it does, not every group at mount.
  const [seen, setSeen] = useState<ReadonlySet<SettingsSectionKey>>(() => new Set(initialSection ? [groupOf(initialSection)] : []));
  const [activeAnchor, setActiveAnchor] = useState<SettingsSectionKey>(initialSection ?? "appearance");
  const panelRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);
  // / or ⌘F reaches the search from anywhere in Settings, unless a text field already has the keys.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const slash = e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey;
      const find = (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "f";
      if (!slash && !find) return;
      if (slash && (e.target as HTMLElement | null)?.closest("input,textarea,select,[contenteditable]")) return;
      e.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const seenData = seen.has("data");
  const [backups, setBackups] = useState<BackupListItem[]>([]);
  const [backupsErr, setBackupsErr] = useState("");
  // A manual backup or a restore this window is running; a run anyone started shows through the daemon's job rows.
  const [backupWorking, setBackupWorking] = useState(false);
  const backupJobRunning = storageApi.useBackupBusy(seenData && scope.kind === "repo" ? scope.repoPath : "");
  const backupBusy = backupWorking || backupJobRunning;
  const [connections, setConnections] = useState<ConnectionStatus[] | null>(null);
  const [connectionsError, setConnectionsError] = useState("");
  const [connectionsReload, setConnectionsReload] = useState(0);
  const [connecting, setConnecting] = useState<ConnectionStatus["provider"] | "">("");
  // Local while dragging so the slider does not write config.toml on every step.
  const [retentionDraft, setRetentionDraft] = useState<number | null>(null);
  // A remote repo's destination is a folder on its host, typed here (the Finder picker cannot browse it).
  const [destinationDraft, setDestinationDraft] = useState<string | null>(null);
  const [scaleDraft, setScaleDraft] = useState<number | null>(null);
  const [appVersion, setAppVersion] = useState("");
  const [localUpdate, setLocalUpdate] = useState<UpdateStatus | null>(null);
  const [localChecking, setLocalChecking] = useState(false);
  const [updateCheckFailed, setUpdateCheckFailed] = useState(false);
  const displayedUpdate = update ?? localUpdate;
  const checkingUpdates = onCheckNow ? updateChecking : localChecking;
  const [providersOpen, setProvidersOpen] = useState(false);
  // Keyed by the choice row that opened it, so one hosted dialog serves every default-model field.
  const [pickModelFor, setPickModelFor] = useState<string | null>(null);
  const [playbookCatalog, setPlaybookCatalog] = useState<PlaybookCatalog | null>(null);
  const [playbookError, setPlaybookError] = useState("");

  const repoOptions = useMemo(() => {
    const seen = new Set<string>();
    return [activeRepo, ...knownRepos].filter((repo) => {
      const key = repo.trim();
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }, [activeRepo, knownRepos]);

  const selectedRepo = scope.kind === "repo" ? scope.repoPath : activeRepo;
  // The machine MCP on this computer, asked through the active repository's daemon when that daemon is local.
  const [machineMcp, setMachineMcp] = useState<MachineMcpStatus | null>(null);
  const mcpRepo = activeRepo && !isRemoteRepo(activeRepo) ? activeRepo : "";
  useEffect(() => {
    if (!mcpRepo) return setMachineMcp(null);
    machineMcpStatus(mcpRepo).then(setMachineMcp, () => setMachineMcp(null));
  }, [mcpRepo]);
  const effective = cfg;
  const canvasEnabled = global?.experiments?.show_canvas ?? false;
  useEffect(() => {
    let alive = true;
    setPlaybookCatalog(null);
    setPlaybookError("");
    listPlaybookCatalog(selectedRepo || undefined)
      .then((catalog) => {
        if (!alive) return;
        setPlaybookCatalog(catalog);
      })
      .catch((error) => {
        if (alive) setPlaybookError(String(error));
      });
    return () => {
      alive = false;
    };
  }, [selectedRepo]);

  // Chat → Harness subsection acts on the SETTINGS scope — the repo picked in the scope bar,
  // or every open repository under "All repositories". The footer's daemon poll only knows
  // the ACTIVE repo, so the loss-of-work numbers come from a per-repo probe instead.
  const sessionTargets = useMemo(() => (scope.kind === "repo" ? (scope.repoPath ? [scope.repoPath] : []) : repoOptions), [scope, repoOptions]);
  const [sessionsBusy, setSessionsBusy] = useState(false);

  // Each repo's stream keeps the count current; an unreachable daemon reads 0, so a repo never disappears from the list.
  const liveByRepo = useLiveSessionsByRepo(seen.has("system") ? sessionTargets : NO_REPOS);
  // A conflicted daemon on this computer (an older protocol, or another build's) stops only through a takeover of each owner.
  const [takeovers, setTakeovers] = useState<Record<string, string[]>>({});
  const readTakeovers = () =>
    ipc
      .runtimeStatus()
      .then((status) => setTakeovers(Object.fromEntries(status.repos.filter((r) => r.owner_lanes?.length && !isRemoteRepo(r.repo)).map((r) => [r.repo, r.owner_lanes ?? []]))))
      .catch(() => {});
  // biome-ignore lint/correctness/useExhaustiveDependencies: read once the System group is seen.
  useEffect(() => {
    if (seen.has("system")) void readTakeovers();
  }, [seen.has("system")]);

  const markSeen = (keys: SettingsSectionKey[]) => setSeen((current) => (keys.every((key) => current.has(key)) ? current : new Set([...current, ...keys])));
  // No smooth scrolling: DESIGN.md keeps keyboard-initiated navigation unanimated.
  const jumpTo = (anchor: SettingsSectionKey) => {
    markSeen([groupOf(anchor)]);
    setActiveAnchor(anchor);
    const panel = panelRef.current;
    const target = panel?.querySelector<HTMLElement>(`[data-anchor="${anchor}"]`);
    if (panel && target) panel.scrollTop = target.offsetTop;
  };
  // The rail follows the last anchor whose top has passed the panel's top. The panel's tail spacer lets the last group reach it.
  const spy = () => {
    const panel = panelRef.current;
    if (!panel) return;
    const passed = [...panel.querySelectorAll<HTMLElement>("[data-anchor]")].filter((el) => !el.closest("[hidden]") && el.offsetTop <= panel.scrollTop + 24);
    const anchor = passed[passed.length - 1]?.dataset.anchor as SettingsSectionKey | undefined;
    if (anchor) setActiveAnchor(anchor);
  };
  const ready = Boolean(global && cfg);
  useEffect(() => {
    const panel = panelRef.current;
    if (!ready || !panel) return;
    // jsdom has no IntersectionObserver: there only the group a deep link lands on loads, as its tab used to.
    if (typeof IntersectionObserver === "undefined") return;
    const keys = (els: Element[]) => els.map((el) => (el as HTMLElement).dataset.group as SettingsSectionKey);
    const groupEls = [...panel.querySelectorAll("[data-group]")];
    // A group within a screen below the fold counts, so its data is in by the time it scrolls into view.
    const observer = new IntersectionObserver(
      (entries) => {
        const hits = keys(entries.filter((entry) => entry.isIntersecting).map((entry) => entry.target));
        if (hits.length) markSeen(hits);
      },
      { root: panel, rootMargin: "0px 0px 100% 0px" },
    );
    for (const el of groupEls) observer.observe(el);
    return () => observer.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);
  // A deep link (the command palette's Settings rows) lands on its anchor once the list has rendered.
  const landed = useRef(false);
  useEffect(() => {
    if (!ready || landed.current) return;
    landed.current = true;
    if (initialSection) jumpTo(initialSection);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  useEffect(() => {
    ipc
      .getVersion()
      .then(setAppVersion)
      .catch(() => {});
  }, []);

  const checkForUpdatesNow = () => {
    setUpdateCheckFailed(false);
    if (onCheckNow) {
      onCheckNow().catch(() => setUpdateCheckFailed(true));
      return;
    }
    setLocalChecking(true);
    ipc
      .checkUpdate()
      .then(setLocalUpdate)
      .catch(() => setUpdateCheckFailed(true))
      .finally(() => setLocalChecking(false));
  };

  // Opening Settings refreshes the shared hook so a hit also reveals the TopBar
  // button. Tests that do not pass onCheckNow keep the local ipc path.
  useEffect(() => {
    if (onCheckNow) {
      onCheckNow().catch(() => {});
      return;
    }
    ipc
      .checkUpdate()
      .then(setLocalUpdate)
      .catch(() => {});
  }, [onCheckNow]);

  const loadScope = (nextScope: SettingsScope) => {
    if (nextScope.kind === "global") {
      ipc
        .readGlobalSettings()
        .then((loaded) => {
          confirmedGlobal.current = loaded;
          setGlobal(loaded);
          setConfirmedCustomPrompt(loaded.custom_system_prompt);
          setCfg(globalAsConfig(loaded));
          setOverrides(EMPTY_OVERRIDES);
        })
        .catch((e) => reportError(e, "Couldn't load settings"));
      return;
    }

    // The repository's own values arrive from its settings row; the global tier is the shell's.
    ipc
      .readGlobalSettings()
      .then((loaded) => {
        confirmedGlobal.current = loaded;
        setGlobal(loaded);
        setConfirmedCustomPrompt(loaded.custom_system_prompt);
      })
      .catch((e) => reportError(e, "Couldn't load settings"));
  };

  const loadStorage = (repoPath: string) =>
    storageApi
      .storageInfo(repoPath)
      .then((info) => {
        setStorage(info);
        setStorageErr("");
      })
      .catch((e) => setStorageErr(String(e)));

  useEffect(() => {
    customPromptDraftRef.current = null;
    setCustomPromptDraft(null);
    setConfirmedCustomPrompt(null);
    loadScope(scope);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope.kind, scope.kind === "repo" ? scope.repoPath : "global"]);

  // The scan walks the disk (a job of the daemon) — load it lazily when Storage is opened on a repository
  // chip. All repositories skips the walk; the panel shows the shared empty placeholder.
  useEffect(() => {
    if (!seenData) return;
    if (scope.kind !== "repo") {
      setStorage(null);
      setStorageErr("");
      return;
    }
    const repoPath = scope.repoPath;
    let alive = true;
    setStorage(null);
    setStorageErr("");
    storageApi
      .storageInfo(repoPath)
      .then((info) => {
        if (alive) {
          setStorage(info);
          setStorageErr("");
        }
      })
      .catch((e) => {
        if (alive) setStorageErr(String(e));
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seenData, scope.kind, scope.kind === "repo" ? scope.repoPath : "global"]);
  useEffect(() => {
    if (!seen.has("connections")) return;
    let alive = true;
    setConnections(null);
    setConnectionsError("");
    ipc
      .connectionStatuses()
      .then((loaded) => {
        if (alive) setConnections(loaded);
      })
      .catch((e) => {
        if (alive) setConnectionsError(String(e));
      });
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seen.has("connections"), connectionsReload]);

  // The list needs a valid destination, so load it lazily when the section is opened
  // rather than on every settings mount.
  useEffect(() => {
    if (!seenData || scope.kind !== "repo") return;
    setDestinationDraft(null);
    refreshBackups();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seenData, scope.kind, scope.kind === "repo" ? scope.repoPath : "global", cfg?.backup.destination]);

  // A backup outlives this view: it is a job of the daemon, so `useBackupBusy` shows a run started elsewhere (another window,
  // an automatic trigger) the moment this view opens. When a run ends the list is read again.
  const wasRunning = useRef(false);
  useEffect(() => {
    if (wasRunning.current && !backupJobRunning && seenData) refreshBackups();
    wasRunning.current = backupJobRunning;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backupJobRunning]);

  const saveGlobal = (next: GlobalSettings, message = "Saved"): Promise<GlobalSettings | null> => {
    const notificationsChanged = next.notifications !== global?.notifications;
    const delta = globalSaveDelta(global, next);
    setGlobal(next);
    setCfg(globalAsConfig(next));
    setGlobalSavePending((count) => count + 1);
    const result = globalSaveQueue.current
      .catch(() => {})
      .then(async () => {
        try {
          // A queued control captured optimistic values from earlier writes. Replay only
          // its own delta on the last durable result so a rejected prompt cannot leak in.
          const saved = await ipc.writeGlobalSettings({ ...(confirmedGlobal.current ?? next), ...delta });
          confirmedGlobal.current = saved;
          setGlobal(saved);
          setCfg(globalAsConfig(saved));
          onGlobalSettingsChange?.(saved);
          report(message);
          if (notificationsChanged) onNotificationsChange(saved.notifications);
          return saved;
        } catch (e) {
          reportError(e, "Couldn't save settings");
          return null;
        } finally {
          setGlobalSavePending((count) => count - 1);
        }
      });
    globalSaveQueue.current = result.then(() => {});
    return result;
  };

  const changeScope = async (next: SettingsScope) => {
    if (scope.kind === "global" && next.kind === "global") return;
    if (scope.kind === "repo" && next.kind === "repo" && scope.repoPath === next.repoPath) return;
    if (customPromptIsDirty && !(await confirmDiscardSettingsDraft())) return;
    customPromptDraftRef.current = null;
    setCustomPromptDraft(null);
    setScope(next);
  };

  const editCustomPrompt = (value: string) => {
    customPromptDraftRef.current = value;
    setCustomPromptDraft(value);
  };

  const saveCustomPrompt = async () => {
    if (!global || !customPromptIsDirty || shownCustomPromptChars > CUSTOM_SYSTEM_PROMPT_MAX_CHARS || globalSavePending > 0) return;
    const previous = confirmedCustomPrompt ?? global.custom_system_prompt;
    const submitted = shownCustomPrompt;
    const saved = await saveGlobal({ ...global, custom_system_prompt: submitted }, "Custom system prompt saved");
    if (saved) {
      setConfirmedCustomPrompt(saved.custom_system_prompt);
      // The textarea stays editable during IPC. Only an unchanged submission can clear its
      // override; text typed after Save belongs to a newer dirty version.
      if (customPromptDraftRef.current === submitted || customPromptDraftRef.current === null) {
        customPromptDraftRef.current = null;
        setCustomPromptDraft(null);
      }
    } else {
      // Restore the optimistic field only when it still belongs to this failed request. The
      // separate confirmed baseline keeps either this or newer text dirty until a real save.
      setGlobal((current) => (current?.custom_system_prompt === submitted ? { ...current, custom_system_prompt: previous } : current));
    }
  };

  const saveRepoOverrides = (next: RepoOverrides, message = "Saved") => {
    if (scope.kind !== "repo" || !cfg) return;
    const repoPath = scope.repoPath;
    // A second write while the first is still settling cannot name the revision it will land on, so only a write from a settled view is checked.
    const expected = written.overlay.pending ? undefined : repoRead.settings?.revision;
    setOverrides(next);
    const shown = { cfg: withWritten(cfg, overrides, next), overrides: next };
    setCfg(shown.cfg);
    written.show(shown);
    writeRepoOverrides(repoPath, next, expected)
      .then((cursor) => {
        written.applied(cursor);
        report(message);
      })
      .catch((e) => {
        written.drop();
        if (e instanceof SettingsConflict) reportError("these settings were changed elsewhere; showing the newer values", "Not saved");
        else reportError(e, "Couldn't save repository overrides");
      });
  };

  const clearRepoField = (field: string) => {
    if (scope.kind !== "repo") return;
    // No layer: the value that applies again is the global tier's, which the daemon works out, so the row shows it when it arrives.
    clearRepoOverride(scope.repoPath, field, written.overlay.pending ? undefined : repoRead.settings?.revision)
      .then(() => report("Using the global value"))
      .catch((e) => reportError(e instanceof SettingsConflict ? "these settings were changed elsewhere; showing the newer values" : e, "Couldn't clear the override"));
  };

  // ---- Backup (issue #79) ----
  // Per-repository. All repositories shows the same empty placeholder as Storage;
  // controls write through saveRepoOverrides immediately.

  const refreshBackups = () => {
    if (scope.kind !== "repo") return;
    storageApi
      .listBackups(scope.repoPath)
      .then((items) => {
        setBackups(items);
        setBackupsErr("");
      })
      .catch((e) => {
        setBackups([]);
        setBackupsErr(String(e));
      });
  };

  const setBackupOverride = (patch: RepoBackupOverrides, message = "saved") => {
    saveRepoOverrides({ ...overrides, backup: { ...overrides.backup, ...patch } }, message);
  };

  const chooseBackupFolder = () => {
    if (scope.kind !== "repo") return;
    ipc
      .pickBackupDestinationDialog(scope.repoPath)
      .then((picked) => {
        if (!picked) return;
        setBackupOverride({ destination: picked }, "Backup destination set");
      })
      .catch((e) => reportError(e));
  };

  // The host checks the folder (outside `.alinery`, writable) and answers with the path it will use.
  const setHostBackupFolder = () => {
    if (scope.kind !== "repo" || !destinationDraft?.trim()) return;
    storageApi
      .checkBackupDestination(scope.repoPath, destinationDraft.trim())
      .then((checked) => {
        setBackupOverride({ destination: checked }, "Backup destination set");
        setDestinationDraft(null);
      })
      .catch((e) => reportError(e, "That folder can't hold backups"));
  };

  const clearBackupFolder = () => {
    // No destination means no feature: turn it off rather than leaving a dead toggle on.
    setBackupOverride({ destination: "", enabled: false }, "Backup destination cleared");
    setBackups([]);
    setBackupsErr("");
  };

  const runBackupNow = () => {
    if (scope.kind !== "repo" || backupBusy) return;
    setBackupWorking(true);
    storageApi
      .backupNow(scope.repoPath)
      .then((meta) => {
        report(`Backup created — ${meta.repo_name} @ ${new Date(meta.created_at * 1000).toLocaleString()}`);
        refreshBackups();
      })
      .catch((e) => reportError(e, "Backup failed"))
      .finally(() => setBackupWorking(false));
  };

  const restoreBackup = async (item: BackupListItem) => {
    if (scope.kind !== "repo" || backupBusy) return;
    // The daemon checks the archive is this repository's before anything is stopped: a wrong file costs no session.
    try {
      await storageApi.verifyBackup(scope.repoPath, item.path);
    } catch (e) {
      reportError(e, "Can't restore that backup");
      return;
    }
    const ok = await confirmDanger(
      "Restore this backup?",
      <ul className="confirm-list">
        <li>
          {isRemoteRepo(scope.repoPath)
            ? "Every running session of this repo on its host will be ended (its daemon is restarted)."
            : "Background processes for this repo will be stopped (daemon shut down)."}
        </li>
        <li className="confirm-loss">Current Alinery data (tasks, settings, artifacts, sessions) will be CLEARED and replaced.</li>
        <li>This does not merge. Worktrees, locks, and sockets are left alone.</li>
        <li>Make a backup of the current state first if you want to keep it.</li>
      </ul>,
      "Restore",
    );
    if (!ok) return;
    setBackupWorking(true);
    ipc
      .restoreBackup(scope.repoPath, item.path)
      .then(() => {
        report(`Restored ${item.id}`);
        loadScope(scope);
        refreshBackups();
      })
      .catch((e) => reportError(e, "Restore failed"))
      .finally(() => setBackupWorking(false));
  };

  const setGlobalNotif = (key: keyof GlobalSettings["notifications"], value: boolean) => {
    if (!global) return;
    saveGlobal({ ...global, notifications: { ...global.notifications, [key]: value } });
  };

  const setGlobalTelemetryEnabled = (value: boolean) => {
    if (!global) return;
    saveGlobal({ ...global, telemetry: { ...global.telemetry, enabled: value, prompted: true } });
  };

  const setGlobalUpdatesEnabled = (value: boolean) => {
    if (!global) return;
    if (!value) onClearUpdateOffer?.();
    saveGlobal({ ...global, updates: { ...global.updates, check_enabled: value } });
  };

  const setKeepAwake = (value: boolean) => {
    if (!global) return;
    saveGlobal({ ...global, power: { ...global.power, keep_awake: value } });
  };

  const setAutoReconnect = (value: boolean) => {
    if (!global) return;
    saveGlobal({ ...global, remote: { ...global.remote, auto_reconnect: value } });
  };

  const setShowCanvas = (value: boolean) => {
    if (!global) return;
    saveGlobal({ ...global, experiments: { ...global.experiments, show_canvas: value } }, value ? "Canvas shown" : "Canvas hidden");
  };

  const setChatCanvas = (value: boolean) => {
    if (!global) return;
    saveGlobal({ ...global, experiments: { ...global.experiments, chat_canvas: value } }, value ? "Thread canvas available" : "Thread canvas hidden");
  };

  const saveGrokKey = (value: string) => {
    if (!global || !isGlobal) return;
    saveGlobal({ ...global, experiments: { ...global.experiments, grok_api_key: value } }, value.trim() ? "Grok key saved" : "Grok key cleared");
  };

  const updateGlobalChoice = (key: ChoiceKey, patch: Partial<GlobalSettings[ChoiceKey]>) => {
    if (!global) return;
    saveGlobal({ ...global, [key]: { ...global[key], ...patch } });
  };

  const setRepoChoice = (key: ChoiceKey, patch: Partial<HarnessChoice>) => {
    if (!effective) return;
    const nextOverrides: RepoOverrides = { ...overrides, [key]: { ...overrides[key], ...patch } };
    setOverrides(nextOverrides);
    const nextProvenance = { ...effective.provenance[key] };
    for (const field of Object.keys(patch) as (keyof HarnessChoice)[]) {
      nextProvenance[field] = REPO_SOURCE;
    }
    setCfg({
      ...effective,
      [key]: { ...effective[key], ...patch },
      provenance: { ...effective.provenance, [key]: nextProvenance },
    });
  };

  const setRepoChoiceBool = (key: ChoiceKey, field: ChoiceBoolField, value: boolean) => {
    if (!effective) return;
    const nextOverrides: RepoOverrides = { ...overrides, [key]: { ...overrides[key], [field]: value } };
    setOverrides(nextOverrides);
    setCfg({
      ...effective,
      [key]: { ...effective[key], [field]: value },
      provenance: {
        ...effective.provenance,
        [key]: { ...effective.provenance[key], [field]: REPO_SOURCE },
      },
    });
    saveRepoOverrides(nextOverrides);
  };

  const saveAppearance = (next: AppearancePrefs) => {
    const normalized = applyAppearance(next);
    onAppearanceChange(normalized);
    ipc
      .writeAppearance(normalized)
      .then((appCfg) => {
        const applied = applyAppearance(appCfg.appearance);
        onAppearanceChange(applied);
        // No toast: theme, accent, scale, and text size all apply live, so the change
        // is its own confirmation. Only a failed write is worth interrupting for.
      })
      .catch((e) => reportError(e, "Couldn't save appearance"));
  };

  // Scale previews on every drag step but persists once, on release. Writing per step
  // also raced: six in-flight writes can resolve out of order and snap the slider back.
  const uiScale = scaleDraft ?? appearance.ui_scale;
  const previewScale = (next: number) => {
    setScaleDraft(next);
    onAppearanceChange(applyAppearance({ ...appearance, ui_scale: next }));
  };
  const commitScale = () => {
    if (scaleDraft === null) return;
    setScaleDraft(null);
    saveAppearance({ ...appearance, ui_scale: scaleDraft });
  };

  const copyStoragePath = (value: string) =>
    navigator.clipboard
      .writeText(value)
      .then(() => report("Path copied", "short"))
      .catch((e) => reportError(e, "Couldn't copy the path"));
  const revealStoragePath = (value: string) =>
    ipc
      .revealItemInDir(value)
      .then(() => report("Opened in Finder"))
      .catch((e) => reportError(e, "Couldn't open Finder"));

  // Irreversible: archived tasks, archived sessions and the worktrees of archived tasks.
  // Reload the numbers even on failure — a partial purge already changed the disk.
  const purgeArchived = async () => {
    if (scope.kind !== "repo" || !storage) return;
    const n = storage.archived_task_count;
    const m = storage.archived_session_count;
    const ok = await confirmDanger(
      "Delete archived storage?",
      <>
        <p>
          Permanently delete {n} archived task{n === 1 ? "" : "s"} and {m} archived session
          {m === 1 ? "" : "s"} — {formatMb(storage.archived_bytes)}. Worktrees for those tasks are removed too.
        </p>
        <p className="confirm-loss">This cannot be undone.</p>
      </>,
      "Delete",
    );
    if (!ok) return;
    setPurgeBusy(true);
    setPurgeErrors([]);
    try {
      const res = await storageApi.deleteAllArchivedStorage(scope.repoPath);
      setPurgeErrors(res.errors);
      if (res.errors.length) {
        toast.error(`Deleted ${res.deleted_tasks} task(s), ${res.deleted_sessions} session(s) — ${res.errors.length} failed (listed below)`);
      } else {
        report(`Deleted ${res.deleted_tasks} task(s), ${res.deleted_sessions} session(s), ${res.deleted_worktrees} worktree(s)`);
      }
    } catch (e) {
      reportError(e, "Delete failed");
    } finally {
      await loadStorage(scope.repoPath);
      setPurgeBusy(false);
    }
  };

  // DELIBERATE TEARDOWN ORIGIN (B1), one `stop_daemon` per repo in scope — the backend
  // restarts each daemon it stops. A repo whose daemon is unreachable or conflicted is
  // reported, never silently counted as stopped.
  const stopScopedSessions = async (repos: string[], label: string) => {
    setSessionsBusy(true);
    const problems: string[] = [];
    for (const repo of repos) {
      try {
        const lanes = takeovers[repo];
        if (lanes && !(await takeOverEveryOwner(repo, lanes))) problems.push(`${repoName(repo)}: takeover declined`);
        else if (!lanes) await ipc.stopDaemon(repo);
      } catch (e) {
        problems.push(`${repoName(repo)}: ${String(e)}`);
      }
    }
    setSessionsBusy(false);
    void readTakeovers();
    const stopped = repos.length - problems.length;
    if (problems.length === 0) {
      report(`Sessions stopped for ${label}; daemon${repos.length === 1 ? "" : "s"} restarted`);
    } else {
      toast.error(`${stopped === 0 ? "No sessions were stopped" : `Stopped ${stopped} of ${repos.length} repositories`}: ${problems.join("; ")}`);
    }
  };

  if (!global || !effective) return <LoadingState label="Loading settings…" state={ORB_STATE} />;

  const isGlobal = scope.kind === "global";
  const selectedScopeDetail = isGlobal ? "Default settings used by every repository unless that repository overrides them." : selectedRepo;
  const gridViews = normalizeGridViews(global.grid_views);
  const startupOptions = startupViewOptions(global);
  // Chat view settings belong to the experimental Chat tab: hidden with it.
  const groups = visibleGroups(canvasEnabled);
  // A search hides what does not match rather than unmounting it, so a half-typed field keeps its draft.
  const matches = matchSettings(groups, query);
  const hide = (anchor: SettingsSectionKey) => matches !== null && !matches.has(anchor);
  const shownGroups = groups.filter((group) => !hide(group.key));
  // Each group's status line: read from state the page already holds, never a fetch of its own.
  const connected = connections?.filter((c) => c.connected).length ?? 0;
  const mcpTone = (state: McpState) => (state === McpState.OK ? "ok" : state === McpState.ABSENT ? "off" : "warn");
  const readouts: Partial<Record<SettingsSectionKey, { text: string; tone?: "ok" | "warn" | "off" }>> = {
    appearance: { text: `${appearance.mode} · ${uiScale}×` },
    views: canvasEnabled ? { text: `${gridViews.length} grid view${gridViews.length === 1 ? "" : "s"}` } : undefined,
    agents: { text: effective.defaults.model || "Harness default model" },
    connections: connections ? { text: `${connected} of ${connections.length} linked`, tone: connected ? "ok" : "off" } : undefined,
    notifications: global.notifications.enabled ? { text: "On", tone: "ok" } : { text: "Off", tone: "off" },
    data: { text: isGlobal ? "Per repository" : selectedRepo },
    mcp: !mcpInstallReady(mcp)
      ? { text: "Binary missing", tone: "warn" }
      : machineMcp?.state
        ? { text: MCP_STATE[machineMcp.state], tone: mcpTone(machineMcp.state) }
        : { text: "Binary found" },
    system: displayedUpdate?.available ? { text: `${displayedUpdate.available.version} ready`, tone: "warn" } : { text: appVersion ? `v${appVersion}` : "Version unknown" },
  };
  // Shown in the rail only while something here needs the person, like the library's Signals.
  const needs: { anchor: SettingsSectionKey; label: string }[] = [
    ...(displayedUpdate?.available ? [{ anchor: "system.updates" as const, label: `Update to ${displayedUpdate.available.version}` }] : []),
    ...(connections ?? []).filter((c) => c.reconnect).map((c) => ({ anchor: "connections" as const, label: `Reconnect ${c.name}` })),
    ...(backupsErr ? [{ anchor: "data.backup" as const, label: "Backups unreadable" }] : []),
  ];
  const jumpToFirstHit = () => {
    const group = shownGroups[0];
    if (!group) return;
    // A group that matched by its own name lands on its top; one that matched through a part lands on that part.
    const firstPart = group.parts.find((p) => !hide(p.id));
    jumpTo(group.parts.every((p) => !hide(p.id)) || !firstPart ? group.key : firstPart.id);
  };

  const saveGridViews = (next: GridViewDefinition[], message: string) => {
    setGridViewDrafts({});
    setGridViewErrors({});
    saveGlobal({ ...global, grid_views: withGridViewSlots(next) }, message);
  };

  const gridViewNameError = (id: string, value: string) => {
    const name = value.trim();
    if (name.length === 0) return "Enter a name.";
    const duplicate = gridViews.some((view) => view.id !== id && (gridViewDrafts[view.id] ?? view.name).trim().toLowerCase() === name.toLowerCase());
    return duplicate ? "Names must be unique." : "";
  };

  const commitGridViewName = (view: GridViewDefinition) => {
    const value = gridViewDrafts[view.id] ?? view.name;
    const error = gridViewNameError(view.id, value);
    setGridViewErrors((current) => ({ ...current, [view.id]: error }));
    if (error) return;
    const name = value.trim();
    setGridViewDrafts((current) => {
      const next = { ...current };
      delete next[view.id];
      return next;
    });
    if (name === view.name) return;
    saveGridViews(
      gridViews.map((candidate) => (candidate.id === view.id ? { ...candidate, name } : candidate)),
      `Renamed Grid view to ${name}`,
    );
  };

  const gridViewsIncludingDrafts = (): GridViewDefinition[] | null => {
    const errors: Record<string, string> = {};
    const prepared = gridViews.map((view) => {
      const value = gridViewDrafts[view.id] ?? view.name;
      const error = gridViewNameError(view.id, value);
      if (error) errors[view.id] = error;
      return { ...view, name: error ? view.name : value.trim() };
    });
    if (Object.keys(errors).length > 0) {
      setGridViewErrors(errors);
      return null;
    }
    return prepared;
  };

  const addGridView = () => {
    const prepared = gridViewsIncludingDrafts();
    if (prepared === null || prepared.length >= MAX_GRID_VIEWS) return;
    const id = createGridViewId();
    const name = nextGridViewName(prepared);
    setFocusGridViewId(id);
    saveGridViews([...prepared, { id, name, slot: prepared.length + 1 }], `${name} added`);
  };

  const moveGridView = (index: number, direction: -1 | 1) => {
    const prepared = gridViewsIncludingDrafts();
    if (prepared === null) return;
    const target = index + direction;
    if (target < 0 || target >= prepared.length) return;
    const next = [...prepared];
    [next[index], next[target]] = [next[target], next[index]];
    saveGridViews(next, `${next[target].name} moved to shortcut ${gridViewShortcut(target)}`);
  };

  const deleteGridView = async (view: GridViewDefinition) => {
    const prepared = gridViewsIncludingDrafts();
    if (prepared === null || prepared.length <= 1) return;
    const preparedView = prepared.find((candidate) => candidate.id === view.id) ?? view;
    const confirmed = await confirmDanger(
      `Delete ${preparedView.name}?`,
      <p>This removes the view from navigation. Its Grid presentation and ordering settings will no longer be used.</p>,
      "Delete view",
    );
    if (confirmed === false) return;
    saveGridViews(
      prepared.filter((candidate) => candidate.id !== view.id),
      `${preparedView.name} deleted`,
    );
  };

  // An override marks its row (Settings.css draws the accent edge from `.override`); the reset sits beside the tag, not inside it.
  const sourceBadge = (source: SettingSource, field?: string) => (
    <span className={`settings-source${source === "repository" ? " override" : ""}`}>
      <span className="settings-source-tag">{source === "repository" ? "Repository override" : "Global"}</span>
      {scope.kind === "repo" && source === "repository" && field && (
        <button className="settings-link" type="button" onClick={() => clearRepoField(field)}>
          Use global value
        </button>
      )}
    </span>
  );

  const renderCustomSystemPrompt = () => (
    <div className="settings-custom-prompt">
      <p id="custom-system-prompt-explanation" className="settings-global-note">
        Prepended to chat and playbook agents and sent to model providers on local repositories and configured connected SSH hosts. Takes effect on the next turn. Do not enter
        secrets. Clear the text and Save to disable it for future turns; clearing does not erase past session records. Closing the window or quitting the app discards an unsaved
        custom prompt draft.
      </p>
      {!isGlobal && <p className="settings-global-note">This value is global and Save applies to every repository.</p>}
      <div className="settings-custom-prompt-label">
        <label htmlFor="custom-system-prompt-input">Custom system prompt</label>
        <span className="settings-custom-prompt-count">{shownCustomPromptChars} / 20000</span>
      </div>
      <textarea
        id="custom-system-prompt-input"
        aria-describedby="custom-system-prompt-explanation custom-system-prompt-count"
        aria-invalid={shownCustomPromptChars > CUSTOM_SYSTEM_PROMPT_MAX_CHARS}
        className={`settings-custom-prompt-editor${shownCustomPromptChars > CUSTOM_SYSTEM_PROMPT_MAX_CHARS ? " settings-over" : ""}`}
        rows={10}
        spellCheck={false}
        value={shownCustomPrompt}
        onChange={(event) => editCustomPrompt(event.target.value)}
      />
      <span id="custom-system-prompt-count" className="sr-only">
        {shownCustomPromptChars} of 20,000 characters
      </span>
      {shownCustomPromptChars > CUSTOM_SYSTEM_PROMPT_MAX_CHARS && <p role="alert">The custom system prompt must be no more than 20,000 characters.</p>}
      {remoteSyncFailures.length > 0 && (
        <InlineStatus tone="warning">
          <p>
            Couldn’t update {remoteSyncFailures.length} configured SSH {remoteSyncFailures.length === 1 ? "host" : "hosts"}:{" "}
            {remoteSyncFailures.map((failure) => remoteHostLabels[failure.host_id] || failure.host_id).join(", ")}. Local settings were saved.
          </p>
          <p>These hosts will update when reconnected.</p>
        </InlineStatus>
      )}
      <div className="settings-inline">
        <button
          type="button"
          className="btn small"
          disabled={!customPromptIsDirty || shownCustomPromptChars > CUSTOM_SYSTEM_PROMPT_MAX_CHARS || globalSavePending > 0}
          onClick={() => void saveCustomPrompt()}
        >
          Save
        </button>
      </div>
    </div>
  );

  const globalOnly = (label: string) => (
    <p className="settings-global-note">
      {label} are global-only.{" "}
      <button type="button" className="settings-link" onClick={() => void changeScope({ kind: "global" })}>
        Edit in All repositories
      </button>
    </p>
  );

  const check = (key: keyof GlobalSettings["notifications"], label: string, hint: string) => (
    <Checkbox
      checked={global.notifications[key]}
      disabled={!isGlobal}
      onChange={(v) => setGlobalNotif(key, v)}
      label={
        <>
          {label} <span className="dsc">— {hint}</span>
        </>
      }
    />
  );

  const telemetryCheck = (label: string, hint: string) => (
    <Checkbox
      checked={global.telemetry.enabled}
      disabled={!isGlobal}
      onChange={(v) => setGlobalTelemetryEnabled(v)}
      label={
        <>
          {label} <span className="dsc">— {hint}</span>
        </>
      }
    />
  );

  const updatesCheck = (label: string) => <Checkbox checked={global.updates.check_enabled} disabled={!isGlobal} onChange={(v) => setGlobalUpdatesEnabled(v)} label={label} />;

  // A remote repo's paths are on its host, so there is nothing to reveal here; they can still be copied.
  const storageRow = (label: string, value: string) => (
    <div key={label} className="storage-path-row">
      <div className="storage-path-head">
        <h4>{label}</h4>
        <div className="storage-actions">
          {!isRemoteRepo(selectedRepo) && (
            <button
              className="btn ghost small icon"
              type="button"
              title={`Reveal ${label} in Finder`}
              aria-label={`Reveal ${label} in Finder`}
              onClick={() => revealStoragePath(value)}
            >
              <ExternalLink size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          )}
          <button className="btn ghost small icon" type="button" title={`Copy ${label} path`} aria-label={`Copy ${label} path`} onClick={() => copyStoragePath(value)}>
            <Copy size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>
      </div>
      <pre>{value}</pre>
    </div>
  );

  const retryConnections = () => setConnectionsReload((n) => n + 1);

  const connect = (provider: ConnectionStatus["provider"]) => {
    setConnecting(provider);
    const request = provider === "github" ? ipc.connectGithub() : ipc.connectLinear();
    request
      .then((updated) => {
        setConnections((current) => current?.map((item) => (item.provider === provider ? updated : item)) ?? [updated]);
        report(`${updated.name} connected`);
      })
      .catch((e) => reportError(e, `Couldn't connect ${provider === "github" ? "GitHub" : "Linear"}`))
      .finally(() => setConnecting(""));
  };

  const disconnect = async (connection: ConnectionStatus) => {
    const ok = await confirmDanger(
      `Remove ${connection.name} connection?`,
      // Every Alinery build shares one Keychain item, so this reaches the other ones too. Said here
      // because the row cannot show it: status is per-build, the credential is not.
      "Alinery deletes its Linear tokens from the macOS Keychain. This affects every Alinery build on this Mac, and browser imports stop working until you connect again.",
      "Remove",
    );
    if (!ok) return;
    setConnecting(connection.provider);
    ipc
      .disconnectLinear()
      .then((updated) => {
        setConnections((current) => current?.map((item) => (item.provider === connection.provider ? updated : item)) ?? [updated]);
        report(`${updated.name} connection removed`);
      })
      .catch((e) => reportError(e, `Couldn't remove the ${connection.name} connection`))
      .finally(() => setConnecting(""));
  };

  const connectionsSection = () => (
    <section className="connections" aria-label="Provider connections">
      <div className="connections-head" aria-hidden="true">
        <span>Connector</span>
        <span>Type</span>
        <span>Status</span>
      </div>
      {connectionsError ? (
        <InlineStatus
          tone="error"
          detail={connectionsError}
          action={
            <button className="btn ghost" type="button" onClick={retryConnections}>
              Retry
            </button>
          }
        >
          Couldn't load connections
        </InlineStatus>
      ) : connections === null ? (
        <LoadingState label="Loading connections…" state="connecting" />
      ) : (
        <ul className="connections-list">
          {connections.map((connection) => (
            <li className="connection-row" key={connection.provider}>
              <div className="connection-name">
                <span className={`connection-icon ${connection.provider}`} aria-hidden="true">
                  <span className="connection-logo" />
                </span>
                <span>
                  <strong>{connection.name}</strong>
                  {connection.account && <small>{connection.account}</small>}
                </span>
              </div>
              <span className="connection-kind">{connection.kind}</span>
              <div className="connection-status">
                {connection.connected ? (
                  <>
                    <span className="connection-ok" title={connection.detail}>
                      <Check size={16} strokeWidth={2} aria-hidden="true" /> <span>Connected</span>
                    </span>
                    {/* Every connected row carries the same two actions. Reconnect is no longer gated on
                        the backend flagging trouble: a credential can be unusable while the status path
                        still reads Connected, and that row needs a way out too. */}
                    <ConnectionMenu
                      label={connection.name}
                      busy={!!connecting}
                      onReconnect={() => connect(connection.provider)}
                      onRemove={connection.removable ? () => disconnect(connection) : undefined}
                    />
                  </>
                ) : !connection.available ? (
                  <>
                    <span className="connection-unavailable" title={connection.detail}>
                      <AlertCircle size={16} strokeWidth={2} aria-hidden="true" /> <span>{connection.detail}</span>
                    </span>
                    {/* Only the GitHub row's unavailable state is transient (git missing or the credential
                        helper timing out); Linear's is fixed by the platform. */}
                    {connection.provider === "github" && (
                      <button className="btn small" type="button" disabled={!!connecting} aria-label={`Retry ${connection.name}`} onClick={retryConnections}>
                        Retry
                      </button>
                    )}
                  </>
                ) : (
                  <button
                    className="btn small"
                    type="button"
                    disabled={!!connecting}
                    title={connection.detail}
                    aria-label={`${connection.reconnect ? "Reconnect" : "Connect"} ${connection.name}`}
                    onClick={() => connect(connection.provider)}
                  >
                    {connecting === connection.provider ? "Connecting…" : connection.reconnect ? "Reconnect" : "Connect"}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      <RemoteHostsSettings />
      <p className="dim connections-note">
        Connections are shared across all repositories. GitHub uses the <span className="mono">gh</span> CLI store; only Linear OAuth tokens go in the macOS Keychain.
      </p>
    </section>
  );

  const renderSpecs = () => (
    <>
      <p className="hint">
        Standing rules every playbook step is held to, read from <code>specs/</code> at the repository root as committed.
      </p>
      {isGlobal || !selectedRepo ? <p className="hint">Pick a repository in the scope bar to edit its requirements.</p> : <SettingsSpecs repo={selectedRepo} />}
    </>
  );

  const renderPlaybooks = () => {
    const configured = (isGlobal ? global : effective).defaults.playbook;
    const candidates = playbookCatalog?.candidates ?? [];
    const selected = candidates.find((candidate) => samePlaybookRef(candidate.source.reference, configured));
    const unavailable = playbookCatalog && (!selected || selected.diagnostics.length > 0);
    return (
      <>
        <div className="field settings-select-field default-playbook-field">
          <label htmlFor="default-playbook">Default playbook</label>
          {!isGlobal && sourceBadge(effective.provenance.defaults.playbook, "defaults.playbook")}
          <div className="field-select">
            <select
              id="default-playbook"
              value={playbookRefKey(configured)}
              disabled={!playbookCatalog}
              aria-describedby="default-playbook-hint"
              onChange={(event) => {
                const candidate = candidates.find((item) => playbookRefKey(item.source.reference) === event.target.value);
                if (!candidate || candidate.diagnostics.length) return;
                const playbook = candidate.source.reference;
                if (isGlobal) updateGlobalChoice("defaults", { playbook });
                else saveRepoOverrides({ ...overrides, defaults: { ...overrides.defaults, playbook } });
              }}
            >
              {!selected && (
                <option value={playbookRefKey(configured)} disabled>
                  {playbookRefKey(configured)} — unavailable
                </option>
              )}
              {candidates.map((candidate) => (
                <option key={playbookRefKey(candidate.source.reference)} value={playbookRefKey(candidate.source.reference)} disabled={candidate.diagnostics.length > 0}>
                  {candidate.title || candidate.source.reference.key} — {playbookRefKey(candidate.source.reference)}
                  {candidate.diagnostics.length ? " — invalid" : ""}
                </option>
              ))}
            </select>
            <ChevronDown size={16} strokeWidth={1.5} aria-hidden="true" />
          </div>
          <p id="default-playbook-hint" className="dsc">
            Star playbooks in Playbooks to move them to the top. The first starred playbook opens for new tasks; this default is used when none are starred.
          </p>
          {unavailable && (
            <InlineStatus tone="warning">The configured default is unavailable. Choose a valid scoped playbook explicitly; no replacement is selected automatically.</InlineStatus>
          )}
        </div>
        {playbookError && (
          <InlineStatus tone="error" detail={playbookError}>
            Could not load playbooks.
          </InlineStatus>
        )}
        {playbookCatalog?.diagnostics.map((diagnostic) => (
          <InlineStatus key={`${diagnostic.code}:${diagnostic.field}:${diagnostic.line}:${diagnostic.message}`} tone="warning">
            {diagnostic.message}
          </InlineStatus>
        ))}
        {!playbookCatalog && !playbookError && <LoadingState label="Loading playbooks…" state={ORB_STATE} />}
        {selected?.diagnostics.map((diagnostic) => (
          <InlineStatus key={`${diagnostic.code}:${diagnostic.field}:${diagnostic.line}:${diagnostic.message}`} tone="error">
            {diagnostic.message}
          </InlineStatus>
        ))}
      </>
    );
  };

  const choiceSection = (key: ChoiceKey, title: string) => {
    const value = isGlobal ? global[key] : effective[key];
    const provenance = effective.provenance[key];
    const repoPath = scope.kind === "repo" ? scope.repoPath : selectedRepo;
    return (
      <>
        <div className="field">
          <label>
            {title} model · optional override
            {!isGlobal && sourceBadge(provenance.model, `${key}.model`)}
          </label>
          <ModelInput
            harness="vinculum"
            repoPath={repoPath || undefined}
            value={vinculumDefaultModel(value)}
            onChange={(v) => {
              if (isGlobal) setGlobal({ ...global, [key]: { ...global[key], harness: "vinculum", model: v } });
              else setRepoChoice(key, { harness: "vinculum", model: v });
            }}
            onCommit={(v) => {
              if (isGlobal) updateGlobalChoice(key, { harness: "vinculum", model: v });
              else saveRepoOverrides({ ...overrides, [key]: { ...overrides[key], harness: "vinculum", model: v } });
            }}
            onOpenPicker={() => setPickModelFor(key)}
          />
          {pickModelFor === key && (
            <ProviderSetupDialog
              mode="manual"
              initialTab="models"
              // A repository override is that repository's models; the global default has no machine of its own.
              repo={isGlobal ? undefined : key}
              onPick={(v) => {
                if (isGlobal) {
                  setGlobal({ ...global, [key]: { ...global[key], harness: "vinculum", model: v } });
                  updateGlobalChoice(key, { harness: "vinculum", model: v });
                } else {
                  setRepoChoice(key, { harness: "vinculum", model: v });
                  saveRepoOverrides({ ...overrides, [key]: { ...overrides[key], harness: "vinculum", model: v } });
                }
              }}
              onClose={() => setPickModelFor(null)}
            />
          )}
          {!isGlobal && <div className="hint">Blank can be a repository override; use the button above to inherit.</div>}
        </div>
        <div className="settings-subgroup">
          <h4>Session preferences</h4>
          <div className="field">
            <label htmlFor={`${key}-thinking`}>
              {title} thinking level
              {!isGlobal && sourceBadge(provenance.thinking, `${key}.thinking`)}
            </label>
            <select
              id={`${key}-thinking`}
              className="field-input"
              value={effectiveThinking(value.thinking)}
              onChange={(event) => {
                const thinking = event.target.value;
                if (isGlobal) updateGlobalChoice(key, { thinking });
                else {
                  setRepoChoice(key, { thinking });
                  saveRepoOverrides({ ...overrides, [key]: { ...overrides[key], thinking } });
                }
              }}
            >
              {THINKING_LEVELS.map((level) => (
                <option key={level} value={level}>
                  {level}
                </option>
              ))}
            </select>
            <div className="hint">New sessions start at this level; resumed sessions keep theirs.</div>
          </div>
          <Checkbox
            checked={value.draft_autosave}
            onChange={(v) => {
              if (isGlobal) updateGlobalChoice(key, { draft_autosave: v });
              else setRepoChoiceBool(key, "draft_autosave", v);
            }}
            label={
              <div>
                <div>
                  Autosave drafts
                  {!isGlobal && sourceBadge(provenance.draft_autosave, `${key}.draft_autosave`)}
                </div>
                <div className="hint">Save Create Task fields as draft tasks while typing (default on)</div>
              </div>
            }
          />
          {!isGlobal && globalOnly("Auto-compaction")}
          <Checkbox
            checked={appearance.chat_auto_compaction !== false}
            disabled={!isGlobal}
            onChange={(enabled) => {
              if (isGlobal) saveAppearance({ ...appearance, chat_auto_compaction: enabled });
            }}
            label={
              <>
                Auto-compaction <span className="dsc">— ask Vinculum to compact context when the session fills up</span>
              </>
            }
          />
          {appearance.chat_auto_compaction !== false && (
            <div className="field">
              <label id="chat-compaction-basis-label">Compact when context reaches</label>
              <div className="theme-cards" role="group" aria-labelledby="chat-compaction-basis-label">
                {(["percent", "tokens"] as const satisfies readonly ChatCompactionBasis[]).map((basis) => {
                  const active = normalizeCompactionBasis(appearance.chat_compaction_basis) === basis;
                  return (
                    <button
                      key={basis}
                      type="button"
                      className={`theme-card ${active ? "active" : ""}`}
                      disabled={!isGlobal}
                      aria-pressed={active}
                      onClick={() => {
                        if (isGlobal) saveAppearance({ ...appearance, chat_compaction_basis: basis });
                      }}
                    >
                      <span>{basis === "percent" ? "Percent" : "Tokens"}</span>
                    </button>
                  );
                })}
              </div>
              {normalizeCompactionBasis(appearance.chat_compaction_basis) === "tokens" ? (
                <>
                  <NumberField
                    min={COMPACTION_TOKENS_MIN}
                    max={COMPACTION_TOKENS_MAX}
                    disabled={!isGlobal}
                    label="Compaction token count"
                    value={normalizeCompactionTokens(appearance.chat_compaction_tokens)}
                    style={{ maxWidth: 180, marginTop: 8 }}
                    onChange={(next) => {
                      if (isGlobal) saveAppearance({ ...appearance, chat_compaction_tokens: normalizeCompactionTokens(next) });
                    }}
                  />
                  <span className="dsc">Token count is a maximum. If it is higher than the selected model's context window, that model's maximum is used.</span>
                </>
              ) : (
                <>
                  <NumberField
                    min={COMPACTION_PERCENT_MIN}
                    max={COMPACTION_PERCENT_MAX}
                    disabled={!isGlobal}
                    label="Compaction percent of context"
                    value={normalizeCompactionPercent(appearance.chat_compaction_percent)}
                    style={{ maxWidth: 120, marginTop: 8 }}
                    onChange={(next) => {
                      if (isGlobal) saveAppearance({ ...appearance, chat_compaction_percent: normalizeCompactionPercent(next) });
                    }}
                  />
                  <span className="dsc">Percent of the selected model's context window.</span>
                </>
              )}
            </div>
          )}
        </div>
      </>
    );
  };

  /* One size row: name, a sample rendered at the size being set, and a ± stepper. */
  const sizeRow = (row: {
    id: string;
    name: string;
    noun: string;
    sample: ReactNode;
    value: number;
    min: number;
    max: number;
    step?: number;
    onChange: (next: number) => void;
  }) => (
    <div className="sizing-row">
      <div className="sizing-copy">
        <span className="sizing-name" id={`${row.id}-label`}>
          {row.name}
        </span>
        <span className="sizing-sample" aria-hidden="true">
          {row.sample}
        </span>
      </div>
      <div className="stepper" role="group" aria-labelledby={`${row.id}-label`}>
        <button
          className="stepper-btn"
          type="button"
          title={`Decrease ${row.noun}`}
          aria-label={`Decrease ${row.noun}`}
          disabled={!isGlobal || row.value <= row.min}
          onClick={() => row.onChange(Math.max(row.min, row.value - (row.step ?? 1)))}
        >
          <Minus size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
        <span className="stepper-value" aria-live="polite">
          {row.value}px
        </span>
        <button
          className="stepper-btn"
          type="button"
          title={`Increase ${row.noun}`}
          aria-label={`Increase ${row.noun}`}
          disabled={!isGlobal || row.value >= row.max}
          onClick={() => row.onChange(Math.min(row.max, row.value + (row.step ?? 1)))}
        >
          <Plus size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </div>
    </div>
  );

  /** The journal / density / text settings shared by the Sessions view and the Chat view. `view` is that view's own values. */
  // Two tabs render this form with separate values, so `where` and `title` (derived from `ava`) say which surface it edits.
  const renderChatViewSettings = (
    view: ChatViewPrefs,
    saveView: (next: ChatViewPrefs) => void,
    ava: boolean,
    where = ava ? "the Chat view" : "session chats",
    title = ava ? "Chat view" : "Session chat",
  ) => (
    <>
      <div className="settings-subsection">
        <h4>Journal</h4>
        <p>Which journal rows appear in {where}.</p>
        <Checkbox
          checked={view.chat_show_thinking === true}
          disabled={!isGlobal}
          onChange={(enabled) => {
            if (isGlobal) {
              saveView({
                ...view,
                chat_show_thinking: enabled,
                chat_expand_thinking: enabled ? view.chat_expand_thinking === true : false,
              });
            }
          }}
          label={
            <>
              Show thinking <span className="dsc">— agent reasoning rails in the journal</span>
            </>
          }
        />
        <Checkbox
          checked={view.chat_expand_thinking === true}
          disabled={!isGlobal || view.chat_show_thinking !== true}
          onChange={(enabled) => {
            if (isGlobal) saveView({ ...view, chat_expand_thinking: enabled });
          }}
          label={
            <>
              Expand thinking by default <span className="dsc">— live streaming still opens automatically</span>
            </>
          }
        />
        <Checkbox
          checked={view.chat_show_tools === true}
          disabled={!isGlobal}
          onChange={(enabled) => {
            if (isGlobal) {
              saveView({
                ...view,
                chat_show_tools: enabled,
                chat_expand_tools: enabled ? view.chat_expand_tools === true : false,
              });
            }
          }}
          label={
            <>
              Show tool use <span className="dsc">— tool call and result rails</span>
            </>
          }
        />
        <Checkbox
          checked={view.chat_expand_tools === true}
          disabled={!isGlobal || view.chat_show_tools !== true}
          onChange={(enabled) => {
            if (isGlobal) saveView({ ...view, chat_expand_tools: enabled });
          }}
          label={
            <>
              Expand tools by default <span className="dsc">— in-flight tool calls still open automatically</span>
            </>
          }
        />
        <Checkbox
          checked={view.chat_show_harness !== false}
          disabled={!isGlobal}
          onChange={(enabled) => {
            if (isGlobal) saveView({ ...view, chat_show_harness: enabled });
          }}
          label={
            <>
              Show harness events <span className="dsc">— model changes, compact, and similar notices</span>
            </>
          }
        />
        <Checkbox
          checked={view.chat_show_turn_markers === true}
          disabled={!isGlobal}
          onChange={(enabled) => {
            if (isGlobal) saveView({ ...view, chat_show_turn_markers: enabled });
          }}
          label={
            <>
              Show turn markers <span className="dsc">— turn start and end dividers</span>
            </>
          }
        />
        <Checkbox
          checked={view.chat_show_subagent_rows === true}
          disabled={!isGlobal}
          onChange={(enabled) => {
            if (isGlobal) saveView({ ...view, chat_show_subagent_rows: enabled });
          }}
          label={
            <>
              Show subagent rows <span className="dsc">— subagent status and messages in the journal</span>
            </>
          }
        />
        <Checkbox
          checked={view.chat_show_subagent_drawer !== false}
          disabled={!isGlobal}
          onChange={(enabled) => {
            if (isGlobal) saveView({ ...view, chat_show_subagent_drawer: enabled });
          }}
          label={
            <>
              Show subagent drawer <span className="dsc">— live subagent strip above the journal</span>
            </>
          }
        />
        <Checkbox
          checked={view.chat_show_date === true}
          disabled={!isGlobal}
          onChange={(enabled) => {
            if (isGlobal) saveView({ ...view, chat_show_date: enabled });
          }}
          label={
            <>
              Show date <span className="dsc">— calendar day on journal stamps (e.g. Sep 5)</span>
            </>
          }
        />
        <Checkbox
          checked={view.chat_show_time === true}
          disabled={!isGlobal}
          onChange={(enabled) => {
            if (isGlobal) saveView({ ...view, chat_show_time: enabled });
          }}
          label={
            <>
              Show time <span className="dsc">— clock on journal stamps (e.g. 12:11)</span>
            </>
          }
        />
        <Checkbox
          checked={view.chat_show_actor_labels !== false}
          disabled={!isGlobal}
          onChange={(enabled) => {
            if (isGlobal) saveView({ ...view, chat_show_actor_labels: enabled });
          }}
          label={
            <>
              Show You / Agent labels <span className="dsc">— name and kind icon above message bubbles</span>
            </>
          }
        />
        <Checkbox
          checked={view.chat_show_agent_bubbles !== false}
          disabled={!isGlobal}
          onChange={(enabled) => {
            if (isGlobal) saveView({ ...view, chat_show_agent_bubbles: enabled });
          }}
          label={
            <>
              Show agent reply bubbles <span className="dsc">— filled bubble around agent text replies only</span>
            </>
          }
        />
        <Checkbox
          checked={view.chat_show_block_copy_buttons !== false}
          disabled={!isGlobal}
          onChange={(enabled) => {
            if (isGlobal) saveView({ ...view, chat_show_block_copy_buttons: enabled });
          }}
          label={
            <>
              Show block copy buttons <span className="dsc">— copy individual code blocks and quotes independently of per-message copy icons</span>
            </>
          }
        />
        <Checkbox
          checked={view.chat_show_copy_buttons !== false}
          disabled={!isGlobal}
          onChange={(enabled) => {
            if (isGlobal) saveView({ ...view, chat_show_copy_buttons: enabled });
          }}
          label={
            <>
              Show copy buttons <span className="dsc">— per-message copy icon inside chat bubbles</span>
            </>
          }
        />
      </div>
      <div className="settings-subsection">
        <h4>Density</h4>
        <p>Density, sizing and behavior of {where}.</p>
        <Checkbox
          checked={view.chat_auto_collapse_thinking !== false}
          disabled={!isGlobal}
          onChange={(enabled) => {
            if (isGlobal) saveView({ ...view, chat_auto_collapse_thinking: enabled });
          }}
          label={
            <>
              Auto-collapse thinking <span className="dsc">— close rails when streaming ends; expand-by-default wins if both are on</span>
            </>
          }
        />
        <Checkbox
          checked={view.chat_auto_scroll !== false}
          disabled={!isGlobal}
          onChange={(enabled) => {
            if (isGlobal) saveView({ ...view, chat_auto_scroll: enabled });
          }}
          label={
            <>
              Auto-scroll <span className="dsc">— stick to the bottom while following new journal rows</span>
            </>
          }
        />
        <div className="field">
          <label id="chat-rail-density-label">Rail density</label>
          <div className="theme-cards" role="group" aria-labelledby="chat-rail-density-label">
            {(["dense", "normal", "comfortable"] as const satisfies readonly ChatRailDensity[]).map((density) => {
              const active = normalizeChatRailDensity(view.chat_rail_density) === density;
              const label = density === "dense" ? "Dense" : density === "normal" ? "Normal" : "Comfortable";
              return (
                <button
                  key={density}
                  type="button"
                  className={`theme-card ${active ? "active" : ""}`}
                  disabled={!isGlobal}
                  aria-pressed={active}
                  onClick={() => {
                    if (isGlobal) saveView({ ...view, chat_rail_density: density });
                  }}
                >
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
          <span className="dsc">Journal and rail spacing. Dense matches the previous compact look.</span>
        </div>
        <div className="field">
          <label id="chat-max-width-label">{title} column width</label>
          <div className="theme-cards" role="group" aria-labelledby="chat-max-width-label">
            {(["600", "900", "1200", "none"] as const satisfies readonly ChatMaxWidth[]).map((width) => {
              const active = normalizeChatMaxWidth(view.chat_max_width) === width;
              return (
                <button
                  key={width}
                  type="button"
                  className={`theme-card ${active ? "active" : ""}`}
                  disabled={!isGlobal}
                  aria-pressed={active}
                  onClick={() => {
                    if (isGlobal) saveView({ ...view, chat_max_width: width });
                  }}
                >
                  <span>{width === "none" ? "None" : `${width}px`}</span>
                </button>
              );
            })}
          </div>
          <span className="dsc">{ava ? "Limits the width of the message thread, composer and notices." : "Limits journal thread width; meta and composer stay full width."}</span>
        </div>
        {sizeRow({
          id: "chat-font-size",
          name: `${title} text`,
          noun: `${title.toLowerCase()} font size`,
          sample: <span style={{ fontSize: `${normalizeChatFontSize(view.chat_font_size ?? CHAT_FONT_DEFAULT)}px` }}>Replies and expanded rail bodies</span>,
          value: normalizeChatFontSize(view.chat_font_size ?? CHAT_FONT_DEFAULT),
          min: CHAT_FONT_MIN,
          max: CHAT_FONT_MAX,
          onChange: (chat_font_size) => {
            if (isGlobal) saveView({ ...view, chat_font_size });
          },
        })}
        {sizeRow({
          id: "chat-rail-font-size",
          name: "Rail text",
          noun: "rail font size",
          sample: <span style={{ fontSize: `${normalizeChatRailFontSize(view.chat_rail_font_size ?? CHAT_RAIL_FONT_DEFAULT)}px` }}>Thinking and tool labels</span>,
          value: normalizeChatRailFontSize(view.chat_rail_font_size ?? CHAT_RAIL_FONT_DEFAULT),
          min: CHAT_FONT_MIN,
          max: CHAT_FONT_MAX,
          onChange: (chat_rail_font_size) => {
            if (isGlobal) saveView({ ...view, chat_rail_font_size });
          },
        })}
        <Checkbox
          checked={view.chat_show_meta !== false}
          disabled={!isGlobal}
          onChange={(enabled) => {
            if (isGlobal) saveView({ ...view, chat_show_meta: enabled });
          }}
          label={
            <>
              Show meta strip{" "}
              <span className="dsc">{ava ? "— repo · branch · thinking · status line under the thread title" : "— model · thinking · event count · context above the chat"}</span>
            </>
          }
        />
        <Checkbox
          checked={view.chat_show_composer_hints !== false}
          disabled={!isGlobal}
          onChange={(enabled) => {
            if (isGlobal) saveView({ ...view, chat_show_composer_hints: enabled });
          }}
          label={
            <>
              Show composer key hints <span className="dsc">— Enter / Shift+Enter row; char count stays</span>
            </>
          }
        />
      </div>
    </>
  );

  const renderHarness = () => {
    return (
      <>
        <section className="settings-part harness-settings-section" data-anchor="agents.defaults" hidden={hide("agents.defaults")} aria-labelledby="session-defaults-title">
          <h3 id="session-defaults-title">Session defaults</h3>
          <p className="hint">
            Choose the model for new sessions{isGlobal ? " across your repositories" : ` in ${repoName(selectedRepo)}`}. A step’s model wins, then the playbook’s default, then this
            one; an empty model uses the harness default.
          </p>
          {choiceSection("defaults", "Default")}
        </section>
        <section className="settings-part vinculum-settings" data-anchor="agents.providers" hidden={hide("agents.providers")} aria-labelledby="providers-settings-title">
          <div className="vinculum-settings-heading">
            <h3 id="providers-settings-title">Providers</h3>
            <p className="hint">Sign in to model providers for this installation.</p>
          </div>
          <button type="button" className="btn ghost small" onClick={() => setProvidersOpen(true)}>
            Providers &amp; accounts
          </button>
          {providersOpen && <ProviderSetupDialog mode="manual" onClose={() => setProvidersOpen(false)} />}
          <div className="settings-subgroup harness-customizations">
            <h4>Customizations</h4>
            <VinculumCustomizations />
          </div>
        </section>
      </>
    );
  };

  const renderSessionService = () => {
    // Acts on the SETTINGS scope — the repo picked in the scope bar, or every open
    // repository under "All repositories". Live counts come from a per-repo probe.
    const targets = sessionTargets.map((repo) => ({ repo, live: liveByRepo[repo] ?? 0 }));
    const live = targets.reduce((sum, target) => sum + target.live, 0);
    const plural = (n: number) => (n === 1 ? "" : "s");
    const scopeName = isGlobal ? (targets.length ? `all ${targets.length} open repositor${targets.length === 1 ? "y" : "ies"}` : "") : repoName(selectedRepo);
    const hitsActiveRepo = targets.some((target) => target.repo === activeRepo);
    const takeoverCount = targets.filter((target) => takeovers[target.repo]).length;
    return (
      <div className="harness-session-service">
        <div className="dim" style={{ fontSize: "calc(12px * var(--ui-scale))", marginBottom: 10 }}>
          Sessions run in a background daemon that survives app quit. Stopping them affects <strong>{scopeName || "the selected repository"}</strong>
          {isGlobal ? "" : " only"}
          {hitsActiveRepo ? ", and also restarts the MCP server" : ""}. A fresh daemon is started immediately afterwards.
        </div>
        <div className="dim" style={{ fontSize: "calc(12px * var(--ui-scale))", marginBottom: 10, color: live > 0 ? "var(--danger)" : undefined }}>
          {live > 0 ? `${live} live session${plural(live)} will be killed. Any unsaved, in-flight harness work is lost.` : "No live sessions."}
        </div>
        {isGlobal && targets.length > 1 && (
          <div className="dim" style={{ fontSize: "calc(12px * var(--ui-scale))", marginBottom: 10 }}>
            {targets.map((target) => (
              <div key={target.repo} title={target.repo} style={{ color: target.live > 0 ? "var(--danger)" : undefined }}>
                {repoName(target.repo)} — {takeovers[target.repo] ? "older or other build's daemon: taken over first" : `${target.live} live session${plural(target.live)}`}
              </div>
            ))}
          </div>
        )}
        <button
          type="button"
          className="btn danger"
          disabled={!targets.length || sessionsBusy}
          onClick={() => {
            void (async () => {
              const breakdown = isGlobal && targets.length > 1 && (
                <ul className="confirm-list">
                  {targets.map((t) => (
                    <li key={t.repo}>
                      <span className="confirm-repo">{repoName(t.repo)}</span>
                      <span className="dim">
                        {t.live} live session{plural(t.live)}
                      </span>
                    </li>
                  ))}
                </ul>
              );
              const ok = await confirmDanger(
                live > 0 ? `Stop ${live} live session${plural(live)} in ${scopeName}?` : `Restart the session daemon${plural(targets.length)} for ${scopeName}?`,
                <>
                  {breakdown}
                  {live > 0 ? (
                    <p className="confirm-loss">In-flight harness work is lost. This cannot be undone.</p>
                  ) : (
                    <p>No live sessions — the daemon is replaced with a fresh one.</p>
                  )}
                </>,
                live > 0 ? "Stop sessions" : "Restart daemon",
              );
              if (!ok) return;
              await stopScopedSessions(
                targets.map((target) => target.repo),
                scopeName,
              );
            })();
          }}
        >
          {takeoverCount ? "Take over and stop" : "Stop"} all sessions in {scopeName || "this repo"}
        </button>
      </div>
    );
  };

  const renderAppearance = () => (
    <>
      <div className="field settings-select-field">
        <label htmlFor="startup-view">Default starting view</label>
        <div className="field-select">
          <select
            id="startup-view"
            value={startupOptions.some((option) => option.value === appearance.startup_view) ? appearance.startup_view : "chat"}
            disabled={!isGlobal}
            aria-describedby="startup-view-hint"
            onChange={(event) => {
              const selected = startupOptions.find((option) => option.value === event.target.value);
              if (isGlobal && selected) saveAppearance({ ...appearance, startup_view: selected.value });
            }}
          >
            {startupOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
          <ChevronDown size={16} strokeWidth={1.5} aria-hidden="true" />
        </div>
        <p id="startup-view-hint" className="dsc">
          Choose the view Alinery opens on launch.
        </p>
      </div>
      <div className="field">
        <label id="appearance-theme-label">Theme</label>
        <div className="theme-cards" role="group" aria-labelledby="appearance-theme-label" aria-describedby="appearance-theme-hint">
          <button
            type="button"
            className={`theme-card ${appearance.mode === "system" ? "active" : ""}`}
            disabled={!isGlobal}
            aria-pressed={appearance.mode === "system"}
            onClick={() => saveAppearance({ ...appearance, mode: "system" })}
          >
            <Monitor size={24} strokeWidth={1.5} />
            <span>System</span>
          </button>
          <button
            type="button"
            className={`theme-card ${appearance.mode === "light" ? "active" : ""}`}
            disabled={!isGlobal}
            aria-pressed={appearance.mode === "light"}
            onClick={() => saveAppearance({ ...appearance, mode: "light" })}
          >
            <Sun size={24} strokeWidth={1.5} />
            <span>Light</span>
          </button>
          <button
            type="button"
            className={`theme-card ${appearance.mode === "dark" ? "active" : ""}`}
            disabled={!isGlobal}
            aria-pressed={appearance.mode === "dark"}
            onClick={() => saveAppearance({ ...appearance, mode: "dark" })}
          >
            <Moon size={24} strokeWidth={1.5} />
            <span>Dark</span>
          </button>
        </div>
        <span id="appearance-theme-hint" className="dsc">
          System follows macOS. ⌘G cycles System, Light, and Dark anywhere.
        </span>
      </div>
      <div className="field">
        <label id="appearance-accent-label">Accent color</label>
        <div className="accent-swatches" role="group" aria-labelledby="appearance-accent-label" aria-describedby="appearance-accent-hint">
          {["#38459D", "#10B981", "#3B82F6", "#8B5CF6", "#EC4899", "#F59E0B", "#E94242"].map((c) => (
            <button
              key={c}
              type="button"
              className={`swatch ${appearance.accent_color.toUpperCase() === c.toUpperCase() ? "active" : ""}`}
              style={{ backgroundColor: c }}
              disabled={!isGlobal}
              aria-label={`Set accent color to ${c}`}
              onClick={() => saveAppearance({ ...appearance, accent_color: c })}
            />
          ))}
          <div className="swatch-custom" title="Custom color">
            <div className="swatch-custom-inner" style={{ backgroundColor: appearance.accent_color }}>
              <input
                id="appearance-accent"
                type="color"
                disabled={!isGlobal}
                aria-label="Custom accent color"
                value={appearance.accent_color}
                onChange={(e) => saveAppearance({ ...appearance, accent_color: e.target.value })}
              />
            </div>
          </div>
        </div>
        <span id="appearance-accent-hint" className="dsc">
          Used for active controls, selection, and focus. Contrast is adjusted automatically.
        </span>
      </div>
      <div className="field">
        <label id="appearance-sizing-label">Sizing</label>
        <div className="sizing" role="group" aria-labelledby="appearance-sizing-label">
          <div className="sizing-row">
            <div className="sizing-copy">
              <span className="sizing-name" id="appearance-scale-label">
                Interface scale
              </span>
              <span className="dsc" id="appearance-scale-hint">
                Sizes every label, control, and row in the app.
              </span>
            </div>
            <div className="scale-control">
              <div className="scale-track">
                <input
                  className="scale-slider"
                  type="range"
                  min={SCALE_MIN}
                  max={SCALE_MAX}
                  step="0.125"
                  value={uiScale}
                  disabled={!isGlobal}
                  aria-labelledby="appearance-scale-label"
                  aria-describedby="appearance-scale-hint"
                  aria-valuetext={`${uiScale}×`}
                  style={sliderPos(uiScale, SCALE_MIN, SCALE_MAX)}
                  onChange={(e) => previewScale(Number(e.target.value))}
                  onPointerUp={commitScale}
                  onPointerCancel={commitScale}
                  onKeyUp={commitScale}
                  // Commit fallback: an assistive-tech change can fire `change`
                  // without a pointer/key event ever starting, so the only
                  // guaranteed commit point left is losing focus.
                  onBlur={commitScale}
                />
                <div className="scale-ticks" aria-hidden="true">
                  {UI_SCALE_STEPS.map((step) => (
                    <span key={step} className={`scale-tick ${step === uiScale ? "on" : ""}`} />
                  ))}
                </div>
              </div>
              <span className="scale-readout" aria-hidden="true">
                {uiScale}×
              </span>
            </div>
          </div>
          {sizeRow({
            id: "terminal-font",
            name: "Terminal text",
            noun: "terminal font size",
            // Terminals take this size literally; interface scale never touches it.
            sample: <span style={{ fontFamily: "var(--font-mono)", fontSize: `${appearance.terminal_font_size}px` }}>$ vinculum</span>,
            value: appearance.terminal_font_size,
            min: TERMINAL_FONT_MIN,
            max: TERMINAL_FONT_MAX,
            onChange: (terminal_font_size) => saveAppearance({ ...appearance, terminal_font_size }),
          })}
          {sizeRow({
            id: "artifact-font",
            name: "Artifact text",
            noun: "artifact font size",
            // Mirrors the artifact reader, which multiplies this by the interface scale.
            sample: <span style={{ fontSize: `calc(${appearance.artifact_font_size}px * var(--ui-scale))` }}>Plans, diffs, and documents read at this size.</span>,
            value: appearance.artifact_font_size,
            min: ARTIFACT_FONT_MIN,
            max: ARTIFACT_FONT_MAX,
            onChange: (artifact_font_size) => saveAppearance({ ...appearance, artifact_font_size }),
          })}
          {sizeRow({
            id: "artifact-width",
            name: "Artifact viewer",
            noun: "artifact viewer width",
            sample: <span>Opens at this width, never more than 60% of the window.</span>,
            value: normalizeArtifactViewerWidth(appearance.artifact_viewer_width),
            min: ARTIFACT_VIEWER_WIDTH_MIN,
            max: ARTIFACT_VIEWER_WIDTH_MAX,
            step: 20,
            onChange: (artifact_viewer_width) => saveAppearance({ ...appearance, artifact_viewer_width }),
          })}
        </div>
      </div>
      <button type="button" className="btn ghost small" style={{ marginTop: 12 }} disabled={!isGlobal} onClick={() => saveAppearance(DEFAULT_APPEARANCE)}>
        Reset appearance
      </button>
    </>
  );

  const renderBackup = () => {
    if (scope.kind !== "repo") return null;
    const backup = effective.backup;
    const hasDest = backup.destination.trim() !== "";
    const remote = isRemoteRepo(scope.repoPath);
    const retention = retentionDraft ?? backup.retention;
    const commitRetention = () => {
      if (retentionDraft === null || retentionDraft === backup.retention) {
        setRetentionDraft(null);
        return;
      }
      setBackupOverride({ retention: retentionDraft }, `Keeping the newest ${retentionDraft} backups`);
      setRetentionDraft(null);
    };
    const trigger = (key: "trigger_pre_archive" | "trigger_post_artifact_change" | "trigger_post_push_commit", label: string) => (
      <Checkbox checked={backup[key]} disabled={!hasDest} onChange={(v) => setBackupOverride({ [key]: v })} label={label} />
    );

    return (
      <>
        <div className="field">
          <label>Destination folder</label>
          {remote ? (
            <input
              className="field-input mono"
              type="text"
              value={destinationDraft ?? backup.destination}
              placeholder="/absolute/folder/on/the/host"
              onChange={(e) => setDestinationDraft(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && setHostBackupFolder()}
            />
          ) : (
            <input className="field-input mono" type="text" value={backup.destination} placeholder="Choose a folder outside this repository" readOnly />
          )}
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            {remote ? (
              <button className="btn ghost small" type="button" disabled={!destinationDraft?.trim()} onClick={setHostBackupFolder}>
                Set folder
              </button>
            ) : (
              <button className="btn ghost small" type="button" onClick={chooseBackupFolder}>
                Choose folder…
              </button>
            )}
            {hasDest && (
              <button className="btn ghost small" type="button" onClick={clearBackupFolder}>
                Clear
              </button>
            )}
          </div>
          <div className="dim" style={{ fontSize: "calc(12px * var(--ui-scale))", marginTop: 6 }}>
            {remote ? "A folder on the host, not on this Mac: the host writes its own backups. " : ""}
            Must be outside this repository's <span className="mono">.alinery/</span> folder. Backup stays off until a destination is set.
          </div>
        </div>

        <Checkbox
          checked={backup.enabled}
          disabled={!hasDest}
          onChange={(v) => setBackupOverride({ enabled: v })}
          label={
            <>
              Enabled <span className="dsc">— allow backups for this repository</span>
            </>
          }
        />

        <div className="field" style={{ marginTop: 16 }}>
          <label>
            Keep the newest {retention} backup{retention === 1 ? "" : "s"}
          </label>
          <input
            className="scale-slider"
            type="range"
            min={1}
            max={100}
            value={retention}
            disabled={!hasDest}
            style={sliderPos(retention, 1, 100)}
            onChange={(e) => setRetentionDraft(Number(e.target.value))}
            onPointerUp={commitRetention}
            onKeyUp={commitRetention}
          />
        </div>

        <div className="field" style={{ marginTop: 16 }}>
          <label>Automatic backups</label>
          {trigger("trigger_pre_archive", "When a task is archived (best-effort)")}
          {trigger("trigger_post_artifact_change", "On Alinery-managed artifact saves")}
          {trigger("trigger_post_push_commit", "After commit or push")}
        </div>

        <button className="btn" type="button" style={{ marginTop: 16 }} disabled={backupBusy || !hasDest || !backup.enabled} onClick={runBackupNow}>
          {backupBusy ? (
            <span className="ind-wrap" style={{ gap: 8 }}>
              <ThinkingOrb state="working" size={20} className="ind-orb" aria-hidden="true" />
              Backing up…
            </span>
          ) : (
            "Back up now"
          )}
        </button>

        <div className="field" style={{ marginTop: 20 }}>
          <label>Restore</label>
          {backupsErr ? (
            <InlineStatus tone="error" detail={backupsErr}>
              Couldn't list backups in the destination folder.
            </InlineStatus>
          ) : backups.length === 0 ? (
            <EmptyState title="No backups yet." hint="Backups appear here after the first run — use Back up now above, or enable an automatic trigger." />
          ) : (
            backups.map((item) => (
              <div key={item.id} className="storage-path-row">
                <div className="storage-path-head">
                  <h4>{new Date(item.created_at * 1000).toLocaleString()}</h4>
                  <div className="storage-actions">
                    <span className="pill">{item.trigger}</span>
                    <span className="pill">
                      {item.size_bytes >= 1024 * 1024 ? `${(item.size_bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(item.size_bytes / 1024))} KB`}
                    </span>
                    <button className="btn ghost small" type="button" disabled={backupBusy} onClick={() => restoreBackup(item)}>
                      Restore
                    </button>
                  </div>
                </div>
                <pre>{item.id}</pre>
              </div>
            ))
          )}
        </div>
      </>
    );
  };

  const renderNotifications = () => (
    <>
      {check("enabled", "Enabled", "master switch")}
      {check("banner", "Banner", "native notification")}
      {check("sound", "Sound", "notification sound")}
      {check("bounce", "Dock bounce", "off by default")}
      {check("dock_badge", "Dock badge", "show the current notice count on the macOS Dock icon")}
      <div className="dock-badge-options" role="group" aria-label="Dock badge categories">
        {check("dock_badge_input_waits", "Input waits", "include sessions waiting for input")}
        {check("dock_badge_approval_waits", "Approval waits", "include sessions waiting for approval")}
        {check("dock_badge_failures", "Failures", "include failed sessions")}
        {check("dock_badge_completions", "Unread playbook completions", "include completed playbook steps")}
      </div>
      <button
        type="button"
        className="btn ghost small"
        style={{ marginTop: 10 }}
        onClick={() =>
          ipc
            .notifyTest()
            .then(() => report("Test notification sent"))
            .catch((e) => reportError(e))
        }
      >
        Send test notification
      </button>
    </>
  );

  const renderUpdates = () => {
    const lastCheck = updateCheckFailed
      ? "Couldn't check"
      : !displayedUpdate || displayedUpdate.checked_at === 0
        ? "Not checked"
        : displayedUpdate.available
          ? `${displayedUpdate.available.version} available`
          : "Up to date";
    return (
      <>
        <div className="field">
          <label>Version</label>
          <div className="settings-inline">
            <span className="mono">{appVersion || "Unknown"}</span>
            {displayedUpdate?.available && onUpgrade && (
              <button type="button" className="btn small" disabled={updating} onClick={onUpgrade}>
                Upgrade to {displayedUpdate.available.version}
              </button>
            )}
          </div>
        </div>
        <div className="field">
          <label>Last check</label>
          <div className="settings-inline">
            <span className="dim">{checkingUpdates ? "Checking…" : lastCheck}</span>
            <button type="button" className="btn ghost small" disabled={checkingUpdates} onClick={checkForUpdatesNow}>
              Check now
            </button>
          </div>
        </div>
        {updatesCheck("Check for updates")}
        <RuntimePanel />
      </>
    );
  };

  const renderMisc = () => (
    <>
      {/* Each repository's daemon reads this pref and holds the idle-sleep inhibit
        (the daemon's platform/keepawake.ts); the note states the same rule it enforces. */}
      <Checkbox
        checked={global.power?.keep_awake ?? false}
        disabled={!isGlobal}
        onChange={setKeepAwake}
        label={
          <div>
            <div>Keep this computer awake</div>
            <div className="dsc">
              This keeps this computer from idling. It will not prevent closing the display from putting it to sleep. The screen can still turn off. It only does this while at
              least one session is not Idle.
            </div>
          </div>
        }
      />
      <Checkbox
        checked={global.remote?.auto_reconnect ?? true}
        disabled={!isGlobal}
        onChange={setAutoReconnect}
        label={
          <div>
            <div>Reconnect SSH hosts automatically</div>
            <div className="dsc">When the link to a remote repository's host drops, for example while this computer sleeps, Alinery tries to bring it back on its own.</div>
          </div>
        }
      />
      {telemetryCheck("Share anonymous usage", "state changes only — no paths, prompts, or artifact text")}
    </>
  );

  const renderExperimental = () => (
    <>
      <Checkbox
        checked={canvasEnabled}
        disabled={!isGlobal}
        onChange={setShowCanvas}
        label={
          <div>
            <div>Canvas</div>
            <div className="hint">Show the Canvas board (and any other Grid views) in the top bar, before Tasks.</div>
          </div>
        }
      />
      <Checkbox
        checked={global.experiments?.chat_canvas ?? false}
        disabled={!isGlobal}
        onChange={setChatCanvas}
        label={
          <div>
            <div>Thread canvas</div>
            <div className="hint">
              Lets you turn on a canvas for a chat thread: up to four panels (charts, tables, documents, small web pages) the thread's agent fills beside the conversation. Once on
              for a thread it stays on. Turning this off hides every canvas.
            </div>
          </div>
        }
      />
      <div className="field">
        <label htmlFor="grok-api-key">Grok API key</label>
        <input
          id="grok-api-key"
          className="field-input mono"
          type="password"
          autoComplete="off"
          disabled={!isGlobal}
          defaultValue={global.experiments?.grok_api_key ?? ""}
          onBlur={(event) => {
            if (event.target.value !== (global.experiments?.grok_api_key ?? "")) saveGrokKey(event.target.value);
          }}
        />
      </div>
    </>
  );

  const renderStorage = () => {
    if (isGlobal) return null;
    return (
      <div className="mcp-guide">
        {storageErr ? (
          <InlineStatus tone="error" detail={storageErr}>
            Couldn't read storage information.
          </InlineStatus>
        ) : !storage ? (
          <LoadingState label="Loading storage paths…" state="searching" />
        ) : (
          <>
            <div className="storage-usage">
              <div className="storage-usage-row">
                <span>Active data (read-only)</span>
                <b>{formatMb(storage.active_bytes)}</b>
              </div>
              <div className="storage-usage-row">
                <span>Archived (reclaimable)</span>
                <b>
                  {storage.archived_task_count} tasks · {storage.archived_session_count} sessions · {formatMb(storage.archived_bytes)}
                </b>
              </div>
              <div className="storage-usage-row">
                <span>Total measured</span>
                <b>{formatMb(storage.active_bytes + storage.archived_bytes)}</b>
              </div>
              <button className="btn danger" type="button" disabled={purgeBusy || storage.archived_task_count + storage.archived_session_count === 0} onClick={purgeArchived}>
                {purgeBusy ? "Deleting…" : "Delete all archived data…"}
              </button>
              {purgeErrors.length > 0 && (
                <ul className="storage-purge-errors">
                  {purgeErrors.map((f) => (
                    <li key={f.target}>
                      <code>{f.target}</code> — {f.error}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {storageRow("App config", storage.app_config_path)}
            {storageRow("Repository", storage.repo_path)}
            {storageRow(".alinery", storage.alinery_dir)}
            {storageRow("Repo config", storage.repo_config_path)}
            {storageRow("Harnesses", storage.harnesses_path)}
            {storageRow("Tasks", storage.tasks_dir)}
            {storageRow("Worktrees", storage.worktrees_dir)}
            {storageRow("Daemon socket", storage.alineryd_socket_path)}
            {storageRow("Daemon lock", storage.alineryd_lock_path)}
            {storageRow("MCP socket", storage.mcp_socket_path)}
            {storageRow("MCP status", storage.mcp_status_path)}
            <p style={{ margin: "6px 0 0" }}>Settings Global scope reads app.toml; repository scope reads partial .alinery/config.toml overrides.</p>
          </>
        )}
      </div>
    );
  };

  const renderGridViews = () => {
    const controlsDisabled = isGlobal === false;
    const disabledReason = isGlobal === false ? "Grid-based views are global settings." : "";
    return (
      <>
        <div className="grid-view-settings-intro">
          <h3>Grid-based views</h3>
          <p>Configure up to three named Grid views. Chat is ⌘1; their order assigns ⌘2, ⌘3 and ⌘4, and Tasks takes the number after them.</p>
        </div>
        <ol className="grid-view-settings-list">
          {gridViews.map((view, index) => {
            const value = gridViewDrafts[view.id] ?? view.name;
            const error = gridViewErrors[view.id] ?? "";
            const inputId = `grid-view-name-${view.id}`;
            const errorId = `${inputId}-error`;
            const deleteHelpId = `${inputId}-delete-help`;
            return (
              <li className="grid-view-settings-row" key={view.id}>
                <div className="grid-view-slot" aria-label={`Shortcut ${gridViewShortcut(index)}`}>
                  <span>View {index + 1}</span>
                  <kbd>{gridViewShortcut(index)}</kbd>
                </div>
                <div className="grid-view-name-field">
                  <label htmlFor={inputId}>Display name</label>
                  <input
                    ref={(input) => {
                      if (input && focusGridViewId === view.id) {
                        input.focus();
                        input.select();
                        queueMicrotask(() => setFocusGridViewId(""));
                      }
                    }}
                    id={inputId}
                    className="field-input"
                    type="text"
                    value={value}
                    disabled={controlsDisabled}
                    title={controlsDisabled ? disabledReason : undefined}
                    aria-invalid={Boolean(error)}
                    aria-describedby={error ? errorId : undefined}
                    onChange={(event) => {
                      const nextValue = event.currentTarget.value;
                      setGridViewDrafts((current) => ({ ...current, [view.id]: nextValue }));
                      setGridViewErrors((current) => ({ ...current, [view.id]: gridViewNameError(view.id, nextValue) }));
                    }}
                    onBlur={() => commitGridViewName(view)}
                    onKeyDown={(event) => {
                      if (event.key === "Enter") event.currentTarget.blur();
                      if (event.key === "Escape") {
                        setGridViewDrafts((current) => ({ ...current, [view.id]: view.name }));
                        setGridViewErrors((current) => ({ ...current, [view.id]: "" }));
                      }
                    }}
                  />
                  {error && (
                    <span className="field-error" id={errorId} role="alert">
                      {error}
                    </span>
                  )}
                </div>
                <div className="grid-view-row-actions">
                  <button
                    type="button"
                    className="btn ghost small icon"
                    aria-label={`Move ${view.name} up`}
                    title={controlsDisabled ? disabledReason : index === 0 ? "Already first" : `Assign ${gridViewShortcut(index - 1)}`}
                    disabled={controlsDisabled || index === 0}
                    onClick={() => moveGridView(index, -1)}
                  >
                    <ArrowUp size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="btn ghost small icon"
                    aria-label={`Move ${view.name} down`}
                    title={controlsDisabled ? disabledReason : index === gridViews.length - 1 ? "Already last" : `Assign ${gridViewShortcut(index + 1)}`}
                    disabled={controlsDisabled || index === gridViews.length - 1}
                    onClick={() => moveGridView(index, 1)}
                  >
                    <ArrowDown size={14} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="btn ghost small icon danger"
                    aria-label={`Delete ${view.name}`}
                    aria-describedby={gridViews.length === 1 ? deleteHelpId : undefined}
                    title={controlsDisabled ? disabledReason : gridViews.length === 1 ? "At least one Grid-based view is required" : `Delete ${view.name}`}
                    disabled={controlsDisabled || gridViews.length === 1}
                    onClick={() => void deleteGridView(view)}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </button>
                  {gridViews.length === 1 && (
                    <span className="sr-only" id={deleteHelpId}>
                      At least one Grid-based view is required.
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
        <div className="grid-view-add-row">
          <button
            type="button"
            className="btn secondary"
            disabled={controlsDisabled || gridViews.length >= MAX_GRID_VIEWS}
            aria-describedby="grid-view-count"
            title={controlsDisabled ? disabledReason : gridViews.length >= MAX_GRID_VIEWS ? `Maximum of ${MAX_GRID_VIEWS} Grid-based views reached` : "Add Grid-based View"}
            onClick={addGridView}
          >
            <Plus size={15} aria-hidden="true" /> Add Grid-based View
          </button>
          <span className="hint" id="grid-view-count">
            {gridViews.length >= MAX_GRID_VIEWS ? `Maximum of ${MAX_GRID_VIEWS} views configured` : `${gridViews.length} of ${MAX_GRID_VIEWS} views configured`}
          </span>
        </div>
      </>
    );
  };

  const renderMcp = () => {
    const installReady = mcpInstallReady(mcp);
    const hostConfigJson = stdioHostConfigJson(installReady ? mcp.binary_path : "/path/to/alinery-vinculum-daemon", installReady ? mcp.host_args : ["--mcp"]);
    const copyHostConfig = () => {
      if (!installReady) return;
      copyTextToClipboard(stdioHostConfigJson(mcp.binary_path, mcp.host_args))
        .then(() => report("Config copied", "short"))
        .catch((e) => reportError(e, "Couldn't copy the config"));
    };
    const checkRow = (ok: boolean, label: string, value: string, hint: string) => (
      <div className={`mcp-check${ok ? " ok" : ""}`}>
        {ok ? <Check size={13} strokeWidth={2} aria-hidden="true" /> : <Circle size={10} strokeWidth={1.5} aria-hidden="true" />}
        <span className="mcp-check-label">{label}</span>
        {value ? (
          <>
            <span className="mono mcp-check-value" title={value}>
              {value}
            </span>
            <button className="btn ghost small icon" type="button" title={`Copy ${label} path`} aria-label={`Copy ${label} path`} onClick={() => copyStoragePath(value)}>
              <Copy size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </>
        ) : (
          <span className="mcp-check-hint">{hint}</span>
        )}
      </div>
    );
    return (
      <div className="mcp-page">
        {!installReady && (
          <div className="mcp-unmet">
            <p>alinery-vinculum-daemon binary not found next to the app — rebuild.</p>
          </div>
        )}
        <p className="mcp-caption">
          One MCP per user on this computer serves every repository whose daemon runs here, the app open or not; an SSH host&apos;s repositories use that host&apos;s own MCP. Its
          status, restart, optional token and HTTP are in{" "}
          <button type="button" className="settings-link" onClick={() => jumpTo("system.updates")}>
            System → Updates → Runtime
          </button>
          , for this computer and each connected SSH host.
        </p>
        <section className="mcp-section">
          <div className="mcp-section-head">
            <div>
              <h4 className="mcp-section-title">Host config</h4>
              <p className="mcp-caption">
                Add Alinery MCP to Claude Desktop, Cursor, or any host that runs a command with args. Merge the <span className="mono">alinery</span> entry; do not overwrite the
                whole file. Restart the host after editing its config. Each host runs its own bridge to the machine MCP, which serves every repo; pass{" "}
                <span className="mono">repo</span> as a per-call tool argument (a path from <span className="mono">alinery_list_repos</span>).
              </p>
            </div>
            <button
              className="btn ghost mcp-copy-btn"
              type="button"
              disabled={!installReady}
              title={installReady ? "Copy full mcpServers config" : "Ensure alinery-vinculum-daemon is found"}
              onClick={copyHostConfig}
            >
              Copy config
            </button>
          </div>
          <pre className="mcp-config">{hostConfigJson}</pre>
        </section>
        <details className="mcp-advanced">
          <summary>
            <ChevronRight size={14} strokeWidth={2} aria-hidden="true" />
            Advanced
          </summary>
          <div className="mcp-advanced-body">
            <p className="mcp-caption">
              The config runs a bridge to the machine MCP, which calls each daemon with the token that daemon registered, so tools work while the daemon runs (the window can be
              closed once the app has started it). There is <strong>no live PTY control</strong> over MCP. Config files: Claude Desktop,{" "}
              <span className="mono">~/Library/Application Support/Claude/claude_desktop_config.json</span>; Cursor, <span className="mono">~/.cursor/mcp.json</span> (or{" "}
              <span className="mono">.cursor/mcp.json</span> in a project).
            </p>
            {checkRow(installReady, "Binary path", mcp.binary_path, "alinery-vinculum-daemon binary not found next to the app — rebuild.")}
          </div>
        </details>
      </div>
    );
  };

  const part = (id: SettingsSectionKey, body: ReactNode, titled = true) => (
    <div className="settings-part" data-anchor={id} hidden={hide(id)}>
      {titled && <h3 className="settings-part-title">{SETTINGS_GROUPS.flatMap((group) => group.parts).find((p) => p.id === id)?.label}</h3>}
      {body}
    </div>
  );

  const renderGroup = (key: SettingsSectionKey): ReactNode => {
    switch (key) {
      case "appearance":
        return renderAppearance();
      case "views":
        return (
          <>
            {part(
              "views.sessions",
              renderChatViewSettings(appearance, (next) => saveAppearance({ ...appearance, ...next }), false),
            )}
            {part(
              "views.chat",
              renderChatViewSettings(normalizeChatView(appearance.ava_chat ?? {}), (next) => saveAppearance({ ...appearance, ava_chat: next }), true),
            )}
            {canvasEnabled && part("views.grid", renderGridViews(), false)}
          </>
        );
      case "agents":
        return (
          <>
            {renderHarness()}
            {part("agents.systemPrompt", renderCustomSystemPrompt())}
            {part("agents.playbooks", renderPlaybooks())}
            {part("agents.requirements", renderSpecs())}
          </>
        );
      case "connections":
        return connectionsSection();
      case "notifications":
        return renderNotifications();
      case "data":
        // Storage and backups belong to one repository: under All repositories the group says so once, and keeps its anchors.
        if (isGlobal)
          return (
            <>
              <span data-anchor="data.storage" />
              <span data-anchor="data.backup" />
              <EmptyState title={SETTINGS_SCOPE_EMPTY_TITLE} />
            </>
          );
        return (
          <>
            {part("data.storage", renderStorage())}
            {part("data.backup", renderBackup())}
          </>
        );
      case "mcp":
        return renderMcp();
      case "system":
        return (
          <>
            {!isGlobal && globalOnly("Updates, power, privacy and experimental options")}
            {part("system.updates", renderUpdates())}
            {part("system.sessions", renderSessionService())}
            {part("system.misc", renderMisc())}
            {part("system.experimental", renderExperimental())}
          </>
        );
      default:
        return null;
    }
  };

  return (
    <div className="settings-layout">
      <div className="settings-head">
        <div className="settings-head-copy">
          <h1 className="view-title">Settings</h1>
          <div className="settings-scope-detail" title={selectedScopeDetail}>
            {selectedScopeDetail}
          </div>
        </div>
        <label className="settings-scope-pick">
          <span>Editing</span>
          <span className="field-select">
            <select
              aria-label="Editing"
              value={isGlobal ? "" : selectedRepo}
              onChange={(event) => void changeScope(event.target.value ? { kind: "repo", repoPath: event.target.value } : { kind: "global" })}
            >
              <option value="">All repositories</option>
              {repoOptions.map((repo) => (
                <option key={repo} value={repo}>
                  {repoName(repo)}
                </option>
              ))}
            </select>
            <ChevronDown size={16} strokeWidth={1.5} aria-hidden="true" />
          </span>
        </label>
      </div>
      <div className="settings-shell">
        <nav className="settings-nav" aria-label="Settings sections">
          <input
            ref={searchRef}
            className="settings-search"
            type="search"
            placeholder="Search settings"
            aria-label="Search settings"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              if (panelRef.current) panelRef.current.scrollTop = 0;
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                jumpToFirstHit();
              } else if (e.key === "Escape") {
                // The first Esc clears; the next leaves the field, and only then does Esc mean "back".
                e.stopPropagation();
                if (query) setQuery("");
                else e.currentTarget.blur();
              }
            }}
          />
          {matches === null && needs.length > 0 && (
            <div className="settings-navgroup settings-needs">
              <div className="settings-eyebrow">Needs you</div>
              {needs.map((need) => (
                <button type="button" key={need.label} className="settings-navitem" onClick={() => jumpTo(need.anchor)}>
                  <span className="settings-led warn" aria-hidden="true" />
                  {need.label}
                </button>
              ))}
              <div className="settings-eyebrow">Settings</div>
            </div>
          )}
          {shownGroups.map((group) => {
            // While searching every matching part is listed; otherwise only the group in view opens.
            const open = matches !== null || groupOf(activeAnchor) === group.key;
            return (
              <div key={group.key} className="settings-navgroup">
                <button
                  type="button"
                  className={`settings-navitem${open ? " on" : ""}`}
                  aria-current={activeAnchor === group.key ? "location" : undefined}
                  onClick={() => jumpTo(group.key)}
                >
                  {group.label}
                </button>
                {open &&
                  group.parts
                    .filter((p) => !hide(p.id))
                    .map((p) => (
                      <button
                        type="button"
                        key={p.id}
                        className={`settings-navitem sub${activeAnchor === p.id ? " on" : ""}`}
                        aria-current={activeAnchor === p.id ? "location" : undefined}
                        onClick={() => jumpTo(p.id)}
                      >
                        {p.label}
                      </button>
                    ))}
              </div>
            );
          })}
        </nav>
        <div className="settings-panel" ref={panelRef} onScroll={spy}>
          {matches?.size === 0 && <p className="settings-search-empty">Nothing matches “{query.trim()}”.</p>}
          {groups.map((group, index) => (
            <section
              key={group.key}
              className="settings-group"
              data-group={group.key}
              data-anchor={group.key}
              hidden={hide(group.key)}
              aria-labelledby={`settings-${group.key}-title`}
            >
              <header className="settings-group-head">
                <span className="settings-group-n">{String(index + 1).padStart(2, "0")}</span>
                <h2 id={`settings-${group.key}-title`}>{group.label}</h2>
                {group.globalOnly && !isGlobal && <span className="settings-global-tag">Global</span>}
                {readouts[group.key] && (
                  <span className="settings-readout" title={readouts[group.key]?.text}>
                    {readouts[group.key]?.tone && <span className={`settings-led ${readouts[group.key]?.tone}`} aria-hidden="true" />}
                    {readouts[group.key]?.text}
                  </span>
                )}
              </header>
              {group.globalOnly && !isGlobal && globalOnly(`${group.label} settings`)}
              {group.parts.length > 0 ? renderGroup(group.key) : <div className="settings-part">{renderGroup(group.key)}</div>}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
