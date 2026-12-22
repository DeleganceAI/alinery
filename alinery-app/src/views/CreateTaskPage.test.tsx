import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { StrictMode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Webview } from "../ipc";
import * as taskMutationGuard from "../taskMutationGuard";
import { mockIpc } from "../test/mockIpc";
import type {
  BoardTask,
  Config,
  CreateTaskResult,
  DraftAttachments,
  LinearTicket,
  PickerPreferences,
  PlaybookCatalog,
  PlaybookRef,
  PreparedTaskAttachments,
  ScopedPlaybook,
  TargetedCreateResult,
  Task,
  TaskAttachment,
  TaskSourceBranches,
} from "../types";
import { CreateTaskPage, stepModelDisplay } from "./CreateTaskPage";

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
};

const sources: ScopedPlaybook[] = [
  { scope: "bundled", key: "superdevelop", title: "SuperDevelop" },
  { scope: "global", key: "superdevelop", title: "Global SuperDevelop" },
  { scope: "repo", key: "superdevelop", title: "Repository SuperDevelop" },
  { scope: "bundled", key: "one-shot", title: "One-shot" },
].map(({ scope, key, title }) => ({
  source: { reference: { scope, key } as PlaybookRef, path: null },
  source_text: `exact ${scope}/${key} source\r\n`,
  modified_at_ms: null,
  definition: {
    version: 2,
    key,
    title,
    description: `${title} instructions`,
    default_model: "",
    default_harness: "vinculum",
    preamble: "",
    section_order: ["build"],
    step: [
      {
        key: "build",
        title: "Build",
        short: "",
        inputs: [],
        outputs: [{ path: "result.md" }],
        model: "",
        harness: "",
        is_coding_step: true,
        auto_advance_default: false,
        prompt: "Build it.",
      },
    ],
  },
}));
const catalog: PlaybookCatalog = {
  candidates: [
    ...sources.map((source) => ({
      source: source.source,
      title: source.definition.title,
      description: source.definition.description,
      modified_at_ms: null,
      diagnostics: [],
    })),
    {
      source: { reference: { scope: "repo", key: "broken" }, path: "/repo/.alinery/playbooks/broken/playbook.md" },
      title: "Broken",
      description: "",
      modified_at_ms: null,
      diagnostics: [{ code: "invalid", message: "Overlapping output producers", line: 4, field: "outputs", severity: "error" }],
    },
  ],
  picker_preferences: { order: [], entries: [] },
  diagnostics: [],
};
const readyReply = {
  task: { slug: "new-task", name: "New task" } as Task,
  sessions: [],
  executions: [],
  creation: "ready",
  start: "not_requested",
  errors: [],
} satisfies CreateTaskResult;

const draftTask: BoardTask = {
  name: "Draft task",
  slug: "stable-draft",
  requested_slug: "final-task",
  repo_path: "/repo",
  playbook: "",
  playbook_ref: { scope: "bundled", key: "superdevelop" },
  auto_advance: [],
  draft: true,
  branch: "",
  worktree: "",
  has_worktree: false,
  created: 1,
  archived: false,
  pr_url: "",
  linear_id: "",
  github_issue: "",
  session_count: 0,
  playbook_title: "SuperDevelop",
  playbook_steps: [],
  updated: 1,
  current_phase: "",
  current_step_title: "",
  latest_session_title: "",
  latest_session_column_key: "",
  current_column_key: "",
  current_column_title: "",
};

const readEffectiveConfig = vi.hoisted(() =>
  vi.fn(
    async () =>
      ({
        defaults: { harness: "claude", model: "", playbook: { scope: "bundled", key: "superdevelop" }, draft_autosave: true },
      }) as Config,
  ),
);

const taskSourceBranchesForRepo = vi.hoisted(() => vi.fn<(repoPath: string, selectedBaseRef?: string | null) => Promise<TaskSourceBranches>>());

vi.mock("../ipc", () =>
  mockIpc({
    connectionStatuses: vi.fn(async () => []),
    getCurrentWebview: vi.fn(() => ({ onDragDropEvent: async () => () => {} }) as unknown as Webview),
  }),
);

const communitySync = vi.hoisted(() => ({
  listCommunityImports: vi.fn<typeof import("../sync/community").listCommunityImports>(async () => ({ imports: [], published: [] })),
  importCommunityPlaybook: vi.fn<typeof import("../sync/community").importCommunityPlaybook>(),
}));
vi.mock("../sync/community", () => communitySync);
vi.mock("../recommendedPlaybook", async () => (await import("../test/recommendedPlaybook")).recommendedPlaybookFixture());

const listModels = vi.hoisted(() => vi.fn(async () => [] as string[]));
// The model list is the daemon's ProviderService (sync/providers), not ipc.
vi.mock("../sync/providers", () => ({ listModels }));
// The source branches are the daemon's GitService (sync/git), not ipc.
vi.mock("../sync/git", () => ({ taskSourceBranchesForRepo }));
// The import's repository facts (origin URL, token override) come from the daemon (sync/imports.test.ts); here the request is what the page sends.
vi.mock("../sync/imports", async () => ({
  importGithubIssue: async (repo: string, reference: string) => (await import("../ipc")).importGithubForRepo(repo, reference, null, null),
}));

// The playbook library is the daemon's PlaybookService (sync/playbooks), not ipc.
type PlaybookReads = typeof import("../sync/playbooks");
const playbookReads = vi.hoisted(() => ({
  listPlaybookCatalog: vi.fn<PlaybookReads["listPlaybookCatalog"]>(),
  readPlaybook: vi.fn<PlaybookReads["readPlaybook"]>(),
  savePlaybookPickerPreferences: vi.fn<PlaybookReads["savePlaybookPickerPreferences"]>(),
}));
vi.mock("../sync/playbooks", async (actual) => ({ ...(await actual<typeof import("../sync/playbooks")>()), ...playbookReads }));

// The task writes live in sync/tasks (the daemon's TaskService, DraftService and BlobService), not in ipc.
type TaskWrites = typeof import("../sync/tasks");
const taskWrites = vi.hoisted(() => ({
  createTaskForRepo: vi.fn<TaskWrites["createTaskForRepo"]>(),
  writeDraftForRepo: vi.fn<TaskWrites["writeDraftForRepo"]>(),
  readDraftAttachmentsForRepo: vi.fn<TaskWrites["readDraftAttachmentsForRepo"]>(),
  deleteDraftForRepo: vi.fn<TaskWrites["deleteDraftForRepo"]>(),
  prepareTaskAttachments: vi.fn<TaskWrites["prepareTaskAttachments"]>(async () => ({ attachments: [], attachment_urls: [], attachment_errors: [] })),
}));
vi.mock("../sync/tasks", async (actual) => ({ ...(await actual<typeof import("../sync/tasks")>()), ...taskWrites }));
// Creating a task must not create or start a session on its own: those are the daemon's SessionService.
const sessionWrites = vi.hoisted(() => ({ createSession: vi.fn(), startSession: vi.fn() }));
vi.mock("../sync/sessions", async (actual) => ({ ...(await actual<typeof import("../sync/sessions")>()), ...sessionWrites }));

// The saved ticket a draft carries is read through BlobService.
const artifactReads = vi.hoisted(() => ({ readArtifactText: vi.fn<(repo: string, slug: string, name: string) => Promise<string>>() }));
vi.mock("../sync/artifacts", async (actual) => ({ ...(await actual<typeof import("../sync/artifacts")>()), ...artifactReads }));

vi.mock("../sync/settings", async (actual) => ({ ...(await actual<typeof import("../sync/settings")>()), readEffectiveConfig }));

import * as ipc from "../ipc";

// The loading toast is how the form proves work started, and the guard refuses a
// concurrent mutation through this same module, so both are asserted from these spies.
const toastSpies = vi.hoisted(() => {
  return { toast: vi.fn(), loading: vi.fn(), success: vi.fn(), error: vi.fn() };
});
vi.mock("../toast", () => ({
  Toast: () => null,
  toast: Object.assign(toastSpies.toast, {
    loading: toastSpies.loading,
    success: toastSpies.success,
    error: toastSpies.error,
  }),
}));

beforeEach(() => {
  vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  readEffectiveConfig.mockResolvedValue({
    defaults: { harness: "claude", model: "", playbook: { scope: "bundled", key: "superdevelop" }, draft_autosave: true },
  } as Config);
  taskSourceBranchesForRepo.mockReset().mockImplementation(async (_repoPath: string, selectedBaseRef?: string | null) => ({
    branches: [
      { full_ref: "refs/heads/main", name: "main" },
      { full_ref: "refs/heads/release", name: "release" },
    ],
    head: { kind: "branch", full_ref: "refs/heads/main", name: "main" },
    selected: selectedBaseRef == null ? null : { base_ref: selectedBaseRef, available: ["refs/heads/main", "refs/heads/release"].includes(selectedBaseRef) },
  }));
  vi.mocked(playbookReads.listPlaybookCatalog).mockImplementation(async () => structuredClone(catalog));
  vi.mocked(ipc.accountStatus).mockResolvedValue({ signedIn: false, email: null, plan: null, paid: false, unavailable: false });
  vi.mocked(playbookReads.readPlaybook).mockImplementation(async (reference) => {
    const source = sources.find((item) => item.source.reference.scope === reference.scope && item.source.reference.key === reference.key);
    if (!source) throw new Error(`Unknown test playbook: ${reference.scope}/${reference.key}`);
    return structuredClone(source);
  });
  vi.mocked(taskWrites.createTaskForRepo).mockResolvedValue(readyReply);
  vi.mocked(playbookReads.savePlaybookPickerPreferences).mockReset().mockResolvedValue(undefined);
  vi.mocked(taskWrites.writeDraftForRepo)
    .mockReset()
    .mockResolvedValue({ slug: "draft-storage" } as Task);
  vi.mocked(taskWrites.readDraftAttachmentsForRepo).mockReset().mockResolvedValue({ entries: [], images: [] });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  taskMutationGuard.release();
});

describe("provider imports", () => {
  it("does not inspect providers while opening the task form", async () => {
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);

    await screen.findByRole("radiogroup", { name: "Choose playbook" });

    expect(ipc.connectionStatuses).not.toHaveBeenCalled();
    expect(listModels).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Initial harness")).toBeNull();
    expect(screen.queryByLabelText("Harness")).toBeNull();
    expect(screen.getByRole("button", { name: "GitHub" })).toBeDefined();
    expect(screen.getByRole("button", { name: "Linear" })).toBeDefined();
  });
});

describe("a goal picked in onboarding or on an empty board", () => {
  it("opens the form with the goal's title and description filled in", async () => {
    // Imported here: a top-level import loads ../ipc before its mock factory's helper exists.
    const { ONBOARDING_GOALS } = await import("../onboarding");
    for (const goal of ONBOARDING_GOALS) {
      const view = render(
        <CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} initialPlaybook={goal.reference} initialPreset={goal.preset} onCancel={() => {}} onCreated={() => {}} />,
      );
      await screen.findByRole("radiogroup", { name: "Choose playbook" });
      expect(screen.getByLabelText("Task name"), goal.title).toHaveProperty("value", goal.preset.name);
      expect(screen.getByLabelText("Description"), goal.title).toHaveProperty("value", goal.preset.description);
      view.unmount();
    }
  });
});

describe("GitHub imports", () => {
  it("preserves edited fields when an import fails", async () => {
    vi.mocked(ipc.importGithubForRepo).mockRejectedValue(new Error("request failed"));
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);

    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Existing name" } });
    fireEvent.change(screen.getByPlaceholderText(/Describe the feature/), { target: { value: "Existing description" } });
    fireEvent.click(screen.getByRole("button", { name: "GitHub" }));
    const reference = screen.getByPlaceholderText("GitHub issue or pull request URL, owner/repo#123, or #123…");
    fireEvent.change(reference, { target: { value: "owner/repo#9" } });
    fireEvent.click(screen.getByRole("button", { name: "Import" }));

    await screen.findByText("Couldn't import the GitHub issue or pull request.");
    expect(screen.getByPlaceholderText("New task name…")).toHaveProperty("value", "Existing name");
    expect(screen.getByPlaceholderText(/Describe the feature/)).toHaveProperty("value", "Existing description");
  });

  it("imports a pasted GitHub URL from the visible action", async () => {
    vi.mocked(ipc.importGithubForRepo).mockResolvedValue({
      reference: "bitcoin/bitcoin#35761",
      title: "Imported Bitcoin issue",
      description: "Opening body and comments",
    });
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: "GitHub" }));
    const reference = screen.getByPlaceholderText("GitHub issue or pull request URL, owner/repo#123, or #123…");
    fireEvent.change(reference, { target: { value: "https://github.com/bitcoin/bitcoin/issues/35761" } });
    fireEvent.click(screen.getByRole("button", { name: "Import" }));

    await waitFor(() => expect(screen.getByPlaceholderText("New task name…")).toHaveProperty("value", "Imported Bitcoin issue"));
    expect(screen.getByPlaceholderText(/Describe the feature/)).toHaveProperty("value", "Opening body and comments");
  });

  it("populates the same fields without dirtying the draft until a user edit", async () => {
    vi.mocked(ipc.importGithubForRepo).mockResolvedValue({
      reference: "owner/repo#2",
      title: "Imported title",
      description: "Imported description",
    });
    vi.mocked(taskWrites.writeDraftForRepo).mockResolvedValue({
      slug: "imported-title",
    } as Task);
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);

    fireEvent.click(screen.getByRole("button", { name: "GitHub" }));
    const reference = await screen.findByPlaceholderText("GitHub issue or pull request URL, owner/repo#123, or #123…");
    fireEvent.change(reference, { target: { value: "owner/repo#2" } });
    fireEvent.click(screen.getByRole("button", { name: "Import" }));

    await waitFor(() => expect(screen.getByPlaceholderText("New task name…")).toHaveProperty("value", "Imported title"));
    expect(screen.getByPlaceholderText(/Describe the feature/)).toHaveProperty("value", "Imported description");
    expect(ipc.importGithubForRepo).toHaveBeenCalledWith("/repo", "owner/repo#2", null, null);
    await new Promise<void>((resolve) => setTimeout(resolve, 450));
    expect(taskWrites.writeDraftForRepo).not.toHaveBeenCalled();

    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Edited title" } });
    await waitFor(() => expect(taskWrites.writeDraftForRepo).toHaveBeenCalled(), { timeout: 1_000 });
    expect(taskWrites.writeDraftForRepo).toHaveBeenCalledWith(
      expect.objectContaining({
        repoPath: "/repo",
        name: "Edited title",
        description: "Imported description",
        githubIssue: "owner/repo#2",
        harness: "vinculum",
      }),
    );
  });

  it("ignores an import response after the selected repository changes", async () => {
    let resolveImport!: (issue: { reference: string; title: string; description: string }) => void;
    const deferred = new Promise<{ reference: string; title: string; description: string }>((resolve) => {
      resolveImport = resolve;
    });
    vi.mocked(ipc.importGithubForRepo).mockReturnValue(deferred);
    render(<CreateTaskPage activeRepo="/repo-a" knownRepos={["/repo-a", "/repo-b"]} onCancel={() => {}} onCreated={() => {}} />);

    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Repository B state" } });
    fireEvent.click(screen.getByRole("button", { name: "GitHub" }));
    const reference = screen.getByPlaceholderText("GitHub issue or pull request URL, owner/repo#123, or #123…");
    fireEvent.change(reference, { target: { value: "owner/repo#9" } });
    fireEvent.keyDown(reference, { key: "Enter" });
    fireEvent.change(screen.getByRole("combobox", { name: "Repository" }), { target: { value: "/repo-b" } });
    resolveImport({ reference: "owner/repo#9", title: "Stale title", description: "Stale description" });

    await waitFor(() => expect(ipc.importGithubForRepo).toHaveBeenCalledWith("/repo-a", "owner/repo#9", null, null));
    expect(screen.getByPlaceholderText("New task name…")).toHaveProperty("value", "Repository B state");
    expect(screen.getByPlaceholderText(/Describe the feature/)).not.toHaveProperty("value", "Stale description");
  });
});

