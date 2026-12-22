import { ArrowLeft, ArrowUp, ChevronRight, MessageSquare, Pencil } from "lucide-react";
import type { KeyboardEvent, ReactNode } from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { ArtifactCommentCount, ArtifactCommentsPanel, CommentsPanelToggle, focusCommentOpener, useCommentsPanel } from "../ArtifactCommentsPanel";
import type { ArtifactCommentAnchor } from "../ArtifactMarkdown";
import { ArtifactMarkdown } from "../ArtifactMarkdown";
import { ArtifactTree, artifactTabPath, isDirectOwnedArtifactNode, treeArtifactImages } from "../ArtifactTree";
import { AttachmentPreview } from "../AttachmentPreview";
import type { ArtifactPaneTab } from "../artifactClassification";
import { artifactPaneItems, artifactPaneTreeNodes, commentCountByArtifact } from "../artifactClassification";
import { ChatComposer } from "../ChatComposer";
import { CodeView } from "../CodeView";
import {
  canStage,
  classifyAttachment,
  DROP_WITHOUT_FILE,
  type DraftAttachment,
  draftToRowAttachments,
  isHttpUrl,
  revokeDraftPreviewUrls,
  taskAttachmentDir,
} from "../chat/attachments";
import { CopyArtifactButton, CopyTextButton, type PathLinks, PathLinksContext } from "../chat/CopyMessage";
import { parseSlash, withLocalBuiltins } from "../chat/commands";
import { formatDuration } from "../chat/format";
import type { ModelRolesMap } from "../chat/modelRoles";
import { prepareChatAttachments } from "../chat/prepareAttachments";
import { useProviderAccess } from "../chat/providerAccess";
import { shouldOfferProviderSetup } from "../chat/providers";
import { dropQueuedLine, queuedLineOf, queueOptimisticLine, removeQueuedAndRestore, restoreAfterRejectedAbort, restoreQueuedLine } from "../chat/send";
import type { ProvidersDialogTab } from "../chat/slash";
import type { SessionChatStatus } from "../chat/types";
import { decodeVinculumPage } from "../chat/vinculumFile";
import { chatVisibilityFromAppearance } from "../chat/visibility";
import {
  appendOptimisticAbort,
  appendOptimisticUser,
  applyFilePage,
  applySessionControls,
  applyVinculumTranscript,
  type ChatTranscriptState,
  consumeQueueCue,
  emptyTranscript,
  NEXT_TURN_MODEL_TITLE,
  NEXT_TURN_THINKING_TITLE,
  type QueueAbortCue,
  type QueuedPanelLine,
  withoutQueued,
} from "../chatTranscript";
import { confirmDanger } from "../confirm";
import { lineageSessionIntent } from "../executionLineage";
import { type SessionFollow, useFollowNextSessionControl } from "../FollowNextSession";
import { IdleDot, RunningIndicator } from "../Indicators";
import * as ipc from "../ipc";
import { MainTabs, type OpenTab, useOpenTabs } from "../MainTabs";
import { awaitingSessionName, NameEditor, PendingSessionName, restoreNameFocus } from "../NameEditor";
import { PaneResizer } from "../PaneResizer";
import { PullCommentsButton } from "../PullCommentsButton";
import { QuestionCard } from "../QuestionCard";
import { ReviewedCompletion } from "../ReviewedCompletion";
import { revealPath } from "../revealPath";
import { SessionLineage } from "../SessionLineage";
import { SessionTerminal, type SessionTerminalConnectionState } from "../SessionTerminal";
import { appendGeneratedText, canAbortChatSession, isTurnActive, type SessionMessageDraft, shouldShowChatComposer } from "../sessionMessage";
import type { ContextAction } from "../shared";
import {
  ArtifactProvenanceBadges,
  ContextActionBar,
  ExecutionAvailabilityNotice,
  ExecutionOutputs,
  executionControlsAvailable,
  finalizedSubtaskNotice,
  findOwnedArtifactNode,
  harnessDisplayName,
  InlineStatus,
  isAllowedLaunchHarness,
  isVinculumHarness,
  LoadingState,
  StatusDot,
} from "../shared";
import { writeModelRoles } from "../sync/agent";
import {
  addComment,
  attachmentFilePath,
  clearReviewPending,
  deleteComment,
  finalizeMessageActions,
  openFilePath,
  prepareCommentsPrompt,
  prepareReviewApproval,
  readArtifactText,
  readNodeText,
  readWorktreeText,
  saveCommentAreaImage,
  taskFileRef,
  useTaskArtifacts,
} from "../sync/artifacts";
import { useBoardTask, useSessionDisplay } from "../sync/board";
import { readChatImage } from "../sync/chat";
import { useTaskExecution } from "../sync/execution";
import { listWorktreeFilesForRepo } from "../sync/git";
import { observationNow, sessionObservationKey, useSessionObservation, useSessionObservations } from "../sync/sessionObservation";
import {
  abortSession,
  archiveSession,
  compactSession,
  openSession,
  promptSession,
  readSessionVinculum,
  removeQueuedMessage,
  renameSession,
  sessionArtifactReady,
  setSessionModel,
  setSessionThinkingLevel,
  startSession,
} from "../sync/sessions";
import { pullTeamComments } from "../sync/share";
import { addTaskAttachment, copyTaskAttachments } from "../sync/tasks";
import { watchSessionTranscript } from "../sync/transcript";
import { toast } from "../toast";
import type {
  AppearancePrefs,
  ArtifactTreeNode,
  HostedCatalogView,
  LifecycleState,
  NameCommit,
  ReviewHandoffSource,
  SessionDisplayContext,
  SessionMessageActionProvenance,
  SessionMeta,
  TaskExecutionReply,
} from "../types";
import { useArtifactCommentDrafts } from "../useArtifactCommentDrafts";
import { useArtifactPaneWidth } from "../useArtifactPaneWidth";
import { STALLED_RETRY_PROMPT, useTurnRetry } from "../useTurnRetry";
import { useWrapUpNudge } from "../useWrapUpNudge";
import { sessionIsRecoverable, sessionIsResumable, sessionTerminalLabel } from "../vinculumHarness";
import { FileView, reviewablePreview, richPreview } from "./CanvasFiles";
import { ChatModelBar, ComposerStats } from "./ChatModelBar";
import { ChatModelDialog } from "./ChatModelDialog";
import { ChatPane } from "./ChatPane";
import { workPreview } from "./ChatWorkStrip";
import { CustomEndpointForm, ProviderAccessPanel } from "./ProviderAccessPanel";
import { SessionActionPanel } from "./SessionActionPanel";
import { StepContinuationMode } from "./StepContinuationMode";
import { sessionReviewOffered } from "./sessionReview";

// ---- session view -------------------------------------------------------------

function prepareChatSend(taskSlug: string, repoPath: string, caption: string, attachments: DraftAttachment[]) {
  return prepareChatAttachments(
    {
      stat: (path) => ipc.chatFileStat(path),
      copy: (paths) => copyTaskAttachments(repoPath, taskSlug, paths),
      writeBytes: (fileName, bytes) => addTaskAttachment(repoPath, taskSlug, fileName, Uint8Array.from(bytes)),
      readImage: (name) => readChatImage(repoPath, taskSlug, name),
      trailerDir: taskAttachmentDir(repoPath, taskSlug),
    },
    caption,
    attachments,
  );
}

export type SessionBare = {
  /** Where the composer renders: the rollout's one pinned box. Null for a session the box is not addressed to. */
  composerSlot: HTMLElement | null;
  /** Drawn in the composer before its prompt mark: which session the box sends to. */
  composerMark?: ReactNode;
  /** That session's step and name, for the question card's heading. */
  composerLabel?: string;
  /** Collapsed: one line saying what the agent is doing now, in place of the conversation. */
  preview: boolean;
  /** Collapsed and not working: why it stopped. `text` falls back to the last thing the agent said or did. */
  verdict?: { label: string; text?: string; needsUser?: boolean; failed?: boolean };
  onExpand: () => void;
  /** Leave the keyboard where it is when the question card appears: the list beside it is in use. */
  keepFocus?: boolean;
  /** Offer "Finish step" for a last step too: nothing around this session does. */
  finish?: boolean;
};

