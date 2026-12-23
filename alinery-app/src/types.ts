/** "system" follows the macOS appearance; explicit choices override it. */
export type AppearanceMode = "system" | "light" | "dark";
/** Chat journal spacing. Absent / unknown → normal. */
export type ChatRailDensity = "dense" | "normal" | "comfortable";
/** How the auto-compaction limit is read. Absent → percent. */
export type ChatCompactionBasis = "percent" | "tokens";

/** Centered Chat column max width. Absent → "900". */
export type ChatMaxWidth = "600" | "900" | "1200" | "none";
/** Preferred Vinculum hatch when starting a session. Absent → "chat". */
export type SessionDefaultView = "chat" | "terminal";
export type StartupView = Exclude<Tab, "grid"> | `grid:${string}`;
export type AppearancePrefs = {
  accent_color: string;
  ui_scale: number;
  terminal_font_size: number;
  artifact_font_size: number;
  /** Last drag-resized artifact pane width in px. Absent in older configs. */
  artifact_viewer_width?: number;
  /** Experimental composer visibility; absent in older configs. */
  /** Preferred composer content height in px; absent in older configs. */
  /** Chat journal: show thinking rails. Absent → false. */
  chat_show_thinking?: boolean;
  /** Chat journal: expand thinking by default. Absent → false. Live stream still opens. */
  chat_expand_thinking?: boolean;
  /** Chat journal: show tool call/result rails. Absent → false. */
  chat_show_tools?: boolean;
  /** Chat journal: expand tools by default. Absent → false. */
  chat_expand_tools?: boolean;
  /** Chat journal: harness notices. Absent → true. */
  chat_show_harness?: boolean;
  /** Chat journal: turn markers. Absent → false. */
  chat_show_turn_markers?: boolean;
  /** Chat journal: subagent_status / subagent-actor rows. Absent → true. */
  chat_show_subagent_rows?: boolean;
  /** Chat: live subagent drawer above the journal. Absent → true. */
  chat_show_subagent_drawer?: boolean;
  /** Collapse thinking when streaming ends unless expand-by-default is on. Absent → true. */
  chat_auto_collapse_thinking?: boolean;
  /** Ask Vinculum to compact when context fills. Absent → true. */
  chat_auto_compaction?: boolean;
  /** `percent` or `tokens`. Absent → percent. */
  chat_compaction_basis?: ChatCompactionBasis;
  /** Percent of the model window. Absent → 80. */
  chat_compaction_percent?: number;
  /** Token ceiling. A larger value is capped at the selected model's context window. Absent → 128000. */
  chat_compaction_tokens?: number;
  /** Stick scroll to bottom on new entries. Absent → true. */
  chat_auto_scroll?: boolean;
  /** Rail / journal spacing. Absent → normal. */
  chat_rail_density?: ChatRailDensity;
  /** Chat body type size in px. Absent → 14. */
  chat_font_size?: number;
  /** Thinking / tool rail label size in px. Absent → 12. */
  chat_rail_font_size?: number;
  /** Session meta strip above the journal. Absent → true. */
  chat_show_meta?: boolean;
  /** Composer key-hint chips (stats stay). Absent → true. */
  chat_show_composer_hints?: boolean;
  /** Centered Chat column max width. Absent → "900". */
  chat_max_width?: ChatMaxWidth;
  /** Journal stamps: calendar date (e.g. Sep 5). Absent → true. */
  chat_show_date?: boolean;
  /** Journal stamps: clock time (e.g. 12:11). Absent → true. */
  chat_show_time?: boolean;
  /** You / Agent name + kind icon above message bubbles. Absent → true. */
  chat_show_actor_labels?: boolean;
  /** Filled bubble around agent text replies only. Absent → true. */
  chat_show_agent_bubbles?: boolean;
  /** Copy buttons on individual code blocks and blockquotes. Absent → true. */
  chat_show_block_copy_buttons?: boolean;
  /** Per-message copy icon inside chat bubbles. Absent → true. */
  chat_show_copy_buttons?: boolean;
  /** Preferred Vinculum session hatch (Chat vs Terminal) for new starts. Absent → "chat". */
  session_default_view?: SessionDefaultView;
  /** View to open on launch. Absent in older configs defaults to the task list. */
  startup_view?: StartupView;
  /** How fast the tasks use tokens, at the foot of Home's list. Absent → true. */
  home_token_rate?: boolean;
  /** Absent in pre-reskin configs; normalizers default it to "system". */
  mode?: AppearanceMode;
  /** The Chat view's own copy of the chat_* settings above (those drive the Sessions view). Absent → defaults. */
  ava_chat?: ChatViewPrefs;
};
/** Journal, density and text settings of one chat surface: the Sessions view uses the flat chat_* fields, Chat uses `ava_chat`. */
export type ChatViewPrefs = Pick<
  AppearancePrefs,
  | "chat_show_thinking"
  | "chat_expand_thinking"
  | "chat_show_tools"
  | "chat_expand_tools"
  | "chat_show_harness"
  | "chat_show_turn_markers"
  | "chat_show_subagent_rows"
  | "chat_show_subagent_drawer"
  | "chat_auto_collapse_thinking"
  | "chat_auto_compaction"
  | "chat_compaction_basis"
  | "chat_compaction_percent"
  | "chat_compaction_tokens"
  | "chat_auto_scroll"
  | "chat_rail_density"
  | "chat_font_size"
  | "chat_rail_font_size"
  | "chat_show_meta"
  | "chat_show_composer_hints"
  | "chat_max_width"
  | "chat_show_date"
  | "chat_show_time"
  | "chat_show_actor_labels"
  | "chat_show_agent_bubbles"
  | "chat_show_block_copy_buttons"
  | "chat_show_copy_buttons"
>;

