import { createHash, webcrypto } from "node:crypto";
import { Code, ConnectError, type Transport } from "@connectrpc/connect";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { PromptSessionRequest } from "alinery-proto/alinery/v1/sessions_pb";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ROLLOUT_IMAGE_FIXTURES } from "../shared/rolloutImageFixtures";
import { DEFAULT_APPEARANCE } from "./appearance";
import { daemonTransport } from "./daemon/transport";
import * as ipc from "./ipc";
import { buildRollout } from "./rolloutModel";
import { EMPTY_SESSION_MESSAGE_DRAFT, type SessionMessageDraft, sessionMessageDraftKey } from "./sessionMessage";
import { TaskRollout } from "./TaskRollout";
import { fakeArtifacts } from "./test/artifactHooks";
import { fakeBoard } from "./test/boardHooks";
import { daemonHarness } from "./test/daemonHarness";
import { sessionDaemon } from "./test/sessionDaemon";
import { toast } from "./toast";
import type { ChatMaxWidth, SessionDisplayMeta, SessionObservation } from "./types";
import { SessionView } from "./views/SessionView";

vi.mock("./daemon/transport", () => ({ daemonTransport: vi.fn() }));
vi.mock("./ipc", async () => (await import("./test/mockIpc")).mockIpc());
vi.mock("./sync/artifacts", async (actual) => (await import("./test/artifactHooks")).artifactHooks(await actual()));
vi.mock("./sync/board", async (actual) => (await import("./test/boardHooks")).boardHooks(await actual()));
vi.mock("./sync/execution", async (actual) => (await import("./test/executionFeed")).executionHooks(await actual()));

type DropHandler = Parameters<ReturnType<typeof ipc.getCurrentWebview>["onDragDropEvent"]>[0];
const repo = "/rollout-repo";
const caption = "Compare these rollout fixtures.";
const owners = { a: "task", b: "other-task" } as const;
const key = (id: keyof typeof owners) => sessionMessageDraftKey(repo, owners[id], id);
const sessions: SessionDisplayMeta[] = Object.keys(owners).map((id, i) => ({
  id,
  name: `recipient-${id}`,
  worktree: "/w",
  created: 1 + i,
  started_at: 1 + i,
  ended_at: null,
  archived: false,
  phase: "",
  generic: true,
  harness: "vinculum",
  model: "",
  harness_resume_token: "",
  playbook: "",
}));
const idle: SessionObservation = {
  lifecycle: { state: "live" },
  checkpoint: {},
  transport: "rpc",
  state: {
    process: { state: "alive" },
    agent: { state: "idle" },
    playbook: { state: "in_progress" },
    adapter: "vinculum",
    message_adapter: "vinculum_bracketed_paste",
    compactions: [],
    compactionFailure: null,
  },
};
const bytesOf = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
let drafts: Record<string, SessionMessageDraft>;
let drops: Set<DropHandler>;
let prompts: { repo: string; request: PromptSessionRequest }[];
let failure: "" | "stat" | "copy" | "upload" | "read" | "prompt";
let status: "placed" | "queued";
let daemon: ReturnType<typeof sessionDaemon>;
let statWait: Promise<void> | undefined;
const storedNames = ["rollout-a-2.png", ...ROLLOUT_IMAGE_FIXTURES.slice(1).map((f) => f.name)];

function Fixture({ maxWidth = "900", standalone = false }: { maxWidth?: ChatMaxWidth; standalone?: boolean }) {
  const [state, setState] = useState(drafts);
  const view = (s: SessionDisplayMeta, bare?: Parameters<NonNullable<Parameters<typeof TaskRollout>[0]["renderSession"]>>[1]) => {
    const id = s.id as keyof typeof owners;
    return (
      <SessionView
        id={id}
        taskSlug={owners[id]}
        repoPath={repo}
        cwd="/w"
        phase=""
        harness="vinculum"
        model=""
        intent="attach"
        embedded={!standalone}
        bare={bare}
        appearance={DEFAULT_APPEARANCE}
        messageDraft={state[key(id)] ?? EMPTY_SESSION_MESSAGE_DRAFT}
        onMessageDraftChange={(next) => {
          drafts = { ...drafts, [key(id)]: next };
          setState(drafts);
        }}
        onAppearanceChange={() => {}}
        onBack={() => {}}
        onStartFresh={() => {}}
        onStartReviewHandoff={() => {}}
        onOpenRelatedTask={() => {}}
      />
    );
  };
  return standalone ? (
    view(sessions[0])
  ) : (
    <TaskRollout
      rows={buildRollout(sessions, undefined, [], () => true)}
      observations={{ a: idle, b: idle }}
      repoPath={repo}
      slug="task"
      now={4}
      maxWidth={maxWidth}
      renderSession={(s, bare) => view(s, bare)}
      onOpenSession={() => {}}
      onOpenArtifact={() => {}}
    />
  );
}

