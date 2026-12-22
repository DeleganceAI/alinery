import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_CHAT_VISIBILITY } from "../chat/visibility";
import { daemonTransport } from "../daemon/transport";
import { fakeArtifacts } from "../test/artifactHooks";
import { fakeBoard } from "../test/boardHooks";
import { fakeChat } from "../test/chatHooks";
import { mockIpc } from "../test/mockIpc";
import { navReady, requireNav } from "../test/nav";
import { sessionDaemon } from "../test/sessionDaemon";
import type { AgentState, BoardNav, BoardTask, ChatThread, ExecutionRecord, SessionListItem, SessionObservation, TaskExecutionReply } from "../types";
import { ChatSessionProvider } from "./chatThreadSession";
import { DOCUMENT_PINS_KEY } from "./documentPins";
import { executionRecord, executionReply } from "./executionTestFixture";
import { HomeView, type HomeViewProps } from "./HomeView";
import { TASK_PINS_STORAGE_KEY } from "./taskListPins";

let daemon = sessionDaemon();
let replies: Record<string, TaskExecutionReply> = {};
vi.mock("../daemon/transport", () => ({ daemonTransport: vi.fn() }));
vi.mock("../ipc", () => mockIpc({ listChatRepos: async () => ["/r"] }));
vi.mock("../sync/board", async (actual) => (await import("../test/boardHooks")).boardHooks(await actual()));
vi.mock("../sync/chat", async (actual) => (await import("../test/chatHooks")).chatHooks(await actual()));
vi.mock("../sync/artifacts", async (actual) => (await import("../test/artifactHooks")).artifactHooks(await actual()));
// The run state arrives whole; its stream is tested in sync/execution.test.tsx.
vi.mock("../sync/hooks", async (actual) => ({
  ...(await actual<typeof import("../sync/hooks")>()),
  useKeyedScopes: (wanted: { repo: string }[]) => wanted.map(({ repo }) => ({ repo, replica: { get: (key: string) => replies[key.split("/")[1]] } })),
}));
vi.mock("../sync/execution", async (actual) => ({ ...(await actual<typeof import("../sync/execution")>()), replyOf: (reply: TaskExecutionReply) => reply }));

const task = (slug: string, over: Partial<BoardTask> = {}) =>
  ({
    slug,
    name: `Task ${slug}`,
    repo_path: "/r",
    updated: 1,
    playbook_title: "Playbook",
    playbook_steps: [{ key: "worker", title: "Worker" }],
    // The board leaves this one empty; only Grid fills it in.
    current_column_title: "",
    current_step_title: "Worker",
    ...over,
  }) as BoardTask;
const session = (slug: string, over: Partial<SessionListItem> = {}): SessionListItem => ({
  id: `s-${slug}`,
  task_slug: slug,
  repo_path: "/r",
  task_name: `Task ${slug}`,
  task_worktree: "/w",
  worktree: "/w",
  created: 1,
  archived: false,
  phase: "worker",
  harness: "vinculum",
  model: "",
  playbook: "retained",
  playbook_title: "Retained",
  step_title: "Worker",
  is_playbook_step: true,
  generic: false,
  harness_resume_token: "",
  ...over,
});
const live = (agent: AgentState): SessionObservation => ({
  lifecycle: { state: "live" },
  checkpoint: {},
  state: { process: { state: "alive" }, agent, playbook: { state: "in_progress" }, adapter: "vinculum", message_adapter: "unsupported", compactions: [], compactionFailure: null },
});
const asks = live({ state: "waiting_for_input", correlation_id: "q" });
const question = { kind: "input", correlationId: "q", prompt: "Which one?" };
const busy = live({ state: "busy" });

/** A task with one running step, its session and what that session is doing. */
function show(slug: string, observation: SessionObservation, execution: Partial<ExecutionRecord> = {}, state: Partial<TaskExecutionReply["state"]> = {}) {
  const reply = executionReply([executionRecord({ owner_session_id: `s-${slug}`, ...execution })]);
  replies[slug] = { ...reply, state: { ...reply.state, ...state } };
  daemon.show("/r", slug, `s-${slug}`, observation, observation === asks ? question : undefined);
}
function shown(...slugs: string[]) {
  fakeBoard.set({ tasks: slugs.map((slug, i) => task(slug, { updated: 100 - i })), sessions: slugs.map((slug) => session(slug)) });
}

let nav: BoardNav | null = null;
const props = (over: Partial<HomeViewProps> = {}): HomeViewProps => ({
  repos: ["/r"],
  allRepos: false,
  knownRepos: ["/r"],
  linkKey: "",
  active: true,
  visibility: DEFAULT_CHAT_VISIBILITY,
  tokenRate: false,
  registerNav: (next) => {
    nav = next;
  },
  onOpenTask: vi.fn(),
  onOpenChat: vi.fn(),
  onCreate: vi.fn(),
  onOverlayOpenChange: vi.fn(),
  // The session is SessionView's own subject. Here it is what Home hands it.
  renderSession: (_repo, target, bare) => (
    <>
      {/* As in SessionView: its header's buttons are there but hidden, and the line goes away once it is opened. */}
      <button type="button" hidden>
        Back
      </button>
      {bare.preview ? (
        <button type="button" className="rollout-preview" onClick={bare.onExpand}>
          {`${target.id} line${bare.composerSlot ? " with composer" : ""}${bare.keepFocus ? "" : " takes focus"}`}
        </button>
      ) : (
        <p>{`${target.id} conversation${bare.composerSlot ? " with composer" : ""}`}</p>
      )}
      {bare.finish && <p>may finish</p>}
      <textarea aria-label="Message" />
    </>
  ),
  ...over,
});
const home = (p: HomeViewProps) => (
  <ChatSessionProvider>
    <HomeView {...p} />
  </ChatSessionProvider>
);
const group = (name: string) => within(screen.getByRole("region", { name }));
const names = (name: string) =>
  group(name)
    .queryAllByRole("button")
    .map((row) => row.querySelector(".home-item-name")?.textContent);