// Mirrors the Rust structs.
export type RelatedTaskRef = { repo_path: string; slug: string; name: string };
export type TaskSourceBranch = { full_ref: string; name: string };
export type TaskSourceHead = { kind: "branch"; full_ref: string; name: string } | { kind: "detached"; oid: string } | { kind: "unborn"; full_ref: string; name: string };
export type TaskSourceBranches = {
  branches: TaskSourceBranch[];
  head: TaskSourceHead;
  selected: { base_ref: string; available: boolean } | null;
};
export type Task = {
  name: string;
  slug: string;
  requested_slug?: string;
  parent_task?: string;
  active_subtask?: string;
  subtask_outcome?: "" | "killed" | "finished" | "merged";
  branch: string;
  worktree: string;
  has_worktree: boolean;
  created: number;
  archived: boolean;
  pr_url: string;
  linear_id: string;
  github_issue: string;
  playbook: string;
  engine_version?: number;
  playbook_ref?: PlaybookRef | null;
  max_live_sessions?: number;
  launch_defaults?: LaunchChoices;
  auto_advance: string[];
  /** When true, intermediate steps continue automatically. Final steps stay open for review. */
  auto_approve_all?: boolean;
  step_models?: Record<string, string>;
  /** M6: true while still being drafted on CreateTaskPage. */
  draft: boolean;
  draft_base_ref?: string | null;
  related_tasks?: RelatedTaskRef[];
};
export type BoardTask = Task & {
  repo_path: string;
  session_count: number;
  playbook_title: string;
  playbook_steps: { key: string; title: string }[];
  updated: number;
  current_phase: string;
  current_step_title: string;
  latest_session_title: string;
  latest_session_column_key: string;
  current_column_key: string;
  current_column_title: string;
};
export type TaskActivityRef = { repoPath: string; taskSlug: string };
export type PullRequest = { number: number; url: string; state: "open" | "merged" | "closed" };
export type PullRequestSnapshot = { pr: PullRequest | null; error: string | null };
export type TaskActivitySession = {
  id: string;
  worktree: string;
  phase: string;
  harness: string;
  model: string;
  playbook: string;
  generic: boolean;
  step_title: string;
};
export type TaskActivityStatus = "running" | "waiting_for_input" | "waiting_for_approval" | "failed" | "completed";
export type TaskActivitySummary = {
  status: TaskActivityStatus | null;
  active_session: TaskActivitySession | null;
};
export type TaskActivityMap = Record<string, TaskActivitySummary>;
export type DraftOrigin = { repoPath: string; slug: string };
export type TargetedCreateResult = CreateTaskResult & { repoPath: string; selectedSessionId?: string };
export type NotificationPrefs = {
  enabled: boolean;
  sound: boolean;
  bounce: boolean;
  banner: boolean;
  dock_badge: boolean;
  dock_badge_input_waits: boolean;
  dock_badge_approval_waits: boolean;
  dock_badge_failures: boolean;
  dock_badge_completions: boolean;
};
export type NotificationSuppressionKind = "waiting_for_input" | "waiting_for_approval" | "failure";
export type NotificationSuppression = {
  notice: NotificationSuppressionKind;
  occurrence: string;
};
export type SessionNotificationClearRef = {
  repo_path: string;
  task_slug: string;
  id: string;
  notification_suppression?: NotificationSuppression | null;
};
export type HarnessChoice = { harness: string; model: string; thinking?: string; editor?: string; playbook: PlaybookRef; draft_autosave: boolean };
export type RepoHarnessChoiceOverrides = {
  harness?: string | null;
  model?: string | null;
  thinking?: string | null;
  editor?: string | null;
  playbook?: PlaybookRef | null;
  draft_autosave?: boolean | null;
};
export type BackupDefaults = {
  destination: string;
  enabled: boolean;
  retention: number;
  trigger_pre_archive: boolean;
  trigger_post_artifact_change: boolean;
  trigger_post_push_commit: boolean;
};
export type RepoBackupOverrides = {
  destination?: string | null;
  enabled?: boolean | null;
  retention?: number | null;
  trigger_pre_archive?: boolean | null;
  trigger_post_artifact_change?: boolean | null;
  trigger_post_push_commit?: boolean | null;
};
export type BackupTrigger = "manual" | "pre_archive" | "post_artifact_change" | "post_push_commit" | "mcp";
export type BackupMeta = {
  repo_name: string;
  repo_path: string;
  created_at: number;
  schema_version: number;
  alinery_version: string;
  trigger: BackupTrigger;
  included_dirs: string[];
};
export type BackupListItem = {
  id: string;
  path: string;
  created_at: number;
  trigger: string;
  size_bytes: number;
  alinery_version: string;
};
export type TelemetryPrefs = { enabled: boolean; prompted: boolean; install_id: string; endpoint: string };
export type UpdatePrefs = { check_enabled: boolean };
export type PowerPrefs = { keep_awake: boolean };
export type RemotePrefs = { auto_reconnect: boolean };
export type ExperimentalFeatures = {
  /** Legacy setting retained for compatibility; no longer affects navigation. */
  show_original_kanban?: boolean;
  /** Retired: the Chat tab is always shown. Still in older app configs. */
  show_chat?: boolean;
  /** Grid (Canvas) views in the top bar. Absent = hidden. */
  show_canvas?: boolean;
  /** Lets the user turn on a chat thread's canvas. Absent = off; turning it off hides every canvas. */
  chat_canvas?: boolean;
  /** Retained Vinculum opt-in. Absent = off. This branch starts Vinculum either way; a saved `pi_durable` key still loads. */
  vinculum?: boolean;
  /** Grok key for the experimental daemon. Empty or absent is unset. */
  grok_api_key?: string;
};
export type GridViewDefinition = { id: string; name: string; slot: number };
export type UpdateRelease = { version: string; url: string; sha256: string; size: number; protocol_version: number; published_at: string };
export type UpdateStatus = { current: string; available: UpdateRelease | null; checked_at: number };
export type VinculumMcpSource = "primary" | "dotfile" | "conflict" | "unknown";
export type McpServerDefinition = { name: string; enabled: boolean } & (
  | { transport: "stdio"; command: string; args: string[]; cwd?: string; env: Record<string, string> }
  | { transport: "http"; url: string; headers: Record<string, string> }
);
export type McpProbeFailureKind = "launch" | "timeout" | "connection" | "protocol" | "unsupported_authentication";
export type McpProbeResult = { kind: "connected"; tools: string[] } | { kind: "failed"; failure: McpProbeFailureKind; message: string };
export type VinculumCustomization = {
  name: string;
  kind: string;
  source: string;
  path: string | null;
  mcpSource?: VinculumMcpSource;
  offered?: boolean;
  included?: boolean;
  enabled?: boolean;
};
/** `skills`: how many skills the model is offered against the limit, the length of that list, and the removed included ones. */
export type SkillSummary = { on: number; limit: number; catalogChars: number; removed: string[] };
export type VinculumCustomizations = { items: VinculumCustomization[]; errors: string[]; skills?: SkillSummary };
export type VinculumMcpServer = { name: string; builtin: boolean; state: "connected" | "disabled" | "error" | string; error?: string };
export type VinculumDaemonCustomizations = { tools: string[]; servers: VinculumMcpServer[] };
export type SkillInstall = { name: string; exists: boolean };
export type StagedUpdate = { version: string; app_path: string; scratch_dir: string };
export type GlobalSettings = {
  custom_system_prompt: string;
  notifications: NotificationPrefs;
  github: { token: string };
  defaults: HarnessChoice;
  backup: BackupDefaults;
  harnesses: HarnessFile;
  model_favorites: Record<string, string[]>;
  telemetry: TelemetryPrefs;
  updates: UpdatePrefs;
  /** Absent in app configs written before keep-awake existed. */
  power?: PowerPrefs;
  /** Absent in app configs written before automatic reconnect could be turned off; absent is on. */
  remote?: RemotePrefs;
  /** Optional for app configs written before experiments existed. */
  experiments?: ExperimentalFeatures;
  /** Optional for app configs written before named Grid-based views existed. */
  grid_views?: GridViewDefinition[];
};
export type RepoOverrides = {
  github: { token?: string | null };
  defaults: RepoHarnessChoiceOverrides;
  backup: RepoBackupOverrides;
};
export type ConnectionStatus = {
  provider: "github" | "linear";
  name: string;
  kind: string;
  connected: boolean;
  reconnect: boolean;
  available: boolean;
  /** Does this app hold a credential of its own that it can delete? Connected is not enough. */
  removable: boolean;
  account: string;
  detail: string;
};
/** account.rs — never carries access_token / refresh_token; the frontend never sees those. */
export type AccountStatus = {
  signedIn: boolean;
  email: string | null;
  plan: string | null;
  /** Entitlement id `founders` | `teams` (legacy plan labels still count). */
  paid: boolean;
  unavailable: boolean;
};
export type AccountSignOutResult = AccountStatus & { remoteRevoked: boolean };
/** account.rs / hosted.rs — GET /api/desktop/credits. Display only. */
export type DesktopCreditsView = {
  visible: boolean;
  signedOut: boolean;
  plan: string | null;
  paid: boolean;
  balanceCents: number | null;
  cutoff: boolean;
  upsell: "subscribe" | "buy-credits" | string | null;
  accountUrl: string | null;
  plansUrl: string | null;
};
/** account.rs — GET /api/desktop/teams. A null teamId is the personal pot. */
export type TeamPot = { teamId: string | null; name: string; role: string; balanceCents: number };
export type PendingTeamInvite = { id: string; teamId: string; teamName: string; role: string };
export type DesktopTeams = { pots: TeamPot[]; pendingInvites: PendingTeamInvite[] };
export type TeamShare = {
  id: string;
  team_id: string;
  name: string;
  online?: boolean;
  /** The signed-in account shared this daemon. Absent from an accounts server older than the flag. */
  mine?: boolean;
  last_seen_at?: string | null;
  last_sync_error?: string | null;
};
/** Same fields as ArtifactCommentAnchor; an empty anchor_id is a comment on the whole artifact. */
export type TeamCommentAnchor = {
  anchor_id: string;
  anchor_kind: string;
  anchor_label: string;
  anchor_excerpt: string;
  line_start: number;
  line_end: number;
};
export type SharedTaskRow = { task_slug?: string; body?: string; revision?: string; updated_at?: string };
export type SharedArtifactRow = { task_slug?: string; filename?: string; body?: string; updated_at?: string };
export type SharedCommentRow = Partial<TeamCommentAnchor> & {
  id?: string;
  task_slug?: string;
  filename?: string;
  body?: string;
  author_email?: string | null;
  created_at?: string;
};
export type TeamShareDetail = { tasks: SharedTaskRow[]; artifacts: SharedArtifactRow[]; comments: SharedCommentRow[] };
export type RealtimeSession = { url: string; key: string; accessToken: string };
/** hosted.rs — catalog for Providers/Models. Never includes `inf_…`. */
export type HostedModel = {
  id: string;
  name: string;
  contextWindow: number;
  maxTokens: number;
  /** UI cost band 0–5. Absent or out of range → hide the band, still list the model. */
  price?: number | null;
};
export type HostedCatalogView = {
  provider: string;
  defaultModel: string;
  baseUrl: string;
  plansUrl: string;
  models: HostedModel[];
  ready: boolean;
  upsell: "sign-in" | "subscribe" | "buy-credits" | string | null;
  source: string;
  /** Spendable USD cents when credits are visible. Absent when CREDITS_ENABLED is off. */
  balanceCents?: number | null;
};
export type SettingSource = "global" | "repository";
export type ChoiceProvenance = {
  harness: SettingSource;
  model: SettingSource;
  thinking: SettingSource;
  editor?: SettingSource;
  playbook: SettingSource;
  draft_autosave: SettingSource;
};
export type Config = {
  notifications: NotificationPrefs;
  github: { token: string };
  defaults: HarnessChoice;
  provenance: {
    github_token: SettingSource;
    defaults: ChoiceProvenance;
  };
  backup: BackupDefaults;
  telemetry: TelemetryPrefs;
};
export type ScopedSettings = { global: GlobalSettings; overrides: RepoOverrides; effective: Config };
export type HarnessResume = { enabled: boolean; id_source: string; launch_args: string[]; resume_args: string[] };
export type Harness = {
  key: string;
  name: string;
  binary: string;
  args: string[];
  model_arg: string[];
  prompt_arg: string[];
  env: Record<string, string>;
  prompt_injection: string;
  adapter: HarnessAdapter;
  message_adapter: MessageAdapter;
  models: string[];
  models_cmd: string;
  resume?: HarnessResume | null;
};
export type EffectiveHarness = Harness & { source: SettingSource };
export type HarnessFile = { harness: Harness[] };
/** An SSH host that remote repos (`alinery+ssh://<host-id>/<path>`) live on. */
export type RemoteHost = {
  label: string;
  ssh_args: string[];
  home?: string | null;
  platform?: string | null;
  glibc?: string | null;
  /** Whether the onboarding steps have run on this host. */
  onboarded?: boolean;
};
export type RemoteHostView = {
  host_id: string;
  label: string;
  destination: string;
  /** `reconnecting`: the connection dropped and the app is retrying on its own. */
  state: "idle" | "connecting" | "reconnecting" | "connected" | "failed";
  /** A `failed` host nothing will retry. `failed` alone also shows briefly while a dropped link is about to be retried. */
  gave_up: boolean;
  /** What the connect dialog shows while `connecting`. */
  phase: string;
  error: string | null;
  home: string | null;
  platform: string | null;
  /** False for a host that has not been told what it may receive yet. */
  sharing_reviewed: boolean;
  /** Provider ids whose sign-ins were removed from the host and not yet acknowledged. */
  erased_sign_ins: string[];
};
/** The Settings Runtime panel's rows (`runtime_status`), read from the shell's memory and the bundled manifest. */
/** `protocol` is the wire protocol this app speaks. */
export type RuntimeStatus = { hosts: HostRuntime[]; repos: RepoRuntime[]; protocol: number; local_link: LinkTraffic };
/** Calls and bytes the shell's bridge has carried to one host's daemons since the app started. */
export type LinkTraffic = { calls: number; bytes_up: number; bytes_down: number };
/** `running` is the host's runtime while connected; `bundled` is what this app carries for it. They differ when the host is stale. */
export type HostRuntime = {
  host_id: string;
  label: string;
  state: RemoteHostView["state"];
  running: string | null;
  bundled: string | null;
  link: LinkTraffic;
  daemons: BoxDaemon[];
};
/**
 * `host` is `local` or the ssh host id; `version` is the app release the daemon reported (empty from an older daemon, null before it
 * answered). `joined`: someone else started it and let this app in. `started_by` is empty when the daemon does not say.
 */
