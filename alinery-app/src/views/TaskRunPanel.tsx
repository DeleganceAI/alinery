import { Clock, FastForward, Flag, Fuel, Hand, Minus, Play, Plus, Square, X } from "lucide-react";
import "../TaskRollout.css";
import { useEffect, useRef, useState } from "react";
import { confirmDanger } from "../confirm";
import { stepHasDestination } from "../PlaybookGraph";
import { isTurnActive } from "../sessionMessage";
import { executionControlsAvailable, ModelInput, vinculumDefaultModel } from "../shared";
import { setStepContinuation } from "../sync/execution";
import { abortSession, promptSession } from "../sync/sessions";
import { readEffectiveConfig } from "../sync/settings";
import {
  readRunUsage,
  type SessionUsage,
  setAutoApproveAllForRepo,
  setMaxLiveSessionsForRepo,
  setRunCheckInForRepo,
  setRunPausedForRepo,
  setStepModelForRepo,
} from "../sync/tasks";
import { toast } from "../toast";
import type { ExecutionRecord, NormalizedStep, SessionDisplayMeta, SessionObservation, Task, TaskExecutionReply } from "../types";
import { stepModelDisplay } from "./CreateTaskPage";
import { ProviderSetupDialog } from "./ProviderSetupDialog";
import { AUTO_APPROVE_ALL_WAIT_TITLE, StepContinuationToggle } from "./StepContinuationMode";

const LIVE: ExecutionRecord["lifecycle"][] = ["starting", "running", "finishing"];
const isLive = (execution: ExecutionRecord) => LIVE.includes(execution.lifecycle);
/** Outputs are ready and the session waits for the person to review them. */
const isWaiting = (execution: ExecutionRecord) => execution.lifecycle === "running" && !!execution.ready && !execution.receipt_id;
type Observations = Record<string, SessionObservation | undefined>;
/** Its session is open with no turn in progress: interrupted, or it ended a turn without publishing its outputs. */
const isStopped = (execution: ExecutionRecord, observations: Observations) => {
  const observation = observations[execution.owner_session_id];
  return isLive(execution) && !isWaiting(execution) && observation?.lifecycle.state === "live" && !isTurnActive({ observation });
};
/** Live and not known to be stopped or waiting; a session not observed yet counts as working. */
const isWorking = (execution: ExecutionRecord, observations: Observations) => isLive(execution) && !isWaiting(execution) && !isStopped(execution, observations);

/** Why the run cannot be steered from here, or `undefined` when it can. One line, shown once and as each control's title. */
export function runControlsUnavailable(task: Pick<Task, "archived" | "draft"> | null | undefined, view: TaskExecutionReply | null | undefined, error = ""): string | undefined {
  if (task?.archived) return "This task is archived, so its run cannot be changed.";
  if (task?.draft) return "A draft has no run to steer yet.";
  if (error) return "The run’s state could not be read, so its controls are off.";
  if (!view) return "The run’s state has not loaded yet.";
  if (view.state.history_only) return "This task uses an older execution format; its run is read-only.";
  if (view.state.engine_unavailable) return "This task’s playbook cannot run here, so its run cannot be changed.";
  if (!executionControlsAvailable(view)) return "Live status is unavailable, so the run cannot be changed from here.";
  return undefined;
}

/**
 * Steps that would still continue on their own: automatic ones, and a waiting step whose live execution holds a
 * one-time grant, which only a wait sent to that step clears. Endpoint steps always wait.
 */
function automaticSteps(view: TaskExecutionReply): NormalizedStep[] {
  const steps = view.definition.step;
  const granted = new Set(
    Object.values(view.state.executions ?? {})
      .filter((execution) => isLive(execution) && !execution.receipt_id && execution.permission?.kind === "human_granted")
      .map((execution) => execution.candidate.step_key),
  );
  return steps.filter((step) => stepHasDestination(steps, step) && (view.state.enabled_steps.includes(step.key) || granted.has(step.key)));
}

/**
 * Makes the run stop for review at the next step: Auto Approval All off, then every automatic step set to wait.
 * Once every step waits it is the way back: each step set to continue on its own.
 */
