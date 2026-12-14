// The flip's fan-out: a deliberate Continue/Wait change sends every live session of that step one queued
// note, and nothing sends anywhere else. Beside graph.test.ts's playbook-host cases.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "bun:test";
import { STEP_MODE_CONTINUE_NOTE, STEP_MODE_WAIT_NOTE, type StepModeNoteDirection } from "../../../shared/stepModeNotes.ts";
import { prepareGraphs, resetGraphs, setStepContinuation, tickGraphs, type SessionHooks } from "./graph.ts";

type Note = { id: string; text: string; direction: StepModeNoteDirection; mutationId: string };

afterEach(() => resetGraphs());

/** One step whose executions are seeded: two live with owner sessions, one not yet started, one already
 * accepted (finishing), and one whose acceptance landed between the fan-out's read and its check. */
function fixture(options: { appConfig?: string } = {}) {
  const repo = mkdtempSync(join(tmpdir(), "vinculum-step-note-"));
  const dir = join(repo, ".alinery", "tasks", "t");
  mkdirSync(join(dir, "artifacts"), { recursive: true });
  mkdirSync(join(dir, "sessions"), { recursive: true });
  writeFileSync(join(dir, "artifacts", "ticket.md"), "the task");
  const step = `[[step]]\nkey = "work"\ntitle = "Work"\nshort = ""\ninputs = [{ path = "ticket.md", mode = "single" }]\noutputs = [{ path = "out.md" }]\nmodel = ""\nharness = ""\nis_coding_step = false\nauto_advance_default = false`;
  writeFileSync(join(dir, "playbook.md"), `+++\nversion = 2\nkey = "fixture"\ntitle = "Fixture"\ndescription = ""\ndefault_model = ""\ndefault_harness = "vinculum"\n\n${step}\n+++\n<!-- alinery:step work -->\nDo the step.\n`);
  writeFileSync(join(dir, "task.md"), `name = "Fixture"\nslug = "t"\nbranch = "fixture"\ncreated = 1\nengine_version = 2\nworktree = ${JSON.stringify(repo)}\nhas_worktree = true\n`);
  const row = (id: string, over: Record<string, unknown>) => ({
    id,
    step: "work",
    depth: 1,
    inputs: { "ticket.md": ["seed/ticket.md"] },
    outDir: `artifacts/${id}`,
    origin: null,
    permitted: false,
    receipt: null,
    failure: null,
    ...over,
  });
  const receipt = [{ id: "e4/out.md", role: "out.md", path: "artifacts/e4/out.md", producer: "e4" }];
  writeFileSync(
    join(dir, "execution.json"),
    JSON.stringify({
      creation: "ready",
      initial_start_requested: true,
      // No capacity: the seeded rows stand as they are and the tick launches nothing beside them.
      max_live_sessions: 0,
      enabled_steps: [],
      auto_approve_all: false,
      engine: {
        seeds: [{ id: "seed/ticket.md", role: "ticket.md", path: "artifacts/ticket.md", producer: null }],
        executions: [
          row("e1", { status: "live", sessionId: "s1" }),
          row("e2", { status: "live", sessionId: "s2" }),
          row("e3", { status: "reserved", sessionId: null }),
          row("e4", { status: "finishing", sessionId: "s4", receipt }),
          row("e5", { status: "live", sessionId: "s5", receipt }),
        ],
        ambiguities: [],
      },
    }),
  );
  const notes: Note[] = [];
  const failing = new Set<string>();
  const hooks: SessionHooks = {
    async open() {},
    async status() {
      return { kind: "idle" };
    },
    async send() {},
    async stop() {},
    bind() {},
    async note(id, text, direction, mutationId) {
      if (failing.has(id)) throw new Error("the session is stopping or exited");
      notes.push({ id, text, direction, mutationId });
    },
  };
  resetGraphs();
  const configPath = join(repo, "app.toml");
  if (options.appConfig !== undefined) writeFileSync(configPath, options.appConfig);
  prepareGraphs(repo, hooks, options.appConfig === undefined ? "" : configPath);
  return { repo, notes, failing };
}

const flip = (automatic: boolean, sendNote = true, mutationId = "m1") => setStepContinuation("t", "work", automatic, () => {}, sendNote, mutationId);

test("both directions reach every live session of the step with the locked wording, and nothing else is a recipient", async () => {
  const { notes } = fixture();
  await tickGraphs();
  await flip(true);
  expect(notes.map((note) => [note.id, note.direction])).toEqual([
    ["s1", "continue"],
    ["s2", "continue"],
  ]);
  expect(notes.map((note) => note.text)).toEqual([STEP_MODE_CONTINUE_NOTE, STEP_MODE_CONTINUE_NOTE]);
  expect(notes.every((note) => note.mutationId === "m1")).toBe(true);
  notes.length = 0;
  await flip(false, true, "m2");
  expect(notes.map((note) => [note.id, note.direction])).toEqual([
    ["s1", "wait"],
    ["s2", "wait"],
  ]);
  expect(notes.map((note) => note.text)).toEqual([STEP_MODE_WAIT_NOTE, STEP_MODE_WAIT_NOTE]);
});

test("a flip without the deliberate bit sends nothing", async () => {
  const { notes } = fixture();
  await tickGraphs();
  await flip(true, false);
  await flip(true, false, "m2");
  await setStepContinuation("t", "work", true, () => {});
  expect(notes).toEqual([]);
});

test("an accepted execution is not a recipient, and a failure to admit one note never escapes", async () => {
  const { notes, failing } = fixture();
  await tickGraphs();
  // s4's execution was accepted before the fan-out; s5's acceptance landed between the fan-out's read and its
  // check. Neither is a recipient the note can reach, and s5's row-less skip raises nothing.
  failing.add("s2");
  await flip(true);
  expect(notes.map((note) => note.id)).toEqual(["s1"]);
});

test("the Settings switch off silences both directions", async () => {
  const { notes } = fixture({ appConfig: "[global.step_mode_notes]\nenabled = false\n" });
  await tickGraphs();
  await flip(true);
  await flip(false, true, "m2");
  expect(notes).toEqual([]);
});