export type RepoRuntime = {
  repo: string;
  state: "current" | "build_drift" | "joined" | "conflict" | "not_attached";
  issues: string[];
  /** A conflict's owners by lane; absent otherwise. */
  owner_lanes?: string[];
  /** The conflict is sessions from an older Alinery, which only Back up and reset clears; absent otherwise. */
  outdated?: boolean;
  /** The wire protocol its daemon speaks; null when nothing said. */
  protocol: number | null;
  host: string;
  version: string | null;
  started_by: string;
  os_user: string;
  mine: boolean;
};
/** One row of the host list: this computer first (`host_id` "local"), then each remote host. */
export type HostEntry = {
  host_id: string;
  label: string;
  local: boolean;
  onboarded: boolean;
  remote: RemoteHostView | null;
};
/** Why a host cannot run a daemon, found by the probe before anything is installed (`Refusal` in remote.rs). */
export type RefusalKind = "unsupported_os" | "unsupported_cpu" | "no_glibc" | "old_glibc" | "old_macos" | "large_pages" | "missing_tools" | "no_runtime" | "stops_processes";
export type HostRefusal = { kind: RefusalKind; message: string; missing_tools: string[]; fix: string | null };
/** What "Test connection" learned about a host the probe accepts. */
export type HostTestReport = { platform: string; glibc: string | null };
/** Where a destination resolves to, as `ssh -G` reports it. */
export type SshTarget = { hostname: string; user: string | null; port: number; jump: string | null };
/** What this Mac could give a host, and what the host is set to receive. */
export type RemoteSharingView = {
  reviewed: boolean;
  /** Items to show ticked: `hosted-models`, `custom-providers`, `grok`, `key:<provider>`. */
  shared: string[];
  keys: string[];
  /** Browser sign-ins on this Mac. Never copied. */
  sign_ins: string[];
  custom_providers: boolean;
  grok: boolean;
  hosted: boolean;
  /** Unix seconds. */
  hosted_expires_at: number | null;
  erased_sign_ins: string[];
};
export type RemoteDirEntry = { name: string; git: boolean; symlink: boolean };
export type RemoteDirListing = { path: string; entries: RemoteDirEntry[]; truncated: boolean };
export type AppConfig = {
  active_repo: string;
  known_repos: string[];
  /** Whether the onboarding steps have run on this computer. */
  local_onboarded?: boolean;
  remote_hosts?: Record<string, RemoteHost>;
  appearance: AppearancePrefs;
  settings_version?: number;
  global?: GlobalSettings;
};
export type StorageInfo = {
  app_config_path: string;
  repo_path: string;
  alinery_dir: string;
  repo_config_path: string;
  harnesses_path: string;
  tasks_dir: string;
  worktrees_dir: string;
  alineryd_socket_path: string;
  alineryd_lock_path: string;
  mcp_socket_path: string;
  mcp_status_path: string;
  archived_task_count: number;
  archived_session_count: number;
  archived_bytes: number;
  active_bytes: number;
};
export type PurgeFailure = { target: string; error: string };
export type PurgeArchivedResult = {
  deleted_tasks: number;
  deleted_sessions: number;
  deleted_worktrees: number;
  errors: PurgeFailure[];
};
export type SessionMeta = {
  id: string;
  worktree: string;
  created: number;
  archived: boolean;
  pinned?: boolean;
  phase: string;
  harness: string;
  model: string;
  playbook: string;
  execution_id?: string;
  execution_revision?: number;
  generic: boolean;
  subtask_manager?: boolean;
  subtask_slug?: string;
  artifact?: string;
  handoff_artifact?: string;
  prompt_extra?: string;
  prompt?: string | null;
  // ---- session durability & resume (issue #24) ----
  started_at?: number | null;
  status_changed_at?: number | null;
  activity_at?: number | null;
  status_revision?: number;
  ended_at?: number | null;
  exit_code?: number | null;
  harness_resume_token: string;
  resume_of?: string | null;
  notification_read_at?: number | null;
  exit_notification_read_at?: number | null;
  notification_suppression?: NotificationSuppression | null;
  // ---- semantic checkpoint (daemon-owned, meta-persisted, Step 4) ----
  semantic?: SemanticCheckpoint | null;
};
export type SessionNameSource = "auto" | "user";
export type SessionName = { name: string; source: SessionNameSource };
export type SessionDisplayMeta = SessionMeta & {
  name?: string | null;
  name_source?: SessionNameSource | null;
  name_error?: string | null;
};
export type SessionDisplayContext = { session: SessionDisplayMeta; task_name: string; subtask_name: string | null };
export type NameCommit =
  | { kind: "session"; repo_path: string; task_slug: string; session_id: string; value: SessionName }
  | { kind: "task"; repo_path: string; task_slug: string; task: Task };
