import { ChevronDown, Download, Star } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { afterPaint } from "../afterPaint";
import * as ipc from "../ipc";
import { CollectionSearch } from "../ListToolbar";
import { PlaybookGraph, stepHasDestination } from "../PlaybookGraph";
import { PlaybookLibraryLink } from "../PlaybookLibraryLink";
import { PlaybookRingMark, placeholderSteps } from "../PlaybookRing";
import { type PastedImage, stagePastedImages } from "../pastedImages";
import { RECOMMENDED_PLAYBOOK } from "../recommendedPlaybook";
import {
  Checkbox,
  Dialog,
  InlineStatus,
  ModelInput,
  orderPlaybookCandidates,
  playbookRefKey,
  samePlaybookRef,
  starredPlaybookKeys,
  vinculumDefaultModel,
  withPlaybookStar,
} from "../shared";
import { readArtifactText } from "../sync/artifacts";
import { importCommunityPlaybook, listCommunityImports } from "../sync/community";
import { taskSourceBranchesForRepo } from "../sync/git";
import { importGithubIssue } from "../sync/imports";
import { listPlaybookCatalog, readPlaybook, savePlaybookPickerPreferences } from "../sync/playbooks";
import { readEffectiveConfig } from "../sync/settings";
import { createTaskForRepo, deleteDraftForRepo, prepareTaskAttachments, readDraftAttachmentsForRepo, TaskRefused, writeDraftForRepo } from "../sync/tasks";
import * as taskMutationGuard from "../taskMutationGuard";
import { toast } from "../toast";
import type {
  BoardTask,
  CommunityPlaybookPage,
  CommunitySummary,
  DraftOrigin,
  LinearImage,
  PickerPreferences,
  PlaybookCandidate,
  PlaybookRef,
  ScopedPlaybook,
  TargetedCreateResult,
  TaskAttachment,
  TaskSourceBranches,
} from "../types";
import { ProviderSetupDialog } from "./ProviderSetupDialog";

type ErrState = { msg: string; detail: string } | null;

function encodeImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error("Couldn't read pasted image."));
    reader.onabort = () => reject(new Error("Pasted image read was aborted."));
    reader.onload = () => {
      const result = reader.result;
      const comma = typeof result === "string" ? result.indexOf(",") : -1;
      if (typeof result !== "string" || comma < 0 || !result.slice(0, comma).endsWith(";base64")) {
        reject(new Error("Invalid pasted image encoding."));
        return;
      }
      const bytes = result.slice(comma + 1);
      if (!bytes || bytes.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(bytes)) {
        reject(new Error("Invalid pasted image encoding."));
        return;
      }
      resolve(bytes);
    };
    reader.readAsDataURL(file);
  });
}

function restoreLinearImageUrls(text: string, images: LinearImage[]): string {
  for (const image of images) {
    const sourceUrl = image.source_url
      .replace(/&/g, "&amp;")
      .replace(/\\/g, "\\\\")
      .replace(/[<>\r\n]/g, (character) => encodeURIComponent(character));
    text = text.split(`attachments/${image.name}`).join(sourceUrl);
  }
  return text;
}

const slugifyTaskName = (value: string) => {
  const slug = value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || (value.trim() ? "task" : "");
};

export type StepModelSource = "playbook-step" | "playbook-default" | "task-default" | "product-default" | "override";

const STEP_MODEL_CAPTION: Record<Exclude<StepModelSource, "task-default">, string> = {
  "playbook-step": "Playbook step",
  "playbook-default": "Playbook default",
  "product-default": "Product default",
  override: "Override",
};

export function stepModelDisplay(args: { stepModel: string; playbookDefaultModel: string; taskModel: string; productModel: string; override: string | undefined }): {
  value: string;
  source: StepModelSource | null;
} {
  const inherited = [
    ["playbook-step", args.stepModel],
    ["playbook-default", args.playbookDefaultModel],
    ["task-default", args.taskModel],
    ["product-default", args.productModel],
  ] as const;
  const hit = inherited.find(([, value]) => value.trim() !== "");
  const inheritedValue = hit ? hit[1].trim() : "";
  const override = args.override?.trim() ?? "";
  if (override && override !== inheritedValue) return { value: override, source: "override" };
  if (!hit) return { value: "", source: null };
  return { value: inheritedValue, source: hit[0] };
}

function persistedStepModels(source: ScopedPlaybook | null, stepModels: Record<string, string>, taskModel: string, productModel: string): Record<string, string> {
  if (!source) return stepModels;
  const next: Record<string, string> = {};
  for (const step of source.definition.step) {
    const raw = stepModels[step.key];
    if (raw === undefined) continue;
    const inherited = stepModelDisplay({
      stepModel: step.model,
      playbookDefaultModel: source.definition.default_model,
      taskModel,
      productModel,
      override: undefined,
    }).value;
    const trimmed = raw.trim();
    if (trimmed && trimmed !== inherited) next[step.key] = trimmed;
  }
  return next;
}
/** How much of the community listing a search on this page fetches, newest first, at the listing's 24 a page. */
const COMMUNITY_PAGES = 10;

