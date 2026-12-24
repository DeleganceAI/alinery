import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import App from "./App";
import { DEFAULT_APPEARANCE } from "./appearance";
import * as ipc from "./ipc";
import { CURATED_PLAYBOOK_ARCHETYPES, readProjectStart } from "./onboarding";
import type { SessionNoticeRow } from "./sessionAttention";
import { fakeArtifacts } from "./test/artifactHooks";
import { fakeBoard } from "./test/boardHooks";
import { bundledPlaybook } from "./test/bundledPlaybook";
import { fakeExecution } from "./test/executionFeed";
import { effectiveOf, fakeSettings } from "./test/settingsHooks";
import { taskAction } from "./test/taskMenu";
import type {
  AppConfig,
  AppearancePrefs,
  BoardTask,
  Config,
  CreateTaskResult,
  GlobalSettings,
  HostEntry,
  NotificationPrefs,
  PlaybookCatalog,
  PlaybookRef,
  RemoteHostView,
  ReviewHandoffResult,
  ScopedPlaybook,
  SessionListItem,
  SessionMeta,
  SessionTypeChoice,
  TaskActivitySession,
} from "./types";
import { commandKeyLabel } from "./useHotkeys";
import type * as CreateTaskModule from "./views/CreateTaskPage";
import { executionReply } from "./views/executionTestFixture";
import type { HomeSession } from "./views/HomeDesk";
import type { HomeViewProps } from "./views/HomeView";
import type * as ProviderSetupModule from "./views/ProviderSetupDialog";
import type { SessionsList as SessionsListComponent } from "./views/SessionsList";
import type { TaskDetail as TaskDetailComponent } from "./views/TaskDetail";
import type { TaskList as TaskListComponent } from "./views/TaskList";

const task: BoardTask = {
  name: "Task",
  slug: "task",
  requested_slug: "task",
  branch: "task",
  worktree: "/repo/.alinery/worktrees/task",
  has_worktree: true,
  created: 1,
  archived: false,
  pr_url: "",
  linear_id: "",
  github_issue: "",
  playbook: "superdevelop",
  engine_version: 2,
  playbook_ref: { scope: "bundled", key: "superdevelop" },
  draft: false,
  auto_advance: [],
  repo_path: "/repo",
  session_count: 2,
  playbook_title: "SuperDevelop",
  playbook_steps: [],
  updated: 2,
  current_phase: "tdd",
  current_step_title: "TDD",
  latest_session_title: "TDD",
  latest_session_column_key: "planning",
  current_column_key: "planning",
  current_column_title: "Planning",
};

const activeDraft: BoardTask = {
  ...task,
  name: "Active Draft",
  slug: "active-draft",
  requested_slug: "active-draft",
  draft: true,
};

const archivedDraft: BoardTask = {
  ...activeDraft,
  name: "Archived Draft",
  slug: "archived-draft",
  requested_slug: "archived-draft",
  archived: true,
};

const session = (id: string, phase = "design"): SessionMeta => ({
  id,
  worktree: task.worktree,
  created: 10,
  archived: false,
  phase,
  harness: "vinculum",
  model: "",
  playbook: "superdevelop",
  generic: false,
  artifact: "",
  handoff_artifact: "",
  prompt_extra: "",
  prompt: null,
  harness_resume_token: "token",
  resume_of: null,
  semantic: null,
});

const activeSession: TaskActivitySession = {
  id: "active-design",
  worktree: task.worktree,
  phase: "design",
  harness: "vinculum",
  model: "",
  playbook: "superdevelop",
  generic: false,
  step_title: "Design",
};

const globalSession: SessionListItem = {
  ...session("global-design"),
  task_slug: task.slug,
  task_name: task.name,
  task_worktree: task.worktree,
  repo_path: task.repo_path,
  playbook_title: "SuperDevelop",
  step_title: "Design",
  is_playbook_step: true,
};

const foreignSession: SessionListItem = {
  ...globalSession,
  id: "foreign-design",
  worktree: "/foreign/.alinery/worktrees/task",
  task_worktree: "/foreign/.alinery/worktrees/task",
  repo_path: "/foreign",
};

const notificationPrefs: NotificationPrefs = {
  enabled: true,
  sound: true,
  bounce: false,
  banner: true,
  dock_badge: true,
  dock_badge_input_waits: true,
  dock_badge_approval_waits: true,
  dock_badge_failures: true,
  dock_badge_completions: true,
};

const appConfig: AppConfig & { global: GlobalSettings } = {
  active_repo: task.repo_path,
  known_repos: [task.repo_path],
  local_onboarded: true,
  // These cases start on the Task List and drive the Canvas tab; Chat as the default is covered under "startup view".
  appearance: { ...DEFAULT_APPEARANCE, startup_view: "list" },
  global: {
    custom_system_prompt: "",
    experiments: { show_canvas: true },
    notifications: notificationPrefs,

    github: { token: "" },
    defaults: { harness: "claude", model: "", playbook: { scope: "bundled", key: "superdevelop" }, draft_autosave: true },
    backup: {
      destination: "",
      enabled: false,
      retention: 5,
      trigger_pre_archive: false,
      trigger_post_artifact_change: false,
      trigger_post_push_commit: false,
    },
    harnesses: { harness: [] },
    model_favorites: {},
    telemetry: { enabled: true, prompted: true, install_id: "", endpoint: "https://telemetry.alinery.ai" },
    updates: { check_enabled: true },
  },
};

const actualCreation = vi.hoisted(() => ({ enabled: false }));
const createTaskEffects = vi.hoisted(() => ({ mounts: 0 }));
const actualProviders = vi.hoisted(() => ({
  enabled: false,
  /** Props of the last manual-mode stub, so a test can assert the tab and picker without the real dialog. */
  manualProps: null as Parameters<typeof ProviderSetupModule.ProviderSetupDialog>[0] | null,
}));
const namingScenario = vi.hoisted(() => ({ realSessions: false, realTaskDetail: false, realTasks: false }));

// The task writes live in sync/tasks (the daemon), not in ipc.
const taskWrites = vi.hoisted(() => ({
  createTaskForRepo: vi.fn(),
  writeDraftForRepo: vi.fn(),
  duplicateTaskForRepo: vi.fn(),
  readDraftAttachmentsForRepo: vi.fn(),
  deleteDraftForRepo: vi.fn(),
  prepareTaskAttachments: vi.fn(),
  worktreeExists: vi.fn(),
  renameTask: vi.fn(),
}));
vi.mock("./sync/tasks", async (actual) => ({ ...(await actual<typeof import("./sync/tasks")>()), ...taskWrites }));

// The session writes live in sync/sessions (the daemon's SessionService), not in ipc.
const sessionWrites = vi.hoisted(() => ({
  createSession: vi.fn(),
  startSession: vi.fn(),
  killSession: vi.fn(async () => {}),
  markSessionNotificationRead: vi.fn(async () => {}),
  renameSession: vi.fn(),
  clearSessionNotifications: vi.fn(),
}));
vi.mock("./sync/sessions", async (actual) => ({ ...(await actual<typeof import("./sync/sessions")>()), ...sessionWrites }));
vi.mock("./sync/hooks", async (actual) => ({ ...(await actual<typeof import("./sync/hooks")>()), liveSessionsNow: vi.fn(async () => 0) }));

// The sub-task controls are the daemon's SubtaskService (sync/subtasks), not ipc.
const subtaskMocks = vi.hoisted(() => ({
  subtaskState: vi.fn(),
  startSubtaskManager: vi.fn(),
  discardSubtask: vi.fn(),
}));
vi.mock("./sync/subtasks", () => subtaskMocks);

// The task's git work is the daemon's GitService (sync/git), not ipc.
const gitMocks = vi.hoisted(() => ({
  taskSourceBranchesForRepo: vi.fn(),
  listTaskPullRequests: vi.fn(async () => ({})),
  removeWorktreeForRepo: vi.fn(async () => {}),
  pushAndCompareUrlForRepo: vi.fn(async () => ""),
  listWorktreeFilesForRepo: vi.fn(async () => ({ paths: [], truncated: false })),
  listFirstFilesForRepo: vi.fn(),
  addFirstFilesForRepo: vi.fn(async () => {}),
}));
vi.mock("./sync/git", () => gitMocks);

// The playbook library is the daemon's PlaybookService (sync/playbooks), not ipc.
const playbookMocks = vi.hoisted(() => ({
  listPlaybookCatalog: vi.fn<() => Promise<PlaybookCatalog>>(),
  readPlaybook: vi.fn<(reference: PlaybookRef) => Promise<ScopedPlaybook>>(() => Promise.reject(new Error("Unstubbed readPlaybook call"))),
}));
vi.mock("./sync/playbooks", async (actual) => ({ ...(await actual<typeof import("./sync/playbooks")>()), ...playbookMocks }));
vi.mock("./sync/providers", async (actual) => ({
  ...(await actual<typeof import("./sync/providers")>()),
  providerCatalog: vi.fn(async () => ({ providers: [], custom: [], models: [{ provider: "test", id: "model" }] })),
}));

const { ipcMocks, ipcModule, readEffectiveConfig } = vi.hoisted(() => {
  const ipcMocks = {
    getCurrentWindow: vi.fn(() => ({
      destroy: vi.fn(),
      onCloseRequested: vi.fn(async () => () => {}),
    })),
    getName: vi.fn(async () => "Alinery"),
    getVersion: vi.fn(async () => "0.11.1"),
    getTaskExecution: vi.fn(),
    setDockBadgeCount: vi.fn(),
    readAppConfig: vi.fn(),
    readGlobalSettings: vi.fn(),
    writeGlobalSettings: vi.fn(),
    onGlobalSettingsRemoteSync: vi.fn(() => () => {}),
    remoteHosts: vi.fn<() => Promise<RemoteHostView[]>>(async () => []),
    setHostOnboarded: vi.fn(),
    listHosts: vi.fn(),
    setActiveRepo: vi.fn(),
    createProjectFolder: vi.fn(),
    pickRepoDialog: vi.fn(),
    classifyPickedFolder: vi.fn(),
    initPickedFolder: vi.fn(),
    accountStatus: vi.fn(async () => ({ signedIn: false, email: null, plan: null, paid: false, unavailable: false })),
    accountRefresh: vi.fn(async () => ({ signedIn: false, email: null, plan: null, paid: false, unavailable: false })),
    // Event subscriptions return their unlisten; the proxy's default is a rejected promise, which a
    // useEffect cleanup cannot be.
    onProviderCallback: vi.fn(() => () => {}),
    onProviderCallbackExpired: vi.fn(() => () => {}),
  };
  const cache: Record<string, unknown> = {};
  const ipcModule = new Proxy(ipcMocks, {
    get(target, prop: string | symbol) {
      if (typeof prop !== "string" || ["then", "catch", "finally", "__esModule"].includes(prop)) return undefined;
      if (prop in target) return target[prop as keyof typeof target];
      if (!(prop in cache)) {
        cache[prop] = vi.fn(() => Promise.reject(new Error(`Unstubbed ipc.${prop} call`)));
      }
      return cache[prop];
    },
    has: () => true,
  });
  const readEffectiveConfig = vi.fn<(repo: string) => Promise<unknown>>(() => Promise.reject(new Error("Unstubbed readEffectiveConfig call")));
  return { ipcMocks, ipcModule, readEffectiveConfig };
});

vi.mock("./sync/artifacts", async (actual) => (await import("./test/artifactHooks")).artifactHooks(await actual()));
vi.mock("./sync/board", async (actual) => (await import("./test/boardHooks")).boardHooks(await actual()));
vi.mock("./sync/execution", async (actual) => (await import("./test/executionFeed")).executionHooks(await actual()));
fakeExecution.source = (slug, repo) => ipcMocks.getTaskExecution(slug, repo);
vi.mock("./ipc", () => ipcModule);
vi.mock("./sync/settings", async (actual) => ({
  ...(await import("./test/settingsHooks")).settingsHooks(await actual()),
  readEffectiveConfig,
}));
vi.mock("./tabMotion", () => {
  const isPrimaryTab = (kind: string) => ["home", "list", "grid", "sessions", "chat", "team", "notifications", "playbooks", "settings"].includes(kind);
  return {
    isPrimaryTab,
    primaryTabOf: (view: { kind: string; from?: unknown }) => {
      let current = view;
      while (!isPrimaryTab(current.kind)) current = current.from as typeof current;
      return current.kind;
    },
    gridViewIdOf: (view: { kind: string; gridViewId?: string; from?: unknown }) => {
      let current = view;
      while (!isPrimaryTab(current.kind)) current = current.from as typeof current;
      return current.kind === "grid" ? current.gridViewId : undefined;
    },
    useTabPill: () => {},
    viewFadeClass: () => "",
  };
});
vi.mock("./useDaemonStatus", () => ({
  useDaemonStatus: () => ({
    reachable: false,
    mode: "local",
    alive: 0,
    busy: 0,
    waiting_for_input: 0,
    waiting_for_approval: 0,
    idle: 0,
    unknown: 0,
    exited: 0,
    total: 0,
    extra_lanes: 0,
    stale_lanes: 0,
    repo: "/repo",
    build_drift: false,
    conflict: null,
    repo_busy: false,
    refresh: () => {},
  }),
}));
vi.mock("./useMcpStatus", () => ({ useMcpStatus: () => ({ binary_path: "", host_args: [] }) }));
const telemetryScenario = vi.hoisted(() => ({ ask: false }));
vi.mock("./telemetry-consent", () => ({
  shouldAskTelemetryConsent: () => telemetryScenario.ask,
  TELEMETRY_CONSENT_CHOICES: [{ key: "opt-out", label: "Don't share" }],
  telemetryConsentWrite: () => "later",
}));
vi.mock("./views/ProviderSetupDialog", async (importOriginal) => {
  const actual = await importOriginal<typeof ProviderSetupModule>();
  return {
    ...actual,
    ProviderSetupDialog: (props: Parameters<typeof actual.ProviderSetupDialog>[0]) => {
      if (actualProviders.enabled) return <actual.ProviderSetupDialog {...props} />;
      if (props.mode === "manual") actualProviders.manualProps = props;
      return <div data-testid={`provider-setup:${props.mode}`} />;
    },
  };
});
vi.mock("./WindowChrome", () => ({
  ResizeHandles: () => null,
  WindowControls: () => null,
  useWindowFullscreen: () => false,
}));
vi.mock("./TerminalDrawer", () => ({
  DRAWER_DEFAULT_WIDTH: 400,
  clampDrawerWidth: (value: number) => value,
  TerminalDrawer: () => null,
}));