export type TaskSummary = Pick<Task, "name" | "slug" | "branch" | "worktree" | "has_worktree" | "playbook" | "archived" | "draft" | "subtask_outcome">;
export type TaskRelationships = {
  parent_task: TaskSummary | null;
  active_subtask: TaskSummary | null;
};
export type SubtaskManagerState = {
  task: TaskSummary;
  parent_task: TaskSummary | null;
  active_subtask: TaskSummary | null;
  parent_manager_session: SessionMeta | null;
  parent_manager_owner_task_slug: string;
  manager_session: SessionMeta | null;
  manager_owner_task_slug: string;
  can_start: boolean;
  can_recover: boolean;
  disabled_reason: string;
};
export type TaskPanelRow =
  | { kind: "session"; session: SessionDisplayMeta }
  | { kind: "subtask_manager"; session: SessionDisplayMeta; owner_task_slug: string; child?: TaskSummary; active_child: boolean }
  | { kind: "subtask_history"; child: TaskSummary };
export type CreateSubtaskInput = {
  manager_session_id: string;
  name: string;
  slug: string;
  playbook: string;
  instructions: string;
};
export type CreateSubtaskResult = {
  parent_task: TaskSummary;
  child_task: TaskSummary;
  manager_session: SessionMeta;
};
export type SubtaskGitState = {
  parent_worktree_exists: boolean;
  child_worktree_exists: boolean;
  parent_worktree_clean: boolean;
  child_worktree_clean: boolean;
  child_only_commits: number;
  child_head_contained: boolean;
};
export type SubtaskArtifactState = {
  has_artifacts: boolean;
  snapshot_exists: boolean;
  snapshot_reusable: boolean;
  snapshot_path: string;
};
export type FinalizeMode = "artifacts_only" | "integrated_code" | "archive_without_code";
export type FinishInspection = {
  child_task: TaskSummary;
  code_state: SubtaskGitState;
  artifact_state: SubtaskArtifactState;
  observed_live_parent_sessions: string[];
  allowed_modes: FinalizeMode[];
  blockers: Record<string, string[]>;
};
export type FinalizeSubtaskResult = {
  parent_task: TaskSummary;
  archived_child: TaskSummary;
  snapshot_path: string;
};
export type SnapshotProvenance = {
  child_slug: string;
  branch: string;
  snapshot_time: number;
};
export type SessionListItem = SessionDisplayMeta & {
  task_slug: string;
  task_name: string;
  subtask_name?: string | null;
  task_worktree: string;
  repo_path: string;
  playbook_title: string;
  step_title: string;
  is_playbook_step: boolean;
};
export type SessionStatusRef = {
  repo_path: string;
  task_slug: string;
  id: string;
};
// --- Structured session observation types (Step 4 / Phase 3 protocol) ---