export function SessionView({
  id,
  cwd,
  taskSlug,
  repoPath,
  phase,
  harness,
  playbook,
  model,
  intent,
  resumeToken,
  appearance,
  messageDraft,
  onMessageDraftChange,
  onAppearanceChange,
  onBack,
  onStartFresh,
  onStartReviewHandoff,
  onOpenRelatedTask,
  onDiagramZoomOpenChange,
  onNameCommitted,
  embedded,
  bare,
  active = true,
  follow,
  onOpenSession,
  onOpenPath,
}: {
  id: string;
  cwd: string;
  taskSlug: string;
  repoPath: string;
  phase: string;
  harness: string;
  playbook?: string;
  model: string;
  // Explicit intent from a navigation (Start fresh -> spawn, Resume -> resume) bypasses the
  // lifecycle gate; undefined means "derive from the live classification" (issue #24).
  intent?: "attach" | "spawn" | "resume" | "history";
  resumeToken?: string;
  appearance: AppearancePrefs;
  messageDraft: SessionMessageDraft;
  onMessageDraftChange: (draft: SessionMessageDraft) => void;
  onAppearanceChange: (next: AppearancePrefs) => void;
  onBack: () => void;
  onStartFresh: () => void;
  onStartReviewHandoff: (source: ReviewHandoffSource) => void;
  onOpenRelatedTask: (slug: string, relatedRepoPath?: string) => void;
  onDiagramZoomOpenChange?: (open: boolean) => void;
  onNameCommitted?: (change: NameCommit) => void;
  /** A tab of the task view: the task supplies the artifact pane and the tab strip, so this view drops its own, and its Back. */
  embedded?: boolean;
  /** The task rollout: the conversation alone, with no header or navigator, flowing in the rollout's own scroll. */
  bare?: SessionBare;
  active?: boolean;
  follow?: SessionFollow;
  onOpenSession?: (session: SessionMeta, intent: "history" | "attach") => void;
  /** Where an embedded view opens a path from the conversation: `artifact:<name>` or `repo:<path>`, in the task's tabs. */
  onOpenPath?: (target: string, keep?: boolean) => void;
}) {
  // The list, the tree, the comments and the waiting-for-review marks are rows of the task's stream: nothing here polls.
  const liveArtifacts = useTaskArtifacts(repoPath, taskSlug);
  const artifactItems = liveArtifacts.items;
  const artifactTree = liveArtifacts.tree;
  const artifactNames = artifactItems.map((a) => a.name);
  const ownedPaths = useMemo(() => artifactItems.filter((item) => !item.attachment).map((item) => item.name), [artifactItems]);
  const readablePaths = useMemo(() => ownedPaths.filter((path) => findOwnedArtifactNode(artifactTree, path)), [ownedPaths, artifactTree]);
  // The main pane's tabs: the conversation is pinned first, then each opened artifact; another session starts on the conversation.
  // `repo` marks a worktree file opened from a path in the conversation: read from the worktree, its comments under `repo:<path>`.
  const fileTabs = useOpenTabs<OpenTab & { node: ArtifactTreeNode | null; repo?: boolean }>(`${id}\0${taskSlug}`);
  const selectedArtifact = fileTabs.current?.name ?? "";
  const selectedArtifactNode = fileTabs.current?.node ?? null;
  const selectedIsRepo = fileTabs.current?.repo === true;
  const selectedPreviewable = !selectedIsRepo || /\.(md|markdown)$/i.test(selectedArtifact);
  const openArtifact = (name: string, node: ArtifactTreeNode | null) => {
    fileTabs.open({ key: node?.id ?? name, name: artifactTabPath(artifactTree, node, name), node, mode: "preview" });
    setArtifactErr("");
  };
  const selectedArtifactImages = useMemo(() => treeArtifactImages(artifactTree, selectedArtifactNode), [artifactTree, selectedArtifactNode]);
  const selectedArtifactTreeId = selectedArtifactNode?.id;
  const selectedArtifactItem = artifactItems.find((item) => item.name === selectedArtifact);
  const selectedArtifactIsDirect = selectedIsRepo
    ? false
    : selectedArtifactNode
      ? isDirectOwnedArtifactNode(selectedArtifactNode)
      : Boolean(selectedArtifactItem && !selectedArtifactItem.attachment);
  const [artifactText, setArtifactText] = useState("");
  const artifactMode = fileTabs.current?.mode ?? "preview";
  const setArtifactMode = fileTabs.setMode;
  const [artifactErr, setArtifactErr] = useState("");
  const [artifactTab, setArtifactTab] = useState<ArtifactPaneTab | "info">("playbook");
  const artifactCommentCountByArtifact = useMemo(() => commentCountByArtifact(liveArtifacts.comments), [liveArtifacts.comments]);
  const [commentAnchor, setCommentAnchor] = useState<ArtifactCommentAnchor | null>(null);
  const [commentDraft, setCommentDraft] = useState("");
  const [commentBusy, setCommentBusy] = useState(false);
  const [commentSendBusy, setCommentSendBusy] = useState(false);
  const [commentSendStatus, setCommentSendStatus] = useState("");
  // A worktree file's comments target `repo:<path>`; the daemon keeps them under the task, never in the worktree.
  const commentTarget = selectedIsRepo ? `repo:${selectedArtifact}` : selectedArtifact;
  const canComment = selectedIsRepo
    ? Boolean(taskSlug) && (selectedPreviewable || reviewablePreview(selectedArtifact))
    : selectedArtifactIsDirect && !selectedArtifact.endsWith(".comments.md");
  const commentsEnabled = canComment && selectedArtifact !== "";
  // Comments need blocks to sit on: rendered markdown, or a PDF's pages. Any other rich preview (an image, a sheet) has none.
  const commentsShown = commentsEnabled && (richPreview(selectedArtifact) ? reviewablePreview(selectedArtifact) : selectedPreviewable);
  const artifactComments = useMemo(
    () => (commentsEnabled ? liveArtifacts.comments.filter((comment) => comment.artifact === commentTarget) : []),
    [commentsEnabled, liveArtifacts.comments, commentTarget],
  );
  const reviewPending = (commentsEnabled && liveArtifacts.pending.find((pending) => pending.artifact === commentTarget)) || null;
  const [artifactWidth, artifactResizerProps, artifactCollapse] = useArtifactPaneWidth(appearance, onAppearanceChange, "left");
  const termhostRef = useRef<HTMLDivElement>(null);
  const backButtonRef = useRef<HTMLButtonElement>(null);
  const chatAutoCompaction = appearance.chat_auto_compaction !== false;
  const chatAutoCompactionRef = useRef(chatAutoCompaction);
  chatAutoCompactionRef.current = chatAutoCompaction;
  const commentInputRef = useRef<HTMLTextAreaElement>(null);
  const commentsPanel = useCommentsPanel();
  // Writing a comment shows the panel whatever its saved state; putting it away then parks the composer, and the
  // autosaved draft waits in its thread.
  const commentsPanelShown = commentsPanel.open || Boolean(commentAnchor);
  const toggleCommentsPanel = () => {
    setCommentAnchor(null);
    setCommentDraft("");
    commentsPanel.setOpen(!commentsPanelShown);
  };
  const commentOpenerRef = useRef<HTMLElement | null>(null);
  const {
    drafts: artifactCommentDrafts,
    draftError: artifactCommentDraftError,
    updateDraft: persistCommentDraft,
    discardDraft: discardCommentDraft,
    getDraft: getCommentDraft,
  } = useArtifactCommentDrafts(repoPath, taskSlug);
  const selectedArtifactDrafts = commentsEnabled ? artifactCommentDrafts.filter((draft) => draft.artifact === commentTarget) : [];
  const recoverableArtifactDrafts = selectedArtifactDrafts.filter((draft) => draft.anchor_id !== commentAnchor?.anchor_id);
  const recoverableArtifactDraftAnchorIds = recoverableArtifactDrafts.map((draft) => draft.anchor_id);
  // The task, its parent and this session's display row all arrive on the daemon's streams.
  const task = useBoardTask(taskSlug ? repoPath : undefined, taskSlug) ?? null;
  const parentTask = useBoardTask(taskSlug ? repoPath : undefined, task?.parent_task ?? "") ?? null;
  const live = useSessionDisplay(taskSlug ? repoPath : undefined, taskSlug, id);
  const sessionRefs = useMemo(
    () => (live.sessions ?? []).filter((s) => !s.archived && s.ended_at == null).map((s) => ({ repo_path: repoPath, task_slug: taskSlug, id: s.id })),
    [live.sessions, repoPath, taskSlug],
  );
  const observedSessions = useSessionObservations(sessionRefs, active && live.sessionsCurrent);
  const lineageObservations = useMemo(
    () => Object.fromEntries(sessionRefs.map((r) => [r.id, observedSessions[sessionObservationKey(r.repo_path, r.task_slug, r.id)]])),
    [sessionRefs, observedSessions],
  );
  const display = useMemo<SessionDisplayContext | null>(
    () => (live.session ? { session: live.session, task_name: live.taskName, subtask_name: live.subtaskName } : null),
    [live.session, live.taskName, live.subtaskName],
  );
  const [editingName, setEditingName] = useState(false);
  const nameTrigger = useRef<HTMLButtonElement | null>(null);
  const displayScope = `${repoPath}\u0000${taskSlug}\u0000${id}`;
  const closeNameEditor = () => {
    flushSync(() => setEditingName(false));
    restoreNameFocus(nameTrigger.current);
  };
  const nameScope = `${repoPath}\u0000${taskSlug}\u0000${id}`;
  const currentNameScope = useRef(nameScope);
  currentNameScope.current = nameScope;
  const saveName = async (name: string) => {
    const value = await renameSession({ repoPath, taskSlug, sessionId: id, name });
    // A save that finishes after the view moved to another session must not close that session's editor.
    if (currentNameScope.current === nameScope) closeNameEditor();
    onNameCommitted?.({ kind: "session", repo_path: repoPath, task_slug: taskSlug, session_id: id, value });
  };

  useEffect(() => {
    setEditingName(false);
  }, [repoPath, taskSlug, id]);
  const [executionView, setExecutionView] = useState<TaskExecutionReply | null>(null);
  const [executionError, setExecutionError] = useState("");
  const executionAvailable = !executionError && executionControlsAvailable(executionView);
  const [completionBusy, setCompletionBusy] = useState(false);
  const [invalidatedReview, setInvalidatedReview] = useState("");
  const execution = Object.values(executionView?.state.executions ?? {}).find((record) => record.owner_session_id === id || record.previous_session_ids.includes(id));
  const executionStep = executionView?.definition.step.find((step) => step.key === execution?.candidate.step_key);
  const review =
    execution?.owner_session_id === id && execution.lifecycle === "running" && !execution.receipt_id && !executionView?.state.history_only ? execution.ready : undefined;
  const reviewKey = review ? JSON.stringify([repoPath, taskSlug, id, execution?.id, review.revision]) : "";
  const reviewCurrent = Boolean(review && reviewKey !== invalidatedReview);
  const finishingStep = Boolean(execution?.owner_session_id === id && execution.lifecycle === "finishing" && execution.receipt_id);
  const [approvalBusy, setApprovalBusy] = useState(false);
  const [approvalStatus, setApprovalStatus] = useState("");
  const hasTask = Boolean(taskSlug);
  const sidePane = hasTask && !embedded;
  const observation = useSessionObservation(intent === "history" ? "" : repoPath, taskSlug, id);
  const [terminalConnection, setTerminalConnection] = useState<SessionTerminalConnectionState>("opening");
  const [messageComposing, setMessageComposing] = useState(false);
  const [messageSending, setMessageSending] = useState(false);
  const [messageInterrupting, setMessageInterrupting] = useState(false);
  const [messageError, setMessageError] = useState("");
  const [chat, setChat] = useState<ChatTranscriptState>(emptyTranscript);
  const [historyError, setHistoryError] = useState("");
  const [modelDialog, setModelDialog] = useState<{ tab: ProvidersDialogTab; preselect: string; setup?: boolean } | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);
  const providerAccess = useProviderAccess(isVinculumHarness(harness));
  const [modelRoles, setModelRoles] = useState<ModelRolesMap>({});
  const [hosted, setHosted] = useState<HostedCatalogView | null>(null);
  const [hostedLoaded, setHostedLoaded] = useState(false);
  const [grokReady, setGrokReady] = useState(false);
  const vinculumStartRef = useRef<string | null>(null);
  const setupOpenedRef = useRef(false);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const archivePending = useRef(false);
  const [dropping, setDropping] = useState(false);
  const attachmentSeq = useRef(0);
  const chatRef = useRef(chat);
  chatRef.current = chat;
  const queueCue = useRef<QueueAbortCue>({ ended: false, withdrawn: false, settled: false });
  const sessionEnded = live.session?.ended_at != null || observation?.lifecycle.state === "exited" || observation?.lifecycle.state === "live_exited";
  queueCue.current.ended = sessionEnded;
  useEffect(() => {
    if (!sessionEnded) return;
    setChat((current) => {
      const next = withoutQueued(current);
      if (next === current) return current;
      chatRef.current = next;
      return next;
    });
  }, [sessionEnded]);

  const handleTerminalConnectionState = useCallback((state: SessionTerminalConnectionState) => setTerminalConnection(state), []);
  const messageDraftRef = useRef(messageDraft);
  messageDraftRef.current = messageDraft;
  const updateMessageDraft = (draft: SessionMessageDraft) => {
    messageDraftRef.current = draft;
    onMessageDraftChange(draft);
  };

  const nextAttachmentId = () => {
    attachmentSeq.current += 1;
    return `att-${attachmentSeq.current}`;
  };

  const stageIncoming = (accepted: DraftAttachment[]) => {
    if (accepted.length === 0) return;
    const current = messageDraftRef.current;
    updateMessageDraft({ ...current, attachments: [...current.attachments, ...accepted] });
  };

  const stagePaths = async (paths: string[]) => {
    const incomingPaths = paths.filter((path) => path.length > 0 && !isHttpUrl(path));
    if (incomingPaths.length === 0) return;
    const current = messageDraftRef.current.attachments;
    const accepted: DraftAttachment[] = [];
    const stagedForCaps = [...current];
    for (const path of incomingPaths) {
      try {
        const stat = await ipc.chatFileStat(path);
        const kind = classifyAttachment({ name: stat.name });
        const verdict = canStage(stagedForCaps, [{ name: stat.name, mimeType: kind === "image" ? "image/png" : "application/octet-stream", bytes: stat.bytes }])[0];
        if (!verdict || verdict.ok === false) {
          toast.error(verdict && verdict.ok === false ? verdict.reason : `${stat.name} — could not attach`);
          continue;
        }
        const item: DraftAttachment = {
          id: nextAttachmentId(),
          kind,
          name: stat.name,
          mimeType: kind === "image" ? "image/png" : "application/octet-stream",
          bytes: stat.bytes,
          sourcePath: path,
        };
        accepted.push(item);
        stagedForCaps.push(item);
      } catch (error) {
        toast.error(String(error));
      }
    }
    stageIncoming(accepted);
  };

  const stageBlobs = (files: File[]) => {
    const current = messageDraftRef.current.attachments;
    const accepted: DraftAttachment[] = [];
    const stagedForCaps = [...current];
    for (const file of files) {
      if (isHttpUrl(file.name)) continue;
      const kind = classifyAttachment({ mimeType: file.type, name: file.name });
      const mimeType = file.type || (kind === "image" ? "image/png" : "application/octet-stream");
      const verdict = canStage(stagedForCaps, [{ name: file.name, mimeType, bytes: file.size }])[0];
      if (!verdict || verdict.ok === false) {
        toast.error(verdict && verdict.ok === false ? verdict.reason : `${file.name} — could not attach`);
        continue;
      }
      const item: DraftAttachment = {
        id: nextAttachmentId(),
        kind,
        name: file.name,
        mimeType,
        bytes: file.size,
        previewUrl: URL.createObjectURL(file),
      };
      accepted.push(item);
      stagedForCaps.push(item);
    }
    stageIncoming(accepted);
  };

  // A session shown as one line has no box to drop on, and several can be on one page: the file would go to each of them.
  const takesFiles = !bare || !!bare.composerSlot;
  useEffect(() => {
    if (!takesFiles) return;
    const un = ipc.getCurrentWebview().onDragDropEvent((event) => {
      if (event.payload.type === "enter" || event.payload.type === "over") {
        setDropping(true);
        return;
      }
      if (event.payload.type === "leave") {
        setDropping(false);
        return;
      }
      const { paths } = event.payload;
      setDropping(false);
      if (paths.length === 0) toast.error(DROP_WITHOUT_FILE);
      else void stagePaths(paths);
    });
    return () => {
      un.then((f) => f());
    };
  }, [taskSlug, takesFiles]);

  // ---- session durability & resume gate (issue #24) ----
  // An explicit navigation intent (Start fresh -> spawn, Resume -> resume) skips the gate and
  // mounts the terminal directly; leftover non-Vinculum rows still classify so the refuse panel
  // can render instead of a permanent spinner. Otherwise we classify once and decide whether
  // to mount a live terminal or a read-only action panel (never a silent phase re-run).
  const leftover = !isAllowedLaunchHarness(harness);
  const explicitIntent = intent === "spawn" || intent === "resume";
  const [lifecycle, setLifecycle] = useState<LifecycleState | null>(null);
  const effectiveLifecycle = observation?.lifecycle ?? lifecycle;
  const effectiveLifecycleState = effectiveLifecycle?.state;
  const [artifactReady, setArtifactReady] = useState(false);
  const [reclassifyTick, setReclassifyTick] = useState(0);
  // View history: mount a read-only replay of the session's activity sidecar instead of a
  // live terminal. navHistory (intent) replaces the panel (archived rows); showHistory (panel
  // button) shows the replay BELOW the action panel (issue #24 P7).
  const [showHistory, setShowHistory] = useState(false);

  useEffect(() => {
    // Fix (session switch): reset synchronously before the async classification lands, so a
    // session->session switch (same component instance) never briefly renders the previous
    // session's lifecycle/resume/artifact state during the await gap.
    setLifecycle(null);
    if ((explicitIntent && !leftover) || intent === "history") return;
    let alive = true;
    observationNow(repoPath, taskSlug, id)
      .then((obs) => {
        if (!alive) return;
        setLifecycle(obs.lifecycle);
      })
      .catch(() => {
        if (alive) {
          setLifecycle({ state: "orphaned" });
        }
      });
    return () => {
      alive = false;
    };
  }, [explicitIntent, leftover, id, taskSlug, repoPath, reclassifyTick, intent]);

  useEffect(() => {
    setArtifactReady(false);
    if (effectiveLifecycleState !== "orphaned" && effectiveLifecycleState !== "interrupted") return;
    let alive = true;
    // Refresh preserved-work copy when polling enters recovery, not just on navigation.
    sessionArtifactReady(repoPath, id, taskSlug || "")
      .then((ready) => {
        if (alive) setArtifactReady(!!ready);
      })
      .catch(() => {
        if (alive) setArtifactReady(false);
      });
    return () => {
      alive = false;
    };
  }, [effectiveLifecycleState, id, taskSlug, reclassifyTick, repoPath]);

  useEffect(() => {
    setTerminalConnection("opening");
    setMessageComposing(false);
    setMessageSending(false);
    setMessageError("");
    setChat(emptyTranscript());
    setModelDialog(null);
    setModelError(null);
    setModelRoles({});
    vinculumStartRef.current = null;
    setupOpenedRef.current = false;
  }, [id, taskSlug, repoPath, intent]);

  // The execution row is pushed by the daemon; an approval's refusal is shown until the next row lands.
  const executionFeed = useTaskExecution(repoPath, taskSlug);
  useEffect(() => {
    if (executionFeed.reply) setExecutionView(executionFeed.reply);
    setExecutionError(executionFeed.error);
  }, [executionFeed, taskSlug, repoPath, id]);

  const handleArchive = async () => {
    if (archivePending.current) return;
    archivePending.current = true;
    try {
      // archive_session kills+reaps a live pty before archiving, so a live session
      // must state that consequence first (DESIGN.md: consequences before confirmation).
      const live = effectiveLifecycle?.state === "live";
      const label = harnessDisplayName(harness) + (model ? ` · ${model}` : "");
      const ok = await confirmDanger(
        "Archive session",
        live
          ? `Session ${id} (${label}) still has a running process. Archiving stops that process, then moves the session out of the active list. Scrollback is kept.`
          : `Session ${id} (${label}) will move out of the active list. Its scrollback and artifacts are kept.`,
        live ? "Stop and archive" : "Archive session",
      );
      if (!ok) return;
      setArchiveBusy(true);
      await archiveSession(repoPath, taskSlug, id);
      toast("Session archived", "success");
      onBack();
    } catch (error) {
      toast(String(error), "error");
    } finally {
      archivePending.current = false;
      setArchiveBusy(false);
    }
  };
  // Manual resume-token entry. launch harnesses (claude/grok) already carry a minted token, so in
  // practice this modal only surfaces for vinculum (id_source = "manual"). ponytail: vinculum auto-resume

  useEffect(() => {
    setArtifactTab("playbook");
  }, [id, taskSlug]);

  useEffect(() => {
    if (hasTask) return;
    setArtifactErr("");
  }, [hasTask]);

  // A PDF, office file or image previews in FileView, read as bytes; everything else is text.
  const richRef = useMemo(
    () =>
      selectedArtifact && richPreview(selectedArtifact)
        ? taskFileRef(taskSlug, selectedArtifact, { repo: selectedIsRepo, direct: selectedArtifactIsDirect, nodeId: selectedArtifactTreeId || undefined })
        : undefined,
    [taskSlug, selectedArtifact, selectedIsRepo, selectedArtifactIsDirect, selectedArtifactTreeId],
  );

  useEffect(() => {
    let alive = true;
    setArtifactText("");
    setCommentAnchor(null);
    setCommentDraft("");
    setCommentSendStatus("");
    if (!hasTask || !selectedArtifact || richPreview(selectedArtifact) || (!selectedIsRepo && !selectedArtifactIsDirect && !selectedArtifactTreeId)) {
      return () => {
        alive = false;
      };
    }
    setArtifactErr("");
    const read = (() => {
      if (selectedIsRepo) return readWorktreeText(repoPath, taskSlug, selectedArtifact);
      if (selectedArtifactIsDirect) return readArtifactText(repoPath, taskSlug, selectedArtifact);
      if (selectedArtifactTreeId) return readNodeText(repoPath, taskSlug, selectedArtifactTreeId);
      return Promise.reject(new Error("Selected artifact has no tree identity"));
    })();
    read
      .then((text) => {
        if (alive) setArtifactText(text);
      })
      .catch((error) => {
        if (alive) setArtifactErr(String(error));
      });
    return () => {
      alive = false;
    };
  }, [hasTask, repoPath, taskSlug, selectedArtifact, selectedArtifactTreeId, selectedArtifactIsDirect, selectedIsRepo]);

  // Paths the agent writes in the conversation open as tabs when they name an artifact or a worktree file.
  // ponytail: the worktree list is read once per task, so a file the agent creates later links after the view reopens.
  const [repoFiles, setRepoFiles] = useState<Set<string>>(() => new Set());
  useEffect(() => {
    let alive = true;
    if (!hasTask) return;
    listWorktreeFilesForRepo(repoPath, taskSlug).then(
      (list) => alive && setRepoFiles(new Set(list.paths)),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [hasTask, repoPath, taskSlug]);
  // `open` is a fresh closure each render over stable setters; a ref keeps the links (and the rendered markdown) stable.
  const openTab = useRef(fileTabs.open);
  openTab.current = fileTabs.open;
  const onOpenPathRef = useRef(onOpenPath);
  onOpenPathRef.current = onOpenPath;
  const artifactNamesKey = artifactNames.join("\0");
  const pathLinks = useMemo<PathLinks>(() => {
    const names = new Set(artifactNamesKey.split("\0").filter(Boolean));
    const prefix = cwd.endsWith("/") ? cwd : `${cwd}/`;
    return {
      resolve: (raw) => {
        const path = raw
          .trim()
          .replace(/:\d+(?::\d+)?$/, "")
          .replace(/^\.\//, "");
        const relative = path.startsWith(prefix) ? path.slice(prefix.length) : path;
        const artifact = relative.match(/(?:^|\/)artifacts\/([^/]+)$/)?.[1] ?? relative;
        if (names.has(artifact)) return `artifact:${artifact}`;
        if (repoFiles.has(relative)) return `repo:${relative}`;
        return null;
      },
      open: (target, keep) => {
        if (onOpenPathRef.current) return onOpenPathRef.current(target, keep);
        const [kind, ...rest] = target.split(":");
        const name = rest.join(":");
        if (kind === "artifact") {
          openTab.current({ key: name, name, node: null, mode: "preview" }, keep);
        } else {
          openTab.current({ key: target, name, node: null, repo: true, mode: "preview" }, keep);
        }
        setArtifactErr("");
      },
    };
  }, [artifactNamesKey, repoFiles, cwd]);

  const trimmedCommentDraft = commentDraft.trim();
  const canSaveArtifactComment = Boolean(commentAnchor && selectedArtifact && trimmedCommentDraft && !commentBusy);

  const handleCommentDraftChange = (body: string) => {
    setCommentDraft(body);
    if (commentAnchor && selectedArtifact) persistCommentDraft(commentTarget, commentAnchor, body);
  };

  const latestReviewFindings = artifactItems
    // A just-copied attachment always carries the newest mtime, so an attachment named
    // 03-review-findings.md would otherwise win this modified_at_ms-descending sort.
    .filter((item) => !item.attachment && (item.playbook_step === "review-findings" || /^03-review-findings(?:-\d+)?\.md$/.test(item.name)))
    .sort((a, b) => (b.modified_at_ms ?? 0) - (a.modified_at_ms ?? 0))[0];
  // Info lists the playbook execution, so it is only a tab while the session has one.
  const infoAvailable = Boolean(execution && executionView);
  const showInfo = artifactTab === "info" && infoAvailable;
  const listTab: ArtifactPaneTab = artifactTab === "info" ? "playbook" : artifactTab;
  const displayedArtifactItems = artifactPaneItems(artifactItems, listTab);
  const contextualArtifactTree = artifactPaneTreeNodes(
    artifactTree.filter((node) => node.source !== "owned"),
    listTab,
  );
  const reviewFindingsComments = useMemo(
    () => (hasTask && latestReviewFindings ? liveArtifacts.comments.filter((comment) => comment.artifact === latestReviewFindings.name) : []),
    [hasTask, latestReviewFindings?.name, liveArtifacts.comments],
  );

  const effectivePlaybook = executionView?.definition.key ?? playbook ?? task?.playbook ?? "";
  const commentsNewerThanFindings = Boolean(
    latestReviewFindings?.modified_at_ms && reviewFindingsComments.some((comment) => comment.created_at_ms > (latestReviewFindings.modified_at_ms ?? 0)),
  );

  const captureCommentArea = useCallback((png: Uint8Array) => saveCommentAreaImage(repoPath, taskSlug, png), [repoPath, taskSlug]);
  const saveCommentAt = useCallback(
    (anchor: ArtifactCommentAnchor, body: string) =>
      addComment({
        repoPath,
        taskSlug,
        artifact: commentTarget,
        anchorId: anchor.anchor_id,
        anchorKind: anchor.anchor_kind,
        anchorLabel: anchor.anchor_label,
        anchorExcerpt: anchor.anchor_excerpt,
        lineStart: anchor.line_start,
        lineEnd: anchor.line_end,
        body,
      }),
    [repoPath, taskSlug, commentTarget],
  );
  // With the comments panel hidden, a comment on selected text is typed where the selection is and the panel stays away.
  const saveQuickComment = useCallback(
    (anchor: ArtifactCommentAnchor, body: string) =>
      saveCommentAt(anchor, body).catch((e) => {
        setArtifactErr(String(e));
        throw e;
      }),
    [saveCommentAt],
  );

  const saveArtifactComment = () => {
    if (!canSaveArtifactComment || !commentAnchor || !selectedArtifact) return;
    setCommentBusy(true);
    // As on the task page: the composer closes at once, and the autosaved draft holds the text until the comment lands.
    setCommentAnchor(null);
    setCommentDraft("");
    saveCommentAt(commentAnchor, trimmedCommentDraft)
      .then(() => {
        void discardCommentDraft(commentTarget, commentAnchor.anchor_id).catch(() => {});
        setCommentSendStatus("");
      })
      .catch((e) => {
        setArtifactErr(String(e));
      })
      .finally(() => {
        setCommentBusy(false);
      });
  };

  const handleCommentKeyDown = (ev: KeyboardEvent<HTMLTextAreaElement>) => {
    // Escape hands focus back to the block that opened the composer; the draft
    // stays (autosaved) so nothing is lost.
    if (ev.key === "Escape") {
      ev.preventDefault();
      focusCommentOpener(commentOpenerRef.current);
    }
  };

  const openArtifactComment = useCallback(
    (anchor: ArtifactCommentAnchor) => {
      // Remember the block that opened the composer so Escape can return focus
      // there (keyboard comment path).
      commentOpenerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const storedDraft = getCommentDraft(commentTarget, anchor.anchor_id);
      flushSync(() => {
        setCommentAnchor(anchor);
        setCommentDraft(storedDraft?.body ?? "");
      });
      commentInputRef.current?.focus();
    },
    [getCommentDraft, commentTarget],
  );

  const discardOpenCommentDraft = () => {
    if (commentAnchor && selectedArtifact) {
      void discardCommentDraft(commentTarget, commentAnchor.anchor_id).catch(() => {});
    }
    setCommentAnchor(null);
    setCommentDraft("");
  };

  const appendPreparedAction = (text: string, provenance: SessionMessageActionProvenance) => {
    const current = messageDraftRef.current;
    updateMessageDraft({
      ...current,
      body: appendGeneratedText(current.body, text),
      pendingActions: [...current.pendingActions, provenance],
    });
    setMessageError("");
  };

  // In the rollout the task owns the open file, so its one composer takes every comment not yet sent (sending clears them).
  const commentSendTargets = bare ? Object.keys(artifactCommentCountByArtifact) : artifactComments.length > 0 ? [commentTarget] : [];
  const addCommentsToDraft = () => {
    const targets = commentSendTargets;
    if (targets.length === 0 || messageSending) return Promise.resolve(false);
    setCommentSendBusy(true);
    setCommentSendStatus("");
    return prepareCommentsPrompt(repoPath, taskSlug, targets)
      .then((prepared) => {
        appendPreparedAction(prepared.text, prepared.provenance);
        setCommentSendStatus(targets.length === 1 ? "Added review comments to draft." : `Added ${targets.length} review files to draft.`);
        return true;
      })
      .catch((error) => {
        // The rollout shows no artifact pane, so its failure goes where the composer's do.
        if (bare) setMessageError(String(error));
        else setArtifactErr(String(error));
        return false;
      })
      .finally(() => setCommentSendBusy(false));
  };

  const clearPendingReview = () => {
    if (!selectedArtifact) return;
    clearReviewPending(repoPath, taskSlug, commentTarget).catch((error) => setArtifactErr(String(error)));
  };

  const canSendCommentsToSession = commentSendTargets.length > 0;
  const commentSendBadge = commentSendTargets.reduce((count, artifact) => count + (artifactCommentCountByArtifact[artifact] ?? 0), 0);
  const commentSendLabel = `Send ${commentSendBadge} ${commentSendBadge === 1 ? "comment" : "comments"}`;
  // Comments sent and then written again are a new batch: the pill offers them, not "Comments added".
  // biome-ignore lint/correctness/useExhaustiveDependencies: the count is the trigger
  useEffect(() => setCommentSendStatus(""), [commentSendBadge]);
  const commentSendTitle = commentSendStatus || "Add human comments to the message draft";

  const addApprovalPrompt = () => {
    if (!latestReviewFindings || messageSending) return;
    setApprovalBusy(true);
    setApprovalStatus("");
    prepareReviewApproval(repoPath, taskSlug, latestReviewFindings.name)
      .then((prepared) => {
        appendPreparedAction(prepared.text, prepared.provenance);
        setApprovalStatus("Added approval prompt to draft.");
      })
      .catch((error) => setArtifactErr(String(error)))
      .finally(() => setApprovalBusy(false));
  };

  // A prompt's attached images live in this task's attachment directory: the pane reads them back by the
  // name the model was given, so a row shows them long after the send. The scope names the task, so a
  // cached read from one task is never served to another.
  const readPromptImages = useMemo(() => ({ scope: `task:${repoPath}/${taskSlug}`, read: (name: string) => readChatImage(repoPath, taskSlug, name) }), [repoPath, taskSlug]);

  const sendCurrentMessage = async (text?: string) => {
    const caption = (text ?? messageDraftRef.current.body).trim();
    const attachments = messageDraftRef.current.attachments ?? [];
    if (finishingStep || messageSending || (caption.length === 0 && attachments.length === 0)) return;
    if (caption.startsWith("/") && attachments.length > 0) {
      toast.error("Remove attachments or clear the slash command");
      return;
    }
    const transport = observation?.transport;
    if (transport !== "rpc" && transport !== "pty") {
      setMessageError("The session is still connecting.");
      return;
    }
    const actions = [...messageDraftRef.current.pendingActions];
    setMessageSending(true);
    setMessageError("");
    try {
      if (transport === "rpc") {
        const slash = parseSlash(caption);
        if (slash?.name.toLowerCase() === "compact") {
          await compactSession(repoPath, id, slash.args || undefined);
          const next = appendOptimisticUser(chatRef.current, caption, "slash", { name: "compact", args: slash.args || undefined });
          chatRef.current = next;
          setChat(next);
          // Compact does not deliver the review, so its provenance stays for the next real send.
          updateMessageDraft({ body: "", pendingActions: messageDraftRef.current.pendingActions, attachments: [] });
          return;
        }
        const prepared = attachments.length > 0 ? await prepareChatSend(taskSlug, repoPath, caption, attachments) : null;
        const admitted = await promptSession(repoPath, id, prepared?.message ?? caption, prepared?.images, chatRef.current.sessionMeta.model);
        if (reviewKey) setInvalidatedReview(reviewKey);
        // The row keeps the images the model was given, by the name they were copied under: the pane
        // reads them back from the same directory, so they stay visible after the turn ends.
        const row = prepared ? draftToRowAttachments(prepared.copied) : [];
        // Waiting or delivered is the daemon's answer, not a guess: a waiting input is a panel line and no thread row,
        // and a delivered one is a message even if a turn looked open when it left. The line carries the prepared
        // message — file trailer and all — like every other surface, so its text never corrects itself later.
        const next =
          admitted?.status === "queued" && admitted.submissionId !== ""
            ? queueOptimisticLine(chatRef.current, queuedLineOf(admitted, prepared?.message ?? caption, prepared?.images ?? []), { invokesModel: true })
            : appendOptimisticUser(chatRef.current, caption, "prompt", undefined, row.length > 0 ? row : undefined);
        chatRef.current = next;
        setChat(next);
        updateMessageDraft({ body: "", pendingActions: [], attachments: [] });
      }
      if (actions.length > 0) {
        try {
          await finalizeMessageActions(repoPath, id, taskSlug, actions);
        } catch (error) {
          setMessageError(`Delivered to session, but Alinery could not finalize message metadata: ${String(error)}`);
        }
      }
    } catch (error) {
      toast.error(String(error));
      setMessageError(String(error));
    } finally {
      setMessageSending(false);
    }
  };

  /** The question card's reply: its own message, so a draft in the composer and its attachments stay where they are. */
  const answersSending = useRef(false);
  const sendAnswers = async (text: string) => {
    if (finishingStep || messageSending || answersSending.current) return;
    answersSending.current = true; // state lags a fast second click
    setMessageSending(true);
    setMessageError("");
    try {
      const admitted = await promptSession(repoPath, id, text, undefined, chatRef.current.sessionMeta.model);
      if (reviewKey) setInvalidatedReview(reviewKey);
      const next =
        admitted?.status === "queued" && admitted.submissionId !== ""
          ? queueOptimisticLine(chatRef.current, queuedLineOf(admitted, text, []), { invokesModel: true })
          : appendOptimisticUser(chatRef.current, text, "prompt");
      chatRef.current = next;
      setChat(next);
    } catch (error) {
      toast.error(String(error));
      setMessageError(String(error));
    } finally {
      answersSending.current = false;
      setMessageSending(false);
    }
  };

  /** End the running turn for a Send now. Returns the queued lines the abort withdrew. */
  const abortWithdrawingQueue = async (): Promise<QueuedPanelLine[]> => {
    // Abort can withdraw the queue inside the coalesce window, so no frame will say it is empty. Drop the lines here.
    // The cue is this abort's own: it is raised here and settled when the call answers, resolved or rejected.
    // Captured before the cue is raised: a fold while the abort is in flight empties the panel, and that is the list
    // a rejected abort must put back.
    const held = chatRef.current.queued;
    queueCue.current.withdrawn = true;
    queueCue.current.settled = false;
    try {
      await abortSession(repoPath, id);
    } catch (cause) {
      // The daemon refused the abort and withdrew nothing: the lines it still holds are put back before the error.
      setChat((current) => {
        const next = restoreAfterRejectedAbort(queueCue.current, current, held);
        chatRef.current = next;
        return next;
      });
      throw cause;
    } finally {
      queueCue.current.settled = true;
    }
    return held;
  };

  /** A queued line's Send now: end the running turn and deliver that line first. The abort withdraws the whole queue, so the other lines are sent again behind it, in their order. */
  const sendQueuedNow = async (submissionId: string) => {
    const line = chatRef.current.queued.find((item) => item.id === submissionId);
    if (!line || finishingStep || messageSending) return;
    setMessageSending(true);
    setMessageError("");
    try {
      const held = await abortWithdrawingQueue();
      chatRef.current = withoutQueued(chatRef.current);
      for (const item of [line, ...held.filter((other) => other.id !== line.id)]) {
        const admitted = await promptSession(repoPath, id, item.text, undefined, chatRef.current.sessionMeta.model);
        const next =
          admitted?.status === "queued" && admitted.submissionId !== ""
            ? queueOptimisticLine(chatRef.current, queuedLineOf(admitted, item.text, []), { invokesModel: true })
            : appendOptimisticUser(chatRef.current, item.text, "prompt");
        chatRef.current = next;
        setChat(next);
      }
      if (reviewKey) setInvalidatedReview(reviewKey);
    } catch (error) {
      toast.error(String(error));
      setMessageError(String(error));
    } finally {
      setMessageSending(false);
    }
  };

  const sendNow = async () => {
    const caption = messageDraftRef.current.body.trim();
    const attachments = messageDraftRef.current.attachments ?? [];
    if (finishingStep || messageSending || (caption.length === 0 && attachments.length === 0)) return;
    if (caption.startsWith("/") && attachments.length > 0) {
      toast.error("Remove attachments or clear the slash command");
      return;
    }
    if (observation?.transport !== "rpc") {
      setMessageError("The session is still connecting.");
      return;
    }
    setMessageSending(true);
    setMessageError("");
    try {
      const slash = parseSlash(caption);
      if (slash?.name.toLowerCase() === "compact") {
        await compactSession(repoPath, id, slash.args || undefined);
        // Same slash row as Send. Paint it only after admission: a throw must not show a command that did not run.
        const next = appendOptimisticUser(chatRef.current, caption, "slash", { name: "compact", args: slash.args || undefined });
        chatRef.current = next;
        setChat(next);
        // Compact does not deliver the review, so its provenance stays for the next real send.
        updateMessageDraft({ body: "", pendingActions: messageDraftRef.current.pendingActions, attachments: [] });
        return;
      }
      const prepared = attachments.length > 0 ? await prepareChatSend(taskSlug, repoPath, caption, attachments) : null;
      await abortWithdrawingQueue();
      const admitted = await promptSession(repoPath, id, prepared?.message ?? caption, prepared?.images, chatRef.current.sessionMeta.model);
      if (reviewKey) setInvalidatedReview(reviewKey);
      const rowAttachments = prepared ? draftToRowAttachments(prepared.copied) : [];
      updateMessageDraft({ body: "", pendingActions: [], attachments: [] });
      const base = withoutQueued(chatRef.current);
      const next =
        admitted?.status === "queued" && admitted.submissionId !== ""
          ? queueOptimisticLine(base, queuedLineOf(admitted, prepared?.message ?? caption, prepared?.images ?? []), { invokesModel: true })
          : appendOptimisticUser(base, caption, "prompt", undefined, rowAttachments.length > 0 ? rowAttachments : undefined);
      chatRef.current = next;
      setChat(next);
    } catch (error) {
      toast.error(String(error));
      setMessageError(String(error));
    } finally {
      setMessageSending(false);
    }
  };

  const contextActions: ContextAction[] = [
    // The rollout sends them from a button inside its composer.
    ...(canSendCommentsToSession && !bare
      ? [
          {
            key: "add-comments",
            label: commentSendStatus ? "Comments added" : "Add comments",
            title: commentSendTitle,
            disabled: messageSending,
            busy: commentSendBusy,
            tone: commentSendStatus ? ("ok" as const) : ("normal" as const),
            badge: commentSendBadge,
            onClick: () => void addCommentsToDraft(),
          },
        ]
      : []),

    ...(effectivePlaybook === "review" && latestReviewFindings
      ? [
          {
            key: "add-approve-pr",
            label: approvalStatus ? "Approval prompt added" : "Add approval prompt",
            title: approvalStatus || "Add an editable request for the harness to submit the GitHub approval/comment",
            disabled: messageSending,
            busy: approvalBusy,
            tone: approvalStatus ? ("ok" as const) : ("normal" as const),
            onClick: addApprovalPrompt,
          },
          {
            key: "send-findings",
            label: commentsNewerThanFindings ? "Send findings — pending comments" : "Send findings to task",
            title: commentsNewerThanFindings
              ? "Active comments were added after the findings artifact and may not be included in this handoff"
              : "Choose an existing task to receive these review findings",
            icon: commentsNewerThanFindings ? ("warning" as const) : undefined,
            tone: "normal" as const,
            onClick: () =>
              onStartReviewHandoff({
                source_repo_path: repoPath,
                source_slug: taskSlug,
                source_session: id,
                source_artifact: latestReviewFindings.name,
              }),
          },
        ]
      : []),
  ];

  // Pick the terminal intent from the classification (or the explicit navigation intent); a
  // null intent + non-null lifecycle means an orphaned/interrupted/exited row -> action panel.
  // explicitIntent is true only for spawn|resume (see above), so no non-null assert needed.
  const termIntent: "attach" | "spawn" | "resume" | null =
    leftover || intent === "history"
      ? null
      : explicitIntent
        ? intent === "spawn" || intent === "resume"
          ? intent
          : null
        : effectiveLifecycle === null
          ? null
          : effectiveLifecycle.state === "live" || effectiveLifecycle.state === "live_exited"
            ? "attach"
            : effectiveLifecycle.state === "never_started" && !hasTask
              ? "spawn"
              : null;
  const navHistory = intent === "history";
  const showPanel = leftover ? !navHistory && effectiveLifecycle !== null : !explicitIntent && effectiveLifecycle !== null && termIntent === null;
  const composerEligible = shouldShowChatComposer({
    hasWritableTerminal: Boolean(termIntent),
    history: navHistory,
    actionPanel: showPanel,
    utilityTerminal: !hasTask,
    harness,
  });
  const vinculum = isVinculumHarness(harness);
  const liveRpc = observation?.transport === "rpc";
  // Exited RPC sessions still support replay, but their processes cannot accept commands.
  const rpcProcessLive = liveRpc && observation?.lifecycle.state === "live" && observation.state?.process.state === "alive";
  const livePty = observation?.transport === "pty";
  const vinculumCoding = vinculum && !leftover && !navHistory && !showPanel;
  const showChat = vinculumCoding && Boolean(termIntent) && !livePty;
  const showPtyTerminal = Boolean(termIntent) && !showChat;
  const showChatComposer = showChat && composerEligible;
  useEffect(() => {
    if (!showChat || termIntent !== "spawn" || observation?.transport) return;
    if (vinculumStartRef.current === id) return;
    vinculumStartRef.current = id;
    void startSession(repoPath, taskSlug, id).catch((error) => {
      setTerminalConnection("failed");
      toast(String(error), "error");
    });
  }, [showChat, termIntent, observation?.transport, id, taskSlug, repoPath, cwd, resumeToken]);

  // Older sessions have a paged journal instead of a Pi database.
  const loadVinculumPage = useCallback(
    async (position: "initial" | "older", end?: number, signal?: AbortSignal) => {
      const buffer = await readSessionVinculum(repoPath, { id, taskSlug: taskSlug || null, end: end ?? null });
      const page = decodeVinculumPage(buffer);
      if (!signal?.aborted) setChat((current) => applyFilePage(current, page, position));
      return page;
    },
    [id, taskSlug, repoPath],
  );

  const olderBusy = useRef(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const previewOnly = bare?.preview === true;
  const loadOlder = useCallback(() => {
    const from = chatRef.current.fileStart;
    // A collapsed rollout row shows one line: it has no use for the pages before it.
    if (previewOnly || olderBusy.current || from == null || from === 0) return;
    olderBusy.current = true;
    setLoadingOlder(true);
    void loadVinculumPage("older", from)
      .catch(() => undefined)
      .finally(() => {
        olderBusy.current = false;
        setLoadingOlder(false);
      });
  }, [loadVinculumPage, previewOnly]);

  const readingHistory = navHistory || (showPanel && showHistory);
  useEffect(() => {
    if (!vinculum || (!showChat && !readingHistory)) return;
    setHistoryError("");
    return watchSessionTranscript(
      repoPath,
      { taskSlug, id },
      (reply) => {
        // The fold consumes the withdrawal cue: it covers the frames in flight at the abort and the first one after it settles.
        const cue = consumeQueueCue(queueCue.current);
        setChat((current) => {
          const next = applyVinculumTranscript(reply, current, cue);
          chatRef.current = next;
          return next;
        });
        setTerminalConnection("open");
      },
      undefined,
      readingHistory
        ? {
            onMissing: async (signal) => {
              try {
                await loadVinculumPage("initial", undefined, signal);
              } catch (error) {
                if (!signal.aborted) setHistoryError(String(error));
              }
            },
            onError: (error) => setHistoryError(error.message),
          }
        : undefined,
    );
  }, [vinculum, showChat, readingHistory, repoPath, taskSlug, id, loadVinculumPage]);
  useEffect(() => {
    let cancelled = false;
    void ipc
      .hostedCatalog()
      .then((view) => {
        if (!cancelled) setHosted(view);
      })
      .catch(() => {
        if (!cancelled) setHosted(null);
      })
      .finally(() => {
        if (!cancelled) setHostedLoaded(true);
      });
    void ipc.grokKeyReady().then(
      (ready) => {
        if (!cancelled) setGrokReady(ready);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    // `busy` keeps the dialog off a running agent; the effect re-runs when the turn closes and offers setup then.
    if (!hostedLoaded) return;
    const offer = shouldOfferProviderSetup({
      connected: rpcProcessLive,
      suppressed: setupOpenedRef.current || modelDialog !== null,
      busy: isTurnActive({
        pendingTurn: chat.pendingTurn,
        observation,
      }),
      providers: providerAccess.loginProviders,
      models: providerAccess.models,
      currentModel: chat.sessionMeta.model,
      hostedReady: hosted?.ready === true,
    });
    if (!offer) return;
    setupOpenedRef.current = true;
    setModelError(null);
    setModelDialog({ tab: "accounts", preselect: "", setup: true });
  }, [rpcProcessLive, chat.sessionMeta.model, chat.pendingTurn, observation, modelDialog, hosted, hostedLoaded, providerAccess.loginProviders, providerAccess.models]);
  const observedState = observation?.state;
  const messageReadiness = {
    connection: terminalConnection,
    lifecycle: effectiveLifecycle ?? { state: "orphaned" as const },
    process: observedState?.process ?? null,
    agent: observedState?.agent ?? null,
    messageAdapter: observedState?.message_adapter ?? ("unsupported" as const),
    body: messageDraft.body,
    composing: messageComposing,
    sending: messageSending,
    interrupting: messageInterrupting,
  };
  /** True when the daemon stopped the turn. */
  const interruptCurrentSession = async (): Promise<boolean> => {
    if (!liveRpc || !canAbortChatSession(messageReadiness)) return false;
    setMessageInterrupting(true);
    setMessageError("");
    // The lines this clear drops are kept: an abort that rejects withdraws nothing, and the server still holds them.
    const held = chatRef.current.queued;
    try {
      // The cue is this abort's own: raised here, and settled when the call answers — resolved or rejected.
      queueCue.current.withdrawn = true;
      queueCue.current.settled = false;
      setChat((current) => {
        const next = withoutQueued(appendOptimisticAbort(current));
        chatRef.current = next;
        return next;
      });
      await abortSession(repoPath, id);
      return true;
    } catch (error) {
      setMessageError(`Couldn't interrupt the session: ${String(error)}`);
      setChat((current) => {
        const next = restoreAfterRejectedAbort(queueCue.current, current, held);
        chatRef.current = next;
        return next;
      });
      return false;
    } finally {
      queueCue.current.settled = true;
      setMessageInterrupting(false);
    }
  };

  /** Stop a reply the model went quiet on and ask it to carry on. The draft in the composer is not touched. */
  const retryStalledTurn = async () => {
    if (!(await interruptCurrentSession())) return;
    try {
      await promptSession(repoPath, id, STALLED_RETRY_PROMPT, undefined, chatRef.current.sessionMeta.model);
    } catch (error) {
      setMessageError(`Couldn't try again: ${String(error)}`);
    }
  };

  const chatVisibility = useMemo(() => chatVisibilityFromAppearance(appearance), [appearance]);
  const compactionState = useMemo(
    () => (observation?.state ? { compactions: observation.state.compactions, failure: observation.state.compactionFailure } : undefined),
    [observation?.state],
  );
  const turnActive = isTurnActive({
    pendingTurn: chat.pendingTurn,
    observation,
  });
  const chatStatus: SessionChatStatus = turnActive ? "running" : "idle";
  const agentState = observedState?.agent?.state;
  const ownsRunningExecution = executionAvailable && execution?.owner_session_id === id && execution.lifecycle === "running" && !execution.receipt_id;
  const sessionActionAvailable =
    showChat &&
    terminalConnection === "open" &&
    (!hasTask || live.sessionsCurrent) &&
    !messageSending &&
    !messageInterrupting &&
    !completionBusy &&
    !archiveBusy &&
    !live.session?.archived &&
    live.session?.ended_at == null &&
    !task?.archived;
  const retryableExecution = execution ? ownsRunningExecution : !hasTask || (live.session != null && !live.session.execution_id);
  const turnRetry = useTurnRetry(repoPath, id, observation, sessionActionAvailable && retryableExecution && !turnActive);
  const runId = observedState?.agent.state === "busy" ? observedState.agent.correlation_id : undefined;
  const showNudge = Boolean(runId && ownsRunningExecution && !execution?.ready && rpcProcessLive && !observation?.stale);
  const nudge = useWrapUpNudge(repoPath, taskSlug, execution?.id ?? "", id, observation, showNudge && sessionActionAvailable, chat.entries);
  const deliveryNotice = nudge.error && (
    <InlineStatus
      tone={nudge.unconfirmed ? "warning" : "error"}
      action={
        nudge.unconfirmed &&
        !readingHistory && (
          <button type="button" className="btn small" onClick={nudge.send} disabled={nudge.pending || terminalConnection !== "open" || observation?.stale}>
            Check delivery
          </button>
        )
      }
    >
      {nudge.unconfirmed ? nudge.error : `Couldn’t send the wrap-up nudge. ${nudge.error}`}
    </InlineStatus>
  );
  const composerCanAbort = canAbortChatSession(messageReadiness);
  const waitsForPerson = agentState === "waiting_for_input" || agentState === "waiting_for_approval";
  const canInterrupt = turnActive && !waitsForPerson;
  // A turn that waits on an answer is still a turn, but its one line must not say it is working.
  const resting = !turnActive || waitsForPerson;
  const sendNowEnabled = canInterrupt && (messageDraft.body.trim().length > 0 || (messageDraft.attachments?.length ?? 0) > 0);
  // ponytail: a queued line keeps its images' names, not their bytes, so it cannot be sent again from here. Offered only
  // while every queued line is text; carry the bytes in the queue entity if image lines need it.
  const queuedSendNow = canInterrupt && observation?.transport === "rpc" && chat.queued.every((line) => line.images.length === 0);
  const queuedMeta = chat.queued.length;
  const canShowReview = sessionReviewOffered({
    reviewCurrent,
    turnActive,
    messageSending,
    messageInterrupting,
    retryPending: Boolean(turnRetry?.pending),
    compacting: Boolean(compactionState?.compactions.some((item) => item.blocking)),
    queuedCount: queuedMeta,
  });
  const removeQueued = (submissionId: string) => {
    void removeQueuedAndRestore(
      () => {
        const dropped = dropQueuedLine(chatRef.current, submissionId);
        if (!dropped.removed) return undefined;
        chatRef.current = dropped.state;
        setChat(dropped.state);
        return dropped.removed;
      },
      () => removeQueuedMessage(repoPath, id, submissionId),
      (line) => {
        setChat((current) => {
          const restored = restoreQueuedLine(current, line);
          chatRef.current = restored;
          return restored;
        });
      },
    );
  };
  const readyEndpoint = canShowReview && review?.endpoint && executionAvailable && rpcProcessLive;
  const chatMetaHead = chat.sessionMeta.model || model;
  const applyControls = (controls: Parameters<typeof applySessionControls>[1]) =>
    setChat((current) => {
      const next = applySessionControls(current, controls);
      chatRef.current = next;
      return next;
    });
  const pickModel = (next: string) => {
    void setSessionModel(repoPath, id, next).then(applyControls, (error) => toast(String(error), "error"));
  };
  const pickThinking = (level: string) => {
    void setSessionThinkingLevel(repoPath, id, level).then(applyControls, (error) => toast(String(error), "error"));
  };
  const modelBar = (
    <ChatModelBar
      model={chatMetaHead || "Model"}
      repoPath={repoPath}
      title={turnActive ? NEXT_TURN_MODEL_TITLE : undefined}
      thinkingTitle={turnActive ? NEXT_TURN_THINKING_TITLE : undefined}
      thinking={chat.sessionMeta.thinking}
      thinkingLevels={chat.sessionMeta.thinkingLevels}
      disabledReason={rpcProcessLive ? null : "The session is not running, so its model and thinking level cannot change"}
      onPickModel={pickModel}
      onPickThinking={pickThinking}
      onProviders={() => {
        setModelError(null);
        setModelDialog({ tab: "models", preselect: "", setup: false });
      }}
    />
  );
  const sessionStats = <ComposerStats usage={chat.sessionMeta.contextUsage} events={chat.entries.length} />;
  // Under the input: stats left, model and thinking centered. Without a composer, both sit in their own bar above the transcript.
  const sessionControls = chatVisibility.showMeta ? (
    <div className="chat-session-controls">
      {modelBar}
      {sessionStats}
    </div>
  ) : null;

  const applyChatModel = async (provider: string, modelId: string) => {
    setModelError(null);
    try {
      applyControls(await setSessionModel(repoPath, id, `${provider}/${modelId}`));
      setModelDialog(null);
    } catch (error) {
      setModelError(String(error));
    }
  };
  const startChatLogin = async (providerId: string) => {
    const row = providerAccess.loginProviders.find((provider) => provider.id === providerId);
    if (row?.apiKey && row.oauth) {
      providerAccess.choose(row);
      return;
    }
    await providerAccess.start(providerId, row?.oauth && !row.apiKey ? "oauth" : "api_key");
  };
  const assignModelRole = async (role: string, model: string | null) => {
    const next = { ...modelRoles };
    if (model) next[role] = model;
    else delete next[role];
    try {
      const saved = await writeModelRoles(next, repoPath);
      setModelRoles(saved);
    } catch (error) {
      setModelError(String(error));
    }
  };

  const stopped = effectiveLifecycle?.state === "exited" || effectiveLifecycle?.state === "interrupted" || effectiveLifecycle?.state === "orphaned";
  const terminalLabel = sessionTerminalLabel(harness, id, execution, stopped);
  const canRecoverStep = executionAvailable && sessionIsRecoverable(harness, id, execution);
  // Known to belong to no step only while the task's executions are readable.
  // The rollout opens an ended session as history, which classifies nothing: its recorded end says the same.
  const canResumeSession =
    hasTask && executionAvailable && sessionIsResumable(harness, live.session?.generic === true, execution, stopped || (live.session?.ended_at != null && !live.session.archived));
  const canRecoverSession = canRecoverStep || canResumeSession;
  const recoverSession = async () => {
    if (!canRecoverSession || completionBusy) return;
    setCompletionBusy(true);
    try {
      // A step restarts through the engine; a session of no step only reopens its conversation.
      if (canRecoverStep) await startSession(repoPath, taskSlug, id);
      else await openSession(repoPath, { id, cwd, taskSlug, model, harness, intent: "resume" });
      setReclassifyTick((tick) => tick + 1);
      setExecutionError("");
    } catch (error) {
      setExecutionError(String(error));
    } finally {
      setCompletionBusy(false);
    }
  };
  const finalizedNotice = task ? finalizedSubtaskNotice(task, parentTask) : "";
  const lineageView = executionFeed.reply;
  const lineageExecutions = Object.values(lineageView?.state.executions ?? {});
  const lineageExecution = lineageExecutions.find((e) => e.owner_session_id === id || e.previous_session_ids.includes(id));
  const navigateSession = (s: SessionMeta) => onOpenSession?.(s, lineageSessionIntent(lineageView?.state, s));
  const followControl = useFollowNextSessionControl({
    follow,
    scope: JSON.stringify([repoPath, taskSlug]),
    sessionId: id,
    active: hasTask && active && !fileTabs.current,
    readingHistory,
    state: lineageView?.live?.status === "available" && live.sessionsCurrent && !task?.archived ? lineageView.state : undefined,
    sessions: live.sessions ?? [],
    onOpenSession: onOpenSession && navigateSession,
  });
  const continuationControls =
    showChatComposer && !readingHistory && vinculum && ownsRunningExecution && executionView && execution && !execution.ready?.endpoint ? (
      <StepContinuationMode key={execution.id} repo={repoPath} slug={taskSlug} execution={execution} view={executionView}>
        {followControl}
      </StepContinuationMode>
    ) : null;
  const awaitingName = display != null && awaitingSessionName({ ...display.session, harness: display.session.harness || harness }, observation);

  // The rollout pins the card above its composer; the session tab puts it at the end of the conversation, where it scrolls away.
  const questionCard =
    observation?.asked && rpcProcessLive ? (
      <QuestionCard
        key={observation.asked.id}
        id={observation.asked.id}
        questions={observation.asked.questions}
        mark={bare?.composerMark}
        asker={bare?.composerLabel}
        busy={messageSending || finishingStep}
        autoFocus={!bare?.keepFocus}
        onSend={(text) => void sendAnswers(text)}
      />
    ) : null;
  const inComposerSlot = (node: ReactNode) => (bare ? bare.composerSlot && createPortal(node, bare.composerSlot) : node);

  return (
    <div className={`sessionview${bare ? " bare" : ""}${bare?.preview ? " preview" : ""}`}>
      <div className="sessionhd">
        {!embedded && (
          <button ref={backButtonRef} type="button" className="btn ghost small" onClick={onBack}>
            <ArrowLeft size={16} strokeWidth={1.5} aria-hidden="true" /> Back
          </button>
        )}
        {hasTask && (
          <div className="session-identity">
            <div className="editable-name">
              <span className="editable-name-display" role="group" aria-label="Session name" tabIndex={-1} hidden={editingName}>
                <strong className="editable-name-text" title={display?.session.name || (awaitingName ? "Waiting for session name" : "Unnamed session")}>
                  {display?.session.name || (awaitingName ? <PendingSessionName /> : "Unnamed session")}
                </strong>
                <button ref={nameTrigger} type="button" className="name-edit-button" aria-label="Rename session" title="Rename session" onClick={() => setEditingName(true)}>
                  <Pencil size={14} aria-hidden="true" />
                </button>
              </span>
              {editingName && <NameEditor key={displayScope} value={display?.session.name || ""} label="Session name" onSave={saveName} onCancel={closeNameEditor} />}
            </div>
            <div className="session-context">
              <span className="session-task" title={display?.task_name || task?.name || taskSlug}>
                <span className="session-task-label">Task:</span> {display?.task_name || task?.name || taskSlug}
              </span>
              {task?.parent_task && (
                <button type="button" className="btn ghost small" onClick={() => onOpenRelatedTask(task.parent_task || "", repoPath)}>
                  {parentTask?.name || task.parent_task}
                </button>
              )}
              {display?.session.subtask_manager &&
                (display.session.subtask_slug ? (
                  <button type="button" className="btn ghost small" onClick={() => onOpenRelatedTask(display.session.subtask_slug || "", repoPath)}>
                    {display.subtask_name || display.session.subtask_slug}
                  </button>
                ) : (
                  <span>Sub-task setup</span>
                ))}
            </div>
            {display?.session.name_error && (
              <InlineStatus tone="error" detail={display.session.name_error}>
                Could not read session name.
              </InlineStatus>
            )}
          </div>
        )}
        {(executionStep || phase) && <span className="pill">{executionStep?.title ?? phase}</span>}
        <span className="pill" title={vinculum && turnActive ? NEXT_TURN_MODEL_TITLE : undefined}>
          {harnessDisplayName(harness) + (chatMetaHead ? ` · ${chatMetaHead}` : "")}
        </span>
        <StatusDot id={id} slug={taskSlug} repoPath={repoPath} observation={observation} terminalLabel={terminalLabel} />
        <span className="session-path dim mono" title={`${id} · ${cwd}`}>
          <span className="session-path-id">{id}</span>
          <span>&nbsp;·&nbsp;</span>
          <span className="session-path-dir">
            <bdi dir="ltr">{cwd}</bdi>
          </span>
        </span>
        <CopyTextButton text={cwd} label="worktree path" />
      </div>
      {finalizedNotice && <InlineStatus tone="warning">{finalizedNotice}</InlineStatus>}
      {executionView && <ExecutionAvailabilityNotice view={executionView} repo={repoPath} />}
      {hasTask && !navHistory && effectiveLifecycle?.state === "never_started" && (
        <div className="session-execution">
          <p>{execution?.start_requested ? "Start requested; waiting for the daemon to acquire capacity." : "This session is queued. Opening it does not start it."}</p>
          <button
            type="button"
            className="btn small"
            disabled={!executionAvailable || completionBusy || !!execution?.start_requested}
            onClick={async () => {
              if (!executionAvailable || completionBusy || execution?.start_requested) return;
              setCompletionBusy(true);
              try {
                await startSession(repoPath, taskSlug, id);
                setReclassifyTick((tick) => tick + 1);
                setExecutionError("");
              } catch (error) {
                setExecutionError(String(error));
              } finally {
                setCompletionBusy(false);
              }
            }}
          >
            Start this queued session
          </button>
        </div>
      )}
      {executionError && (
        <InlineStatus tone="warning" detail={executionError}>
          Execution state unavailable. Queued starts and reviewed completion are disabled.
        </InlineStatus>
      )}
      <div
        className={`sessionbody${sidePane ? (artifactCollapse.collapsed ? " pane-collapsed" : "") : " no-artifacts"}`}
        style={{ ["--artifact-width" as string]: `${artifactWidth}px` }}
      >
        {sidePane && (
          <>
            <aside className="artifactpane">
              <>
                <div className="artifacthead">
                  <div className="artifacttabs" role="group" aria-label="Artifact category">
                    <button
                      type="button"
                      aria-pressed={!showInfo && listTab === "playbook"}
                      className={`artifacttab${!showInfo && listTab === "playbook" ? " on" : ""}`}
                      onClick={() => setArtifactTab("playbook")}
                    >
                      Playbook
                    </button>
                    <button
                      type="button"
                      aria-pressed={artifactTab === "attachments"}
                      className={`artifacttab${artifactTab === "attachments" ? " on" : ""}`}
                      onClick={() => setArtifactTab("attachments")}
                    >
                      Attachments
                    </button>
                    <button
                      type="button"
                      aria-pressed={artifactTab === "comments"}
                      className={`artifacttab${artifactTab === "comments" ? " on" : ""}`}
                      onClick={() => setArtifactTab("comments")}
                    >
                      Comments
                    </button>
                    {infoAvailable && (
                      <button type="button" aria-pressed={showInfo} className={`artifacttab${showInfo ? " on" : ""}`} onClick={() => setArtifactTab("info")}>
                        Info
                      </button>
                    )}
                  </div>
                  {showInfo ? null : (
                    <div className="artifacthead-actions">
                      <PullCommentsButton onPull={() => pullTeamComments(repoPath)} />
                      <span className="pill">
                        {displayedArtifactItems.length}/{artifactNames.length}
                      </span>
                    </div>
                  )}
                </div>
                {artifactErr && (
                  <InlineStatus tone="error" detail={artifactErr}>
                    The last artifact action did not complete.
                  </InlineStatus>
                )}
                {showInfo && execution && executionView ? (
                  <section className="session-info" aria-label="Session execution">
                    <p>
                      <strong>{executionStep?.title ?? execution.candidate.step_key}</strong> · {execution.lifecycle}
                    </p>
                    <p>
                      Owner <code>{execution.owner_session_id}</code>
                    </p>
                    <p className="mono">Execution {execution.id}</p>
                    {execution.owner_session_id !== id && <p>This is a previous owner. Current owner: {execution.owner_session_id}.</p>}
                    {execution.lifecycle === "finishing" && <p>Outputs accepted; waiting for confirmed shutdown. The session remains interactive until it exits.</p>}
                    {execution.lifecycle === "interrupted" && <p>Ownership is uncertain; no replacement can start until shutdown is confirmed.</p>}
                    {execution.error && <InlineStatus tone="error">{execution.error}</InlineStatus>}
                    <ul aria-label="Execution inputs">
                      {Object.entries(execution.candidate.inputs).flatMap(([selector, ids]) =>
                        ids.map((occurrenceId) => {
                          const occurrence = executionView.state.occurrences?.[occurrenceId];
                          return (
                            <li key={`${selector}:${occurrenceId}`}>
                              <code>{selector}</code> ← <code>{occurrence?.relative_path ?? occurrenceId}</code> · occurrence {occurrenceId} · producer{" "}
                              {occurrence?.producer_execution_id ?? "seed"}
                            </li>
                          );
                        }),
                      )}
                    </ul>
                    <ExecutionOutputs execution={execution} occurrences={executionView.state.occurrences} />
                    <p>
                      Completion permission: {execution.permission.kind}
                      {execution.permission.kind === "human_granted" ? ` · ${execution.permission.session_id}` : ""}
                    </p>
                  </section>
                ) : (
                  <div className="artifactlist">
                    {displayedArtifactItems.length === 0 && contextualArtifactTree.length === 0 && (
                      <div className="dim">
                        {artifactTab === "attachments" ? "No attachments." : artifactTab === "comments" ? "No comments sent yet." : "No playbook artifacts yet."}
                      </div>
                    )}
                    {displayedArtifactItems.map((item) => {
                      if (item.attachment && classifyAttachment(item) === "image") {
                        return (
                          <AttachmentPreview key={item.name} taskSlug={taskSlug} name={item.name} repoPath={repoPath}>
                            <ArtifactProvenanceBadges handoffs={item.handoffs} onOpenRelatedTask={onOpenRelatedTask} />
                          </AttachmentPreview>
                        );
                      }
                      const node = findOwnedArtifactNode(artifactTree, item.name);
                      const available = Boolean(item.attachment || node);
                      return (
                        <div
                          key={item.name}
                          className={`artifactitem${item.attachment ? " attachment" : ""}`}
                          title={item.name}
                          role="button"
                          tabIndex={available ? 0 : -1}
                          aria-disabled={!available}
                          onKeyDown={(e) => {
                            if ((e.key !== "Enter" && e.key !== " ") || e.target !== e.currentTarget) return;
                            e.preventDefault();
                            e.currentTarget.click();
                          }}
                          onClick={() => {
                            if (item.attachment) {
                              revealPath(attachmentFilePath(repoPath, taskSlug, item.name)).catch((error) => setArtifactErr(String(error)));
                              return;
                            }
                            if (!node) return;
                            openArtifact(item.name, node);
                          }}
                        >
                          <span className="artifactitem-name">{item.name}</span>
                          {item.attachment && <CopyTextButton text={attachmentFilePath(repoPath, taskSlug, item.name)} label="path" />}
                          {!available && <span className="pill">Not yet readable</span>}
                          <ArtifactCommentCount count={artifactCommentCountByArtifact[item.name] ?? 0} />
                          <ArtifactProvenanceBadges handoffs={item.handoffs} onOpenRelatedTask={onOpenRelatedTask} />
                        </div>
                      );
                    })}
                    {contextualArtifactTree.length > 0 && (
                      <ArtifactTree
                        taskSlug={taskSlug}
                        repoPath={repoPath}
                        nodes={contextualArtifactTree}
                        selectedId={selectedArtifactTreeId}
                        onSelect={(node) => {
                          openArtifact(node.label, node);
                        }}
                        onError={setArtifactErr}
                      />
                    )}
                  </div>
                )}
              </>
            </aside>
            <PaneResizer props={artifactResizerProps} collapse={artifactCollapse} />
          </>
        )}
        <PathLinksContext.Provider value={pathLinks}>
          <main className="session-main">
            {(!embedded || (!onOpenPath && fileTabs.tabs.length > 0)) && (
              <MainTabs pinned="Agent conversation" tabs={fileTabs.tabs} active={fileTabs.active} onSelect={fileTabs.select} onClose={fileTabs.close} />
            )}
            <div className="session-main-body">
              {fileTabs.current && (
                <div className="artifactpane task-artifact-view session-artifact-view">
                  <div className="artifacthead">
                    <div className="artifacttitle mono" title={selectedArtifact}>
                      {selectedArtifact}
                    </div>
                    <ArtifactProvenanceBadges handoffs={selectedArtifactItem?.handoffs} onOpenRelatedTask={onOpenRelatedTask} />
                    <div className="btn-group">
                      <CopyTextButton text={openFilePath(repoPath, taskSlug, selectedArtifact, selectedArtifactNode, selectedIsRepo ? cwd : undefined)} label="path" />
                      {!richRef && <CopyArtifactButton text={artifactText} />}
                      {selectedPreviewable && !richRef && (
                        <>
                          <button
                            type="button"
                            className={`btn ghost small${artifactMode === "preview" ? " on" : ""}`}
                            aria-pressed={artifactMode === "preview"}
                            onClick={() => setArtifactMode("preview")}
                          >
                            Preview
                          </button>
                          <button
                            type="button"
                            className={`btn ghost small${artifactMode === "raw" ? " on" : ""}`}
                            aria-pressed={artifactMode === "raw"}
                            onClick={() => setArtifactMode("raw")}
                          >
                            Raw
                          </button>
                        </>
                      )}
                      {commentsShown && <CommentsPanelToggle open={commentsPanelShown} count={artifactComments.length} onToggle={toggleCommentsPanel} />}
                    </div>
                  </div>
                  {artifactErr && (
                    <InlineStatus tone="error" detail={artifactErr}>
                      The last artifact action did not complete.
                    </InlineStatus>
                  )}
                  {artifactCommentDraftError && (
                    <InlineStatus tone="error" detail={artifactCommentDraftError}>
                      Saving the comment draft failed.
                    </InlineStatus>
                  )}
                  <div className="artifact-review">
                    <div className="artifactviewer">
                      {richRef ? (
                        <FileView
                          repo={repoPath}
                          ref={richRef}
                          name={selectedArtifact.slice(selectedArtifact.lastIndexOf("/") + 1)}
                          review={
                            commentsShown
                              ? {
                                  comments: artifactComments,
                                  draftAnchorIds: recoverableArtifactDraftAnchorIds,
                                  onAddComment: openArtifactComment,
                                  onQuickComment: commentsPanelShown ? undefined : saveQuickComment,
                                  onOpenThread: commentsPanel.openThread,
                                  onCaptureArea: captureCommentArea,
                                  active: commentAnchor,
                                }
                              : undefined
                          }
                        />
                      ) : !selectedPreviewable ? (
                        <CodeView path={selectedArtifact} text={artifactText} />
                      ) : artifactMode === "raw" ? (
                        <pre className="artifactraw">{artifactText}</pre>
                      ) : (
                        <article className="md artifactmd">
                          <ArtifactMarkdown
                            text={artifactText}
                            repoPath={repoPath}
                            taskSlug={taskSlug}
                            artifactPath={selectedArtifactImages?.artifactPath ?? selectedArtifact}
                            attachmentNodeIds={selectedArtifactImages?.attachmentNodeIds}
                            comments={artifactComments}
                            draftAnchorIds={recoverableArtifactDraftAnchorIds}
                            onAddComment={commentsEnabled ? openArtifactComment : undefined}
                            onQuickComment={commentsEnabled && !commentsPanelShown ? saveQuickComment : undefined}
                            onOpenThread={commentsPanel.openThread}
                            onCaptureArea={captureCommentArea}
                            onDiagramZoomOpenChange={onDiagramZoomOpenChange}
                          />
                        </article>
                      )}
                    </div>
                    {commentsShown && commentsPanelShown && (
                      <ArtifactCommentsPanel
                        repoPath={repoPath}
                        taskSlug={taskSlug}
                        comments={artifactComments}
                        drafts={recoverableArtifactDrafts}
                        active={commentAnchor}
                        body={commentDraft}
                        canSave={canSaveArtifactComment}
                        placeholder="Add a comment for the next phase..."
                        inputRef={commentInputRef}
                        focused={commentsPanel.focused}
                        onBodyChange={handleCommentDraftChange}
                        onKeyDown={handleCommentKeyDown}
                        onSave={saveArtifactComment}
                        onDiscard={discardOpenCommentDraft}
                        onOpen={openArtifactComment}
                        onDiscardDraft={(anchorId) => void discardCommentDraft(commentTarget, anchorId).catch(() => {})}
                        onDelete={(comment) => void deleteComment(repoPath, taskSlug, commentTarget, comment.id).catch((e) => setArtifactErr(String(e)))}
                        pendingReview={reviewPending?.review}
                        onClearPending={clearPendingReview}
                        onClose={toggleCommentsPanel}
                      />
                    )}
                  </div>
                </div>
              )}
              <div className="termhost" ref={termhostRef} hidden={Boolean(fileTabs.current)}>
                {bare?.preview && (
                  <button type="button" className="rollout-preview" onClick={bare.onExpand}>
                    {resting ? <IdleDot /> : <RunningIndicator />}
                    <span className="rollout-preview-text">
                      {resting && bare.verdict ? (
                        <>
                          <span className={`rollout-verdict${bare.verdict.needsUser ? " needs-user" : ""}${bare.verdict.failed ? " failed" : ""}`}>{bare.verdict.label}</span>
                          {" · "}
                          {bare.verdict.text ?? workPreview(chat.entries)?.text ?? "no message"}
                        </>
                      ) : (
                        (workPreview(chat.entries)?.text ?? (resting ? "Idle" : "Working…"))
                      )}
                    </span>
                    {!resting && workPreview(chat.entries)?.ms != null && <span className="rollout-preview-time">{formatDuration(workPreview(chat.entries)?.ms ?? 0)}</span>}
                    <ChevronRight size={14} aria-hidden="true" />
                  </button>
                )}
                {readingHistory && historyError && (
                  <InlineStatus tone="error" detail={historyError}>
                    Couldn't read session history.
                  </InlineStatus>
                )}
                {vinculumCoding && Boolean(termIntent) && !liveRpc && !livePty && (
                  <div className="session-view-loading" role="status" aria-live="polite">
                    <LoadingState label="Opening session…" state="connecting" />
                  </div>
                )}
                {navHistory && (
                  <div className="terminal-frame">
                    {/* `liveRpc` is false the moment the session dies, which used to drop a finished Vinculum
                  chat onto the PTY terminal and a `.scrollback` an RPC session never wrote. The
                  journal does not need the session to be alive. */}
                    {liveRpc || vinculum ? (
                      <ChatPane
                        entries={chat.entries}
                        deliveryNotice={deliveryNotice}
                        wrapUpPrompt={nudge.prompt}
                        status={chatStatus}
                        compactionState={compactionState}
                        visibility={chatVisibility}
                        onLoadOlder={loadOlder}
                        loadingOlder={loadingOlder}
                        atStart={chat.fileStart === 0}
                        readImage={readPromptImages}
                      />
                    ) : (
                      <SessionTerminal
                        sessionId={id}
                        cwd={cwd}
                        taskSlug={taskSlug}
                        phase={phase}
                        harness={harness}
                        model={model}
                        intent="attach"
                        readOnly
                        terminalFontSize={appearance.terminal_font_size}
                      />
                    )}
                  </div>
                )}
                {!navHistory && termIntent && (
                  <>
                    {showChat ? (
                      <>
                        {sessionControls && !showChatComposer ? <div className="chat-meta">{sessionControls}</div> : null}
                        <div className="terminal-frame">
                          <ChatPane
                            entries={chat.entries}
                            deliveryNotice={deliveryNotice}
                            wrapUpPrompt={nudge.prompt}
                            status={chatStatus}
                            compactionState={compactionState}
                            turnRetry={turnRetry}
                            onRetryStalled={() => void retryStalledTurn()}
                            agentBusy={agentState === "busy"}
                            stepActivity={finishingStep ? "Finishing step…" : readyEndpoint && agentState !== "errored" ? "Ready for review" : undefined}
                            visibility={chatVisibility}
                            onLoadOlder={loadOlder}
                            loadingOlder={loadingOlder}
                            atStart={chat.fileStart === 0}
                            readImage={readPromptImages}
                            tail={bare || !showChatComposer ? undefined : questionCard}
                          />
                        </div>
                        {showChatComposer
                          ? inComposerSlot(
                              <>
                                {bare ? questionCard : null}
                                <ChatComposer
                                  beforePrompt={bare?.composerMark}
                                  besideSend={
                                    <>
                                      {bare && canSendCommentsToSession && (
                                        <span className="hover-tip-host">
                                          <button
                                            type="button"
                                            className="btn ghost small"
                                            aria-label={commentSendLabel}
                                            disabled={messageSending || commentSendBusy}
                                            onClick={() =>
                                              void addCommentsToDraft().then((added) => {
                                                if (added) void sendCurrentMessage();
                                              })
                                            }
                                          >
                                            <ArrowUp size={12} strokeWidth={2} aria-hidden="true" />
                                            <MessageSquare size={12} strokeWidth={2} aria-hidden="true" />
                                            {commentSendBadge}
                                          </button>
                                          <span className="hover-tip" role="tooltip">
                                            <b>{commentSendLabel}</b>
                                            {/* Which files: only the open one's comments are on screen. */}
                                            {commentSendTargets.map((artifact) => (
                                              <span key={artifact}>
                                                {artifact.replace(/^repo:/, "")} <b>{artifactCommentCountByArtifact[artifact]}</b>
                                              </span>
                                            ))}
                                          </span>
                                        </span>
                                      )}
                                      {showNudge ? (
                                        <button
                                          type="button"
                                          className="btn ghost small"
                                          title="Ask the agent to finish this step during the current turn"
                                          disabled={!sessionActionAvailable || nudge.pending || nudge.sent || nudge.unconfirmed}
                                          onClick={nudge.send}
                                        >
                                          {nudge.sent ? "Nudge sent" : nudge.pending ? "Sending nudge…" : "Nudge to wrap up"}
                                        </button>
                                      ) : canShowReview && review && (!review.endpoint || bare?.finish) && execution && executionView ? (
                                        <ReviewedCompletion
                                          repo={repoPath}
                                          slug={taskSlug}
                                          execution={execution}
                                          steps={executionView.definition.step}
                                          disabled={!executionAvailable || !rpcProcessLive || completionBusy || Boolean(messageDraft.body || messageDraft.attachments?.length)}
                                        />
                                      ) : undefined}
                                    </>
                                  }
                                  actions={chatVisibility.showMeta ? sessionStats : undefined}
                                  center={chatVisibility.showMeta ? modelBar : undefined}
                                  end={continuationControls}
                                  body={messageDraft.body}
                                  status={chatStatus}
                                  catalog={withLocalBuiltins(chat.commands)}
                                  sending={messageSending}
                                  readOnly={finishingStep}
                                  showHints={false}
                                  attachments={messageDraft.attachments ?? []}
                                  dropping={dropping}
                                  onAttach={() => {
                                    void ipc
                                      .pickAttachmentFilesDialog()
                                      .then((paths) => void stagePaths(paths))
                                      .catch((error) => toast.error(String(error)));
                                  }}
                                  onRemoveAttachment={(id) => {
                                    const current = messageDraftRef.current;
                                    const removed = current.attachments.find((item) => item.id === id);
                                    if (removed?.previewUrl) URL.revokeObjectURL(removed.previewUrl);
                                    updateMessageDraft({ ...current, attachments: current.attachments.filter((item) => item.id !== id) });
                                  }}
                                  onClear={() => {
                                    revokeDraftPreviewUrls(messageDraftRef.current.attachments);
                                    updateMessageDraft({ body: "", pendingActions: messageDraftRef.current.pendingActions, attachments: [] });
                                  }}
                                  onPasteFiles={stageBlobs}
                                  onBodyChange={(next) => {
                                    updateMessageDraft({ ...messageDraftRef.current, body: next });
                                    setMessageError("");
                                  }}
                                  onCompositionChange={setMessageComposing}
                                  onSend={(text) => void sendCurrentMessage(text)}
                                  onAbort={() => void interruptCurrentSession()}
                                  onSendNow={sendNowEnabled ? () => void sendNow() : undefined}
                                  sendNowEnabled={sendNowEnabled}
                                  canAbort={composerCanAbort}
                                  queuedCount={queuedMeta}
                                  queued={chat.queued}
                                  onRemoveQueued={removeQueued}
                                  onSendQueuedNow={queuedSendNow ? (submissionId) => void sendQueuedNow(submissionId) : undefined}
                                />
                                {messageError ? <InlineStatus tone="error">{messageError}</InlineStatus> : null}
                              </>,
                            )
                          : null}
                      </>
                    ) : (
                      showPtyTerminal && (
                        <div className="terminal-frame">
                          <SessionTerminal
                            sessionId={id}
                            cwd={cwd}
                            taskSlug={taskSlug}
                            phase={phase}
                            harness={harness}
                            model={model}
                            intent={termIntent}
                            resumeToken={resumeToken}
                            terminalFontSize={appearance.terminal_font_size}
                            onConnectionStateChange={handleTerminalConnectionState}
                          />
                        </div>
                      )
                    )}
                    {contextActions.length > 0 && <ContextActionBar actions={contextActions} />}
                  </>
                )}
                {!navHistory && showPanel && effectiveLifecycle && (
                  <>
                    <SessionActionPanel
                      id={id}
                      phase={phase}
                      harness={harness}
                      model={model}
                      state={effectiveLifecycle}
                      artifactReady={artifactReady}
                      repoPath={repoPath}
                      taskSlug={taskSlug}
                      onStartFresh={leftover ? () => undefined : onStartFresh}
                      onArchive={handleArchive}
                      archiveBusy={archiveBusy}
                      onViewHistory={() => {
                        follow?.pause();
                        setShowHistory(true);
                      }}
                      onKilled={() => setReclassifyTick((n) => n + 1)}
                      onRecover={canRecoverSession ? () => void recoverSession() : undefined}
                      recoverBusy={completionBusy}
                      stepLost={canRecoverStep}
                    />
                    {showHistory &&
                      (vinculum ? (
                        <div className="terminal-frame">
                          <ChatPane
                            entries={chat.entries}
                            deliveryNotice={deliveryNotice}
                            wrapUpPrompt={nudge.prompt}
                            status="idle"
                            compactionState={compactionState}
                            visibility={chatVisibility}
                            onLoadOlder={loadOlder}
                            loadingOlder={loadingOlder}
                            atStart={chat.fileStart === 0}
                            readImage={readPromptImages}
                          />
                        </div>
                      ) : (
                        <div className="terminal-frame">
                          <SessionTerminal
                            sessionId={id}
                            cwd={cwd}
                            taskSlug={taskSlug}
                            phase={phase}
                            harness={harness}
                            model={model}
                            intent="attach"
                            readOnly
                            terminalFontSize={appearance.terminal_font_size}
                          />
                        </div>
                      ))}
                  </>
                )}
                {/* The rollout's one box, addressed to a stopped session: recovering it is what brings the composer back. */}
                {bare &&
                  !showChatComposer &&
                  canRecoverSession &&
                  inComposerSlot(
                    <div className="rollout-recover">
                      {bare.composerMark}
                      <span className="rollout-recover-text">This session stopped. Recover it to keep going.</span>
                      <button type="button" className="btn" disabled={completionBusy} onClick={() => void recoverSession()}>
                        {completionBusy ? "Recovering session…" : "Recover session"}
                      </button>
                    </div>,
                  )}
                {readingHistory && vinculum && (!navHistory || !liveRpc) && !bare && (
                  <ChatComposer body="" status="idle" catalog={[]} showHints={false} readOnly onBodyChange={() => undefined} onSend={() => undefined} onAbort={() => undefined} />
                )}
                {modelDialog && (
                  <ChatModelDialog
                    tab={modelDialog.tab}
                    setup={modelDialog.setup}
                    models={providerAccess.models}
                    current={chat.sessionMeta.model}
                    preselect={modelDialog.preselect}
                    loginProviders={providerAccess.loginProviders}
                    livePromotedIds={[]}
                    configuredIds={providerAccess.custom.map((row) => row.id)}
                    modelRoles={modelRoles}
                    hosted={hosted}
                    grok={grokReady}
                    error={modelError || providerAccess.error}
                    loginBusy={providerAccess.busy}
                    onTabChange={(tab) => setModelDialog((current) => (current ? { ...current, tab, setup: false } : current))}
                    onApplyModel={(provider, modelId) => void applyChatModel(provider, modelId)}
                    onLogin={(providerId) => void startChatLogin(providerId)}
                    onLogout={(providerId) => void providerAccess.logout(providerId)}
                    onAssignRole={(role, model) => void assignModelRole(role, model)}
                    onSignIn={() => {
                      void ipc
                        .accountSignIn()
                        .then(() => ipc.accountRefresh().catch(() => undefined))
                        .then(() =>
                          ipc
                            .hostedCatalog()
                            .then(setHosted)
                            .catch(() => setHosted(null)),
                        )
                        .catch((error) => setModelError(String(error)));
                    }}
                    onSubscribe={() => {
                      void ipc.accountOpenPlans().catch((error) => setModelError(String(error)));
                    }}
                    onBuyCredits={() => {
                      void ipc.accountOpen().catch((error) => setModelError(String(error)));
                    }}
                    onClose={() => {
                      void providerAccess.cancel();
                      setModelDialog(null);
                      setModelError(null);
                    }}
                    footer={<CustomEndpointForm access={providerAccess} />}
                  >
                    <ProviderAccessPanel access={providerAccess} />
                  </ChatModelDialog>
                )}
                {!navHistory && !termIntent && !showPanel && (
                  <div className="sap-loading">
                    <LoadingState label="Checking session" state="connecting" />
                  </div>
                )}
              </div>
            </div>
            {hasTask && active && !bare && (
              <SessionLineage
                id={id}
                name={display?.session.name ?? ""}
                phase={lineageView?.definition.step.find((s) => s.key === lineageExecution?.candidate.step_key)?.title ?? phase}
                sessions={live.sessions ?? []}
                executionView={lineageView ?? null}
                observations={lineageObservations}
                error={executionFeed.error}
                artifactPaths={ownedPaths}
                readableArtifactPaths={readablePaths}
                followControl={continuationControls ? null : followControl}
                viewingFile={Boolean(fileTabs.current)}
                selectedFile={fileTabs.current && { path: selectedArtifactImages?.artifactPath || selectedArtifact, isTaskArtifact: selectedArtifactIsDirect }}
                onOpenSession={
                  onOpenSession &&
                  ((s) => {
                    follow?.pause();
                    if (s.id === id && fileTabs.current) fileTabs.select("");
                    else navigateSession(s);
                  })
                }
                onOpenArtifact={(path) => {
                  const node = findOwnedArtifactNode(artifactTree, path);
                  if (!node) return;
                  if (onOpenPath) onOpenPath(`artifact:${path}`);
                  else openArtifact(path, node);
                }}
              />
            )}
          </main>
        </PathLinksContext.Provider>
      </div>
    </div>
  );
}