vi.mock("./views/Grid", () => ({
  Grid: ({ onOpen, storageKey }: { onOpen?: (value: BoardTask) => void; storageKey?: string }) => {
    const [layoutRevision, setLayoutRevision] = useState(0);
    return (
      <div data-testid={`grid:${storageKey}`}>
        <span>Grid layout revision {layoutRevision}</span>
        <button type="button" onClick={() => setLayoutRevision((revision) => revision + 1)}>
          Change Grid layout
        </button>
        <button type="button" onClick={() => onOpen?.(task)}>
          open task
        </button>
        <button type="button" onClick={() => onOpen?.(activeDraft)}>
          open active draft
        </button>
        <button type="button" onClick={() => onOpen?.(archivedDraft)}>
          open archived draft
        </button>
      </div>
    );
  },
}));
vi.mock("./views/HomeView", () => ({
  HomeView: ({ renderSession }: HomeViewProps) => (
    <div data-testid="home-view-mock">
      {renderSession("/repo", { id: "on-home", taskSlug: "task" } as HomeSession, { composerSlot: null, preview: true, onExpand: () => {} }, () => {})}
    </div>
  ),
}));
vi.mock("./views/ChatView", () => ({
  ChatView: ({ active }: { active?: boolean }) => {
    const [draft, setDraft] = useState("");
    return (
      <div data-testid="chat-view-mock" data-active={String(active)}>
        <input aria-label="Chat draft" value={draft} onChange={(event) => setDraft(event.target.value)} />
      </div>
    );
  },
}));
vi.mock("./views/TaskList", async (importOriginal) => {
  const real = await importOriginal<{ TaskList: typeof TaskListComponent }>();
  return { TaskList: (props: Parameters<typeof TaskListComponent>[0]) => (namingScenario.realTasks ? <real.TaskList {...props} /> : <FakeTaskList {...props} />) };
});
function FakeTaskList({ onOpen, onOpenActiveSession, onCreate, onReplayOnboarding }: Parameters<typeof TaskListComponent>[0]) {
  return (
    <div>
      <button type="button" onClick={() => onOpen(task)}>
        open list task
      </button>
      <button type="button" onClick={() => onOpenActiveSession(task, activeSession)}>
        open active list session
      </button>
      <button type="button" onClick={() => onCreate(CURATED_PLAYBOOK_ARCHETYPES[1].reference)}>
        use list playbook
      </button>
      <button type="button" onClick={() => onCreate(CURATED_PLAYBOOK_ARCHETYPES[1].reference, CURATED_PLAYBOOK_ARCHETYPES[1].starterPreset)}>
        use list preset
      </button>
      <button type="button" onClick={onReplayOnboarding}>
        show list guide
      </button>
    </div>
  );
}
vi.mock("./views/SessionsList", async (importOriginal) => {
  const real = await importOriginal<{ SessionsList: typeof SessionsListComponent }>();
  return {
    SessionsList: (props: Parameters<typeof SessionsListComponent>[0]) =>
      namingScenario.realSessions ? (
        <real.SessionsList {...props} />
      ) : (
        <div>
          <span>global sort:{props.sessionSort?.field}</span>
          <button type="button" onClick={() => props.onSessionSortChange?.({ field: "updated", direction: "desc" })}>
            choose global updated
          </button>
          <button type="button" onClick={() => props.onOpen(globalSession)}>
            open global session
          </button>
        </div>
      ),
  };
});
vi.mock("./views/NotificationsList", () => ({
  NotificationsList: ({
    allRepos,
    activeRepo,
    rows,
    onClear,
    onClearAll,
    onOpen,
    registerNav,
  }: {
    allRepos: boolean;
    activeRepo: string;
    rows: SessionNoticeRow[];
    onClear: () => Promise<void>;
    onClearAll: () => Promise<void>;
    onOpen: (value: SessionListItem) => void;
    registerNav: (nav: unknown) => void;
  }) => (
    <div data-scope={allRepos ? "all" : activeRepo} data-global-rows={rows.length} data-register-nav={typeof registerNav}>
      <button type="button" onClick={() => void onClear()}>
        clear shared notifications
      </button>
      <button type="button" onClick={() => void onClearAll()}>
        clear all shared notifications
      </button>
      <button type="button" onClick={() => onOpen(globalSession)}>
        open notification session
      </button>
      <button type="button" onClick={() => onOpen(foreignSession)}>
        open foreign notification
      </button>
    </div>
  ),
}));
vi.mock("./views/TaskDetail", async (importOriginal) => {
  const real = await importOriginal<{ TaskDetail: typeof TaskDetailComponent }>();
  return {
    TaskDetail: (props: Parameters<typeof TaskDetailComponent>[0]) => (namingScenario.realTaskDetail ? <real.TaskDetail {...props} /> : <FakeTaskDetail {...props} />),
  };
});
/** A session opened from the task is a tab the task renders through `renderSession`. */
function FakeTaskDetail(props: Parameters<typeof TaskDetailComponent>[0]) {
  const [sessionOpen, setSessionOpen] = useState(false);
  return (
    <div>
      <span>task detail:{props.initialTask?.slug}</span>
      <span>task sort:{props.sessionSort?.field}</span>
      <button type="button" onClick={() => props.onSessionSortChange?.({ field: "started", direction: "desc" })}>
        choose task started
      </button>
      <button type="button" onClick={props.onBack}>
        back from task
      </button>
      <button type="button" onClick={() => setSessionOpen(true)}>
        open detail session
      </button>
      {sessionOpen &&
        props.renderSession(
          { taskSlug: task.slug, id: "detail-design", cwd: task.worktree, phase: "design", harness: "vinculum", model: "", playbook: "superdevelop", generic: false },
          { active: true, onClose: () => setSessionOpen(false), onOpenPath: () => {}, onOpenSession: () => {} },
        )}
      <button type="button" onClick={props.onNewSession}>
        new task session
      </button>
    </div>
  );
}
vi.mock("./views/CreateSessionPage", () => ({
  CreateSessionPage: ({ onCreated }: { onCreated: (task: BoardTask, choice: SessionTypeChoice, harness: string, model: string, prompt?: string) => Promise<void> }) => (
    <div>
      <button type="button" onClick={() => void onCreated(task, { kind: "primary", step_key: "implementation" }, "vinculum", "", "  edited\nlaunch prompt ✓  ")}>
        finish create session
      </button>
      <button type="button" onClick={() => void onCreated(task, { kind: "auxiliary" }, "vinculum", "", "")}>
        finish empty-prompt session
      </button>
      <button type="button" onClick={() => void onCreated(task, { kind: "auxiliary" }, "no-harness", "")}>
        finish terminal session
      </button>
      <button type="button" onClick={() => void onCreated(task, { kind: "existing", session_id: "queued-design" }, "vinculum", "")}>
        start queued session
      </button>
    </div>
  ),
}));
vi.mock("./views/CreateTaskPage", async (importOriginal) => {
  const actual = await importOriginal<typeof CreateTaskModule>();
  const MockCreateTaskPage = ({
    initialDraft,
    initialPlaybook,
    initialPreset,
    onCreated,
    onOpened = () => {},
  }: {
    initialDraft?: BoardTask;
    initialPlaybook?: PlaybookRef;
    initialPreset?: Parameters<typeof actual.CreateTaskPage>[0]["initialPreset"];
    onCreated: (result: CreateTaskResult & { repoPath: string; selectedSessionId?: string }) => void;
    onOpened?: () => void;
  }) => {
    useEffect(() => onOpened(), [onOpened]);
    useEffect(() => {
      createTaskEffects.mounts += 1;
    }, []);
    const result: CreateTaskResult & { repoPath: string } = {
      repoPath: task.repo_path,
      task,
      sessions: [session("root-a"), session("root-b")],
      executions: [],
      creation: "partial",
      start: "failed",
      errors: [{ stage: "launch", code: "launch_failed", message: "binary missing" }],
    };
    return (
      <div>
        <span>create task:{initialDraft?.slug}</span>
        <span>create playbook:{initialPlaybook?.key}</span>
        <span>create preset:{initialPreset?.name}</span>
        <button type="button" onClick={() => onCreated(result)}>
          open created task
        </button>
        <button type="button" onClick={() => onCreated({ ...result, selectedSessionId: "root-b" })}>
          open second created session
        </button>
        <button type="button" onClick={() => onCreated({ ...result, task: null, sessions: [] })}>
          report failed creation
        </button>
      </div>
    );
  };
  return {
    CreateTaskPage: (props: Parameters<typeof actual.CreateTaskPage>[0]) => (actualCreation.enabled ? <actual.CreateTaskPage {...props} /> : <MockCreateTaskPage {...props} />),
  };
});
const settingsSectionStub = vi.hoisted(() => ({ sections: [] as { key: "agents.systemPrompt"; label: string }[], real: false }));
vi.mock("./views/Settings", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./views/Settings")>();
  const MockSettings = ({
    appearance,
    onAppearanceChange,
    onNotificationsChange,
    onCustomSystemPromptDirtyChange,
  }: {
    appearance: AppearancePrefs;
    onAppearanceChange: (next: AppearancePrefs) => void;
    onNotificationsChange: (next: NotificationPrefs) => void;
    onCustomSystemPromptDirtyChange?: (dirty: boolean) => void;
  }) => {
    const [draft, setDraft] = useState("");
    useEffect(() => onCustomSystemPromptDirtyChange?.(false), [onCustomSystemPromptDirtyChange]);
    return (
      <div>
        <textarea
          aria-label="custom system prompt draft"
          value={draft}
          onChange={(event) => {
            setDraft(event.target.value);
            onCustomSystemPromptDirtyChange?.(true);
          }}
        />
        <button type="button" onClick={() => onNotificationsChange({ ...notificationPrefs, dock_badge_failures: false })}>
          save notification settings
        </button>
        <button type="button" onClick={() => onAppearanceChange({ ...appearance, startup_view: "list" })}>
          save task list startup
        </button>
        <button
          type="button"
          onClick={() => {
            setDraft("exact dirty New Task draft");
            onCustomSystemPromptDirtyChange?.(true);
          }}
        >
          draft custom system prompt
        </button>
        <button type="button" onClick={() => onCustomSystemPromptDirtyChange?.(false)}>
          save custom system prompt
        </button>
      </div>
    );
  };
  return {
    SECTIONS: settingsSectionStub.sections,
    Settings: (props: Parameters<typeof actual.Settings>[0]) => (settingsSectionStub.real ? <actual.Settings {...props} /> : <MockSettings {...props} />),
  };
});
vi.mock("./views/SessionView", () => ({
  SessionView: ({
    id,
    intent,
    active,
    follow,
    onBack,
    onStartFresh,
    onStartReviewHandoff,
  }: {
    id: string;
    intent?: string;
    active?: boolean;
    follow?: object;
    onBack: () => void;
    onStartFresh: () => void;
    onStartReviewHandoff: (source: { task: string; session: string; artifact: string }) => void;
  }) => {
    return (
      <div>
        <span>session:{id}</span>
        <span>session intent:{intent}</span>
        <span>session active:{String(active)}</span>
        <span>session follow:{String(!!follow)}</span>
        <button type="button" onClick={onBack}>
          back from session
        </button>
        <button type="button" onClick={onStartFresh}>
          start fresh
        </button>
        <button type="button" onClick={() => onStartReviewHandoff({ task: task.slug, session: id, artifact: "06-implementation.md" })}>
          review handoff
        </button>
      </div>
    );
  },
}));

const handoffResult: ReviewHandoffResult = {
  target_repo_path: task.repo_path,
  start: "not_requested",
  errors: [],
  target_artifact: "07-review.md",
  target_session: session("review-target", "review-findings"),
  source_record: {
    version: 1,
    direction: "source",
    source_task: task.slug,
    source_session: "global-design",
    source_artifact: "06-implementation.md",
    target_task: "review-task",
    target_artifact: "07-review.md",
    target_session: "review-target",
    target_phase: "review-findings",
    created_at_ms: 1,
  },
  target_record: {
    version: 1,
    direction: "target",
    source_task: task.slug,
    source_session: "global-design",
    source_artifact: "06-implementation.md",
    target_task: "review-task",
    target_artifact: "07-review.md",
    target_session: "review-target",
    target_phase: "review-findings",
    created_at_ms: 1,
  },
};

vi.mock("./views/ReviewHandoffPage", () => ({
  ReviewHandoffPage: ({ onConfirmed }: { onConfirmed: (result: ReviewHandoffResult) => Promise<void> }) => (
    <button type="button" onClick={() => void onConfirmed(handoffResult)}>
      confirm review handoff
    </button>
  ),
}));

/** The host list the setup screen reads to decide whether onboarding runs on the repo it just opened. */
const localHost = (onboarded: boolean): HostEntry => ({ host_id: "local", label: "This computer", local: true, onboarded, remote: null });

beforeEach(() => {
  settingsSectionStub.sections.length = 0;
  settingsSectionStub.real = false;
  fakeSettings.reset();
  for (const repo of ["/repo", "/other", "/foreign"]) fakeSettings.serve(repo, (overrides) => effectiveOf(appConfig.global, overrides));
  ipcMocks.readGlobalSettings.mockResolvedValue(appConfig.global);
  ipcMocks.writeGlobalSettings.mockImplementation(async (next) => next);
  ipcMocks.onGlobalSettingsRemoteSync.mockImplementation(() => () => {});
  actualCreation.enabled = false;
  createTaskEffects.mounts = 0;
  actualProviders.enabled = false;
  actualProviders.manualProps = null;
  namingScenario.realSessions = false;
  namingScenario.realTasks = false;
  namingScenario.realTaskDetail = false;
  Element.prototype.scrollIntoView = vi.fn();
  fakeBoard.reset();
  fakeArtifacts.reset();
  fakeBoard.set({ tasks: [task] as never });
  sessionWrites.renameSession.mockReset();
  ipcMocks.readAppConfig.mockResolvedValue(appConfig);
  sessionWrites.createSession.mockResolvedValue({ session: session("created-implementation", "implementation"), execution: null, start: "started" });
  sessionWrites.startSession.mockResolvedValue({ session: session("queued-design"), execution: null, start: "started" });
  playbookMocks.listPlaybookCatalog.mockResolvedValue({ candidates: [], picker_preferences: { order: [], entries: [] }, diagnostics: [] });
  sessionWrites.markSessionNotificationRead.mockResolvedValue(undefined);
  ipcMocks.setActiveRepo.mockResolvedValue(appConfig);
  ipcMocks.setHostOnboarded.mockResolvedValue(undefined);
  ipcMocks.listHosts.mockResolvedValue([localHost(true)]);
  ipcMocks.remoteHosts.mockResolvedValue([]);
  sessionWrites.clearSessionNotifications.mockResolvedValue(undefined);
  ipcMocks.setDockBadgeCount.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
  window.localStorage.clear();
});

it("shows the setup screen alone: Chat and Team, which the window frame draws, do not draw over it", async () => {
  ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, active_repo: "", appearance: { ...appConfig.appearance, startup_view: "chat" } });
  render(<App />);
  await screen.findByTestId("setup-screen");
  expect([...document.querySelectorAll<HTMLElement>("main > .view")].filter((view) => !view.hidden)).toEqual([]);
});