export function WaitAtNextStepButton({ repo, slug, view, unavailable }: { repo: string; slug: string; view: TaskExecutionReply | null | undefined; unavailable?: string }) {
  const [saving, setSaving] = useState(false);
  const all = view?.state.auto_approve_all === true;
  const waits = view ? automaticSteps(view) : [];
  const flipped = !!view && !all && waits.length === 0;
  const steps = view?.definition.step ?? [];
  const targets = flipped ? steps.filter((step) => stepHasDestination(steps, step) && !view?.state.enabled_steps.includes(step.key)) : waits;
  const run = async () => {
    if (!view || unavailable || saving) return;
    setSaving(true);
    try {
      // The engine refuses a wait while Auto Approval All is on, so that goes first; a step that becomes ready
      // between these calls can still continue once.
      if (all) await setAutoApproveAllForRepo(repo, slug, false);
      // Revision 0 skips the daemon's revision check, so each call stands alone after the one before it changed the row.
      for (const step of targets) await setStepContinuation(repo, slug, step.key, flipped, 0n);
    } catch (error) {
      toast.error(`Couldn't make every step ${flipped ? "continue" : "wait"}: ${String(error)}`);
    } finally {
      setSaving(false);
    }
  };
  const Icon = flipped ? FastForward : Hand;
  return (
    <button type="button" className="btn ghost small" disabled={!!unavailable || saving || (flipped && !targets.length)} onClick={() => void run()}>
      <Icon size={16} aria-hidden="true" />
      {flipped ? "Continue at every step" : "Wait at next step"}
    </button>
  );
}

/** What the status line says in place of "Paused" when a check-in paused the run. */
const HIT_TEXT: Record<string, string> = { tokens: "Token check-in reached", time: "Time check-in reached" };

function runState(view: TaskExecutionReply | null | undefined, observations: Observations): { tone: "waiting" | "running" | "idle"; text: string } {
  const executions = Object.values(view?.state.executions ?? {});
  const title = (key: string) => view?.definition.step.find((step) => step.key === key)?.title ?? key;
  const titles = (list: ExecutionRecord[]) => [...new Set(list.map((execution) => title(execution.candidate.step_key)))].join(", ");
  const paused = view?.state.paused === true;
  const pausedText = HIT_TEXT[view?.state.check_in_hit ?? ""] ?? "Paused";
  const waiting = executions.filter(isWaiting);
  if (waiting.length) return { tone: "waiting", text: `Waiting for you at ${titles(waiting)}` };
  const working = executions.filter((execution) => isWorking(execution, observations));
  if (working.length) return { tone: "running", text: `${paused ? `${pausedText}, finishing` : "Running"}: ${titles(working)}` };
  const stopped = executions.filter((execution) => isStopped(execution, observations));
  if (stopped.length) return { tone: "idle", text: `${paused ? pausedText : "Stopped"} at ${titles(stopped)}` };
  return { tone: "idle", text: paused ? pausedText : "No sessions running" };
}

/** What Resume all sends each stopped session. */
const RESUME_PROMPT = "Continue where you left off.";

/**
 * Stop all pauses the run, so the engine starts no new session, then interrupts the current turn of every working one;
 * the sessions stay open and nothing is killed. Resume all, shown while the run is paused or a session is stopped,
 * lets the engine launch again and sends each stopped session a short prompt to carry on.
 */