// Mirrors alinery-core HarnessAdapter: "vinculum" | "unsupported"
export type HarnessAdapter = "vinculum" | "unsupported";
export type MessageAdapter = "vinculum_bracketed_paste" | "unsupported";

// Mirrors alinery-core ProcessState
export type ProcessState = { state: "starting" } | { state: "alive" } | { state: "exited"; code: number | null };

// Mirrors alinery-core AgentState
export type AgentState =
  | { state: "unknown" }
  | { state: "busy"; correlation_id?: string }
  | { state: "errored"; correlation_id: string; reason: string }
  | { state: "waiting_for_input"; correlation_id: string }
  | { state: "waiting_for_approval"; correlation_id: string }
  | { state: "idle" };

// Mirrors alinery-core PlaybookState
export type PlaybookState = { state: "in_progress" } | { state: "ready_to_advance" } | { state: "completed" } | { state: "failed"; reason: string };

/** Vinculum live compaction state, copied from session status (not a stored field, not a lifecycle word). */
export type SessionCompactionLive = { reason: string; blocking: boolean; attempt: number; retryAt?: number; retryError?: string };

// The process, agent, playbook, adapter and message-adapter axes mirror the Rust struct. Compaction and
// compaction failure are Vinculum live state copied from session status, not part of that struct.
export type SessionState = {
  process: ProcessState;
  agent: AgentState;
  playbook: PlaybookState;
  adapter: HarnessAdapter;
  message_adapter: MessageAdapter;
  compactions: SessionCompactionLive[];
  compactionFailure: { reason: string; error: string } | null;
};

// Mirrors alinery-core SemanticCheckpoint (daemon-written, meta-persisted)
export type SemanticCheckpoint = {
  phase_completed_at?: number | null;
  vinculum_session_id?: string | null;
  vinculum_turn_id?: number | null;
};

// The normalized app-facing observation returned by session_status / session_list_statuses
// after Phase 3. `state` is present only when the owning daemon holds the id;
// `checkpoint` comes from meta and survives daemon restarts.
export type SessionTransport = "pty" | "rpc";

import type { AskedQuestion } from "./questionAnswers";

export type SessionObservation = {
  /** Last known state from a disconnected replica. */
  stale?: boolean;
  lifecycle: LifecycleState;
  state: SessionState | null;
  checkpoint: SemanticCheckpoint;
  transport?: SessionTransport | null;
  /** What an attention notification calls the session: its task's name. */
  attention_label?: string;
  /** What the agent asked through alinery_ask_user and still waits on; `id` changes with each ask. */
  asked?: { id: string; questions: AskedQuestion[] };
  /** What the agent asked when it raised a wait. */
  wait_prompt?: string;
};

export type ChatPart =
  | { type: "thinking"; thinking: string; streaming?: boolean }
  | { type: "redactedThinking" }
  | { type: "text"; text: string; streaming?: boolean }
  // Frontend-only lifecycle evidence; never a provider/protobuf or persisted transcript field.
  | { type: "toolCall"; id?: string; name?: string; args?: unknown; streaming?: boolean; toolPhase?: "generating" | "tool_round" | "unconfirmed" }
  | { type: "toolResult"; body?: string }
  | { type: "image"; mimeType: string; data?: string; name?: string };

export type ChatMessage = {
  role: "user" | "assistant" | "toolResult" | "compaction";
  /** Set when `role` is `compaction`: why the harness folded the context. */
  compactionReason?: string;
  content: ChatPart[];
  nudgeDeliveryId?: string;
  stopReason?: string;
  turnError?: { reason: string; failedEntryId?: string };
  customType?: string;
  /**
   * Id of the Vinculum journal row this message came from. Present only for messages read off disk;
   * live streamed messages have none. Entry ids derive from it so that paging older history in
   * cannot renumber rows that are already mounted.
   */
  rowId?: string;
  /** Vinculum's per-message stamp. A streamed snapshot and the journal row Vinculum persists for it share it. */
  timestamp?: number;
  /** When the message was complete (daemon transcript only); its entries' `at`. */
  at?: number;
  /** toolResult rows carry these; assistant toolCall parts carry their own copies. */
  toolName?: string;
  toolCallId?: string;
  isError?: boolean;
  /** A Vinculum tool result whose call is still running. Absent once the stored result has replaced it. */
  streaming?: boolean;
};

// Mirrors alinery-core's LifecycleState (serde tag = "state", snake_case). Derived by the
// session_status command from daemon status + persisted meta timestamps (issue #24).
// After Phase 3: the live shape no longer carries `idle` (agent state is a separate axis).
export type LifecycleState =
  | { state: "live" }
  | { state: "live_exited" }
  | { state: "never_started" }
  | { state: "orphaned" }
  | { state: "interrupted" }
  | { state: "exited"; code: number };