describe("Team tab", () => {
  const openTeam = async () => {
    vi.mocked(ipc.accountTeams).mockResolvedValue({ pots: [{ teamId: "team-1", name: "SuperTech1", role: "member", balanceCents: 0 }], pendingInvites: [] });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Team" }));
    await screen.findByRole("heading", { name: "Team" });
  };

  it("stays, with its open view, when the teams request fails on return to the window", async () => {
    await openTeam();
    vi.mocked(ipc.accountTeams).mockClear().mockRejectedValue("accounts answered 503");
    await act(async () => {
      fireEvent.focus(window);
    });
    expect(ipc.accountTeams).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Team" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Team" })).toBeTruthy();
  });

  it("goes, and its open view moves to Chat, when the account has no teams", async () => {
    await openTeam();
    vi.mocked(ipc.accountTeams).mockResolvedValue({ pots: [], pendingInvites: [] });
    await act(async () => {
      fireEvent.focus(window);
    });
    expect(screen.queryByRole("button", { name: "Team" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Team" })).toBeNull();
    expect(screen.getByTestId("chat-view-mock").dataset.active).toBe("true");
  });

  it("goes when the page itself learns the account has no teams", async () => {
    vi.mocked(ipc.accountTeams).mockResolvedValue({ pots: [{ teamId: "team-1", name: "SuperTech1", role: "member", balanceCents: 0 }], pendingInvites: [] });
    render(<App />);
    const tab = await screen.findByRole("button", { name: "Team" });
    vi.mocked(ipc.accountTeams).mockResolvedValue({ pots: [], pendingInvites: [] });
    fireEvent.click(tab);
    await waitFor(() => expect(screen.getByTestId("chat-view-mock").dataset.active).toBe("true"));
    expect(screen.queryByRole("button", { name: "Team" })).toBeNull();
  });

  it("does not come back when the page's own slow answer arrives after it has gone", async () => {
    const member = { pots: [{ teamId: "team-1", name: "SuperTech1", role: "member", balanceCents: 0 }], pendingInvites: [] };
    vi.mocked(ipc.accountTeams).mockResolvedValue(member);
    render(<App />);
    const tab = await screen.findByRole("button", { name: "Team" });
    const waiting: ((teams: typeof member) => void)[] = [];
    vi.mocked(ipc.accountTeams).mockImplementation(() => new Promise((resolve) => waiting.push(resolve)));
    fireEvent.click(tab);
    await waitFor(() => expect(waiting.length).toBeGreaterThan(0));
    vi.mocked(ipc.accountTeams).mockResolvedValue({ pots: [], pendingInvites: [] });
    await act(async () => {
      fireEvent.focus(window);
    });
    expect(screen.queryByRole("button", { name: "Team" })).toBeNull();
    await act(async () => {
      for (const answer of waiting) answer(member);
    });
    expect(screen.queryByRole("button", { name: "Team" })).toBeNull();
  });

  it("shows the next account nothing of the last one's, even when its own requests fail", async () => {
    const signedIn = { signedIn: true, email: "a@example.com", plan: null, paid: false, unavailable: false };
    vi.mocked(ipc.accountStatus).mockResolvedValue(signedIn);
    vi.mocked(ipc.accountRefresh).mockResolvedValue(signedIn);
    vi.mocked(ipc.accountSignIn).mockResolvedValue({ ...signedIn, email: "b@example.com" });
    vi.mocked(ipc.accountSignOut).mockResolvedValue({ ...signedIn, signedIn: false, email: null, remoteRevoked: true });
    vi.mocked(ipc.accountTeamShares).mockResolvedValue({ shares: [{ id: "s1", team_id: "team-1", name: "billing-service", mine: false }] });
    vi.mocked(ipc.accountTeamShare).mockResolvedValue({ tasks: [{ task_slug: "retry-invoices" }], artifacts: [], comments: [] });
    await openTeam();
    fireEvent.click(await screen.findByText("billing-service"));
    await screen.findAllByText("retry-invoices");

    const account = async (item: string) => {
      fireEvent.click(await screen.findByRole("button", { name: "Account" }));
      fireEvent.click(await screen.findByRole("menuitem", { name: item }));
    };
    await account("Sign out");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Team" })).toBeNull());
    vi.mocked(ipc.accountTeams).mockResolvedValue({ pots: [{ teamId: "team-2", name: "Northwind", role: "member", balanceCents: 0 }], pendingInvites: [] });
    await account("Sign in");
    const tab = await screen.findByRole("button", { name: "Team" });
    vi.mocked(ipc.accountTeams).mockRejectedValue("accounts answered 503");
    vi.mocked(ipc.accountTeamShares).mockRejectedValue("accounts answered 503");
    vi.mocked(ipc.accountTeamShare).mockRejectedValue("accounts answered 503");
    fireEvent.click(tab);
    expect(screen.queryAllByText("retry-invoices")).toEqual([]);
    expect(await screen.findByText("Couldn't load your teams or shared daemons")).toBeTruthy();
    expect(screen.queryByText("billing-service")).toBeNull();
  });

  it("sends Back to Chat when the tab went away behind the view opened from it", async () => {
    await openTeam();
    fireEvent.keyDown(document.body, { key: "n", metaKey: true });
    await screen.findByText(/^create task:/);
    vi.mocked(ipc.accountTeams).mockResolvedValue({ pots: [], pendingInvites: [] });
    await act(async () => {
      fireEvent.focus(window);
    });
    expect(screen.queryByRole("button", { name: "Team" })).toBeNull();
    fireEvent.keyDown(document.body, { key: "Escape" });
    await waitFor(() => expect(screen.getByTestId("chat-view-mock").dataset.active).toBe("true"));
  });
});

it("opens Playbooks from the top tab after selecting a repository, without an intro shortcut", async () => {
  ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, active_repo: "" });
  render(<App />);
  await screen.findByTestId("setup-screen");
  expect(screen.queryByRole("button", { name: "Playbooks" })).toBeNull();

  fireEvent.click(screen.getByTitle(task.repo_path));
  fireEvent.click(await screen.findByRole("button", { name: "Playbooks" }));
  await screen.findByRole("list", { name: "Playbook library" });
});

it("opens How playbooks work from the Playbooks library", async () => {
  render(<App />);
  fireEvent.click(await screen.findByRole("button", { name: "Playbooks" }));
  fireEvent.click(await screen.findByRole("button", { name: "How playbooks work" }));
  expect(await screen.findByRole("dialog", { name: "How playbooks work" })).toBeTruthy();
  expect(screen.getByTestId("onboarding-step-overview")).toBeTruthy();
});

it("replays onboarding from the command palette", async () => {
  render(<App />);
  await screen.findByRole("button", { name: "open list task" });
  fireEvent.keyDown(window, { key: "k", metaKey: true });
  fireEvent.change(await screen.findByRole("combobox"), { target: { value: "onboarding" } });
  fireEvent.click(await screen.findByRole("option", { name: /Replay onboarding/ }));
  expect(await screen.findByRole("dialog", { name: "Alinery onboarding" })).toBeTruthy();
  expect(screen.getByTestId("onboarding-step-provider")).toBeTruthy();
});

describe("task list starter actions", () => {
  it.each([
    ["use list playbook", "create preset:"],
    ["use list preset", "create preset:Audit error handling and edge-case failure modes"],
  ])("passes %s into the new-task form", async (action, preset) => {
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: action }));
    await screen.findByText("create playbook:bug-hunting");
    expect(screen.getByText(preset)).toBeTruthy();
    expect(taskWrites.createTaskForRepo).not.toHaveBeenCalled();
  });

  it("reopens the playbook guide from Tasks", async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "show list guide" }));
    expect(await screen.findByRole("dialog", { name: "How playbooks work" })).toBeTruthy();
    expect(screen.getByTestId("onboarding-step-overview")).toBeTruthy();
    // The guide is not onboarding: closing it marks nothing.
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "How playbooks work" })).toBeNull());
    expect(ipcMocks.setHostOnboarded).not.toHaveBeenCalled();
  });
});

/** The state of an install whose first host has not run onboarding. */
const notOnboarded = () => ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, local_onboarded: false });

async function expandOpenProject() {
  await screen.findByTestId("setup-screen");
  fireEvent.click(screen.getByRole("button", { name: /^Open a project/ }));
}