function StopResumeButtons({
  repo,
  slug,
  view,
  observations,
  unavailable,
}: {
  repo: string;
  slug: string;
  view: TaskExecutionReply | null | undefined;
  observations: Observations;
  unavailable?: string;
}) {
  const [busy, setBusy] = useState("");
  const paused = view?.state.paused === true;
  const executions = Object.values(view?.state.executions ?? {}).filter((execution) => execution.owner_session_id);
  const working = executions.filter((execution) => isWorking(execution, observations));
  const stopped = executions.filter((execution) => isStopped(execution, observations));
  const each = async (verb: "stop" | "resume", list: ExecutionRecord[], act: (execution: ExecutionRecord) => Promise<unknown>) => {
    if (busy) return;
    const count = `${list.length} ${list.length === 1 ? "session" : "sessions"}`;
    if (
      verb === "stop" &&
      !(await confirmDanger(
        list.length ? `Stop ${count}?` : "Pause the run?",
        "No new session starts until you resume. Each working session’s current turn is interrupted; the sessions stay open, and Resume all sessions sends each one a message to carry on.",
        "Stop all",
      ))
    )
      return;
    setBusy(verb);
    try {
      // The flag goes first on a stop, so a slot an interrupted session frees is not filled.
      if (paused !== (verb === "stop")) await setRunPausedForRepo(repo, slug, verb === "stop");
      const failed = (await Promise.allSettled(list.map(act))).filter((result) => result.status === "rejected").length;
      if (failed) toast.error(`Couldn't ${verb} ${failed} of ${count}.`);
    } catch (error) {
      toast.error(`Couldn't ${verb === "stop" ? "pause" : "resume"} the run: ${String(error)}`);
    } finally {
      setBusy("");
    }
  };
  const resumable = paused || stopped.length > 0;
  const stoppable = working.length > 0 || (!paused && executions.some(isLive));
  return (
    <>
      {resumable && (
        <button
          type="button"
          className="btn ghost small"
          disabled={!!unavailable || !!busy}
          onClick={() => void each("resume", stopped, (execution) => promptSession(repo, execution.owner_session_id, RESUME_PROMPT, undefined, execution.launch?.model))}
        >
          <Play size={16} aria-hidden="true" />
          {busy === "resume" ? "Resuming…" : "Resume all sessions"}
        </button>
      )}
      {(stoppable || !resumable) && (
        <button
          type="button"
          className="btn ghost small"
          disabled={!!unavailable || !!busy || !stoppable}
          onClick={() => void each("stop", working, (execution) => abortSession(repo, execution.owner_session_id))}
        >
          <Square size={16} aria-hidden="true" />
          {busy === "stop" ? "Stopping…" : "Stop all sessions"}
        </button>
      )}
    </>
  );
}

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
/** Everything sent plus everything received. A call sends the whole conversation again; the part the provider served from its cache still counts as sent. */
const sentOf = (usage: SessionUsage) => usage.input + usage.cacheWrite + usage.cacheRead;
const tokensOf = (usage: SessionUsage) => sentOf(usage) + usage.output;

/** A reading of the run's token total: when, in ms, and how many. */
type Sample = [at: number, total: number];
const RATE_WINDOW_MS = 60_000;
/** The total at a moment between readings, on the straight line joining them. */
function totalAt(samples: Sample[], at: number): number {
  const after = samples.findIndex(([when]) => when >= at);
  if (after <= 0) return samples[Math.max(0, after)][1];
  const [t0, v0] = samples[after - 1];
  const [t1, v1] = samples[after];
  return v0 + ((v1 - v0) * (at - t0)) / (t1 - t0);
}

/**
 * Tokens a minute over the minute up to `now`: what the newest reading holds less the total a minute before it. As
 * `now` moves on with no new tokens, the minute slides past them and the rate falls away smoothly to 0, rather than
 * dropping to 0 the moment no session is mid-turn. 0 until there are two readings.
 */
export function ratePerMinute(samples: Sample[], now = samples[samples.length - 1]?.[0] ?? 0): number {
  if (samples.length < 2) return 0;
  const start = Math.max(samples[0][0], now - RATE_WINDOW_MS);
  const span = now - start;
  // A total can drop when a session's history cannot be read for a moment.
  return span > 0 ? Math.max(0, ((samples[samples.length - 1][1] - totalAt(samples, start)) / span) * 60_000) : 0;
}

/**
 * Each task's readings, kept while the app runs. A panel that kept its own started every visit with one reading, so the
 * rate read 0 until the next one ten seconds later and then jumped. With the earlier readings still here, the first
 * reading on coming back gives the rate at once: the tokens since the last visit over the time away, or over the last
 * minute when the visit was that recent.
 */
// ponytail: never pruned, sixty readings a task for the app's lifetime; store them in the daemon if the history
// should outlive the app or the map's size ever matters.
const runSamples = new Map<string, Sample[]>();
/** For tests: readings from one test must not set the next one's rate. */
export const forgetRunSamples = () => runSamples.clear();