const current = () => document.querySelector('.home-item[aria-current="true"] .home-item-name')?.textContent;

beforeEach(() => {
  vi.stubGlobal("localStorage", { getItem: vi.fn(() => null), setItem: vi.fn(), removeItem: vi.fn() });
  daemon = sessionDaemon();
  replies = {};
  nav = null;
  fakeBoard.reset();
  fakeChat.reset();
  fakeArtifacts.reset();
  vi.mocked(daemonTransport).mockImplementation((repo) => daemon.transport(repo));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("lists what needs you before what runs, shows the first one's work, and leaves the keyboard alone", async () => {
  shown("runs", "asks");
  show("runs", busy);
  show("asks", asks);
  render(home(props()));
  await waitFor(() => expect(names("Needs you")).toEqual(["Task asks"]));
  expect(names("Running")).toEqual(["Task runs"]);
  const work = within(screen.getByRole("region", { name: "Work" }));
  expect(work.getByRole("heading", { name: "Task asks" })).toBeDefined();
  expect(work.getByText("Which one?")).toBeDefined();
  expect(work.getByRole("button", { name: "s-asks line with composer" })).toBeDefined();
  expect(document.activeElement).toBe(document.body);
});

it("moves with j, k and the arrows from the list only, and opens with Enter or the app's own open key", async () => {
  shown("a", "b");
  show("a", asks);
  show("b", asks);
  const p = props();
  render(home(p));
  await waitFor(() => expect(names("Needs you")).toEqual(["Task a", "Task b"]));
  fireEvent.keyDown(document.body, { key: "j" });
  expect(current()).toBe("Task b");
  expect(document.activeElement?.textContent).toContain("Task b");
  // One tab stop: the other row is reached with the arrows.
  expect(screen.getAllByRole("button").filter((row) => row.className === "home-item" && row.tabIndex === 0)).toHaveLength(1);
  fireEvent.keyDown(document.activeElement as Element, { key: "ArrowUp" });
  expect(current()).toBe("Task a");
  fireEvent.keyDown(document.activeElement as Element, { key: "Enter" });
  expect(p.onOpenTask).toHaveBeenLastCalledWith(expect.objectContaining({ slug: "a" }));

  const field = screen.getByLabelText("Message");
  field.focus();
  fireEvent.keyDown(field, { key: "j" });
  fireEvent.keyDown(field, { key: "Enter" });
  expect(current()).toBe("Task a");
  expect(p.onOpenTask).toHaveBeenCalledTimes(1);
  await navReady(() => nav);
  act(() => requireNav(nav).openSelected());
  expect(p.onOpenTask).toHaveBeenCalledTimes(2);
});

it("gives up the keys while a dialog is open", async () => {
  shown("a", "b");
  show("a", asks);
  show("b", asks);
  render(home(props({ active: false })));
  await waitFor(() => expect(names("Needs you")).toHaveLength(2));
  fireEvent.keyDown(document.body, { key: "j" });
  expect(current()).toBe("Task a");
});

it("keeps showing what is being read when something newer needs you", async () => {
  shown("reading");
  show("reading", asks);
  render(home(props()));
  await waitFor(() => expect(current()).toBe("Task reading"));
  show("newer", asks);
  act(() => shown("newer", "reading"));
  await waitFor(() => expect(names("Needs you")).toEqual(["Task newer", "Task reading"]));
  expect(current()).toBe("Task reading");
});

it("brings up the next thing after an answer, but not under someone who is reading or writing", async () => {
  shown("a", "b", "c");
  show("a", asks);
  show("b", asks);
  show("c", asks);
  render(home(props()));
  await waitFor(() => expect(names("Needs you")).toHaveLength(3));
  // Nobody touched the work: the row settles by itself and stays picked.
  act(() => show("a", busy));
  await waitFor(() => expect(names("Running")).toEqual(["Task a"]));
  expect(current()).toBe("Task a");

  fireEvent.click(screen.getByRole("button", { name: /Task b/ }));
  const field = screen.getByLabelText<HTMLTextAreaElement>("Message");
  field.focus();
  field.value = "half a message";
  act(() => show("b", busy));
  await waitFor(() => expect(names("Needs you")).toEqual(["Task c"]));
  expect(document.activeElement).toBe(field);
  expect(current()).toBe("Task b");

  act(() => show("a", asks));
  await waitFor(() => expect(names("Needs you")).toEqual(["Task a", "Task c"]));
  fireEvent.click(screen.getByRole("button", { name: /Task a/ }));
  screen.getByRole("button", { name: /s-a line/ }).focus();
  act(() => show("a", busy));
  await waitFor(() => expect(current()).toBe("Task c"));
  expect(document.activeElement?.textContent).toContain("Task c");
  expect(screen.getByText("Task a no longer needs you.")).toBeDefined();
});

it("shows what a step wrote for its review, also when its name was left open, and lets the session offer Finish step", async () => {
  const outputs = [{ selector: "papers/*.md", relative_path: "papers/2-*.md", discriminator: 1 }];
  fakeArtifacts.texts = { "papers/2-plan.md": "# The plan" };
  const file = { playbook_step: "worker", session_id: "s-last", handoffs: [], execution_id: "last-step" };
  fakeArtifacts.set("last", {
    items: [
      { ...file, name: "papers/2-*.md", modified_at_ms: null },
      { ...file, name: "papers/2-plan.md", modified_at_ms: 1 },
    ],
  });
  shown("last", "next");
  show("last", live({ state: "idle" }), { id: "last-step", outputs, ready: { revision: 1, endpoint: true, destinations: [], roles: [] } });
  show("next", live({ state: "idle" }), { ready: { revision: 1, endpoint: false, destinations: ["worker"], roles: [] } });
  render(home(props()));
  await waitFor(() => expect(names("Needs you")).toEqual(["Task last", "Task next"]));
  expect(await screen.findByRole("heading", { name: "The plan" })).toBeDefined();
  expect(screen.getByText(/^Retained worker is ready for your review\. It is the last step/)).toBeDefined();
  expect(screen.getByText("may finish")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: /Task next/ }));
  expect(screen.getByText("Retained worker is ready for your review.")).toBeDefined();
});