export type Phase = { key: string; title: string };
export type PlaybookRef = { scope: "bundled" | "global" | "repo"; key: string };
export type InputSelector = { path: string; mode: "single" | "each" | "complete" };
export type NormalizedStep = {
  key: string;
  title: string;
  short: string;
  is_coding_step: boolean;
  auto_advance_default: boolean;
  inputs: InputSelector[];
  outputs: { path: string; required?: boolean }[];
  model: string;
  harness: string;
  prompt: string;
};
export type NormalizedPlaybook = {
  version: number;
  key: string;
  title: string;
  description: string;
  default_model: string;
  default_harness: string;
  /** Required: this is the normalized shape. A raw Struct is normalized at the boundary that reads
   * it (`definitionOfStruct` in `sync/execution.ts`), so a view never sees a definition without it. */
  step: NormalizedStep[];
  preamble: string;
  section_order: string[];
};
export type PlaybookValidationError = { code: string; message: string; line: number | null; field: string | null; severity: string };
export type PlaybookSource = { reference: PlaybookRef; path: string | null };
export type ScopedPlaybook = { source: PlaybookSource; definition: NormalizedPlaybook; source_text: string; modified_at_ms: number | null };
export type PlaybookCandidate = {
  source: PlaybookSource;
  title: string | null;
  description: string | null;
  modified_at_ms: number | null;
  diagnostics: PlaybookValidationError[];
  /** sha256 of the file as the daemon read it (compared with a listing's `bodySha256`); absent when it did not parse. */
  body_sha256?: string;
  /** The step graph without prompts, enough to draw the row's ring. */
  steps?: NormalizedStep[];
};
export type PickerPreference = {
  reference: PlaybookRef;
  preferred?: boolean;
  hidden: boolean;
  collapsed: boolean;
  badge: string | null;
  color: string | null;
  last_imported_at_ms: number | null;
};
export type PickerPreferences = { order: PlaybookRef[]; entries: PickerPreference[] };
export type PlaybookCatalog = {
  candidates: PlaybookCandidate[];
  picker_preferences: PickerPreferences;
  diagnostics: PlaybookValidationError[];
  /** Built-ins the person removed, which can be restored. */
  hidden?: { key: string; title: string }[];
};
export type PlaybookValidation = { definition: NormalizedPlaybook | null; diagnostics: PlaybookValidationError[] };
export type CommunitySummary = {
  id: string;
  label: string;
  playbookKey: string;
  title: string;
  description: string;
  defaultHarness: string;
  hasCodingStep: boolean;
  stepCount: number;
  version: number;
  bodySha256: string;
  publishedAt: string;
  updatedAt: string;
};
export type CommunityPlaybookPage = { playbooks: CommunitySummary[]; nextCursor: string | null };
export type CommunityMineResult = { kind: "loaded"; playbooks: CommunitySummary[]; truncated: boolean } | { kind: "needs_account" } | { kind: "failed"; message: string };
export type CommunityImportRow = {
  id: string;
  label: string;
  playbookKey: string;
  localKey: string;
  importedVersion: number;
  locallyEdited?: boolean;
  localMissing?: boolean;
  /** Where the download lives: this repository, or the machine's library for every repository. */
  localScope?: "repo" | "global";
};
/** One of the person's listings, linked to the local playbook it was published from. */
export type PublicationLink = { id: string; reference: { scope: "repo" | "global"; key: string } };
export type UnpublishResult = { kind: "removed" } | { kind: "needs_account" } | { kind: "failed"; message: string };
export type DownloadStatusRow = {
  id: string;
  label: string;
  playbookKey: string;
  localKey: string;
  title: string | null;
  description: string | null;
  importedVersion: number;
  remoteVersion: number | null;
  updateAvailable: boolean;
  remoteMissing: boolean;
  localMissing: boolean;
  locallyEdited: boolean;
  error: string | null;
};
/** What the library says about one publication (the shell asks it, without the account). */
export type RemoteStatusRow = { id: string; title: string | null; description: string | null; remoteVersion: number | null; remoteMissing: boolean; error: string | null };
/** A package downloaded with this machine's account, for the repository's daemon to import. */
export type CommunitySourceResult =
  | { kind: "downloaded"; document: string; version: number; label: string; playbookKey: string }
  | { kind: "needs_account" }
  | { kind: "failed"; message: string };
export type ImportResult =
  | { kind: "saved"; reference: PlaybookRef; importedVersion: number; localSha256: string }
  | { kind: "needs_account" }
  | { kind: "conflict"; localKey: string }
  | { kind: "already_downloaded" }
  | { kind: "invalid"; diagnostics: PlaybookValidationError[] }
  | { kind: "failed"; message: string };
export type UpdateResult =
  | { kind: "saved"; reference: PlaybookRef; importedVersion: number; localSha256: string }
  | { kind: "needs_account" }
  | { kind: "edited" }
  | { kind: "invalid"; diagnostics: PlaybookValidationError[] }
  | { kind: "failed"; message: string };
export type PreviewResult = { kind: "loaded"; source: string } | { kind: "needs_account" } | { kind: "failed"; message: string };
export type PublishResult =
  | { kind: "saved"; id: string; label: string; playbookKey: string; title: string; description: string; version: number }
  | { kind: "needs_account" }
  | { kind: "label_required" }
  | { kind: "invalid"; diagnostics: PlaybookValidationError[] }
  | { kind: "failed"; message: string; code: string };
export type SessionTypeChoice =
  | { kind: "primary"; step_key: string; execution_id?: string; input_occurrence_ids?: string[] }
  | { kind: "auxiliary" }
  | { kind: "existing"; session_id: string };