describe("scoped playbook selection", () => {
  it("features and virtually stars the recommended playbook without writing preferences", async () => {
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: "SuperDevelop workflow preview" });
    expect(screen.getAllByRole("radio")[0]).toHaveProperty("value", "bundled/superdevelop");
    expect(screen.getByRole("button", { name: "Unstar SuperDevelop" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("Recommended")).toBeTruthy();
    expect(screen.getAllByRole("radio")).toHaveLength(5);
    expect(screen.queryByRole("combobox", { name: "Show installed playbooks" })).toBeNull();
    expect(playbookReads.savePlaybookPickerPreferences).not.toHaveBeenCalled();
  });

  it("persists stars and explicit unstars across refresh without changing the selection or draft", async () => {
    let saved: PickerPreferences = structuredClone(catalog.picker_preferences);
    vi.mocked(playbookReads.listPlaybookCatalog).mockImplementation(async () => ({ ...structuredClone(catalog), picker_preferences: structuredClone(saved) }));
    vi.mocked(playbookReads.savePlaybookPickerPreferences).mockImplementation(async (preferences) => {
      saved = structuredClone(preferences);
    });
    const view = render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: "SuperDevelop workflow preview" });
    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Keep my draft" } });
    fireEvent.change(screen.getByPlaceholderText(/Describe the feature/), { target: { value: "Keep this context" } });
    fireEvent.click(screen.getByRole("button", { name: "Star One-shot" }));
    await screen.findByRole("button", { name: "Unstar One-shot" });
    expect(playbookReads.savePlaybookPickerPreferences).toHaveBeenLastCalledWith(
      expect.objectContaining({ entries: expect.arrayContaining([expect.objectContaining({ reference: sources[3].source.reference, preferred: true })]) }),
      "/repo",
    );
    fireEvent.click(screen.getByRole("button", { name: "Unstar SuperDevelop" }));
    await screen.findByRole("button", { name: "Star SuperDevelop" });
    expect(saved.entries).toContainEqual(expect.objectContaining({ reference: sources[0].source.reference, preferred: false }));
    expect(screen.getAllByRole("radio")[0]).toHaveProperty("value", "bundled/one-shot");
    fireEvent.focus(window);
    await waitFor(() => expect(playbookReads.listPlaybookCatalog).toHaveBeenCalledTimes(2));
    await screen.findByRole("region", { name: "SuperDevelop workflow preview" });
    expect(screen.getByRole("button", { name: "Star SuperDevelop" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("button", { name: "Unstar One-shot" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("radio", { name: "SuperDevelop — bundled/superdevelop" })).toHaveProperty("checked", true);
    expect(screen.getByPlaceholderText("New task name…")).toHaveProperty("value", "Keep my draft");
    expect(screen.getByPlaceholderText(/Describe the feature/)).toHaveProperty("value", "Keep this context");
    expect(taskWrites.createTaskForRepo).not.toHaveBeenCalled();
    view.unmount();
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: "One-shot workflow preview" });
    expect(screen.getByRole("button", { name: "Star SuperDevelop" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("radio", { name: /One-shot/ })).toHaveProperty("checked", true);
  });

  it("keeps a reopened draft selection while displaying existing stars first", async () => {
    const starred = structuredClone(catalog);
    starred.picker_preferences = {
      order: [sources[3].source.reference],
      entries: [{ reference: sources[3].source.reference, preferred: true, hidden: false, collapsed: false, badge: null, color: null, last_imported_at_ms: null }],
    };
    vi.mocked(playbookReads.listPlaybookCatalog).mockResolvedValue(starred);
    render(<CreateTaskPage initialDraft={draftTask} activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: "SuperDevelop workflow preview" });
    expect(screen.getAllByRole("radio")[0]).toHaveProperty("value", "bundled/one-shot");
    expect(screen.getByRole("radio", { name: "SuperDevelop — bundled/superdevelop" })).toHaveProperty("checked", true);
    expect(screen.getByPlaceholderText("New task name…")).toHaveProperty("value", "Draft task");
    expect(playbookReads.savePlaybookPickerPreferences).not.toHaveBeenCalled();
  });

  it("commits star changes only after success and blocks concurrent writes and focus refreshes", async () => {
    const save = deferred<void>();
    vi.mocked(playbookReads.savePlaybookPickerPreferences).mockReturnValue(save.promise);
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: "SuperDevelop workflow preview" });
    fireEvent.click(screen.getByRole("button", { name: "Star One-shot" }));
    expect(screen.getByRole("button", { name: "Star One-shot" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("button", { name: "Star Global SuperDevelop" })).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: "Star Global SuperDevelop" }));
    fireEvent.focus(window);
    expect(playbookReads.savePlaybookPickerPreferences).toHaveBeenCalledTimes(1);
    expect(playbookReads.listPlaybookCatalog).toHaveBeenCalledTimes(1);
    await act(async () => save.reject(new Error("disk full")));
    expect(screen.getByText(/Couldn't save starred playbooks: Error: disk full/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Star One-shot" })).toHaveProperty("disabled", false);
    expect(screen.getByRole("button", { name: "Star One-shot" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByRole("radio", { name: "SuperDevelop — bundled/superdevelop" })).toHaveProperty("checked", true);
  });

  it("does not apply a pending star save to another repository", async () => {
    const save = deferred<void>();
    vi.mocked(playbookReads.savePlaybookPickerPreferences).mockReturnValue(save.promise);
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo", "/other"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: "SuperDevelop workflow preview" });
    fireEvent.click(screen.getByRole("button", { name: "Star One-shot" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Repository" }), { target: { value: "/other" } });
    await waitFor(() => expect(playbookReads.listPlaybookCatalog).toHaveBeenLastCalledWith("/other"));
    await screen.findByRole("region", { name: "SuperDevelop workflow preview" });
    await act(async () => save.resolve());
    expect(screen.getByRole("button", { name: "Star One-shot" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.queryByRole("button", { name: "Unstar One-shot" })).toBeNull();
    expect(playbookReads.savePlaybookPickerPreferences).toHaveBeenCalledWith(expect.anything(), "/repo");
  });

  it("keeps malformed preferences read-only while allowing explicit playbook selection", async () => {
    const invalid = structuredClone(catalog);
    invalid.diagnostics = [{ code: "picker_preferences", message: "Malformed picker preferences", line: 1, field: "preferences", severity: "error" }];
    vi.mocked(playbookReads.listPlaybookCatalog).mockResolvedValue(invalid);
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: "SuperDevelop workflow preview" });
    expect(screen.getByRole("button", { name: "Star One-shot" })).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: "Star One-shot" }));
    expect(playbookReads.savePlaybookPickerPreferences).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: /One-shot/ }));
    await screen.findByRole("region", { name: "One-shot workflow preview" });
  });

  it("previews actual steps and counts before opening the full workflow", async () => {
    const source = structuredClone(sources[0]);
    source.definition.step = ["Frame the question", "Gather sources", "Read sources", "Synthesize findings", "Review evidence"].map((title, index) => ({
      ...source.definition.step[0],
      key: `step-${index}`,
      title,
      inputs: index === 2 ? [{ path: "sources/*.md", mode: "each" as const }] : [],
      outputs: [{ path: `result-${index}.md` }],
    }));
    vi.mocked(playbookReads.readPlaybook).mockResolvedValue(source);
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    const preview = within(await screen.findByRole("region", { name: "SuperDevelop workflow preview" }));
    // Every step is named, not only the first few.
    const names = preview.getAllByRole("listitem").map((item) => item.textContent);
    expect(names).toHaveLength(5);
    expect(names.slice(0, 3)).toEqual(["Frame the question", "Gather sources", "Read sourcesParallel"]);
    expect(preview.getByText("5 steps · Parallel work")).toBeTruthy();
    expect(preview.getByText("Review evidence")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "SuperDevelop graph" })).toBeNull();
    fireEvent.click(preview.getByRole("button", { name: "View workflow" }));
    const dialog = within(await screen.findByRole("dialog", { name: "SuperDevelop workflow" }));
    const graph = within(dialog.getByRole("region", { name: "SuperDevelop graph" }));
    expect(graph.getByRole("button", { name: "Inspect Review evidence" })).toBeTruthy();
  });

  it.each(["Close", "Escape"])("closes the workflow with %s while preserving the form, selection, and trigger focus", async (method) => {
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: "SuperDevelop workflow preview" });
    const name = screen.getByPlaceholderText("New task name…");
    await waitFor(() => expect(document.activeElement).toBe(name));
    fireEvent.change(name, { target: { value: "Preserved workflow task" } });
    const description = screen.getByPlaceholderText(/Describe the feature/);
    fireEvent.change(description, { target: { value: "Keep the task context" } });
    const trigger = screen.getByRole("button", { name: "View workflow" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "SuperDevelop workflow" });
    if (method === "Close") fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    else {
      fireEvent.keyDown(dialog, { key: "Escape" });
      fireEvent(dialog, new Event("cancel", { bubbles: true, cancelable: true }));
    }
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "SuperDevelop workflow" })).toBeNull());
    expect(name).toHaveProperty("value", "Preserved workflow task");
    expect(description).toHaveProperty("value", "Keep the task context");
    expect(screen.getByRole("radio", { name: "SuperDevelop — bundled/superdevelop" })).toHaveProperty("checked", true);
    expect(document.activeElement).toBe(trigger);
    expect(taskWrites.createTaskForRepo).not.toHaveBeenCalled();
  });

  it.each(["metaKey", "ctrlKey"])("suppresses the create shortcut with %s while inspecting a workflow", async (modifier) => {
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: "SuperDevelop workflow preview" });
    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Inspect before creating" } });
    fireEvent.click(screen.getByRole("button", { name: "View workflow" }));
    const dialog = await screen.findByRole("dialog", { name: "SuperDevelop workflow" });
    fireEvent.keyDown(dialog, { key: "Enter", [modifier]: true });
    expect(taskWrites.createTaskForRepo).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
    fireEvent.keyDown(screen.getByPlaceholderText("New task name…"), { key: "Enter", [modifier]: true });
    await waitFor(() => expect(taskWrites.createTaskForRepo).toHaveBeenCalledTimes(1));
  });

  it.each([false, true])("opens the exact scoped seed first without persisting or creating (preferred: %s)", async (seedPreferred) => {
    const preferred = structuredClone(catalog);
    preferred.picker_preferences = {
      order: [sources[0].source.reference],
      entries: [{ reference: sources[0].source.reference, preferred: true, hidden: false, collapsed: false, badge: null, color: null, last_imported_at_ms: null }],
    };
    if (seedPreferred) preferred.picker_preferences.entries.push({ ...preferred.picker_preferences.entries[0], reference: sources[2].source.reference });
    vi.mocked(playbookReads.listPlaybookCatalog).mockResolvedValue(preferred);
    render(<CreateTaskPage initialPlaybook={sources[2].source.reference} activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: "Repository SuperDevelop workflow preview" });
    expect(screen.getByRole("radio", { name: "Repository SuperDevelop — repo/superdevelop" })).toHaveProperty("checked", true);
    expect(screen.getByRole("radio", { name: "SuperDevelop — bundled/superdevelop" })).toHaveProperty("checked", false);
    const displayedOrder = seedPreferred
      ? ["bundled/superdevelop", "repo/superdevelop", "bundled/one-shot", "global/superdevelop", "repo/broken"]
      : ["bundled/superdevelop", "bundled/one-shot", "global/superdevelop", "repo/broken", "repo/superdevelop"];
    expect(screen.getAllByRole("radio").map((radio) => (radio as HTMLInputElement).value)).toEqual(displayedOrder);
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 450));
    });
    expect(playbookReads.savePlaybookPickerPreferences).not.toHaveBeenCalled();
    expect(taskWrites.writeDraftForRepo).not.toHaveBeenCalled();
    expect(taskWrites.createTaskForRepo).not.toHaveBeenCalled();
    expect(sessionWrites.createSession).not.toHaveBeenCalled();
    expect(sessionWrites.startSession).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: "SuperDevelop — bundled/superdevelop" }));
    await screen.findByRole("region", { name: "SuperDevelop workflow preview" });
    expect(screen.getAllByRole("radio").map((radio) => (radio as HTMLInputElement).value)).toEqual(displayedOrder);
    fireEvent.click(screen.getByRole("radio", { name: "Repository SuperDevelop — repo/superdevelop" }));
    await screen.findByRole("region", { name: "Repository SuperDevelop workflow preview" });

    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Seeded task" } });
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await screen.findByRole("button", { name: "Open task" });
    expect(taskWrites.createTaskForRepo).toHaveBeenCalledWith(
      expect.objectContaining({
        request: expect.objectContaining({ playbook: { reference: sources[2].source.reference, source: sources[2].source_text } }),
      }),
    );
  });

  it.each([
    { scope: "global", key: "missing" },
    { scope: "repo", key: "broken" },
  ] as const)("blocks unavailable or invalid seed $scope/$key instead of falling back to the default", async (initialPlaybook) => {
    render(<CreateTaskPage initialPlaybook={initialPlaybook} activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("radio", { name: /One-shot/ });
    expect(screen.getByRole("radio", { name: "SuperDevelop — bundled/superdevelop" })).toHaveProperty("checked", false);
    expect(screen.queryByRole("region", { name: /workflow preview$/ })).toBeNull();
    expect(playbookReads.readPlaybook).not.toHaveBeenCalled();
    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Blocked task" } });
    expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", true);
    fireEvent.keyDown(screen.getByPlaceholderText("New task name…"), { key: "Enter", metaKey: true });
    expect(taskWrites.createTaskForRepo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: /One-shot/ }));
    await screen.findByRole("region", { name: "One-shot workflow preview" });
    expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", false);
  });

  it.each([null, undefined])("does not replace a draft's absent reference (%s) with an explicit seed or repository default", async (playbook_ref) => {
    const initialDraft = { ...draftTask, playbook_ref };
    render(
      <CreateTaskPage
        initialDraft={initialDraft}
        initialPlaybook={sources[2].source.reference}
        activeRepo="/repo"
        knownRepos={["/repo"]}
        onCancel={() => {}}
        onCreated={() => {}}
      />,
    );
    await screen.findByRole("radio", { name: /One-shot/ });
    expect(screen.getAllByRole("radio").every((radio) => !(radio as HTMLInputElement).checked)).toBe(true);
    expect(screen.queryByRole("region", { name: /workflow preview$/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", true);
    fireEvent.keyDown(screen.getByPlaceholderText("New task name…"), { key: "Enter", metaKey: true });
    expect(taskWrites.createTaskForRepo).not.toHaveBeenCalled();
    expect(taskWrites.writeDraftForRepo).not.toHaveBeenCalled();
  });

  it("starts with the first valid starred playbook and expands only the selected card", async () => {
    const preferred = structuredClone(catalog);
    preferred.picker_preferences = {
      order: [sources[3].source.reference, sources[0].source.reference],
      entries: [sources[3], sources[0]].map((source) => ({
        reference: source.source.reference,
        preferred: true,
        hidden: false,
        collapsed: false,
        badge: null,
        color: null,
        last_imported_at_ms: null,
      })),
    };
    vi.mocked(playbookReads.listPlaybookCatalog).mockResolvedValue(preferred);
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: "One-shot workflow preview" });
    const choices = () => screen.getAllByRole("radio").map((radio) => (radio as HTMLInputElement).value);
    expect(choices()).toEqual(["bundled/one-shot", "bundled/superdevelop", "global/superdevelop", "repo/broken", "repo/superdevelop"]);
    expect(screen.getByRole("radio", { name: "One-shot — bundled/one-shot" })).toHaveProperty("checked", true);
    fireEvent.click(screen.getByRole("radio", { name: "SuperDevelop — bundled/superdevelop" }));
    const preview = await screen.findByRole("region", { name: "SuperDevelop workflow preview" });
    expect(screen.queryByRole("region", { name: "One-shot workflow preview" })).toBeNull();
    expect(choices()).toEqual(["bundled/one-shot", "bundled/superdevelop", "global/superdevelop", "repo/broken", "repo/superdevelop"]);
    const card = preview.closest<HTMLElement>(".playbook-picker-card");
    if (!card) throw new Error("Preview must be inside the selected card");
    expect(within(card).getByRole("radio", { name: "SuperDevelop — bundled/superdevelop" })).toHaveProperty("checked", true);
    // The description and the workflow preview stay folded until the person opens Details.
    expect(within(card).getByRole("button", { name: "SuperDevelop details" }).getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(within(card).getByRole("button", { name: "SuperDevelop details" }));
    expect(preview.closest("[data-open]")).toBeTruthy();
    expect(within(preview).getByText("Build")).toBeTruthy();
  });

  it("searches every installed playbook without losing form data or starring a one-task selection", async () => {
    const preferred = structuredClone(catalog);
    preferred.picker_preferences = {
      order: [sources[0].source.reference],
      entries: [{ reference: sources[0].source.reference, preferred: true, hidden: false, collapsed: false, badge: null, color: null, last_imported_at_ms: null }],
    };
    vi.mocked(playbookReads.listPlaybookCatalog).mockResolvedValue(preferred);
    const onCancel = vi.fn();
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={onCancel} onCreated={() => {}} />);
    await screen.findByRole("region", { name: "SuperDevelop workflow preview" });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByPlaceholderText("New task name…")));
    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Preserved draft" } });
    const description = screen.getByPlaceholderText(/Describe the feature/);
    fireEvent.change(description, { target: { value: "Keep this task description" } });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search playbooks" }), { target: { value: "global/superdevelop" } });
    expect(screen.getAllByRole("radio")).toHaveLength(1);
    fireEvent.click(screen.getByRole("radio", { name: /Global SuperDevelop/ }));
    await screen.findByRole("region", { name: "Global SuperDevelop workflow preview" });
    expect(screen.getByRole("searchbox", { name: "Search playbooks" })).toHaveProperty("value", "global/superdevelop");
    expect(screen.getAllByRole("radio")).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Clear playbooks search" }));
    expect(document.activeElement).toBe(screen.getByRole("searchbox", { name: "Search playbooks" }));
    expect(screen.getByRole("searchbox", { name: "Search playbooks" })).toHaveProperty("value", "");
    expect(screen.queryByRole("button", { name: "Clear playbooks search" })).toBeNull();
    expect(screen.getAllByRole("radio").map((radio) => (radio as HTMLInputElement).value)).toEqual([
      "bundled/superdevelop",
      "bundled/one-shot",
      "global/superdevelop",
      "repo/broken",
      "repo/superdevelop",
    ]);
    expect(screen.getByPlaceholderText("New task name…")).toHaveProperty("value", "Preserved draft");
    expect(description).toHaveProperty("value", "Keep this task description");
    expect(playbookReads.savePlaybookPickerPreferences).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search playbooks" }), { target: { value: "no matching workflow" } });
    expect(screen.queryByRole("radio")).toBeNull();
    fireEvent.keyDown(screen.getByRole("searchbox", { name: "Search playbooks" }), { key: "Escape" });
    expect(screen.getByRole("searchbox", { name: "Search playbooks" })).toHaveProperty("value", "");
    expect(onCancel).not.toHaveBeenCalled();
    expect(screen.getAllByRole("radio")).toHaveLength(5);
    expect(screen.getByRole("radio", { name: /Global SuperDevelop/ })).toHaveProperty("checked", true);
  });

  it.each(["metaKey", "ctrlKey"])("does not create a task from the search clear button with %s+Enter", async (modifier) => {
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: "SuperDevelop workflow preview" });
    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Ready to create" } });
    expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", false);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search playbooks" }), { target: { value: "superdevelop" } });
    fireEvent.keyDown(screen.getByRole("button", { name: "Clear playbooks search" }), { key: "Enter", [modifier]: true });
    expect(taskWrites.createTaskForRepo).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByPlaceholderText("New task name…"), { key: "Enter", [modifier]: true });
    await waitFor(() => expect(taskWrites.createTaskForRepo).toHaveBeenCalledTimes(1));
  });

  it("offers community playbooks the repository has not downloaded, marked as community, with a download button", async () => {
    const summary = { id: "pub-new", label: "ada", playbookKey: "parallel-review", title: "Parallel Review", description: "Fan out reviewers.", stepCount: 3 };
    vi.mocked(ipc.listCommunityPlaybooks).mockResolvedValue({
      playbooks: [
        summary,
        { ...summary, id: "pub-have", title: "Parallel Already Here" },
        { ...summary, id: "pub-other", title: "Unrelated", playbookKey: "unrelated", description: "" },
      ],
      nextCursor: null,
    } as Awaited<ReturnType<typeof ipc.listCommunityPlaybooks>>);
    vi.mocked(communitySync.listCommunityImports).mockResolvedValue({
      imports: [{ id: "pub-have", label: "ada", playbookKey: "x", localKey: "x", importedVersion: 1, locallyEdited: false, localMissing: false, localScope: "global" }],
      published: [],
    });
    vi.mocked(communitySync.importCommunityPlaybook).mockResolvedValue({ kind: "saved", reference: sources[1].source.reference, importedVersion: 1, localSha256: "" });
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: "SuperDevelop workflow preview" });
    expect(screen.queryByText("community")).toBeNull();
    expect(ipc.listCommunityPlaybooks).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search playbooks" }), { target: { value: "parall" } });
    const section = await screen.findByRole("region", { name: "Community playbooks you have not downloaded" });
    expect(within(section).getByText("Parallel Review")).toBeTruthy();
    expect(within(section).getByText("community")).toBeTruthy();
    expect(within(section).queryByText("Parallel Already Here")).toBeNull();
    expect(within(section).queryByText("Unrelated")).toBeNull();
    // What is typed never leaves the machine: the listing is fetched once, without a query, and filtered here.
    fireEvent.change(screen.getByRole("searchbox", { name: "Search playbooks" }), { target: { value: "parallel" } });
    await screen.findByRole("region", { name: "Community playbooks you have not downloaded" });
    expect(vi.mocked(ipc.listCommunityPlaybooks).mock.calls).toEqual([[{}]]);
    expect(within(section).queryByRole("radio")).toBeNull();
    fireEvent.click(within(section).getByRole("button", { name: "Download Parallel Review from the community library" }));
    await waitFor(() => expect(communitySync.importCommunityPlaybook).toHaveBeenCalledWith({ id: "pub-new", repoPath: "/repo", overwrite: false, global: true }));
    await waitFor(() => expect(playbookReads.readPlaybook).toHaveBeenCalledWith(sources[1].source.reference, "/repo"));
    // "parall" matches nothing local about it, but what was just downloaded stays listed until the search changes.
    await waitFor(() => expect((screen.getByRole("radio", { name: /Global SuperDevelop/ }) as HTMLInputElement).checked).toBe(true));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search playbooks" }), { target: { value: "" } });
    expect((screen.getByRole("radio", { name: /Global SuperDevelop/ }) as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByText("community")).toBeNull();
  });

  it("opens an unconfigured repository in the searchable library including legacy-hidden choices", async () => {
    const unconfigured = structuredClone(catalog);
    unconfigured.picker_preferences.entries = [{ reference: sources[1].source.reference, hidden: true, collapsed: false, badge: null, color: null, last_imported_at_ms: null }];
    vi.mocked(playbookReads.listPlaybookCatalog).mockResolvedValue(unconfigured);
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("searchbox", { name: "Search playbooks" });
    const choices = screen.getAllByRole("radio").map((radio) => (radio as HTMLInputElement).value);
    fireEvent.click(screen.getByRole("radio", { name: /Global SuperDevelop/ }));
    await screen.findByRole("region", { name: "Global SuperDevelop workflow preview" });
    expect(screen.getByRole("searchbox", { name: "Search playbooks" })).toHaveProperty("value", "");
    expect(screen.getAllByRole("radio").map((radio) => (radio as HTMLInputElement).value)).toEqual(choices);
    fireEvent.click(screen.getByRole("radio", { name: /One-shot/ }));
    await screen.findByRole("region", { name: "One-shot workflow preview" });
    expect(screen.queryByRole("region", { name: "Global SuperDevelop workflow preview" })).toBeNull();
    expect(screen.getAllByRole("radio").map((radio) => (radio as HTMLInputElement).value)).toEqual(choices);
    expect(screen.getByRole("radio", { name: /Broken/ })).toHaveProperty("disabled", true);
  });

  it.each([false, true])("refreshes on window focus without resetting the picker or accepting an unreadable source (failure: %s)", async (fails) => {
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: "SuperDevelop workflow preview" });
    expect(screen.queryByRole("button", { name: "Refresh playbooks" })).toBeNull();
    expect(screen.getByRole("link", { name: "Browse the Playbook Library" }).getAttribute("href")).toBe("https://alinery.ai/playbooks");
    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Preserve this draft" } });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search playbooks" }), { target: { value: "global/superdevelop" } });
    fireEvent.click(screen.getByRole("radio", { name: /Global SuperDevelop/ }));
    await screen.findByRole("region", { name: "Global SuperDevelop workflow preview" });

    const nextCatalog = deferred<PlaybookCatalog>();
    const nextSource = deferred<ScopedPlaybook>();
    vi.mocked(playbookReads.listPlaybookCatalog).mockReturnValueOnce(nextCatalog.promise);
    vi.mocked(playbookReads.readPlaybook).mockReturnValue(nextSource.promise);
    fireEvent.focus(window);
    expect(screen.getByRole("region", { name: "Global SuperDevelop workflow preview" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", true);
    await act(async () => nextCatalog.resolve(structuredClone(catalog)));
    expect(screen.getByRole("searchbox", { name: "Search playbooks" })).toHaveProperty("value", "global/superdevelop");
    expect(screen.getByPlaceholderText("New task name…")).toHaveProperty("value", "Preserve this draft");
    expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", true);

    await act(async () => {
      if (fails) nextSource.reject(new Error("Could not read updated playbook"));
      else nextSource.resolve(structuredClone(sources[1]));
    });
    expect(screen.getByRole("radio", { name: /Global SuperDevelop/ })).toHaveProperty("checked", true);
    expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", fails);
    if (fails) {
      expect(within(screen.getByRole("complementary", { name: "Playbook" })).getByText(/Could not read updated playbook/)).toBeTruthy();
      expect(screen.queryByRole("region", { name: "Global SuperDevelop workflow preview" })).toBeNull();
    } else {
      expect(screen.getByRole("region", { name: "Global SuperDevelop workflow preview" })).toBeTruthy();
    }
  });

  it("keeps the workflow dialog open during refresh but closes it after source failure", async () => {
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "View workflow" }));
    expect(screen.getByRole("dialog", { name: "SuperDevelop workflow" })).toBeTruthy();
    const refreshedSource = deferred<ScopedPlaybook>();
    vi.mocked(playbookReads.readPlaybook).mockReturnValue(refreshedSource.promise);
    await act(async () => fireEvent.focus(window));
    expect(screen.getByRole("dialog", { name: "SuperDevelop workflow" })).toBeTruthy();
    await act(async () => refreshedSource.reject(new Error("Could not read updated playbook")));
    expect(screen.queryByRole("dialog", { name: "SuperDevelop workflow" })).toBeNull();
    expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", true);
    vi.mocked(playbookReads.readPlaybook).mockResolvedValue(structuredClone(sources[0]));
    await act(async () => fireEvent.focus(window));
    expect(screen.getByRole("region", { name: "SuperDevelop workflow preview" })).toBeTruthy();
    expect(screen.queryByRole("dialog", { name: "SuperDevelop workflow" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "View workflow" }));
    expect(screen.getByRole("dialog", { name: "SuperDevelop workflow" })).toBeTruthy();
  });

  it.each(["request", "diagnostics"] as const)("clears a recovered catalog error after focus refresh (%s)", async (failure) => {
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: "SuperDevelop workflow preview" });
    const message = failure === "request" ? "Couldn't load repository settings." : "Some playbook sources could not be loaded.";
    if (failure === "request") {
      vi.mocked(playbookReads.listPlaybookCatalog).mockRejectedValueOnce(new Error("Temporary catalog failure"));
    } else {
      vi.mocked(playbookReads.listPlaybookCatalog).mockResolvedValueOnce({
        ...structuredClone(catalog),
        diagnostics: [{ code: "picker_preferences", message: "Malformed preferences", field: null, line: null, severity: "error" }],
      });
    }
    fireEvent.focus(window);
    await screen.findByText(message);
    fireEvent.focus(window);
    await waitFor(() => expect(screen.queryByText(message)).toBeNull());
    await screen.findByRole("region", { name: "SuperDevelop workflow preview" });
  });

  it("retains the seed on refresh and a later user choice across catalog and repository changes", async () => {
    render(<CreateTaskPage initialPlaybook={sources[2].source.reference} activeRepo="/repo" knownRepos={["/repo", "/other"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: "Repository SuperDevelop workflow preview" });
    const displayedOrder = screen.getAllByRole("radio").map((radio) => (radio as HTMLInputElement).value);
    expect(displayedOrder[0]).toBe("bundled/superdevelop");
    fireEvent.focus(window);
    await screen.findByRole("region", { name: "Repository SuperDevelop workflow preview" });
    expect(screen.getByRole("radio", { name: /Repository SuperDevelop/ })).toHaveProperty("checked", true);
    fireEvent.click(screen.getByRole("radio", { name: /Global SuperDevelop/ }));
    await screen.findByRole("region", { name: /workflow preview$/ });
    fireEvent.focus(window);
    await waitFor(() => expect(playbookReads.listPlaybookCatalog).toHaveBeenCalledTimes(3));
    await screen.findByRole("region", { name: /workflow preview$/ });
    expect(screen.getByRole("radio", { name: /Global SuperDevelop/ })).toHaveProperty("checked", true);
    expect(screen.getByRole("radio", { name: /Broken/ })).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByRole("combobox", { name: "Repository" }), { target: { value: "/other" } });
    await screen.findByRole("region", { name: "Global SuperDevelop workflow preview" });
    expect(screen.getByRole("radio", { name: /Global SuperDevelop/ })).toHaveProperty("checked", true);
    expect(screen.getAllByRole("radio").map((radio) => (radio as HTMLInputElement).value)).toEqual(displayedOrder);
    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Scoped task" } });
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await screen.findByRole("button", { name: "Open task" });
    expect(taskWrites.createTaskForRepo).toHaveBeenCalledWith(
      expect.objectContaining({
        repoPath: "/other",
        request: expect.objectContaining({ playbook: { reference: { scope: "global", key: "superdevelop" }, source: sources[1].source_text } }),
      }),
    );
  });

  it("shows choices for a self-loop but plain completion for a one-step sink", async () => {
    const loop = structuredClone(sources[0]);
    loop.definition.step[0].inputs = [{ path: "result.md", mode: "single" }];
    vi.mocked(playbookReads.readPlaybook).mockResolvedValueOnce(loop);
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    const choices = within(await screen.findByRole("group", { name: "Build" }));
    fireEvent.click(choices.getByRole("button", { name: "Continue automatically" }));
    expect(choices.getByRole("button", { name: "Continue automatically" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByText("Playbook complete")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /One-shot/ }));
    await screen.findByRole("region", { name: "One-shot workflow preview" });
    expect(screen.queryByRole("group", { name: "Build" })).toBeNull();
    expect(screen.getByText("Playbook complete").closest("button")).toBeNull();
  });

  it("drops removed step keys on same-source refresh without restoring unchecked completion choices", async () => {
    const original = structuredClone(sources[0]);
    const build = { ...original.definition.step[0], inputs: [{ path: "result.md", mode: "single" as const }], auto_advance_default: true };
    original.definition.step = [build, { ...build, key: "removed", title: "Removed" }, { ...build, key: "keep", title: "Keep" }];
    const revised = structuredClone(original);
    revised.source_text = "revised bundled/superdevelop source\n";
    revised.definition.step = [build, { ...build, key: "keep", title: "Keep" }, { ...build, key: "added", title: "Added" }];
    vi.mocked(playbookReads.readPlaybook).mockResolvedValue(original);
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);

    const buildChoice = within(await screen.findByRole("group", { name: "Build" }));
    expect(buildChoice.getByRole("button", { name: "Continue automatically" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(buildChoice.getByRole("button", { name: "Wait for me" }));
    expect(
      within(screen.getByRole("group", { name: "Removed" }))
        .getByRole("button", { name: "Continue automatically" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    vi.mocked(playbookReads.readPlaybook).mockResolvedValue(revised);
    fireEvent.focus(window);

    expect(
      within(await screen.findByRole("group", { name: "Added" }))
        .getByRole("button", { name: "Wait for me" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.queryByRole("group", { name: "Removed" })).toBeNull();
    expect(
      within(screen.getByRole("group", { name: "Build" }))
        .getByRole("button", { name: "Wait for me" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      within(screen.getByRole("group", { name: "Keep" }))
        .getByRole("button", { name: "Continue automatically" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Refreshed task" } });
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await screen.findByRole("button", { name: "Open task" });
    expect(taskWrites.createTaskForRepo).toHaveBeenCalledWith(
      expect.objectContaining({
        request: expect.objectContaining({
          playbook: { reference: original.source.reference, source: revised.source_text },
          auto_advance_steps: ["keep"],
        }),
      }),
    );
  });

  it("does not replace an unavailable configured default with the first catalog item", async () => {
    readEffectiveConfig.mockResolvedValue({ defaults: { harness: "vinculum", model: "", playbook: { scope: "global", key: "missing" }, draft_autosave: false } } as Config);
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("radio", { name: /One-shot/ });
    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "New task" } });
    expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", true);
    expect(screen.getAllByRole("radio").every((radio) => !(radio as HTMLInputElement).checked)).toBe(true);
    fireEvent.keyDown(screen.getByPlaceholderText("New task name…"), { key: "Enter", metaKey: true });
    expect(taskWrites.createTaskForRepo).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: /One-shot/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", false));
  });
});

describe("Vinculum model default", () => {
  it("does not prefill a leftover claude-owned model", async () => {
    readEffectiveConfig.mockResolvedValue({
      defaults: { harness: "claude", model: "sonnet", playbook: { scope: "bundled", key: "superdevelop" }, draft_autosave: true },
    } as Config);
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("radiogroup", { name: "Choose playbook" });
    await waitFor(() => expect((screen.getByLabelText("Task Default Model") as HTMLInputElement).value).toBe(""));
  });

  it("uses hosted Flash when signed in without a settings default, including after changing playbooks", async () => {
    vi.mocked(ipc.accountStatus).mockResolvedValue({ signedIn: true, email: null, plan: null, paid: false, unavailable: false });
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: /workflow preview$/ });
    expect(screen.getByLabelText("Task Default Model")).toHaveProperty("value", "alinery/DeepSeek-V4.1-Flash");
    fireEvent.click(screen.getByRole("radio", { name: /One-shot/ }));
    await screen.findByRole("region", { name: /workflow preview$/ });
    expect(screen.getByLabelText("Task Default Model")).toHaveProperty("value", "alinery/DeepSeek-V4.1-Flash");
  });

  it("preserves a configured Vinculum default for signed-in accounts", async () => {
    vi.mocked(ipc.accountStatus).mockResolvedValue({ signedIn: true, email: null, plan: null, paid: false, unavailable: false });
    readEffectiveConfig.mockResolvedValue({
      defaults: { harness: "vinculum", model: "anthropic/claude-sonnet-4-6", playbook: { scope: "bundled", key: "superdevelop" }, draft_autosave: false },
    } as Config);
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: /workflow preview$/ });
    expect(screen.getByLabelText("Task Default Model")).toHaveProperty("value", "anthropic/claude-sonnet-4-6");
  });

  it.each(["signed out", "account status unavailable"])("leaves the model unset when %s", async (status) => {
    if (status === "account status unavailable") vi.mocked(ipc.accountStatus).mockRejectedValue(new Error("Account unavailable"));
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: /workflow preview$/ });
    expect(screen.getByLabelText("Task Default Model")).toHaveProperty("value", "");
  });

  it.each(["anthropic/claude-sonnet-4-6", ""])("preserves the saved draft model %j while signed in", async (model) => {
    vi.mocked(ipc.accountStatus).mockResolvedValue({ signedIn: true, email: null, plan: null, paid: false, unavailable: false });
    const initialDraft: BoardTask = { ...draftTask, launch_defaults: { harness: "vinculum", model } };
    render(<CreateTaskPage initialDraft={initialDraft} activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: /workflow preview$/ });
    expect(screen.getByLabelText("Task Default Model")).toHaveProperty("value", model);
  });
});

