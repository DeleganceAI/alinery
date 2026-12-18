import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildRollout } from "./rolloutModel";
import { TaskRollout } from "./TaskRollout";
import type { SessionDisplayMeta } from "./types";
import { executionRecord, executionReply } from "./views/executionTestFixture";

vi.mock("./ipc", async () => {
  // The hoisted factory runs before static imports when shared.tsx imports the IPC boundary.
  const { mockIpc } = await import("./test/mockIpc");
  return mockIpc();
});

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

const session = (id: string, started: number, ended: number | null, overrides: Partial<SessionDisplayMeta> = {}): SessionDisplayMeta => ({
  id,
  worktree: "/w",
  created: started,
  started_at: started,
  ended_at: ended,
  archived: false,
  phase: "worker",
  harness: "vinculum",
  model: "",
  playbook: "retained",
  generic: false,
  harness_resume_token: "",
  name: `name-${id}`,
  ...overrides,
});

it("shows a preview line per running session, opens one in place, and addresses the one composer to the session brought forward", () => {
  const reply = executionReply([executionRecord({ owner_session_id: "step" })]);
  const rows = buildRollout(
    [session("step", 100, null), session("aux", 150, null, { generic: true, phase: "" }), session("done", 10, 20)],
    reply.state,
    reply.definition.step,
    (s) => s.id !== "done",
  );
  const onOpenSession = vi.fn();
  render(
    <TaskRollout
      rows={rows}
      observations={{}}
      repoPath="/repo"
      slug="task"
      now={400}
      renderSession={(s, bare) => (
        <div>
          {`${bare.preview ? "preview" : "conversation"} of ${s.id}${bare.composerSlot ? " with composer" : ""}`}
          {bare.composerSlot && bare.composerMark}
        </div>
      )}
      onOpenSession={onOpenSession}
      onOpenArtifact={vi.fn()}
    />,
  );
  // Each line is a progress bar: the finished row with nothing owed is full; the group, and each session in it, has
  // written nothing yet and still shows a sliver, never empty.
  const widths = () => screen.getAllByRole("progressbar").map((el) => (el.firstElementChild as HTMLElement).style.width);
  // Sessions that ran together are a group, closed until asked for: one line with a count. The composer still has its session.
  expect(widths()).toEqual(["100%", "6%"]);
  expect(screen.getByText("preview of step with composer")).toBeTruthy();
  expect(screen.queryByText("preview of aux")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Show 2 agents" }));
  // Open, it is the step's line, then a line each, named by the session.
  expect(widths()).toEqual(["100%", "6%", "6%", "6%"]);
  // Every running session is mounted collapsed, as its preview; the newest playbook step owns the composer. The finished one is a line only.
  expect(screen.getByText("preview of step with composer")).toBeTruthy();
  expect(screen.getByText("preview of aux")).toBeTruthy();
  expect(screen.queryByText(/of done/)).toBeNull();

  // Clicking a running session's line moves the composer to it, open or closed; the box's own mark names it.
  fireEvent.click(screen.getByRole("button", { name: /name-aux$/ }));
  fireEvent.click(screen.getByRole("button", { name: /name-aux$/ }));
  expect(document.querySelector(".rollout-to")?.getAttribute("title")).toContain("name-aux");
  expect(screen.getByText("preview of aux with composer")).toBeTruthy();
  expect(screen.getByText("preview of step")).toBeTruthy();

  // The running step's owed output is listed but cannot be opened yet.
  expect((screen.getByRole("button", { name: /2-result-10\.md/ }) as HTMLButtonElement).disabled).toBe(true);

  fireEvent.click(screen.getByRole("button", { name: /name-step$/ }));
  expect(screen.getByText("conversation of step with composer")).toBeTruthy();
  expect(screen.getByText("preview of aux")).toBeTruthy();
  fireEvent.click(screen.getAllByRole("button", { name: "Open session" })[1]);
  expect(onOpenSession).toHaveBeenCalledWith(expect.objectContaining({ id: "step" }));

  // Closed again, the group is a row of numbered bubbles; one of them opens the group at its session.
  fireEvent.click(screen.getByRole("button", { name: "Hide 2 agents" }));
  fireEvent.click(screen.getByRole("button", { name: "Open name-aux" }));
  expect(screen.getByText("conversation of aux with composer")).toBeTruthy();
});

it("gives each collapsed session that is not working a verdict: review with its next step, the question asked, or stopped", () => {
  const idle = {
    lifecycle: { state: "live" },
    checkpoint: {},
    state: { process: { state: "alive" }, agent: { state: "idle" }, playbook: { state: "in_progress" }, adapter: "vinculum" },
  };
  const reply = executionReply([
    executionRecord({ id: "a", owner_session_id: "review", ready: { revision: 1, endpoint: false, destinations: ["worker"], roles: [] } }),
    executionRecord({ id: "b", owner_session_id: "ask" }),
    executionRecord({ id: "c", owner_session_id: "stop" }),
    executionRecord({ id: "d", owner_session_id: "soon", permission: { kind: "automatic" } }),
    executionRecord({ id: "e", owner_session_id: "stuck", permission: { kind: "automatic" }, nudges_spent: true }),
  ]);
  const rows = buildRollout(
    [
      session("review", 100, null),
      session("ask", 101, null),
      session("stop", 102, null),
      session("soon", 102, null),
      session("stuck", 102, null),
      session("aux", 103, null, { generic: true, phase: "" }),
    ],
    reply.state,
    reply.definition.step,
    () => true,
  );
  expect(rows.flat()[0].review).toBe("continues to Retained worker");
  const { container } = render(
    <TaskRollout
      rows={rows}
      observations={
        {
          review: idle,
          ask: { ...idle, wait_prompt: "Per-repo or global?", state: { ...idle.state, agent: { state: "waiting_for_input", correlation_id: "q" } } },
          stop: idle,
          soon: idle,
          stuck: idle,
          aux: idle,
        } as never
      }
      repoPath="/repo"
      slug="task"
      now={400}
      renderSession={(s, bare) => (
        <div data-preview={bare.preview}>{`${s.id}: ${bare.verdict ? `${bare.verdict.label}${bare.verdict.needsUser ? "!" : ""} · ${bare.verdict.text ?? ""}` : "none"}`}</div>
      )}
      onOpenSession={vi.fn()}
      onOpenArtifact={vi.fn()}
    />,
  );
  // Even when several agents need attention, the group opens to compact rows, not a wall of conversations.
  expect(screen.getByRole("button", { name: "Show 6 agents" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show 6 agents" }));
  expect(container.querySelectorAll('.rollout-turn [aria-expanded="false"]')).toHaveLength(6);
  expect(container.querySelectorAll('[data-preview="true"]')).toHaveLength(6);
  fireEvent.click(screen.getByRole("button", { name: /name-ask$/ }));
  expect(container.querySelectorAll('.rollout-turn [aria-expanded="true"]')).toHaveLength(1);
  expect(container.querySelectorAll('[data-preview="false"]')).toHaveLength(1);
  expect(screen.getByText("review: Review! · continues to Retained worker")).toBeTruthy();
  expect(screen.getByText("ask: Asked! · Per-repo or global?")).toBeTruthy();
  // A step that waits for the person gets no reminder, so a stop there is theirs at once; an automatic one only once its reminders are used up.
  expect(screen.getByText("stop: Stopped! ·")).toBeTruthy();
  expect(screen.getByText("soon: Stopped ·")).toBeTruthy();
  expect(screen.getByText("stuck: Stuck! · reminders used up, still not finished")).toBeTruthy();
  expect(screen.getByText("Needs review")).toBeTruthy();
  expect(screen.getAllByText("Needs a nudge")).toHaveLength(2);
  expect(screen.getByText("aux: none")).toBeTruthy();
  // A step waiting for review is waiting on the person, like one that asked.
  expect(container.querySelectorAll(".rollout-bubble.needs-user").length).toBeGreaterThanOrEqual(2);
});

it("hands the composer to a stopped session that can be recovered while nothing runs, and back to a running one", () => {
  const reply = executionReply([executionRecord({ owner_session_id: "lost", lifecycle: "failed", receipt_id: null })]);
  const show = (sessions: SessionDisplayMeta[]) => (
    <TaskRollout
      rows={buildRollout(sessions, reply.state, reply.definition.step, (s) => s.ended_at == null)}
      observations={{}}
      repoPath="/repo"
      slug="task"
      now={400}
      renderSession={(s, bare) => <div>{`${s.id}: ${bare.verdict?.label ?? "none"}${bare.composerSlot ? " with composer" : ""}`}</div>}
      onOpenSession={vi.fn()}
      onOpenArtifact={vi.fn()}
    />
  );
  const { container, rerender } = render(show([session("old", 10, 20), session("lost", 100, 200)]));
  // It waits on the person: its preview and bubble say so, and the box is addressed to it. A session that merely ended is not mounted.
  expect(screen.getByText("lost: Recoverable with composer")).toBeTruthy();
  expect(screen.queryByText(/^old:/)).toBeNull();
  expect(container.querySelector(".rollout-bubble.needs-user.target")).toBeTruthy();
  // A running session takes the box by default; the stopped one keeps its collapsed row and attention indicator.
  rerender(show([session("old", 10, 20), session("lost", 100, 200), session("aux", 300, null, { generic: true, phase: "" })]));
  expect(screen.queryByText("lost: Recoverable")).toBeNull();
  expect(screen.getByText("aux: none with composer")).toBeTruthy();
  // An ended session of no step can be reopened, so the box may be addressed to it, but nothing waits on it: the step still comes first.
  rerender(show([session("lost", 100, 200), session("aux", 300, 350, { generic: true, phase: "" })]));
  expect(screen.getByText("lost: Recoverable with composer")).toBeTruthy();
  expect(container.textContent).not.toContain("aux:");
  fireEvent.click(within(container).getByRole("button", { name: /name-aux/ }));
  expect(screen.getByText("aux: none with composer")).toBeTruthy();
  expect(screen.queryByText("lost: Recoverable")).toBeNull();
});

const showRollout = (sessions: SessionDisplayMeta[], repoPath = "/repo", slug = "task") => (
  <TaskRollout
    rows={buildRollout(sessions, null, [], (s) => s.ended_at == null)}
    observations={{}}
    repoPath={repoPath}
    slug={slug}
    now={400}
    renderSession={(s, bare, collapse) => (
      <div>
        {`${bare.preview ? "preview" : "conversation"} of ${s.id}`}
        <button type="button" onClick={collapse}>{`Archive ${s.id}`}</button>
      </div>
    )}
    onOpenSession={vi.fn()}
    onOpenArtifact={vi.fn()}
  />
);

it("remembers group and individual expansion across navigation, leaving newly added agents collapsed", () => {
  const sessions = [session("a", 100, null), session("b", 101, null)];
  const first = render(showRollout(sessions));
  fireEvent.click(screen.getByRole("button", { name: "Show 2 agents" }));
  fireEvent.click(screen.getByRole("button", { name: /name-a$/ }));
  fireEvent.click(screen.getByRole("button", { name: /name-b$/ }));
  fireEvent.click(screen.getByRole("button", { name: /name-b$/ }));
  first.unmount();

  const second = render(showRollout([...sessions, session("c", 102, null)]));
  expect(screen.getByRole("button", { name: "Hide 3 agents" })).toBeTruthy();
  expect(screen.getByRole("button", { name: /name-a$/ }).getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByRole("button", { name: /name-b$/ }).getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByRole("button", { name: /name-c$/ }).getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByText("conversation of a")).toBeTruthy();
  expect(screen.queryByText("conversation of b")).toBeNull();
  expect(screen.queryByText("conversation of c")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Hide 3 agents" }));
  second.unmount();

  render(showRollout(sessions));
  expect(screen.getByRole("button", { name: "Show 2 agents" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Show 2 agents" }));
  expect(screen.getByText("conversation of a")).toBeTruthy();
  expect(screen.getByText("preview of b")).toBeTruthy();
});

it("scopes saved choices by repository and task, including single-session rows and archive collapse", () => {
  const sessions = [session("a", 100, 200)];
  const { rerender, unmount } = render(showRollout(sessions));
  fireEvent.click(screen.getByRole("button", { name: /name-a$/ }));
  expect(screen.getByText("conversation of a")).toBeTruthy();

  rerender(showRollout(sessions, "/other-repo"));
  expect(screen.getByRole("button", { name: /name-a$/ }).getAttribute("aria-expanded")).toBe("false");
  rerender(showRollout(sessions, "/repo", "other-task"));
  expect(screen.getByRole("button", { name: /name-a$/ }).getAttribute("aria-expanded")).toBe("false");
  rerender(showRollout(sessions));
  expect(screen.getByText("conversation of a")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Archive a" }));
  unmount();
  render(showRollout(sessions));
  expect(screen.getByRole("button", { name: /name-a$/ }).getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByText("conversation of a")).toBeNull();
});

it.each(["not json", "null", "[]", '{"group:a":"true","a":1}'])("ignores invalid stored expansion preferences: %s", (value) => {
  localStorage.setItem('alinery.rolloutExpansion.v1:["/repo","task"]', value);
  render(showRollout([session("a", 100, null), session("b", 101, null)]));
  fireEvent.click(screen.getByRole("button", { name: "Show 2 agents" }));
  expect(screen.getByRole("button", { name: /name-a$/ }).getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByRole("button", { name: /name-b$/ }).getAttribute("aria-expanded")).toBe("false");
});

it("still expands one level at a time if preference storage is unavailable", () => {
  vi.spyOn(localStorage, "getItem").mockImplementation(() => {
    throw new Error("unavailable");
  });
  vi.spyOn(localStorage, "setItem").mockImplementation(() => {
    throw new Error("unavailable");
  });
  render(showRollout([session("a", 100, null), session("b", 101, null)]));
  fireEvent.click(screen.getByRole("button", { name: "Show 2 agents" }));
  expect(screen.getByRole("button", { name: /name-a$/ }).getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(screen.getByRole("button", { name: /name-a$/ }));
  expect(screen.getByText("conversation of a")).toBeTruthy();
  expect(screen.getByText("preview of b")).toBeTruthy();
});