describe("onboarding gate", () => {
  function resumeFirstTask(saved: string) {
    notOnboarded();
    window.localStorage.setItem("alinery.onboardingStep.v1", saved);
    readEffectiveConfig.mockResolvedValue(appConfig.global);
    playbookMocks.readPlaybook.mockImplementation(bundledPlaybook);
    render(<App />);
  }

  it.each([
    { repository: "with existing tasks", tasks: [task] },
    { repository: "without tasks", tasks: [] },
  ])("previews a first task $repository and only marks the host and opens Home after Start", async ({ tasks }) => {
    fakeBoard.set({ tasks: tasks as never });
    taskWrites.createTaskForRepo.mockResolvedValue({ task, creation: "ready", start: "started", errors: [] });
    resumeFirstTask("launch");
    await screen.findByTestId("onboarding-step-kickoff");
    fireEvent.change(await screen.findByRole("textbox", { name: "Say it in a sentence" }), { target: { value: "Build a new feature" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(screen.getByRole("heading", { name: "Build a new feature" })).toBeTruthy();
    expect(ipcMocks.setHostOnboarded).not.toHaveBeenCalled();
    expect(taskWrites.createTaskForRepo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Start this task" }));
    await screen.findByTestId("home-view-mock");
    expect(screen.queryByRole("dialog", { name: "Alinery onboarding" })).toBeNull();
    expect(taskWrites.createTaskForRepo).toHaveBeenCalledWith({
      repoPath: task.repo_path,
      request: expect.objectContaining({ name: "Build a new feature", start: true, playbook: expect.objectContaining({ reference: { scope: "bundled", key: "superdevelop" } }) }),
    });
    expect(ipcMocks.setHostOnboarded).toHaveBeenCalledWith("local", true);
    expect(window.localStorage.getItem("alinery.onboardingStep.v1")).toBeNull();
    expect(taskWrites.writeDraftForRepo).not.toHaveBeenCalled();
  });

  it("saves the chosen playbook and sentence on Skip without starting a task", async () => {
    taskWrites.writeDraftForRepo.mockResolvedValue(task);
    resumeFirstTask("goal");
    fireEvent.click(await screen.findByRole("radio", { name: /^Fix something/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "Say it in a sentence" }), { target: { value: "Fix a bug. Login fails." } });
    fireEvent.click(await screen.findByRole("button", { name: "Skip to Home" }));
    await screen.findByTestId("home-view-mock");
    expect(taskWrites.writeDraftForRepo).toHaveBeenCalledWith(
      expect.objectContaining({ playbook: { scope: "bundled", key: "bug-hunting" }, name: "Fix a bug", description: "Fix a bug. Login fails." }),
    );
    expect(ipcMocks.setHostOnboarded).toHaveBeenCalledWith("local", true);
    expect(taskWrites.createTaskForRepo).not.toHaveBeenCalled();
  });

  it.each(["provider", "kickoff"])("ignores Escape and backdrop clicks during %s", async (saved) => {
    resumeFirstTask(saved);
    const dialog = await screen.findByRole("dialog", { name: "Alinery onboarding" });
    await screen.findByTestId(`onboarding-step-${saved}`);
    fireEvent.keyDown(dialog, { key: "Escape" });
    fireEvent(dialog, new Event("cancel", { bubbles: true, cancelable: true }));
    fireEvent.click(dialog, { clientX: -1 });
    expect(screen.getByRole("dialog", { name: "Alinery onboarding" })).toBe(dialog);
    expect(ipcMocks.setHostOnboarded).not.toHaveBeenCalled();
    expect(taskWrites.createTaskForRepo).not.toHaveBeenCalled();
  });

  it("waits for the host lookup and onboarding before offering provider setup", async () => {
    ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, active_repo: "", local_onboarded: false });
    let resolveHosts!: (hosts: HostEntry[]) => void;
    const hosts = new Promise<HostEntry[]>((resolve) => {
      resolveHosts = resolve;
    });
    ipcMocks.listHosts.mockReturnValue(hosts);
    render(<App />);
    const repo = await screen.findByTitle(task.repo_path);
    await act(async () => {
      fireEvent.click(repo);
    });
    expect(ipcMocks.listHosts).toHaveBeenCalledOnce();
    expect(screen.queryByTestId("provider-setup:auto")).toBeNull();

    await act(async () => resolveHosts([localHost(false)]));
    const onboarding = await screen.findByRole("dialog", { name: "Alinery onboarding" });
    expect(screen.queryByTestId("provider-setup:auto")).toBeNull();
    fireEvent.click(within(onboarding).getByRole("button", { name: "Skip to Home" }));
    await screen.findByTestId("provider-setup:auto");
  });

  it("suspends the provider offer while adding a repository and restores it on cancel", async () => {
    render(<App />);
    await screen.findByTestId("provider-setup:auto");
    fireEvent.click(screen.getByRole("button", { name: "Add repository" }));
    const setup = await screen.findByRole("dialog", { name: "Where should Alinery work?" });
    expect(screen.queryByTestId("provider-setup:auto")).toBeNull();
    fireEvent.click(within(setup).getByRole("button", { name: "Cancel" }));
    await screen.findByTestId("provider-setup:auto");
  });

  it("keeps the app's shortcuts off the page behind Add repository", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Add repository" }));
    await screen.findByRole("dialog", { name: "Where should Alinery work?" });
    fireEvent.keyDown(document.body, { key: "n", metaKey: true });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(screen.getByRole("button", { name: "open list task" })).toBeTruthy();
  });

  it("returns to the provider step after cancelling Change repository without marking the host", async () => {
    notOnboarded();
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Change repository" }));
    const setup = await screen.findByRole("dialog", { name: "Where should Alinery work?" });
    expect(ipcMocks.setHostOnboarded).not.toHaveBeenCalled();
    fireEvent.click(within(setup).getByRole("button", { name: "Cancel" }));
    await screen.findByTestId("onboarding-step-provider");
    expect(screen.queryByTestId("setup-screen")).toBeNull();
    expect(ipcMocks.setHostOnboarded).not.toHaveBeenCalled();
  });

  it("keeps the first task's sentence while Change repository is open and cancelled", async () => {
    resumeFirstTask("kickoff");
    fireEvent.change(await screen.findByRole("textbox", { name: "Say it in a sentence" }), { target: { value: "Build a tracker" } });
    fireEvent.click(screen.getByRole("tab", { name: /Provider/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Change repository" }));
    const setup = await screen.findByRole("dialog", { name: "Where should Alinery work?" });
    fireEvent.click(within(setup).getByRole("button", { name: "Cancel" }));
    fireEvent.click(await screen.findByRole("tab", { name: /First task/ }));
    expect(await screen.findByRole("textbox", { name: "Say it in a sentence" })).toHaveProperty("value", "Build a tracker");
  });

  it("stays under the setup dialog, sentence and all, when the picked project does not open", async () => {
    ipcMocks.setActiveRepo.mockRejectedValueOnce(new Error("no answer"));
    resumeFirstTask("kickoff");
    fireEvent.change(await screen.findByRole("textbox", { name: "Say it in a sentence" }), { target: { value: "Build a tracker" } });
    fireEvent.click(screen.getByRole("tab", { name: /Provider/ }));
    const onboarding = screen.getByRole("dialog", { name: "Alinery onboarding" });
    fireEvent.click(await screen.findByRole("button", { name: "Change repository" }));
    const setup = await screen.findByRole("dialog", { name: "Where should Alinery work?" });
    fireEvent.click(within(setup).getByTitle(task.repo_path));
    expect(await within(setup).findByText(/no answer/)).toBeTruthy();
    // The same element: a new one would be shown above the setup dialog.
    expect(screen.getByRole("dialog", { name: "Alinery onboarding" })).toBe(onboarding);
    fireEvent.click(within(setup).getByRole("button", { name: "Cancel" }));
    fireEvent.click(screen.getByRole("tab", { name: /First task/ }));
    expect(await screen.findByRole("textbox", { name: "Say it in a sentence" })).toHaveProperty("value", "Build a tracker");
  });

  it("still knows Alinery set up Git in a project that is picked again from the list", async () => {
    window.localStorage.setItem("alinery.projectStart.v1", JSON.stringify({ repo: task.repo_path, start: "git" }));
    ipcMocks.listHosts.mockResolvedValue([localHost(false)]);
    resumeFirstTask("provider");
    fireEvent.click(await screen.findByRole("button", { name: "Change repository" }));
    const setup = await screen.findByRole("dialog", { name: "Where should Alinery work?" });
    fireEvent.click(within(setup).getByTitle(task.repo_path));
    await waitFor(() => expect(screen.queryByTestId("setup-screen")).toBeNull());
    fireEvent.click(await screen.findByRole("tab", { name: /First task/ }));
    expect(await screen.findByText(/files that were already in this folder/)).toBeTruthy();
  });

  describe("files a project's history does not have yet", () => {
    const rows = [
      { path: "src/", files: 3, bytes: 3000, reason: null, inside: ["a", "b", "c"] },
      { path: ".env", files: 1, bytes: 20, reason: "private", inside: [] },
    ];
    const pickAgain = async () => {
      ipcMocks.listHosts.mockResolvedValue([localHost(false)]);
      resumeFirstTask("provider");
      fireEvent.click(await screen.findByRole("button", { name: "Change repository" }));
      fireEvent.click(within(await screen.findByRole("dialog", { name: "Where should Alinery work?" })).getByTitle(task.repo_path));
    };
    const reopen = async () => {
      gitMocks.listFirstFilesForRepo.mockResolvedValue({ rows, packages: [], unlisted: false, unreadable: false });
      await pickAgain();
      return screen.findByRole("dialog", { name: /^Add your files to/ });
    };
    const firstTask = async () => {
      await waitFor(() => expect(screen.queryByTestId("setup-screen")).toBeNull());
      fireEvent.click(await screen.findByRole("tab", { name: /First task/ }));
      await screen.findByRole("textbox", { name: "Say it in a sentence" });
    };

    it("offers them before setup closes, and is done with it once they are added", async () => {
      window.localStorage.setItem("alinery.projectStart.v1", JSON.stringify({ repo: task.repo_path, start: "git" }));
      const offer = await reopen();
      expect(screen.getByTestId("setup-screen")).toBeTruthy();
      fireEvent.click(within(offer).getByRole("button", { name: /^Add 3 files/ }));
      await firstTask();
      expect(gitMocks.addFirstFilesForRepo).toHaveBeenCalledWith(task.repo_path, ["src/"]);
      expect(screen.queryByText(/files that were already in this folder/)).toBeNull();
      expect(window.localStorage.getItem("alinery.projectStart.v1")).toBeNull();
    });

    it.each([
      ["drops the note once there is nothing left to add", async () => ({ rows: [], packages: [], unlisted: false, unreadable: false }), 0],
      ["keeps the note when it could not ask", () => Promise.reject(new Error("no answer")), 1],
    ])("%s", async (_, answer, notes) => {
      window.localStorage.setItem("alinery.projectStart.v1", JSON.stringify({ repo: task.repo_path, start: "git" }));
      gitMocks.listFirstFilesForRepo.mockImplementation(answer);
      await pickAgain();
      await firstTask();
      expect(screen.queryAllByText(/files that were already in this folder/)).toHaveLength(notes);
    });

    it("goes on without them after Not now, and offers them again from the first task", async () => {
      fireEvent.click(within(await reopen()).getByRole("button", { name: "Not now" }));
      await firstTask();
      expect(gitMocks.addFirstFilesForRepo).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Choose files to add…" }));
      fireEvent.click(within(await screen.findByRole("dialog", { name: /^Add your files to/ })).getByRole("button", { name: /^Add 3 files/ }));
      await waitFor(() => expect(screen.queryByText(/files that were already in this folder/)).toBeNull());
      expect(window.localStorage.getItem("alinery.projectStart.v1")).toBeNull();
    });
  });

  it("leaves a replay for an already onboarded repository without marking the host again", async () => {
    await renderApp();
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    fireEvent.change(await screen.findByRole("combobox"), { target: { value: "onboarding" } });
    fireEvent.click(await screen.findByRole("option", { name: /Replay onboarding/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Change repository" }));
    const setup = await screen.findByRole("dialog", { name: "Where should Alinery work?" });
    fireEvent.click(within(setup).getByTitle(task.repo_path));
    await screen.findByTestId("provider-setup:auto");
    expect(screen.queryByTestId("onboarding-flow")).toBeNull();
    expect(ipcMocks.setHostOnboarded).not.toHaveBeenCalled();
  });

  it("leaves Playbooks to show onboarding when setup opens a repository on a new host", async () => {
    const remote = "alinery+ssh://builder/srv/app";
    const config = {
      ...appConfig,
      known_repos: [remote, task.repo_path],
      remote_hosts: { builder: { label: "builder", ssh_args: ["me@builder"], onboarded: true } },
      local_onboarded: false,
    };
    ipcMocks.readAppConfig.mockResolvedValue({ ...config, active_repo: remote, appearance: { ...appConfig.appearance, startup_view: "playbooks" } });
    ipcMocks.setActiveRepo.mockResolvedValue(config);
    ipcMocks.listHosts.mockResolvedValue([localHost(false)]);
    render(<App />);
    await screen.findByRole("list", { name: "Playbook library" });
    fireEvent.click(screen.getByRole("button", { name: "Add repository" }));
    const setup = await screen.findByRole("dialog", { name: "Where should Alinery work?" });
    fireEvent.click(within(setup).getByTitle(task.repo_path));
    await screen.findByRole("dialog", { name: "Alinery onboarding" });
    expect(screen.getByRole("button", { name: "open list task" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Playbook library" })).toBeNull();
  });

  it("opens a repository on a host that has run onboarding straight onto its board", async () => {
    ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, active_repo: "" });
    render(<App />);
    await screen.findByTestId("setup-screen");
    fireEvent.click(screen.getByTitle(task.repo_path));
    await screen.findByRole("button", { name: "open list task" });
    expect(screen.queryByTestId("onboarding-flow")).toBeNull();
    expect(ipcMocks.setHostOnboarded).not.toHaveBeenCalled();
  });

  it("runs onboarding on the first repository of an ssh host, marks only that host, and skips it for the second", async () => {
    const remoteKey = "alinery+ssh://box-a1b2c3/srv/app";
    const remoteHost: RemoteHostView = {
      host_id: "box-a1b2c3",
      label: "box",
      destination: "me@box",
      state: "connected",
      gave_up: false,
      phase: "",
      error: null,
      home: "/home/me",
      platform: "Linux x86_64",
      sharing_reviewed: true,
      erased_sign_ins: [],
    };
    ipcMocks.remoteHosts.mockResolvedValue([remoteHost]);
    ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, active_repo: "", known_repos: [remoteKey, "alinery+ssh://box-a1b2c3/srv/second"] });
    ipcMocks.setActiveRepo.mockImplementation(async (path: string) => ({ ...appConfig, active_repo: path, known_repos: [remoteKey, "alinery+ssh://box-a1b2c3/srv/second"] }));
    // This computer has run onboarding; the new host has not.
    ipcMocks.listHosts.mockResolvedValue([localHost(true), { host_id: "box-a1b2c3", label: "box", local: false, onboarded: false, remote: remoteHost }]);
    render(<App />);
    await expandOpenProject();
    fireEvent.click(screen.getByRole("tab", { name: /SSH/ }));
    fireEvent.change(screen.getByLabelText("SSH host"), { target: { value: "box-a1b2c3" } });
    fireEvent.click(await screen.findByTitle("box-a1b2c3:/srv/app"));
    await screen.findByTestId("onboarding-step-provider");
    expect(ipcMocks.setActiveRepo).toHaveBeenCalledWith(remoteKey);

    fireEvent.click(await screen.findByRole("button", { name: "Skip to Home" }));
    await waitFor(() => expect(ipcMocks.setHostOnboarded).toHaveBeenCalledWith("box-a1b2c3", true));
    expect(ipcMocks.setHostOnboarded).not.toHaveBeenCalledWith("local", true);

    // The mark is now set on that host, so a second repository there skips onboarding.
    ipcMocks.listHosts.mockResolvedValue([localHost(true), { host_id: "box-a1b2c3", label: "box", local: false, onboarded: true, remote: remoteHost }]);
    ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, active_repo: "", known_repos: ["alinery+ssh://box-a1b2c3/srv/second"] });
    cleanup();
    render(<App />);
    await expandOpenProject();
    fireEvent.click(screen.getByRole("tab", { name: /SSH/ }));
    fireEvent.change(screen.getByLabelText("SSH host"), { target: { value: "box-a1b2c3" } });
    fireEvent.click(await screen.findByTitle("box-a1b2c3:/srv/second"));
    await screen.findByRole("button", { name: "open list task" });
    expect(screen.queryByTestId("onboarding-flow")).toBeNull();
  });

  it("asks to restart a just-connected host's daemon that another version started, and restarts it on yes", async () => {
    const remoteKey = "alinery+ssh://box-a1b2c3/srv/app";
    const remoteHost: RemoteHostView = {
      host_id: "box-a1b2c3",
      label: "box",
      destination: "me@box",
      state: "connected",
      gave_up: false,
      phase: "",
      error: null,
      home: "/home/me",
      platform: "Linux x86_64",
      sharing_reviewed: true,
      erased_sign_ins: [],
    };
    const conflict = {
      repo: remoteKey,
      app_protocol: 40,
      app_config_identity: "x",
      owners: [],
      issues: ["protocol 39, this app speaks 40"],
      repairable_tasks: [],
      outdated: false,
    };
    const extra = ipcMocks as Record<string, unknown>;
    extra.daemonStatus = vi.fn(async () => ({ mode: "local", extra_lanes: 0, stale_lanes: 0, repo: remoteKey, build_drift: false, conflict, repo_busy: false }));
    extra.stopDaemon = vi.fn(async () => undefined);
    try {
      ipcMocks.remoteHosts.mockResolvedValue([remoteHost]);
      ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, active_repo: "", known_repos: [remoteKey] });
      ipcMocks.setActiveRepo.mockImplementation(async (path: string) => ({ ...appConfig, active_repo: path, known_repos: [remoteKey] }));
      ipcMocks.listHosts.mockResolvedValue([localHost(true), { host_id: "box-a1b2c3", label: "box", local: false, onboarded: true, remote: remoteHost }]);
      render(<App />);
      await expandOpenProject();
      fireEvent.click(screen.getByRole("tab", { name: /SSH/ }));
      fireEvent.change(screen.getByLabelText("SSH host"), { target: { value: "box-a1b2c3" } });
      fireEvent.click(await screen.findByTitle("box-a1b2c3:/srv/app"));
      // Uncounted sessions: the button says it stops all of them.
      fireEvent.click(await screen.findByRole("button", { name: "Stop all sessions and restart" }));
      await waitFor(() => expect(extra.stopDaemon).toHaveBeenCalledWith(remoteKey));
    } finally {
      delete extra.daemonStatus;
      delete extra.stopDaemon;
    }
  });

  it("offers a configured install onboarding once at the provider, then lands on Home after Skip", async () => {
    notOnboarded();
    render(<App />);
    await screen.findByTestId("onboarding-step-provider");
    // Content mounts before Dialog's opening effect: wait for the accessible modal over the board.
    expect(await screen.findByRole("dialog", { name: "Alinery onboarding" })).toBeTruthy();

    fireEvent.click(await screen.findByRole("button", { name: "Skip to Home" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Alinery onboarding" })).toBeNull());
    await screen.findByTestId("home-view-mock");
    expect(ipcMocks.setHostOnboarded).toHaveBeenCalledWith("local", true);

    // The shell now answers with the mark set.
    cleanup();
    ipcMocks.readAppConfig.mockResolvedValue(appConfig);
    render(<App />);
    await screen.findByRole("button", { name: "open list task" });
    expect(screen.queryByTestId("onboarding-flow")).toBeNull();
  });

  it("keeps workspace shortcuts and focus inside the open guide", async () => {
    notOnboarded();
    render(<App />);
    await screen.findByTestId("onboarding-step-provider");
    const guide = await screen.findByRole("dialog", { name: "Alinery onboarding" });
    const skip = within(guide).getByRole("button", { name: "Skip to Home" });
    vi.useFakeTimers();
    try {
      fireEvent.keyDown(skip, { key: "n", metaKey: true });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(screen.queryByRole("button", { name: "open created task" })).toBeNull();
      fireEvent.keyDown(skip, { key: "k", metaKey: true });
      expect(screen.getAllByRole("dialog")).toHaveLength(1);
      expect(guide.contains(document.activeElement)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets a nested provider dialog dismiss without completing the guide", async () => {
    actualProviders.enabled = true;
    notOnboarded();
    window.localStorage.setItem("alinery.onboardingStep.v1", "provider");
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /^API keys/ }));
    const provider = await screen.findByRole("dialog", { name: /providers/i });
    const accounts = within(provider).getByRole("tab", { name: "Accounts" });
    accounts.focus();
    expect(fireEvent.keyDown(accounts, { key: "Escape" })).toBe(true);
    fireEvent(provider, new Event("cancel", { bubbles: true, cancelable: true }));
    const guide = await screen.findByRole("dialog", { name: "Alinery onboarding" });
    expect(ipcMocks.setHostOnboarded).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: /providers/i })).toBeNull();
    fireEvent.click(within(guide).getByRole("button", { name: "Skip to Home" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Alinery onboarding" })).toBeNull());
    expect(ipcMocks.setHostOnboarded).toHaveBeenCalledWith("local", true);
  });

  it("resumes an interrupted first run at the saved step once a repository exists", async () => {
    notOnboarded();
    window.localStorage.setItem("alinery.onboardingStep.v1", "goal");
    render(<App />);
    await screen.findByTestId("onboarding-step-kickoff");
  });

  it("opens the setup screen on first run, then onboarding on the repository it opens", async () => {
    notOnboarded();
    ipcMocks.listHosts.mockResolvedValue([localHost(false)]);
    ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, active_repo: "", local_onboarded: false });
    render(<App />);
    // The setup screen comes first; onboarding does not open until a repository does.
    await screen.findByTestId("setup-screen");
    expect(screen.queryByTestId("onboarding-flow")).toBeNull();
    expect(ipcMocks.setHostOnboarded).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTitle(task.repo_path));
    await screen.findByTestId("onboarding-step-provider");
    expect(await screen.findByRole("dialog", { name: "Alinery onboarding" })).toBeTruthy();

    fireEvent.click(await screen.findByRole("button", { name: "Skip to Home" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Alinery onboarding" })).toBeNull());
    await screen.findByTestId("home-view-mock");
    expect(ipcMocks.setHostOnboarded).toHaveBeenCalledWith("local", true);
  });

  it("starts fresh: makes the folder, opens it and goes on to onboarding there", async () => {
    notOnboarded();
    ipcMocks.listHosts.mockResolvedValue([localHost(false)]);
    ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, active_repo: "", known_repos: [], local_onboarded: false });
    ipcMocks.createProjectFolder.mockResolvedValue({ kind: "initialized", root: "/repo" });
    render(<App />);
    await screen.findByTestId("setup-screen");
    fireEvent.click(screen.getByRole("button", { name: /^Start fresh/ }));
    fireEvent.change(screen.getByLabelText("Project name"), { target: { value: "Invoices" } });
    fireEvent.click(screen.getByRole("button", { name: "Create project" }));
    await screen.findByTestId("onboarding-step-provider");
    expect(readProjectStart("/repo")).toBe("fresh");
    expect(ipcMocks.createProjectFolder).toHaveBeenCalledWith("", "Invoices");
    expect(ipcMocks.setActiveRepo).toHaveBeenCalledWith("/repo");
    expect(screen.queryByTestId("setup-screen")).toBeNull();
  });

  it("asks about usage sharing only after onboarding finishes, and offers provider setup only after the answer", async () => {
    telemetryScenario.ask = true;
    try {
      notOnboarded();
      render(<App />);
      await screen.findByTestId("onboarding-step-provider");
      // The child can commit before Dialog's passive effect opens the native dialog.
      // Wait for the accessible interaction owner, not just content in a closed dialog.
      const onboarding = await screen.findByRole("dialog", { name: "Alinery onboarding" });
      expect(screen.queryByRole("alertdialog", { name: "Share anonymous usage?" })).toBeNull();
      expect(screen.queryByTestId("provider-setup:auto")).toBeNull();

      fireEvent.click(within(onboarding).getByRole("button", { name: "Skip to Home" }));
      await screen.findByTestId("home-view-mock");
      expect(screen.queryByRole("alertdialog", { name: "Share anonymous usage?" })).toBeNull();
      const dialog = await screen.findByRole("alertdialog", { name: "Share anonymous usage?" }, { timeout: 3000 });
      expect(screen.queryByTestId("provider-setup:auto")).toBeNull();

      fireEvent.click(within(dialog).getByRole("button", { name: "Don't share" }));
      await screen.findByTestId("provider-setup:auto");
    } finally {
      telemetryScenario.ask = false;
    }
  });

  it("still asks about usage sharing when changing repository ends onboarding", async () => {
    telemetryScenario.ask = true;
    try {
      const remote = "alinery+ssh://builder/srv/app";
      const config = {
        ...appConfig,
        known_repos: [remote, task.repo_path],
        remote_hosts: { builder: { label: "builder", ssh_args: ["me@builder"], onboarded: false } },
        local_onboarded: true,
      };
      ipcMocks.readAppConfig.mockResolvedValue({ ...config, active_repo: remote });
      ipcMocks.setActiveRepo.mockResolvedValue(config);
      render(<App />);
      fireEvent.click(await screen.findByRole("button", { name: "Change repository" }));
      const setup = await screen.findByRole("dialog", { name: "Where should Alinery work?" });
      fireEvent.click(within(setup).getByTitle(task.repo_path));

      const dialog = await screen.findByRole("alertdialog", { name: "Share anonymous usage?" }, { timeout: 3000 });
      expect(screen.queryByTestId("setup-screen")).toBeNull();
      expect(screen.queryByTestId("onboarding-flow")).toBeNull();
      expect(screen.queryByTestId("provider-setup:auto")).toBeNull();
      expect(ipcMocks.setHostOnboarded).not.toHaveBeenCalled();
      fireEvent.click(within(dialog).getByRole("button", { name: "Don't share" }));
      await screen.findByTestId("provider-setup:auto");
      expect(screen.queryByRole("alertdialog", { name: "Share anonymous usage?" })).toBeNull();
    } finally {
      telemetryScenario.ask = false;
    }
  });
});

async function renderApp() {
  render(<App />);
  await screen.findByRole("button", { name: "Search" });
}

describe("startup view", () => {
  it("opens the saved Home view at startup", async () => {
    ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, appearance: { ...DEFAULT_APPEARANCE, startup_view: "home" } });
    await renderApp();
    expect(screen.getByTestId("home-view-mock")).toBeTruthy();
    // An active session offers "Follow next session", and one that knows about following can turn it off elsewhere.
    expect(await screen.findByText("session active:false")).toBeTruthy();
    expect(screen.getByText("session follow:false")).toBeTruthy();
  });

  it("opens the saved Chat view at startup", async () => {
    ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, appearance: { ...DEFAULT_APPEARANCE, startup_view: "chat" } });
    await renderApp();
    expect(screen.getByTestId("chat-view-mock").dataset.active).toBe("true");
  });

  it("opens Chat with no startup preference despite a previously visited canvas", async () => {
    window.localStorage.setItem("alinery:navigation:active-grid-view", "default-kanban-plus");
    ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, appearance: { ...DEFAULT_APPEARANCE, startup_view: undefined } });

    await renderApp();

    expect(screen.getByTestId("chat-view-mock").dataset.active).toBe("true");
    expect(screen.queryByRole("button", { name: "open list task" })).toBeNull();
    expect(screen.queryByTestId("grid:view:default-kanban-plus")).toBeNull();
  });

  it("opens the task list with startup preference list despite a previously visited canvas", async () => {
    window.localStorage.setItem("alinery:navigation:active-grid-view", "default-kanban-plus");
    ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, appearance: { ...DEFAULT_APPEARANCE, startup_view: "list" } });

    await renderApp();

    expect(screen.getByRole("button", { name: "open list task" })).toBeTruthy();
    expect(screen.queryByTestId("grid:view:default-kanban-plus")).toBeNull();
  });

  it("opens the saved Sessions view at startup", async () => {
    ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, appearance: { ...DEFAULT_APPEARANCE, startup_view: "sessions" } });

    await renderApp();

    expect(screen.getByRole("button", { name: "open global session" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "open list task" })).toBeNull();
  });

  it("opens the saved Playbooks library at startup", async () => {
    ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, appearance: { ...DEFAULT_APPEARANCE, startup_view: "playbooks" } });

    await renderApp();

    expect(await screen.findByRole("list", { name: "Playbook library" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "open list task" })).toBeNull();
  });

  it("shows the setup screen when Playbooks is saved but no repository is selected", async () => {
    ipcMocks.readAppConfig.mockResolvedValue({
      ...appConfig,
      active_repo: "",
      appearance: { ...DEFAULT_APPEARANCE, startup_view: "playbooks" },
    });

    render(<App />);

    expect(await screen.findByTestId("setup-screen")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Playbook library" })).toBeNull();
  });

  it("keeps Chat hidden behind the setup screen when no repository is selected", async () => {
    ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, active_repo: "", appearance: DEFAULT_APPEARANCE });
    render(<App />);
    await screen.findByTestId("setup-screen");
    const chat = screen.queryByTestId("chat-view-mock");
    expect(chat === null || (chat.dataset.active === "false" && chat.closest("[hidden]") !== null)).toBe(true);
  });

  it("lands a new user on Home once onboarding is skipped", async () => {
    ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, local_onboarded: false, appearance: DEFAULT_APPEARANCE });
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Skip to Home" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Alinery onboarding" })).toBeNull());
    expect(screen.getByTestId("home-view-mock")).toBeTruthy();
    expect(screen.getByTestId("chat-view-mock").dataset.active).toBe("false");
    expect(screen.queryByRole("button", { name: "open list task" })).toBeNull();
  });

  it("keeps incomplete onboarding visible when Playbooks is saved", async () => {
    ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, local_onboarded: false, appearance: { ...DEFAULT_APPEARANCE, startup_view: "playbooks" } });

    render(<App />);

    expect(await screen.findByRole("dialog", { name: "Alinery onboarding" })).toBeTruthy();
    expect(screen.getByTestId("onboarding-step-provider")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Playbook library" })).toBeNull();
  });

  it("opens the saved configured canvas at startup", async () => {
    ipcMocks.readAppConfig.mockResolvedValue({
      ...appConfig,
      appearance: { ...DEFAULT_APPEARANCE, startup_view: "grid:research" },
      global: {
        ...appConfig.global,
        grid_views: [
          { id: "default-kanban-plus", name: "Canvas", slot: 1 },
          { id: "research", name: "Research", slot: 2 },
        ],
      },
    });

    await renderApp();

    expect(screen.getByTestId("grid:view:research")).toBeTruthy();
    expect(screen.queryByTestId("grid:view:default-kanban-plus")).toBeNull();
    expect(screen.queryByRole("button", { name: "open list task" })).toBeNull();
  });

  it("keeps the current page when preferences change after startup", async () => {
    ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, appearance: { ...DEFAULT_APPEARANCE, startup_view: "sessions" } });
    await renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "Account" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));

    fireEvent.click(screen.getByRole("button", { name: "save notification settings" }));
    expect(screen.getByRole("button", { name: "save task list startup" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "save task list startup" }));
    expect(screen.getByRole("button", { name: "save notification settings" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "open list task" })).toBeNull();
    expect(screen.queryByRole("button", { name: "open global session" })).toBeNull();
  });
});