export type SavePlaybookRequest = { target: PlaybookRef; source: string; overwrite: boolean };
export type LaunchChoices = { harness: string; model: string };
export type ExecutionLifecycle = "queued" | "starting" | "running" | "finishing" | "completed" | "launch_failed" | "failed" | "interrupted";
export type CompletionPermission = { kind: "automatic" | "locked" | "consumed" } | { kind: "human_granted"; execution_id: string; session_id: string };
export type OutputAssignment = { selector: string; relative_path: string; discriminator: number };
export type ExecutionCandidate = {
  step_key: string;
  context_id: string;
  inputs: Record<string, string[]>;
  complete_collection_id: string | null;
  each_collection_id: string | null;
  each_member_id: string | null;
  manual: boolean;
};
export type ExecutionRecord = {
  id: string;
  binding_key: string;
  candidate: ExecutionCandidate;
  outputs: OutputAssignment[];
  parent_execution_ids: string[];
  depth: number;
  owner_session_id: string;
  previous_session_ids: string[];
  launch: LaunchChoices;
  is_coding_step: boolean;
  start_requested: boolean;
  lifecycle: ExecutionLifecycle;
  permission: CompletionPermission;
  ready?: { revision: number; endpoint: boolean; destinations: string[]; roles: string[] };
  /** The engine's idle reminders are used up and the step is still not finished. */
  nudges_spent?: boolean;
  receipt_id: string | null;
  exit_code: number | null;
  shutdown_confirmed: boolean;
  error: string | null;
};
export type ArtifactOccurrence = {
  id: string;
  producer_execution_id: string | null;
  selector: string;
  logical_path: string;
  relative_path: string;
  depth: number;
  discriminator: number;
  context_id: string;
  collection_ids: string[];
};
export type TaskExecutionState = {
  version: number;
  revision: number;
  creation: string;
  creation_error: string | null;
  owning_lane: string;
  owning_app_config_identity?: string;
  definition_identity: string;
  reference: PlaybookRef;
  max_live_sessions: number;
  /** The engine starts no new session while this is set. */
  paused?: boolean;
  /** Where the run pauses itself: a token total, a time (unix ms), or both. Each is dropped when reached. */
  check_in?: { tokens?: number; at_ms?: number };
  /** Which check-in paused the run; cleared on resume. */
  check_in_hit?: "tokens" | "time";
  enabled_steps: string[];
  auto_approve_all?: boolean;
  /** The records are the old runner's. They show as finished history, with no approve or resume. */
  history_only?: boolean;
  /** Why the daemon cannot run this task's retained playbook. Its saved records remain readable. */
  engine_unavailable?: string;
  launch_defaults: LaunchChoices;
  /**
   * The maps below come from the engine block, and `getTaskExecution` merges them only for a
   * `stored` or `converted` state. A `history_only` task (the old runner's records, no engine
   * state) and a `fresh` one answer without them, so every reader defaults them.
   *
   * They are optional for that reason: treating them as required is what let two callers throw
   * `Cannot convert undefined or null to object` during render and blank the window.
   */
  executions?: Record<string, ExecutionRecord>;
  occurrences?: Record<string, ArtifactOccurrence>;
  contexts?: Record<string, { id: string; parent_id: string | null; cause: { kind: string }; bindings: Record<string, string[]> }>;
  collections?: Record<
    string,
    {
      id: string;
      context_id: string;
      selector: string;
      producer_step: string;
      source_collection_id: string | null;
      expected_execution_ids: string[];
      member_occurrence_ids: string[];
      membership_closed: boolean;
    }
  >;
};
export type ExecutionAvailability = { status: "available" } | { status: "offline" | "foreign_owner" | "incompatible" | "unavailable"; detail: string };
export type TaskExecutionReply = {
  state: TaskExecutionState;
  definition: NormalizedPlaybook;
  live: ExecutionAvailability;
  /** The execution row's revision, sent back as `expected_revision` when the person approves from this view. */
  revision?: bigint;
};
export type TaskAttachment = { name: string; bytes: string };
/** A file already uploaded to the daemon's staging area (`prepareTaskAttachments`); CreateTask names it by this id. */
export type StagedUpload = { name: string; upload_id: string };
export type PreparedTaskAttachments = { attachments: StagedUpload[]; attachment_urls: string[]; attachment_errors: string[] };
export type DraftAttachments = { entries: string[]; images: { name: string; bytes: string; mime_type: string }[] };
export type CreateTaskRequest = {
  name: string;
  draft_slug?: string | null;
  requested_slug?: string | null;
  description?: string;
  evidence?: string;
  attachments?: (TaskAttachment | StagedUpload)[];
  attachment_urls?: string[];
  attachment_errors?: string[];
  linear_id?: string;
  github_issue?: string;
  related_tasks?: RelatedTaskRef[];
  parent_task?: string;
  playbook: { reference: PlaybookRef; source: string };
  branch_name?: string | null;
  worktree_name?: string | null;
  base_ref?: string | null;
  launch_defaults?: LaunchChoices;
  auto_advance_steps?: string[] | null;
  step_models?: Record<string, string>;
  max_live_sessions?: number | null;
  start: boolean;
};
export type CreateExecutionSessionRequest = {
  task_slug: string;
  target:
    | { kind: "primary"; step_key: string; execution_id?: string | null; input_occurrence_ids?: string[] | null }
    | { kind: "auxiliary"; harness: string; model?: string | null; prompt?: string | null };
  launch_override?: LaunchChoices | null;
  prompt_extra?: string | null;
  handoff_artifact?: string | null;
  start: boolean;
};
export type CreateExecutionSessionReply = { session: SessionMeta; execution: ExecutionRecord | null; start: string; errors?: { stage: string; code: string; message: string }[] };
export type KanbanColumn = { key: string; title: string };
export type RepoScope = "active" | "all";

export type ReviewHandoffRecord = {
  version: number;
  direction: string;
  source_repo_path?: string;
  target_repo_path?: string;
  source_task: string;
  source_session: string;
  source_artifact: string;
  target_task: string;
  target_artifact: string;
  target_session: string;
  target_phase: string;
  created_at_ms: number;
};

export type ReviewHandoffResult = {
  target_repo_path: string;
  start: string;
  errors: { stage: string; code: string; message: string }[];
  target_artifact: string;
  target_session: SessionMeta;
  source_record: ReviewHandoffRecord;
  target_record: ReviewHandoffRecord;
};

export type ArtifactListItem = {
  name: string;
  modified_at_ms?: number | null;
  playbook_step: string;
  session_id: string;
  handoffs: ReviewHandoffRecord[];
  attachment?: boolean;
  execution_id?: string | null;
  step_key?: string | null;
  logical_path?: string | null;
  depth?: number | null;
  discriminator?: number | null;
  accepted?: boolean | null;
};

export type ArtifactTreeNodeKind = "owned" | "attachment" | "subtask_folder" | "referenced";
export type ArtifactTreeSource = "owned" | "parent_context" | "active_child" | "snapshot";

export type ArtifactTreeNode = {
  id: string;
  kind: ArtifactTreeNodeKind;
  label: string;
  owner_task_slug: string;
  source: ArtifactTreeSource;
  children: ArtifactTreeNode[];
  /** A file node's path below `.alinery/` on the daemon's machine, for Reveal and Copy path; never read as a file name. */
  reveal_path?: string;
};

export type SessionMessageActionProvenance =
  | {
      type: "artifact_comments";
      items: Array<{ artifact: string; review: string; comments_hash: string }>;
    }
  | {
      type: "review_approval";
      review_artifact: string;
    };

export type PreparedSessionMessageAction = {
  text: string;
  provenance: SessionMessageActionProvenance;
};

export type ReviewHandoffSource = {
  source_repo_path: string;
  source_slug: string;
  source_session: string;
  source_artifact: string;
};

export type ReviewHandoffDraft = ReviewHandoffSource & {
  target_slug: string;
  target_phase: string;
  harness: string;
  model: string;
  prompt_extra: string;
};

export type RemoteSettingsSyncFailure = { host_id: string; error: string };

// A Settings group or one of its parts; `views/settingsIndex.ts` lists them in page order.
export type SettingsSectionKey =
  | "appearance"
  | "views"
  | "views.sessions"
  | "views.chat"
  | "views.grid"
  | "agents"
  | "agents.defaults"
  | "agents.providers"
  | "agents.systemPrompt"
  | "agents.playbooks"
  | "agents.requirements"
  | "connections"
  | "notifications"
  | "data"
  | "data.storage"
  | "data.backup"
  | "mcp"
  | "system"
  | "system.updates"
  | "system.sessions"
  | "system.misc"
  | "system.experimental";