/** The minute-long rate at each reading, as a line. Flat until three readings exist. */
function Trace({ samples }: { samples: Sample[] }) {
  const rates = samples.slice(1).map(([at], index) => ratePerMinute(samples.slice(0, index + 2), at));
  const top = Math.max(...rates, 0) || 1;
  const points = rates.length > 1 ? rates.map((rate, index) => `${(index / (rates.length - 1)) * 100},${22 - (rate / top) * 20}`).join(" ") : "0,22 100,22";
  return (
    <svg className="task-run-trace" viewBox="0 0 100 24" preserveAspectRatio="none" role="img" aria-label="Token rate since this tab opened">
      <polyline points={points} />
    </svg>
  );
}

/** How many ticks the sessions gauge draws at most; a larger cap is scaled onto them. */
const TICKS = 20;

/**
 * The run at a glance, read like a car's cluster: how fast it is spending, how many sessions work of those allowed,
 * and what the trip has used so far. Dollars show only where a provider priced the call.
 */
function Cluster({ rows, samples, rate, working, cap, spans }: { rows: SessionUsage[]; samples: Sample[]; rate: number; working: number; cap: number; spans: Span[] }) {
  const now = useNow(spans.some(([, end]) => end == null));
  const sum = (pick: (usage: SessionUsage) => number) => rows.reduce((total, usage) => total + pick(usage), 0);
  const cost = sum((usage) => usage.cost);
  const cached = sum((usage) => usage.cacheRead);
  const ticks = Math.max(1, Math.min(cap, TICKS));
  const lit = Math.min(ticks, Math.ceil((working / Math.max(1, cap)) * ticks));
  return (
    <>
      <div className="task-run-cluster">
        <div>
          <div className="task-run-readout">
            {/* One reading is no rate yet: a dash while sessions work, not a 0 that reads as an idle run. */}
            <span className="task-run-speed">{samples.length < 2 && working > 0 ? "—" : compact.format(Math.round(rate))}</span>
            <span className="task-run-meta">tokens / min</span>
          </div>
          <Trace samples={samples} />
        </div>
        <div>
          <div className="task-run-readout task-run-tach">
            <span className="task-run-value">{working}</span>
            <span className="task-run-meta">
              of {cap} {cap === 1 ? "session" : "sessions"}
            </span>
          </div>
          <div className="task-run-ticks" role="img" aria-label={`${working} of ${cap} sessions working`}>
            {Array.from({ length: ticks }, (_, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the ticks are identical and never reorder
              <span key={index} className={index < lit ? "lit" : undefined} />
            ))}
          </div>
        </div>
      </div>
      <div className="task-run-trip">
        <div>
          <span className="task-run-trip-label">Tokens</span>
          <span className="task-run-value">{compact.format(sum(tokensOf))}</span>
          <span className="task-run-meta">{cached > 0 ? `${compact.format(cached)} from cache` : `${compact.format(sum((usage) => usage.output))} received`}</span>
        </div>
        <div>
          <span className="task-run-trip-label">Working time</span>
          <span className="task-run-value">{clock(worked(spans, now / 1000) * 1000)}</span>
          {cost > 0 && <span className="task-run-meta">${cost.toFixed(2)}</span>}
        </div>
      </div>
    </>
  );
}

/** "2m 14s", "3h 0m 9s", "1d 4h 12m 3s": every unit from the largest that is not zero. */
function clock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const parts = [`${Math.floor(seconds / 86_400)}d`, `${Math.floor(seconds / 3600) % 24}h`, `${Math.floor(seconds / 60) % 60}m`, `${seconds % 60}s`];
  const first = parts.findIndex((part) => !part.startsWith("0"));
  return parts.slice(first < 0 ? 3 : first).join(" ");
}

/** The time now, moving each second only while something on screen is counting. */
function useNow(ticking: boolean): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  return now;
}

/** A session's start and end in epoch seconds; no end while it works. */
type Span = [start: number, end: number | null];
/** Seconds covered by any span: sessions side by side count once, and the gaps between them not at all. */
export function worked(spans: Span[], now: number): number {
  let total = 0;
  let until = 0;
  for (const [start, end] of [...spans].sort((left, right) => left[0] - right[0])) {
    const stop = Math.max(end ?? now, start);
    if (stop <= until) continue;
    total += stop - Math.max(start, until);
    until = stop;
  }
  return total;
}