it("shows one thing at a time when a task asks for several, and says why it stopped", async () => {
  const failed = executionRecord({ id: "x2", owner_session_id: "s-many-2", lifecycle: "failed", error: "The provider closed the stream." });
  fakeBoard.set({ tasks: [task("many")], sessions: [session("many"), session("many", { id: "s-many-2", name: "Second" })] });
  daemon.show("/r", "many", "s-many", asks, question);
  daemon.show("/r", "many", "s-many-2", live({ state: "idle" }));
  replies.many = executionReply([executionRecord({ id: "x1", owner_session_id: "s-many" }), failed]);
  render(home(props()));
  const choices = await screen.findByRole("group", { name: "What needs you" });
  expect(screen.getByText("Which one?")).toBeDefined();
  fireEvent.click(within(choices).getByRole("button", { name: /Failed/ }));
  expect(screen.getByText("Retained worker failed: The provider closed the stream.")).toBeDefined();
  expect(screen.queryByText("Which one?")).toBeNull();
});

it("shows a running task's line and steps, and a message box once its conversation is open", async () => {
  shown("runs");
  show("runs", busy);
  render(home(props()));
  fireEvent.click(await screen.findByRole("button", { name: "s-runs line" }));
  expect(screen.getByText("s-runs conversation with composer")).toBeDefined();
  expect(screen.queryByRole("list", { name: "Steps" })).toBeNull();
  // The pressed button goes away each time, and the keyboard goes to the one that undoes it.
  const hide = screen.getByRole("button", { name: "Hide conversation" });
  expect(document.activeElement).toBe(hide);
  fireEvent.click(hide);
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "s-runs line" }));
  expect(within(screen.getByRole("list", { name: "Steps" })).getByText(/^Running for/)).toBeDefined();
});

it("offers to resume a run that reached its check-in", async () => {
  shown("paused");
  show("paused", live({ state: "idle" }), { permission: { kind: "automatic" } }, { paused: true, check_in_hit: "tokens" });
  render(home(props()));
  expect(await screen.findByText("Token check-in reached. No new session starts until you resume.")).toBeDefined();
  expect(screen.getByRole("button", { name: /Resume/ })).toBeDefined();
});

it("opens the picked chat in Chat, and names each row's project when all are listed", async () => {
  const chat: ChatThread = {
    repo_path: "/r",
    name: "Lock per job",
    branch_label: "",
    checkout: true,
    session: { ...session("chat"), task_slug: "", generic: true } as unknown as ChatThread["session"],
  };
  fakeChat.set([chat]);
  const p = props({ allRepos: true });
  render(home(p));
  await waitFor(() => expect(names("Recent chats")).toEqual(["Lock per job"]));
  expect(group("Recent chats").getByText(/^r · /)).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Open" }));
  expect(p.onOpenChat).toHaveBeenCalled();
});

it("offers a first task when there is nothing yet, and names a project it cannot reach", async () => {
  fakeBoard.set({ down: ["/down"] });
  const p = props({ repos: ["/r", "/down"] });
  render(home(p));
  expect(await screen.findByText(/Not connected: down/)).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "New task" }));
  expect(p.onCreate).toHaveBeenCalled();
});

const pinTasks = (...slugs: string[]) =>
  vi.stubGlobal("localStorage", {
    getItem: (name: string) =>
      name === TASK_PINS_STORAGE_KEY
        ? JSON.stringify({
            version: 1,
            roots: slugs.map((taskSlug) => ({ repoKey: "/r", taskSlug, recognition: { taskName: taskSlug, repositoryName: "r", serverLabel: "This computer" } })),
          })
        : null,
    setItem: vi.fn(),
    removeItem: vi.fn(),
  });