describe("per-step default model", () => {
  it("resolves the displayed chain without storing an equal override", () => {
    expect(stepModelDisplay({ stepModel: "pin", playbookDefaultModel: "wide", taskModel: "task", productModel: "product", override: " other " })).toEqual({
      value: "other",
      source: "override",
    });
    expect(stepModelDisplay({ stepModel: "pin", playbookDefaultModel: "wide", taskModel: "task", productModel: "product", override: " pin " })).toEqual({
      value: "pin",
      source: "playbook-step",
    });
    expect(stepModelDisplay({ stepModel: "pin", playbookDefaultModel: "wide", taskModel: "task", productModel: "product", override: "   " })).toEqual({
      value: "pin",
      source: "playbook-step",
    });
    expect(stepModelDisplay({ stepModel: " step-pin ", playbookDefaultModel: "wide", taskModel: "task", productModel: "product", override: undefined })).toEqual({
      value: "step-pin",
      source: "playbook-step",
    });
    expect(stepModelDisplay({ stepModel: "  ", playbookDefaultModel: "playbook-wide", taskModel: "task", productModel: "product", override: undefined })).toEqual({
      value: "playbook-wide",
      source: "playbook-default",
    });
    expect(stepModelDisplay({ stepModel: "", playbookDefaultModel: "", taskModel: "task-model", productModel: "product", override: undefined })).toEqual({
      value: "task-model",
      source: "task-default",
    });
    expect(stepModelDisplay({ stepModel: "", playbookDefaultModel: "", taskModel: "", productModel: "product-model", override: undefined })).toEqual({
      value: "product-model",
      source: "product-default",
    });
    expect(stepModelDisplay({ stepModel: "", playbookDefaultModel: "", taskModel: "", productModel: "", override: undefined })).toEqual({
      value: "",
      source: null,
    });
  });

  it("places Task Default Model above automatic completion permissions and drops the old Model label", async () => {
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByLabelText("Build model");
    const taskModel = screen.getByLabelText("Task Default Model");
    // The task's model sits inside Steering settings, above the per-step choices.
    const steering = screen.getByRole("heading", { name: /^Steering settings/ }).parentElement as HTMLElement;
    expect(steering.contains(taskModel)).toBe(true);
    const permission = within(steering).getByText("Then");
    expect(taskModel.compareDocumentPosition(permission) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    expect(screen.queryByLabelText("Model")).toBeNull();
  });

  it("gives each permission row its own model control", async () => {
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    const endpoint = await screen.findByText("Playbook complete");
    const stepModel = screen.getByLabelText("Build model");
    expect(endpoint.closest(".step-model-row")?.contains(stepModel)).toBe(true);
    expect(screen.getAllByText("Step model / source")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Browse models" })).toBeNull();
    fireEvent.click(stepModel);
    const stepDialog = await screen.findByRole("dialog", { name: /Models|Providers/ });
    fireEvent.click(within(stepDialog).getAllByRole("button", { name: "Cancel" })[0]);
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /Models|Providers/ })).toBeNull());
    fireEvent.click(screen.getByLabelText("Task Default Model"));
    expect(await screen.findByRole("dialog", { name: /Models|Providers/ })).toBeTruthy();
  });

  it("shows the task model on untouched steps and follows task-model edits", async () => {
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    const taskModel = await screen.findByLabelText("Task Default Model");
    const stepModel = (await screen.findByLabelText("Build model")) as HTMLInputElement;
    fireEvent.change(taskModel, { target: { value: "task-model" } });
    expect(stepModel.value).toBe("task-model");
    fireEvent.change(taskModel, { target: { value: "next-task" } });
    expect(stepModel.value).toBe("next-task");
  });

  it("keeps a playbook step pin when the task model changes", async () => {
    const pinned = structuredClone(sources[0]);
    pinned.definition.step[0].model = "step-pin";
    vi.mocked(playbookReads.readPlaybook).mockResolvedValue(pinned);
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    const stepModel = (await screen.findByLabelText("Build model")) as HTMLInputElement;
    expect(stepModel.value).toBe("step-pin");
    expect(screen.getByText("Playbook step")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Task Default Model"), { target: { value: "task-model" } });
    expect(stepModel.value).toBe("step-pin");
    expect(screen.getByText("Playbook step")).toBeTruthy();
  });

  it("keeps a playbook-wide model when the task model changes", async () => {
    const wide = structuredClone(sources[0]);
    wide.definition.default_model = "playbook-wide";
    vi.mocked(playbookReads.readPlaybook).mockResolvedValue(wide);
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    const stepModel = (await screen.findByLabelText("Build model")) as HTMLInputElement;
    expect(stepModel.value).toBe("playbook-wide");
    expect(screen.getByText("Playbook default")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Task Default Model"), { target: { value: "task-model" } });
    expect(stepModel.value).toBe("playbook-wide");
  });

  it("sends only a user override and drops it when the box returns to the chain", async () => {
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    fireEvent.change(await screen.findByLabelText("Task Default Model"), { target: { value: "task-model" } });
    fireEvent.change(await screen.findByLabelText("Build model"), { target: { value: "step-override" } });
    expect(screen.getByText("Override")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Task Default Model"), { target: { value: "other-task" } });
    expect((screen.getByLabelText("Build model") as HTMLInputElement).value).toBe("step-override");
    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Override task" } });
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(taskWrites.createTaskForRepo).toHaveBeenCalledOnce());
    expect(vi.mocked(taskWrites.createTaskForRepo).mock.calls[0][0].request.step_models).toEqual({ build: "step-override" });
    expect(vi.mocked(taskWrites.createTaskForRepo).mock.calls[0][0].request.playbook.source).toBe(sources[0].source_text);
    expect(vi.mocked(taskWrites.createTaskForRepo).mock.calls[0][0].request.auto_advance_steps).toEqual([]);
  });

  it("removes the override when the step box returns to the chain", async () => {
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    fireEvent.change(await screen.findByLabelText("Task Default Model"), { target: { value: "task-model" } });
    fireEvent.change(await screen.findByLabelText("Build model"), { target: { value: "step-override" } });
    fireEvent.change(screen.getByLabelText("Build model"), { target: { value: "task-model" } });
    expect(screen.queryByText("Override")).toBeNull();
    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Reset task" } });
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(taskWrites.createTaskForRepo).toHaveBeenCalledOnce());
    expect(vi.mocked(taskWrites.createTaskForRepo).mock.calls[0][0].request.step_models).toEqual({});
  });

  it("drops an override when the task model catches up and then follows the task model", async () => {
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    fireEvent.change(await screen.findByLabelText("Task Default Model"), { target: { value: "task-model" } });
    fireEvent.change(await screen.findByLabelText("Build model"), { target: { value: "caught" } });
    fireEvent.change(screen.getByLabelText("Task Default Model"), { target: { value: "caught" } });
    expect((screen.getByLabelText("Build model") as HTMLInputElement).value).toBe("caught");
    fireEvent.change(screen.getByLabelText("Task Default Model"), { target: { value: "later" } });
    expect((screen.getByLabelText("Build model") as HTMLInputElement).value).toBe("later");
  });

  it("drops stale keys on playbook switch and does not store the new pin", async () => {
    const first = structuredClone(sources[0]);
    first.definition.step = [
      { ...first.definition.step[0], key: "keep", title: "Keep", model: "" },
      { ...first.definition.step[0], key: "gone", title: "Gone", model: "" },
    ];
    first.definition.section_order = ["keep", "gone"];
    const oneShot = sources.find((item) => item.source.reference.key === "one-shot");
    if (!oneShot) throw new Error("missing one-shot fixture");
    const second = structuredClone(oneShot);
    second.definition.step = [
      { ...second.definition.step[0], key: "keep", title: "Keep", model: "" },
      { ...second.definition.step[0], key: "added", title: "Added", model: "new-pin" },
    ];
    second.definition.section_order = ["keep", "added"];
    vi.mocked(playbookReads.readPlaybook).mockImplementation(async (reference) => structuredClone(reference.key === "one-shot" ? second : first));
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    fireEvent.change(await screen.findByLabelText("Task Default Model"), { target: { value: "task-model" } });
    fireEvent.change(await screen.findByLabelText("Keep model"), { target: { value: "kept-override" } });
    fireEvent.change(screen.getByLabelText("Gone model"), { target: { value: "gone-override" } });
    fireEvent.click(screen.getByRole("radio", { name: /One-shot/ }));
    expect(((await screen.findByLabelText("Keep model")) as HTMLInputElement).value).toBe("kept-override");
    expect((screen.getByLabelText("Added model") as HTMLInputElement).value).toBe("new-pin");
    expect(screen.getByText("Playbook step")).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Switched" } });
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(taskWrites.createTaskForRepo).toHaveBeenCalledOnce());
    expect(vi.mocked(taskWrites.createTaskForRepo).mock.calls[0][0].request.step_models).toEqual({ keep: "kept-override" });
  });

  it("preserves saved step overrides through a failed focus refresh and draft reopen", async () => {
    let saved: BoardTask = { ...draftTask, step_models: { build: "saved-override" } };
    vi.mocked(taskWrites.writeDraftForRepo).mockImplementation(async (args) => {
      saved = { ...saved, name: args.name, step_models: args.stepModels ?? undefined };
      return { slug: saved.slug } as Task;
    });
    vi.useFakeTimers();
    try {
      let form!: ReturnType<typeof render>;
      await act(async () => {
        form = render(<CreateTaskPage initialDraft={saved} activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
      });
      expect(screen.getByLabelText("Build model")).toHaveProperty("value", "saved-override");
      vi.mocked(playbookReads.readPlaybook).mockRejectedValue(new Error("Could not read updated playbook"));
      await act(async () => fireEvent.focus(window));
      expect(within(screen.getByRole("complementary", { name: "Playbook" })).getByText(/Could not read updated playbook/)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", true);
      fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Edited while unavailable" } });
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
      expect(taskWrites.writeDraftForRepo).toHaveBeenLastCalledWith(expect.objectContaining({ name: "Edited while unavailable", stepModels: { build: "saved-override" } }));
      form.unmount();
      vi.mocked(playbookReads.readPlaybook).mockResolvedValue(structuredClone(sources[0]));
      await act(async () => {
        render(<CreateTaskPage initialDraft={saved} activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
      });
      expect(screen.getByPlaceholderText("New task name…")).toHaveProperty("value", "Edited while unavailable");
      expect(screen.getByLabelText("Build model")).toHaveProperty("value", "saved-override");
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });

  it("restores one override and shows the chain on the other steps", async () => {
    const restored = structuredClone(sources[0]);
    restored.definition.step = [
      { ...restored.definition.step[0], key: "build", title: "Build", model: "" },
      { ...restored.definition.step[0], key: "review", title: "Review", model: "review-pin" },
    ];
    vi.mocked(playbookReads.readPlaybook).mockResolvedValue(restored);
    render(
      <CreateTaskPage
        activeRepo="/repo"
        knownRepos={["/repo"]}
        onCancel={() => {}}
        onCreated={() => {}}
        initialDraft={{ ...draftTask, launch_defaults: { harness: "vinculum", model: "task-model" }, step_models: { build: "restored-override" } }}
      />,
    );
    expect(((await screen.findByLabelText("Build model")) as HTMLInputElement).value).toBe("restored-override");
    expect((screen.getByLabelText("Review model") as HTMLInputElement).value).toBe("review-pin");
    fireEvent.change(screen.getByLabelText("Task Default Model"), { target: { value: "next-task" } });
    expect((screen.getByLabelText("Review model") as HTMLInputElement).value).toBe("review-pin");
    expect(screen.getByText("Override")).toBeTruthy();
  });

  it("does not fill a step box from the remembered model", async () => {
    const pinned = structuredClone(sources[0]);
    pinned.definition.step[0].model = "step-pin";
    vi.mocked(playbookReads.readPlaybook).mockResolvedValue(pinned);
    vi.stubGlobal("localStorage", { getItem: (key: string) => (key.includes("lastmodel") ? "remembered-model" : null), setItem: () => {} });
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    const stepModel = (await screen.findByLabelText("Build model")) as HTMLInputElement;
    expect(stepModel.value).toBe("step-pin");
    expect(stepModel.value).not.toBe("remembered-model");
  });

  it("shows the configured vinculum model as product default only after the task model is cleared", async () => {
    readEffectiveConfig.mockResolvedValue({
      defaults: { harness: "vinculum", model: "configured-vinculum", playbook: { scope: "bundled", key: "superdevelop" }, draft_autosave: false },
    } as Config);
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    const taskModel = await screen.findByLabelText("Task Default Model");
    const stepModel = (await screen.findByLabelText("Build model")) as HTMLInputElement;
    expect(taskModel).toHaveProperty("value", "configured-vinculum");
    expect(stepModel.value).toBe("configured-vinculum");
    expect(screen.queryByText("Product default")).toBeNull();
    fireEvent.change(taskModel, { target: { value: "" } });
    expect(stepModel.value).toBe("configured-vinculum");
    expect(screen.getByText("Product default")).toBeTruthy();
  });

  it("leaves a step box blank only when the whole chain is empty", async () => {
    readEffectiveConfig.mockResolvedValue({
      defaults: { harness: "vinculum", model: "", playbook: { scope: "bundled", key: "superdevelop" }, draft_autosave: false },
    } as Config);
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    const stepModel = (await screen.findByLabelText("Build model")) as HTMLInputElement;
    expect(stepModel.value).toBe("");
    expect(screen.queryByText("Product default")).toBeNull();
  });
});

describe("Linear description images", () => {
  const image = { name: "linear-image-one.png", bytes: "AP8=", source_url: "https://uploads.linear.app/one.png" };
  const imageError = "https://uploads.linear.app/missing.png — download failed";
  const description = `Before\n\n![One](<attachments/${image.name}>)\n\nBetween\n\n![Missing](https://uploads.linear.app/missing.png)\n\nAfter`;
  const ticket: LinearTicket = { identifier: "ABC-1", title: "Imported", description, images: [image], image_errors: [imageError] };
  const beginImport = () => {
    fireEvent.click(screen.getByRole("button", { name: "Linear" }));
    fireEvent.change(screen.getByPlaceholderText(/Linear ticket/), { target: { value: "ABC-1" } });
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
  };

  it("submits successful images first while preserving surrounding text, failed links, and URL attachments", async () => {
    vi.mocked(ipc.importLinearForRepo).mockResolvedValueOnce(ticket);
    vi.mocked(taskWrites.prepareTaskAttachments).mockResolvedValueOnce({
      attachments: [{ name: "manual.txt", upload_id: "up-manual" }],
      attachment_urls: ["https://example.test/manual.png"],
      attachment_errors: ["Could not read missing.txt"],
    });
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: /workflow preview$/ });
    const entries = screen.getByPlaceholderText(/Paste file paths/);
    fireEvent.change(entries, { target: { value: "/manual.txt, https://example.test/manual.png" } });
    fireEvent.keyDown(entries, { key: "Enter" });
    beginImport();
    await screen.findByText(image.name);
    expect(screen.getByText(imageError)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(taskWrites.createTaskForRepo).toHaveBeenCalledOnce());
    const request = vi.mocked(taskWrites.createTaskForRepo).mock.calls[0][0].request;
    expect(request.description).toBe(description);
    expect(request.attachments).toEqual([
      { name: image.name, bytes: image.bytes },
      { name: "manual.txt", upload_id: "up-manual" },
    ]);
    expect(request.attachment_urls).toEqual(["https://example.test/manual.png"]);
    expect(request.attachment_errors).toEqual([imageError, "Could not read missing.txt"]);
  });

  it("saves remote references in drafts and restores them when an imported image is removed", async () => {
    vi.mocked(ipc.importLinearForRepo).mockResolvedValueOnce(ticket);
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: /workflow preview$/ });
    beginImport();
    await screen.findByText(image.name);
    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Edited import" } });
    const restored = description.replace(`attachments/${image.name}`, image.source_url);
    await waitFor(() => expect(taskWrites.writeDraftForRepo).toHaveBeenCalledWith(expect.objectContaining({ description: restored })));
    expect(screen.getByPlaceholderText(/Describe the feature/)).toHaveProperty("value", description);
    fireEvent.click(screen.getByRole("button", { name: `Remove ${image.name}` }));
    expect(screen.getByPlaceholderText(/Describe the feature/)).toHaveProperty("value", restored);
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(taskWrites.createTaskForRepo).toHaveBeenCalledOnce());
    expect(vi.mocked(taskWrites.createTaskForRepo).mock.calls[0][0].request).toMatchObject({ description: restored, attachments: [] });
  });

  it("replaces Linear images on reimport and clears them after a successful GitHub import without removing manual files", async () => {
    const replacement = { name: "linear-image-two.png", bytes: "Ag==", source_url: "https://uploads.linear.app/two.png" };
    vi.mocked(ipc.importLinearForRepo)
      .mockResolvedValueOnce(ticket)
      .mockResolvedValueOnce({
        ...ticket,
        description: `![Two](<attachments/${replacement.name}>)`,
        images: [replacement],
        image_errors: [],
      });
    vi.mocked(ipc.importGithubForRepo).mockResolvedValueOnce({ reference: "org/repo#1", title: "GitHub title", description: "GitHub body" });
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: /workflow preview$/ });
    const entries = screen.getByPlaceholderText(/Paste file paths/);
    fireEvent.change(entries, { target: { value: "/manual.txt" } });
    fireEvent.keyDown(entries, { key: "Enter" });
    beginImport();
    await screen.findByText(image.name);
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await screen.findByText(replacement.name);
    expect(screen.queryByText(image.name)).toBeNull();
    expect(screen.queryByText(imageError)).toBeNull();
    expect(screen.getByText("/manual.txt")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "GitHub" }));
    fireEvent.change(screen.getByPlaceholderText(/GitHub issue or pull request URL/), { target: { value: "org/repo#1" } });
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await screen.findByDisplayValue("GitHub body");
    expect(screen.queryByText(replacement.name)).toBeNull();
    expect(screen.getByText("/manual.txt")).toBeDefined();
  });

  it.each(["clear", "repo roundtrip", "new import", "unmount"] as const)("ignores obsolete imports after %s and blocks creation while pending", async (end) => {
    const pending = deferred<LinearTicket>();
    vi.mocked(ipc.importLinearForRepo).mockReturnValueOnce(pending.promise);
    const props = { activeRepo: "/repo", knownRepos: ["/repo", "/other"], initialDraft: draftTask, onCancel: () => {}, onCreated: () => {} };
    const view = render(<CreateTaskPage {...props} />);
    await screen.findByRole("region", { name: /workflow preview$/ });
    beginImport();
    expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", true);
    fireEvent.keyDown(screen.getByPlaceholderText("New task name…"), { key: "Enter", metaKey: true });
    expect(taskWrites.createTaskForRepo).not.toHaveBeenCalled();
    if (end === "clear") {
      vi.mocked(taskWrites.deleteDraftForRepo).mockResolvedValueOnce();
      fireEvent.click(screen.getByRole("button", { name: "Clear draft" }));
      await waitFor(() => expect(screen.getByPlaceholderText("New task name…")).toHaveProperty("value", ""));
    } else if (end === "repo roundtrip") {
      fireEvent.change(screen.getByLabelText("Repository"), { target: { value: "/other" } });
      fireEvent.change(screen.getByLabelText("Repository"), { target: { value: "/repo" } });
    } else if (end === "new import") {
      vi.mocked(ipc.importLinearForRepo).mockResolvedValueOnce({ ...ticket, title: "Latest", images: [], description: "Latest body", image_errors: [] });
      fireEvent.keyDown(screen.getByPlaceholderText(/Linear ticket/), { key: "Enter" });
      await screen.findByDisplayValue("Latest body");
    } else {
      view.unmount();
      render(<CreateTaskPage {...props} />);
      await screen.findByRole("region", { name: /workflow preview$/ });
    }
    await act(async () => pending.resolve(ticket));
    expect(screen.queryByText(image.name)).toBeNull();
    expect(screen.queryByText(imageError)).toBeNull();
    expect(screen.getByPlaceholderText("New task name…")).not.toHaveProperty("value", "Imported");
    if (end === "new import") expect(screen.getByPlaceholderText(/Describe the feature/)).toHaveProperty("value", "Latest body");
  });
});