// Notifications lives in the account menu, above Settings, not in the top-bar tabs.
async function openNotifications() {
  fireEvent.click(await screen.findByRole("button", { name: "Account" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Notifications" }));
}

describe("account menu", () => {
  it("opens the providers dialog on the Accounts tab, and closes the menu without opening Settings", async () => {
    await renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "Account" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Providers and models" }));

    expect(await screen.findByTestId("provider-setup:manual")).toBeTruthy();
    expect(actualProviders.manualProps?.initialTab).toBe("accounts");
    expect(actualProviders.manualProps?.onPick).toBeUndefined();
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

// Sessions has no top-bar tab; the command palette still opens it.
async function goToSessions() {
  fireEvent.click(screen.getByRole("button", { name: "Search" }));
  fireEvent.click(await screen.findByText("Go to Sessions"));
}

async function openGlobalSession() {
  await goToSessions();
  fireEvent.click(await screen.findByRole("button", { name: "open global session" }));
  await screen.findByText("session:global-design");
}

describe("draft routing", () => {
  it("loads a saved draft selected through search while the real new-task form is open", async () => {
    actualCreation.enabled = true;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    fakeBoard.set({ tasks: [task, activeDraft] as never });
    vi.mocked(readEffectiveConfig).mockResolvedValue({ defaults: { playbook: activeDraft.playbook_ref, draft_autosave: false } } as Config);
    gitMocks.taskSourceBranchesForRepo.mockResolvedValue({
      branches: [{ full_ref: "refs/heads/main", name: "main" }],
      head: { kind: "branch", full_ref: "refs/heads/main", name: "main" },
      selected: null,
    });
    vi.mocked(ipc.getCurrentWebview, { partial: true }).mockReturnValue({ onDragDropEvent: async () => () => {} });
    fakeArtifacts.texts = { "00-ticket.md": "# Active Draft\n\nSaved description." };
    taskWrites.readDraftAttachmentsForRepo.mockResolvedValue({ entries: [], images: [] });
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    expect(await screen.findByPlaceholderText("New task name…")).toHaveProperty("value", "");
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    const search = screen.getByRole("combobox", { name: "Search actions, tasks, and sessions" });
    fireEvent.change(search, { target: { value: "Active Draft" } });
    await within(screen.getByRole("listbox")).findByText("Active Draft");
    fireEvent.keyDown(search, { key: "Enter" });
    await waitFor(() => expect(screen.getByPlaceholderText("New task name…")).toHaveProperty("value", "Active Draft"));
    expect(screen.getByPlaceholderText("task-slug")).toHaveProperty("value", "active-draft");
    await screen.findByDisplayValue("Saved description.");
    expect(taskWrites.createTaskForRepo).not.toHaveBeenCalled();
    expect(taskWrites.writeDraftForRepo).not.toHaveBeenCalled();
  });

  it("opens active drafts in Create Task and archived drafts in Task Detail", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: /Canvas/ }));
    fireEvent.click(screen.getByRole("button", { name: "open active draft" }));
    await screen.findByText("create task:active-draft");

    cleanup();
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: /Canvas/ }));
    fireEvent.click(screen.getByRole("button", { name: "open archived draft" }));
    await screen.findByText("task detail:archived-draft");
  });
});

describe("creation result navigation", () => {
  it("opens the task without selecting one of multiple returned sessions", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    fireEvent.click(await screen.findByRole("button", { name: "open created task" }));
    await screen.findByText("task detail:task");
    expect(screen.queryByText("session:root-a")).toBeNull();
    expect(sessionWrites.markSessionNotificationRead).not.toHaveBeenCalled();
  });

  it("attaches only the session explicitly selected from the creation result", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    fireEvent.click(await screen.findByRole("button", { name: "open second created session" }));
    await screen.findByText("session:root-b");
    expect(screen.getByText("session intent:attach")).toBeTruthy();
    expect(sessionWrites.markSessionNotificationRead).toHaveBeenCalledWith("/repo", "task", "root-b");
    expect(sessionWrites.createSession).not.toHaveBeenCalled();
  });

  it("stays on creation when the result has no task", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    fireEvent.click(await screen.findByRole("button", { name: "report failed creation" }));
    expect(screen.getByRole("button", { name: "open created task" })).toBeTruthy();
    expect(screen.queryByText("task detail:task")).toBeNull();
    expect(sessionWrites.markSessionNotificationRead).not.toHaveBeenCalled();
  });
});

describe("Playbooks navigation", () => {
  it("opens the real creation form with the selected scoped playbook and returns without creating a task", async () => {
    actualCreation.enabled = true;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const sources: ScopedPlaybook[] = (["bundled", "repo"] as const).map((scope) => ({
      source: { reference: { scope, key: "review" }, path: null },
      source_text: "saved definition",
      modified_at_ms: null,
      definition: {
        version: 2,
        key: "review",
        title: `${scope} review`,
        description: "",
        default_model: "",
        default_harness: "vinculum",
        preamble: "",
        section_order: ["inspect"],
        step: [
          {
            key: "inspect",
            title: "Inspect",
            short: "",
            inputs: [],
            outputs: [{ path: "result.md" }],
            model: "",
            harness: "",
            prompt: "Inspect the work.",
            is_coding_step: false,
            auto_advance_default: false,
          },
        ],
      },
    }));
    playbookMocks.listPlaybookCatalog.mockResolvedValue({
      candidates: sources.map((source) => ({ source: source.source, title: source.definition.title, description: "", modified_at_ms: null, diagnostics: [] })),
      picker_preferences: { order: [], entries: [] },
      diagnostics: [],
    });
    vi.mocked(playbookMocks.readPlaybook).mockImplementation(async (reference) => {
      const source = sources.find((source) => source.source.reference.scope === reference.scope);
      if (!source) throw new Error("Unknown preview scope");
      return source;
    });
    vi.mocked(readEffectiveConfig).mockResolvedValue({ defaults: { playbook: sources[0].source.reference, draft_autosave: false } } as Config);
    gitMocks.taskSourceBranchesForRepo.mockResolvedValue({
      branches: [{ full_ref: "refs/heads/main", name: "main" }],
      head: { kind: "branch", full_ref: "refs/heads/main", name: "main" },
      selected: null,
    });
    vi.mocked(ipc.getCurrentWebview, { partial: true }).mockReturnValue({ onDragDropEvent: async () => () => {} });
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Playbooks" }));
    // A row click selects it for the inspector; a double-click opens it.
    fireEvent.doubleClick(within(await screen.findByRole("listitem", { name: "repo/review" })).getAllByRole("button")[0]);
    fireEvent.click(await screen.findByRole("button", { name: "Create task from this playbook" }));
    expect(await screen.findByRole("radio", { name: /repo review/ })).toHaveProperty("checked", true);
    expect(screen.getByRole("radio", { name: /bundled review/ })).toHaveProperty("checked", false);
    expect(screen.getByPlaceholderText("New task name…")).toHaveProperty("value", "");
    expect(taskWrites.createTaskForRepo).not.toHaveBeenCalled();
    expect(taskWrites.writeDraftForRepo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await screen.findByRole("button", { name: "Create task from this playbook" });
    expect(screen.queryByRole("radio", { name: /repo review/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "New task" }));
    expect(await screen.findByRole("radio", { name: /bundled review/ })).toHaveProperty("checked", true);
  });

  it("opens the library from a task and returns with the keyboard", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: /Tasks/ }));
    fireEvent.click(await screen.findByRole("button", { name: "open list task" }));
    await screen.findByText("task detail:task");
    fireEvent.click(screen.getByRole("button", { name: "Playbooks" }));
    await screen.findByRole("list", { name: "Playbook library" });
    fireEvent.keyDown(document.body, { key: "Escape" });
    await screen.findByText("task detail:task");
  });
});