it("keeps the message box and what it is about while a message is being written, and moves on once it is sent", async () => {
  shown("runs", "other");
  show("runs", busy);
  show("other", asks);
  render(home(props()));
  fireEvent.click(await screen.findByRole("button", { name: /Task runs/ }));
  fireEvent.click(screen.getByRole("button", { name: "s-runs line" }));
  const field = screen.getByLabelText<HTMLTextAreaElement>("Message");
  field.focus();
  field.value = "half a message";
  act(() => show("runs", asks));
  await waitFor(() => expect(names("Needs you")).toEqual(["Task runs", "Task other"]));
  expect(document.activeElement).toBe(field);
  expect(screen.getByText("s-runs conversation with composer")).toBeDefined();
  expect(screen.getByText(/^This has moved on since you started writing/)).toBeDefined();
  // Sending empties the box without telling Home.
  field.value = "";
  expect(await screen.findByText("Which one?")).toBeDefined();
  expect(current()).toBe("Task runs");
});

it("brings up the next thing when the answer clears its box only after the row has settled", async () => {
  shown("a", "b");
  show("a", asks);
  show("b", asks);
  render(home(props()));
  await waitFor(() => expect(names("Needs you")).toHaveLength(2));
  const field = screen.getByLabelText<HTMLTextAreaElement>("Message");
  field.focus();
  field.value = "the answer";
  act(() => show("a", busy));
  await waitFor(() => expect(names("Needs you")).toEqual(["Task b"]));
  expect(current()).toBe("Task a");
  expect(screen.getByText(/^This has moved on since you started writing/)).toBeDefined();
  field.value = "";
  await waitFor(() => expect(current()).toBe("Task b"));
  expect(screen.getByText("Task a no longer needs you.")).toBeDefined();
});

it("brings up the next thing after a click that gives no focus, as WebKit's do, and from a pinned row", async () => {
  pinTasks("a");
  shown("a", "b");
  show("a", asks);
  show("b", asks);
  render(home(props()));
  await waitFor(() => expect(names("Pinned")).toEqual(["Task a"]));
  fireEvent.click(group("Pinned").getByRole("button"));
  (document.activeElement as HTMLElement).blur();
  fireEvent.pointerDown(screen.getByRole("button", { name: /s-a line/ }));
  act(() => show("a", busy));
  await waitFor(() => expect(document.querySelector('.home-item[aria-current="true"]')?.getAttribute("data-id")).toBe("task:/r:b"));
});

it("stays on a task whose last step finishes, and does not hand its keys to the list", async () => {
  shown("done", "other");
  show("done", busy);
  show("other", asks);
  const p = props();
  render(home(p));
  fireEvent.click(await screen.findByRole("button", { name: /Task done/ }));
  act(() => show("done", live({ state: "idle" }), { lifecycle: "completed" }));
  await waitFor(() => expect(names("Running")).toEqual([]));
  const work = within(screen.getByRole("region", { name: "Work" }));
  expect(work.getByRole("heading", { name: "Task done" })).toBeDefined();
  expect(work.getByText(/^Nothing is running/)).toBeDefined();
  // The list still has its one tab stop.
  expect(screen.getAllByRole("button").filter((row) => row.className === "home-item" && row.tabIndex === 0)).toHaveLength(1);
  // Something used on the right went away with the focus on it: the next keys are not the list's.
  const open = work.getByRole("button", { name: "Open" });
  open.focus();
  open.blur();
  fireEvent.keyDown(document.body, { key: "Enter" });
  fireEvent.keyDown(document.body, { key: "j" });
  expect(p.onOpenTask).not.toHaveBeenCalled();
  expect(work.getByRole("heading", { name: "Task done" })).toBeDefined();
  fireEvent.pointerDown(work.getByText(/^Nothing is running/));
  fireEvent.keyDown(document.body, { key: "j" });
  expect(current()).toBe("Task other");
});

it("keeps what is being read when its project drops, without saying it was dealt with", async () => {
  const far = task("far", { repo_path: "/far" });
  fakeBoard.set({ tasks: [task("near"), far], sessions: [session("near"), session("far", { repo_path: "/far" })] });
  show("near", asks);
  replies.far = executionReply([executionRecord({ owner_session_id: "s-far" })]);
  daemon.show("/far", "far", "s-far", asks, question);
  render(home(props({ repos: ["/r", "/far"], allRepos: true })));
  await waitFor(() => expect(names("Needs you")).toEqual(["Task near", "Task far"]));
  fireEvent.click(screen.getByRole("button", { name: /Task far/ }));
  screen.getByRole("button", { name: /s-far line/ }).focus();
  act(() => fakeBoard.set({ down: ["/far"] }));
  await waitFor(() => expect(names("Needs you")).toEqual(["Task near"]));
  expect(within(screen.getByRole("region", { name: "Work" })).getByRole("heading", { name: "Task far" })).toBeDefined();
  expect(screen.queryByText(/no longer needs you/)).toBeNull();
});

it("says where a pinned task stands: its step, or that it is paused", async () => {
  pinTasks("idle", "held");
  shown("idle", "held");
  replies.idle = executionReply([]);
  show("held", live({ state: "idle" }), { lifecycle: "queued", owner_session_id: "", start_requested: true }, { paused: true });
  render(home(props()));
  await waitFor(() => expect(names("Pinned")).toEqual(["Task idle", "Task held"]));
  expect(group("Pinned").getByText(/^Worker · /)).toBeDefined();
  expect(group("Pinned").getByText(/^Paused · /)).toBeDefined();
  fireEvent.click(group("Pinned").getByRole("button", { name: /Task held/ }));
  expect(screen.getByText("Paused. No new session starts until you resume.")).toBeDefined();
  expect(screen.queryByText(/Moving to its next|Between turns/)).toBeNull();
});