describe("starting branch contract", () => {
  it("opens on the repository and starting branch it was given", async () => {
    render(
      <CreateTaskPage activeRepo="/repo" knownRepos={["/repo", "/other"]} initialRepo="/other" initialBaseRef="refs/heads/release" onCancel={() => {}} onCreated={() => {}} />,
    );
    await screen.findByRole("region", { name: /workflow preview$/ });
    expect(screen.getByLabelText("Repository")).toHaveProperty("value", "/other");
    await waitFor(() => expect(screen.getByLabelText("Starting branch")).toHaveProperty("value", "refs/heads/release"));
    expect(taskSourceBranchesForRepo).toHaveBeenLastCalledWith("/other", "refs/heads/release");
  });

  it("resets source only on repository changes or successful clear", async () => {
    render(
      <CreateTaskPage
        initialDraft={{ ...draftTask, draft_base_ref: "refs/heads/release" }}
        activeRepo="/repo"
        knownRepos={["/repo", "/other"]}
        onCancel={() => {}}
        onCreated={() => {}}
      />,
    );
    await screen.findByRole("region", { name: /workflow preview$/ });
    expect(screen.getByLabelText("Starting branch")).toHaveProperty("value", "refs/heads/release");
    fireEvent.change(screen.getByLabelText("Repository"), { target: { value: "/other" } });
    await waitFor(() => expect(screen.getByLabelText("Starting branch")).toHaveProperty("disabled", false));
    fireEvent.change(screen.getByLabelText("Repository"), { target: { value: "/repo" } });
    await waitFor(() => expect(screen.getByLabelText("Starting branch")).toHaveProperty("disabled", false));
    expect(screen.getByLabelText("Starting branch")).toHaveProperty("value", "refs/heads/main");
    fireEvent.change(screen.getByLabelText("Starting branch"), { target: { value: "refs/heads/release" } });
    vi.mocked(taskWrites.deleteDraftForRepo).mockRejectedValueOnce(new Error("denied"));
    fireEvent.click(screen.getByRole("button", { name: "Clear draft" }));
    await screen.findByText(/Couldn't clear the draft/);
    expect(screen.getByLabelText("Starting branch")).toHaveProperty("value", "refs/heads/release");
    vi.mocked(taskWrites.deleteDraftForRepo).mockResolvedValueOnce();
    fireEvent.click(screen.getByRole("button", { name: "Clear draft" }));
    await waitFor(() => expect(screen.getByLabelText("Starting branch")).toHaveProperty("value", "refs/heads/main"));
    expect(taskSourceBranchesForRepo).toHaveBeenLastCalledWith("/repo", null);
  });

  it.each(["GitHub", "Linear"] as const)("keeps the source and import autosave semantics for %s", async (provider) => {
    vi.mocked(ipc.importGithubForRepo).mockResolvedValue({ reference: "org/repo#1", title: "Imported", description: "Body" });
    vi.mocked(ipc.importLinearForRepo).mockResolvedValue({ identifier: "ABC-1", title: "Imported", description: "Body", images: [], image_errors: [] });
    vi.useFakeTimers();
    try {
      await act(async () => render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />));
      fireEvent.change(screen.getByLabelText("Starting branch"), { target: { value: "refs/heads/release" } });
      fireEvent.click(screen.getByRole("button", { name: provider }));
      fireEvent.change(screen.getByPlaceholderText(provider === "GitHub" ? /GitHub issue or pull request URL/ : /Linear ticket/), {
        target: { value: provider === "GitHub" ? "org/repo#1" : "ABC-1" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Import" }));
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(screen.getByPlaceholderText("New task name…")).toHaveProperty("value", "Imported");
      expect(screen.getByLabelText("Starting branch")).toHaveProperty("value", "refs/heads/release");
      expect(taskWrites.writeDraftForRepo).not.toHaveBeenCalled();
      fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Edited import" } });
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(taskWrites.writeDraftForRepo).toHaveBeenLastCalledWith(expect.objectContaining({ draftBaseRef: "refs/heads/release" }));
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });

  const branchSnapshot = (current = "main", names = ["main", "release"], selected: string | null = null): TaskSourceBranches => ({
    branches: names.map((name) => ({ name, full_ref: `refs/heads/${name}` })),
    head: { kind: "branch", name: current, full_ref: `refs/heads/${current}` },
    selected: selected === null ? null : { base_ref: selected, available: names.some((name) => `refs/heads/${name}` === selected) },
  });

  it("retries branch discovery without bypassing submission guards", async () => {
    taskSourceBranchesForRepo.mockRejectedValueOnce(new Error("Git unavailable"));
    render(
      <CreateTaskPage initialDraft={{ ...draftTask, draft_base_ref: "refs/heads/release" }} activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />,
    );
    await screen.findByRole("button", { name: "Retry starting branches" });
    expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", true);
    const title = screen.getByPlaceholderText("New task name…");
    fireEvent.keyDown(title, { key: "Enter", metaKey: true });
    fireEvent.keyDown(title, { key: "Enter", ctrlKey: true });
    expect(taskWrites.prepareTaskAttachments).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry starting branches" }));
    await waitFor(() => expect(screen.getByLabelText("Starting branch")).toHaveProperty("disabled", false));
    expect(screen.getByLabelText("Starting branch")).toHaveProperty("value", "refs/heads/release");
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await screen.findByRole("button", { name: "Open task" });
    expect(taskWrites.createTaskForRepo).toHaveBeenCalledOnce();
  });

  it("ignores obsolete branch responses across A B A", async () => {
    const reads = Array.from({ length: 3 }, () => deferred<TaskSourceBranches>());
    for (const read of reads) taskSourceBranchesForRepo.mockReturnValueOnce(read.promise);
    render(<CreateTaskPage initialDraft={draftTask} activeRepo="/repo" knownRepos={["/repo", "/other"]} onCancel={() => {}} onCreated={() => {}} />);
    fireEvent.change(screen.getByLabelText("Repository"), { target: { value: "/other" } });
    expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("Repository"), { target: { value: "/repo" } });
    await act(async () => reads[2].resolve(branchSnapshot()));
    fireEvent.change(screen.getByLabelText("Starting branch"), { target: { value: "refs/heads/release" } });
    await act(async () => {
      reads[0].resolve(branchSnapshot("stale", ["stale"]));
      reads[1].reject(new Error("stale failure"));
    });
    expect(screen.getByLabelText("Starting branch")).toHaveProperty("value", "refs/heads/release");
    expect(screen.queryByText(/stale failure/)).toBeNull();
    expect(screen.queryByRole("option", { name: /stale/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", false);
    expect(taskSourceBranchesForRepo.mock.calls.map(([repo]) => repo)).toEqual(["/repo", "/other", "/repo"]);
  });

  it("invalidates branch reads on unmount and StrictMode replay", async () => {
    const stale = deferred<TaskSourceBranches>();
    taskSourceBranchesForRepo.mockReturnValueOnce(stale.promise);
    const view = render(
      <StrictMode>
        <CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />
      </StrictMode>,
    );
    await waitFor(() => expect(screen.getByLabelText("Starting branch")).toHaveProperty("value", "refs/heads/main"));
    fireEvent.change(screen.getByLabelText("Starting branch"), { target: { value: "refs/heads/release" } });
    await act(async () => stale.resolve(branchSnapshot("stale", ["stale"])));
    expect(screen.getByLabelText("Starting branch")).toHaveProperty("value", "refs/heads/release");
    view.unmount();
    const abandoned = deferred<TaskSourceBranches>();
    taskSourceBranchesForRepo.mockReturnValueOnce(abandoned.promise);
    const abandonedView = render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    abandonedView.unmount();
    await act(async () => abandoned.resolve(branchSnapshot("abandoned", ["abandoned"])));
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await waitFor(() => expect(screen.getByLabelText("Starting branch")).toHaveProperty("value", "refs/heads/main"));
    expect(taskWrites.writeDraftForRepo).not.toHaveBeenCalled();
  });

  it("restores a detached source after HEAD moves and submits its full OID", async () => {
    const oid = "a".repeat(40);
    taskSourceBranchesForRepo.mockResolvedValueOnce({ ...branchSnapshot(), head: { kind: "detached", oid } });
    const view = render(<CreateTaskPage initialDraft={draftTask} activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("option", { name: /Detached HEAD/ });
    view.unmount();
    taskSourceBranchesForRepo.mockResolvedValueOnce({ ...branchSnapshot(), selected: { base_ref: oid, available: true } });
    render(<CreateTaskPage initialDraft={{ ...draftTask, draft_base_ref: oid }} activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("option", { name: /Selected detached commit/ });
    expect(screen.getByLabelText("Starting branch")).toHaveProperty("value", oid);
    await waitFor(() => expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", false));
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await screen.findByRole("button", { name: "Open task" });
    expect(taskWrites.createTaskForRepo).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({ base_ref: oid }) }));
  });

  it.each(["", "release", "refs/heads/deleted", "b".repeat(40)])("blocks unavailable saved identity %j without substitution", async (base) => {
    taskSourceBranchesForRepo.mockResolvedValueOnce({ ...branchSnapshot(), selected: { base_ref: base, available: false } });
    render(<CreateTaskPage initialDraft={{ ...draftTask, draft_base_ref: base }} activeRepo="/other" knownRepos={["/repo", "/other"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: /workflow preview$/ });
    expect(screen.getByLabelText("Starting branch")).toHaveProperty("value", base);
    expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", true);
    fireEvent.keyDown(screen.getByPlaceholderText("New task name…"), { key: "Enter", metaKey: true });
    expect(taskWrites.createTaskForRepo).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Starting branch"), { target: { value: "refs/heads/main" } });
    expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", false);
  });

  it("requires an explicit committed alternative on an unborn checkout", async () => {
    const unborn: TaskSourceBranches = { branches: [], head: { kind: "unborn", name: "empty", full_ref: "refs/heads/empty" }, selected: null };
    taskSourceBranchesForRepo.mockResolvedValueOnce(unborn);
    const view = render(<CreateTaskPage initialDraft={draftTask} activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("option", { name: /empty — no commits/ });
    expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", true);
    view.unmount();
    taskSourceBranchesForRepo.mockResolvedValueOnce({ ...unborn, branches: branchSnapshot().branches, selected: { base_ref: "refs/heads/empty", available: false } });
    render(
      <CreateTaskPage initialDraft={{ ...draftTask, draft_base_ref: "refs/heads/empty" }} activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />,
    );
    await waitFor(() => expect(screen.getByLabelText("Starting branch")).toHaveProperty("disabled", false));
    expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", true);
    fireEvent.change(screen.getByLabelText("Starting branch"), { target: { value: "refs/heads/release" } });
    expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", false);
  });

  it("saves source edits and restores them in the draft repository without rewriting on reopen", async () => {
    vi.useFakeTimers();
    try {
      const view = await act(async () =>
        render(<CreateTaskPage initialDraft={draftTask} activeRepo="/repo" knownRepos={["/repo", "/other"]} onCancel={() => {}} onCreated={() => {}} />),
      );
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(taskWrites.writeDraftForRepo).not.toHaveBeenCalled();
      fireEvent.change(screen.getByLabelText("Starting branch"), { target: { value: "refs/heads/release" } });
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(taskWrites.writeDraftForRepo).toHaveBeenCalledWith(expect.objectContaining({ repoPath: "/repo", draftBaseRef: "refs/heads/release" }));
      view.unmount();
      vi.mocked(taskWrites.writeDraftForRepo).mockClear();
      await act(async () =>
        render(
          <CreateTaskPage
            initialDraft={{ ...draftTask, draft_base_ref: "refs/heads/release" }}
            activeRepo="/other"
            knownRepos={["/repo", "/other"]}
            onCancel={() => {}}
            onCreated={() => {}}
          />,
        ),
      );
      expect(screen.getByLabelText("Starting branch")).toHaveProperty("value", "refs/heads/release");
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(taskWrites.writeDraftForRepo).not.toHaveBeenCalled();
      expect(taskSourceBranchesForRepo).toHaveBeenLastCalledWith("/repo", "refs/heads/release");
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });

  it("preserves raw saved source during pending validation and saves a late default after editing", async () => {
    vi.useFakeTimers();
    try {
      const pending = deferred<TaskSourceBranches>();
      taskSourceBranchesForRepo.mockReturnValueOnce(pending.promise);
      const view = await act(async () =>
        render(
          <CreateTaskPage
            initialDraft={{ ...draftTask, draft_base_ref: "refs/heads/deleted" }}
            activeRepo="/repo"
            knownRepos={["/repo"]}
            onCancel={() => {}}
            onCreated={() => {}}
          />,
        ),
      );
      fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Edited" } });
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(taskWrites.writeDraftForRepo).toHaveBeenLastCalledWith(expect.objectContaining({ draftBaseRef: "refs/heads/deleted" }));
      await act(async () => pending.reject(new Error("read failed")));
      fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Edited again" } });
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(taskWrites.writeDraftForRepo).toHaveBeenLastCalledWith(expect.objectContaining({ draftBaseRef: "refs/heads/deleted" }));
      view.unmount();
      const fresh = deferred<TaskSourceBranches>();
      taskSourceBranchesForRepo.mockReturnValueOnce(fresh.promise);
      await act(async () => render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />));
      fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Fresh edit" } });
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(taskWrites.writeDraftForRepo).toHaveBeenLastCalledWith(expect.objectContaining({ draftBaseRef: null }));
      await act(async () => fresh.resolve(branchSnapshot()));
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      expect(taskWrites.writeDraftForRepo).toHaveBeenLastCalledWith(expect.objectContaining({ draftBaseRef: "refs/heads/main" }));
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });
  it("blocks creation while starting branch discovery is pending", async () => {
    taskSourceBranchesForRepo.mockReturnValue(Promise.race([]));
    const onOpened = vi.fn();
    vi.useFakeTimers();
    try {
      await act(async () => {
        render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onOpened={onOpened} onCancel={() => {}} onCreated={() => {}} />);
      });
      expect(onOpened).toHaveBeenCalledOnce();
      expect(screen.getByRole("region", { name: /workflow preview$/ })).toBeDefined();
      const title = screen.getByPlaceholderText("New task name…");
      fireEvent.change(title, { target: { value: "Choose a starting branch" } });
      expect(title).toHaveProperty("value", "Choose a starting branch");
      expect.soft(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", true);
      fireEvent.keyDown(title, { key: "Enter", metaKey: true });
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
      expect.soft(taskWrites.prepareTaskAttachments).not.toHaveBeenCalled();
      expect.soft(taskWrites.createTaskForRepo).not.toHaveBeenCalled();
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });

  it("creates from the saved starting branch rather than an implicit HEAD", async () => {
    vi.mocked(artifactReads.readArtifactText).mockResolvedValueOnce("Saved description");
    const saved = { ...draftTask, branch: "new-task-branch", draft_base_ref: "refs/heads/release" };
    render(<CreateTaskPage initialDraft={saved} activeRepo="/other" knownRepos={["/other", "/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: /workflow preview$/ });
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await screen.findByRole("button", { name: "Open task" });
    expect(taskWrites.createTaskForRepo).toHaveBeenCalledOnce();
    expect(taskWrites.createTaskForRepo).toHaveBeenCalledWith(
      expect.objectContaining({
        repoPath: "/repo",
        request: expect.objectContaining({ base_ref: "refs/heads/release", branch_name: "new-task-branch" }),
      }),
    );
  });

  it.each(["title", "session cap"] as const)("does not rewrite a reopened draft until a %s edit", async (field) => {
    vi.mocked(artifactReads.readArtifactText).mockResolvedValueOnce("Saved description");
    const saved = { ...draftTask, draft_base_ref: "refs/heads/release" };
    vi.useFakeTimers();
    try {
      await act(async () => {
        render(<CreateTaskPage initialDraft={saved} activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
      });
      expect(screen.getByRole("region", { name: /workflow preview$/ })).toBeDefined();
      expect(screen.getByPlaceholderText(/Describe the feature/)).toHaveProperty("value", "Saved description");
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
      expect(taskWrites.writeDraftForRepo).not.toHaveBeenCalled();
      if (field === "title") fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Edited draft" } });
      else fireEvent.change(screen.getByRole("spinbutton", { name: "Maximum live sessions" }), { target: { value: "7" } });
      await act(async () => vi.advanceTimersByTimeAsync(1_000));
      expect(taskWrites.writeDraftForRepo).toHaveBeenCalledOnce();
      expect(taskWrites.writeDraftForRepo).toHaveBeenCalledWith(
        expect.objectContaining({ draftBaseRef: "refs/heads/release", ...(field === "title" ? { name: "Edited draft" } : { maxLiveSessions: 7 }) }),
      );
    } finally {
      cleanup();
      vi.useRealTimers();
    }
  });
});

describe("v2 task creation", () => {
  it("requires a positive u32 cap and always creates a dedicated worktree", async () => {
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: /workflow preview$/ });
    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "New task" } });
    const cap = screen.getByRole("spinbutton", { name: "Maximum live sessions" });
    expect(cap).toHaveProperty("value", "10");
    expect(screen.queryByRole("checkbox", { name: "Use worktree" })).toBeNull();
    for (const value of ["0", "-1", "1.5", "4294967296"]) {
      fireEvent.change(cap, { target: { value } });
      expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", true);
      fireEvent.keyDown(screen.getByPlaceholderText("New task name…"), { key: "Enter", metaKey: true });
    }
    expect(taskWrites.createTaskForRepo).not.toHaveBeenCalled();
    fireEvent.change(cap, { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await screen.findByRole("button", { name: "Open task" });
    expect(taskWrites.createTaskForRepo).toHaveBeenCalledWith(expect.objectContaining({ request: expect.objectContaining({ max_live_sessions: 3 }) }));
  });

  it.each(["started", "queued", "not_requested"] as const)("opens task detail automatically after successful creation (%s)", async (start) => {
    vi.mocked(taskWrites.createTaskForRepo).mockResolvedValue({
      ...readyReply,
      start,
      sessions: [{ id: "root-a" }, { id: "root-b" }] as CreateTaskResult["sessions"],
    });
    function CreationFlow() {
      const [destination, setDestination] = useState("");
      return destination ? (
        <h1>{destination}</h1>
      ) : (
        <CreateTaskPage
          activeRepo="/repo"
          knownRepos={["/repo"]}
          onCancel={() => {}}
          onCreated={(result) => setDestination(result.selectedSessionId ? `Session: ${result.selectedSessionId}` : `Task detail: ${result.task?.slug}`)}
        />
      );
    }
    render(<CreationFlow />);
    await screen.findByRole("region", { name: /workflow preview$/ });
    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "New task" } });
    if (start === "not_requested") fireEvent.click(screen.getByRole("checkbox", { name: "Start eligible sessions after creation" }));
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await screen.findByRole("heading", { name: "Task detail: new-task" });
    expect(screen.queryByRole("button", { name: "Open task" })).toBeNull();
  });

  it("keeps attachment warnings visible before opening a ready task", async () => {
    vi.mocked(taskWrites.createTaskForRepo).mockResolvedValue({
      ...readyReply,
      errors: [{ stage: "attachments", code: "import_failed", message: "Could not copy evidence.pdf" }],
    });
    const onCreated = vi.fn();
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={onCreated} />);
    await screen.findByRole("region", { name: /workflow preview$/ });
    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "New task" } });
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await screen.findByText(/attachments: Could not copy evidence.pdf/);
    expect(onCreated).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Open task" }));
    expect(onCreated).toHaveBeenCalledOnce();
  });

  it("keeps partial multi-root results inspectable without repeating creation or spawning", async () => {
    const reply = {
      ...readyReply,
      creation: "partial",
      start: "failed",
      sessions: [{ id: "root-a" }, { id: "root-b" }],
      executions: [
        { id: "a", candidate: { step_key: "build" }, lifecycle: "running", error: null },
        { id: "b", candidate: { step_key: "review" }, lifecycle: "launch_failed", error: "Runner unavailable" },
      ],
      errors: [{ stage: "launch", code: "spawn_failed", message: "Runner unavailable" }],
    } as CreateTaskResult;
    vi.mocked(taskWrites.createTaskForRepo).mockResolvedValue(reply);
    const onCreated = vi.fn();
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={onCreated} />);
    await screen.findByRole("region", { name: /workflow preview$/ });
    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "New task" } });
    const create = screen.getByRole("button", { name: "Create task" });
    fireEvent.click(create);
    fireEvent.click(create);
    await screen.findByRole("button", { name: "Open session root-b" });
    expect(screen.getByText(/review: launch_failed/)).toBeDefined();
    expect(screen.getByText(/launch: Runner unavailable/)).toBeDefined();
    expect(onCreated).not.toHaveBeenCalled();
    expect(toastSpies.error).toHaveBeenCalledWith(expect.stringContaining("Runner unavailable"));
    expect(toastSpies.success).not.toHaveBeenCalled();
    await waitFor(() => expect(taskMutationGuard.currentKind()).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Open session root-b" }));
    expect(onCreated).toHaveBeenCalledWith(expect.objectContaining({ repoPath: "/repo", task: reply.task, selectedSessionId: "root-b" }));
    expect(taskWrites.createTaskForRepo).toHaveBeenCalledTimes(1);
    expect(sessionWrites.createSession).not.toHaveBeenCalled();
    expect(sessionWrites.startSession).not.toHaveBeenCalled();
  });

  it("waits for the stable draft identity and stops autosave throughout promotion", async () => {
    let resolveSave!: (task: Task) => void;
    const saved = new Promise<Task>((resolve) => {
      resolveSave = resolve;
    });
    vi.mocked(taskWrites.writeDraftForRepo).mockReturnValueOnce(saved);
    render(
      <CreateTaskPage initialDraft={draftTask} initialPlaybook={sources[2].source.reference} activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />,
    );
    await screen.findByRole("region", { name: /workflow preview$/ });
    expect(screen.getByRole("radio", { name: "SuperDevelop — bundled/superdevelop" })).toHaveProperty("checked", true);
    expect(screen.getByRole("radio", { name: /Repository SuperDevelop/ })).toHaveProperty("checked", false);
    fireEvent.change(screen.getByLabelText("Starting branch"), { target: { value: "refs/heads/release" } });
    fireEvent.change(screen.getByLabelText("New task branch"), { target: { value: "destination" } });
    await waitFor(() => expect(taskWrites.writeDraftForRepo).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Late edit" } });
    fireEvent.change(screen.getByLabelText("Starting branch"), { target: { value: "refs/heads/main" } });
    expect(taskWrites.createTaskForRepo).not.toHaveBeenCalled();
    await act(async () => resolveSave({ slug: "stable-draft" } as Task));
    await screen.findByRole("button", { name: "Open task" });
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 450));
    });
    expect(taskWrites.writeDraftForRepo).toHaveBeenCalledTimes(1);
    expect(taskWrites.createTaskForRepo).toHaveBeenCalledTimes(1);
    expect(taskWrites.createTaskForRepo).toHaveBeenCalledWith(
      expect.objectContaining({
        request: expect.objectContaining({
          draft_slug: "stable-draft",
          requested_slug: "final-task",
          name: "Draft task",
          base_ref: "refs/heads/release",
          branch_name: "destination",
        }),
      }),
    );
  });

  it("keeps a partial reply without a task identity visible and blocks repeated creation", async () => {
    vi.mocked(taskWrites.createTaskForRepo).mockResolvedValue({
      ...readyReply,
      task: null,
      creation: "partial",
      errors: [{ stage: "provisioning", code: "ambiguous", message: "Inspect durable state" }],
    });
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: /workflow preview$/ });
    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "New task" } });
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await screen.findByText(/provisioning: Inspect durable state/);
    expect(screen.getByRole("button", { name: "Open task" })).toHaveProperty("disabled", true);
    fireEvent.keyDown(screen.getByPlaceholderText("New task name…"), { key: "Enter", metaKey: true });
    expect(taskWrites.createTaskForRepo).toHaveBeenCalledTimes(1);
  });

  it("says nothing was created when the daemon refuses the request, and lets the person try again", async () => {
    const { TaskRefused } = await import("../sync/tasks");
    vi.mocked(taskWrites.createTaskForRepo).mockRejectedValue(new TaskRefused("unsupported graph harness 'omp'"));
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: /workflow preview$/ });
    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "New task" } });
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await screen.findByText("Couldn't create the task. Nothing was created.");
    expect(screen.queryByText(/Creation outcome is unknown/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(taskWrites.createTaskForRepo).toHaveBeenCalledTimes(2));
  });

  it("freezes creation and autosave after a lost provisioning reply", async () => {
    vi.mocked(taskWrites.createTaskForRepo).mockRejectedValue(new Error("Connection closed"));
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: /workflow preview$/ });
    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "New task" } });
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await screen.findByText(/Creation outcome is unknown/);
    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Another name" } });
    fireEvent.keyDown(screen.getByPlaceholderText("New task name…"), { key: "Enter", metaKey: true });
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 450));
    });
    expect(taskWrites.createTaskForRepo).toHaveBeenCalledTimes(1);
    expect(taskWrites.writeDraftForRepo).not.toHaveBeenCalled();
  });
});