export function CreateTaskPage({
  onCancel,
  onCreated,
  onBusy = () => {},
  onOpened = () => {},
  initialDraft,
  initialPlaybook,
  initialPreset,
  activeRepo,
  knownRepos,
}: {
  onCancel: () => void;
  onCreated: (result: TargetedCreateResult) => void | Promise<void>;
  onBusy?: (kind: "create" | "duplicate" | null) => void;
  onOpened?: () => void;
  initialDraft?: BoardTask;
  initialPlaybook?: PlaybookRef;
  initialPreset?: { name: string; description: string; evidence?: string };
  activeRepo: string;
  knownRepos: string[];
}) {
  const initialTaskSlug = initialDraft?.requested_slug || slugifyTaskName(initialDraft?.name ?? initialPreset?.name ?? "");
  const [repoPath, setRepoPath] = useState(initialDraft?.repo_path ?? activeRepo);
  const [baseRef, setBaseRef] = useState<string | null>(initialDraft?.draft_base_ref ?? null);
  const baseRefRef = useRef(baseRef);
  const [startingBranches, setStartingBranches] = useState<TaskSourceBranches | null>(null);
  const [branchError, setBranchError] = useState("");
  const [branchesLoading, setBranchesLoading] = useState(true);
  const [branchRevision, setBranchRevision] = useState(0);
  const branchRequest = useRef(0);
  const branchSnapshotRequest = useRef(-1);
  const [picking, setPicking] = useState<null | "task" | string>(null);
  const [name, setName] = useState(initialDraft?.name ?? initialPreset?.name ?? "");
  const [taskSlug, setTaskSlug] = useState(initialTaskSlug);
  const [slugEdited, setSlugEdited] = useState(!!initialDraft?.requested_slug && initialDraft.requested_slug !== slugifyTaskName(initialDraft.name));
  const [desc, setDesc] = useState(initialPreset?.description ?? "");
  const [evidence, setEvidence] = useState(initialPreset?.evidence ?? "");
  const [attachments, setAttachments] = useState<string[]>([]);
  const [images, setImages] = useState<PastedImage[]>([]);
  const imagesRef = useRef<PastedImage[]>([]);
  const [draftAttachmentsReady, setDraftAttachmentsReady] = useState(!initialDraft);
  const [draftAttachmentsError, setDraftAttachmentsError] = useState("");
  const [linearImages, setLinearImages] = useState<LinearImage[]>([]);
  const [linearImageErrors, setLinearImageErrors] = useState<string[]>([]);
  const importGeneration = useRef(0);
  const importingRef = useRef(false);
  const attachmentGeneration = useRef(0);
  const [pasteErrors, setPasteErrors] = useState<string[]>([]);
  const [attachmentDraft, setAttachmentDraft] = useState("");
  const [dropping, setDropping] = useState(false);
  const [created, setCreated] = useState<TargetedCreateResult | null>(null);
  const [err, setErr] = useState<ErrState>(null);
  const [catalogError, setCatalogError] = useState<ErrState>(null);
  const [mode, setMode] = useState<"inline" | "linear" | "github">(initialDraft?.linear_id ? "linear" : initialDraft?.github_issue ? "github" : "inline");
  const [ref, setRef] = useState(initialDraft?.linear_id || initialDraft?.github_issue || "");
  const [linearId, setLinearId] = useState(initialDraft?.linear_id ?? "");
  const [githubIssue, setGithubIssue] = useState(initialDraft?.github_issue ?? "");
  const [importing, setImporting] = useState(false);
  const [maxLiveSessions, setMaxLiveSessions] = useState(String(initialDraft?.max_live_sessions ?? 10));
  const [start, setStart] = useState(true);
  const [branchName, setBranchName] = useState(initialDraft?.branch ?? "");
  const [worktreeName, setWorktreeName] = useState(initialDraft?.has_worktree ? initialDraft.worktree : "");
  const [playbooks, setPlaybooks] = useState<PlaybookCandidate[]>([]);
  const [pickerPreferences, setPickerPreferences] = useState<PickerPreferences>();
  const [starSaving, setStarSaving] = useState(false);
  const [starError, setStarError] = useState("");
  const starSaveRequest = useRef(0);
  const starSavePending = useRef(false);
  const preferenceVersion = useRef(0);
  const [playbookQuery, setPlaybookQuery] = useState("");
  const [playbook, setPlaybook] = useState<PlaybookRef | null>((initialDraft ? initialDraft.playbook_ref : initialPlaybook) ?? null);
  const selectedPlaybookRef = useRef(playbook);
  selectedPlaybookRef.current = playbook;
  const catalogRepoRef = useRef<string | null>(null);
  const [selectedSource, setSelectedSource] = useState<ScopedPlaybook | null>(null);
  const [workflowPreviewOpen, setWorkflowPreviewOpen] = useState(false);
  const [sourceError, setSourceError] = useState("");
  const [sourceLoading, setSourceLoading] = useState(false);
  const [catalogLoading, setCatalogLoading] = useState(true);
  const [catalogRevision, setCatalogRevision] = useState(0);
  const [communityCatalog, setCommunityCatalog] = useState<{ playbooks: CommunitySummary[]; more: boolean } | null>(null);
  const [communityRegistry, setCommunityRegistry] = useState<Awaited<ReturnType<typeof listCommunityImports>>>({ imports: [], published: [] });
  const [communityBusy, setCommunityBusy] = useState<string | null>(null);
  const [communityError, setCommunityError] = useState("");
  // A playbook downloaded from a search stays listed until the search changes, whatever the reloaded catalog says about it.
  const [downloadedKeys, setDownloadedKeys] = useState<string[]>([]);
  const resetAutoAdvance = useRef(!initialDraft);
  const [autoAdvance, setAutoAdvance] = useState<string[]>(initialDraft?.auto_advance ?? []);
  // One playbook card shows its description and steps at a time; the rest stay one row tall.
  const [expandedPlaybook, setExpandedPlaybook] = useState<string | null>(null);
  // The list is longer than its pane, so bring the selected playbook into view: arriving with one
  // already chosen (from onboarding, a draft) must not look like nothing is selected.
  const pickerRef = useRef<HTMLDivElement>(null);
  const selectedPlaybookKey = playbook ? playbookRefKey(playbook) : "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run when the selection or the loaded list changes
  useEffect(() => {
    pickerRef.current?.querySelector(".playbook-picker-card.selected")?.scrollIntoView?.({ block: "nearest" });
  }, [selectedPlaybookKey, playbooks.length, pickerPreferences]);
  // The result sits at the end of the form while the buttons stay pinned, so bring it into view.
  const resultRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (created) resultRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [created]);
  const [stepModels, setStepModels] = useState<Record<string, string>>(initialDraft?.step_models ?? {});
  const [productModel, setProductModel] = useState("");
  const harness = "vinculum";
  const [model, setModel] = useState("");
  const [defaultModel, setDefaultModel] = useState("");
  const [draftAutosave, setDraftAutosave] = useState(true);
  const [draftSlug, setDraftSlug] = useState(initialDraft?.slug ?? "");
  const [draftOrigins, setDraftOrigins] = useState<DraftOrigin[]>(initialDraft ? [{ repoPath: initialDraft.repo_path, slug: initialDraft.slug }] : []);
  const mutationKind = useSyncExternalStore(taskMutationGuard.subscribe, taskMutationGuard.currentKind);
  const [playbookNeedsReselection, setPlaybookNeedsReselection] = useState(false);
  const [modelNeedsReselection, setModelNeedsReselection] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);
  const creatingRef = useRef(false);
  const clearingRef = useRef(false);
  const [clearing, setClearing] = useState(false);
  const draftSaveInFlightRef = useRef<Promise<void>>(Promise.resolve());
  const pendingDraftSave = useRef<(() => void) | null>(null);
  const draftIdentities = useRef(new Map(initialDraft ? [[initialDraft.repo_path, initialDraft.slug]] : []));
  const draftWriteGeneration = useRef(0);
  const targetRequest = useRef(0);
  const initialTargetLoaded = useRef(false);
  const repoRef = useRef(repoPath);
  const ticketLoaded = useRef(false);
  const onOpenedRef = useRef(onOpened);
  onOpenedRef.current = onOpened;
  // Hydration and discovery are not user edits.
  const dirtyRef = useRef(false);
  const cap = Number(maxLiveSessions);
  const validCap = /^\d+$/.test(maxLiveSessions) && Number.isInteger(cap) && cap > 0 && cap <= 4_294_967_295;

  // The busy flag is the shared guard, not this component's own: a create started from
  // the ⌘N form and a duplicate started from a board are the same slot.
  const creating = mutationKind === "create";

  const updateImages = (next: PastedImage[]) => {
    imagesRef.current = next;
    setImages(next);
  };

  useEffect(
    () => () => {
      pendingDraftSave.current?.();
      attachmentGeneration.current += 1;
      importGeneration.current += 1;
      for (const image of imagesRef.current) URL.revokeObjectURL(image.previewUrl);
      imagesRef.current = [];
    },
    [],
  );

  useEffect(() => {
    if (!initialDraft) return;
    let alive = true;
    const generation = attachmentGeneration.current;
    readDraftAttachmentsForRepo(initialDraft.repo_path, initialDraft.slug)
      .then((saved) => {
        if (!alive || generation !== attachmentGeneration.current) return;
        const restored: PastedImage[] = [];
        try {
          for (const image of saved.images) {
            const bytes = Uint8Array.from(atob(image.bytes), (character) => character.charCodeAt(0));
            const file = new File([bytes], image.name, { type: image.mime_type });
            restored.push({ id: crypto.randomUUID(), file, name: image.name, previewUrl: URL.createObjectURL(file), previewUnavailable: false });
          }
        } catch (error) {
          for (const image of restored) URL.revokeObjectURL(image.previewUrl);
          throw error;
        }
        // Pasting or adding paths while the read is pending must not be lost.
        updateImages([...restored, ...imagesRef.current]);
        setAttachments((current) => [...new Set([...saved.entries, ...current])]);
        setDraftAttachmentsReady(true);
      })
      .catch((error) => {
        if (alive && generation === attachmentGeneration.current) setDraftAttachmentsError(`Couldn't load draft attachments: ${error}`);
      });
    return () => {
      alive = false;
    };
  }, [initialDraft?.repo_path, initialDraft?.slug]);

  const onPasteImage = (event: React.ClipboardEvent<HTMLTextAreaElement | HTMLInputElement>) => {
    if (creatingRef.current) return;
    const { added, errors, hasImage } = stagePastedImages(event.clipboardData, imagesRef.current);
    if (!hasImage) return;
    if (!event.clipboardData.getData("text/plain")) event.preventDefault();
    setPasteErrors(errors);
    if (added.length) {
      dirtyRef.current = true;
      updateImages([...imagesRef.current, ...added]);
    }
  };

  useEffect(() => {
    const t = window.setTimeout(() => titleRef.current?.focus(), 40);
    return () => window.clearTimeout(t);
  }, []);

  // The opening toast clears on the first frame. Catalog and settings fill in after that.
  useEffect(() => {
    onOpenedRef.current();
  }, []);

  useEffect(() => {
    repoRef.current = repoPath;
    starSaveRequest.current += 1;
    starSavePending.current = false;
    setStarSaving(false);
    setStarError("");
  }, [repoPath]);

  useEffect(() => {
    let alive = true;
    const request = ++branchRequest.current;
    const selected = baseRefRef.current;
    setBranchesLoading(true);
    setBranchError("");
    taskSourceBranchesForRepo(repoPath, selected)
      .then((snapshot) => {
        if (!alive || request !== branchRequest.current) return;
        branchSnapshotRequest.current = request;
        setStartingBranches(snapshot);
        if (selected === null) {
          const initial = snapshot.head.kind === "detached" ? snapshot.head.oid : snapshot.head.full_ref;
          baseRefRef.current = initial;
          setBaseRef(initial);
        }
        setBranchesLoading(false);
      })
      .catch((error) => {
        if (!alive || request !== branchRequest.current) return;
        setBranchError(String(error));
        setBranchesLoading(false);
        setStartingBranches(null);
      });
    return () => {
      alive = false;
    };
  }, [repoPath, branchRevision]);

  const invalidateStartingBranches = (reset: boolean) => {
    branchRequest.current += 1;
    setStartingBranches(null);
    setBranchesLoading(true);
    setBranchError("");
    if (reset) {
      baseRefRef.current = null;
      setBaseRef(null);
    }
    setBranchRevision((revision) => revision + 1);
  };

  useEffect(() => {
    const refresh = () => {
      if (!creatingRef.current && !starSavePending.current) setCatalogRevision((revision) => revision + 1);
    };
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);

  useEffect(() => {
    let alive = true;
    const request = ++targetRequest.current;
    const preferenceSnapshot = preferenceVersion.current;
    const initializePicker = catalogRepoRef.current !== repoPath;
    if (initializePicker) {
      setErr(null);
      setCatalogError(null);
    }
    setCatalogLoading(true);
    if (initializePicker) setSelectedSource(null);
    Promise.all([readEffectiveConfig(repoPath), listPlaybookCatalog(repoPath), ipc.accountStatus().catch(() => null)])
      .then(async ([c, catalog, account]) => {
        if (!alive || request !== targetRequest.current) return;
        setDraftAutosave(c.defaults.draft_autosave !== false);
        const preferences = catalog.diagnostics.some((item) => item.code === "picker_preferences") ? undefined : catalog.picker_preferences;
        const orderedPlaybooks = orderPlaybookCandidates(catalog.candidates, preferences);
        setPlaybooks(catalog.candidates);
        if (preferenceSnapshot === preferenceVersion.current) setPickerPreferences(preferences);
        if (initializePicker) {
          setPlaybookQuery("");
        }
        const resolvedDefaultModel = vinculumDefaultModel(c.defaults) || (account?.signedIn ? "alinery/DeepSeek-V4.1-Flash" : "");
        setProductModel(vinculumDefaultModel(c.defaults));
        setDefaultModel(resolvedDefaultModel);
        setCatalogError(
          catalog.diagnostics.length ? { msg: "Some playbook sources could not be loaded.", detail: catalog.diagnostics.map((diagnostic) => diagnostic.message).join("\n") } : null,
        );
        const configured = catalog.candidates.find((item) => samePlaybookRef(item.source.reference, c.defaults.playbook));
        const starred = starredPlaybookKeys(preferences);
        const firstStarred =
          configured && configured.diagnostics.length === 0
            ? orderedPlaybooks.find((item) => item.diagnostics.length === 0 && starred.has(playbookRefKey(item.source.reference)))?.source.reference
            : undefined;
        const choice = initialTargetLoaded.current
          ? selectedPlaybookRef.current
          : initialDraft
            ? initialDraft.playbook_ref
            : (initialPlaybook ?? firstStarred ?? c.defaults.playbook);
        const candidate = catalog.candidates.find((item) => samePlaybookRef(item.source.reference, choice));
        setPlaybook(choice ?? null);
        setPlaybookNeedsReselection(!candidate || candidate.diagnostics.length > 0);
        if (!initialTargetLoaded.current) {
          initialTargetLoaded.current = true;
          setModel(initialDraft?.launch_defaults?.model ?? resolvedDefaultModel);
          setModelNeedsReselection(false);
        }
        catalogRepoRef.current = repoPath;
        setCatalogLoading(false);
        if (initialDraft && initialDraft.repo_path === repoPath && !ticketLoaded.current) {
          try {
            const raw = await readArtifactText(repoPath, initialDraft.slug, "00-ticket.md");
            if (!alive || request !== targetRequest.current) return;
            // The composer emits the heading exactly once and always after the description,
            // so the occurrence nearest the end is the machine-written one.
            const marker = "\n## Evidence & Pointers\n";
            const cut = raw.lastIndexOf(marker);
            const body = cut >= 0 ? raw.slice(0, cut) : raw;
            const evidenceText = cut >= 0 ? raw.slice(cut + marker.length).trim() : "";
            const lines = body.trim().split("\n");
            setDesc(lines[0]?.startsWith("#") ? lines.slice(1).join("\n").replace(/^\n+/, "").trimEnd() : body.trim());
            setEvidence(evidenceText);
            ticketLoaded.current = true;
          } catch {
            // no ticket yet
          }
        }
      })
      .catch((e) => {
        if (alive && request === targetRequest.current) {
          setCatalogLoading(false);
          setPlaybookNeedsReselection(true);
          setCatalogError({ msg: "Couldn't load repository settings.", detail: String(e) });
        }
      });
    return () => {
      alive = false;
    };
  }, [repoPath, catalogRevision]);

  useEffect(() => {
    let alive = true;
    if (!playbook || playbookNeedsReselection) {
      setSelectedSource(null);
      setSourceLoading(false);
      return;
    }
    if (catalogLoading) return;
    setSelectedSource((current) => (current && samePlaybookRef(current.source.reference, playbook) ? current : null));
    setSourceError("");
    setSourceLoading(true);
    readPlaybook(playbook, repoPath)
      .then((source) => {
        if (!alive || !samePlaybookRef(source.source.reference, playbook)) return;
        setSelectedSource(source);
        setSourceLoading(false);
        if (resetAutoAdvance.current) {
          setAutoAdvance(source.definition.step.filter((step) => step.auto_advance_default).map((step) => step.key));
          resetAutoAdvance.current = false;
        } else {
          const stepKeys = new Set(source.definition.step.map((step) => step.key));
          setAutoAdvance((current) => current.filter((key) => stepKeys.has(key)));
        }
      })
      .catch((error) => {
        if (alive) {
          setSelectedSource(null);
          setSourceLoading(false);
          setSourceError(String(error));
        }
      });
    return () => {
      alive = false;
    };
  }, [repoPath, playbook, catalogLoading, playbookNeedsReselection, catalogRevision]);

  useEffect(() => {
    if (!selectedSource) setWorkflowPreviewOpen(false);
  }, [selectedSource]);

  useEffect(() => {
    if (!selectedSource) return;
    setStepModels((current) => {
      const next = persistedStepModels(selectedSource, current, model, productModel);
      const currentKeys = Object.keys(current);
      const nextKeys = Object.keys(next);
      if (currentKeys.length === nextKeys.length && nextKeys.every((key) => current[key] === next[key])) return current;
      return next;
    });
  }, [selectedSource, model, productModel]);

  const onStepModelChange = (stepKey: string, value: string) => {
    dirtyRef.current = true;
    const step = selectedSource?.definition.step.find((item) => item.key === stepKey);
    const inherited = step
      ? stepModelDisplay({
          stepModel: step.model,
          playbookDefaultModel: selectedSource?.definition.default_model ?? "",
          taskModel: model,
          productModel,
          override: undefined,
        }).value
      : "";
    const trimmed = value.trim();
    setStepModels((current) => {
      const next = { ...current };
      if (!trimmed || trimmed === inherited) delete next[stepKey];
      else next[stepKey] = trimmed;
      return next;
    });
  };
  // Debounced draft write — only after user edit and when setting is on.
  useEffect(() => {
    if (!draftAttachmentsReady || !draftAutosave || !dirtyRef.current || creatingRef.current || taskMutationGuard.currentKind() || !validCap) return;
    const n = name.trim();
    if (!n || !playbook || !harness) return;
    const target = repoPath;
    const generation = draftWriteGeneration.current;
    const savePending = () => {
      pendingDraftSave.current = null;
      if (!dirtyRef.current || creatingRef.current || taskMutationGuard.currentKind() || generation !== draftWriteGeneration.current) return;
      const save = draftSaveInFlightRef.current
        .then(async () => {
          if (creatingRef.current || taskMutationGuard.currentKind() || generation !== draftWriteGeneration.current) return;
          const savedImages = await Promise.all(images.map(async (image) => ({ name: image.name, bytes: await encodeImage(image.file), mime_type: image.file.type })));
          if (creatingRef.current || taskMutationGuard.currentKind() || generation !== draftWriteGeneration.current) return;
          const t = await writeDraftForRepo({
            repoPath: target,
            draftSlug: draftIdentities.current.get(target) ?? "",
            name: n,
            description: restoreLinearImageUrls(desc, linearImages),
            evidence,
            linearId,
            githubIssue,
            playbook,
            harness,
            model,
            autoAdvance,
            stepModels: persistedStepModels(selectedSource, stepModels, model, productModel),
            maxLiveSessions: cap,
            branchName: branchName.trim(),
            worktreeName: worktreeName.trim(),
            taskSlug,
            draftBaseRef: baseRef,
            draftAttachments: { entries: attachments, images: savedImages },
          });
          draftIdentities.current.set(target, t.slug);
          setDraftOrigins((origins) =>
            origins.some((origin) => origin.repoPath === target && origin.slug === t.slug) ? origins : [...origins, { repoPath: target, slug: t.slug }],
          );
          if (repoRef.current === target) setDraftSlug(t.slug);
        })
        .catch((e) => {
          if (repoRef.current === target) setErr({ msg: "Couldn't save the draft.", detail: String(e) });
        });
      draftSaveInFlightRef.current = save;
    };
    pendingDraftSave.current = savePending;
    const handle = window.setTimeout(savePending, 400);
    return () => {
      window.clearTimeout(handle);
      if (pendingDraftSave.current === savePending) pendingDraftSave.current = null;
    };
  }, [
    repoPath,
    name,
    desc,
    evidence,
    images,
    attachments,
    draftAttachmentsReady,
    linearImages,
    linearId,
    githubIssue,
    playbook,
    harness,
    model,
    autoAdvance,
    branchName,
    worktreeName,
    baseRef,
    taskSlug,
    draftAutosave,
    maxLiveSessions,
    mutationKind,
    stepModels,
    productModel,
    selectedSource,
  ]);

  // onDragDropEvent carries `paths` on "enter" and "drop" only, and "enter" fires first —
  // so the highlight predicate is enter||over, not drop.
  useEffect(() => {
    let alive = true;
    const un = ipc.getCurrentWebview().onDragDropEvent((event) => {
      if (!alive || creatingRef.current) return;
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
      dirtyRef.current = true;
      setAttachments((cur) => [...new Set([...cur, ...paths])]);
    });
    return () => {
      alive = false;
      un.then((f) => f());
    };
  }, []);

  const sourceReady = selectedSource !== null && samePlaybookRef(selectedSource.source.reference, playbook) && !catalogLoading && !sourceLoading && !playbookNeedsReselection;
  const currentHead = startingBranches?.head;
  const branchOptions =
    startingBranches?.branches.map((branch) => ({
      value: branch.full_ref,
      label: `${branch.name}${currentHead?.kind === "branch" && currentHead.full_ref === branch.full_ref ? " — current" : ""}`,
    })) ?? [];
  if (currentHead?.kind === "detached") branchOptions.push({ value: currentHead.oid, label: `Detached HEAD · ${currentHead.oid.slice(0, 12)}` });
  const savedDetached = startingBranches?.selected;
  if (savedDetached?.available && /^[a-fA-F0-9]{40}$|^[a-fA-F0-9]{64}$/.test(savedDetached.base_ref) && !branchOptions.some((option) => option.value === savedDetached.base_ref)) {
    branchOptions.push({ value: savedDetached.base_ref, label: `Selected detached commit · ${savedDetached.base_ref.slice(0, 12)}` });
  }
  const startingBranchReady =
    !branchesLoading && !branchError && branchSnapshotRequest.current === branchRequest.current && baseRef !== null && branchOptions.some((option) => option.value === baseRef);
  const unavailableBranchLabel =
    currentHead?.kind === "unborn" && currentHead.full_ref === baseRef ? `${currentHead.name} — no commits` : `${baseRef || "(empty saved source)"} — unavailable`;
  const startingBranchProblem = branchesLoading
    ? "Loading starting branches…"
    : branchError
      ? `Couldn't read starting branches: ${branchError}`
      : !startingBranchReady
        ? currentHead?.kind === "unborn" && !branchOptions.length
          ? "Make an initial commit before creating a task."
          : "Choose an available committed starting branch."
        : "";
  const create = () => {
    if (!draftAttachmentsReady || importingRef.current || clearingRef.current || branchSnapshotRequest.current !== branchRequest.current) return;
    const n = name.trim();
    if (!n || !taskSlug || !sourceReady || !selectedSource || !startingBranchReady || baseRef === null || modelNeedsReselection || !validCap) return;
    if (creatingRef.current) {
      taskMutationGuard.refuseIfBusy();
      return;
    }
    // A create or duplicate already running owns the slot; refuse rather than queue.
    if (!taskMutationGuard.claim("create")) return;
    creatingRef.current = true;
    draftWriteGeneration.current += 1;
    attachmentGeneration.current += 1;
    importGeneration.current += 1;
    dirtyRef.current = false;
    const target = repoPath;
    const capturedBaseRef = baseRef;
    const capturedPaths = attachments;
    const capturedImages = imagesRef.current;
    flushSync(() => {
      onBusy("create");
      setErr(null);
    });
    let provisioningRequested = false;
    let resultReceived = false;
    afterPaint()
      .then(() => draftSaveInFlightRef.current)
      .then(async () => {
        const prepared = await prepareTaskAttachments(target, capturedPaths);
        const encodedImages: TaskAttachment[] = [];
        for (const image of capturedImages) {
          encodedImages.push({ name: image.name, bytes: await encodeImage(image.file) });
        }
        provisioningRequested = true;
        return createTaskForRepo({
          repoPath: target,
          request: {
            ...prepared,
            attachments: [...linearImages.map(({ name, bytes }) => ({ name, bytes })), ...prepared.attachments, ...encodedImages],
            attachment_errors: [...linearImageErrors, ...prepared.attachment_errors],
            draft_slug: draftIdentities.current.get(target) || undefined,
            name: n,
            description: desc,
            evidence,
            linear_id: linearId,
            github_issue: githubIssue,
            related_tasks: initialDraft?.related_tasks ?? [],
            playbook: { reference: selectedSource.source.reference, source: selectedSource.source_text },
            launch_defaults: { harness, model },
            auto_advance_steps: autoAdvance,
            step_models: persistedStepModels(selectedSource, stepModels, model, productModel),
            max_live_sessions: cap,
            start,
            branch_name: branchName.trim() || undefined,
            base_ref: capturedBaseRef,
            worktree_name: worktreeName.trim() || undefined,
            requested_slug: taskSlug,
          },
        });
      })
      .then(async (result) => {
        resultReceived = true;
        setCreated({ ...result, repoPath: target });
        if (result.creation !== "ready" || !result.task || result.start === "failed" || result.errors.length) {
          toast.error(`Task creation needs attention: ${result.errors.map((error) => error.message).join("; ") || "Inspect the creation result."}`);
        } else {
          toast.success("Task created");
        }
        if (result.creation === "ready" && result.task) {
          const origins = [...draftOrigins, ...Array.from(draftIdentities.current, ([originRepo, slug]) => ({ repoPath: originRepo, slug }))];
          for (const origin of origins) {
            void deleteDraftForRepo(origin.repoPath, origin.slug).catch(() => {
              // Deletion is draft-only; a promoted task is never removed.
            });
          }
          if (result.start !== "failed" && result.errors.length === 0 && !result.attachment_errors?.length) {
            await onCreated({ ...result, repoPath: target });
          }
        }
      })
      .catch((e) => {
        if (resultReceived) {
          toast.error(`Couldn't open the task: ${e}`);
          setErr({ msg: "Couldn't open the task.", detail: String(e) });
        } else if (e instanceof TaskRefused) {
          creatingRef.current = false;
          dirtyRef.current = true;
          toast.error(`Couldn't create the task: ${e.message}`);
          setErr({ msg: "Couldn't create the task. Nothing was created.", detail: e.message });
        } else if (provisioningRequested) {
          // A lost reply can follow durable provisioning. Never blindly retry it.
          toast.error(`Creation outcome is unknown. Inspect the repository before creating another task: ${e}`);
          setErr({ msg: "Creation outcome is unknown. Inspect the repository before creating another task.", detail: String(e) });
        } else {
          creatingRef.current = false;
          dirtyRef.current = true;
          toast.error(`Couldn't prepare task attachments. No creation was requested: ${e}`);
          setErr({ msg: "Couldn't prepare task attachments. No creation was requested.", detail: String(e) });
        }
      })
      .finally(() => {
        taskMutationGuard.release();
        onBusy(null);
      });
  };

  const addAttachmentEntries = (raw: string) => {
    if (creatingRef.current) return;
    const next = raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!next.length) return;
    dirtyRef.current = true;
    setAttachments((cur) => [...new Set([...cur, ...next])]);
    setAttachmentDraft("");
  };

  const pickAttachments = () => {
    if (creatingRef.current) return;
    const generation = attachmentGeneration.current;
    ipc
      .pickAttachmentFilesDialog()
      .then((paths) => {
        if (creatingRef.current || generation !== attachmentGeneration.current) return;
        if (paths.length) {
          dirtyRef.current = true;
          setAttachments((cur) => [...new Set([...cur, ...paths])]);
        }
      })
      .catch((e) => {
        if (!creatingRef.current && generation === attachmentGeneration.current) setErr({ msg: "Couldn't add attachments.", detail: String(e) });
      });
  };

  const importLinear = () => {
    const r = ref.trim();
    if (!r || creatingRef.current || clearingRef.current) return;
    const target = repoPath;
    const generation = ++importGeneration.current;
    importingRef.current = true;
    setImporting(true);
    setErr(null);
    draftWriteGeneration.current += 1;
    // Import populates fields without marking dirty — no draft until user edits.
    dirtyRef.current = false;
    ipc
      .importLinearForRepo(target, r)
      .then((t) => {
        if (generation !== importGeneration.current) return;
        setName(t.title);
        if (!slugEdited) setTaskSlug(slugifyTaskName(t.title));
        setDesc(t.description);
        setLinearId(t.identifier);
        setGithubIssue("");
        setLinearImages(t.images);
        setLinearImageErrors(t.image_errors);
        dirtyRef.current = false;
      })
      .catch((e) => {
        if (generation === importGeneration.current) setErr({ msg: "Couldn't import the Linear ticket.", detail: String(e) });
      })
      .finally(() => {
        if (generation === importGeneration.current) {
          importingRef.current = false;
          setImporting(false);
        }
      });
  };

  const importGitHub = (reference = ref) => {
    const r = reference.trim();
    if (!r || creatingRef.current || clearingRef.current) return;
    const target = repoPath;
    const generation = ++importGeneration.current;
    importingRef.current = true;
    draftWriteGeneration.current += 1;
    dirtyRef.current = false;
    setImporting(true);
    setErr(null);
    importGithubIssue(target, r)
      .then((i) => {
        if (generation !== importGeneration.current) return;
        setLinearId("");
        setLinearImages([]);
        setLinearImageErrors([]);
        setName(i.title);
        if (!slugEdited) setTaskSlug(slugifyTaskName(i.title));
        setDesc(i.description);
        setGithubIssue(i.reference);
        dirtyRef.current = false;
      })
      .catch((e) => {
        if (generation === importGeneration.current) setErr({ msg: "Couldn't import the GitHub issue or pull request.", detail: String(e) });
      })
      .finally(() => {
        if (generation === importGeneration.current) {
          importingRef.current = false;
          setImporting(false);
        }
      });
  };

  const selectPlaybook = (reference: PlaybookRef) => {
    dirtyRef.current = true;
    resetAutoAdvance.current = true;
    setSelectedSource(null);
    setPlaybook(reference);
    setPlaybookNeedsReselection(false);
    setAutoAdvance([]);
    setModel(defaultModel);
    setModelNeedsReselection(false);
  };

  // Searching offers community playbooks too, without sending what is typed: the first keystroke fetches the library's
  // listing (no query), and the filter runs here. The library being unreachable is not an error: the installed playbooks
  // are still the whole picker, and the next search (after the box is cleared) tries again.
  // ponytail: the newest COMMUNITY_PAGES pages only; a library larger than that needs a local index or a consented server search.
  const searching = playbookQuery.trim() !== "";
  useEffect(() => {
    if (!searching || communityCatalog) return;
    let live = true;
    void (async () => {
      const found: CommunitySummary[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < COMMUNITY_PAGES; page += 1) {
        const reply: CommunityPlaybookPage | undefined = await ipc.listCommunityPlaybooks(cursor ? { cursor } : {});
        found.push(...(reply?.playbooks ?? []));
        cursor = reply?.nextCursor ?? null;
        if (!cursor) break;
      }
      if (live) setCommunityCatalog({ playbooks: found, more: cursor !== null });
    })().catch(() => {});
    return () => {
      live = false;
    };
  }, [searching, communityCatalog]);

  // What this repository already has from the library, read from its daemon (no network).
  useEffect(() => {
    if (!repoPath) return;
    let live = true;
    listCommunityImports({ repoPath })
      .then((registry) => {
        if (live) setCommunityRegistry(registry);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [repoPath, catalogRevision]);

  const downloadCommunityPlaybook = async (item: CommunitySummary) => {
    setCommunityBusy(item.id);
    setCommunityError("");
    const result = await importCommunityPlaybook({ id: item.id, repoPath, overwrite: false, global: true });
    setCommunityBusy(null);
    if (result.kind === "saved") {
      selectPlaybook(result.reference);
      setDownloadedKeys((keys) => [...keys, playbookRefKey(result.reference)]);
      setCatalogRevision((revision) => revision + 1);
    } else if (result.kind === "already_downloaded") setCatalogRevision((revision) => revision + 1);
    else if (result.kind === "needs_account") setCommunityError("Sign in to download community playbooks. The Playbook Library can sign you in.");
    else if (result.kind === "conflict") setCommunityError(`You already have a playbook named ${result.localKey}. Download ${item.title} from the Playbook Library to replace it.`);
    else if (result.kind === "invalid") setCommunityError(`${item.title} did not validate: ${result.diagnostics.map((diagnostic) => diagnostic.message).join(" ")}`);
    else setCommunityError(result.message);
  };

  const togglePlaybookStar = async (reference: PlaybookRef) => {
    if (!pickerPreferences || catalogLoading || starSavePending.current || creatingRef.current) return;
    const owner = repoPath;
    const request = ++starSaveRequest.current;
    const next = withPlaybookStar(pickerPreferences, reference, !starredPlaybookKeys(pickerPreferences).has(playbookRefKey(reference)));
    preferenceVersion.current += 1;
    starSavePending.current = true;
    setStarSaving(true);
    setStarError("");
    try {
      await savePlaybookPickerPreferences(next, owner);
      if (repoRef.current === owner && starSaveRequest.current === request) setPickerPreferences(next);
    } catch (error) {
      if (repoRef.current === owner && starSaveRequest.current === request) setStarError(`Couldn't save starred playbooks: ${String(error)}`);
    } finally {
      if (repoRef.current === owner && starSaveRequest.current === request) {
        preferenceVersion.current += 1;
        starSavePending.current = false;
        setStarSaving(false);
      }
    }
  };

  const selectRepo = (nextRepo: string) => {
    if (nextRepo === repoPath || clearingRef.current || creatingRef.current) return;
    importGeneration.current += 1;
    importingRef.current = false;
    invalidateStartingBranches(true);
    repoRef.current = nextRepo;
    dirtyRef.current = false;
    setRepoPath(nextRepo);
    setDraftSlug(draftIdentities.current.get(nextRepo) ?? "");
    setImporting(false);
    setErr(null);
  };

  const clearDraft = () => {
    if (creatingRef.current || clearingRef.current) return;
    clearingRef.current = true;
    importGeneration.current += 1;
    importingRef.current = false;
    setImporting(false);
    setClearing(true);
    const slug = draftSlug;
    draftWriteGeneration.current += 1;
    const reset = () => {
      attachmentGeneration.current += 1;
      setDraftAttachmentsReady(true);
      setDraftAttachmentsError("");
      invalidateStartingBranches(true);
      for (const image of imagesRef.current) URL.revokeObjectURL(image.previewUrl);
      updateImages([]);
      setLinearImages([]);
      setLinearImageErrors([]);
      setPasteErrors([]);
      dirtyRef.current = false;
      setDraftSlug("");
      setName("");
      setTaskSlug("");
      setSlugEdited(false);
      setDesc("");
      setEvidence("");
      setAttachments([]);
      setAttachmentDraft("");
      draftIdentities.current.delete(repoPath);
      setCreated(null);
      setErr(null);
      setMode("inline");
      setRef("");
      setLinearId("");
      setGithubIssue("");
      setBranchName("");
      setWorktreeName("");
      setPlaybook(null);
      setSelectedSource(null);
      setAutoAdvance([]);
      setStepModels({});
      setModel("");
      setPlaybookNeedsReselection(false);
      setModelNeedsReselection(false);
    };
    const target = repoPath;
    setErr(null);
    dirtyRef.current = false;
    draftSaveInFlightRef.current
      .then(() => {
        const storedSlug = draftIdentities.current.get(target) ?? slug;
        if (storedSlug) return deleteDraftForRepo(target, storedSlug);
      })
      .then(() => {
        setDraftOrigins((origins) => origins.filter((origin) => origin.repoPath !== target || origin.slug !== slug));
        reset();
      })
      .catch((e) => {
        if (repoRef.current === target) setErr({ msg: "Couldn't clear the draft.", detail: String(e) });
      })
      .finally(() => {
        clearingRef.current = false;
        setClearing(false);
      });
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (!workflowPreviewOpen && e.key === "Enter" && (e.metaKey || e.ctrlKey)) create();
  };

  // Why the create button is unavailable — shown beside it, not hidden in a tooltip.
  const createBlockedReason = !name.trim()
    ? "Type a task name first."
    : !validCap
      ? "Maximum live sessions must be a positive whole number no greater than 4294967295."
      : playbookNeedsReselection
        ? "The selected or configured playbook is unavailable or invalid. Choose a valid scoped playbook."
        : modelNeedsReselection
          ? "Select a model available in this repository."
          : !sourceReady
            ? sourceError || "Select a playbook and wait for its validated source."
            : startingBranchProblem;

  const starredKeys = starredPlaybookKeys(pickerPreferences);
  const pageError = err ?? catalogError;
  // One matcher for installed and community playbooks, so a download moves between the two lists and never out of both.
  const needle = playbookQuery.trim().toLowerCase();
  const matches = (...fields: (string | null | undefined)[]) => fields.join(" ").toLowerCase().includes(needle);
  const publishers = new Map(communityRegistry.imports.map((item) => [`${item.localScope}/${item.localKey}`, item.label]));
  const visiblePlaybooks = orderPlaybookCandidates(playbooks, pickerPreferences).filter((item) => {
    const identity = playbookRefKey(item.source.reference);
    return downloadedKeys.includes(identity) || matches(item.title, item.description, identity, publishers.get(identity));
  });
  const communityHave = new Set([...communityRegistry.imports.filter((item) => !item.localMissing).map((item) => item.id), ...communityRegistry.published.map((item) => item.id)]);
  const communityMatches =
    searching && communityCatalog
      ? communityCatalog.playbooks.filter((item) => !communityHave.has(item.id) && matches(item.title, item.description, item.playbookKey, item.label))
      : [];

  return (
    <div className="createpage createpage-with-preview" onKeyDown={onKey}>
      <div className="create-body">
        <div className="create-form-panel">
          <div className="createform createform-page">
            <h1 className="create-title">New task</h1>
            <div className="create-repository-source">
              <label className="create-field">
                <span>Repository</span>
                <select className="field-input" value={repoPath} disabled={creating || clearing || creatingRef.current} onChange={(e) => selectRepo(e.target.value)}>
                  {knownRepos.map((repo) => (
                    <option key={repo} value={repo}>
                      {repo}
                    </option>
                  ))}
                </select>
              </label>
              <div className="create-source-field">
                <label className="create-field">
                  <span>Starting branch</span>
                  <select
                    className="field-input"
                    value={baseRef ?? ""}
                    disabled={branchesLoading || !!branchError || creating || clearing || creatingRef.current}
                    onChange={(event) => {
                      if (creatingRef.current || clearingRef.current || branchesLoading || branchError || branchSnapshotRequest.current !== branchRequest.current) return;
                      const next = event.target.value;
                      if (!branchOptions.some((option) => option.value === next)) return;
                      dirtyRef.current = true;
                      baseRefRef.current = next;
                      setBaseRef(next);
                    }}
                  >
                    {baseRef === null && (
                      <option value="" disabled>
                        {branchesLoading ? "Loading…" : "Choose a branch"}
                      </option>
                    )}
                    {baseRef !== null && !branchOptions.some((option) => option.value === baseRef) && (
                      <option value={baseRef} disabled>
                        {unavailableBranchLabel}
                      </option>
                    )}
                    {branchOptions.map((option) => (
                      <option key={option.value} value={option.value}>
                        {option.label}
                      </option>
                    ))}
                  </select>
                </label>
                {branchError && (
                  <button
                    type="button"
                    className="btn ghost"
                    aria-label="Retry starting branches"
                    disabled={branchesLoading || creating || clearing || creatingRef.current}
                    onClick={() => {
                      if (creatingRef.current || clearingRef.current || branchesLoading || !branchError) return;
                      invalidateStartingBranches(false);
                    }}
                  >
                    Retry
                  </button>
                )}
              </div>
            </div>
            {startingBranchProblem && (
              <div className="hint create-source-hint" role="status">
                {startingBranchProblem}
              </div>
            )}
            <div className="modes">
              {(["inline", "github", "linear"] as const).map((m) => (
                <button
                  type="button"
                  key={m}
                  className={`tab${mode === m ? " on" : ""}`}
                  onClick={() => {
                    setMode(m);
                    if (m !== "linear") setLinearId("");
                    if (m !== "github") setGithubIssue("");
                  }}
                >
                  {m === "inline" ? "Write task" : m === "github" ? "GitHub" : "Linear"}
                </button>
              ))}
            </div>
            {mode === "linear" && (
              <div className="crow">
                <input
                  className="field-input grow"
                  value={ref}
                  onChange={(e) => setRef(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && importLinear()}
                  placeholder="Linear ticket id or URL (e.g. ENG-123)…"
                />
                <button type="button" className="btn ghost small" disabled={importing} onClick={importLinear}>
                  {importing ? "Importing…" : "Import"}
                </button>
              </div>
            )}
            {mode === "github" && (
              <div className="crow">
                <input
                  className="field-input grow"
                  value={ref}
                  onChange={(e) => {
                    setRef(e.target.value);
                    setGithubIssue("");
                  }}
                  onKeyDown={(e) => e.key === "Enter" && importGitHub()}
                  placeholder={importing ? "Importing GitHub issue or pull request…" : "GitHub issue or pull request URL, owner/repo#123, or #123…"}
                />
                <button type="button" className="btn ghost small" disabled={importing || !ref.trim()} onClick={() => importGitHub()}>
                  {importing ? "Importing…" : "Import"}
                </button>
              </div>
            )}
            <label className="create-field">
              <span>Task name</span>
              <input
                ref={titleRef}
                className="field-input title"
                value={name}
                onChange={(e) => {
                  dirtyRef.current = true;
                  const next = e.target.value;
                  setName(next);
                  if (!slugEdited) setTaskSlug(slugifyTaskName(next));
                }}
                onKeyDown={(e) => e.key === "Enter" && create()}
                placeholder="New task name…"
              />
            </label>
            <label className="create-field">
              <span>Description</span>
              <textarea
                className="field-input description"
                rows={7}
                value={desc}
                onPaste={onPasteImage}
                onChange={(e) => {
                  dirtyRef.current = true;
                  setDesc(e.target.value);
                }}
                placeholder="Describe the feature / ticket — the original impetus every phase session reads (optional)…"
              />
            </label>
            <section className="create-disclosure">
              <h3>Additional context</h3>
              <div className="create-disclosure-body">
                <label className="create-field">
                  <span>Evidence / pointers</span>
                  <textarea
                    className="field-input"
                    rows={4}
                    value={evidence}
                    onPaste={onPasteImage}
                    onChange={(e) => {
                      dirtyRef.current = true;
                      setEvidence(e.target.value);
                    }}
                    placeholder="Logs, stack traces, repro steps, links — appended to the ticket every session reads (optional)…"
                  />
                </label>
                <div className={`create-field attachments-field${dropping ? " dropping" : ""}`}>
                  <span>Attachments</span>
                  <div className="crow">
                    <input
                      className="field-input grow"
                      value={attachmentDraft}
                      disabled={creatingRef.current}
                      onPaste={onPasteImage}
                      onChange={(e) => {
                        if (!creatingRef.current) setAttachmentDraft(e.target.value);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          addAttachmentEntries(attachmentDraft);
                        }
                      }}
                      placeholder="Paste file paths or http(s) URLs, comma-separated…"
                    />
                    <button className="btn ghost small" type="button" disabled={creatingRef.current} onClick={pickAttachments}>
                      Add files…
                    </button>
                  </div>
                  {attachments.map((entry) => (
                    <div key={entry} className="attachment-row">
                      <span className="attachment-row-name" title={entry}>
                        {entry}
                      </span>
                      <button
                        className="btn ghost small"
                        type="button"
                        disabled={creatingRef.current}
                        aria-label={`Remove ${entry}`}
                        onClick={() => {
                          if (creatingRef.current) return;
                          dirtyRef.current = true;
                          setAttachments((cur) => cur.filter((x) => x !== entry));
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                  {linearImages.map((image) => (
                    <div key={image.name} className="attachment-row">
                      <span className="attachment-row-name" title={image.source_url}>
                        {image.name}
                      </span>
                      <button
                        className="btn ghost small"
                        type="button"
                        disabled={creatingRef.current}
                        aria-label={`Remove ${image.name}`}
                        onClick={() => {
                          if (creatingRef.current) return;
                          dirtyRef.current = true;
                          setDesc((current) => restoreLinearImageUrls(current, [image]));
                          setLinearImages((current) => current.filter((item) => item.name !== image.name));
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                  {linearImageErrors.map((error) => (
                    <InlineStatus key={error} tone="warning">
                      {error}
                    </InlineStatus>
                  ))}
                  {images.map((image) => (
                    <div key={image.id} className="attachment-row">
                      {image.previewUnavailable ? (
                        <span className="hint">Preview unavailable</span>
                      ) : (
                        <img
                          className="attachment-thumbnail"
                          src={image.previewUrl}
                          alt={`Preview of ${image.name}`}
                          onError={() => updateImages(imagesRef.current.map((item) => (item.id === image.id ? { ...item, previewUnavailable: true } : item)))}
                        />
                      )}
                      <span className="attachment-row-name" title={image.name}>
                        {image.name}
                      </span>
                      <span>
                        {image.file.size >= 1024 * 1024
                          ? `${(image.file.size / (1024 * 1024)).toFixed(1)} MiB`
                          : image.file.size >= 1024
                            ? `${(image.file.size / 1024).toFixed(1)} KiB`
                            : `${image.file.size} B`}
                      </span>
                      <button
                        className="btn ghost small"
                        type="button"
                        disabled={creatingRef.current}
                        aria-label={`Remove ${image.name}`}
                        onClick={() => {
                          if (creatingRef.current) return;
                          URL.revokeObjectURL(image.previewUrl);
                          updateImages(imagesRef.current.filter((item) => item.id !== image.id));
                          dirtyRef.current = true;
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                  {pasteErrors.length > 0 && <InlineStatus tone="error">{pasteErrors.join("\n")}</InlineStatus>}
                  {!draftAttachmentsReady && (
                    <InlineStatus tone={draftAttachmentsError ? "error" : "warning"}>{draftAttachmentsError || "Loading draft attachments…"}</InlineStatus>
                  )}
                  <div className="hint">Paste images in Description, Evidence / pointers, or Attachments. Pasted images are saved with the draft when autosave is enabled.</div>
                  <div className="hint">
                    Local files are copied into the task. Attachment URLs are recorded, never fetched. Linear description images download on import. Drop files anywhere on this
                    form.
                  </div>
                </div>
              </div>
            </section>
            <section className="create-disclosure">
              <h3>
                Steering settings
                {!!selectedSource?.definition.step.length && (
                  <small>
                    {selectedSource.definition.step.length} {selectedSource.definition.step.length === 1 ? "step" : "steps"} ·{" "}
                    {selectedSource.definition.step.filter((step) => autoAdvance.includes(step.key)).length} continue automatically
                  </small>
                )}
              </h3>
              <div className="create-disclosure-body">
                <label className="create-field task-default-model">
                  <span>Task Default Model</span>
                  <ModelInput
                    harness="vinculum"
                    repoPath={repoPath}
                    ariaLabel="Task Default Model"
                    value={model}
                    onChange={(v) => {
                      dirtyRef.current = true;
                      setModel(v);
                      setModelNeedsReselection(false);
                    }}
                    onOpenPicker={() => setPicking("task")}
                  />
                  {modelNeedsReselection && <InlineStatus tone="error">Select a model available in this repository.</InlineStatus>}
                </label>
              </div>
              {!!selectedSource?.definition.step.length && (
                <div className="step-model-list">
                  <div className="step-model-head">
                    <span>Step</span>
                    <span>Step model / source</span>
                    <span>Then</span>
                  </div>
                  {selectedSource.definition.step.map((step) => {
                    const hasDestination = stepHasDestination(selectedSource.definition.step, step);
                    const automatic = autoAdvance.includes(step.key);
                    const display = stepModelDisplay({
                      stepModel: step.model,
                      playbookDefaultModel: selectedSource.definition.default_model,
                      taskModel: model,
                      productModel,
                      override: stepModels[step.key],
                    });
                    return (
                      <div key={step.key} className="step-model-row">
                        <span className="create-continuation-label">{step.title}</span>
                        <div className="step-model-control" data-label="Step model / source">
                          <ModelInput
                            harness="vinculum"
                            repoPath={repoPath}
                            prefillRemembered={false}
                            placeholder="Inherits"
                            ariaLabel={`${step.title} model`}
                            value={display.value}
                            onChange={(value) => onStepModelChange(step.key, value)}
                            onOpenPicker={() => setPicking(step.key)}
                          />
                          {display.source && display.source !== "task-default" && (
                            <span className={`step-model-badge${display.source === "override" ? " is-override" : ""}`}>{STEP_MODEL_CAPTION[display.source]}</span>
                          )}
                        </div>
                        <div className="step-continuation-control">
                          {hasDestination ? (
                            // "then" carries the timing: the row reads "<step>, then wait for me".
                            <div className="create-continuation-choices" role="group" aria-label={step.title}>
                              <span className="step-then">then</span>
                              {[true, false].map((value) => (
                                <button
                                  key={String(value)}
                                  type="button"
                                  aria-pressed={automatic === value}
                                  disabled={creating || clearing || creatingRef.current}
                                  onClick={() => {
                                    if (automatic === value) return;
                                    dirtyRef.current = true;
                                    setAutoAdvance((cur) => (value ? [...cur, step.key] : cur.filter((key) => key !== step.key)));
                                  }}
                                >
                                  <span className="create-continuation-check" aria-hidden="true">
                                    {automatic === value ? "✓" : ""}
                                  </span>
                                  {value ? "Continue automatically" : "Wait for me"}
                                </button>
                              ))}
                            </div>
                          ) : (
                            <span className="create-continuation-complete">Playbook complete</span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
            {picking && (
              <ProviderSetupDialog
                mode="manual"
                initialTab="models"
                unsignedOpensAccounts
                repo={repoPath}
                onPick={(next) => {
                  dirtyRef.current = true;
                  if (picking === "task") {
                    setModel(next);
                    setModelNeedsReselection(false);
                  } else if (picking) {
                    onStepModelChange(picking, next);
                  }
                }}
                onClose={() => setPicking(null)}
              />
            )}
            <section className="create-disclosure">
              <h3>Workspace settings</h3>
              <div className="create-disclosure-body">
                <div className="create-workspace-names">
                  <label className="create-field">
                    <span>Task slug</span>
                    <input
                      className="field-input"
                      value={taskSlug}
                      onChange={(e) => {
                        dirtyRef.current = true;
                        const next = slugifyTaskName(e.target.value);
                        setTaskSlug(next);
                        setSlugEdited(next !== slugifyTaskName(name));
                      }}
                      placeholder="task-slug"
                    />
                  </label>
                  <label className="create-field">
                    <span>New task branch</span>
                    <input
                      className="field-input worktree-input"
                      value={branchName}
                      onChange={(e) => {
                        dirtyRef.current = true;
                        setBranchName(e.target.value);
                      }}
                      placeholder="Automatic"
                    />
                  </label>
                  <label className="create-field">
                    <span>Worktree folder</span>
                    <input
                      className="field-input worktree-input"
                      value={worktreeName}
                      onChange={(e) => {
                        dirtyRef.current = true;
                        setWorktreeName(e.target.value);
                      }}
                      placeholder="Automatic"
                    />
                  </label>
                </div>
                <div className="hint">The slug names the task folder. A blank branch or worktree folder is named automatically.</div>
                <div className="create-workspace-run">
                  <label className="create-field create-field-inline">
                    <span>Maximum live sessions</span>
                    <input
                      className="field-input"
                      type="number"
                      min="1"
                      max="4294967295"
                      step="1"
                      value={maxLiveSessions}
                      onChange={(event) => {
                        dirtyRef.current = true;
                        setMaxLiveSessions(event.target.value);
                      }}
                    />
                  </label>
                  <Checkbox checked={start} onChange={setStart} label="Start eligible sessions after creation" />
                </div>
              </div>
            </section>
            {created && (
              <section aria-label="Creation result" ref={resultRef}>
                <InlineStatus tone={created.creation === "partial" || created.start === "failed" ? "warning" : "info"}>
                  Creation: {created.creation}. Start: {created.start}.
                </InlineStatus>
                {created.errors.map((error) => (
                  <InlineStatus key={`${error.stage}:${error.code}:${error.message}`} tone="error" detail={error.code}>
                    {error.stage}: {error.message}
                  </InlineStatus>
                ))}
                {created.attachment_errors?.map((error) => (
                  <InlineStatus key={error} tone="warning">
                    {error}
                  </InlineStatus>
                ))}
                {created.sessions.map((session) => (
                  <button className="btn ghost" type="button" key={session.id} disabled={!created.task} onClick={() => onCreated({ ...created, selectedSessionId: session.id })}>
                    Open session {session.id}
                  </button>
                ))}
                {created.executions.map((execution) => (
                  <div key={execution.id}>
                    {execution.candidate.step_key}: {execution.lifecycle}
                    {execution.error ? ` — ${execution.error}` : ""}
                  </div>
                ))}
                {!created.task && <InlineStatus tone="warning">No task identity was returned. Inspect the repository before trying again.</InlineStatus>}
              </section>
            )}
          </div>
        </div>
        <aside className="create-preview-panel" aria-labelledby="create-playbook-title">
          <div className="artifacthead playbook-picker-header">
            <div className="artifacttitle" id="create-playbook-title">
              Playbook
            </div>
            {draftSlug ? <span className="pill">Draft</span> : null}
            <PlaybookLibraryLink className="small playbook-browse-action" />
          </div>
          <div className="playbook-panel-controls">
            <CollectionSearch
              label="playbooks"
              query={playbookQuery}
              onQueryChange={(query) => {
                setPlaybookQuery(query);
                setDownloadedKeys([]);
                setCommunityError("");
              }}
              className="playbook-search"
            />
            {starError && <InlineStatus tone="error">{starError}</InlineStatus>}
            <div className="playbook-picker" role="radiogroup" aria-label="Choose playbook" ref={pickerRef}>
              {visiblePlaybooks.length > 0 ? (
                visiblePlaybooks.map((item) => {
                  const identity = playbookRefKey(item.source.reference);
                  const selected = samePlaybookRef(playbook, item.source.reference);
                  const starred = starredKeys.has(identity);
                  // The selected playbook's definition is loaded; any other card lists the steps the catalog sent.
                  const loaded = selected ? selectedSource : null;
                  const cardSteps = loaded?.definition.step ?? item.steps ?? [];
                  return (
                    <div className={`playbook-picker-card${selected ? " selected" : ""}${item.diagnostics.length ? " invalid" : ""}`} key={identity}>
                      <label className={`playbook-option${selected ? " selected" : ""}`}>
                        <input
                          checked={selected}
                          disabled={creating || catalogLoading || item.diagnostics.length > 0}
                          className="playbook-option-input"
                          name="create-playbook"
                          aria-label={`${item.title ?? item.source.reference.key} — ${identity}`}
                          aria-describedby={`create-playbook-description-${identity}`}
                          onChange={() => selectPlaybook(item.source.reference)}
                          type="radio"
                          value={identity}
                        />
                        {item.steps && <PlaybookRingMark steps={item.steps} />}
                        <span className="playbook-option-content">
                          <span className="playbook-option-title">{item.title ?? item.source.reference.key}</span>
                          <span className="playbook-option-meta">
                            <span className="pill">{item.source.reference.scope}</span>
                            {starred && samePlaybookRef(item.source.reference, RECOMMENDED_PLAYBOOK) && <span>Recommended</span>}
                          </span>
                          {item.diagnostics.map((diagnostic) => (
                            <span key={`${diagnostic.code}:${diagnostic.field}:${diagnostic.line}:${diagnostic.message}`}>{diagnostic.message}</span>
                          ))}
                        </span>
                        <span aria-hidden="true" className="playbook-option-indicator" />
                      </label>
                      <button
                        type="button"
                        className="playbook-star-button"
                        aria-label={`${starred ? "Unstar" : "Star"} ${item.title ?? item.source.reference.key}`}
                        title={`${starred ? "Unstar" : "Star"} ${item.title ?? item.source.reference.key}`}
                        aria-pressed={starred}
                        disabled={!pickerPreferences || starSaving || catalogLoading || creating}
                        onKeyDown={(event) => event.stopPropagation()}
                        onClick={() => void togglePlaybookStar(item.source.reference)}
                      >
                        <Star size={16} strokeWidth={1.5} fill={starred ? "currentColor" : "none"} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="playbook-details-toggle"
                        aria-label={`${item.title ?? item.source.reference.key} details`}
                        title="Details"
                        aria-expanded={expandedPlaybook === identity}
                        aria-controls={`create-playbook-details-${identity}`}
                        onClick={() => setExpandedPlaybook((current) => (current === identity ? null : identity))}
                      >
                        <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                      <div className="playbook-card-details" id={`create-playbook-details-${identity}`} data-open={expandedPlaybook === identity || undefined}>
                        <p className="playbook-option-description" id={`create-playbook-description-${identity}`}>
                          {item.description}
                        </p>
                        {cardSteps.length > 0 && (
                          <section className="playbook-card-overview" aria-label={loaded ? `${item.title ?? loaded.definition.title} workflow preview` : undefined}>
                            <ul className="playbook-process-list">
                              {cardSteps.map((step) => (
                                <li key={step.key}>
                                  <span>{step.title}</span>
                                  {step.inputs.some((input) => input.mode === "each") && <span className="playbook-process-parallel">Parallel</span>}
                                </li>
                              ))}
                            </ul>
                            <div className="playbook-card-process">
                              <span>
                                {cardSteps.length} {cardSteps.length === 1 ? "step" : "steps"}
                                {cardSteps.some((step) => step.inputs.some((input) => input.mode === "each")) && " · Parallel work"}
                              </span>
                              {loaded && (
                                <button className="btn ghost small" type="button" onClick={() => setWorkflowPreviewOpen(true)}>
                                  View workflow
                                </button>
                              )}
                            </div>
                          </section>
                        )}
                      </div>
                    </div>
                  );
                })
              ) : (
                <div className="playbook-empty">
                  {playbookQuery
                    ? communityMatches.length
                      ? "No installed playbooks match."
                      : "No matching playbooks."
                    : "No installed playbooks. Browse the Playbook Library to find one."}
                </div>
              )}
            </div>
            {communityMatches.length > 0 && (
              <section className="playbook-picker" aria-label="Community playbooks you have not downloaded">
                <div className="playbook-community-heading">Community · not downloaded</div>
                {communityMatches.map((item) => {
                  const identity = `community:${item.id}`;
                  return (
                    <div className="playbook-picker-card playbook-community-card" key={item.id}>
                      <div className="playbook-option">
                        <PlaybookRingMark steps={placeholderSteps(item.stepCount)} />
                        <span className="playbook-option-content">
                          <span className="playbook-option-title">{item.title}</span>
                          <span className="playbook-option-meta">
                            <span className="pill playbook-community-pill">community</span>
                            <span>by {item.label}</span>
                          </span>
                        </span>
                      </div>
                      <button
                        type="button"
                        className="btn ghost small playbook-community-download"
                        aria-label={`Download ${item.title} from the community library`}
                        disabled={communityBusy !== null || creating || catalogLoading}
                        onClick={() => void downloadCommunityPlaybook(item)}
                      >
                        <Download size={14} strokeWidth={1.75} aria-hidden="true" />
                        {communityBusy === item.id ? "Downloading…" : "Download"}
                      </button>
                      <button
                        type="button"
                        className="playbook-details-toggle"
                        aria-label={`${item.title} details`}
                        title="Details"
                        aria-expanded={expandedPlaybook === identity}
                        aria-controls={`create-playbook-details-${identity}`}
                        onClick={() => setExpandedPlaybook((current) => (current === identity ? null : identity))}
                      >
                        <ChevronDown size={14} strokeWidth={1.75} aria-hidden="true" />
                      </button>
                      <div className="playbook-card-details" id={`create-playbook-details-${identity}`} data-open={expandedPlaybook === identity || undefined}>
                        <p className="playbook-option-description">{item.description}</p>
                        <div className="playbook-card-process">
                          <span>
                            {item.stepCount} {item.stepCount === 1 ? "step" : "steps"} · Download to see the workflow
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </section>
            )}
            {searching && communityCatalog?.more && (
              <div className="playbook-community-heading">Only the newest community playbooks are searched here. The Playbook Library has the rest.</div>
            )}
            {communityError && <InlineStatus tone="error">{communityError}</InlineStatus>}
            {playbookNeedsReselection && <InlineStatus tone="error">The selected or configured playbook is unavailable or invalid. Choose a valid scoped playbook.</InlineStatus>}
            {sourceError && <InlineStatus tone="error">{sourceError}</InlineStatus>}
          </div>
        </aside>
      </div>
      <footer className="create-footer">
        <div className="create-footer-status">
          {creating && <InlineStatus tone="info">Creating New Task… You can keep using Alinery while the worktree is set up.</InlineStatus>}
          {pageError && (
            <InlineStatus tone="error" detail={pageError.detail}>
              {pageError.msg}
            </InlineStatus>
          )}
          {!created && createBlockedReason && !creating && <span className="hint">{createBlockedReason}</span>}
        </div>
        <div className="create-actions">
          {created ? (
            <button className="btn" type="button" disabled={!created.task} onClick={() => onCreated(created)}>
              Open task
            </button>
          ) : (
            <button
              type="button"
              className="btn"
              disabled={!draftAttachmentsReady || creating || clearing || importing || creatingRef.current || !!createBlockedReason || !taskSlug}
              onClick={create}
            >
              {creating ? "Creating…" : "Create task"}
            </button>
          )}
          {draftSlug ? (
            <button className="btn ghost" disabled={creating || clearing || creatingRef.current} onClick={clearDraft} type="button">
              {clearing ? "Clearing draft…" : "Clear draft"}
            </button>
          ) : null}
          <button type="button" className="btn ghost" onClick={onCancel}>
            Cancel
          </button>
        </div>
      </footer>
      {workflowPreviewOpen && selectedSource && (
        <Dialog className="create-playbook-dialog" ariaLabel={`${selectedSource.definition.title} workflow`} onClose={() => setWorkflowPreviewOpen(false)}>
          <div className="create-playbook-dialog-header">
            <div>
              <h2>{selectedSource.definition.title}</h2>
              <p>{selectedSource.definition.description}</p>
            </div>
            <button className="btn ghost small" type="button" onClick={() => setWorkflowPreviewOpen(false)}>
              Close
            </button>
          </div>
          <PlaybookGraph title={selectedSource.definition.title} steps={selectedSource.definition.step} variant="definition" />
        </Dialog>
      )}
    </div>
  );
}