export type View =
  | { kind: "home" }
  | { kind: "list" }
  | { kind: "grid"; gridViewId: string }
  | { kind: "chat" }
  | { kind: "sessions" }
  | { kind: "notifications" }
  | { kind: "playbooks" }
  | { kind: "team" }
  | { kind: "settings"; section?: SettingsSectionKey }
  | {
      kind: "create";
      from: View;
      draft?: BoardTask;
      initialPlaybook?: PlaybookRef;
      initialPreset?: { name: string; description: string; evidence?: string };
      /** Where the form starts: a source chosen on the chat task card, over the active repository and its HEAD. */
      initialRepo?: string;
      initialBaseRef?: string | null;
    }
  | { kind: "createSession"; from: View; initialTask?: { repo_path: string; slug: string } }
  | {
      kind: "task";
      slug: string;
      from: View;
      repoPath?: string;
      initialTask?: Task /** Just created: the page opens on its Run tab. */;
      created?: boolean /** Opens on this file of the task. */;
      artifact?: string;
    }
  | {
      kind: "session";
      id: string;
      cwd: string;
      taskSlug: string;
      phase: string;
      harness: string;
      model: string;
      playbook?: string;
      generic: boolean;
      intent?: "attach" | "spawn" | "resume" | "history";
      resumeToken?: string;
      from: View;
    }
  | { kind: "reviewHandoff"; from: View; source: ReviewHandoffSource };

export type Tab = "home" | "list" | "grid" | "chat" | "sessions" | "notifications" | "playbooks" | "team" | "settings";

export type ChatBranch = { label: string; checkout: boolean };

export type ChatThread = {
  repo_path: string;
  session: SessionMeta;
  name: string | null;
  branch_label: string;
  checkout: boolean;
};

export type BoardNav = {
  moveRow: (d: number) => void;
  moveCol: (d: number) => void;
  openSelected: () => void;
  duplicateSelected: () => void;
  archiveSelected: () => void;
};

// ---- wire types that used to live beside their consumers ----------------------
// These mirror Rust structs exactly like everything above, but were declared inside
// the components and hooks that happened to call the command. That put them out of
// reach of ipc.ts (importing them there would have made ipc.ts depend on the views it
// exists to serve), and two of them had drifted into duplicate declarations.

/** Mirrors Rust `ArtifactComment` (src/artifacts.rs). */
export type ArtifactComment = {
  id: string;
  artifact: string;
  anchor_id: string;
  anchor_kind: string;
  anchor_label: string;
  anchor_excerpt: string;
  line_start: number;
  line_end: number;
  body: string;
  created_at_ms: number;
  /** The teammate who wrote it on the team's shared copy; null for the user's own. */
  author?: string | null;
};

/** The anchor half of a comment — where in the rendered artifact it points. */
export type ArtifactCommentAnchor = {
  anchor_id: string;
  anchor_kind: string;
  anchor_label: string;
  anchor_excerpt: string;
  line_start: number;
  line_end: number;
};

/** Mirrors Rust `ArtifactCommentDraft` (src/artifacts.rs). */
export type ArtifactCommentDraft = ArtifactCommentAnchor & {
  artifact: string;
  body: string;
  artifact_hash: string;
  updated_at_ms: number;
  stale: boolean;
};

/** Was declared identically in both TaskDetail.tsx and SessionView.tsx. */
export type ArtifactReviewPendingStatus = {
  artifact: string;
  review: string;
};

export type TakeoverImpact = { status: "known"; sessions: { id: string; name: string | null }[] } | { status: "unknown"; detail: string };

export type DaemonOwnerConflict = {
  lane: string;
  pid: number | null;
  protocol: number | null;
  build_id: string | null;
  app_config_identity: string | null;
  impact: TakeoverImpact;
  takeover_unavailable: string | null;
};

// Observations only: neither conflict discovery nor preview authorizes shutdown.
export type DaemonConflict = {
  repo: string;
  app_protocol: number;
  app_config_identity: string;
  owners: DaemonOwnerConflict[];
  issues: string[];
  repairable_tasks: string[];
  /** Sessions from an older Alinery hold the project until Back up and reset. */
  outdated: boolean;
  /** Who started a remote repo's daemon, when it says; null for a local repo. */
  starter: DaemonStarter | null;
  /** Someone else's daemon of this protocol that refuses this app's token: its members can let this app in. */
  joinable: boolean;
};

/** `mine`: this person on this machine started it (possibly from another Alinery build). */
export type DaemonStarter = { started_by: string; os_user: string; mine: boolean };

/** One daemon running on an ssh host, whoever started it, from the record it leaves there. */
export type BoxDaemon = { repo: string; lane: string; pid: number; os_user: string; started_by: string; started_at_ms: number; version: string; protocol: number };

export type TakeoverPreview = {
  confirmation_id: string;
  repo: string;
  owner: DaemonOwnerConflict;
};

export type TakeoverOutcome = { status: "attached" } | { status: "blocked"; conflict: DaemonConflict } | { status: "reconfirm"; preview: TakeoverPreview };

/** What only the shell knows about a repo's daemon (the `daemon_status` command); the rest of `DaemonStatus` is the daemon's own entity. */
export type ShellDaemonStatus = Pick<DaemonStatus, "mode" | "extra_lanes" | "stale_lanes" | "repo" | "build_drift" | "conflict" | "repo_busy">;

export type DaemonStatus = {
  reachable: boolean;
  mode: string; // "local", or "remote" for a daemon behind an SSH forward
  // Independent process-level count (alive PTY processes).
  alive: number;
  // Agent-state counts (Vinculum-only; unsupported/unknown sessions excluded from agent counts).
  busy: number;
  waiting_for_input: number;
  waiting_for_approval: number;
  idle: number;
  unknown: number;
  exited: number;
  // Total session count across all states.
  total: number;
  extra_lanes: number;
  stale_lanes: number;
  repo: string;
  /** A6: same protocol, different alineryd build. Informational only — never a kill. */
  build_drift: boolean;
  conflict: DaemonConflict | null;
  /** B6: another live alinery holds this repo's `.alinery/.alinery-app.lock`. */
  repo_busy: boolean;
  /** The daemon reports (entity `daemon/_/status`) that it lacks a canonical executable for dynamic host screening. */
  host_guard_warning: boolean;
};

/** What a host's stdio config runs: the daemon binary beside the app, and the bridge arguments after it. */
export type McpStatus = { binary_path: string; host_args: string[] };

export type CreationError = { stage: string; code: string; message: string };
export type CreateTaskResult = {
  task: Task | null;
  sessions: SessionMeta[];
  executions: ExecutionRecord[];
  creation: "ready" | "partial";
  start: "not_requested" | "started" | "queued" | "failed";
  errors: CreationError[];
  attachment_errors?: string[];
};

export type LinearImage = TaskAttachment & { source_url: string };

/** Mirrors Rust `LinearTicket` (src/imports.rs). Was an inline literal at the call site. */
export type LinearTicket = {
  identifier: string;
  title: string;
  description: string;
  images: LinearImage[];
  image_errors: string[];
};

/** Mirrors Rust `GitHubIssue` (src/imports.rs). Was an inline literal at the call site. */
export type GitHubIssue = {
  reference: string;
  title: string;
  description: string;
};