const TOKEN_PRESETS = [1e6, 5e6, 20e6];
const TIME_PRESETS = [3_600_000, 4 * 3_600_000, 12 * 3_600_000];

/** "about 8 min", "about 2.5 h": how long an amount lasts at a rate a minute. */
function lasts(amount: number, rate: number): string {
  const minutes = amount / rate;
  if (minutes < 1) return "under a minute";
  return minutes < 90 ? `about ${Math.round(minutes)} min` : `about ${(minutes / 60).toFixed(1)} h`;
}

/**
 * One pause point, like a fuel gauge: while it is set, what is left before the run pauses and a way to clear it;
 * while it is not, the usual amounts and a field for another, so the gauge is also where it is set.
 */
function PauseGauge({
  icon,
  name,
  head,
  left,
  progress,
  presets,
  unit,
  unitName,
  unavailable,
  onSet,
  onClear,
}: {
  icon: React.ReactNode;
  name: string;
  /** "Pauses at 1M tokens" while set, "" otherwise. */
  head: string;
  left: string;
  /** 0 to 1, how much of the way there. */
  progress?: number;
  presets: { text: string; value: number }[];
  /** What one of the typed number is worth: the field takes a plain number of these, so nobody has to guess a unit. */
  unit: number;
  unitName: string;
  unavailable?: string;
  onSet: (value: number) => void;
  onClear: () => void;
}) {
  const [draft, setDraft] = useState("");
  const commit = () => {
    if (!draft.trim()) return;
    const value = Math.round(Number(draft) * unit);
    if (value > 0) onSet(value);
    else toast.error(`Type a number of ${unitName}, like 2.`);
    setDraft("");
  };
  if (head)
    return (
      <div className="task-run-gauge">
        <div className="task-run-gauge-head">
          {icon}
          <span className="task-run-label">{head}</span>
          <button type="button" className="iconbtn" aria-label={`Clear ${name}`} disabled={!!unavailable} onClick={onClear}>
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        {progress != null && (
          <div className="task-run-gauge-bar" aria-hidden="true">
            <span style={{ width: `${Math.max(0, Math.min(1, progress)) * 100}%` }} />
          </div>
        )}
        <span className="task-run-meta">{left}</span>
      </div>
    );
  return (
    <div className="task-run-gauge">
      <div className="task-run-gauge-head">
        {icon}
        <span className="task-run-label">Pause after</span>
        {presets.map((preset) => (
          <button
            key={preset.text}
            type="button"
            className="btn ghost small"
            aria-label={`${name} after another ${preset.text}`}
            disabled={!!unavailable}
            onClick={() => onSet(preset.value)}
          >
            {preset.text}
          </button>
        ))}
        <input
          className="task-run-checkin"
          aria-label={`${name} after another amount`}
          disabled={!!unavailable}
          inputMode="decimal"
          placeholder={`Other ${unitName === "hours" ? "h" : "M"}`}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
      </div>
    </div>
  );
}