describe("task creation feedback", () => {
  it("signals opened before repository settings settle", async () => {
    let finishConfig!: (config: Config) => void;
    readEffectiveConfig.mockReturnValue(
      new Promise<Config>((resolve) => {
        finishConfig = resolve;
      }),
    );
    const onOpened = vi.fn();
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} onOpened={onOpened} />);
    await waitFor(() => expect(onOpened).toHaveBeenCalledTimes(1));
    finishConfig({ defaults: { harness: "claude", model: "", playbook: { scope: "bundled", key: "superdevelop" }, draft_autosave: true } } as Config);
  });

  const startCreate = async (onCreated: (result: TargetedCreateResult) => void) => {
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={onCreated} />);
    await screen.findByRole("region", { name: /workflow preview$/ });
    fireEvent.change(await screen.findByPlaceholderText("New task name…"), { target: { value: "Slow task" } });
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
  };

  it("shows the loader the instant Create is clicked and resolves it when the task lands", async () => {
    const result: CreateTaskResult = {
      ...readyReply,
      task: { name: "Slow task", slug: "slow-task", branch: "slow-task", worktree: "/repo/.alinery/worktrees/slow-task" } as Task,
      sessions: [{ id: "s-slow-task", harness: "vinculum" }] as CreateTaskResult["sessions"],
      attachment_errors: [],
    };
    let finishCreate!: (result: CreateTaskResult) => void;
    vi.mocked(taskWrites.createTaskForRepo).mockReturnValue(
      new Promise<CreateTaskResult>((resolve) => {
        finishCreate = resolve;
      }),
    );
    const onCreated = vi.fn();
    const onBusy = vi.fn();
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={onCreated} onBusy={onBusy} />);
    await screen.findByRole("region", { name: /workflow preview$/ });
    fireEvent.change(await screen.findByPlaceholderText("New task name…"), { target: { value: "Slow task" } });
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    expect(onBusy).toHaveBeenCalledWith("create");
    expect(screen.getByRole("button", { name: "Creating…" })).toBeDefined();
    expect(screen.getByText(/Creating New Task… You can keep using Alinery/)).toBeDefined();
    expect(toastSpies.success).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();

    await waitFor(() => expect(taskWrites.createTaskForRepo).toHaveBeenCalledOnce());
    finishCreate(result);
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith({ ...result, repoPath: "/repo" }));
    await waitFor(() => expect(onBusy).toHaveBeenCalledWith(null));
    expect(toastSpies.success).toHaveBeenCalledWith("Task created");
    expect(toastSpies.error).not.toHaveBeenCalled();
  });

  it("resolves the loader to an error and keeps the typed name when the creation reply is lost", async () => {
    vi.mocked(taskWrites.createTaskForRepo).mockRejectedValue(new Error("worktree add failed"));
    const onCreated = vi.fn();
    await startCreate(onCreated);

    await waitFor(() => expect(toastSpies.error).toHaveBeenCalledWith(expect.stringContaining("worktree add failed")));
    expect(await screen.findByText(/Creation outcome is unknown/)).toBeDefined();
    expect(toastSpies.success).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
    expect(screen.getByPlaceholderText("New task name…")).toHaveProperty("value", "Slow task");
    expect(taskMutationGuard.currentKind()).toBeNull();
    expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", true);
  });

  it("refuses to start while a duplicate from another surface is running", async () => {
    const onCreated = vi.fn();
    taskMutationGuard.claim("duplicate");
    await startCreate(onCreated);

    await waitFor(() => expect(toastSpies.toast).toHaveBeenCalledWith("A task is already being duplicated — wait for it to finish.", "error"));
    expect(taskWrites.createTaskForRepo).not.toHaveBeenCalled();
    expect(toastSpies.loading).not.toHaveBeenCalled();
  });
});

