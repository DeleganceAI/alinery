import {
  Archive,
  ArrowUpRight,
  Bell,
  BookOpen,
  Copy,
  FolderPlus,
  Grid3X3,
  House,
  List,
  MessageSquare,
  type Play,
  Plus,
  RefreshCw,
  Settings as SettingsIcon,
  SquareTerminal,
  SunMoon,
  Terminal,
  X,
} from "lucide-react";
import { type CSSProperties, lazy, type ReactNode, type SetStateAction, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ThinkingOrb } from "thinking-orbs";
import { belongsToTeam } from "./AccountMenu";
import { afterPaint } from "./afterPaint";
import { applyAppearance, DEFAULT_APPEARANCE } from "./appearance";
import { GlobalSearch, type SearchItem } from "./CommandPalette";
import type { ChatTaskTarget } from "./chat/journalRows";
import { chatVisibilityFromAppearance } from "./chat/visibility";
import { askConfirm, ConfirmHost, confirmDanger } from "./confirm";
import { DaemonConflictBanner, HostGuardWarning, JoinRequestsBanner, RepoBusyBanner, restartRemoteDaemon } from "./DaemonConflictBanner";
import { useSessionFollow } from "./FollowNextSession";
import { DEFAULT_GRID_VIEW_ID, gridViewShortcut, resolveGridTopLevelRoute, shownGridViews, trailingTabDigit } from "./gridViews";
import { HotkeyBar } from "./HotkeyBar";
import { ORB_SPEED } from "./Indicators";
import * as ipc from "./ipc";
import { LaunchSourceBar } from "./LaunchSourceBar";
import { BrandMark } from "./Logo";
import { isHostOnboarded, markHostOnboarded, migrateLegacyOnboarding, type ProjectStart, readProjectStart, saveProjectStart, withHostOnboarded } from "./onboarding";
import { RemoteModal, type RemoteModalEntry } from "./RemoteModal";
import { isRemoteRepo, machineOf, parseRemoteRepo, quitLossCount, quitRows } from "./remoteRepo";
import { setRevealRepo } from "./revealPath";
import { PRIORITY_SESSION_SORT, type SessionSort } from "./sessionAttention";
import { EMPTY_SESSION_MESSAGE_DRAFT, type SessionMessageDraft, sessionMessageDraftKey } from "./sessionMessage";
import { shouldShowSetup } from "./setup";
import { ALL_REPOS, Dialog, isDevelopmentProductName, LoadingState, repoName, TopBar } from "./shared";
import { resolveStartupView } from "./startupView";
import { useRepoBoard, useSessionItems } from "./sync/board";
import { liveDrawerShellsNow } from "./sync/chat";
import { useCheckInHits } from "./sync/execution";
import { type FirstFiles, listFirstFilesForRepo } from "./sync/git";
import { liveSessionsNow } from "./sync/hooks";
import { observationNow } from "./sync/sessionObservation";
import { createDrawerTerminal, createSession, killSession, markSessionNotificationRead, startSession } from "./sync/sessions";
import { duplicateTaskForRepo } from "./sync/tasks";
import { TeamCommentsNotice } from "./TeamCommentsNotice";
import { clampDrawerWidth, DRAWER_DEFAULT_WIDTH, type DrawerTab, TerminalDrawer } from "./TerminalDrawer";
import { gridViewIdOf, isPrimaryTab, primaryTabOf, viewFadeClass } from "./tabMotion";
import * as taskMutationGuard from "./taskMutationGuard";
import { shouldAskTelemetryConsent, TELEMETRY_CONSENT_CHOICES, telemetryConsentWrite } from "./telemetry-consent";
import { Toast, type ToastBusy, toast } from "./toast";
import type {
  AppConfig,
  AppearanceMode,
  AppearancePrefs,
  BoardNav,
  BoardTask,
  CreateTaskResult,
  NameCommit,
  NotificationPrefs,
  PlaybookRef,
  RepoScope,
  SessionListItem,
  SessionMeta,
  SessionTypeChoice,
  SettingsSectionKey,
  Tab,
  TaskActivitySession,
  View,
} from "./types";
import { useDaemonStatus } from "./useDaemonStatus";
import { useDockBadgeCount } from "./useDockBadgeCount";
import { commandKeyLabel, useHotkeys } from "./useHotkeys";
import { useMcpStatus } from "./useMcpStatus";
import { useRemoteHosts } from "./useRemoteHosts";
import { useSessionNoticeSnapshot } from "./useSessionNoticeSnapshot";
import { readStoredTaskSessionSort, writeStoredTaskSessionSort } from "./useSessionSort";
import { useUpdateStatus } from "./useUpdateStatus";
import { AddFilesDialog } from "./views/AddFilesDialog";
import { ChatView } from "./views/ChatView";
import { CreateSessionPage } from "./views/CreateSessionPage";
import { CreateTaskPage } from "./views/CreateTaskPage";
import { ChatSessionProvider } from "./views/chatThreadSession";
import { Grid } from "./views/Grid";
import { HomeView } from "./views/HomeView";
import { NotificationsList } from "./views/NotificationsList";
import { OnboardingFlow } from "./views/OnboardingFlow";
import { PlaybookGuide } from "./views/PlaybookGuide";
import { Playbooks } from "./views/Playbooks";
import { ProviderSetupDialog } from "./views/ProviderSetupDialog";
import { focusQuickChatComposer, QuickChat } from "./views/QuickChat";
import { SessionsList } from "./views/SessionsList";
import type { SessionBare } from "./views/SessionView";
import { SECTIONS as SETTINGS_SECTIONS, Settings } from "./views/Settings";
import { SetupScreen, type SetupTab } from "./views/SetupScreen";
import { confirmDiscardSettingsDraft } from "./views/settingsDraftGuard";
import { TaskList } from "./views/TaskList";
import { TeamView } from "./views/Team";
import { ResizeHandles, useWindowFullscreen, WindowControls } from "./WindowChrome";

/** Per-install: asked once, then the Settings button is the way back. */
const VINCULUM_SETUP_DISMISSED_KEY = "alinery.vinculumSetupDismissed";
/** Breathing room between the wizard closing and the usage-sharing question. */
const TELEMETRY_PROMPT_DELAY_MS = 800;

/** Resolves once the question is answered or deferred; the write happens in the background. */
function promptTelemetryConsent(): Promise<void> {
  return askConfirm({
    title: "Share anonymous usage?",
    body: "Alinery can send anonymized product-usage events (app open, tasks, sessions, settings). Never paths, task names, prompts, artifacts, or tokens. Change anytime in Settings → General.",
    choices: TELEMETRY_CONSENT_CHOICES,
    defaultKey: "opt-out",
    cancelKey: "later",
  }).then((answer) => {
    if (answer === "later") return;
    ipc
      .readGlobalSettings()
      .then((global) => {
        const result = telemetryConsentWrite(global.telemetry, answer);
        if (result === "later") return;
        return ipc.writeGlobalSettings({ ...global, telemetry: result.next });
      })
      .catch(() => {});
  });
}

// Resolve and apply the appearance before first paint; the stored config
// re-applies as soon as it loads.
applyAppearance(DEFAULT_APPEARANCE);

const DEV_LAUNCH_ROOT = import.meta.env.VITE_ALINERY_DEV_LAUNCH_ROOT ?? "";

// Deferred: mermaid (via ArtifactMarkdown) is only needed once a task/session is opened,
// so keep it out of the eagerly-evaluated boot chunk.
const noNav = () => {};
const TaskDetail = lazy(() => import("./views/TaskDetail").then((m) => ({ default: m.TaskDetail })));
const SessionView = lazy(() => import("./views/SessionView").then((m) => ({ default: m.SessionView })));
const ReviewHandoffPage = lazy(() => import("./views/ReviewHandoffPage").then((m) => ({ default: m.ReviewHandoffPage })));

// Live (running + idle) sessions on a repo's daemon — the number every loss-of-work
// warning is about. Unreachable daemon ⇒ 0: there is nothing running to lose.
const liveSessions = (repo: string) => liveSessionsNow(repo);

// Grid layout is one workspace per view, not per repository. The first time a
// shared key is missing, adopt the scope the user is already looking at so the
// switch does not reset tile size, preset, or column order.
function sharedGridStorageKey(gridViewId: string, legacyScopeKey: string): string {
  const storageKey = `view:${gridViewId}`;
  try {
    const next = `alinery:grid:${storageKey}`;
    if (!window.localStorage.getItem(next)) {
      const legacy = window.localStorage.getItem(`alinery:grid:${legacyScopeKey}:view:${gridViewId}`);
      if (legacy) window.localStorage.setItem(next, legacy);
    }
  } catch {
    // A storage failure should never make the Grid unusable.
  }
  return storageKey;
}

type DrawerHandle = {
  tabs: DrawerTab[];
  activeId: string;
  nextOrdinal: number;
};