/** The run pauses itself and notifies once it has used this many more tokens or this much later, each once; Resume all carries on. */
function CheckIn({
  repo,
  slug,
  view,
  used,
  usedKnown,
  rate,
  unavailable,
}: {
  repo: string;
  slug: string;
  view: TaskExecutionReply;
  used: number;
  /** Whether `used` has been read: a token pause is stored as a total, so one set from an unread 0 would fire at once. */
  usedKnown: boolean;
  rate: number;
  unavailable?: string;
}) {
  const { tokens = 0, at_ms: atMs = 0 } = view.state.check_in ?? {};
  const now = useNow(atMs > 0);
  // One call writes both points, so each gauge sends the other's value as last saved here: the view can still show
  // the old one for a moment after a write.
  const saved = useRef({ tokens, atMs });
  useEffect(() => {
    saved.current = { tokens, atMs };
  }, [tokens, atMs]);
  const save = (change: { tokens?: number; atMs?: number }) => {
    saved.current = { ...saved.current, ...change };
    setRunCheckInForRepo(repo, slug, saved.current.tokens, saved.current.atMs).catch((error) => toast.error(`Couldn't set the check-in: ${String(error)}`));
  };
  const at = new Date(atMs);
  const far = atMs - now > 20 * 3_600_000;
  const left = Math.max(0, tokens - used);
  return (
    <section aria-label="Pause points">
      <PauseGauge
        icon={<Fuel size={16} aria-hidden="true" />}
        name="token check-in"
        head={tokens ? `Pauses at ${compact.format(tokens)} tokens` : ""}
        left={`${compact.format(left)} left${rate > 0 && left > 0 ? `, ${lasts(left, rate)} at this rate` : ""}`}
        progress={used / tokens}
        presets={TOKEN_PRESETS.map((value) => ({ text: compact.format(value), value }))}
        unit={1e6}
        unitName="millions"
        unavailable={unavailable ?? (usedKnown ? undefined : "Reading what the run has used so far…")}
        // Stored as a total from the run's start, which is what the daemon compares.
        onSet={(more) => save({ tokens: used + more })}
        onClear={() => save({ tokens: 0 })}
      />
      <PauseGauge
        icon={<Clock size={16} aria-hidden="true" />}
        name="time check-in"
        head={atMs ? `Pauses at ${at.toLocaleString([], { weekday: far ? "short" : undefined, hour: "numeric", minute: "2-digit" })}` : ""}
        left={`in ${clock(atMs - now)}`}
        presets={TIME_PRESETS.map((value) => ({ text: `${value / 3_600_000}h`, value }))}
        unit={3_600_000}
        unitName="hours"
        unavailable={unavailable}
        onSet={(wait) => save({ atMs: Date.now() + wait })}
        onClear={() => save({ atMs: 0 })}
      />
    </section>
  );
}

