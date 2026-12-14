import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { buildRollout } from "./rolloutModel";
import { TaskRollout } from "./TaskRollout";
import type { SessionDisplayMeta } from "./types";
import { executionRecord, executionReply } from "./views/executionTestFixture";

vi.mock("./ipc", async () => {
  // The hoisted factory runs before static imports when shared.tsx imports the IPC boundary.
  const { mockIpc } = await import("./test/mockIpc");
  return mockIpc();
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
      renderSession={(s, bare) => <div>{`${s.id}: ${bare.verdict ? `${bare.verdict.label}${bare.verdict.needsUser ? "!" : ""} · ${bare.verdict.text ?? ""}` : "none"}`}</div>}
      onOpenSession={vi.fn()}
      onOpenArtifact={vi.fn()}
    />,
  );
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
  // It waits on the person: its row is open, its bubble says so, and the box is addressed to it. A session that merely ended is not mounted.
  expect(screen.getByText("lost: Recoverable with composer")).toBeTruthy();
  expect(screen.queryByText(/^old:/)).toBeNull();
  expect(container.querySelector(".rollout-bubble.needs-user.target")).toBeTruthy();
  // A running session takes the box by default; the stopped one keeps its row.
  rerender(show([session("old", 10, 20), session("lost", 100, 200), session("aux", 300, null, { generic: true, phase: "" })]));
  expect(screen.getByText("lost: Recoverable")).toBeTruthy();
  expect(screen.getByText("aux: none with composer")).toBeTruthy();
  // An ended session of no step can be reopened, so the box may be addressed to it, but nothing waits on it: the step still comes first.
  rerender(show([session("lost", 100, 200), session("aux", 300, 350, { generic: true, phase: "" })]));
  expect(screen.getByText("lost: Recoverable with composer")).toBeTruthy();
  expect(container.textContent).not.toContain("aux:");
  fireEvent.click(within(container).getByRole("button", { name: /name-aux/ }));
  expect(screen.getByText("aux: none with composer")).toBeTruthy();
  expect(screen.getByText("lost: Recoverable")).toBeTruthy();
});

it.each([undefined, "600", "900", "1200", "none"] as const)("scopes rollout width %s to the root", (maxWidth) => {
  const { container } = render(
    <TaskRollout
      rows={[]}
      observations={{}}
      repoPath="/repo"
      slug="task"
      now={400}
      maxWidth={maxWidth}
      renderSession={() => null}
      onOpenSession={vi.fn()}
      onOpenArtifact={vi.fn()}
    />,
  );
  expect((container.firstElementChild as HTMLElement).style.getPropertyValue("--rollout-max-width")).toBe(maxWidth === "none" ? "none" : `${maxWidth ?? "900"}px`);
});

it("changes width without replacing the root, destination, selected recipient or mounted sessions", () => {
  const reply = executionReply([executionRecord({ owner_session_id: "step" })]);
  const rows = buildRollout([session("step", 100, null), session("aux", 150, null, { generic: true, phase: "" })], reply.state, reply.definition.step, () => true);
  const show = (maxWidth: "600" | "1200") => (
    <TaskRollout
      rows={rows}
      observations={{}}
      repoPath="/repo"
      slug="task"
      now={400}
      maxWidth={maxWidth}
      renderSession={(s, bare) => <div data-session={s.id}>{bare.composerSlot ? `recipient ${s.id}` : s.id}</div>}
      onOpenSession={vi.fn()}
      onOpenArtifact={vi.fn()}
    />
  );
  const { container, rerender } = render(show("600"));
  fireEvent.click(within(container).getByRole("button", { name: "Show 2 agents" }));
  fireEvent.click(within(container).getByRole("button", { name: /name-aux$/ }));
  const root = container.firstElementChild;
  const destination = container.querySelector(".rollout-composer-slot");
  const sessions = Array.from(container.querySelectorAll("[data-session]"));
  rerender(show("1200"));
  expect(container.firstElementChild).toBe(root);
  expect(container.querySelector(".rollout-composer-slot")).toBe(destination);
  expect(Array.from(container.querySelectorAll("[data-session]"))).toEqual(sessions);
  expect(within(container).getByText("recipient aux")).toBeTruthy();
});

it("keeps reader-controlled scrolling across a width rerender and still follows from the bottom", () => {
  let resize = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  try {
    const show = (maxWidth: "600" | "1200") => (
      <TaskRollout
        rows={[]}
        observations={{}}
        repoPath="/repo"
        slug="task"
        now={400}
        maxWidth={maxWidth}
        renderSession={() => null}
        onOpenSession={vi.fn()}
        onOpenArtifact={vi.fn()}
      />
    );
    const { container, rerender } = render(show("600"));
    const stream = container.querySelector<HTMLElement>(".rollout-stream");
    if (!stream) throw new Error("missing stream");
    Object.defineProperties(stream, { scrollHeight: { value: 1000 }, clientHeight: { value: 300 } });
    stream.scrollTop = 200;
    fireEvent.scroll(stream);
    rerender(show("1200"));
    resize();
    expect(stream.scrollTop).toBe(200);
    stream.scrollTop = 700;
    fireEvent.scroll(stream);
    rerender(show("600"));
    resize();
    expect(stream.scrollTop).toBe(1000);
  } finally {
    vi.unstubAllGlobals();
  }
});