describe("session navigation acknowledgment", () => {
  it("does not acknowledge when opening only a task", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: /Canvas/ }));
    fireEvent.click(screen.getByRole("button", { name: "open task" }));
    await screen.findByRole("button", { name: "open detail session" });
    expect(sessionWrites.markSessionNotificationRead).not.toHaveBeenCalled();

    cleanup();
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: /Tasks/ }));
    fireEvent.click(await screen.findByRole("button", { name: "open list task" }));
    await screen.findByRole("button", { name: "open detail session" });
    expect(sessionWrites.markSessionNotificationRead).not.toHaveBeenCalled();
  });

  it("acknowledges task-list and global-list sessions before navigation", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: /Tasks/ }));
    fireEvent.click(await screen.findByRole("button", { name: "open active list session" }));
    await screen.findByText("session:active-design");
    expect(sessionWrites.markSessionNotificationRead).toHaveBeenLastCalledWith("/repo", "task", "active-design");

    cleanup();

    await renderApp();
    let release: (() => void) | undefined;
    sessionWrites.markSessionNotificationRead.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    await goToSessions();
    fireEvent.click(await screen.findByRole("button", { name: "open global session" }));
    expect(screen.queryByText("session:global-design")).toBeNull();
    expect(sessionWrites.markSessionNotificationRead).toHaveBeenLastCalledWith("/repo", "task", "global-design");
    await act(async () => release?.());
    await screen.findByText("session:global-design");
  });
  it("opens the session when notification acknowledgment fails", async () => {
    sessionWrites.markSessionNotificationRead.mockRejectedValueOnce(new Error("acknowledgment failed"));
    await renderApp();

    await openGlobalSession();

    expect(sessionWrites.markSessionNotificationRead).toHaveBeenCalledWith("/repo", "task", "global-design");
  });
  it("renders the scoped Notifications tab and routes its exact session through acknowledgment", async () => {
    await renderApp();
    await openNotifications();
    const row = await screen.findByRole("button", { name: "open notification session" });
    expect(sessionWrites.markSessionNotificationRead).not.toHaveBeenCalled();

    fireEvent.click(row);
    await screen.findByText("session:global-design");
    expect(sessionWrites.markSessionNotificationRead).toHaveBeenCalledOnce();
    expect(sessionWrites.markSessionNotificationRead).toHaveBeenCalledWith("/repo", "task", "global-design");
  });

  it("switches repositories before acknowledging a foreign notification row", async () => {
    ipcMocks.setActiveRepo.mockResolvedValueOnce({
      ...appConfig,
      active_repo: "/foreign",
      known_repos: ["/repo", "/foreign"],
    });
    await renderApp();
    await openNotifications();
    fireEvent.click(await screen.findByRole("button", { name: "open foreign notification" }));
    await screen.findByText("session:foreign-design");

    expect(ipcMocks.setActiveRepo).toHaveBeenCalledWith("/foreign");
    expect(sessionWrites.markSessionNotificationRead).toHaveBeenCalledWith("/foreign", "task", "foreign-design");
    expect(ipcMocks.setActiveRepo.mock.invocationCallOrder[0]).toBeLessThan(sessionWrites.markSessionNotificationRead.mock.invocationCallOrder[0]);
  });

  it("opens a Task Detail session inside the task and acknowledges newly created sessions exactly", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: /Canvas/ }));
    fireEvent.click(screen.getByRole("button", { name: "open task" }));
    fireEvent.click(await screen.findByRole("button", { name: "open detail session" }));
    // The task view acknowledges the session it opens as a tab (TaskDetail.test); the session view itself does not.
    await screen.findByText("session:detail-design");
    expect(screen.getByText(/^task detail:/)).toBeDefined();

    cleanup();
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: /Canvas/ }));
    fireEvent.click(screen.getByRole("button", { name: "open task" }));
    fireEvent.click(await screen.findByRole("button", { name: "new task session" }));
    fireEvent.click(await screen.findByRole("button", { name: "finish create session" }));
    await screen.findByText("session:created-implementation");
    expect(sessionWrites.createSession).toHaveBeenLastCalledWith("/repo", {
      task_slug: "task",
      target: { kind: "primary", step_key: "implementation" },
      launch_override: { harness: "vinculum", model: "" },
      prompt_extra: "  edited\nlaunch prompt ✓  ",
      start: true,
    });
    expect(sessionWrites.markSessionNotificationRead).toHaveBeenLastCalledWith("/repo", "task", "created-implementation");
  });

  it("preserves an explicit empty prompt and omits terminal prompts", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: /Canvas/ }));
    fireEvent.click(screen.getByRole("button", { name: "open task" }));
    fireEvent.click(await screen.findByRole("button", { name: "new task session" }));
    fireEvent.click(await screen.findByRole("button", { name: "finish empty-prompt session" }));
    await screen.findByText("session:created-implementation");
    expect(sessionWrites.createSession).toHaveBeenLastCalledWith("/repo", {
      task_slug: "task",
      target: { kind: "auxiliary", harness: "vinculum", model: "", prompt: "" },
      start: true,
    });

    cleanup();
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: /Canvas/ }));
    fireEvent.click(screen.getByRole("button", { name: "open task" }));
    fireEvent.click(await screen.findByRole("button", { name: "new task session" }));
    fireEvent.click(await screen.findByRole("button", { name: "finish terminal session" }));
    await screen.findByText("session:created-implementation");
    expect(sessionWrites.createSession).toHaveBeenLastCalledWith("/repo", {
      task_slug: "task",
      target: { kind: "auxiliary", harness: "no-harness", model: "", prompt: undefined },
      start: true,
    });
  });

  it("lets start-fresh choose an execution and acknowledges that target", async () => {
    await renderApp();
    await openGlobalSession();
    fireEvent.click(screen.getByRole("button", { name: "start fresh" }));
    fireEvent.click(await screen.findByRole("button", { name: "start queued session" }));
    await screen.findByText("session:queued-design");
    expect(sessionWrites.startSession).toHaveBeenCalledWith("/repo", "task", "queued-design");
    expect(sessionWrites.createSession).not.toHaveBeenCalled();
    expect(screen.getByText("session intent:attach")).toBeTruthy();
    expect(sessionWrites.markSessionNotificationRead).toHaveBeenLastCalledWith("/repo", "task", "queued-design");

    fireEvent.click(screen.getByRole("button", { name: "review handoff" }));
    fireEvent.click(await screen.findByRole("button", { name: "confirm review handoff" }));
    await screen.findByText("session:review-target");
    expect(sessionWrites.markSessionNotificationRead).toHaveBeenLastCalledWith("/repo", "review-task", "review-target");
  });

  it("opens Home on ⌘1 and unmounts it when ⌘2 opens Chat", async () => {
    await renderApp();
    fireEvent.keyDown(document.body, { key: "1", metaKey: true });
    expect(screen.getByTestId("home-view-mock")).toBeTruthy();
    fireEvent.keyDown(document.body, { key: "2", metaKey: true });
    expect(screen.getByTestId("chat-view-mock").dataset.active).toBe("true");
    expect(screen.queryByTestId("home-view-mock")).toBeNull();
  });

  it("opens Home from the brand even with a Grid view configured", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("img", { name: "Alinery" }));
    expect(screen.getByTestId("home-view-mock")).toBeTruthy();
  });

  it("lists the remapped top-level actions in the command palette, with Go to Sessions and no Sessions shortcut", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));

    // One Grid view by default, so the bar reads ⌘1 Home, ⌘2 Chat, ⌘3 Canvas, ⌘4 Tasks; Sessions has no tab or shortcut.
    const cmd = commandKeyLabel();
    expect(screen.getByText("Go to Home").closest(".pitem")?.textContent).toContain(`${cmd}1`);
    expect(screen.getByText("Go to Chat").closest(".pitem")?.textContent).toContain(`${cmd}2`);
    expect(screen.getByText("Go to Canvas").closest(".pitem")?.textContent).toContain(`${cmd}3`);
    expect((await screen.findByText("Go to Tasks")).closest(".pitem")?.textContent).toContain(`${cmd}4`);
    expect(screen.getByText("Go to Sessions").closest(".pitem")?.textContent).not.toContain(cmd);
    expect(screen.queryByText("Go to Kanban")).toBeNull();
    expect(screen.getByText("Go to Notifications").closest(".pitem")?.textContent).toContain(`${cmd}8`);
    expect(screen.queryByText("Go to Wiki")).toBeNull();
    expect(screen.getByText("Open Settings").closest(".pitem")?.textContent).toContain(`${cmd}9`);
    // ⌘↵ opens the selected row; it starts no session.
    expect(screen.getByText("Open selected").closest(".pitem")?.textContent).toContain(`${cmd}↵`);
    // Its old label's words still find it.
    fireEvent.change(screen.getByRole("combobox", { name: "Search actions, tasks, and sessions" }), { target: { value: "run session" } });
    expect(screen.getByText("Open selected")).toBeDefined();
  });

  it.each([undefined, false, true])("shows no Kanban tab or palette entry with legacy flag %s", async (show_original_kanban) => {
    ipcMocks.readAppConfig.mockResolvedValue({
      ...appConfig,
      global: { ...appConfig.global, experiments: { show_original_kanban, show_canvas: true } },
    });
    await renderApp();
    expect(screen.queryByRole("button", { name: /Kanban/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect(await screen.findByText("Go to Canvas")).toBeTruthy();
    expect(screen.queryByText("Go to Kanban")).toBeNull();
  });

  it("always shows the Chat tab and palette entry on ⌘2, and Canvas only while its experiment is on", async () => {
    ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, global: { ...appConfig.global, experiments: {} } });
    await renderApp();
    expect(screen.queryByRole("button", { name: /Canvas/ })).toBeNull();
    expect(screen.getByRole("button", { name: /^Chat\d/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect((await screen.findByText("Go to Chat")).closest(".pitem")?.textContent).toContain(`${commandKeyLabel()}2`);
    expect(screen.queryByText("Go to Canvas")).toBeNull();
    cleanup();

    ipcMocks.readAppConfig.mockResolvedValue(appConfig);
    await renderApp();
    expect(screen.getByRole("button", { name: /Canvas/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Chat\d/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    expect((await screen.findByText("Go to Chat")).closest(".pitem")?.textContent).toContain(`${commandKeyLabel()}2`);
  });

  it("keeps the Chat view mounted, and paused, while another tab is open", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: /^Chat\d/ }));
    fireEvent.change(await screen.findByLabelText("Chat draft"), { target: { value: "half a thought" } });
    expect(screen.getByTestId("chat-view-mock").dataset.active).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: /Tasks/ }));
    expect(screen.getByTestId("chat-view-mock").dataset.active).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: /^Chat\d/ }));
    expect((screen.getByLabelText("Chat draft") as HTMLInputElement).value).toBe("half a thought");
    expect(screen.getByTestId("chat-view-mock").dataset.active).toBe("true");
  });

  it("keeps a visited Grid mounted while navigating away and back", async () => {
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: /Canvas/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Change Grid layout" }));
    expect(screen.getByText("Grid layout revision 1")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /Tasks/ }));
    fireEvent.click(screen.getByRole("button", { name: /Canvas/ }));

    expect(await screen.findByText("Grid layout revision 1")).toBeTruthy();
  });
});

describe("session sort lifetime", () => {
  it("defaults Task Detail to updated descending and remembers that choice across launches", async () => {
    await renderApp();

    await goToSessions();
    expect(await screen.findByText("global sort:priority")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "choose global updated" }));
    expect(await screen.findByText("global sort:updated")).toBeDefined();
    expect(window.localStorage.getItem("alinery.taskSessionSort")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Tasks/ }));
    fireEvent.click(await screen.findByRole("button", { name: "open list task" }));
    expect(await screen.findByText("task sort:updated")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "choose task started" }));
    expect(await screen.findByText("task sort:started")).toBeDefined();
    expect(window.localStorage.getItem("alinery.taskSessionSort")).toBe("started:desc");

    fireEvent.click(screen.getByRole("button", { name: "back from task" }));
    await goToSessions();
    expect(await screen.findByText("global sort:updated")).toBeDefined();

    cleanup();
    await renderApp();
    await goToSessions();
    expect(await screen.findByText("global sort:priority")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: /Tasks/ }));
    fireEvent.click(await screen.findByRole("button", { name: "open list task" }));
    expect(await screen.findByText("task sort:started")).toBeDefined();
  });

  it("ignores a corrupt remembered task sort", async () => {
    window.localStorage.setItem("alinery.taskSessionSort", "nope");
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: /Tasks/ }));
    fireEvent.click(await screen.findByRole("button", { name: "open list task" }));
    expect(await screen.findByText("task sort:updated")).toBeDefined();
  });
});

describe("global notification owner", () => {
  it("reads rows from the streams outside Notifications and does not add a view-local owner", async () => {
    const failure = { ...globalSession, id: "failure", ended_at: 20, exit_code: 2 };
    fakeBoard.set({ sessions: [failure] as never });
    await renderApp();
    await waitFor(() => expect(ipcMocks.setDockBadgeCount).toHaveBeenCalledWith(1));
    const badges = ipcMocks.setDockBadgeCount.mock.calls.length;

    await openNotifications();
    await screen.findByRole("button", { name: "open notification session" });
    expect(ipcMocks.setDockBadgeCount).toHaveBeenCalledTimes(badges);
  });

  it("opens the session whether acknowledgment succeeds or fails", async () => {
    fakeBoard.set({ sessions: [globalSession] as never });
    await renderApp();
    await openGlobalSession();
    expect(sessionWrites.markSessionNotificationRead).toHaveBeenCalledWith("/repo", "task", "global-design");

    cleanup();
    sessionWrites.markSessionNotificationRead.mockRejectedValueOnce(new Error("acknowledgment failed"));
    await renderApp();
    await openGlobalSession();
    expect(sessionWrites.markSessionNotificationRead).toHaveBeenCalledTimes(2);
  });

  it("applies saved badge preferences immediately", async () => {
    const failure = { ...globalSession, id: "failure", ended_at: 20, exit_code: 2 };
    fakeBoard.set({ sessions: [failure] as never });
    await renderApp();
    await waitFor(() => expect(ipcMocks.setDockBadgeCount).toHaveBeenCalledWith(1));

    fireEvent.click(await screen.findByRole("button", { name: "Account" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));
    fireEvent.click(await screen.findByRole("button", { name: "save notification settings" }));
    await waitFor(() => expect(ipcMocks.setDockBadgeCount).toHaveBeenLastCalledWith(0));
  });

  it("keeps badge and clear sources global while active scope filters presentation", async () => {
    const active = { ...globalSession, id: "active-completion", semantic: { phase_completed_at: 20 } };
    const foreign = { ...foreignSession, id: "foreign-completion", semantic: { phase_completed_at: 21 } };
    fakeBoard.set({ sessions: [active, foreign] as never });
    ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, known_repos: ["/repo", "/foreign"] });
    await renderApp();
    await waitFor(() => expect(ipcMocks.setDockBadgeCount).toHaveBeenCalledWith(2));

    await openNotifications();
    const notificationView = (await screen.findByRole("button", { name: "clear shared notifications" })).closest("[data-scope]");
    expect(notificationView?.getAttribute("data-scope")).toBe("/repo");
    expect(notificationView?.getAttribute("data-global-rows")).toBe("2");
    fireEvent.click(screen.getByRole("button", { name: "clear shared notifications" }));
    await waitFor(() => expect(sessionWrites.clearSessionNotifications).toHaveBeenCalled());
    const refs = sessionWrites.clearSessionNotifications.mock.calls[0][0] as Array<Record<string, unknown>>;
    expect(refs).toHaveLength(2);
    expect(refs).toEqual(
      expect.arrayContaining([
        { repo_path: "/repo", task_slug: "task", id: "active-completion" },
        { repo_path: "/foreign", task_slug: "task", id: "foreign-completion" },
      ]),
    );
  });
});

describe("collection filter shortcuts", () => {
  it("keeps global search and view shortcuts available without opening a row from filter confirmation", async () => {
    namingScenario.realSessions = true;
    fakeBoard.set({ sessions: [{ ...globalSession, name: "Keyboard work" }] as never });
    await renderApp();
    await goToSessions();
    await screen.findByText("Keyboard work");
    const status = screen.getByRole("combobox", { name: "Status" });
    status.focus();
    fireEvent.keyDown(status, { key: "Enter", metaKey: true });
    await act(async () => {});
    expect(screen.queryByText("session:global-design")).toBeNull();
    expect(sessionWrites.markSessionNotificationRead).not.toHaveBeenCalled();

    fireEvent.keyDown(status, { key: "k", metaKey: true });
    const search = await screen.findByRole("combobox", { name: "Search actions, tasks, and sessions" });
    fireEvent.keyDown(search, { key: "Escape" });
    status.focus();
    fireEvent.keyDown(status, { key: "4", metaKey: true });
    expect(await screen.findByRole("button", { name: "open list task" })).toBeDefined();
  });
});