beforeEach(() => {
  drafts = {};
  drops = new Set();
  prompts = [];
  failure = "";
  status = "placed";
  statWait = undefined;
  fakeArtifacts.reset();
  fakeBoard.reset();
  fakeBoard.set({
    sessions: sessions.map((s) => ({
      ...s,
      repo_path: repo,
      task_slug: owners[s.id as keyof typeof owners],
      task_name: "Task",
      subtask_name: null,
      task_worktree: "/w",
      playbook_title: "",
      step_title: "",
      is_playbook_step: false,
    })),
  });
  daemon = sessionDaemon();
  for (const s of sessions) {
    daemon.show(repo, owners[s.id as keyof typeof owners], s.id, idle);
    daemon.setTranscript(s.id, [{ role: "user", text: `initial ${s.id}` }]);
  }
  vi.mocked(ipc.getCurrentWebview).mockReturnValue({
    onDragDropEvent: async (cb: DropHandler) => {
      drops.add(cb);
      return () => {
        drops.delete(cb);
      };
    },
  } as ReturnType<typeof ipc.getCurrentWebview>);
  vi.mocked(ipc.chatFileStat).mockImplementation(async (path) => {
    await statWait;
    if (failure === "stat") throw new Error("fixture stat failed");
    const f = ROLLOUT_IMAGE_FIXTURES.find((f) => path.endsWith(f.name));
    if (!f) throw new Error(`unexpected path ${path}`);
    return { name: f.name, bytes: bytesOf(f.base64).length };
  });
  vi.mocked(ipc.readLocalFile).mockImplementation(async (path) => {
    if (failure === "copy") throw new Error("fixture copy failed");
    const f = ROLLOUT_IMAGE_FIXTURES.find((f) => path.endsWith(f.name));
    if (!f) throw new Error(`unexpected local read ${path}`);
    return bytesOf(f.base64).buffer as ArrayBuffer;
  });
  vi.mocked(ipc.pickAttachmentFilesDialog).mockResolvedValue(ROLLOUT_IMAGE_FIXTURES.map((f) => `/tmp/${f.name}`));
  vi.spyOn(toast, "error").mockImplementation(() => "fixture-error");
  vi.stubGlobal("crypto", webcrypto);
  const blobs = new Map<string, Blob>();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL(blob: Blob) {
        const url = `blob:fixture-${blobs.size}`;
        blobs.set(url, blob);
        return url;
      }
      static revokeObjectURL() {}
    },
  );
  vi.stubGlobal("fetch", async (url: string) => {
    const blob = blobs.get(url);
    if (!blob) throw new Error(`unexpected network ${url}`);
    return {
      arrayBuffer: () =>
        new Promise<ArrayBuffer>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as ArrayBuffer);
          reader.onerror = reject;
          reader.readAsArrayBuffer(blob);
        }),
    };
  });
  const storage = new Map<string, Uint8Array>();
  for (const slug of Object.values(owners)) storage.set(`${slug}/rollout-a.png`, new Uint8Array([0]));
  const pending = new Map<string, { slug: string; name: string; size: number; sha: string; bytes: number[] }>();
  const transport = daemonHarness({
    sessions: {
      promptSession: async (req) => {
        if (failure === "prompt") throw new ConnectError("fixture prompt failed", Code.Unavailable);
        prompts.push({ repo, request: req });
        return { submissionId: `submission-${prompts.length}`, status };
      },
    },
    blobs: {
      beginUpload: async (req) => {
        if (failure === "upload") throw new ConnectError("fixture upload failed", Code.Unavailable);
        expect(req.target?.target.case).toBe("attachment");
        const ref = req.target?.target;
        if (ref?.case !== "attachment") throw new Error("wrong storage scope");
        expect(Object.values(owners)).toContain(ref.value.taskSlug);
        const uploadId = String(pending.size);
        pending.set(uploadId, { slug: ref.value.taskSlug, name: ref.value.name, size: Number(req.size), sha: req.sha256, bytes: [] });
        return { uploadId, chunkSize: 37 };
      },
      uploadChunk: async (req) => {
        const p = pending.get(req.uploadId);
        if (!p) throw new Error("unknown upload");
        expect(Number(req.offset)).toBe(p.bytes.length);
        p.bytes.push(...req.data);
        return {};
      },
      commitUpload: async (req) => {
        const p = pending.get(req.uploadId);
        if (!p) throw new Error("unknown commit");
        const bytes = Uint8Array.from(p.bytes);
        expect(bytes.length).toBe(p.size);
        expect(createHash("sha256").update(bytes).digest("hex")).toBe(p.sha);
        const name = storage.has(`${p.slug}/${p.name}`) ? p.name.replace(".png", "-2.png") : p.name;
        storage.set(`${p.slug}/${name}`, bytes);
        return { ref: { target: { case: "attachment", value: { taskSlug: p.slug, name } } } };
      },
      readBlob: async function* (req) {
        if (failure === "read") throw new ConnectError("fixture read failed", Code.Unavailable);
        const ref = req.ref?.target;
        if (ref?.case !== "attachment") throw new Error("wrong read scope");
        const bytes = storage.get(`${ref.value.taskSlug}/${ref.value.name}`);
        if (!bytes) throw new Error(`missing blob ${ref.value.taskSlug}/${ref.value.name}`);
        yield { data: bytes, total: BigInt(bytes.length), offset: 0n };
      },
    },
  }).transport;
  vi.mocked(daemonTransport).mockImplementation((selectedRepo) => {
    expect(selectedRepo).toBe(repo);
    const observations = daemon.transport(selectedRepo);
    return {
      unary: transport.unary,
      stream: ((method, ...args) => (method.parent.typeName.endsWith("BlobService") ? transport : observations).stream(method, ...args)) as Transport["stream"],
    };
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function mounted() {
  const result = render(<Fixture />);
  fireEvent.click(screen.getByRole("button", { name: "Show 2 agents" }));
  await waitFor(() => expect(drops.size).toBe(2));
  await screen.findByRole("textbox", { name: "Message or /command" });
  return result;
}
function select(id: "a" | "b") {
  fireEvent.click(screen.getByRole("button", { name: new RegExp(`recipient-${id}$`) }));
}
async function drop(paths = ROLLOUT_IMAGE_FIXTURES.map((f) => `/tmp/${f.name}`), type: "drop" | "enter" | "over" | "leave" = "drop") {
  await act(async () => {
    for (const cb of drops) cb({ payload: { type, paths, position: { x: 10, y: 10 } } } as Parameters<DropHandler>[0]);
  });
}
async function stage(entry: "paste" | "picker" | "drop") {
  if (entry === "drop") await drop();
  else if (entry === "picker") fireEvent.click(screen.getByRole("button", { name: "Attach files" }));
  else
    fireEvent.paste(screen.getByRole("textbox", { name: "Message or /command" }), {
      clipboardData: {
        files: ROLLOUT_IMAGE_FIXTURES.map((f) => new File([bytesOf(f.base64)], f.name, { type: f.mimeType })),
        items: [],
        getData: () => "",
      },
    });
}
const input = () => screen.getByRole("textbox", { name: "Message or /command" }) as HTMLTextAreaElement;
function assertPrompt(id: "a" | "b", index = 0) {
  expect(prompts).toHaveLength(index + 1);
  expect(prompts[index].repo).toBe(repo);
  expect(prompts[index].request).toMatchObject({ sessionId: id, text: caption });
  expect(prompts[index].request.images.map((i) => ({ name: i.name, mimeType: i.mimeType, bytes: Array.from(i.bytes) }))).toEqual(
    ROLLOUT_IMAGE_FIXTURES.map((f, i) => ({ name: storedNames[i], mimeType: f.mimeType, bytes: Array.from(bytesOf(f.base64)) })),
  );
}

it.each(["paste", "picker", "drop"] as const)("%s sends ordered stored image bytes only to the selected owning-task session", async (entry) => {
  await mounted();
  select("a");
  select("b");
  fireEvent.change(input(), { target: { value: caption } });
  await stage(entry);
  await waitFor(() => expect(drafts[key("b")]?.attachments).toHaveLength(4));
  expect(drafts[key("a")]?.attachments ?? []).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(prompts).toHaveLength(1));
  assertPrompt("b");
  await waitFor(() => expect(drafts[key("b")]?.body).toBe(""));
  select("a");
  fireEvent.change(input(), { target: { value: caption } });
  await stage(entry);
  await waitFor(() => expect(drafts[key("a")]?.attachments).toHaveLength(4));
  expect(drafts[key("b")]?.attachments).toHaveLength(0);
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(prompts).toHaveLength(2));
  assertPrompt("a", 1);
});