describe("clipboard task attachments", () => {
  beforeEach(() => {
    // JSDOM cannot render blob URLs; keep File and FileReader real for byte assertions.
    let nextUrl = 0;
    vi.stubGlobal(
      "URL",
      class extends URL {
        static createObjectURL = vi.fn(() => `blob:clipboard-test-${nextUrl++}`);
        static revokeObjectURL = vi.fn();
      },
    );
  });

  const openForm = async () => {
    render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: /workflow preview$/ });
    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Clipboard evidence" } });
  };

  const paste = (target: HTMLElement, files: File[], text = "", filesOnly = false) => {
    const event = createEvent.paste(target, {
      clipboardData: {
        items: filesOnly ? [] : files.map((file) => ({ kind: "file", type: file.type, getAsFile: () => file })),
        files,
        getData: (type: string) => (type === "text/plain" ? text : ""),
      },
    });
    fireEvent(target, event);
    return event;
  };

  it("restores autosaved pasted image bytes on reopen and persists image-only removal", async () => {
    let saved: DraftAttachments = { entries: [], images: [] };
    vi.mocked(taskWrites.writeDraftForRepo).mockImplementation(async (args) => {
      if (!args.draftAttachments) throw new Error("Missing draft attachments");
      saved = structuredClone(args.draftAttachments);
      return { slug: draftTask.slug } as Task;
    });
    vi.mocked(taskWrites.readDraftAttachmentsForRepo).mockImplementation(async () => structuredClone(saved));
    const first = render(<CreateTaskPage initialDraft={draftTask} activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", false));
    paste(screen.getByPlaceholderText(/Describe the feature/), [new File([new Uint8Array([0, 255, 128, 1])], "image.png", { type: "image/png" })]);
    await waitFor(() => expect(saved.images).toEqual([{ name: expect.stringMatching(/\.png$/), bytes: "AP+AAQ==", mime_type: "image/png" }]));
    const imageName = saved.images[0].name;
    first.unmount();

    const second = render(<CreateTaskPage initialDraft={draftTask} activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    expect(await screen.findByRole("img", { name: `Preview of ${imageName}` })).toHaveProperty("src", expect.stringContaining("blob:"));
    await waitFor(() => expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", false));
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(taskWrites.createTaskForRepo).toHaveBeenCalledOnce());
    expect(vi.mocked(taskWrites.createTaskForRepo).mock.calls[0][0].request.attachments).toEqual([{ name: imageName, bytes: "AP+AAQ==" }]);
    await waitFor(() => expect(taskMutationGuard.currentKind()).toBeNull());
    second.unmount();

    const third = render(<CreateTaskPage initialDraft={draftTask} activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("img", { name: `Preview of ${imageName}` });
    fireEvent.click(screen.getByRole("button", { name: `Remove ${imageName}` }));
    await waitFor(() => expect(saved.images).toEqual([]));
    third.unmount();
    render(<CreateTaskPage initialDraft={draftTask} activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", false));
    expect(screen.queryByRole("img", { name: `Preview of ${imageName}` })).toBeNull();
  });

  it("flushes pasted images when leaving before the autosave debounce", async () => {
    let saved: DraftAttachments = { entries: [], images: [] };
    vi.mocked(taskWrites.writeDraftForRepo).mockImplementation(async (args) => {
      if (!args.draftAttachments) throw new Error("Missing draft attachments");
      saved = structuredClone(args.draftAttachments);
      return { slug: draftTask.slug } as Task;
    });
    vi.mocked(taskWrites.readDraftAttachmentsForRepo).mockImplementation(async () => structuredClone(saved));
    const form = render(<CreateTaskPage initialDraft={draftTask} activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", false));
    paste(screen.getByPlaceholderText(/Describe the feature/), [new File([new Uint8Array([255])], "image.png", { type: "image/png" })]);
    form.unmount();
    await waitFor(() => expect(saved.images[0]?.bytes).toBe("/w=="));
    render(<CreateTaskPage initialDraft={draftTask} activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    expect(await screen.findByRole("img", { name: `Preview of ${saved.images[0].name}` })).toHaveProperty("src", expect.stringContaining("blob:"));
  });

  it("merges pending hydration with user attachments and releases restored previews on unmount", async () => {
    const loaded = deferred<DraftAttachments>();
    vi.mocked(taskWrites.readDraftAttachmentsForRepo).mockReturnValueOnce(loaded.promise);
    const form = render(<CreateTaskPage initialDraft={draftTask} activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByLabelText("Build model");
    paste(screen.getByPlaceholderText(/Describe the feature/), [new File([new Uint8Array([2])], "image.png", { type: "image/png" })]);
    const entry = screen.getByPlaceholderText(/Paste file paths/);
    fireEvent.change(entry, { target: { value: "/new.png" } });
    fireEvent.keyDown(entry, { key: "Enter" });
    await act(async () => loaded.resolve({ entries: ["/saved.png", "https://example.com/image"], images: [{ name: "saved.png", bytes: "AQ==", mime_type: "image/png" }] }));
    expect(screen.getByRole("img", { name: "Preview of saved.png" })).toHaveProperty("src", expect.stringContaining("blob:"));
    await waitFor(() =>
      expect(taskWrites.writeDraftForRepo).toHaveBeenCalledWith(
        expect.objectContaining({
          draftAttachments: {
            entries: ["/saved.png", "https://example.com/image", "/new.png"],
            images: [
              { name: "saved.png", bytes: "AQ==", mime_type: "image/png" },
              { name: expect.any(String), bytes: "Ag==", mime_type: "image/png" },
            ],
          },
        }),
      ),
    );
    const previews = screen.getAllByRole("img").map((image) => image.getAttribute("src"));
    form.unmount();
    for (const preview of previews) expect(URL.revokeObjectURL).toHaveBeenCalledWith(preview);
  });

  it("shows hydration errors and does not overwrite unread attachments or create", async () => {
    vi.mocked(taskWrites.readDraftAttachmentsForRepo).mockRejectedValueOnce(new Error("unreadable snapshot"));
    render(<CreateTaskPage initialDraft={draftTask} activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByText(/Couldn't load draft attachments:.*unreadable snapshot/);
    fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Edited title" } });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 450));
    });
    expect(taskWrites.writeDraftForRepo).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Create task" })).toHaveProperty("disabled", true);
  });

  it("does not allocate restored previews after unmount", async () => {
    const loaded = deferred<DraftAttachments>();
    vi.mocked(taskWrites.readDraftAttachmentsForRepo).mockReturnValueOnce(loaded.promise);
    const form = render(<CreateTaskPage initialDraft={draftTask} activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    form.unmount();
    await act(async () => loaded.resolve({ entries: [], images: [{ name: "saved.png", bytes: "AQ==", mime_type: "image/png" }] }));
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it.each([
    ["Description", /Describe the feature/, "image/png", "image.png", false],
    ["Evidence", /Logs, stack traces/, "image/jpeg", "image.jpg", false],
    ["Attachments", /Paste file paths/, "image/png", "image.png", true],
  ] as const)("includes bytes pasted into %s exactly once in the creation package", async (_target, placeholder, type, name, filesOnly) => {
    await openForm();
    // Non-text octets and padding expose lossy text encoding and data-URL prefixes.
    const bytes = new Uint8Array([0, 255, 128, 1]);
    paste(screen.getByPlaceholderText(placeholder), [new File([bytes], name, { type })], "", filesOnly);
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(taskWrites.createTaskForRepo).toHaveBeenCalledOnce());
    const submitted = vi.mocked(taskWrites.createTaskForRepo).mock.calls[0][0];
    expect(submitted.repoPath).toBe("/repo");
    expect(submitted.request.attachments).toEqual([{ name: expect.stringMatching(/^[^/\\]+\.(png|jpg|jpeg)$/), bytes: "AP+AAQ==" }]);
  });

  it("keeps repeated clipboard names independent and submits only the unremoved image", async () => {
    await openForm();
    const target = screen.getByPlaceholderText(/Describe the feature/);
    paste(target, [new File([new Uint8Array([1])], "image.png", { type: "image/png" })]);
    paste(target, [new File([new Uint8Array([2])], "image.png", { type: "image/png" })]);
    const remove = screen.getAllByRole("button", { name: /remove/i });
    expect(remove).toHaveLength(2);
    fireEvent.click(remove[0]);
    expect(screen.getAllByRole("button", { name: /remove/i })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(taskWrites.createTaskForRepo).toHaveBeenCalledOnce());
    expect(vi.mocked(taskWrites.createTaskForRepo).mock.calls[0][0].request.attachments).toEqual([{ name: expect.stringMatching(/^[^/\\]+\.png$/), bytes: "Ag==" }]);
  });

  it("cancels image-only insertion but leaves mixed text and ordinary paste native", async () => {
    await openForm();
    const target = screen.getByPlaceholderText(/Logs, stack traces/);
    const image = new File([new Uint8Array([255])], "image.png", { type: "image/png" });
    const text = paste(target, [], "replace selection");
    const nonImage = paste(target, [new File(["not an image"], "note.txt", { type: "text/plain" })]);
    const mixed = paste(target, [image], "caption");
    const imageOnly = paste(target, [image]);
    expect({
      text: text.defaultPrevented,
      nonImage: nonImage.defaultPrevented,
      mixed: mixed.defaultPrevented,
      imageOnly: imageOnly.defaultPrevented,
    }).toEqual({ text: false, nonImage: false, mixed: false, imageOnly: true });
    fireEvent.click(screen.getByRole("button", { name: "Create task" }));
    await waitFor(() => expect(taskWrites.createTaskForRepo).toHaveBeenCalledOnce());
    const attachments = vi.mocked(taskWrites.createTaskForRepo).mock.calls[0][0].request.attachments;
    expect(attachments?.map((attachment) => (attachment as TaskAttachment).bytes)).toEqual(["/w==", "/w=="]);
    expect(new Set(attachments?.map((attachment) => attachment.name)).size).toBe(2);
  });

  describe("clipboard follow-through", () => {
    let dropFiles: (paths: string[]) => void;

    beforeEach(() => {
      vi.mocked(taskWrites.createTaskForRepo).mockReset().mockResolvedValue(readyReply);
      vi.mocked(taskWrites.prepareTaskAttachments).mockReset().mockResolvedValue({ attachments: [], attachment_urls: [], attachment_errors: [] });
      vi.mocked(ipc.pickAttachmentFilesDialog).mockReset().mockResolvedValue([]);
      vi.mocked(taskWrites.deleteDraftForRepo).mockReset().mockResolvedValue(undefined);
      vi.mocked(artifactReads.readArtifactText).mockReset().mockResolvedValue("Saved description");
      vi.mocked(ipc.getCurrentWebview).mockReturnValue({
        onDragDropEvent: async (handler) => {
          dropFiles = (paths) => handler({ event: "tauri://drag-drop", id: 0, payload: { type: "drop", paths, position: { x: 0, y: 0 } } } as Parameters<typeof handler>[0]);
          return () => {};
        },
      } as Webview);
    });

    afterEach(() => {
      vi.restoreAllMocks();
      vi.mocked(taskWrites.prepareTaskAttachments).mockReset().mockResolvedValue({ attachments: [], attachment_urls: [], attachment_errors: [] });
      vi.mocked(ipc.pickAttachmentFilesDialog).mockReset();
      vi.mocked(taskWrites.deleteDraftForRepo).mockReset();
      vi.mocked(artifactReads.readArtifactText).mockReset();
      vi.mocked(ipc.getCurrentWebview)
        .mockReset()
        .mockReturnValue({
          onDragDropEvent: async () => () => {},
        } as unknown as Webview);
    });

    const image = (bytes: number[], name = "image.png", size?: number) => {
      const file = new File([new Uint8Array(bytes)], name, { type: "image/png" });
      // Admission uses metadata; encoding still reads real tiny binary bytes.
      if (size !== undefined) Object.defineProperty(file, "size", { value: size });
      return file;
    };
    const addEntry = (value: string) => {
      const input = screen.getByPlaceholderText(/Paste file paths/);
      fireEvent.change(input, { target: { value } });
      fireEvent.keyDown(input, { key: "Enter" });
    };
    const submittedBytes = () =>
      vi
        .mocked(taskWrites.createTaskForRepo)
        .mock.calls[0][0].request.attachments?.map((attachment) => Array.from(atob((attachment as TaskAttachment).bytes), (character) => character.charCodeAt(0)));
    const visibleErrors = () =>
      screen
        .getAllByRole("alert")
        .map((element) => element.textContent)
        .join("\n");

    it("retains valid image siblings while reporting unusable clipboard entries", async () => {
      await openForm();
      const target = screen.getByPlaceholderText(/Describe the feature/);
      const files = [image([], "empty.png"), image([9], "too-large.png", 25 * 1024 * 1024 + 1), image([0, 255, 128]), image([3], "exact.png", 25 * 1024 * 1024)];
      const event = createEvent.paste(target, {
        clipboardData: {
          items: [{ kind: "file", type: "image/png", getAsFile: () => null }, ...files.map((file) => ({ kind: "file", type: file.type, getAsFile: () => file }))],
          files,
          getData: () => "",
        },
      });
      fireEvent(target, event);
      expect(event.defaultPrevented).toBe(true);
      expect(visibleErrors()).toMatch(/clipboard|unavailable|read/i);
      expect(visibleErrors()).toMatch(/empty|zero|non.empty/i);
      expect(visibleErrors()).toMatch(/25|too large|size/i);
      expect(screen.getAllByRole("button", { name: /remove/i })).toHaveLength(2);
      fireEvent.click(screen.getByRole("button", { name: "Create task" }));
      await waitFor(() => expect(taskWrites.createTaskForRepo).toHaveBeenCalledOnce());
      expect(submittedBytes()).toEqual([[0, 255, 128], [3]]);
    });

    it("keeps an undecodable preview attachable with a safe generated name", async () => {
      await openForm();
      paste(screen.getByPlaceholderText(/Describe the feature/), [image([0, 255, 128, 1], "../private\\unsafe.exe")]);
      const preview = screen.getByRole("img");
      const remove = screen.getByRole("button", { name: /remove/i });
      const row = remove.parentElement;
      expect(row?.textContent).toMatch(/4\s*(B|bytes)/i);
      fireEvent.error(preview);
      expect(screen.getByText(/preview.*unavailable|unable.*preview/i)).toBeDefined();
      expect(screen.queryByRole("img")).toBeNull();
      expect(screen.getByRole("button", { name: /remove/i })).toBe(remove);
      fireEvent.click(screen.getByRole("button", { name: "Create task" }));
      await waitFor(() => expect(taskWrites.createTaskForRepo).toHaveBeenCalledOnce());
      const attachment = vi.mocked(taskWrites.createTaskForRepo).mock.calls[0][0].request.attachments?.[0];
      expect(attachment?.name).toMatch(/^[^/\\]+\.png$/);
      expect(attachment?.name).not.toMatch(/private|unsafe|\.\./);
      expect(row?.textContent).toContain(attachment?.name);
      expect(submittedBytes()).toEqual([[0, 255, 128, 1]]);
    });

    it("releases image resources only when their staging lifetime ends", async () => {
      const live = new Set<string>();
      let serial = 0;
      vi.mocked(URL.createObjectURL).mockImplementation(() => {
        const url = `blob:owned-${serial++}`;
        live.add(url);
        return url;
      });
      vi.mocked(URL.revokeObjectURL).mockImplementation((url) => {
        expect(live.delete(url)).toBe(true);
      });
      const props = { activeRepo: "/repo", knownRepos: ["/repo", "/other"], initialDraft: draftTask, onCancel: () => {}, onCreated: () => {} };
      const view = render(
        <StrictMode>
          <CreateTaskPage {...props} />
        </StrictMode>,
      );
      await screen.findByRole("region", { name: /workflow preview$/ });
      await screen.findByDisplayValue("Saved description");
      paste(screen.getByPlaceholderText(/Describe the feature/), [image([1]), image([2])]);
      const previews = screen.getAllByRole("img").map((element) => element.getAttribute("src"));
      expect(new Set(previews)).toEqual(live);
      fireEvent.click(screen.getAllByRole("button", { name: /remove/i })[0]);
      expect(live).toEqual(new Set([previews[1]]));
      view.rerender(
        <StrictMode>
          <CreateTaskPage {...props} />
        </StrictMode>,
      );
      fireEvent.change(screen.getByLabelText("Repository"), { target: { value: "/other" } });
      await screen.findByRole("region", { name: /workflow preview$/ });
      expect(screen.getByRole("img").getAttribute("src")).toBe(previews[1]);
      expect(live).toEqual(new Set([previews[1]]));
      fireEvent.change(screen.getByLabelText("Repository"), { target: { value: "/repo" } });
      await screen.findByRole("region", { name: /workflow preview$/ });
      vi.mocked(taskWrites.deleteDraftForRepo).mockRejectedValueOnce(new Error("Draft deletion denied"));
      fireEvent.click(screen.getByRole("button", { name: "Clear draft" }));
      await screen.findByText(/Couldn't clear the draft/);
      expect(live).toEqual(new Set([previews[1]]));
      expect(screen.getAllByRole("button", { name: /remove/i })).toHaveLength(1);
      fireEvent.click(screen.getByRole("button", { name: "Clear draft" }));
      await waitFor(() => expect(screen.queryByRole("button", { name: /remove/i })).toBeNull());
      expect(live.size).toBe(0);
      paste(screen.getByPlaceholderText(/Describe the feature/), [image([3])]);
      expect(live.size).toBe(1);
      view.unmount();
      expect(live.size).toBe(0);
      render(
        <StrictMode>
          <CreateTaskPage {...props} />
        </StrictMode>,
      );
      await screen.findByDisplayValue("Saved description");
      expect(screen.queryByRole("button", { name: /remove/i })).toBeNull();
      expect(screen.queryByRole("img")).toBeNull();
      expect(live.size).toBe(0);
    });

    it.each(["preparation", "error", "abort"] as const)("retains pasted bytes for retry after preparation or encoding failure (%s)", async (failure) => {
      await openForm();
      paste(screen.getByPlaceholderText(/Describe the feature/), [image([0, 255, 128, 1])]);
      const preview = screen.getByRole("img").getAttribute("src");
      const prepared = deferred<PreparedTaskAttachments>();
      vi.mocked(taskWrites.prepareTaskAttachments).mockReturnValueOnce(prepared.promise);
      let reader: FileReader | undefined;
      if (failure !== "preparation") {
        vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementationOnce(function (this: FileReader) {
          reader = this;
        });
      }
      fireEvent.click(screen.getByRole("button", { name: "Create task" }));
      await waitFor(() => expect(taskWrites.prepareTaskAttachments).toHaveBeenCalledOnce());
      if (failure === "preparation") {
        await act(async () => prepared.reject(new Error("Path read failed")));
      } else {
        await act(async () => prepared.resolve({ attachments: [], attachment_urls: [], attachment_errors: [] }));
        await waitFor(() => expect(reader).toBeDefined());
        act(() => reader?.dispatchEvent(new ProgressEvent(failure)));
      }
      await screen.findByText(/Couldn't prepare task attachments/);
      await waitFor(() => expect(taskMutationGuard.currentKind()).toBeNull());
      expect(taskWrites.createTaskForRepo).not.toHaveBeenCalled();
      expect(screen.queryByText(/Creation outcome is unknown/)).toBeNull();
      expect(screen.getByRole("img").getAttribute("src")).toBe(preview);
      expect(URL.revokeObjectURL).not.toHaveBeenCalled();
      addEntry("/retry.txt");
      expect(screen.getByText("/retry.txt")).toBeDefined();
      fireEvent.click(screen.getByRole("button", { name: "Remove /retry.txt" }));
      expect(screen.getAllByRole("button", { name: /remove/i })).toHaveLength(1);
      fireEvent.click(screen.getByRole("button", { name: "Create task" }));
      await waitFor(() => expect(taskWrites.createTaskForRepo).toHaveBeenCalledOnce());
      expect(submittedBytes()).toEqual([[0, 255, 128, 1]]);
      expect(taskWrites.prepareTaskAttachments).toHaveBeenCalledTimes(2);
    });

    it.each(["ready-with-errors", "partial", "unknown"] as const)("freezes the captured attachment package across late asynchronous mutations (%s)", async (outcome) => {
      const picker = deferred<string[]>();
      const preparation = deferred<PreparedTaskAttachments>();
      const creation = deferred<CreateTaskResult>();
      vi.mocked(ipc.pickAttachmentFilesDialog).mockReturnValueOnce(picker.promise);
      vi.mocked(taskWrites.prepareTaskAttachments).mockReturnValueOnce(preparation.promise);
      vi.mocked(taskWrites.createTaskForRepo).mockReturnValueOnce(creation.promise);
      const onCreated = vi.fn();
      render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo", "/other"]} onCancel={() => {}} onCreated={onCreated} />);
      await screen.findByRole("region", { name: /workflow preview$/ });
      fireEvent.change(screen.getByPlaceholderText("New task name…"), { target: { value: "Frozen evidence" } });
      addEntry("/captured.bin");
      paste(screen.getByPlaceholderText(/Describe the feature/), [image([0, 255]), image([128, 1])]);
      fireEvent.change(screen.getByLabelText("Repository"), { target: { value: "/other" } });
      await screen.findByRole("region", { name: /workflow preview$/ });
      fireEvent.change(screen.getByLabelText("Starting branch"), { target: { value: "refs/heads/release" } });
      fireEvent.click(screen.getByRole("button", { name: "Add files…" }));
      fireEvent.change(screen.getByPlaceholderText(/Paste file paths/), { target: { value: "/pending.txt" } });
      const initialPreviews = screen.getAllByRole("img").map((element) => element.getAttribute("src"));
      const mutate = () => {
        paste(screen.getByPlaceholderText(/Describe the feature/), [image([99])]);
        fireEvent.keyDown(screen.getByPlaceholderText(/Paste file paths/), { key: "Enter" });
        addEntry("/late-enter.txt");
        for (const remove of screen.getAllByRole("button", { name: /remove/i })) fireEvent.click(remove);
        act(() => dropFiles(["/late-drop.txt"]));
        fireEvent.click(screen.getByRole("button", { name: "Add files…" }));
        fireEvent.change(screen.getByLabelText("Repository"), { target: { value: "/repo" } });
        fireEvent.change(screen.getByLabelText("Starting branch"), { target: { value: "refs/heads/main" } });
      };
      const expectFrozen = () => {
        expect(screen.getByText("/captured.bin")).toBeDefined();
        expect(screen.queryByText("/pending.txt")).toBeNull();
        expect(screen.queryByText("/late-enter.txt")).toBeNull();
        expect(screen.queryByText("/late-drop.txt")).toBeNull();
        expect(screen.queryByText("/late-picker.txt")).toBeNull();
        expect(screen.getByPlaceholderText(/Paste file paths/)).toHaveProperty("value", "/pending.txt");
        expect(screen.getAllByRole("button", { name: /remove/i })).toHaveLength(3);
        expect(screen.getAllByRole("img").map((element) => element.getAttribute("src"))).toEqual(initialPreviews);
        expect(URL.revokeObjectURL).not.toHaveBeenCalled();
        expect(ipc.pickAttachmentFilesDialog).toHaveBeenCalledOnce();
      };
      fireEvent.click(screen.getByRole("button", { name: "Create task" }));
      await waitFor(() => expect(taskWrites.prepareTaskAttachments).toHaveBeenCalledWith("/other", ["/captured.bin"]));
      mutate();
      await act(async () => picker.resolve(["/late-picker.txt"]));
      expectFrozen();
      await act(async () => preparation.resolve({ attachments: [{ name: "captured.bin", upload_id: "up-captured" }], attachment_urls: [], attachment_errors: [] }));
      await waitFor(() => expect(taskWrites.createTaskForRepo).toHaveBeenCalledOnce());
      expect(vi.mocked(taskWrites.createTaskForRepo).mock.calls[0][0].repoPath).toBe("/other");
      expect(vi.mocked(taskWrites.createTaskForRepo).mock.calls[0][0].request.base_ref).toBe("refs/heads/release");
      // The staged file travels by id and keeps its place ahead of the pasted images.
      const sent = vi.mocked(taskWrites.createTaskForRepo).mock.calls[0][0].request.attachments ?? [];
      expect(sent[0]).toEqual({ name: "captured.bin", upload_id: "up-captured" });
      expect(sent.slice(1).map((attachment) => Array.from(atob((attachment as TaskAttachment).bytes), (character) => character.charCodeAt(0)))).toEqual([
        [0, 255],
        [128, 1],
      ]);
      if (outcome === "unknown") {
        await act(async () => creation.reject(new Error("Connection closed")));
        await screen.findByText(/Creation outcome is unknown/);
      } else {
        await act(async () =>
          creation.resolve({
            ...readyReply,
            creation: outcome === "partial" ? "partial" : "ready",
            errors: [{ stage: "attachments", code: "import_failed", message: "Omitted unavailable evidence" }],
          }),
        );
        await screen.findByText(/attachments: Omitted unavailable evidence/);
        expect(screen.getByRole("button", { name: "Open task" })).toBeDefined();
      }
      await waitFor(() => expect(taskMutationGuard.currentKind()).toBeNull());
      mutate();
      expectFrozen();
      fireEvent.keyDown(screen.getByPlaceholderText("New task name…"), { key: "Enter", metaKey: true });
      expect(taskWrites.createTaskForRepo).toHaveBeenCalledOnce();
      expect(onCreated).not.toHaveBeenCalled();
    });

    it("serializes pending draft clearing with button and keyboard creation", async () => {
      const deletion = deferred<void>();
      vi.mocked(taskWrites.deleteDraftForRepo).mockReturnValueOnce(deletion.promise);
      render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} initialDraft={draftTask} onCancel={() => {}} onCreated={() => {}} />);
      await screen.findByDisplayValue("Saved description");
      await screen.findByRole("region", { name: /workflow preview$/ });
      paste(screen.getByPlaceholderText(/Describe the feature/), [image([0, 255, 128])]);
      fireEvent.click(screen.getByRole("button", { name: "Clear draft" }));
      await waitFor(() => expect(taskWrites.deleteDraftForRepo).toHaveBeenCalledOnce());
      const create = screen.getByRole("button", { name: "Create task" });
      expect(create).toHaveProperty("disabled", true);
      fireEvent.click(create);
      fireEvent.keyDown(screen.getByPlaceholderText("New task name…"), { key: "Enter", metaKey: true });
      await act(async () => deletion.reject(new Error("Draft deletion denied")));
      await screen.findByText(/Couldn't clear the draft/);
      expect(taskWrites.prepareTaskAttachments).not.toHaveBeenCalled();
      expect(taskWrites.createTaskForRepo).not.toHaveBeenCalled();
      expect(screen.getAllByRole("img")).toHaveLength(1);
      expect(URL.revokeObjectURL).not.toHaveBeenCalled();
      expect(create).toHaveProperty("disabled", false);
      fireEvent.click(create);
      await waitFor(() => expect(taskWrites.createTaskForRepo).toHaveBeenCalledOnce());
      expect(submittedBytes()).toEqual([[0, 255, 128]]);
    });

    it.each(["clear", "unmount"] as const)("ignores picker completion after successful clear or unmount (%s)", async (end) => {
      const picker = deferred<string[]>();
      vi.mocked(ipc.pickAttachmentFilesDialog).mockReturnValueOnce(picker.promise);
      const props = { activeRepo: "/repo", knownRepos: ["/repo"], initialDraft: draftTask, onCancel: () => {}, onCreated: () => {} };
      const view = render(<CreateTaskPage {...props} />);
      await screen.findByDisplayValue("Saved description");
      paste(screen.getByPlaceholderText(/Describe the feature/), [image([1])]);
      fireEvent.click(screen.getByRole("button", { name: "Add files…" }));
      if (end === "clear") {
        fireEvent.click(screen.getByRole("button", { name: "Clear draft" }));
        await waitFor(() => expect(taskWrites.deleteDraftForRepo).toHaveBeenCalledOnce());
        await waitFor(() => expect(screen.getByPlaceholderText("New task name…")).toHaveProperty("value", ""));
      } else {
        view.unmount();
        render(<CreateTaskPage {...props} />);
        await screen.findByDisplayValue("Saved description");
      }
      await act(async () => picker.resolve(["/discarded-picker.txt"]));
      expect(screen.queryByText("/discarded-picker.txt")).toBeNull();
      expect(screen.queryByRole("button", { name: /remove/i })).toBeNull();
      expect(screen.queryByRole("img")).toBeNull();
      if (end === "clear") {
        view.unmount();
        render(<CreateTaskPage {...props} />);
        await screen.findByDisplayValue("Saved description");
        expect(screen.queryByRole("button", { name: /remove/i })).toBeNull();
      }
    });

    it("combines existing attachment inputs with pasted images without fetching URLs", async () => {
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      vi.mocked(ipc.pickAttachmentFilesDialog).mockResolvedValueOnce(["/picked.bin"]);
      vi.mocked(taskWrites.prepareTaskAttachments).mockResolvedValueOnce({
        attachments: [
          { name: "picked.bin", upload_id: "up-picked" },
          { name: "dropped.bin", upload_id: "up-dropped" },
        ],
        attachment_urls: ["https://example.test/evidence.png"],
        attachment_errors: ["Could not read /missing.bin"],
      });
      await openForm();
      fireEvent.click(screen.getByRole("button", { name: "Add files…" }));
      await screen.findByText("/picked.bin");
      act(() => dropFiles(["/dropped.bin"]));
      addEntry("/missing.bin");
      addEntry("https://example.test/evidence.png");
      paste(screen.getByPlaceholderText(/Paste file paths/), [image([255, 0, 128, 1])]);
      fireEvent.click(screen.getByRole("button", { name: "Create task" }));
      await waitFor(() => expect(taskWrites.createTaskForRepo).toHaveBeenCalledOnce());
      expect(taskWrites.prepareTaskAttachments).toHaveBeenCalledWith("/repo", ["/picked.bin", "/dropped.bin", "/missing.bin", "https://example.test/evidence.png"]);
      const request = vi.mocked(taskWrites.createTaskForRepo).mock.calls[0][0].request;
      // Files named on the form are staged on the daemon by id; pasted images travel as bytes.
      expect(request.attachments?.slice(0, 2)).toEqual([
        { name: "picked.bin", upload_id: "up-picked" },
        { name: "dropped.bin", upload_id: "up-dropped" },
      ]);
      expect(Array.from(atob(((request.attachments ?? [])[2] as TaskAttachment).bytes), (character) => character.charCodeAt(0))).toEqual([255, 0, 128, 1]);
      expect(request.attachments?.map((attachment) => attachment.name)).toEqual(["picked.bin", "dropped.bin", expect.stringMatching(/^[^/\\]+\.png$/)]);
      expect(request.attachment_urls).toEqual(["https://example.test/evidence.png"]);
      expect(request.attachment_errors).toEqual(["Could not read /missing.bin"]);
      expect(fetch).not.toHaveBeenCalled();
    });

    it("keeps pasted subtotal admission ordered and recovers allowance after removal", async () => {
      await openForm();
      const target = screen.getByPlaceholderText(/Describe the feature/);
      const limit = 25 * 1024 * 1024;
      paste(target, [
        image([1], "first.png", limit),
        image([99], "oversize.png", limit + 1),
        image([2], "second.png", limit),
        image([3], "third.png", limit),
        image([4], "fourth.png", limit),
      ]);
      expect(screen.getAllByRole("button", { name: /remove/i })).toHaveLength(4);
      paste(target, [image([88], "overflow.png")]);
      expect(visibleErrors()).toMatch(/100|total|combined/i);
      expect(screen.getAllByRole("button", { name: /remove/i })).toHaveLength(4);
      fireEvent.click(screen.getAllByRole("button", { name: /remove/i })[1]);
      paste(target, [image([5], "replacement.png", limit)]);
      expect(screen.getAllByRole("button", { name: /remove/i })).toHaveLength(4);
      fireEvent.click(screen.getByRole("button", { name: "Create task" }));
      await waitFor(() => expect(taskWrites.createTaskForRepo).toHaveBeenCalledOnce());
      expect(submittedBytes()).toEqual([[1], [3], [4], [5]]);
    });
  });
});

describe("page layout", () => {
  it("scrolls the picker to the playbook that is already selected", async () => {
    const scrolled: Element[] = [];
    Element.prototype.scrollIntoView = function scrollIntoView(this: Element) {
      scrolled.push(this);
    };
    try {
      render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
      await screen.findByRole("region", { name: "SuperDevelop workflow preview" });
      const card = scrolled[scrolled.length - 1] as HTMLElement;
      expect(card.classList.contains("selected")).toBe(true);
      expect(within(card).getByRole("radio", { name: "SuperDevelop — bundled/superdevelop" })).toHaveProperty("checked", true);
    } finally {
      // biome-ignore lint/performance/noDelete: jsdom has no scrollIntoView, so removing the stub restores it
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it("draws a playbook's ring in the picker, keeps the three sections open, and pins only the buttons", async () => {
    const withSteps = structuredClone(catalog);
    withSteps.candidates[0].steps = structuredClone(sources[0].definition.step);
    vi.mocked(playbookReads.listPlaybookCatalog).mockResolvedValue(withSteps);
    const { container } = render(<CreateTaskPage activeRepo="/repo" knownRepos={["/repo"]} onCancel={() => {}} onCreated={() => {}} />);
    await screen.findByRole("region", { name: "SuperDevelop workflow preview" });
    // Only the candidate that carries a step graph gets a ring.
    expect(container.querySelectorAll(".playbook-option .playbook-ring-mark")).toHaveLength(1);
    const footer = container.querySelector("footer") as HTMLElement;
    expect(footer.querySelector(".create-actions")?.textContent).toContain("Create task");
    expect(footer.textContent).not.toContain("Start eligible sessions after creation");
    for (const title of ["Additional context", "Steering settings", "Workspace settings"]) expect(screen.getByRole("heading", { name: new RegExp(`^${title}`) })).toBeTruthy();
    const workspace = screen.getByRole("heading", { name: "Workspace settings" }).parentElement as HTMLElement;
    expect(within(workspace).getByRole("checkbox", { name: "Start eligible sessions after creation" })).toBeTruthy();
  });
});
