import { X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { playbookFixPrompt, playbookWarnings } from "./playbookLibrary";
import { describeFailure, describeWarning, fileOf, isFailure, layoutSessions, replay, type Simulation, simulate, staleParts, writer } from "./playbookSimulation";
import { Dialog, InlineStatus } from "./shared";
import { toast } from "./toast";
import type { NormalizedStep } from "./types";
import "./PlaybookDebugger.css";

const ROW = 52;
const COLUMN = 190;
const NODE_W = 160;
const NODE_H = 40;
const PAD = 16;
const LANES_W = 170;

const copyFixPrompt = (text: string) =>
  navigator.clipboard.writeText(text).then(
    () => toast("Fix prompt copied. Paste it to your AI.", "success", "short"),
    (error) => toast(String(error), "error"),
  );

/** Simulates a playbook (the engine's rollout search) and replays the search as a graph: one lane per step, one box per
 *  session, an arrow for each file a session was given. */
export function PlaybookDebugger({ steps, name }: { steps: NormalizedStep[]; name?: string }) {
  // Only what the scheduler reads. A refreshed catalog hands over equal steps in a new array, and that must not restart the replay.
  const shape = JSON.stringify(steps.map((step) => [step.key, step.inputs, step.outputs]));
  const stepsRef = useRef(steps);
  stepsRef.current = steps;
  const [sim, setSim] = useState<Simulation | { error: string } | null>(null);
  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(35);
  const [hover, setHover] = useState<string | null>(null);
  const graphRef = useRef<HTMLDivElement | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `shape` stands for the steps.
  useEffect(() => {
    setSim(null);
    setAt(0);
    setPlaying(false);
    // After a paint, so "Simulating…" shows while the search runs.
    const timer = setTimeout(() => {
      try {
        setSim(simulate(stepsRef.current));
      } catch (error) {
        setSim({ error: String(error) });
      }
    }, 30);
    return () => clearTimeout(timer);
  }, [shape]);

  /** Every control but Play stops the playback and goes to a position. */
  const go = (to: number) => {
    setPlaying(false);
    setAt(to);
  };

  const ready = sim && !("error" in sim) ? sim : null;
  const total = ready?.events.length ?? 0;
  const nextStop = ready?.stops.find((stop) => stop > at);

  useEffect(() => {
    if (!playing || !ready) return;
    const perSecond = 3 * 400 ** (speed / 100);
    const delay = Math.max(50, 1000 / perSecond);
    const timer = setTimeout(() => {
      const next = Math.min(total, at + Math.max(1, Math.round((perSecond * delay) / 1000)));
      // Playing always stops on a failure, so it is seen.
      const to = nextStop !== undefined && nextStop <= next ? nextStop : next;
      setAt(to);
      if (to === nextStop || to >= total) setPlaying(false);
    }, delay);
    return () => clearTimeout(timer);
  }, [playing, ready, at, speed, total, nextStop]);

  const titles = useMemo(() => Object.fromEntries(steps.map((step) => [step.key, step.title || step.key])), [steps]);
  const titleOf = (key: string) => titles[key] ?? key;
  const rowOf = useMemo(() => Object.fromEntries(steps.map((step, index) => [step.key, index + 1])), [steps]);
  const state = useMemo(() => (ready ? replay(ready.events, at) : null), [ready, at]);
  const view = useMemo(() => (state ? layoutSessions(state.started, rowOf) : null), [state, rowOf]);

  const failing = state && isFailure(state.last) ? state.last.finding : null;
  const stale = failing ? staleParts(failing) : null;
  const last = state?.last;
  const focus = stale ? stale.session : hover && view?.pos.has(hover) ? hover : last && (last.t === "start" || last.t === "finish") ? last.id : null;

  // Keep the session in question on screen.
  useEffect(() => {
    const graph = graphRef.current;
    const p = focus && focus !== hover ? view?.pos.get(focus) : null;
    if (!graph || !p) return;
    const x = LANES_W + PAD + p.col * COLUMN;
    if (x + NODE_W + 20 > graph.scrollLeft + graph.clientWidth) graph.scrollLeft = x + NODE_W + 20 - graph.clientWidth;
    else if (x - LANES_W - 20 < graph.scrollLeft) graph.scrollLeft = x - LANES_W - 20;
  }, [focus, hover, view]);

  if (!sim) return <p className="pbdbg-note">Simulating…</p>;
  if (!ready || !state || !view) return <InlineStatus tone="error">The simulator could not run this playbook. {"error" in sim ? sim.error : ""}</InlineStatus>;

  const { report, failures, warnings, stops } = ready;
  const sessionName = (id: string) => (id === "seed" ? "the task" : `${titleOf(id.split("#")[0])} (session ${view.nth.get(id) ?? "?"})`);
  const xy = (id: string) => {
    const p = view.pos.get(id) ?? { row: 0, col: 0 };
    return { x: PAD + p.col * COLUMN, y: p.row * ROW + (ROW - NODE_H) / 2 };
  };

  const links = new Map<string, { from: string; to: string; files: string[]; kind: "" | "old" | "good" }>();
  for (const session of state.started)
    for (const occurrence of Object.values(session.inputs).flat()) {
      const from = writer(occurrence);
      const key = `${from}>${session.id}`;
      const link = links.get(key) ?? { from, to: session.id, files: [], kind: stale && session.id === stale.session && occurrence === stale.old ? "old" : "" };
      link.files.push(fileOf(occurrence));
      links.set(key, link);
    }
  if (stale && view.pos.has(writer(stale.newer)) && view.pos.has(stale.session))
    links.set("good", { from: writer(stale.newer), to: stale.session, files: [fileOf(stale.newer)], kind: "good" });
  const edges = [...links.entries()].map(([key, link]) => {
    const a = xy(link.from);
    const b = xy(link.to);
    const down = b.y > a.y;
    // Down a lane or more: leave the bottom, arrive at the top, and bow left past the boxes between. Otherwise (a new
    // pass): leave the right side, arrive at the left.
    const bow = down && b.y - a.y > ROW && Math.abs(b.x - a.x) < COLUMN ? 115 : 0;
    const p = down
      ? [a.x + NODE_W / 2, a.y + NODE_H, a.x + NODE_W / 2 - bow, a.y + NODE_H + 26, b.x + NODE_W / 2 - bow, b.y - 26, b.x + NODE_W / 2, b.y]
      : [a.x + NODE_W, a.y + NODE_H / 2, a.x + NODE_W + 60, a.y + NODE_H / 2, b.x - 60, b.y + NODE_H / 2, b.x, b.y + NODE_H / 2];
    const cls = link.kind || (link.to === focus || link.from === focus ? "hl" : "");
    // At a failure only the two copies are named, so the labels stay readable.
    const labelled = cls && (link.kind || (!stale && link.to === focus));
    const label = !labelled
      ? ""
      : link.kind === "good"
        ? `${link.files[0]} (the new copy, written later)`
        : link.kind === "old"
          ? `${link.files.join(", ")} (old copy)`
          : link.files.join(", ");
    // Three quarters of the way along the curve, by the session that was given the file.
    const labelX = 0.015625 * p[0] + 0.140625 * p[2] + 0.421875 * p[4] + 0.421875 * p[6];
    return { key, cls, label, labelX, toY: b.y, d: `M${p[0]},${p[1]} C${p[2]},${p[3]} ${p[4]},${p[5]} ${p[6]},${p[7]}` };
  });
  // Highlighted arrows are drawn last, on top.
  edges.sort((a, b) => Number(Boolean(a.cls)) - Number(Boolean(b.cls)));
  const labels = edges.filter((edge) => edge.label);
  const columns = Math.max(...[...view.pos.values()].map((p) => p.col)) + 1;

  const status = failing
    ? // The notice above says what went wrong; this line only says where the replay stopped.
      stale
      ? `Stopped at the failure: ${sessionName(stale.session)} was given the old copy (red arrow).`
      : `Stopped at the failure in "${titleOf(failing.step)}".`
    : at >= total
      ? "End of the search."
      : !last
        ? "Press Play. The search starts from the task with only its ticket."
        : last.t === "start"
          ? `${sessionName(last.id)} started. The blue arrows are the files the engine gave it.`
          : last.t === "finish"
            ? `${sessionName(last.id)} finished and published ${last.published.join(", ")}.`
            : last.t === "end"
              ? `${last.reason === "bound" ? "This rollout reached the length limit." : last.reason === "seen" ? "This rollout reached a state already explored." : "This rollout ended: nothing left to run."} Backing up to try another choice.`
              : last.t === "round"
                ? `New round: rollouts of up to ${last.maxExecutions} sessions.`
                : "Backed up. Trying the next choice from here.";

  const covered = `Every rollout of up to ${report.completeTo} sessions was tried${report.truncated ? "; longer ones were not" : ""}.`;
  return (
    <section className="pbdbg" aria-label="Playbook simulator">
      {failures.length ? (
        <InlineStatus
          tone="error"
          action={
            <>
              <button type="button" className="btn ghost small" onClick={() => go(stops[0])}>
                Show me
              </button>
              <button
                type="button"
                className="btn ghost small"
                onClick={() =>
                  copyFixPrompt(
                    playbookFixPrompt(
                      name,
                      failures.map((failure) => describeFailure(failure, titleOf)),
                      true,
                    ),
                  )
                }
              >
                Copy fix prompt for your AI
              </button>
            </>
          }
        >
          <strong>The simulator found {failures.length === 1 ? "a problem" : `${failures.length} problems`}.</strong> {covered}
          {failures.map((failure) => (
            <p key={`${failure.kind}:${failure.step}:${failure.detail}`}>{describeFailure(failure, titleOf)}</p>
          ))}
        </InlineStatus>
      ) : null}
      {warnings.length ? (
        <InlineStatus
          tone="warning"
          action={
            <button
              type="button"
              className="btn ghost small"
              onClick={() =>
                copyFixPrompt(
                  playbookFixPrompt(
                    name,
                    warnings.map((warning) => describeWarning(warning, titleOf)),
                    true,
                  ),
                )
              }
            >
              Copy fix prompt for your AI
            </button>
          }
        >
          <strong>The simulator noted {warnings.length === 1 ? "an advisory warning" : `${warnings.length} advisory warnings`}.</strong> These do not block execution, but
          addressing them improves reliability.
          {warnings.map((warning) => (
            <p key={`${warning.kind}:${warning.step}:${warning.detail}`}>{describeWarning(warning, titleOf)}</p>
          ))}
        </InlineStatus>
      ) : null}
      <div className="pbdbg-controls">
        <button
          type="button"
          className="btn small"
          onClick={() => {
            if (at >= total) setAt(0);
            setPlaying(!playing);
          }}
        >
          {playing ? "Pause" : "Play"}
        </button>
        <button type="button" className="btn ghost small" disabled={at >= total} onClick={() => go(at + 1)}>
          Step
        </button>
        {stops.length > 0 && (
          <button type="button" className="btn ghost small" disabled={nextStop === undefined} onClick={() => go(nextStop ?? at)}>
            Next failure
          </button>
        )}
        <button type="button" className="btn ghost small" disabled={at === 0} onClick={() => go(0)}>
          Restart
        </button>
        <label>
          Speed
          <input type="range" min={0} max={100} value={speed} onChange={(event) => setSpeed(Number(event.target.value))} />
        </label>
        <input className="pbdbg-scrub" type="range" min={0} max={total} value={at} aria-label="Position in the search" onChange={(event) => go(Number(event.target.value))} />
        <span className="pbdbg-pos">
          {at} / {total}
        </span>
      </div>
      <p className="pbdbg-status" role="status">
        {status}
      </p>
      <p className="pbdbg-note">
        {name && <strong>{name} · </strong>}
        {failures.length === 0 && `No problem found. ${covered} `}
        {report.unreached?.length ? `Not reached: ${report.unreached.map(titleOf).join(", ")}. ` : ""}
        On screen: one rollout (one task going through the playbook), in a round of rollouts of up to {state.limit} sessions. Rollouts finished: {state.rollouts}.
      </p>
      <div className="pbdbg-graph" ref={graphRef}>
        <div className="pbdbg-lanes" style={{ width: LANES_W }}>
          <div className="start">Start</div>
          {steps.map((step) => (
            <div key={step.key}>{step.title || step.key}</div>
          ))}
        </div>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: hover only names the files; the same facts are in the status line. */}
        <div className="pbdbg-canvas" style={{ minWidth: PAD * 2 + columns * COLUMN, height: (steps.length + 1) * ROW }} onMouseLeave={() => setHover(null)}>
          <svg aria-hidden="true">
            <defs>
              {["", "hl", "old", "good"].map((kind) => (
                <marker key={kind} id={`pbdbg-arrow-${kind}`} className={kind} markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto">
                  <path d="M0 0 L7 3.5 L0 7z" />
                </marker>
              ))}
            </defs>
            {edges.map((edge) => (
              <path key={edge.key} className={edge.cls} d={edge.d} markerEnd={`url(#pbdbg-arrow-${edge.cls})`} />
            ))}
          </svg>
          <div className="pbdbg-node seed" style={{ left: xy("seed").x, top: xy("seed").y }}>
            <b>Task</b>
            <span>ticket.md</span>
          </div>
          {state.started.map((session) => {
            const finished = state.done.get(session.id);
            const cls = (stale ? session.id === stale.session : failing?.step === session.step)
              ? "fail"
              : stale && session.id === writer(stale.newer)
                ? "newer"
                : !finished
                  ? "running"
                  : last?.t === "finish" && last.id === session.id
                    ? "just"
                    : "";
            return (
              // biome-ignore lint/a11y/noStaticElementInteractions: see the canvas above.
              <div
                key={session.id}
                className={`pbdbg-node ${cls}`}
                style={{ left: xy(session.id).x, top: xy(session.id).y }}
                title={sessionName(session.id)}
                onMouseEnter={() => setHover(session.id)}
              >
                <b>
                  Session {view.nth.get(session.id)}
                  {finished ? "" : " · running"}
                </b>
                <span>{finished ? `→ ${finished.published.join(", ")}` : "…"}</span>
              </div>
            );
          })}
          {labels.map((edge, index) => (
            <div key={edge.key} className={`pbdbg-label ${edge.cls}`} style={{ left: edge.labelX, top: edge.toY - 14 - 20 * index }}>
              {edge.label}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

/** A playbook's warnings (`playbookWarnings`), for every place one is listed, opened, edited or previewed, with the way
 *  to watch the problem happen (the simulator) and the prompt that asks an AI to fix it. */
export function PlaybookWarnings({ steps, name }: { steps: NormalizedStep[] | undefined; name?: string }) {
  const [debugging, setDebugging] = useState(false);
  const warnings = playbookWarnings(steps);
  if (!warnings.length || !steps) return null;
  return (
    <>
      <InlineStatus
        tone="error"
        action={
          <>
            <button type="button" className="btn ghost small" onClick={() => setDebugging(true)}>
              Watch it in the simulator
            </button>
            <button type="button" className="btn ghost small" onClick={() => copyFixPrompt(playbookFixPrompt(name, warnings))}>
              Copy fix prompt for your AI
            </button>
          </>
        }
      >
        <strong>This playbook has a loop problem.</strong> In a loop, a step can start before all of its files are up to date, and then start again when they are. The task can then
        split into two copies of the same work running side by side, with agents acting on old files. The run gets tangled and hard to predict. While the playbook will still run,
        we highly recommend you fix it first so you don't waste your time and tokens.
        {warnings.map((warning) => (
          <p key={warning}>{warning}</p>
        ))}
      </InlineStatus>
      {debugging && (
        <Dialog onClose={() => setDebugging(false)} role="dialog" className="pbdbg-dialog" ariaLabel={`Simulate ${name ?? "playbook"}`}>
          <div className="mh">
            <span className="mt">Simulate {name ?? "this playbook"}</span>
            <button type="button" className="x" aria-label="Close" title="Close" onClick={() => setDebugging(false)}>
              <X size={14} strokeWidth={1.5} aria-hidden="true" />
            </button>
          </div>
          <div className="mb">
            <PlaybookDebugger steps={steps} name={name} />
          </div>
        </Dialog>
      )}
    </>
  );
}