function drawerAfterClose(handle: DrawerHandle, id: string): DrawerHandle | null {
  const index = handle.tabs.findIndex((tab) => tab.id === id);
  if (index < 0) return handle;
  const tabs = handle.tabs.filter((tab) => tab.id !== id);
  if (tabs.length === 0) return null;
  if (handle.activeId !== id) return { ...handle, tabs };
  const next = tabs[index] ?? tabs[index - 1];
  return { ...handle, tabs, activeId: next.id };
}
export default function App() {
  const [view, commitView] = useState<View>({ kind: "list" });
  const viewRef = useRef(view);
  viewRef.current = view;
  const settingsPromptDirtyRef = useRef(false);
  const setSettingsPromptDirty = useCallback((dirty: boolean) => {
    settingsPromptDirtyRef.current = dirty;
  }, []);
  // Effectful transitions ask before changing a repository, acknowledging a notification,
  // starting a session, or tearing down drawer state. A negative decision changes nothing.
  const confirmSettingsDraftLoss = useCallback(async (): Promise<boolean> => {
    if (viewRef.current.kind !== "settings" || !settingsPromptDirtyRef.current) return true;
    return confirmDiscardSettingsDraft();
  }, []);
  const commitViewAfterDraftDecision = useCallback((target: View) => {
    const current = viewRef.current;
    if (current.kind === "settings" && (target.kind !== "settings" || target.section !== current.section)) settingsPromptDirtyRef.current = false;
    viewRef.current = target;
    commitView(target);
  }, []);
  // The one route every committed view change takes; the commit helper above is private to it.
  // `confirmed` is the explicit pre-confirmed path for an effectful transition (repository switch,
  // task/session open, session creation, removal, cross-repository back) whose draft question
  // already ran before its side effects — confirmation must precede those, so the transition
  // resolves it first and commits with this option. A plain call guards itself and prompts when a
  // Settings custom-prompt draft would be lost.
  const setView = useCallback(
    (next: SetStateAction<View>, opts?: { confirmed?: boolean }) => {
      const current = viewRef.current;
      const target = typeof next === "function" ? next(current) : next;
      const replacesSettings = current.kind === "settings" && (target.kind !== "settings" || target.section !== current.section);
      if (!opts?.confirmed && replacesSettings && settingsPromptDirtyRef.current) {
        return confirmSettingsDraftLoss().then((discard) => {
          if (!discard) return false;
          commitViewAfterDraftDecision(target);
          return true;
        });
      }
      commitViewAfterDraftDecision(target);
      return true;
    },
    [commitViewAfterDraftDecision, confirmSettingsDraftLoss],
  );
  const sessionFollow = useSessionFollow();
  const [navInstant, setNavInstant] = useState(true);
  const playbooksReturnView = useRef<View | null>(null);
  const [playbooksVisited, setPlaybooksVisited] = useState(false);
  const [teamVisited, setTeamVisited] = useState(false);
  const [chatVisited, setChatVisited] = useState(false);
  // Chat stays mounted, so a task opened beside the thread survives a tab change unless Chat is activated again.
  // The tab and ⌘2 both come through switchTop, including a press while Chat is already showing.
  const [chatActivation, setChatActivation] = useState(0);
  // The Chat view's focused thread directory, for the terminal drawer's "cd here". Ephemeral, like the drawer:
  // the view reports it, the drawer reads it while Chat is the view on screen.
  const [chatThreadCwd, setChatThreadCwd] = useState("");
  const [scope, setScope] = useState<RepoScope>("active");
  const [appConfig, setAppConfig] = useState<AppConfig | null>(null);
  // A run that pauses itself at a check-in tells the person, whatever page is open.
  useCheckInHits(appConfig?.active_repo ?? "", (slug, hit) => {
    ipc.notifySessionAttention(`${slug} — ${hit === "time" ? "time" : "token"} check-in reached, paused for you`).catch(() => {});
  });
  // Closed until config loads. A host that has never run onboarding gets it once, resuming a
  // saved step. Starting the first task and Skip to Home mark completion.
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  // "How playbooks work", opened from the Playbooks library, the empty board and the command palette.
  const [guideOpen, setGuideOpen] = useState(false);
  const [manualProviderSetup, setManualProviderSetup] = useState<{ tab: "models" | "accounts"; onPick?: (model: string) => void; preselect?: string } | null>(null);
  // The usage-sharing question never sits on top of the wizard; when it is still owed it is
  // asked shortly after onboarding finishes, and the auto provider offer waits for its answer
  // so the two dialogs never stack.
  const telemetryUnpromptedRef = useRef(false);
  const telemetryPromptTimerRef = useRef<number | undefined>(undefined);
  const [consentPending, setConsentPending] = useState(false);
  useEffect(() => () => window.clearTimeout(telemetryPromptTimerRef.current), []);
  const [remoteDialog, setRemoteDialog] = useState<RemoteModalEntry | null>(null);
  // The setup screen over the board (null when closed). With no repo open it is the whole window and has no state of its own.
  const [setupTab, setSetupTab] = useState<SetupTab | null>(null);
  const [openingFromSetup, setOpeningFromSetup] = useState(false);
  const [filesOffer, setFilesOffer] = useState<{ repo: string; found: FirstFiles; done: (added: boolean) => void } | null>(null);
  const remoteHosts = useRemoteHosts(remoteDialog !== null || setupTab !== null || !appConfig?.active_repo || Boolean(appConfig?.known_repos.some(isRemoteRepo)));
  // The setup screen replaces every view. Team and Chat are drawn by `chrome` itself, so they are told, or they draw over it.
  const settingUp = Boolean(appConfig && shouldShowSetup(appConfig, remoteHosts.hosts));
  const setupActive = settingUp || setupTab !== null || openingFromSetup;
  const deferSetupOffer = setupActive || onboardingOpen || consentPending;
  // Repo open is the first moment we can ask whether this install can actually run an agent:
  // before then there is no daemon to ask, which is why the empty state deliberately does
  // nothing. Dismissal is persisted so someone deliberately running unauthenticated is asked
  // once; Settings -> Chat is the way back in.
  const [setupOffer, setSetupOffer] = useState(false);
  useEffect(() => {
    if (!appConfig?.active_repo || deferSetupOffer) return;
    let dismissed = false;
    try {
      dismissed = localStorage.getItem(VINCULUM_SETUP_DISMISSED_KEY) === "1";
    } catch {
      /* private mode or blocked storage: offer rather than stay silent */
    }
    if (!dismissed) setSetupOffer(true);
  }, [appConfig?.active_repo, deferSetupOffer]);
  const [repoErr, setRepoErr] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  // Ordinary board scope: every known repo in "all", else active. Tasks may also retain configured pinned-repo reads.
  const boardRepos = useMemo(
    () => (scope === "all" ? [...new Set(appConfig?.known_repos ?? [])] : appConfig?.active_repo ? [appConfig.active_repo] : []),
    [scope, appConfig?.known_repos, appConfig?.active_repo],
  );
  // Global search reads the same streams the boards do, opened only while the palette is.
  const searchRepos = useMemo(
    () => (searchOpen && appConfig?.active_repo ? [...new Set(appConfig.known_repos)] : []),
    [searchOpen, appConfig?.active_repo, appConfig?.known_repos],
  );
  const searchBoard = useRepoBoard(searchRepos, searchRepos.length > 0);
  const searchSessions = useSessionItems(searchRepos, false, searchRepos.length > 0);
  const searchLoading = searchRepos.length > 0 && !(searchBoard.loaded && searchSessions.loaded);
  const searchError = "";
  const [diagramZoomOpen, setDiagramZoomOpen] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [sessionMessageDrafts, setSessionMessageDrafts] = useState<Map<string, SessionMessageDraft>>(() => new Map());
  const [productName, setProductName] = useState("");
  const [appVersion, setAppVersion] = useState("");
  const [busy, setBusy] = useState<ToastBusy | null>(null);
  const [updating, setUpdating] = useState(false);
  // Sessions list sort lives for this process only. Task Detail defaults to Updated
  // descending and remembers one install-wide choice across launches.
  const [globalSessionSort, setGlobalSessionSort] = useState<SessionSort>(PRIORITY_SESSION_SORT);
  const [taskSessionSort, setTaskSessionSort] = useState(readStoredTaskSessionSort);
  const onTaskSessionSortChange = (sort: SessionSort) => {
    setTaskSessionSort(sort);
    writeStoredTaskSessionSort(sort);
  };
  // Global left terminal drawer — ephemeral; not persisted.
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [quickChatOpen, setQuickChatOpen] = useState(false);
  const [drawerWidth, setDrawerWidth] = useState(DRAWER_DEFAULT_WIDTH);
  const [drawer, setDrawer] = useState<DrawerHandle | null>(null);
  const [drawerCreating, setDrawerCreating] = useState(false);
  // Kill, switch, and EOF must not close over a stale tab list.
  const drawerRef = useRef(drawer);
  drawerRef.current = drawer;
  const drawerGeneration = useRef(0);
  const creatingDrawer = useRef(false);
  const inFlightDrawerId = useRef<string | null>(null);
  // Creates that resolve after a switch has snapshotted ids, but before it
  // clears the handle, must wait. Inserting in that window leaks the pty on
  // the previous repo: the id is in neither the kill list nor drawerRef yet.
  const repoSwitchDepth = useRef(0);
  const repoSwitchWaiters = useRef<Array<() => void>>([]);
  // Same reason for the close-requested handler: it is registered once, but must see the
  // repo list as it is at quit time.
  const appConfigRef = useRef(appConfig);
  appConfigRef.current = appConfig;
  const gridViews = useMemo(() => shownGridViews(appConfig?.global), [appConfig?.global]);
  const chatCanvas = appConfig?.global?.experiments?.chat_canvas ?? false;
  const [showTeam, setShowTeam] = useState(false);
  useEffect(() => {
    let gone = false;
    const refresh = () => {
      ipc
        .accountTeams()
        .then((next) => {
          if (!gone) setShowTeam(belongsToTeam(next));
        })
        .catch(() => {});
    };
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      gone = true;
      window.removeEventListener("focus", refresh);
    };
  }, []);
  useEffect(() => {
    if (view.kind === "chat") setChatVisited(true);
    if (view.kind === "playbooks") setPlaybooksVisited(true);
    if (view.kind === "team") setTeamVisited(true);
  }, [view.kind]);
  const repoKey = appConfig?.active_repo ? `${scope}:${appConfig.active_repo}:${appConfig.known_repos.join("|")}:${reloadNonce}` : "";
  const activeGridViewId = view.kind === "grid" && gridViews.some((gridView) => gridView.id === view.gridViewId) ? view.gridViewId : undefined;
  const [mountedGridViews, setMountedGridViews] = useState<{ repoKey: string; ids: string[] }>({ repoKey: "", ids: [] });
  useLayoutEffect(() => {
    if (!repoKey || !activeGridViewId) return;
    setMountedGridViews((current) => {
      const ids = current.repoKey === repoKey ? current.ids : [];
      if (ids.includes(activeGridViewId)) return current.repoKey === repoKey ? current : { repoKey, ids };
      return { repoKey, ids: [...ids, activeGridViewId] };
    });
  }, [activeGridViewId, repoKey]);
  const mountedGridViewIds = mountedGridViews.repoKey === repoKey ? mountedGridViews.ids : [];
  const keptGridViews = gridViews.filter((gridView) => gridView.id === activeGridViewId || mountedGridViewIds.includes(gridView.id));

  // biome-ignore lint/correctness/useExhaustiveDependencies: view.kind catches Back returning to a tab that has gone
  useEffect(() => {
    if (!appConfig) return;
    setView((current) => {
      // A tab that goes away while it is open (Team, or the Canvas experiment turned off) sends you to Chat.
      if (current.kind === "team" && !showTeam) return { kind: "chat" };
      if (current.kind !== "grid") return current;
      return gridViews.length ? resolveGridTopLevelRoute(current, gridViews) : { kind: "chat" };
    });
  }, [appConfig, gridViews, showTeam, view.kind]);

  const navRef = useRef<BoardNav | null>(null);
  const registerNav = useCallback((n: BoardNav | null) => {
    navRef.current = n;
  }, []);

  const daemon = useDaemonStatus(appConfig?.active_repo ?? "");
  const activeRepoKey = appConfig?.active_repo ?? "";
  useEffect(() => setRevealRepo(activeRepoKey), [activeRepoKey]);
  const remoteStates = useMemo(() => Object.fromEntries(remoteHosts.hosts.map((host) => [host.host_id, host.state])), [remoteHosts.hosts]);
  // Settings reports host refresh failures by id; the configured labels are what the user knows.
  const remoteHostLabels = useMemo(() => {
    const labels: Record<string, string> = {};
    for (const [hostId, host] of Object.entries(appConfig?.remote_hosts ?? {})) labels[hostId] = host.label;
    return labels;
  }, [appConfig?.remote_hosts]);
  const mcp = useMcpStatus();
  const noticeRepos = useMemo(() => [...new Set(appConfig?.known_repos ?? [])], [appConfig?.known_repos]);
  const noticeSnapshot = useSessionNoticeSnapshot(noticeRepos, Boolean(appConfig?.active_repo));
  useDockBadgeCount(noticeSnapshot.rows, appConfig?.global?.notifications, noticeSnapshot.loaded);
  const isFullscreen = useWindowFullscreen();

  const clearDrawerUi = useCallback(() => {
    drawerGeneration.current += 1;
    drawerRef.current = null;
    setDrawerOpen(false);
    setDrawer(null);
  }, []);

  // Every tab-list change composes from the ref, which is advanced synchronously, so two
  // exits (or a create and an exit) in one batch cannot overwrite each other from a stale
  // render. The kill side effects stay outside, in the callers.
  const updateDrawer = useCallback((fn: (handle: DrawerHandle) => DrawerHandle | null) => {
    const handle = drawerRef.current;
    if (!handle) return;
    const next = fn(handle);
    drawerRef.current = next;
    setDrawer(next);
  }, []);
  const removeDrawerTab = useCallback(
    (id: string) => {
      const handle = drawerRef.current;
      if (!handle) return;
      if (drawerAfterClose(handle, id) === null) clearDrawerUi();
      else updateDrawer((h) => drawerAfterClose(h, id));
    },
    [clearDrawerUi, updateDrawer],
  );

  const drawerIds = (claimInFlight = true) => {
    const ids = drawerRef.current?.tabs.map((tab) => tab.id) ?? [];
    const pending = inFlightDrawerId.current;
    if (pending && !ids.includes(pending)) ids.push(pending);
    if (claimInFlight) inFlightDrawerId.current = null;
    return ids;
  };

  const beginRepoSwitch = () => {
    repoSwitchDepth.current += 1;
  };
  const endRepoSwitch = () => {
    repoSwitchDepth.current -= 1;
    if (repoSwitchDepth.current > 0) return;
    repoSwitchDepth.current = 0;
    const waiters = repoSwitchWaiters.current;
    repoSwitchWaiters.current = [];
    for (const release of waiters) release();
  };
  const waitForRepoSwitch = () => {
    if (repoSwitchDepth.current === 0) return Promise.resolve();
    return new Promise<void>((resolve) => {
      repoSwitchWaiters.current.push(resolve);
    });
  };

  // A tab leaves the drawer only once its shell is confirmed stopped (kill acknowledged, or
  // an independently observed exit). Otherwise the handle stays so the user can retry.
  const stopDrawerTab = useCallback(async (id: string): Promise<boolean> => {
    try {
      await killSession((await ipc.readAppConfig()).active_repo, id, "");
      return true;
    } catch {
      try {
        const state = (await observationNow((await ipc.readAppConfig()).active_repo, "", id)).lifecycle.state;
        return state !== "live" && state !== "never_started";
      } catch {
        return false;
      }
    }
  }, []);

  const reportStuck = (ids: string[]) => {
    const handle = drawerRef.current;
    const names = ids.map((id) => handle?.tabs.find((tab) => tab.id === id)?.ordinal ?? id).join(", ");
    toast.error(`Couldn't stop terminal ${names}. It may still be running; close it again to retry.`);
  };

  const killDrawer = useCallback(async () => {
    const ids = drawerIds();
    // A create still in flight must not land in a drawer that is being killed.
    drawerGeneration.current += 1;
    const stuck: string[] = [];
    for (const id of ids) {
      if (await stopDrawerTab(id)) removeDrawerTab(id);
      else stuck.push(id);
    }
    if (stuck.length > 0) reportStuck(stuck);
  }, [stopDrawerTab, removeDrawerTab]);

  const addDrawerTab = useCallback(async () => {
    if (creatingDrawer.current) return;
    const repoAtCreate = appConfigRef.current?.active_repo;
    if (!repoAtCreate) return;
    creatingDrawer.current = true;
    setDrawerCreating(true);
    const generation = drawerGeneration.current;
    try {
      const meta = await createDrawerTerminal(repoAtCreate);
      inFlightDrawerId.current = meta.id;
      while (repoSwitchDepth.current > 0) await waitForRepoSwitch();
      if (drawerGeneration.current !== generation || inFlightDrawerId.current !== meta.id) {
        if (inFlightDrawerId.current === meta.id) {
          inFlightDrawerId.current = null;
          try {
            await killSession(repoAtCreate, meta.id, "");
          } catch {
            // The id belongs to the repo that created it, which may no longer be active.
          }
        }
        return;
      }
      inFlightDrawerId.current = null;
      const cwd = meta.worktree || repoAtCreate;
      const current = drawerRef.current;
      const nextOrdinal = current?.nextOrdinal ?? 1;
      const tab = { id: meta.id, ordinal: nextOrdinal, cwd };
      const next = { tabs: [...(current?.tabs ?? []), tab], activeId: meta.id, nextOrdinal: nextOrdinal + 1 };
      drawerRef.current = next;
      setDrawer(next);
      setDrawerOpen(true);
    } catch (e) {
      toast(String(e), "error");
    } finally {
      creatingDrawer.current = false;
      setDrawerCreating(false);
    }
  }, []);

  const closeDrawerTab = useCallback(
    async (id: string) => {
      if (!drawerRef.current?.tabs.some((tab) => tab.id === id)) return;
      if (await stopDrawerTab(id)) removeDrawerTab(id);
      else reportStuck([id]);
    },
    [stopDrawerTab, removeDrawerTab],
  );

  const selectDrawerTab = useCallback((id: string) => updateDrawer((handle) => (handle.tabs.some((tab) => tab.id === id) ? { ...handle, activeId: id } : handle)), [updateDrawer]);

  useEffect(() => {
    ipc
      .getName()
      .then(setProductName)
      .catch(() => {});
    ipc
      .getVersion()
      .then(setAppVersion)
      .catch(() => {});
    ipc
      .readAppConfig()
      .then(migrateLegacyOnboarding)
      .then((cfg) => {
        const normalized = applyAppearance(cfg.appearance);
        setAppConfig({ ...cfg, appearance: normalized });
        // With no repo the setup screen is shown instead; onboarding follows it once a repo is open.
        const wizardOpens = Boolean(cfg.active_repo) && !isHostOnboarded(cfg, cfg.active_repo);
        // Also during onboarding and before a repository is picked: a new user lands on the startup view, Home on a new install.
        // Onboarding does not draw over Playbooks and the setup screen must not mount it, so there that startup view opens on Tasks.
        const startup = resolveStartupView(normalized.startup_view, cfg.global);
        setView((wizardOpens || !cfg.active_repo) && startup.kind === "playbooks" ? { kind: "list" } : startup);
        if (wizardOpens) setOnboardingOpen(true);
        if (shouldAskTelemetryConsent(cfg.global?.telemetry)) {
          // Never on top of the wizard: the prompt is deferred until onboarding finishes.
          if (wizardOpens || !cfg.active_repo) telemetryUnpromptedRef.current = true;
          else promptTelemetryConsent();
        }
      })
      .catch((e) => {
        setRepoErr(String(e));
        const appearance = applyAppearance(DEFAULT_APPEARANCE);
        setAppConfig({ active_repo: "", known_repos: [], appearance });
      });
  }, []);

  // Names reach every list through the streams; a task rename only needs the keyed views to remount.
  const onNameCommitted = useCallback((change: NameCommit) => {
    if (change.kind === "task") setReloadNonce((value) => value + 1);
  }, []);

  const refreshBoards = () => setReloadNonce((n) => n + 1);

  const appearance = appConfig?.appearance ?? DEFAULT_APPEARANCE;
  const chatViewVisibility = useMemo(() => chatVisibilityFromAppearance(appearance.ava_chat ?? {}), [appearance.ava_chat]);
  const isDev = isDevelopmentProductName(productName);
  const update = useUpdateStatus({ enabled: !isDev });
  const onAppearanceChange = (next: AppearancePrefs) => {
    const normalized = applyAppearance(next);
    setAppConfig((cfg) => (cfg ? { ...cfg, appearance: normalized } : { active_repo: "", known_repos: [], appearance: normalized }));
  };
  const onNotificationsChange = useCallback((notifications: NotificationPrefs) => {
    setAppConfig((cfg) => (cfg?.global ? { ...cfg, global: { ...cfg.global, notifications } } : cfg));
  }, []);

  // The backend reserves the candidate and writes the config. Only after that switch succeeds are the old repo's drawer shells
  // stopped (in the daemon that made them; a refusal is ignored, the shell is then left running) and the drawer UI cleared.
  // Do not claim the in-flight id here: a thrown switch must still be able to insert it.
  const switchActiveRepo = async (path: string): Promise<AppConfig> => {
    const previousRepo = appConfigRef.current?.active_repo;
    beginRepoSwitch();
    const drawerSessionIds = drawerIds(false);
    try {
      const cfg = await ipc.setActiveRepo(path);
      if (cfg.active_repo !== previousRepo) {
        if (previousRepo) for (const id of drawerSessionIds) void killSession(previousRepo, id, "").catch(() => undefined);
        clearDrawerUi();
      }
      return { ...cfg, appearance: applyAppearance(cfg.appearance) };
    } finally {
      endRepoSwitch();
    }
  };

  // A repository or all-repos switch keeps the page. A page bound to one task
  // or session cannot follow, so it zooms out to the task list.
  const viewAfterScopeChange = (current: View): View => {
    if (!isPrimaryTab(current.kind)) return { kind: "list" };
    if (current.kind === "grid" && gridViews.some((gridView) => gridView.id === current.gridViewId) === false) {
      return gridViews[0] ? { kind: "grid", gridViewId: gridViews[0].id } : { kind: "chat" };
    }
    return current;
  };

  // `connected` is the remote modal vouching for its host: the polled state lags a fresh connect.
  const setRepo = async (path: string, connected = false): Promise<boolean> => {
    const p = path.trim();
    if (!p) return false;
    setRepoErr("");
    // A remote repo whose host is not connected reconnects first, then opens.
    const remote = parseRemoteRepo(p);
    if (remote && !connected && remoteStates[remote.hostId] !== "connected") {
      setRemoteDialog({ kind: "reconnect", hostId: remote.hostId, repoKey: p });
      return false;
    }
    if (!(await confirmSettingsDraftLoss())) return false;
    try {
      const cfg = await switchActiveRepo(p);
      const target = viewAfterScopeChange(viewRef.current);
      settingsPromptDirtyRef.current = false;
      setAppConfig(cfg);
      setScope("active");
      setView(target, { confirmed: true });
      // A host just connected (set up or reconnected) whose daemon another version started: offer the restart now, not only
      // as the banner it would otherwise wait behind.
      if (remote && connected) void offerRemoteRestart(p);
      return true;
    } catch (e) {
      setRepoErr(String(e));
      return false;
    }
  };

  const offerRemoteRestart = async (key: string) => {
    const conflict = (await ipc.daemonStatus().catch(() => null))?.conflict;
    if (conflict?.repo === key && (await restartRemoteDaemon(conflict))) daemon.refresh();
  };

  const selectRepoValue = (value: string) => {
    if (value === ALL_REPOS) {
      void (async () => {
        if (!(await confirmSettingsDraftLoss())) return;
        // Scope-only change: active_repo unchanged → do not kill drawer.
        const target = viewAfterScopeChange(viewRef.current);
        settingsPromptDirtyRef.current = false;
        setRepoErr("");
        setScope("all");
        setView(target, { confirmed: true });
      })();
      return;
    }
    void setRepo(value);
  };

  // Drawer shells outlive a normal quit (the daemon keeps the pty) but their tabs are only React state, so an empty
  // drawer first puts the still-running ones back as tabs (#184). Resolves false when there is nothing to restore and a
  // new shell should be created.
  const restoreDrawerTabs = async (): Promise<boolean> => {
    if (creatingDrawer.current) return true;
    const repo = appConfigRef.current?.active_repo;
    if (!repo) return true;
    creatingDrawer.current = true;
    setDrawerCreating(true);
    const generation = drawerGeneration.current;
    try {
      const shells = await liveDrawerShellsNow(repo);
      while (repoSwitchDepth.current > 0) await waitForRepoSwitch();
      // Switched meanwhile: the shells belong to the previous repo. Drop the list; never kill.
      if (drawerGeneration.current !== generation || appConfigRef.current?.active_repo !== repo) return true;
      if (shells.length === 0) return false;
      const tabs = shells.map((meta, i) => ({ id: meta.id, ordinal: i + 1, cwd: meta.worktree || repo }));
      const next = { tabs, activeId: tabs[0].id, nextOrdinal: tabs.length + 1 };
      drawerRef.current = next;
      setDrawer(next);
      setDrawerOpen(true);
      return true;
    } finally {
      creatingDrawer.current = false;
      setDrawerCreating(false);
    }
  };

  const toggleTerminalDrawer = async () => {
    if (!appConfigRef.current?.active_repo) return;
    if (drawerOpen) {
      setDrawerOpen(false);
      return;
    }
    if (drawerRef.current) {
      setDrawerOpen(true);
      return;
    }
    if (!(await restoreDrawerTabs())) await addDrawerTab();
  };

  const switchTop = (kind: Tab, opts?: { instant?: boolean; gridViewId?: string }) => {
    setNavInstant(Boolean(opts?.instant));
    if (kind === "playbooks" && view.kind !== "playbooks") playbooksReturnView.current = view;
    if (kind === "grid") {
      const gridViewId = opts?.gridViewId ?? gridViews[0]?.id;
      if (!gridViews.some((gridView) => gridView.id === gridViewId)) return;
      setView({ kind: "grid", gridViewId });
      return;
    }
    if (kind === "team" && !showTeam) {
      setView({ kind: "chat" });
      return;
    }
    // Changing views never changes the repo scope; the header shows the active repo while Settings is open.
    if (kind === "chat") setChatActivation((n) => n + 1);
    setView({ kind });
  };

  const openSettings = (section?: SettingsSectionKey, opts?: { instant?: boolean }) => {
    setNavInstant(Boolean(opts?.instant));
    setView({ kind: "settings", section });
  };

  const openBoardTask = async (task: BoardTask, artifact?: string) => {
    if (!appConfig || !(await confirmSettingsDraftLoss())) return;
    setRepoErr("");
    try {
      if (task.repo_path !== appConfig.active_repo) {
        setAppConfig(await switchActiveRepo(task.repo_path));
      }

      if (task.draft && !task.archived) {
        setView({ kind: "create", from: view, draft: task }, { confirmed: true });
      } else {
        setView({ kind: "task", slug: task.slug, repoPath: task.repo_path, from: view, initialTask: task, artifact }, { confirmed: true });
      }
    } catch (e) {
      setRepoErr(String(e));
    }
  };

  const openRelatedTask = async (relatedSlug: string, relatedRepoPath?: string) => {
    if (!appConfig || !(await confirmSettingsDraftLoss())) return;
    const target = relatedRepoPath || appConfig.active_repo;
    setRepoErr("");
    try {
      if (target !== appConfig.active_repo) {
        setAppConfig(await switchActiveRepo(target));
      }
      setView(
        {
          kind: "task",
          slug: relatedSlug,
          repoPath: target,
          from: view.kind === "task" ? { ...view, repoPath: view.repoPath || appConfig.active_repo } : view,
        },
        { confirmed: true },
      );
    } catch (e) {
      setRepoErr(String(e));
    }
  };

  const openTaskSession = async ({
    repoPath,
    taskSlug,
    session,
    from,
    intent,
    resumeToken,
    confirmed = false,
  }: {
    repoPath: string;
    taskSlug: string;
    session: Pick<SessionMeta, "id" | "worktree" | "phase" | "harness" | "model" | "playbook" | "generic">;
    from: View;
    intent?: "attach" | "spawn" | "resume" | "history";
    resumeToken?: string;
    /** The same explicit pre-confirmed option `setView` takes: the caller already resolved the draft question. */
    confirmed?: boolean;
  }) => {
    if (!appConfig || !session.worktree) return;
    if (!confirmed && viewRef.current.kind === "settings" && settingsPromptDirtyRef.current && !(await confirmSettingsDraftLoss())) return;
    setRepoErr("");
    try {
      if (repoPath !== appConfig.active_repo) {
        setAppConfig(await switchActiveRepo(repoPath));
      }
      const acknowledged = markSessionNotificationRead(repoPath, taskSlug, session.id).catch((error) => setRepoErr(String(error)));
      // A handoff inside the open session must not redirect a later manual selection when its acknowledgment returns.
      if (view.kind !== "session") await acknowledged;
      // The draft question is resolved by here (the pre-check above), so this is the pre-confirmed path.
      setView(
        {
          kind: "session",
          id: session.id,
          cwd: session.worktree,
          taskSlug,
          phase: session.phase,
          harness: session.harness,
          model: session.model,
          playbook: session.playbook,
          generic: session.generic,
          intent,
          resumeToken,
          from,
        },
        { confirmed: true },
      );
    } catch (error) {
      setRepoErr(String(error));
    }
  };

  const openActiveTaskSession = (task: BoardTask, session: TaskActivitySession) => {
    void openTaskSession({ repoPath: task.repo_path, taskSlug: task.slug, session, from: view });
  };

  const openSessionItem = (item: SessionListItem) => {
    void openTaskSession({
      repoPath: item.repo_path,
      taskSlug: item.task_slug,
      session: item,
      from: view,
    });
  };

  const createSessionFromTask = async (task: BoardTask, choice: SessionTypeChoice, harness: string, model: string, prompt?: string) => {
    if (!appConfig || !task.worktree || !(await confirmSettingsDraftLoss())) return;
    setRepoErr("");
    if (task.repo_path !== appConfig.active_repo) {
      setAppConfig(await switchActiveRepo(task.repo_path));
    }
    const reply =
      choice.kind === "existing"
        ? await startSession(task.repo_path, task.slug, choice.session_id)
        : await createSession(task.repo_path, {
            task_slug: task.slug,
            target: choice.kind === "primary" ? choice : { kind: "auxiliary", harness, model, prompt },
            ...(choice.kind === "primary" ? { launch_override: { harness, model }, prompt_extra: prompt } : {}),
            start: true,
          });
    if (reply.start !== "started") toast(`Session ${reply.start}`);
    const targetTaskView: View = view.kind === "createSession" ? { kind: "task", slug: task.slug, repoPath: task.repo_path, from: view.from } : view;
    if (reply.start !== "started") {
      setView(targetTaskView, { confirmed: true });
      return;
    }
    await openTaskSession({
      repoPath: task.repo_path,
      taskSlug: task.slug,
      session: reply.session,
      from: targetTaskView,
      intent: "attach",
      confirmed: true,
    });
  };

  const openSetup = (tab: SetupTab = "local") => {
    setRepoErr("");
    setSetupTab(tab);
  };

  const openOnboarding = () => {
    // Onboarding does not draw over the Playbooks page.
    if (viewRef.current.kind === "playbooks") switchTop("list", { instant: true });
    setOnboardingOpen(true);
  };

  const closeOnboarding = () => {
    setOnboardingOpen(false);
    if (!telemetryUnpromptedRef.current) return;
    telemetryUnpromptedRef.current = false;
    setConsentPending(true);
    // Let the workspace paint first so the question lands on the board, not mid-transition.
    window.clearTimeout(telemetryPromptTimerRef.current);
    telemetryPromptTimerRef.current = window.setTimeout(() => {
      void promptTelemetryConsent().finally(() => setConsentPending(false));
    }, TELEMETRY_PROMPT_DELAY_MS);
  };

  /** Offer to add what is in a folder whose Git history has no files yet. Null when there was nothing to offer. */
  const offerFiles = async (repo: string): Promise<boolean | null> => {
    const found = await listFirstFilesForRepo(repo);
    if (!found.rows.length && !found.unlisted) return null;
    const added = await new Promise<boolean>((done) => setFilesOffer({ repo, found, done }));
    setFilesOffer(null);
    return added;
  };

  // The setup screen picked a repo: open it, and run onboarding there when its host has not run it.
  const openFromSetup = async (key: string, hostConnected: boolean, start?: ProjectStart): Promise<boolean> => {
    setOpeningFromSetup(true);
    try {
      if (!(await setRepo(key, hostConnected))) return false;
      // A project opens without this too, and an SSH host can run a daemon from before the call.
      const added = await offerFiles(key).catch(() => undefined);
      setSetupTab(null);
      const hosts = await ipc.listHosts().catch(() => []);
      const entry = hosts.find((candidate) => candidate.host_id === (machineOf(key) || "local"));
      if (entry && !entry.onboarded) {
        // Picking the same project again from the list keeps what is known about it.
        const known = start ?? readProjectStart(key) ?? undefined;
        const settled = added || (added === null && known === "git");
        saveProjectStart(key, settled ? undefined : added === false ? "git" : known);
        openOnboarding();
      } else if (entry && onboardingOpen) closeOnboarding();
      return true;
    } finally {
      setOpeningFromSetup(false);
    }
  };

  // B4 / #132: closing a repo releases ownership — its daemon is stopped, its alineryd lock
  // and its GUI lock are dropped, so a closed repo can never keep serving with no UI left
  // to reach it. That ends live sessions, so it is confirmed here with the count first;
  // cancel changes nothing at all (no config write, no daemon call).
  const removeRepo = async (path: string) => {
    const wasActive = path === appConfig?.active_repo;
    // The unsaved-draft question is asked first: cancelling it stops here, before the user
    // commits to the removal flow, so nothing must be restarted after a second dialog.
    // Once removal starts, configuration replacement and the follow-on repository
    // switch cannot be undone by the central view guard. Decide while nothing changed.
    if (wasActive && !(await confirmSettingsDraftLoss())) return;
    if (isRemoteRepo(path)) {
      const choice = await askConfirm({
        title: `Remove ${repoName(path)}?`,
        body: "It is removed from this list. Its daemon and every session keep running on the host, and you can add it again later to pick them back up. Files are untouched.",
        choices: [
          { key: "remove", label: "Remove, leave sessions running" },
          { key: "cancel", label: "Cancel", tone: "ghost" },
        ],
      });
      if (choice !== "remove") return;
      setRepoErr("");
      try {
        const cfg = await ipc.removeRemoteRepoKeepRunning(path);
        setAppConfig({ ...cfg, appearance: applyAppearance(cfg.appearance) });
        if (wasActive) {
          setScope("active");
          setView({ kind: "list" }, { confirmed: true });
          if (cfg.known_repos.length > 0) await setRepo(cfg.known_repos[0]);
        }
        toast(`Removed ${repoName(path)}`, "success");
      } catch (e) {
        setRepoErr(String(e));
      }
      return;
    }
    const live = await liveSessions(path);
    const ok = await confirmDanger(
      `Remove ${repoName(path)}?`,
      <>
        <p>Its session daemon is stopped and the repo is removed from the list. Files on disk are untouched.</p>
        {live > 0 && (
          <p className="confirm-loss">
            {live} live session{live === 1 ? "" : "s"} {live === 1 ? "is" : "are"} killed. In-flight harness work is lost and cannot be recovered.
          </p>
        )}
      </>,
      "Remove repository",
    );
    if (!ok) return;
    setRepoErr("");
    try {
      if (wasActive) await killDrawer();
      const cfg = await ipc.removeRepo(path);
      setAppConfig({ ...cfg, appearance: applyAppearance(cfg.appearance) });
      if (wasActive) {
        setScope("active");
        setView({ kind: "list" }, { confirmed: true });
        if (cfg.known_repos.length > 0) await setRepo(cfg.known_repos[0]);
      }
      toast(`Closed ${repoName(path)}`, "success");
    } catch (e) {
      setRepoErr(String(e));
    }
  };

  // Quitting alinery is the other way to strand work. `alineryd` deliberately outlives the app,
  // which is right for "I'll be back in a minute" and wrong for "I'm done" — a daemon with
  // no UI left to reach it is exactly the orphan this ticket is about. So the close button
  // asks, once, and both answers are legitimate: leaving them running is still the default
  // and calls nothing.
  //
  // Registering a `tauri://close-requested` listener makes tauri prevent the close for us
  // (manager/window.rs: `has_js_listener` ⇒ `prevent_close`), so this handler owns the
  // window's fate and must `destroy()` — `close()` would just re-enter here.
  //
  // Cmd+Q is NOT covered: macOS `applicationWillTerminate` reaches tao after the decision
  // is made (there is no `applicationShouldTerminate` hook), so it keeps the old behaviour
  // — leave everything running, which is the safe direction.
  useEffect(() => {
    const win = ipc.getCurrentWindow();
    const unlisten = win.onCloseRequested(async (event) => {
      event.preventDefault();
      const repos = appConfigRef.current?.known_repos ?? [];
      if (repos.length > 0) {
        const counts = await Promise.all(repos.map(liveSessions));
        const total = quitLossCount(repos, counts);
        const rows = quitRows(repos, counts);
        const choice = await askConfirm({
          title: "Quit Alinery",
          body: (
            <>
              <p>Session daemons keep running after Alinery quits, so harnesses stay alive and reattach on the next launch.</p>
              <ul className="confirm-list">
                {rows.map(({ repo, text }) => (
                  <li key={repo}>
                    <span className="confirm-repo">{repoName(repo)}</span>
                    <span className="dim">{text}</span>
                  </li>
                ))}
              </ul>
              <p className="dim">
                Closing every repo stops each daemon and releases its locks — nothing is left running in the background.
                {repos.some(isRemoteRepo) && " Remote repositories are only disconnected: their sessions keep running on the host."}
                {total > 0 && (
                  <span className="confirm-loss">
                    {" "}
                    {total} live session{total === 1 ? "" : "s"} would be killed and in-flight work lost.
                  </span>
                )}
              </p>
            </>
          ),
          choices: [
            { key: "leave", label: "Quit, leave sessions running" },
            { key: "stop", label: "Quit & close all repos", tone: "danger" },
            { key: "cancel", label: "Cancel", tone: "ghost" },
          ],
          // Never autoFocus the destructive "close all" path — Enter leaves sessions running.
          defaultKey: "leave",
        });
        if (choice === "cancel") return;
        if (choice === "stop") {
          try {
            await ipc.closeAllRepos();
          } catch (e) {
            // close_all_repos is fail-closed per repo: a daemon that would not stop is
            // still running, and quitting silently would leave the user believing they
            // had torn everything down. Say so, and let them decide — cancelling here is
            // the only way back to a window that can still stop those sessions.
            console.error("close_all_repos", e);
            const quitAnyway = await confirmDanger(
              "Some repositories did not close",
              <>
                <p>{String(e)}</p>
                <p className="dim">
                  Those daemons and their sessions are still running. Quitting now leaves them with no window to reach them — you can stop them from Settings → Chat instead.
                </p>
              </>,
              "Quit anyway",
            );
            if (!quitAnyway) {
              // Back to the window — so lift the quit latch close_all_repos set. It
              // suppresses daemon attach and the 5s poller, and leaving it on would hand
              // them a window that cannot reopen the repos that did close, nor recover
              // the surviving daemons this dialog just told them to go stop by hand.
              await ipc.cancelQuit().catch((err) => console.error("cancel_quit", err));
              return;
            }
          }
        }
      }
      await win.destroy();
    });
    return () => {
      void unlisten.then((u) => u());
    };
  }, []);

  // ⌘G cycles the appearance mode; the persisted config keeps it across launches.
  const cycleAppearance = () => {
    const order: AppearanceMode[] = ["system", "light", "dark"];
    const mode = order[(order.indexOf(appearance.mode ?? "system") + 1) % order.length];
    const next = { ...appearance, mode };
    onAppearanceChange(next);
    // No success toast: the theme changes on screen, which is the confirmation.
    // A failed write is the one case the screen and disk disagree, so it reports.
    ipc.writeAppearance(next).catch((e) => toast(`Couldn't save appearance: ${String(e)}`, "error"));
  };

  // The in-app upgrader stops every session daemon on purpose — the running bundle has
  // to be dead before it can be replaced (docs/architecture/self-update.md) — so it warns
  // with the same loss-of-work grammar as the quit dialog above before doing anything.
  // "Not now" is the default answer; Enter never starts an upgrade.
  const onUpgrade = async () => {
    const release = update.status.available;
    if (!release) return;
    const repos = appConfig?.known_repos ?? [];
    const counts = await Promise.all(repos.map(liveSessions));
    const total = counts.reduce((a, b) => a + b, 0);
    const choice = await askConfirm({
      title: `Upgrade to ${release.version}?`,
      body: (
        <>
          <p>Upgrading quits Alinery and stops every session daemon — siblings too, via the installer's own quiet-machine gate — so the app bundle can be replaced.</p>
          {repos.length > 0 && (
            <ul className="confirm-list">
              {repos.map((repo, i) => (
                <li key={repo}>
                  <span className="confirm-repo">{repoName(repo)}</span>
                  <span className="dim">
                    {counts[i]} live session{counts[i] === 1 ? "" : "s"}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {total > 0 && (
            <p className="confirm-loss">
              {total} live session{total === 1 ? "" : "s"} would be killed and in-flight work lost.
            </p>
          )}
        </>
      ),
      choices: [
        { key: "upgrade", label: `Upgrade to ${release.version} & restart`, tone: "danger" },
        { key: "download", label: "Download only" },
        { key: "cancel", label: "Not now", tone: "ghost" },
      ],
      defaultKey: "cancel",
    });
    if (choice === "cancel") return;
    setUpdating(true);
    try {
      const staged = await ipc.downloadUpdate(release.version);
      if (choice === "download") {
        toast.success(`Downloaded to ${staged.scratch_dir}`);
        try {
          await ipc.revealItemInDir(staged.scratch_dir);
        } catch (e) {
          toast.error(`Couldn't reveal ${staged.scratch_dir}: ${String(e)}`);
        }
      } else {
        await ipc.applyUpdate(release.version);
        await ipc.getCurrentWindow().destroy();
      }
    } catch (e) {
      toast.error(`Couldn't update: ${String(e)}`);
    } finally {
      setUpdating(false);
    }
  };

  /** The session view: a page of its own from the session list, or a tab of the task view (`embedded`). */
  const sessionViewFor = (
    repoPath: string,
    s: Pick<Extract<View, { kind: "session" }>, "id" | "cwd" | "taskSlug" | "phase" | "harness" | "model" | "playbook" | "intent" | "resumeToken">,
    from: View,
    nav: {
      onBack: () => void;
      embedded?: boolean;
      bare?: SessionBare;
      active?: boolean;
      onOpenPath?: (target: string, keep?: boolean) => void;
      onOpenSession?: (session: SessionMeta, intent?: "history" | "attach") => void;
    },
  ) => {
    const draftKey = sessionMessageDraftKey(repoPath, s.taskSlug, s.id);
    return (
      <SessionView
        key={JSON.stringify([repoPath, s.taskSlug, s.id])}
        id={s.id}
        cwd={s.cwd}
        taskSlug={s.taskSlug}
        repoPath={repoPath}
        phase={s.phase}
        harness={s.harness}
        model={s.model}
        playbook={s.playbook}
        intent={s.intent}
        resumeToken={s.resumeToken}
        messageDraft={sessionMessageDrafts.get(draftKey) ?? EMPTY_SESSION_MESSAGE_DRAFT}
        onMessageDraftChange={(draft) => {
          setSessionMessageDrafts((current) => {
            const next = new Map(current);
            next.set(draftKey, draft);
            return next;
          });
        }}
        onStartReviewHandoff={(source) => setView({ kind: "reviewHandoff", from, source: { ...source, source_repo_path: repoPath } })}
        onOpenRelatedTask={openRelatedTask}
        appearance={appearance}
        onAppearanceChange={onAppearanceChange}
        onDiagramZoomOpenChange={setDiagramZoomOpen}
        onNameCommitted={onNameCommitted}
        onBack={nav.onBack}
        embedded={nav.embedded}
        bare={nav.bare}
        active={nav.active}
        // Following moves the app from page to page, and Home is not one of them.
        follow={from.kind === "home" ? undefined : sessionFollow}
        onOpenSession={
          nav.onOpenSession ?? ((session, intent) => void openTaskSession({ repoPath, taskSlug: s.taskSlug, session, intent, from: from.kind === "session" ? from.from : from }))
        }
        onOpenPath={nav.onOpenPath}
        onStartFresh={() => {
          setView({ kind: "createSession", from, initialTask: { repo_path: repoPath, slug: s.taskSlug } });
        }}
      />
    );
  };

  /** The task view: the task page, or (with `pane`) a task opened beside a chat. */
  const taskDetailFor = (
    repoPath: string,
    slug: string,
    from: View,
    opts: { initialTask?: Extract<View, { kind: "task" }>["initialTask"]; created?: boolean; artifact?: string; onBack: () => void; pane?: { onFullView: () => void } },
  ) => (
    <TaskDetail
      key={`task:${repoPath}:${slug}`}
      slug={slug}
      initialTask={opts.initialTask}
      created={opts.created}
      artifact={opts.artifact}
      repoPath={repoPath}
      knownRepos={appConfig?.known_repos}
      sessionSort={taskSessionSort}
      onSessionSortChange={onTaskSessionSortChange}
      onNameCommitted={onNameCommitted}
      onBack={opts.onBack}
      pane={opts.pane}
      renderSession={(target, { onClose, onOpenPath, active, onOpenSession, bare }) => (
        <Suspense fallback={<LoadingState label="Opening session…" />}>
          {sessionViewFor(repoPath, target, from, {
            onBack: onClose,
            embedded: true,
            bare,
            active,
            onOpenPath: target.taskSlug === slug ? onOpenPath : undefined,
            onOpenSession,
          })}
        </Suspense>
      )}
      onNewSession={() =>
        setView({
          kind: "createSession",
          from,
          initialTask: { repo_path: repoPath, slug },
        })
      }
      onOpenRelatedTask={openRelatedTask}
      onDuplicate={(task) => duplicateTask({ repoPath: appConfig?.active_repo ?? repoPath, sourceSlug: task.slug })}
      duplicating={busy === "duplicate"}
      // A task beside a chat leaves the board keys to the chat.
      registerNav={opts.pane ? noNav : registerNav}
      appearance={appearance}
      onAppearanceChange={onAppearanceChange}
      onDiagramZoomOpenChange={setDiagramZoomOpen}
    />
  );

  const goBack = () => {
    if (searchOpen) {
      setSearchOpen(false);
      return;
    }
    const dest = view.kind === "playbooks" ? playbooksReturnView.current : "from" in view ? view.from : null;
    if (!dest) return;
    setNavInstant(true);
    const destRepo = dest.kind === "task" ? dest.repoPath : undefined;
    if (destRepo && appConfig && destRepo !== appConfig.active_repo) {
      void (async () => {
        if (!(await confirmSettingsDraftLoss())) return;
        setRepoErr("");
        try {
          setAppConfig(await switchActiveRepo(destRepo));
          setView(dest, { confirmed: true });
        } catch (e) {
          setRepoErr(String(e));
        }
      })();
      return;
    }
    setView(dest);
  };

  const completeOnboarding = () => {
    // The mark is for the host the repo lives on; with no repo yet, this computer.
    const repo = appConfigRef.current?.active_repo ?? "";
    markHostOnboarded(repo)
      .then(() => setAppConfig((latest) => (latest ? withHostOnboarded(latest, repo) : latest)))
      .catch((e) => setRepoErr(`Could not record that onboarding finished: ${e}`));
    closeOnboarding();
    switchTop("home");
  };

  const openPlaybookGuide = () => setGuideOpen(true);

  const openCreate = (initialPlaybook?: PlaybookRef, initialPreset?: Extract<View, { kind: "create" }>["initialPreset"], source?: ChatTaskTarget) => {
    setSearchOpen(false);
    if (taskMutationGuard.refuseIfBusy()) return;
    // Every task-creation entrypoint lands here. Paint the opening toast, then the
    // form. The form clears the toast on its first frame; catalog loading follows.
    const from = view;
    flushSync(() => setBusy("open-create"));
    void afterPaint().then(async () => {
      const opened = await setView({ kind: "create", from, initialPlaybook, initialPreset, initialRepo: source?.repoPath, initialBaseRef: source?.baseRef });
      if (!opened) setBusy((current) => (current === "open-create" ? null : current));
    });
  };

  const duplicateTask = async ({ repoPath, sourceSlug }: { repoPath: string; sourceSlug: string }) => {
    if (!appConfigRef.current) return;
    if (!taskMutationGuard.claim("duplicate")) return;
    const invocationView = view;
    flushSync(() => setBusy("duplicate"));
    await afterPaint();
    try {
      let created: CreateTaskResult;
      try {
        created = await duplicateTaskForRepo(repoPath, sourceSlug);
      } catch (e) {
        toast.error(`TASK DUPLICATION FAILED: ${e}`);
        return;
      }

      const { task } = created;
      if (!task) {
        toast.error(created.errors.map((error) => `${error.stage}: ${error.message}`).join("\n") || "Duplication did not create a task");
        return;
      }
      try {
        if (repoPath !== appConfigRef.current?.active_repo) {
          const config = await switchActiveRepo(repoPath);
          if (config.active_repo !== repoPath) throw new Error(`repository switch returned ${config.active_repo}`);
          appConfigRef.current = config;
          setAppConfig(config);
        }
        setScope("active");
        refreshBoards();
        const outcome = `Task duplicated: ${created.creation}; start ${created.start}${created.errors.length ? ` — ${created.errors.map((error) => error.message).join("; ")}` : ""}`;
        if (created.creation === "ready" && created.start !== "failed" && created.errors.length === 0) toast.success(outcome);
        else toast.error(outcome);
        setView({ kind: "task", slug: task.slug, repoPath, from: invocationView });
      } catch (e) {
        toast.error(`TASK DUPLICATED BUT NOT OPENED: ${repoPath}/${task.slug}: ${e}`);
      }
    } finally {
      taskMutationGuard.release();
      setBusy(null);
    }
  };

  // It stays mounted under the setup dialog: mounted again, it would open above it and hide why a project did not open.
  const onboardingVisible = Boolean(appConfig?.active_repo) && onboardingOpen && !settingUp && !(openingFromSetup && setupTab === null) && view.kind !== "playbooks";
  const overlayOpen = searchOpen || diagramZoomOpen || onboardingVisible || guideOpen || setupTab !== null || filesOffer !== null;
  // Avoid stuck overlayOpen after leaving task/session with zoom still flagged open.
  useEffect(() => {
    if (view.kind !== "task" && view.kind !== "session") setDiagramZoomOpen(false);
  }, [view.kind]);
  const board: "grid" | "list" | "sessions" | "notifications" | null =
    view.kind === "grid" ? "grid" : view.kind === "list" ? "list" : view.kind === "sessions" ? "sessions" : view.kind === "notifications" ? "notifications" : null;

  const hasRepo = Boolean(appConfig?.active_repo);

  useHotkeys({
    overlayOpen,
    isFullscreen,
    board,
    toggleSearch: () => {
      if (!hasRepo || onboardingVisible) return;
      setSearchOpen((open) => !open);
    },
    openCreate: () => {
      if (hasRepo) openCreate();
    },
    gridCount: gridViews.length,
    goList: () => {
      if (hasRepo) switchTop("list", { instant: true });
    },
    goGrid: (slot) => {
      const gridView = gridViews[slot];
      if (hasRepo && gridView) switchTop("grid", { instant: true, gridViewId: gridView.id });
    },
    goHome: () => {
      if (hasRepo) switchTop("home", { instant: true });
    },
    goChat: () => {
      if (hasRepo) switchTop("chat", { instant: true });
    },
    goNotifications: () => {
      if (hasRepo) switchTop("notifications", { instant: true });
    },
    goSettings: () => {
      if (hasRepo) openSettings(undefined, { instant: true });
    },
    archiveSelected: () => navRef.current?.archiveSelected(),
    duplicateSelected: () => navRef.current?.duplicateSelected(),
    openSelected: () => navRef.current?.openSelected(),
    toggleGlow: cycleAppearance,
    sync: () => {
      refreshBoards();
      toast("Syncing…");
    },
    back: goBack,
    moveRow: (d) => navRef.current?.moveRow(d),
    moveCol: (d) => navRef.current?.moveCol(d),
    toggleTerminalDrawer: () => {
      void toggleTerminalDrawer();
    },
    killTerminalDrawer: () => {
      void killDrawer();
    },
    toggleQuickChat: () => {
      if (!onboardingVisible) setQuickChatOpen((open) => !open);
    },
    focusQuickChat: () => !onboardingVisible && quickChatOpen && focusQuickChatComposer(),
  });

  // Actions call the same callbacks as their direct shortcuts.
  const pi = (Icon: typeof Play) => <Icon size={16} strokeWidth={1.5} aria-hidden="true" />;
  const action = (id: string, icon: ReactNode, title: string, hint: string, run: () => void, searchText = title): SearchItem => ({
    id: `action:${id}`,
    kind: "action",
    icon,
    title,
    detail: "",
    searchText,
    hint,
    run,
  });
  const actions: SearchItem[] = [
    ...(hasRepo
      ? [
          // Its old label's words still find it.
          action("run", pi(ArrowUpRight), "Open selected", `${commandKeyLabel()}↵`, () => navRef.current?.openSelected(), "Open selected run session"),
          action("new-task", pi(Plus), "New task", `${commandKeyLabel()}N`, openCreate),
          action("home", pi(House), "Go to Home", `${commandKeyLabel()}${trailingTabDigit(gridViews.length, "home")}`, () => switchTop("home", { instant: true })),
          action("chat", pi(MessageSquare), "Go to Chat", `${commandKeyLabel()}${trailingTabDigit(gridViews.length, "chat")}`, () => switchTop("chat", { instant: true })),
          ...gridViews.map((gridView, index) =>
            action(`grid-${gridView.id}`, pi(Grid3X3), `Go to ${gridView.name}`, gridViewShortcut(index), () => switchTop("grid", { instant: true, gridViewId: gridView.id })),
          ),
          action("tasks", pi(List), "Go to Tasks", `${commandKeyLabel()}${trailingTabDigit(gridViews.length, "tasks")}`, () => switchTop("list", { instant: true })),
          action("sessions", pi(SquareTerminal), "Go to Sessions", "", () => switchTop("sessions", { instant: true })),
          action("notifications", pi(Bell), "Go to Notifications", `${commandKeyLabel()}8`, () => switchTop("notifications", { instant: true })),
          action("settings", pi(SettingsIcon), "Open Settings", `${commandKeyLabel()}9`, () => openSettings(undefined, { instant: true })),
          ...SETTINGS_SECTIONS.map((section) =>
            action(`settings-${section.key}`, pi(SettingsIcon), `Open ${section.label} settings`, "", () => openSettings(section.key, { instant: true })),
          ),
          action("archive", pi(Archive), "Archive selected", `${commandKeyLabel()}E`, () => navRef.current?.archiveSelected()),
          action("duplicate", pi(Copy), "Duplicate selected", `${commandKeyLabel()}D`, () => navRef.current?.duplicateSelected()),
          action("sync", pi(RefreshCw), "Sync repo", `${commandKeyLabel()}⇧R`, () => {
            refreshBoards();
            toast("Syncing…");
          }),
          action("terminal", pi(Terminal), "Toggle terminal drawer", `${commandKeyLabel()}\``, () => void toggleTerminalDrawer()),
          action("quick-chat", pi(MessageSquare), "Toggle pinned chats", `${commandKeyLabel()}/`, () => setQuickChatOpen((open) => !open)),
          ...(quickChatOpen ? [action("quick-chat-focus", pi(MessageSquare), "Focus pinned chat", `${commandKeyLabel()}>`, () => focusQuickChatComposer())] : []),
          action("kill-terminal", pi(X), "Kill terminal drawer", `${commandKeyLabel()}⇧\``, () => void killDrawer()),
        ]
      : []),
    action("playbooks", pi(List), "Go to Playbooks", "", () => switchTop("playbooks", { instant: true })),
    ...(showTeam ? [action("team", pi(List), "Go to Team", "", () => switchTop("team", { instant: true }))] : []),
    action("onboarding-guide", pi(BookOpen), "How playbooks work", "", openPlaybookGuide),
    action("onboarding", pi(BookOpen), "Replay onboarding", "", openOnboarding),
    action("appearance", pi(SunMoon), "Cycle appearance (System, Light, Dark)", `${commandKeyLabel()}G`, cycleAppearance),
    action("add-repo", pi(FolderPlus), "Add repo", "", () => openSetup()),
  ];

  const searchItems: SearchItem[] = [
    ...actions,
    ...searchBoard.tasks.map((task) => ({
      id: `task:${task.repo_path}:${task.slug}`,
      kind: "task" as const,
      title: task.name,
      detail: [repoName(task.repo_path), task.branch, task.archived ? "Archived" : task.draft ? "Draft" : task.current_step_title].filter(Boolean).join(" · "),
      searchText: [task.slug, task.playbook, task.playbook_title, task.current_phase, task.current_column_title, task.linear_id, task.github_issue].join(" "),
      run: () => void openBoardTask(task),
    })),
    ...searchSessions.items
      .filter((session) => Boolean(session.task_worktree))
      .map((session) => ({
        id: `session:${session.repo_path}:${session.task_slug}:${session.id}`,
        kind: "session" as const,
        title: session.name || session.task_name,
        detail: [
          repoName(session.repo_path),
          session.task_name,
          session.subtask_manager ? session.subtask_name || session.subtask_slug || "Sub-task setup" : "",
          session.step_title || session.phase || "Session",
          session.harness,
          session.model,
          session.id,
        ]
          .filter(Boolean)
          .join(" · "),
        searchText: [
          session.task_name,
          session.subtask_name,
          session.subtask_slug,
          session.task_slug,
          session.playbook,
          session.playbook_title,
          session.phase,
          session.step_title,
          session.harness,
          session.model,
          session.id,
        ].join(" "),
        run: () => void openSessionItem(session),
      })),
  ];

  const chrome = (content: ReactNode, header?: ReactNode) => (
    <ChatSessionProvider>
      <>
        {manualProviderSetup && (
          <ProviderSetupDialog
            mode="manual"
            initialTab={manualProviderSetup.tab}
            preselect={manualProviderSetup.preselect}
            unsignedOpensAccounts={manualProviderSetup.tab === "models"}
            onPick={manualProviderSetup.onPick}
            onClose={() => setManualProviderSetup(null)}
          />
        )}
        {!manualProviderSetup && setupOffer && !deferSetupOffer && (
          <ProviderSetupDialog
            mode="auto"
            onClose={(reason) => {
              setSetupOffer(false);
              // Only a real dismissal is remembered. Self-closing because the install is already
              // set up must not suppress the offer if those credentials later go away.
              if (reason === "dismissed") {
                try {
                  localStorage.setItem(VINCULUM_SETUP_DISMISSED_KEY, "1");
                } catch {
                  /* nothing to do: the offer simply comes back next launch */
                }
              }
            }}
          />
        )}
        {setupTab !== null && appConfig && !settingUp && (
          <SetupScreen
            appConfig={appConfig}
            hosts={remoteHosts.hosts}
            initialTab={setupTab}
            repoError={repoErr}
            refreshHosts={remoteHosts.refresh}
            onOpen={openFromSetup}
            onRemoveRepo={removeRepo}
            onClose={() => setSetupTab(null)}
          />
        )}
        {filesOffer && <AddFilesDialog repo={filesOffer.repo} found={filesOffer.found} onDone={filesOffer.done} />}
        {remoteDialog && (
          <RemoteModal
            entry={remoteDialog}
            hosts={remoteHosts.hosts}
            onClose={() => {
              setRemoteDialog(null);
              void remoteHosts.refresh();
            }}
            onOpened={async (key) => {
              await setRepo(key, true);
            }}
          />
        )}
        <ResizeHandles />
        <div className="app-shell">
          <div className={drawerOpen ? "app app-with-drawer" : "app"} style={drawerOpen ? ({ ["--drawer-width" as string]: `${drawerWidth}px` } as CSSProperties) : undefined}>
            {(drawerOpen || (drawer?.tabs.length ?? 0) > 0) && (
              <TerminalDrawer
                open={drawerOpen}
                width={drawerWidth}
                onWidthChange={(w) => setDrawerWidth(clampDrawerWidth(w))}
                tabs={drawer?.tabs ?? []}
                activeId={drawer?.activeId ?? null}
                terminalFontSize={appearance.terminal_font_size}
                onSelect={selectDrawerTab}
                creating={drawerCreating}
                onClose={(id) => void closeDrawerTab(id)}
                onNew={() => void addDrawerTab()}
                onKillAll={() => void killDrawer()}
                onTabExited={removeDrawerTab}
                view={view}
                scope={scope}
                activeRepo={appConfig?.active_repo}
                chatCwd={chatThreadCwd}
              />
            )}
            <div className={drawerOpen ? "app-main-column" : undefined} style={drawerOpen ? undefined : { display: "contents" }}>
              <HostGuardWarning visible={daemon.host_guard_warning} />
              {repoErr && appConfig?.active_repo && (
                <div className="daemon-conflict" role="alert">
                  <strong>{repoErr}</strong>
                  <button type="button" className="daemon-conflict-dismiss" aria-label="Dismiss error" title="Dismiss" onClick={() => setRepoErr("")}>
                    <X size={16} strokeWidth={1.5} aria-hidden="true" />
                  </button>
                </div>
              )}
              {header}
              {daemon.repo_busy && appConfig?.active_repo && <RepoBusyBanner repo={appConfig.active_repo} onPickRepo={() => openSetup()} />}
              <DaemonConflictBanner conflict={daemon.conflict} onRefresh={daemon.refresh} />
              {appConfig?.active_repo && isRemoteRepo(appConfig.active_repo) && <JoinRequestsBanner repo={appConfig.active_repo} />}
              {appConfig?.active_repo && <TeamCommentsNotice repo={appConfig.active_repo} />}
              {/* Backend ownership gate is the source of truth; blank main so the busy
              strip is the only actionable surface (defense-in-depth). */}
              <main>
                {daemon.repo_busy ? null : content}
                {(playbooksVisited || view.kind === "playbooks") && (
                  <div className="view playbooks-view" hidden={view.kind !== "playbooks" || daemon.repo_busy}>
                    <Playbooks
                      repoPath={appConfig?.active_repo || undefined}
                      repos={appConfig?.known_repos}
                      onCreateTask={(reference) => openCreate(reference)}
                      onOpenGuide={openPlaybookGuide}
                    />
                  </div>
                )}
                {/* Dropped with its tab, not hidden: what it holds belongs to the account that signed out. */}
                {showTeam && (teamVisited || view.kind === "team") && (
                  <div className="view" hidden={view.kind !== "team" || daemon.repo_busy || settingUp}>
                    <TeamView
                      active={view.kind === "team" && !daemon.repo_busy && !settingUp}
                      appearance={appearance}
                      onAppearanceChange={onAppearanceChange}
                      onNoTeams={() => setShowTeam(false)}
                    />
                  </div>
                )}
                {/* Kept mounted once visited, like Playbooks: the open thread, per-thread drafts and the
                reading position survive a trip to Tasks or Settings. Hidden, it stops polling. */}
                {(chatVisited || view.kind === "chat") && (
                  <div className="view" hidden={view.kind !== "chat" || daemon.repo_busy || settingUp}>
                    <ChatView
                      active={view.kind === "chat" && !daemon.repo_busy && !settingUp}
                      terminalFontSize={appearance.terminal_font_size}
                      visibility={chatViewVisibility}
                      knownRepos={appConfig?.known_repos}
                      canvasAllowed={chatCanvas}
                      // ponytail: the active repo's link only; another open repo's late attach shows on the next window focus.
                      linkKey={String(daemon.reachable)}
                      appearance={appearance}
                      onAppearanceChange={onAppearanceChange}
                      onFocusedCwdChange={setChatThreadCwd}
                      chatActivation={chatActivation}
                      taskActions={{
                        // From the task list, not the chat: the top tab follows where a page came from.
                        openPage: (task) => setView({ kind: "task", slug: task.slug, repoPath: task.repoPath, from: { kind: "list" } }),
                        openEditor: (offer, target) => openCreate(offer.playbook as PlaybookRef | undefined, { name: offer.name, description: offer.description }, target),
                      }}
                      renderTask={(task, { onClose }) => (
                        <Suspense fallback={<LoadingState label="Loading…" />}>
                          {taskDetailFor(task.repoPath, task.slug, view, {
                            onBack: onClose,
                            pane: { onFullView: () => setView({ kind: "task", slug: task.slug, repoPath: task.repoPath, from: { kind: "list" } }) },
                          })}
                        </Suspense>
                      )}
                    />
                  </div>
                )}
              </main>
              <HotkeyBar
                view={view.kind}
                daemon={daemon}
                showHints={Boolean(appConfig?.active_repo)}
                version={appVersion}
                onOpenRepo={(repo) => void setRepo(repo)}
                gridViewName={view.kind === "grid" ? gridViews.find((gridView) => gridView.id === view.gridViewId)?.name : undefined}
                gridViewShortcut={
                  view.kind === "grid" && gridViews.some((gridView) => gridView.id === view.gridViewId)
                    ? gridViewShortcut(gridViews.findIndex((gridView) => gridView.id === view.gridViewId))
                    : undefined
                }
              />
            </div>
          </div>
          {isDev && <LaunchSourceBar sourceRoot={DEV_LAUNCH_ROOT} />}
          <QuickChat
            open={quickChatOpen}
            visibility={chatViewVisibility}
            knownRepos={appConfig?.known_repos}
            onOpenInChat={() => switchTop("chat")}
            onHide={() => setQuickChatOpen(false)}
          />
        </div>
        <GlobalSearch open={searchOpen && hasRepo} items={searchItems} loading={searchLoading} error={searchError} onClose={() => setSearchOpen(false)} />
        <Toast busy={busy} />
        <ConfirmHost />
      </>
    </ChatSessionProvider>
  );

  const minimalHeader = (
    <header data-tauri-drag-region="">
      <WindowControls />
      <div className="brand">
        <BrandMark />
      </div>
      <div className="spacer" />
    </header>
  );

  // Real wait behind the old boot screen: the app config load. A single centered
  // 64px orb + static label is the DESIGN.md treatment for this state. `searching`
  // rather than the inline activity orb: at 64px it is the one state that reads as
  // a whole form instead of a scatter of dots, and it appears alone, so it does not
  // have to match the board. It shares ORB_SPEED so the app opens at the same
  // unhurried rate the board keeps.
  if (!appConfig)
    return chrome(
      <div className="view">
        <div className="boot-wait">
          <ThinkingOrb state="searching" speed={ORB_SPEED} size={64} aria-hidden="true" />
          <span>Starting Alinery</span>
        </div>
      </div>,
      minimalHeader,
    );
  if (settingUp)
    return chrome(
      <div hidden={view.kind === "playbooks"} style={{ display: view.kind === "playbooks" ? "none" : "contents" }}>
        <SetupScreen appConfig={appConfig} hosts={remoteHosts.hosts} repoError={repoErr} refreshHosts={remoteHosts.refresh} onOpen={openFromSetup} onRemoveRepo={removeRepo} />
      </div>,
      minimalHeader,
    );

  const legacyGridScopeKey = scope === "all" ? "all-repositories" : appConfig.active_repo;

  const header = (
    <TopBar
      isDev={isDev}
      active={primaryTabOf(view)}
      activeGridViewId={gridViewIdOf(view)}
      scope={scope}
      appConfig={appConfig}
      gridViews={gridViews}
      showTeam={showTeam}
      onTeams={(teams) => setShowTeam(belongsToTeam(teams))}
      instant={navInstant}
      onSwitch={switchTop}
      // Accounts tab and no picker, the same manual entry as Settings' Providers & accounts button.
      onOpenProviders={() => setManualProviderSetup({ tab: "accounts" })}
      onSwitchGrid={(gridViewId) => switchTop("grid", { gridViewId })}
      onSelectRepo={selectRepoValue}
      onAddRepo={() => openSetup()}
      onAddRemote={() => openSetup("ssh")}
      remoteStates={remoteStates}
      onRemoveRepo={removeRepo}
      onBrand={() => switchTop("home")}
      onSearch={() => setSearchOpen(true)}
      onCreate={() => openCreate()}
      update={update.status}
      onUpgrade={onUpgrade}
      updating={updating}
    />
  );

  const onboardingModal = onboardingVisible && (
    <Dialog className="onboarding-overlay" ariaLabel="Alinery onboarding" dismissOnEscape={false} dismissOnBackdrop={false} onClose={completeOnboarding}>
      <OnboardingFlow
        key={appConfig.active_repo}
        appConfig={appConfig}
        providerSetupOpen={manualProviderSetup !== null}
        onBusy={setBusy}
        onChangeRepo={() => openSetup()}
        onAddFiles={async () => {
          const settled = (await offerFiles(appConfig.active_repo)) !== false;
          if (settled) saveProjectStart(appConfig.active_repo, undefined);
          return settled;
        }}
        onOpenProviderSetup={(tab, onPick, preselect) => setManualProviderSetup({ tab, onPick, preselect })}
        onCompleteToWorkspace={completeOnboarding}
      />
    </Dialog>
  );
  const guideModal = guideOpen && appConfig && (
    <Dialog className="onboarding-overlay" ariaLabel="How playbooks work" onClose={() => setGuideOpen(false)}>
      <PlaybookGuide
        appConfig={appConfig}
        onClose={() => setGuideOpen(false)}
        onOpenCreateWithPlaybook={(playbook, preset) => {
          setGuideOpen(false);
          openCreate(playbook, preset);
        }}
      />
    </Dialog>
  );

  const content = (
    <>
      {onboardingModal}
      {guideModal}
      {view.kind !== "grid" && (
        <div key={isPrimaryTab(view.kind) ? view.kind : "nested"} className={isPrimaryTab(view.kind) ? viewFadeClass(navInstant) : undefined}>
          {view.kind === "home" && (
            <div className="view nopad">
              <HomeView
                key={`home:${repoKey}`}
                repos={boardRepos}
                allRepos={scope === "all"}
                knownRepos={appConfig.known_repos}
                linkKey={String(daemon.reachable)}
                active={!overlayOpen}
                visibility={chatViewVisibility}
                tokenRate={appearance.home_token_rate !== false}
                registerNav={registerNav}
                onOpenTask={openBoardTask}
                onOpenChat={() => switchTop("chat")}
                onCreate={() => openCreate()}
                onOverlayOpenChange={setDiagramZoomOpen}
                renderSession={(repoPath, target, bare, onOpenPath) => (
                  <Suspense fallback={<LoadingState label="Opening session…" />}>
                    {/* Not active: "Follow next session" moves the app from page to page, and Home is not one of them. */}
                    {sessionViewFor(repoPath, target, view, { onBack: () => undefined, embedded: true, active: false, bare, onOpenPath })}
                  </Suspense>
                )}
              />
            </div>
          )}
          {view.kind === "list" && (
            <div className="view">
              <TaskList
                scopeKey={repoKey}
                knownRepos={[...new Set([...appConfig.known_repos, ...(appConfig.active_repo ? [appConfig.active_repo] : [])])]}
                configuredHosts={appConfig.remote_hosts ?? {}}
                hostStates={remoteStates}
                allRepos={scope === "all"}
                repos={boardRepos}
                onOpen={openBoardTask}
                onDuplicate={(task) => duplicateTask({ repoPath: task.repo_path, sourceSlug: task.slug })}
                onOpenActiveSession={openActiveTaskSession}
                onOpenSession={openSessionItem}
                registerNav={registerNav}
                onCreate={(playbook, preset) => openCreate(playbook, preset)}
                onReplayOnboarding={openPlaybookGuide}
              />
            </div>
          )}
          {view.kind === "create" && (
            <div className="view nopad">
              <CreateTaskPage
                key={view.draft ? JSON.stringify([view.draft.repo_path, view.draft.slug]) : "new"}
                initialDraft={view.kind === "create" ? view.draft : undefined}
                initialPlaybook={view.initialPlaybook}
                initialPreset={view.initialPreset}
                initialRepo={view.initialRepo}
                initialBaseRef={view.initialBaseRef}
                activeRepo={appConfig.active_repo}
                knownRepos={appConfig.known_repos}
                onBusy={setBusy}
                onOpened={() => setBusy((current) => (current === "open-create" ? null : current))}
                onCancel={() => {
                  setBusy(null);
                  goBack();
                }}
                onCreated={async ({ repoPath, task, sessions, selectedSessionId }) => {
                  if (!task) return;
                  try {
                    if (repoPath !== appConfig.active_repo) {
                      setAppConfig(await switchActiveRepo(repoPath));
                      setScope("active");
                    }
                    refreshBoards();
                    // Cancel still returns to Chat, but a created proposal opens as a task's own page, like Open in Tasks.
                    const from: View = primaryTabOf(view.from) === "chat" ? { kind: "list" } : view.from;
                    const taskView: View = { kind: "task", slug: task.slug, repoPath, from, initialTask: task, created: true };
                    const selected = sessions.find((session) => session.id === selectedSessionId);
                    if (selected) await openTaskSession({ repoPath, taskSlug: task.slug, session: selected, intent: "attach", from: taskView });
                    else setView(taskView);
                  } catch (e) {
                    setRepoErr(String(e));
                  }
                }}
              />
            </div>
          )}
          {view.kind === "sessions" && (
            <div className="view">
              <SessionsList
                key={`sessions:${repoKey}`}
                allRepos={scope === "all"}
                activeRepo={appConfig.active_repo}
                knownRepos={appConfig.known_repos}
                onOpen={openSessionItem}
                registerNav={registerNav}
                onCreateSession={() => setView({ kind: "createSession", from: view })}
                onCreateTask={() => openCreate()}
                sessionSort={globalSessionSort}
                onSessionSortChange={setGlobalSessionSort}
                onNameCommitted={onNameCommitted}
              />
            </div>
          )}
          {view.kind === "notifications" && (
            <div className="view">
              <NotificationsList
                key={`notifications:${repoKey}`}
                allRepos={scope === "all"}
                activeRepo={appConfig.active_repo}
                rows={noticeSnapshot.rows}
                loaded={noticeSnapshot.loaded}
                error={noticeSnapshot.error}
                busy={noticeSnapshot.clearing}
                onClear={noticeSnapshot.clear}
                onClearAll={noticeSnapshot.clearAll}
                onOpen={openSessionItem}
                registerNav={registerNav}
              />
            </div>
          )}
          {view.kind === "createSession" && (
            <div className="view scroll">
              <CreateSessionPage
                allRepos={scope === "all"}
                repos={boardRepos}
                activeRepo={appConfig.active_repo}
                initialTask={view.initialTask}
                onCancel={goBack}
                onCreated={createSessionFromTask}
              />
            </div>
          )}
          {view.kind === "settings" && (
            <div className="view nopad">
              <Settings
                key={`settings:${repoKey}:${view.section ?? ""}`}
                mcp={mcp}
                activeRepo={appConfig.active_repo}
                knownRepos={appConfig.known_repos}
                appearance={appearance}
                onAppearanceChange={onAppearanceChange}
                onGlobalSettingsChange={(global) => setAppConfig((current) => (current ? { ...current, global } : current))}
                onNotificationsChange={onNotificationsChange}
                onCustomSystemPromptDirtyChange={setSettingsPromptDirty}
                remoteHostLabels={remoteHostLabels}
                initialSection={view.section}
                update={update.status}
                updateChecking={update.checking}
                updating={updating}
                onCheckNow={update.checkNow}
                onUpgrade={onUpgrade}
                onClearUpdateOffer={update.clearOffer}
              />
            </div>
          )}
          {view.kind === "task" && (
            <div className="view nopad">
              <Suspense
                fallback={
                  <div className="view">
                    <LoadingState label="Loading…" />
                  </div>
                }
              >
                {taskDetailFor(view.repoPath || appConfig.active_repo, view.slug, view, {
                  initialTask: view.initialTask,
                  created: view.created,
                  artifact: view.artifact,
                  onBack: goBack,
                })}
              </Suspense>
            </div>
          )}
          {view.kind === "reviewHandoff" && (
            <div className="view scroll">
              <Suspense
                fallback={
                  <div className="view">
                    <LoadingState label="Loading…" />
                  </div>
                }
              >
                <ReviewHandoffPage
                  source={view.source}
                  repos={noticeRepos}
                  activeRepo={appConfig.active_repo}
                  onCancel={goBack}
                  onConfirmed={async (result) => {
                    refreshBoards();
                    toast("Handoff sent", "success");
                    await openTaskSession({
                      repoPath: result.target_repo_path,
                      taskSlug: result.target_record.target_task,
                      session: result.target_session,
                      intent: "attach",
                      from: view.from,
                    });
                  }}
                />
              </Suspense>
            </div>
          )}
          {view.kind === "session" && (
            <div className="view nopad">
              <Suspense
                fallback={
                  <div className="view">
                    <LoadingState label="Loading…" />
                  </div>
                }
              >
                {sessionViewFor(appConfig.active_repo, view, view, { onBack: goBack })}
              </Suspense>
            </div>
          )}
        </div>
      )}
      {keptGridViews.map((gridView) => {
        const active = view.kind === "grid" && view.gridViewId === gridView.id;
        return (
          <div key={`grid:${repoKey}:${gridView.id}`} className="view grid-view-shell" hidden={!active}>
            <Grid
              active={active}
              allRepos={scope === "all"}
              repoPaths={boardRepos}
              onOpen={openBoardTask}
              onDuplicate={(task) => duplicateTask({ repoPath: task.repo_path, sourceSlug: task.slug })}
              registerNav={registerNav}
              storageKey={sharedGridStorageKey(gridView.id, legacyGridScopeKey)}
              initialPreset={gridView.id === DEFAULT_GRID_VIEW_ID ? "progress" : "steps"}
              onCreate={(playbook, preset) => openCreate(playbook, preset)}
              onReplayOnboarding={openPlaybookGuide}
              liveStatusExplainedFor={daemon.conflict?.repo}
            />
          </div>
        );
      })}
    </>
  );

  return chrome(content, header);
}