it("one global native drop stages only in the selected draft after selection changes, including collapsed non-recipients", async () => {
  await mounted();
  select("a");
  await drop();
  await waitFor(() => expect(drafts[key("a")]?.attachments).toHaveLength(4));
  expect(drafts[key("b")]?.attachments ?? []).toHaveLength(0);
});

it.each(["stat", "copy", "upload", "read", "prompt"] as const)("%s failure is visible and preserves the original recipient's draft", async (boundary) => {
  await mounted();
  select("a");
  fireEvent.change(input(), { target: { value: caption } });
  await stage("picker");
  await waitFor(() => expect(drafts[key("a")]?.attachments).toHaveLength(4));
  const draft = drafts[key("a")];
  failure = boundary;
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining(`fixture ${boundary} failed`)));
  expect(document.querySelector(".rollout-composer")?.textContent).toContain(`fixture ${boundary} failed`);
  expect(prompts).toHaveLength(0);
  expect(drafts[key("a")]).toEqual(draft);
  expect(drafts[key("b")]).toBeUndefined();
  expect(input().value).toBe(caption);
});

it("queued admission is a queue line, not delivered history, and image send-now stays unavailable", async () => {
  status = "queued";
  await mounted();
  select("b");
  fireEvent.change(input(), { target: { value: caption } });
  await stage("picker");
  await waitFor(() => expect(drafts[key("b")]?.attachments).toHaveLength(4));
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await screen.findByText(caption, { selector: ".queued-panel-text" });
  assertPrompt("b");
  expect(document.querySelector(".chat-journal")?.textContent).not.toContain(caption);
  expect(screen.queryByRole("button", { name: `Send ${caption} now` })).toBeNull();
});