it("keeps the chat being read listed when newer ones push it out, and leaves the keys to an open dialog", async () => {
  const chat = (id: string, activity_at: number) =>
    ({ repo_path: "/r", name: id, branch_label: "", checkout: true, session: { ...session(id), id, task_slug: "", generic: true, activity_at } }) as unknown as ChatThread;
  fakeChat.set([chat("mine", 1)]);
  render(home(props()));
  await waitFor(() => expect(current()).toBe("mine"));
  act(() => fakeChat.set([1, 2, 3, 4, 5, 6].map((n) => chat(n === 1 ? "mine" : `new ${n}`, n))));
  expect(names("Recent chats")).toEqual(["new 6", "new 5", "new 4", "new 3", "new 2", "mine"]);
  expect(current()).toBe("mine");
  const dialog = document.body.appendChild(document.createElement("dialog"));
  dialog.setAttribute("open", "");
  fireEvent.keyDown(document.body, { key: "k" });
  expect(current()).toBe("mine");
  dialog.remove();
  fireEvent.keyDown(document.body, { key: "k" });
  expect(current()).toBe("new 2");
});

it("shows a session that works beside the run, and moves nothing for a run between steps", async () => {
  pinTasks("beside");
  fakeBoard.set({ tasks: [task("beside"), task("next")], sessions: [session("beside"), session("next")] });
  daemon.show("/r", "beside", "s-beside", busy);
  replies.beside = executionReply([]);
  replies.next = executionReply([executionRecord({ lifecycle: "queued", owner_session_id: "", start_requested: true })]);
  render(home(props()));
  await waitFor(() => expect(names("Running")).toEqual(["Task next"]));
  expect(group("Running").getByText("Between steps")).toBeDefined();
  expect(group("Running").getByRole("button").querySelector(".ind-orb")).toBeNull();
  fireEvent.click(group("Pinned").getByRole("button", { name: /Task beside/ }));
  expect(await screen.findByRole("button", { name: /s-beside line/ })).toBeDefined();
  expect(screen.queryByText(/^Nothing is running/)).toBeNull();
});

const work = () => within(screen.getByRole("region", { name: "Work" }));

it("keeps an open conversation when its turn or step ends, and gives the steps back once it is hidden", async () => {
  shown("runs");
  show("runs", busy);
  render(home(props()));
  fireEvent.click(await screen.findByRole("button", { name: "s-runs line" }));
  act(() => show("runs", live({ state: "idle" }), { lifecycle: "completed" }));
  await waitFor(() => expect(work().getByText(/^Nothing is running/)).toBeDefined());
  expect(screen.getByText("s-runs conversation with composer")).toBeDefined();
  fireEvent.click(screen.getByRole("button", { name: "Hide conversation" }));
  expect(screen.queryByLabelText("Message")).toBeNull();
  expect(screen.getByRole("list", { name: "Steps" })).toBeDefined();
});

it("keeps the box of a session beside the run when its turn ends in the middle of a message", async () => {
  pinTasks("beside");
  shown("beside");
  daemon.show("/r", "beside", "s-beside", busy);
  replies.beside = executionReply([]);
  render(home(props()));
  fireEvent.click(await screen.findByRole("button", { name: "s-beside line" }));
  const field = screen.getByLabelText<HTMLTextAreaElement>("Message");
  field.focus();
  field.value = "half a message";
  act(() => daemon.show("/r", "beside", "s-beside", live({ state: "idle" })));
  await waitFor(() => expect(work().getByText(/^Nothing is running/)).toBeDefined());
  expect(document.activeElement).toBe(field);
});

it("does not push the open conversation out when another step starts", async () => {
  const ids = ["s-runs", "s-2", "s-3", "s-next"];
  fakeBoard.set({ tasks: [task("runs")], sessions: ids.map((id) => session("runs", { id })) });
  for (const id of ids.slice(0, 3)) daemon.show("/r", "runs", id, busy);
  daemon.show("/r", "runs", "s-next", live({ state: "idle" }));
  replies.runs = executionReply([executionRecord({ owner_session_id: "s-runs" })]);
  render(home(props()));
  fireEvent.click(await screen.findByRole("button", { name: "s-3 line" }));
  replies.runs = executionReply([executionRecord({ owner_session_id: "s-runs" }), executionRecord({ id: "x2", owner_session_id: "s-next" })]);
  act(() => daemon.show("/r", "runs", "s-next", busy));
  expect(await screen.findByText("s-next line")).toBeDefined();
  expect(screen.getByText("s-3 conversation with composer")).toBeDefined();
});

it("leaves the keyboard and a message elsewhere in the app alone when a row settles", async () => {
  shown("a", "b");
  show("a", asks);
  show("b", asks);
  const outside = document.body.appendChild(document.createElement("textarea"));
  try {
    render(home(props()));
    await waitFor(() => expect(names("Needs you")).toHaveLength(2));
    fireEvent.pointerDown(screen.getByRole("button", { name: /s-a line/ }));
    outside.focus();
    outside.value = "to the terminal";
    act(() => show("a", busy));
    await waitFor(() => expect(current()).toBe("Task b"));
    expect(screen.queryByText(/^This has moved on/)).toBeNull();
    expect(document.activeElement).toBe(outside);
  } finally {
    outside.remove();
  }
});