describe("session work names", () => {
  it("keyboard activation of a real session Rename does not open the selected session", async () => {
    namingScenario.realSessions = true;
    fakeBoard.set({ sessions: [{ ...globalSession, name: "Keyboard work" }] as never });
    await renderApp();
    await goToSessions();
    const rename = await screen.findByRole("button", { name: "Rename session" });
    rename.focus();
    // jsdom does not synthesize the native button click; dispatch it after
    // proving the key was not consumed by App's selected-session navigation.
    expect(fireEvent.keyDown(rename, { key: "Enter" })).toBe(true);
    await act(async () => {});
    expect(screen.queryByText("session:global-design")).toBeNull();
    expect(sessionWrites.markSessionNotificationRead).not.toHaveBeenCalled();
    fireEvent.click(rename);
    expect(screen.getByRole("textbox", { name: "Session name" })).toHaveProperty("value", "Keyboard work");
  });

  it("search shows a committed session name at once and the stream's later name after it", async () => {
    namingScenario.realSessions = true;
    const original = { ...globalSession, name: "Original work", subtask_manager: true, subtask_slug: "child", subtask_name: "Current child" };
    fakeBoard.set({ sessions: [original] as never });
    await renderApp();
    await goToSessions();
    await screen.findByText("Original work");
    sessionWrites.renameSession.mockImplementation(async () => {
      fakeBoard.set({ sessions: [{ ...original, name: "Committed work", name_source: "user" }] as never });
      return { name: "Committed work", source: "user" };
    });
    fireEvent.click(screen.getByRole("button", { name: "Rename session" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Session name" }), { target: { value: "Committed work" } });
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("textbox", { name: "Session name" }), { key: "Enter" });
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Search actions, tasks, and sessions" }), { target: { value: "Current child" } });
    const palette = await screen.findByRole("listbox");
    await waitFor(() => expect(within(palette).getByText("Committed work")).toBeDefined());
    expect(within(palette).queryByText("Original work")).toBeNull();
    act(() => fakeBoard.set({ sessions: [{ ...original, name: "External work", name_source: "user" }] as never }));
    await waitFor(() => expect(within(palette).getByText("External work")).toBeDefined());
    fireEvent.click(within(palette).getByText("External work"));
    await screen.findByText("session:global-design");
    expect(sessionWrites.markSessionNotificationRead).toHaveBeenLastCalledWith("/repo", "task", "global-design");
  });

  it("a real child rename patches task and manager search names without replacing manager work names", async () => {
    namingScenario.realTaskDetail = true;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    const child = { ...task, name: "Original child", parent_task: "parent" };
    const parent = { ...task, slug: "parent", name: "Parent" };
    const manager = { ...globalSession, task_slug: "parent", task_name: "Parent", name: "Coordinate work", subtask_manager: true, subtask_slug: "task", subtask_name: child.name };
    fakeBoard.set({ anyRepoTasks: [child, parent] as never, tasks: [child, parent] as never });
    subtaskMocks.subtaskState.mockResolvedValue({
      task: child,
      parent_task: parent,
      active_subtask: null,
      parent_manager_session: null,
      parent_manager_owner_task_slug: "",
      manager_session: null,
      manager_owner_task_slug: "task",
      can_start: true,
      can_recover: false,
      disabled_reason: "",
    });
    ipcMocks.getTaskExecution.mockResolvedValue(executionReply([]));
    taskWrites.worktreeExists.mockResolvedValue(true);
    fakeBoard.set({ sessions: [manager] as never });
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: /Tasks/ }));
    fireEvent.click(await screen.findByRole("button", { name: "open list task" }));
    await screen.findByRole("heading", { name: "Original child" });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Search actions, tasks, and sessions" }), { target: { value: "Original child" } });
    await within(screen.getByRole("listbox")).findByText("Coordinate work");
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Search actions, tasks, and sessions" }), { key: "Escape" });
    const committed = { ...child, name: "Renamed child" };
    taskWrites.renameTask.mockImplementation(async () => {
      fakeBoard.set({ anyRepoTasks: [committed, parent] as never, tasks: [committed, parent] as never, sessions: [{ ...manager, subtask_name: committed.name }] as never });
      return committed;
    });
    fireEvent.click(screen.getByRole("button", { name: "Rename task" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Task name" }), { target: { value: committed.name } });
    await act(async () => {
      fireEvent.keyDown(screen.getByRole("textbox", { name: "Task name" }), { key: "Enter" });
    });
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Search actions, tasks, and sessions" }), { target: { value: "Renamed child" } });
    expect(within(screen.getByRole("listbox")).getByText("Renamed child")).toBeDefined();
    expect(within(screen.getByRole("listbox")).getByText("Coordinate work")).toBeDefined();
    expect(taskWrites.renameTask).toHaveBeenCalledWith("/repo", "task", "Renamed child");
  });
});

describe("unsaved custom system prompt navigation", () => {
  // The custom-prompt tests in this file each carry an explicit 60_000 ms timeout: a slow runner
  // overruns vitest's 5 s default mid-test and fails an otherwise healthy run (scripts/check.sh
  // gives the daemon suite 30 s for the same reason). A full-suite run under machine load stretched
  // these tests up to ~20x, which overran a 20 s budget; 60 s covers that stretch.
  async function openDirtySettings() {
    await renderApp();
    fireEvent.click(await screen.findByRole("button", { name: "Account" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));
    await screen.findByRole("button", { name: "save notification settings" });
    fireEvent.click(screen.getByRole("button", { name: "draft custom system prompt" }));
  }

  async function cancelDiscard() {
    const dialog = await screen.findByRole("alertdialog", { name: "Discard unsaved settings?" });
    expect(screen.getByText("The custom system prompt has not been saved.")).toBeTruthy();
    const focused = dialog.querySelector("[data-autofocus]");
    expect(focused?.textContent).toBe("Cancel");
    fireEvent.click(focused as HTMLElement);
    await waitFor(() => expect(screen.queryByRole("alertdialog", { name: "Discard unsaved settings?" })).toBeNull());
    expect(screen.getByRole("button", { name: "save notification settings" })).toBeTruthy();
  }

  async function confirmDiscard() {
    const dialog = await screen.findByRole("alertdialog", { name: "Discard unsaved settings?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog", { name: "Discard unsaved settings?" })).toBeNull());
  }

  it("protects top-level navigation on cancel and proceeds on Discard", async () => {
    await openDirtySettings();
    fireEvent.click(screen.getByRole("button", { name: /Tasks/ }));
    await cancelDiscard();
    expect(screen.queryByRole("button", { name: "open list task" })).toBeNull();
    expect(vi.mocked(ipc.writeGlobalSettings)).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /Tasks/ }));
    await confirmDiscard();
    expect(await screen.findByRole("button", { name: "open list task" })).toBeTruthy();
  }, 60_000);

  it("restores New Task cancellation and proceeds into Create Task after Discard", async () => {
    await openDirtySettings();
    const mountsBefore = createTaskEffects.mounts;
    fireEvent.keyDown(document.body, { key: "n", metaKey: true });
    await cancelDiscard();
    await waitFor(() => expect(screen.queryByText("Opening New Task…")).toBeNull());
    expect(screen.getByRole("textbox", { name: "custom system prompt draft" })).toHaveProperty("value", "exact dirty New Task draft");
    expect(screen.getByRole("button", { name: "save notification settings" })).toBeTruthy();
    expect(screen.queryByText(/create task:/)).toBeNull();
    expect(createTaskEffects.mounts).toBe(mountsBefore);

    fireEvent.keyDown(document.body, { key: "n", metaKey: true });
    await confirmDiscard();
    expect(await screen.findByText(/create task:/)).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("Opening New Task…")).toBeNull());
    expect(createTaskEffects.mounts).toBe(mountsBefore + 1);
  }, 60_000);

  it("protects task deep links from the command palette", async () => {
    fakeBoard.set({ tasks: [task] as never, anyRepoTasks: [task] as never });
    await openDirtySettings();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Search actions, tasks, and sessions" }), { target: { value: "Task" } });
    const taskTitle = await within(screen.getByRole("listbox")).findByText("Task");
    fireEvent.click(taskTitle.closest("[role='option']") as HTMLElement);
    await cancelDiscard();
    expect(screen.queryByText(/task detail:/)).toBeNull();
  }, 60_000);

  it("protects session deep links from the command palette", async () => {
    fakeBoard.set({ sessions: [globalSession] as never });
    await openDirtySettings();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Search actions, tasks, and sessions" }), { target: { value: "global-design" } });
    const option = await screen.findByRole("option", { name: /global-design/ });
    fireEvent.click(option);
    await cancelDiscard();
    expect(screen.queryByText("session:global-design")).toBeNull();
  }, 60_000);

  it("guards repository switches before changing repository state", async () => {
    const repos = { ...appConfig, known_repos: ["/repo", "/other"] };
    ipcMocks.readAppConfig.mockResolvedValue(repos);
    ipcMocks.setActiveRepo.mockImplementation(async (path: string) => ({ ...repos, active_repo: path }));
    await openDirtySettings();
    fireEvent.click(screen.getByRole("button", { name: "Repository" }));
    fireEvent.click(screen.getByTitle("/other"));
    await cancelDiscard();
    expect(ipcMocks.setActiveRepo).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Repository" })).toHaveProperty("title", "/repo");

    fireEvent.click(screen.getByRole("button", { name: "Repository" }));
    fireEvent.click(screen.getByTitle("/other"));
    await confirmDiscard();
    await waitFor(() => expect(ipcMocks.setActiveRepo).toHaveBeenCalledWith("/other"));
    expect(screen.getByRole("button", { name: "Repository" })).toHaveProperty("title", "/other");
  }, 60_000);

  it("cancels a cross-repository task open before changing the repository", async () => {
    const foreignTask = { ...task, repo_path: "/foreign", worktree: "/foreign/.alinery/worktrees/task" };
    const repos = { ...appConfig, known_repos: ["/repo", "/foreign"] };
    ipcMocks.readAppConfig.mockResolvedValue(repos);
    fakeBoard.set({ tasks: [foreignTask] as never, anyRepoTasks: [foreignTask] as never });
    await openDirtySettings();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Search actions, tasks, and sessions" }), { target: { value: "Task" } });
    const option = await within(screen.getByRole("listbox")).findByText("Task");
    fireEvent.click(option.closest("[role='option']") as HTMLElement);
    await cancelDiscard();
    expect(ipcMocks.setActiveRepo).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Repository" })).toHaveProperty("title", "/repo");
    expect(screen.queryByText(/task detail:/)).toBeNull();
  }, 60_000);

  it("cancels a cross-repository session open before repository and acknowledgement effects", async () => {
    const repos = { ...appConfig, known_repos: ["/repo", "/foreign"] };
    ipcMocks.readAppConfig.mockResolvedValue(repos);
    fakeBoard.set({ sessions: [foreignSession] as never });
    await openDirtySettings();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Search actions, tasks, and sessions" }), { target: { value: "foreign-design" } });
    fireEvent.click(await screen.findByRole("option", { name: /foreign-design/ }));
    await cancelDiscard();
    expect(ipcMocks.setActiveRepo).not.toHaveBeenCalled();
    expect(sessionWrites.markSessionNotificationRead).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Repository" })).toHaveProperty("title", "/repo");
    expect(screen.queryByText("session:foreign-design")).toBeNull();
  }, 60_000);

  it("guards a different Settings deep link that would remount the editor", async () => {
    settingsSectionStub.sections.push({ key: "agents.systemPrompt", label: "Custom system prompt" });
    await openDirtySettings();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Search actions, tasks, and sessions" }), { target: { value: "Custom system prompt" } });
    fireEvent.click(await screen.findByRole("option", { name: /Open Custom system prompt settings/ }));
    await cancelDiscard();
  }, 60_000);

  it("leaves Settings without a prompt after the draft is saved", async () => {
    await openDirtySettings();
    fireEvent.click(screen.getByRole("button", { name: "save custom system prompt" }));
    fireEvent.click(screen.getByRole("button", { name: /Tasks/ }));
    expect(await screen.findByRole("button", { name: "open list task" })).toBeTruthy();
    expect(screen.queryByRole("alertdialog", { name: "Discard unsaved settings?" })).toBeNull();
  }, 60_000);
});

describe("real Settings custom prompt lifecycle", () => {
  // Same explicit 60_000 ms budget as the custom-prompt tests above: the slowest of these reached
  // 28 s in a loaded full-suite run, well past vitest's 5 s default and a 20 s budget.
  async function openRealDirtySettings(draft = "real keyed draft") {
    settingsSectionStub.real = true;
    settingsSectionStub.sections.push({ key: "agents.systemPrompt", label: "Custom system prompt" });
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Search actions, tasks, and sessions" }), { target: { value: "Custom system prompt" } });
    fireEvent.click(await screen.findByRole("option", { name: /Open Custom system prompt settings/ }));
    const input = (await screen.findByLabelText("Custom system prompt")) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: draft } });
    expect(input.value).toBe(draft);
    return input;
  }

  async function cancelRealDiscard() {
    const dialog = await screen.findByRole("alertdialog", { name: "Discard unsaved settings?" });
    fireEvent.click(dialog.querySelector("[data-autofocus]") as HTMLElement);
    await waitFor(() => expect(screen.queryByRole("alertdialog", { name: "Discard unsaved settings?" })).toBeNull());
  }

  async function discardRealDraft() {
    const dialog = await screen.findByRole("alertdialog", { name: "Discard unsaved settings?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog", { name: "Discard unsaved settings?" })).toBeNull());
  }

  function realPrompt(): HTMLTextAreaElement {
    return screen.getByLabelText("Custom system prompt") as HTMLTextAreaElement;
  }

  function chooseRealRepo(path: string) {
    const switcher = screen.getByRole("button", { name: "Repository" }).closest(".repo-switcher") as HTMLElement;
    fireEvent.click(within(switcher).getByTitle(path));
  }

  it("preserves the exact real draft on repository-switch cancel and remounts only after Discard", async () => {
    const repos = { ...appConfig, known_repos: ["/repo", "/other"] };
    ipcMocks.readAppConfig.mockResolvedValue(repos);
    ipcMocks.setActiveRepo.mockImplementation(async (path: string) => ({ ...repos, active_repo: path }));
    await openRealDirtySettings("exact text through cancel\nwith another line");
    fireEvent.click(screen.getByRole("button", { name: "Repository" }));
    chooseRealRepo("/other");
    await cancelRealDiscard();
    expect(realPrompt().value).toBe("exact text through cancel\nwith another line");
    expect(ipcMocks.setActiveRepo).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Repository" })).toHaveProperty("title", "/repo");

    fireEvent.click(screen.getByRole("button", { name: "Repository" }));
    chooseRealRepo("/other");
    await discardRealDraft();
    await waitFor(() => expect(ipcMocks.setActiveRepo).toHaveBeenCalledWith("/other"));
    await waitFor(() => expect(realPrompt().value).toBe(""));
    expect(screen.getByRole("button", { name: "Repository" })).toHaveProperty("title", "/other");
  }, 60_000);

  it("preserves the real draft and All repositories scope when repository editing is cancelled", async () => {
    ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, known_repos: ["/repo", "/other"] });
    await openRealDirtySettings("scope stays exact");
    fireEvent.change(screen.getByLabelText("Editing"), { target: { value: "/repo" } });
    await cancelRealDiscard();
    expect(realPrompt().value).toBe("scope stays exact");
    expect((screen.getByLabelText("Editing") as HTMLSelectElement).value).toBe("");
    expect(screen.getByRole("button", { name: "Repository" })).toHaveProperty("title", "/repo");
    expect(ipcMocks.setActiveRepo).not.toHaveBeenCalled();
  }, 60_000);

  it("cancels a real cross-repository task open before repository effects", async () => {
    const foreignTask = { ...task, repo_path: "/foreign", worktree: "/foreign/.alinery/worktrees/task" };
    ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, known_repos: ["/repo", "/foreign"] });
    fakeBoard.set({ tasks: [foreignTask] as never, anyRepoTasks: [foreignTask] as never });
    await openRealDirtySettings("cross task draft");
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Search actions, tasks, and sessions" }), { target: { value: "Task" } });
    const option = await within(screen.getByRole("listbox")).findByText("Task");
    fireEvent.click(option.closest("[role='option']") as HTMLElement);
    await cancelRealDiscard();
    expect(realPrompt().value).toBe("cross task draft");
    expect(ipcMocks.setActiveRepo).not.toHaveBeenCalled();
    expect(screen.queryByText(/task detail:/)).toBeNull();
  }, 60_000);

  it.each([{ remote: false }, { remote: true }])(
    "asks the draft question before the removal confirmation and keeps both cancels side-effect free (remote=$remote)",
    async ({ remote }) => {
      const remotePath = "alinery+ssh://builder/srv/remote";
      const active = remote ? remotePath : "/repo";
      const repos = { ...appConfig, active_repo: active, known_repos: [active, "/other"] };
      const remaining = { ...repos, active_repo: "/other", known_repos: ["/other"] };
      ipcMocks.readAppConfig.mockResolvedValue(repos);
      ipcMocks.setActiveRepo.mockResolvedValue(remaining);
      const remove = remote ? vi.mocked(ipc.removeRemoteRepoKeepRunning) : vi.mocked(ipc.removeRepo);
      remove.mockResolvedValue(remaining);
      const draft = `exact ${remote ? "remote" : "local"} removal draft\nunchanged`;
      const removalLabel = remote ? "Remove, leave sessions running" : "Remove repository";
      await openRealDirtySettings(draft);

      // The unsaved-draft question comes first: cancelling it stops before the removal confirmation.
      fireEvent.click(screen.getByRole("button", { name: "Repository" }));
      fireEvent.click(screen.getByRole("button", { name: `Close ${remote ? "remote" : "repo"}` }));
      await cancelRealDiscard();
      expect(screen.queryByRole("button", { name: removalLabel })).toBeNull();
      expect(realPrompt().value).toBe(draft);
      expect(screen.getByRole("button", { name: "Repository" })).toHaveProperty("title", active);
      expect(remove).not.toHaveBeenCalled();
      expect(ipcMocks.setActiveRepo).not.toHaveBeenCalled();
      expect(sessionWrites.killSession).not.toHaveBeenCalled();
      expect(sessionWrites.markSessionNotificationRead).not.toHaveBeenCalled();
      expect(vi.mocked(ipc.notifySessionAttention)).not.toHaveBeenCalled();
      expect(screen.queryByText(`Closed ${remote ? "remote" : "repo"}`)).toBeNull();
      expect(screen.queryByText("Removed remote")).toBeNull();

      // Discarding the draft reaches the removal confirmation, whose Cancel also changes nothing.
      fireEvent.click(screen.getByRole("button", { name: "Repository" }));
      fireEvent.click(screen.getByRole("button", { name: `Close ${remote ? "remote" : "repo"}` }));
      await discardRealDraft();
      const removalDialog = await screen.findByRole("alertdialog", { name: `Remove ${remote ? "remote" : "repo"}?` });
      fireEvent.click(removalDialog.querySelector("[data-autofocus]") as HTMLElement);
      await waitFor(() => expect(screen.queryByRole("alertdialog", { name: `Remove ${remote ? "remote" : "repo"}?` })).toBeNull());
      expect(realPrompt().value).toBe(draft);
      expect(remove).not.toHaveBeenCalled();
      expect(ipcMocks.setActiveRepo).not.toHaveBeenCalled();
      expect(screen.queryByText(`Closed ${remote ? "remote" : "repo"}`)).toBeNull();
      expect(screen.queryByText("Removed remote")).toBeNull();

      fireEvent.click(screen.getByRole("button", { name: "Repository" }));
      fireEvent.click(screen.getByRole("button", { name: `Close ${remote ? "remote" : "repo"}` }));
      await discardRealDraft();
      fireEvent.click(await screen.findByRole("button", { name: removalLabel }));
      await waitFor(() => expect(remove).toHaveBeenCalledWith(active));
      await waitFor(() => expect(ipcMocks.setActiveRepo).toHaveBeenCalledWith("/other"));
      expect(screen.getByRole("button", { name: "Repository" })).toHaveProperty("title", "/other");
      expect(screen.queryByRole("alertdialog", { name: "Discard unsaved settings?" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: /Tasks/ }));
      expect(screen.queryByRole("alertdialog", { name: "Discard unsaved settings?" })).toBeNull();
    },
    60_000,
  );

  it("cancels a real cross-repository session open before repository and acknowledgement effects", async () => {
    ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, known_repos: ["/repo", "/foreign"] });
    fakeBoard.set({ sessions: [foreignSession] as never });
    await openRealDirtySettings("cross session draft");
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Search actions, tasks, and sessions" }), { target: { value: "foreign-design" } });
    fireEvent.click(await screen.findByRole("option", { name: /foreign-design/ }));
    await cancelRealDiscard();
    expect(realPrompt().value).toBe("cross session draft");
    expect(ipcMocks.setActiveRepo).not.toHaveBeenCalled();
    expect(sessionWrites.markSessionNotificationRead).not.toHaveBeenCalled();
    expect(screen.queryByText("session:foreign-design")).toBeNull();
  }, 60_000);

  it("keeps App navigation protected during a deferred Save and after its rejection", async () => {
    let rejectSave: ((error: Error) => void) | undefined;
    ipcMocks.writeGlobalSettings.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectSave = reject;
        }),
    );
    await openRealDirtySettings("pending App draft");
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));
    await waitFor(() => expect(ipcMocks.writeGlobalSettings).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: /Tasks/ }));
    await cancelRealDiscard();
    expect(realPrompt().value).toBe("pending App draft");
    expect(screen.queryByRole("button", { name: "open list task" })).toBeNull();

    rejectSave?.(new Error("deferred App save failure"));
    await screen.findByText(/deferred App save failure/);
    expect(realPrompt().value).toBe("pending App draft");
    fireEvent.click(screen.getByRole("button", { name: /Tasks/ }));
    await cancelRealDiscard();
    expect(realPrompt().value).toBe("pending App draft");
  }, 60_000);
});