it("an already accepted drop stays with its original owner after a recipient switch; listeners clean up", async () => {
  const view = await mounted();
  select("a");
  let release = () => {};
  statWait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await drop();
  select("b");
  await act(async () => {
    release();
  });
  await waitFor(() => expect(drafts[key("a")]?.attachments).toHaveLength(4));
  expect(drafts[key("b")]?.attachments ?? []).toHaveLength(0);
  view.unmount();
  await waitFor(() => expect(drops.size).toBe(0));
});

it("native drag feedback and empty-path errors belong only to the current composer", async () => {
  const { container } = await mounted();
  select("a");
  await drop([], "enter");
  expect(container.querySelectorAll(".chat-composer-box.drop")).toHaveLength(1);
  await drop([], "over");
  await drop([], "leave");
  expect(container.querySelectorAll(".chat-composer-box.drop")).toHaveLength(0);
  await drop([]);
  expect(toast.error).toHaveBeenCalledTimes(1);
});

it("standalone native drops still stage attachments", async () => {
  render(<Fixture standalone />);
  await waitFor(() => expect(drops.size).toBe(1));
  await drop();
  await waitFor(() => expect(drafts[key("a")]?.attachments).toHaveLength(4));
});

it("width rerenders preserve composer, draft images, recipient, focus and text selection", async () => {
  const { container, rerender } = await mounted();
  select("a");
  fireEvent.change(input(), { target: { value: caption } });
  await stage("picker");
  await waitFor(() => expect(drafts[key("a")]?.attachments).toHaveLength(4));
  const root = container.querySelector(".rollout");
  const slot = container.querySelector(".rollout-composer-slot");
  const textbox = input();
  act(() => {
    textbox.focus();
    textbox.setSelectionRange(2, 7);
  });
  const draft = drafts[key("a")];
  for (const width of ["600", "1200", "none", "900"] as const) {
    rerender(<Fixture maxWidth={width} />);
    expect(container.querySelector(".rollout")).toBe(root);
    expect(container.querySelector(".rollout-composer-slot")).toBe(slot);
    expect(input()).toBe(textbox);
    expect(document.activeElement).toBe(textbox);
    expect([textbox.selectionStart, textbox.selectionEnd]).toEqual([2, 7]);
    expect(drafts[key("a")]).toEqual(draft);
  }
});

it("slash commands with images reject without losing the draft", async () => {
  await mounted();
  select("a");
  fireEvent.change(input(), { target: { value: "/compact" } });
  await stage("picker");
  await waitFor(() => expect(drafts[key("a")]?.attachments).toHaveLength(4));
  const before = drafts[key("a")];
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(toast.error).toHaveBeenCalledWith("Remove attachments or clear the slash command");
  expect(prompts).toHaveLength(0);
  expect(drafts[key("a")]).toEqual(before);
});

it("a keyboard question answer sends only answer text and leaves the composer's caption and images intact", async () => {
  await mounted();
  select("b");
  fireEvent.change(input(), { target: { value: caption } });
  await stage("picker");
  await waitFor(() => expect(drafts[key("b")]?.attachments).toHaveLength(4));
  const before = drafts[key("b")];
  act(() => daemon.show(repo, owners.b, "b", { ...idle, asked: { id: "rollout-question", questions: [{ question: "Compare all images?", options: [] }] } }));
  const answer = await screen.findByRole("textbox", { name: "Your own answer" });
  fireEvent.change(answer, { target: { value: "Yes, all four." } });
  fireEvent.keyDown(answer, { key: "Enter" });
  await waitFor(() => expect(prompts).toHaveLength(1));
  expect(prompts[0].request).toMatchObject({ sessionId: "b", text: "Yes, all four.", images: [] });
  expect(drafts[key("b")]).toEqual(before);
});