it("holds an unsent message's task while something else on the page is looked at, then moves on whatever is clicked", async () => {
  shown("a", "b");
  show("a", asks);
  show("b", asks);
  render(home(props()));
  await waitFor(() => expect(names("Needs you")).toHaveLength(2));
  const field = screen.getByLabelText<HTMLTextAreaElement>("Message");
  field.focus();
  field.value = "half a message";
  act(() => show("a", busy));
  await waitFor(() => expect(names("Needs you")).toEqual(["Task b"]));
  const moved = screen.getByText(/^This has moved on/);
  fireEvent.pointerDown(moved);
  field.blur();
  await act(() => new Promise((done) => setTimeout(done, 700)));
  expect(current()).toBe("Task a");
  // A click right after sending renders nothing new, and used to use up the one chance to move on.
  field.value = "";
  fireEvent.pointerDown(moved);
  await waitFor(() => expect(current()).toBe("Task b"));
});

it("keeps the ask being read when a more urgent one of the same task arrives", async () => {
  fakeBoard.set({ tasks: [task("many")], sessions: [session("many"), session("many", { id: "s-many-2", name: "Second" })] });
  daemon.show("/r", "many", "s-many", live({ state: "idle" }));
  daemon.show("/r", "many", "s-many-2", busy);
  replies.many = executionReply([
    executionRecord({ id: "x1", owner_session_id: "s-many", ready: { revision: 1, endpoint: true, destinations: [], roles: [] } }),
    executionRecord({ id: "x2", owner_session_id: "s-many-2" }),
  ]);
  render(home(props()));
  expect(await screen.findByText(/is ready for your review/)).toBeDefined();
  const field = screen.getByLabelText("Message");
  field.focus();
  act(() => daemon.show("/r", "many", "s-many-2", asks, question));
  const choices = await screen.findByRole("group", { name: "What needs you" });
  expect(document.activeElement).toBe(field);
  expect(within(choices).getByRole("button", { pressed: true }).textContent).toContain("Needs review");
  // Once that one is dealt with, the other comes up.
  replies.many = executionReply([executionRecord({ id: "x2", owner_session_id: "s-many-2" })]);
  act(() => daemon.show("/r", "many", "s-many", busy));
  expect(await screen.findByText("Which one?")).toBeDefined();
});

it("says when the task being read was archived, and offers nothing that can no longer be done", async () => {
  shown("paused", "b");
  show("paused", live({ state: "idle" }), { permission: { kind: "automatic" } }, { paused: true, check_in_hit: "tokens" });
  show("b", asks);
  render(home(props()));
  fireEvent.click(await screen.findByRole("button", { name: /Task paused/ }));
  expect(screen.getByRole("button", { name: /Resume/ })).toBeDefined();
  act(() => fakeBoard.set({ tasks: [task("paused", { archived: true }), task("b")] }));
  expect(await screen.findByText("This task was archived or removed.")).toBeDefined();
  expect(screen.queryByRole("button", { name: /Resume/ })).toBeNull();
});

it("does not take the box away in the middle of a message when its task is archived", async () => {
  shown("a");
  show("a", asks);
  render(home(props()));
  await waitFor(() => expect(names("Needs you")).toEqual(["Task a"]));
  const field = screen.getByLabelText<HTMLTextAreaElement>("Message");
  field.focus();
  field.value = "half a message";
  act(() => fakeBoard.set({ tasks: [task("a", { archived: true })] }));
  expect(await screen.findByText(/^This has moved on/)).toBeDefined();
  expect(document.activeElement).toBe(field);
  field.value = "";
  expect(await screen.findByText("This task was archived or removed.")).toBeDefined();
});

it("keeps a dialog opened from the work while its row settles, and moves on once it is closed", async () => {
  shown("a", "b");
  show("a", asks);
  show("b", asks);
  render(home(props()));
  await waitFor(() => expect(names("Needs you")).toHaveLength(2));
  fireEvent.pointerDown(screen.getByRole("button", { name: /s-a line/ }));
  const dialog = document.body.appendChild(document.createElement("dialog"));
  try {
    dialog.setAttribute("open", "");
    act(() => show("a", busy));
    await waitFor(() => expect(names("Needs you")).toEqual(["Task b"]));
    await act(() => new Promise((done) => setTimeout(done, 400)));
    expect(current()).toBe("Task a");
    expect(screen.getByRole("button", { name: /s-a line with composer/ })).toBeDefined();
  } finally {
    dialog.remove();
  }
  await waitFor(() => expect(current()).toBe("Task b"));
});

it("gives the list its keys back when one of a task's two asks is answered from the keyboard", async () => {
  fakeBoard.set({ tasks: [task("many"), task("next", { updated: 0 })], sessions: [session("many"), session("many", { id: "s-many-2", name: "Second" }), session("next")] });
  daemon.show("/r", "many", "s-many", asks, question);
  daemon.show("/r", "many", "s-many-2", asks, question);
  show("next", asks);
  replies.many = executionReply([executionRecord({ id: "x1", owner_session_id: "s-many" }), executionRecord({ id: "x2", owner_session_id: "s-many-2" })]);
  render(home(props()));
  await waitFor(() => expect(names("Needs you")).toEqual(["Task many", "Task next"]));
  const line = await screen.findByRole("button", { name: /s-many line/ });
  line.focus();
  fireEvent.keyDown(line, { key: "Enter" });
  act(() => daemon.show("/r", "many", "s-many", busy));
  expect(await screen.findByRole("button", { name: /s-many-2 line/ })).toBeDefined();
  expect(document.activeElement).toBe(document.body);
  fireEvent.keyDown(document.body, { key: "j" });
  expect(current()).toBe("Task next");
});