function LiveCap({ repo, slug, value, unavailable }: { repo: string; slug: string; value: number; unavailable?: string }) {
  const [draft, setDraft] = useState(String(value));
  const [saving, setSaving] = useState(false);
  // The write returns before the execution feed carries the new cap, so steps count from what was last written.
  const last = useRef(value);
  useEffect(() => {
    last.current = value;
    setDraft(String(value));
  }, [value]);
  const commit = async (next: number) => {
    if (unavailable || saving || !Number.isInteger(next) || next < 1 || next > 0xffffffff || next === last.current) {
      setDraft(String(last.current));
      return;
    }
    setDraft(String(next));
    setSaving(true);
    try {
      await setMaxLiveSessionsForRepo(repo, slug, next);
      last.current = next;
    } catch (error) {
      setDraft(String(last.current));
      toast.error(`Couldn't change how many sessions run at once: ${String(error)}`);
    } finally {
      setSaving(false);
    }
  };
  const disabled = !!unavailable || saving;
  return (
    <div className="task-run-row">
      <span className="task-run-label">Max sessions</span>
      <div className="stepper task-run-stepper">
        <button type="button" className="stepper-btn" aria-label="Lower max sessions" disabled={disabled || Number(draft) <= 1} onClick={() => void commit(last.current - 1)}>
          <Minus size={16} aria-hidden="true" />
        </button>
        <input
          className="stepper-value"
          type="number"
          min={1}
          inputMode="numeric"
          aria-label="Max sessions"
          disabled={disabled}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={() => void commit(Number(draft))}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
        <button type="button" className="stepper-btn" aria-label="Raise max sessions" disabled={disabled} onClick={() => void commit(last.current + 1)}>
          <Plus size={16} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

type Props = {
  repo: string;
  slug: string;
  task: Task | null | undefined;
  view: TaskExecutionReply | null | undefined;
  /** By session id; tells a working session from a stopped one. */
  observations?: Observations;
  /** The task's sessions; their working time is the run's clock. */
  sessions?: SessionDisplayMeta[];
  /** From `runControlsUnavailable`; the panel shows it once and turns its controls off. */
  unavailable?: string;
};

/** The run's steering controls: where it stands, how many sessions it may hold, and how each step continues. */
export function TaskRunPanel({ repo, slug, task, view, observations = {}, sessions = [], unavailable }: Props) {
  const [picking, setPicking] = useState<NormalizedStep | null>(null);
  const steps = view?.definition.step ?? [];
  const executions = Object.values(view?.state.executions ?? {});
  const all = view?.state.auto_approve_all === true;
  // The Settings default model: what a step runs on when neither the playbook nor the task names one.
  const [productModel, setProductModel] = useState("");
  useEffect(() => {
    let current = true;
    readEffectiveConfig(repo)
      .then((config) => current && setProductModel(vinculumDefaultModel(config.defaults)))
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [repo]);
  const modelDisplay = (step: NormalizedStep, override: string | undefined) =>
    stepModelDisplay({
      stepModel: step.model,
      playbookDefaultModel: view?.definition.default_model ?? "",
      taskModel: task?.launch_defaults?.model ?? "",
      productModel,
      override,
    });
  const inheritedModel = (step: NormalizedStep) => modelDisplay(step, undefined).value;
  const changeModel = async (step: NormalizedStep, value: string) => {
    // Picking what the step already inherits clears the override, as on the create page.
    const next = value.trim() === inheritedModel(step) ? "" : value.trim();
    try {
      await setStepModelForRepo(repo, slug, step.key, next);
    } catch (error) {
      toast.error(`Couldn't change the model for ${step.title}: ${String(error)}`);
    }
  };
  const state = runState(view, observations);
  // Read again when the run's state moves or a session's turn ends, and every ten seconds while sessions work: a
  // long turn makes many model calls and none of them moves the run's state.
  const [usage, setUsage] = useState<SessionUsage[]>([]);
  const samplesKey = `${repo}\n${slug}`;
  const [, redraw] = useState(0);
  const samples = runSamples.get(samplesKey) ?? [];
  const [usageRead, setUsageRead] = useState(false);
  const workingCount = executions.filter((execution) => isWorking(execution, observations)).length;
  const usageKey = `${view?.revision ?? ""}:${workingCount}`;
  // biome-ignore lint/correctness/useExhaustiveDependencies: usageKey is the trigger
  useEffect(() => {
    let current = true;
    const read = () =>
      readRunUsage(repo, slug)
        .then((rows) => {
          if (!current) return;
          setUsage(rows);
          setUsageRead(true);
          const total = rows.reduce((used, row) => used + tokensOf(row), 0);
          // Ten minutes of ten-second readings.
          runSamples.set(samplesKey, [...(runSamples.get(samplesKey) ?? []), [Date.now(), total] as Sample].slice(-60));
          redraw((count) => count + 1);
        })
        .catch(() => {});
    read();
    const timer = workingCount ? setInterval(read, 10_000) : undefined;
    return () => {
      current = false;
      clearInterval(timer);
    };
  }, [repo, slug, usageKey]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another task's totals must not show while this one's load
  useEffect(() => {
    setUsage([]);
    setUsageRead(false);
  }, [repo, slug]);
  // ponytail: ticks each second once there are readings, so the rate slides down between them; stop ticking a minute
  // after the last reading if the panel's re-render ever shows up in a profile.
  const rate = ratePerMinute(samples, useNow(samples.length > 1));
  const waitingIds = new Set(executions.filter(isWaiting).map((execution) => execution.owner_session_id));
  // ponytail: a session's span runs from its start to its last turn's end, so a wait in the middle of one session
  // still counts; per-turn times would need the session history.
  const spans = sessions.map((session): Span => {
    const start = session.started_at ?? session.created;
    const observation = observations[session.id];
    const working = observation?.lifecycle.state === "live" && isTurnActive({ observation }) && !waitingIds.has(session.id);
    return [start, working ? null : (session.ended_at ?? session.status_changed_at ?? session.activity_at ?? start)];
  });
  const used = usage.reduce((total, row) => total + tokensOf(row), 0);
  const failed = executions.filter((execution) => execution.lifecycle === "failed" || execution.lifecycle === "launch_failed").length;
  const usageBySession = new Map(usage.map((row) => [row.sessionId, row]));
  const stepTokens = (key: string) =>
    executions
      .filter((execution) => execution.candidate.step_key === key)
      .flatMap((execution) => [execution.owner_session_id, ...(execution.previous_session_ids ?? [])])
      .reduce((total, id) => total + (usageBySession.has(id) ? tokensOf(usageBySession.get(id) as SessionUsage) : 0), 0);
  return (
    <div className="task-run-pane">
      {unavailable && <p className="task-run-note">{unavailable}</p>}
      <div className={`task-run-status ${state.tone}`}>
        <span className="task-run-dot" aria-hidden="true" />
        <span className="task-run-state">{state.text}</span>
        <span className="task-run-meta">
          {[
            [executions.filter((execution) => isStopped(execution, observations)).length, "stopped"],
            [executions.filter(isWaiting).length, "waiting"],
          ]
            .filter(([count]) => count)
            .map(([count, label]) => `${count} ${label}`)
            .join(" · ")}
        </span>
        {failed > 0 && <span className="task-run-failed">{failed} failed</span>}
      </div>
      {view && (
        <>
          <Cluster rows={usage} samples={samples} rate={rate} working={workingCount} cap={view.state.max_live_sessions} spans={spans} />
          <CheckIn repo={repo} slug={slug} view={view} used={used} usedKnown={usageRead} rate={rate} unavailable={unavailable} />
        </>
      )}
      <div className="task-run-actions">
        <WaitAtNextStepButton repo={repo} slug={slug} view={view} unavailable={unavailable} />
        <StopResumeButtons repo={repo} slug={slug} view={view} observations={observations} unavailable={unavailable} />
      </div>
      {steps.length > 0 && (
        <section aria-label="Steps">
          <h4 className="task-run-heading">Steps</h4>
          {steps.map((step) => {
            const passes = executions.filter((execution) => execution.candidate.step_key === step.key).length;
            const working = executions.some((execution) => execution.candidate.step_key === step.key && isWorking(execution, observations));
            const gated = stepHasDestination(steps, step);
            const display = modelDisplay(step, task?.step_models?.[step.key]);
            return (
              <div key={step.key} className={`task-run-step${working ? " working" : ""}`}>
                <div className="task-run-step-title">
                  <span className={working ? "task-run-working" : undefined}>{step.title}</span>
                  {passes > 0 && (
                    <span className="task-run-meta">
                      ×{passes}
                      {stepTokens(step.key) > 0 && ` · ${compact.format(stepTokens(step.key))}`}
                    </span>
                  )}
                  {/* The line is the step's run, drawn as in the rollout; what sits at its end is what happens when the step ends. */}
                  {/* ponytail: empty, working or full; the rollout's artifact fraction (TaskRollout `progress`) if this needs to be exact. */}
                  <span className={`rollout-rule${working ? " working" : ""}`} aria-hidden="true">
                    <span className="rollout-rule-fill" style={{ width: working ? "8%" : passes > 0 ? "100%" : 0 }} />
                  </span>
                  {gated ? (
                    <StepContinuationToggle
                      repo={repo}
                      slug={slug}
                      stepKey={step.key}
                      automatic={view?.state.enabled_steps.includes(step.key) ?? false}
                      all={all}
                      revision={view?.revision ?? 0n}
                      ariaLabel={`${step.title} continuation`}
                      unavailable={unavailable}
                      single
                    />
                  ) : (
                    <span className="step-end final" role="img" aria-label="Last step: the run ends here" title="Last step: the run ends here and stays open for your review">
                      <Flag size={16} aria-hidden="true" />
                    </span>
                  )}
                </div>
                <div className="task-run-model">
                  {unavailable ? (
                    <span className="task-run-meta">{display.value || "Inherits"}</span>
                  ) : (
                    <ModelInput
                      harness="vinculum"
                      repoPath={repo}
                      prefillRemembered={false}
                      placeholder="Inherits"
                      ariaLabel={`${step.title} model`}
                      value={display.value}
                      onChange={(value) => void changeModel(step, value)}
                      onOpenPicker={() => setPicking(step)}
                    />
                  )}
                </div>
              </div>
            );
          })}
          {all && !unavailable && <p className="task-run-note">{AUTO_APPROVE_ALL_WAIT_TITLE}</p>}
        </section>
      )}
      {view && (
        <section aria-label="Limits">
          <h4 className="task-run-heading">Limits</h4>
          <LiveCap repo={repo} slug={slug} value={view.state.max_live_sessions} unavailable={unavailable} />
        </section>
      )}
      {picking && (
        <ProviderSetupDialog
          mode="manual"
          initialTab="models"
          unsignedOpensAccounts
          repo={repo}
          onPick={(next) => void changeModel(picking, next)}
          onClose={() => setPicking(null)}
        />
      )}
    </div>
  );
}