describe("repository switch keeps the current page", () => {
  const repos = { ...appConfig, known_repos: ["/repo", "/other"] };

  beforeEach(() => {
    ipcMocks.readAppConfig.mockResolvedValue(repos);
    ipcMocks.setActiveRepo.mockImplementation(async (path: string) => ({ ...repos, active_repo: path }));
  });

  async function chooseRepo(path: string) {
    fireEvent.click(screen.getByRole("button", { name: "Repository" }));
    fireEvent.click(screen.getByTitle(path));
    await waitFor(() => expect(screen.getByRole("button", { name: "Repository" })).toHaveProperty("title", path));
  }

  async function chooseAllRepos() {
    fireEvent.click(screen.getByRole("button", { name: "Repository" }));
    fireEvent.click(screen.getByRole("button", { name: "All repos" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Repository" })).toHaveProperty("title", "All repos"));
  }

  it("keeps real Tasks mounted with pinned disclosure while ordinary controls reset across repo scope", async () => {
    namingScenario.realTasks = true;
    fakeBoard.set({ tasks: [task, { ...task, slug: "child", name: "Child", parent_task: "task" }] });
    render(<App />);
    await screen.findByRole("button", { name: "Task actions" });
    fireEvent.click(taskAction("Task", "Pin"));
    fireEvent.click(screen.getByRole("button", { name: "Collapse Task children" }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "old filter" } });
    fireEvent.click(screen.getByRole("button", { name: "Show Sessions" }));
    await chooseRepo("/other");
    expect(screen.getByRole("searchbox")).toHaveProperty("value", "");
    expect(screen.getByRole("button", { name: "Show Sessions" })).toHaveProperty("ariaPressed", "false");
    expect(screen.getByRole("button", { name: "Expand Task children" })).toBeDefined();
    expect(screen.queryByText("Child")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Expand Task children" }));
    expect(screen.getByText("Child")).toBeDefined();
    await chooseAllRepos();
    expect(screen.getByRole("button", { name: "Collapse Task children" })).toBeDefined();
  });

  it("stays on canvas, settings, and notifications instead of bouncing to the task list", async () => {
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: /Canvas/ }));
    expect(await screen.findByRole("button", { name: "open task" })).toBeTruthy();
    await chooseRepo("/other");
    expect(screen.getByRole("button", { name: "open task" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "open list task" })).toBeNull();
    await chooseAllRepos();
    expect(screen.getByRole("button", { name: "open task" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Account" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Settings" }));
    expect(await screen.findByRole("button", { name: "save notification settings" })).toBeTruthy();
    await chooseRepo("/repo");
    expect(screen.getByRole("button", { name: "save notification settings" })).toBeTruthy();

    await openNotifications();
    expect((await screen.findByRole("button", { name: "clear shared notifications" })).closest("[data-scope]")?.getAttribute("data-scope")).toBe("/repo");
    await chooseAllRepos();
    expect(screen.getByRole("button", { name: "clear shared notifications" }).closest("[data-scope]")?.getAttribute("data-scope")).toBe("all");
  });

  it("zooms a task or session out to the task list", async () => {
    await renderApp();
    fireEvent.click(screen.getByRole("button", { name: /Tasks/ }));
    fireEvent.click(await screen.findByRole("button", { name: "open list task" }));
    expect(await screen.findByText(/task detail:/)).toBeTruthy();

    await chooseRepo("/other");
    expect(screen.getByRole("button", { name: "open list task" })).toBeTruthy();
    expect(screen.queryByText(/task detail:/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "open list task" }));
    fireEvent.click(await screen.findByRole("button", { name: "open detail session" }));
    expect(await screen.findByText(/session:/)).toBeTruthy();
    await chooseAllRepos();
    expect(screen.getByRole("button", { name: "open list task" })).toBeTruthy();
    expect(screen.queryByText(/session:/)).toBeNull();
  });

  it("keeps one grid workspace across repositories and all-repos", async () => {
    const legacy = JSON.stringify({ config: { tileWidth: 480 } });
    window.localStorage.setItem("alinery:grid:/repo:view:default-kanban-plus", legacy);
    window.localStorage.setItem("alinery:grid:all-repositories:view:default-kanban-plus", JSON.stringify({ config: { tileWidth: 96 } }));
    await renderApp();

    fireEvent.click(screen.getByRole("button", { name: /Canvas/ }));
    const grid = () => screen.getByTestId("grid:view:default-kanban-plus");
    expect(grid()).toBeTruthy();
    expect(window.localStorage.getItem("alinery:grid:view:default-kanban-plus")).toBe(legacy);

    await chooseRepo("/other");
    expect(grid()).toBeTruthy();
    await chooseAllRepos();
    expect(grid()).toBeTruthy();
    expect(window.localStorage.getItem("alinery:grid:view:default-kanban-plus")).toBe(legacy);
  });
});

describe("setup screen: this computer", () => {
  /** The folder is chosen first; opening waits for it. Returns the button that opens it. */
  async function chooseFolder(path: string | null) {
    ipcMocks.readAppConfig.mockResolvedValue({ ...appConfig, active_repo: "", known_repos: [] });
    render(<App />);
    await expandOpenProject();
    ipcMocks.pickRepoDialog.mockResolvedValue(path);
    fireEvent.click(screen.getByRole("button", { name: "Choose folder…" }));
    await waitFor(() => expect(ipcMocks.pickRepoDialog).toHaveBeenCalled());
    return screen.getByRole("button", { name: "Open project" });
  }

  beforeEach(() => {
    ipcMocks.pickRepoDialog.mockReset();
    ipcMocks.classifyPickedFolder.mockReset();
    ipcMocks.initPickedFolder.mockReset();
    ipcMocks.setActiveRepo.mockReset().mockImplementation(async (path: string) => ({ ...appConfig, active_repo: path, known_repos: [path] }));
  });

  it("stays disabled when the folder picker is cancelled", async () => {
    const open = await chooseFolder(null);
    await act(async () => {
      await Promise.resolve();
    });
    expect((open as HTMLButtonElement).disabled).toBe(true);
    expect(ipcMocks.classifyPickedFolder).not.toHaveBeenCalled();
    expect(ipcMocks.initPickedFolder).not.toHaveBeenCalled();
    expect(ipcMocks.setActiveRepo).not.toHaveBeenCalled();
  });

  it("opens a checkout without asking or initializing", async () => {
    const open = await chooseFolder("/raw");
    ipcMocks.classifyPickedFolder.mockResolvedValue({ kind: "checkout", root: "/canonical" });
    fireEvent.click(open);
    await waitFor(() => expect(ipcMocks.setActiveRepo).toHaveBeenCalledWith("/canonical"));
    expect(ipcMocks.initPickedFolder).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog", { name: "Initialize Git?" })).toBeNull();
  });

  it("leaves an absent folder unchanged when initialize is cancelled", async () => {
    const open = await chooseFolder("/raw");
    ipcMocks.classifyPickedFolder.mockResolvedValue({ kind: "absent", path: "/canon" });
    fireEvent.click(open);
    const dialog = await screen.findByRole("alertdialog", { name: "Initialize Git?" }, { timeout: 3000 });
    const focused = dialog.querySelector("[data-autofocus]");
    expect(focused?.textContent).toBe("Cancel");
    fireEvent.click(focused as HTMLElement);
    await waitFor(() => expect(screen.queryByRole("alertdialog", { name: "Initialize Git?" })).toBeNull());
    expect(ipcMocks.initPickedFolder).not.toHaveBeenCalled();
    expect(ipcMocks.setActiveRepo).not.toHaveBeenCalled();
  });

  it("initializes an absent folder and opens the returned root", async () => {
    const open = await chooseFolder("/raw");
    ipcMocks.classifyPickedFolder.mockResolvedValue({ kind: "absent", path: "/canon" });
    ipcMocks.initPickedFolder.mockResolvedValue({ kind: "initialized", root: "/inited" });
    fireEvent.click(open);
    const dialog = await screen.findByRole("alertdialog", { name: "Initialize Git?" }, { timeout: 3000 });
    fireEvent.click(within(dialog).getByRole("button", { name: "Initialize Git" }));
    await waitFor(() => expect(ipcMocks.initPickedFolder).toHaveBeenCalledWith("/canon"));
    await waitFor(() => expect(ipcMocks.setActiveRepo).toHaveBeenCalledWith("/inited"));
    expect(ipcMocks.initPickedFolder.mock.invocationCallOrder[0]).toBeLessThan(ipcMocks.setActiveRepo.mock.invocationCallOrder[0]);
  });

  it("shows a named refusal without opening", async () => {
    const open = await chooseFolder("/raw");
    ipcMocks.classifyPickedFolder.mockResolvedValue({
      kind: "refused",
      message: "This folder is a Git repository, but not a working tree. Alinery will not initialize a new repository here.\nfatal: this operation must be run in a work tree",
    });
    fireEvent.click(open);
    expect(await screen.findByText(/fatal: this operation must be run in a work tree/)).toBeTruthy();
    expect(screen.queryByRole("alertdialog", { name: "Initialize Git?" })).toBeNull();
    expect(ipcMocks.initPickedFolder).not.toHaveBeenCalled();
    expect(ipcMocks.setActiveRepo).not.toHaveBeenCalled();
  });

  it("shows an init failure without opening", async () => {
    const open = await chooseFolder("/raw");
    ipcMocks.classifyPickedFolder.mockResolvedValue({ kind: "absent", path: "/canon" });
    ipcMocks.initPickedFolder.mockRejectedValue("Couldn't initialize Git in /canon.\nPermission denied");
    fireEvent.click(open);
    fireEvent.click(await screen.findByRole("button", { name: "Initialize Git" }));
    expect(await screen.findByText(/Permission denied/)).toBeTruthy();
    expect(ipcMocks.setActiveRepo).not.toHaveBeenCalled();
  });
});

it("real Tasks nested controls and family drag own activation/cancel keys before App hotkeys", async () => {
  namingScenario.realTasks = true;
  fakeBoard.set({ tasks: [task, { ...task, slug: "other", name: "Other" }, { ...task, slug: "child", name: "Child", parent_task: "task" }] });
  render(<App />);
  await screen.findByRole("button", { name: "Task actions" });
  const pin = taskAction("Task", "Pin");
  fireEvent.keyDown(pin, { key: " " });
  expect(screen.queryByText("task:task")).toBeNull();
  fireEvent.click(pin);
  fireEvent.click(taskAction("Other", "Pin"));
  const handle = screen.getByRole("button", { name: "Reorder Task family" });
  handle.focus();
  fireEvent.keyDown(handle, { key: " " });
  fireEvent.keyDown(handle, { key: "ArrowDown" });
  fireEvent.keyDown(handle, { key: "Enter", metaKey: true });
  fireEvent.keyDown(handle, { key: "e", metaKey: true });
  fireEvent.keyDown(handle, { key: "d", metaKey: true });
  expect(screen.getByRole("rowgroup", { name: "Pinned task families" })).toBeDefined();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  fireEvent.keyDown(handle, { key: "Escape" });
  expect(screen.getByRole("rowgroup", { name: "Pinned task families" })).toBeDefined();
  expect(screen.getByText("Task family reorder cancelled.")).toBeDefined();
  const disclosure = screen.getByRole("button", { name: "Collapse Task children" });
  fireEvent.keyDown(disclosure, { key: " " });
  expect(screen.getByRole("button", { name: "Collapse Task children" })).toBeDefined();
  // Explicit view switching is still allowed and unmounts/cancels a new transaction.
  fireEvent.keyDown(handle, { key: " " });
  fireEvent.keyDown(handle, { key: "9", metaKey: true });
  await screen.findByRole("button", { name: "save notification settings" });
});