/** Documents of a task that needs nothing, newest last. */
function written(slug: string, ...names: string[]) {
  for (const name of names) fakeArtifacts.texts[name] = `# About ${name}`;
  fakeArtifacts.set(slug, { items: names.map((name, i) => ({ name, modified_at_ms: 1000 * (i + 1), playbook_step: "", session_id: "", handoffs: [] })) });
}
const key = (value: string, on: Element = document.activeElement ?? document.body) => fireEvent.keyDown(on, { key: value });

it("opens a picked document with space, walks on with the arrows, and goes back to the one read last", async () => {
  fakeBoard.set({ tasks: [task("a")] });
  written("a", "1-old.md", "2-new.md");
  const p = props();
  render(home(p));
  await waitFor(() => expect(names("Recent documents")).toEqual(["2-new.md", "1-old.md"]));
  expect(await screen.findByRole("heading", { name: "About 2-new.md" })).toBeDefined();
  key(" ", document.body);
  const look = within(screen.getByRole("dialog", { name: "Quick look" }));
  expect(await look.findByRole("heading", { name: "About 2-new.md" })).toBeDefined();
  expect(p.onOverlayOpenChange).toHaveBeenLastCalledWith(true);
  key("ArrowDown");
  expect(await look.findByRole("heading", { name: "About 1-old.md" })).toBeDefined();
  key("ArrowDown");
  expect(look.getByRole("heading", { name: "1-old.md" })).toBeDefined();
  // Where a click on the title, or on a button in WebKit, puts the focus.
  key("ArrowUp", look.getByRole("heading", { name: "1-old.md" }).closest("[tabindex], dialog") as Element);
  expect(look.getByRole("heading", { name: "2-new.md" })).toBeDefined();
  key("ArrowDown");
  // On a button space presses it, and a key held down does not open and close over and over.
  key(" ", look.getByRole("button", { name: "Pin" }));
  fireEvent.keyDown(document.activeElement as Element, { key: " ", repeat: true });
  expect(screen.getByRole("dialog")).toBeDefined();
  key(" ");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement?.textContent).toContain("1-old.md");
  expect(p.onOverlayOpenChange).toHaveBeenLastCalledWith(false);
  // The browser hands the key that closed it on to the list.
  const taken = createEvent.keyDown(document.activeElement as Element, { key: " " });
  taken.preventDefault();
  fireEvent(document.activeElement as Element, taken);
  expect(screen.queryByRole("dialog")).toBeNull();
  key("Enter");
  expect(p.onOpenTask).toHaveBeenLastCalledWith(expect.objectContaining({ slug: "a" }), "1-old.md");
});

it("gives the app its keys back when it is left with a document open", async () => {
  fakeBoard.set({ tasks: [task("a")] });
  written("a", "1-plan.md");
  const p = props();
  const view = render(home(p));
  await waitFor(() => expect(names("Recent documents")).toHaveLength(1));
  key(" ", document.body);
  expect(p.onOverlayOpenChange).toHaveBeenLastCalledWith(true);
  view.unmount();
  expect(p.onOverlayOpenChange).toHaveBeenLastCalledWith(false);
});

it("keeps the document being read listed while newer ones arrive", async () => {
  fakeBoard.set({ tasks: [task("a")] });
  written("a", "1.md");
  render(home(props()));
  await waitFor(() => expect(current()).toBe("1.md"));
  act(() => written("a", "1.md", "2.md", "3.md", "4.md", "5.md", "6.md", "7.md"));
  expect(names("Recent documents")).toEqual(["7.md", "6.md", "5.md", "4.md", "3.md", "1.md"]);
  expect(current()).toBe("1.md");
});

it("pins a document for the next visit, and lets an unavailable one be taken off", async () => {
  const saved = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (name: string) => saved.get(name) ?? null, setItem: (name: string, value: string) => saved.set(name, value), removeItem: vi.fn() });
  fakeBoard.set({ tasks: [task("a")] });
  written("a", "1-plan.md", "2-review.md");
  const view = render(home(props()));
  await waitFor(() => expect(names("Recent documents")).toHaveLength(2));
  fireEvent.click(screen.getByRole("button", { name: /1-plan.md/ }));
  fireEvent.click(screen.getByRole("button", { name: "Pin" }));
  expect(names("Pinned")).toEqual(["1-plan.md"]);
  expect(names("Recent documents")).toEqual(["2-review.md"]);
  expect(current()).toBe("1-plan.md");
  view.unmount();

  written("a", "2-review.md");
  render(home(props()));
  await waitFor(() => expect(names("Pinned")).toEqual(["1-plan.md"]));
  expect(group("Pinned").getByText("Task a · Unavailable")).toBeDefined();
  key(" ", document.body);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Unpin" }));
  expect(names("Pinned")).toEqual([]);
  expect(document.activeElement?.textContent).toContain("2-review.md");
});

it("clears the right side when the only thing listed was an unavailable pin", async () => {
  const pins = { version: 1, documents: [{ repoKey: "/r", taskSlug: "a", name: "1-plan.md", taskName: "Task a" }] };
  vi.stubGlobal("localStorage", { getItem: (name: string) => (name === DOCUMENT_PINS_KEY ? JSON.stringify(pins) : null), setItem: vi.fn(), removeItem: vi.fn() });
  fakeBoard.set({ tasks: [task("a")] });
  render(home(props()));
  await waitFor(() => expect(names("Pinned")).toEqual(["1-plan.md"]));
  fireEvent.click(group("Pinned").getByRole("button"));
  fireEvent.click(screen.getByRole("button", { name: "Unpin" }));
  expect(screen.queryByRole("heading", { name: "1-plan.md" })).toBeNull();
});

it("puts a second document beside the first, picked by name, and goes back to one", async () => {
  fakeBoard.set({ tasks: [task("a")] });
  written("a", "1.md", "2.md", "3.md");
  render(home(props()));
  await waitFor(() => expect(names("Recent documents")).toEqual(["3.md", "2.md", "1.md"]));
  key(" ", document.body);
  const look = within(screen.getByRole("dialog", { name: "Quick look" }));
  key("c");
  // The next one in the list, until another is picked.
  expect(await look.findByRole("heading", { name: "About 2.md" })).toBeDefined();
  expect(look.getByRole("heading", { name: "About 3.md" })).toBeDefined();
  const pick = look.getByRole("combobox", { name: "Compare with" });
  expect(
    within(pick)
      .getAllByRole("option")
      .map((option) => option.textContent),
  ).toEqual(["2.md · Task a", "1.md · Task a"]);
  fireEvent.change(pick, { target: { value: (within(pick).getByRole("option", { name: /^1.md/ }) as HTMLOptionElement).value } });
  expect(await look.findByRole("heading", { name: "About 1.md" })).toBeDefined();
  expect(look.queryByRole("heading", { name: "About 2.md" })).toBeNull();
  // Beside another the arrows scroll. They do not walk to the next document.
  key("ArrowDown", look.getByRole("region", { name: "3.md, Task a" }));
  expect(current()).toBe("3.md");
  fireEvent.click(look.getByRole("button", { name: "Stop comparing" }));
  expect(look.queryByRole("heading", { name: "About 1.md" })).toBeNull();
  expect(document.activeElement).toBe(look.getByRole("region", { name: "3.md, Task a" }));
  key("ArrowDown");
  expect(current()).toBe("2.md");
});

it("offers no comparison for the only document, and drops a second one that is gone", async () => {
  fakeBoard.set({ tasks: [task("a")] });
  written("a", "1.md");
  render(home(props()));
  await waitFor(() => expect(names("Recent documents")).toHaveLength(1));
  key(" ", document.body);
  const look = within(screen.getByRole("dialog", { name: "Quick look" }));
  expect(look.queryByRole("button", { name: "Compare" })).toBeNull();
  key("c");
  expect(look.queryByRole("combobox")).toBeNull();
  act(() => written("a", "0.md", "1.md"));
  fireEvent.click(look.getByRole("button", { name: "Compare" }));
  expect(look.getAllByRole("region")).toHaveLength(2);
  act(() => fakeArtifacts.set("a", { items: [{ name: "1.md", modified_at_ms: 1000, playbook_step: "", session_id: "", handoffs: [] }] }));
  expect(look.getAllByRole("region")).toHaveLength(1);
  expect(look.getByRole("button", { name: "Open in task" })).toBeDefined();
});

it("keeps the second document of a comparison while newer ones arrive, and lets it go once the look is closed", async () => {
  fakeBoard.set({ tasks: [task("a")] });
  written("a", "1.md", "2.md", "3.md", "4.md", "5.md");
  render(home(props()));
  await waitFor(() => expect(names("Recent documents")).toHaveLength(5));
  fireEvent.click(screen.getByRole("button", { name: /2.md/ }));
  key(" ", document.body);
  const look = within(screen.getByRole("dialog", { name: "Quick look" }));
  key("c");
  const pane = look.getByRole("region", { name: "1.md, Task a" });
  pane.focus();
  act(() => written("a", "1.md", "2.md", "3.md", "4.md", "5.md", "6.md", "7.md"));
  expect(look.getByRole("region", { name: "1.md, Task a" })).toBe(pane);
  expect(document.activeElement).toBe(pane);
  key(" ", pane);
  expect(names("Recent documents")).toEqual(["7.md", "6.md", "5.md", "4.md", "3.md", "2.md"]);
});

it("puts the token rate after the work in the tab order, picks the row of a part, and leaves it out when switched off", async () => {
  shown("runs", "asks");
  show("runs", busy);
  show("asks", asks);
  const view = render(home(props({ tokenRate: true })));
  await waitFor(() => expect(names("Running")).toEqual(["Task runs"]));
  const rate = screen.getByRole("region", { name: "Token rate" });
  expect(screen.getByRole("region", { name: "Work" }).compareDocumentPosition(rate)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  fireEvent.click(within(rate).getByRole("button", { name: "Expand token rate" }));
  fireEvent.click(within(rate).getByText("Task runs: working").closest("path") as Element);
  expect(current()).toBe("Task runs");
  expect(document.activeElement?.textContent).toContain("Task runs");
  view.rerender(home(props({ tokenRate: false })));
  expect(screen.queryByRole("region", { name: "Token rate" })).toBeNull();
});
