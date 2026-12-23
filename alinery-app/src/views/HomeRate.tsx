import { ChevronDown, ChevronUp } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { HomeRun } from "../homeModel";
import { addReading, ratePerMinute, readingsOf, tokensOf, WATCH_GAP_MS } from "../runRate";
import { isVinculumHarness, taskKey } from "../shared";
import { readRunUsage } from "../sync/tasks";
import type { SessionListItem } from "../types";
import { compact, spanOf, worked } from "./TaskRunPanel";

const EVERY_MS = 10_000;
/** Usage is recorded once a reply is complete, and replies can be minutes apart: over one minute the rate reads 0 half the time and then jumps. */
const WINDOW_MS = 5 * 60_000;
/** Long enough for a rate that is higher than the task's own average to be believed. */
const SOON_MS = 2 * 60_000;
/** Longer than a long reply usually takes. A long command looks the same, so this says what was used and never "stuck". */
const NOTHING_MS = 12 * 60_000;
const OPEN_KEY = "alinery.homeTokenRateOpen";

/** Reads what each working task has used, every ten seconds while the window can be seen. Returns the tasks whose last read failed. */
function useReadings(working: HomeRun[]) {
  const failed = useRef(new Set<string>());
  const [, redraw] = useState(0);
  // In one order, so that rows changing places does not start it all over.
  const wanted = JSON.stringify(working.map(({ task }) => [taskKey(task), task.repo_path, task.slug]).sort());
  useEffect(() => {
    const tasks: [string, string, string][] = JSON.parse(wanted);
    if (!tasks.length) return;
    let current = true;
    const waiting = new Set<string>();
    const read = () => {
      if (document.visibilityState === "hidden") return;
      for (const [key, repo, slug] of tasks) {
        // A project far away can take longer than ten seconds to answer.
        if (waiting.has(key)) continue;
        waiting.add(key);
        readRunUsage(repo, slug)
          .then(
            (rows) => {
              addReading(repo, slug, rows);
              failed.current.delete(key);
            },
            () => failed.current.add(key),
          )
          .finally(() => {
            waiting.delete(key);
            if (current) redraw((n) => n + 1);
          });
      }
    };
    read();
    const timer = setInterval(read, EVERY_MS);
    document.addEventListener("visibilitychange", read);
    return () => {
      current = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", read);
    };
  }, [wanted]);
  return failed.current;
}

/** What one working task uses a minute. */
function measure({ task, working }: HomeRun, items: readonly SessionListItem[], failed: boolean, now: number) {
  const owners = new Set(working.map((execution) => execution.owner_session_id));
  const sessions = items.filter((item) => item.task_slug === task.slug && item.repo_path === task.repo_path);
  const readings = readingsOf(task.repo_path, task.slug);
  const rows = [...(readings?.sessions.values() ?? [])];
  const used = rows.reduce((sum, row) => sum + tokensOf(row), 0);
  const last = readings?.samples[readings.samples.length - 1]?.[0] ?? 0;
  const watched = readings && now - last <= WATCH_GAP_MS ? now - readings.from : 0;
  const recent = readings ? ratePerMinute(readings.samples, now, Math.min(watched, WINDOW_MS)) : 0;
  // Its own average until it has been watched for the whole window, so opening the app or answering a question never leaves it
  // out. That one counts a wait in the middle of a session as work, so a higher rate seen since then is the better guess.
  const minutes = Math.max(
    1,
    worked(
      sessions.map((session) => spanOf(session, owners.has(session.id))),
      now / 1000,
    ) / 60,
  );
  const unread = [...owners].filter((id) => !readings?.read.has(id));
  // They run in a terminal, which reports no usage.
  const terminal = unread.length > 0 && unread.every((id) => sessions.some((session) => session.id === id && !isVinculumHarness(session.harness)));
  // What an earlier step used says nothing about a terminal, and an old total says nothing once every read fails.
  const nothing = (terminal && unread.length === owners.size) || (failed && !watched);
  // Until its sessions are listed nobody knows how long it has worked, and all it ever used would read as one minute's.
  const rate = nothing || !sessions.length ? 0 : watched >= WINDOW_MS ? recent : Math.max(used / minutes, watched >= SOON_MS ? recent : 0);
  const known = !failed && sessions.length > 0 && !unread.length;
  const still = known && readings ? last - readings.still : 0;
  return {
    rate,
    known,
    /** Waiting will not help. */
    never: failed || terminal,
    hour: used ? (rate * 60 * rows.reduce((sum, row) => sum + row.cost, 0)) / used : 0,
    unpriced: rows.some((row) => row.unpriced > 0),
    /** Minutes since it last used anything, once that is long enough to say. */
    none: still >= NOTHING_MS ? Math.floor(still / 60_000) : 0,
  };
}

const arc = (from: number, to: number) => {
  const point = (at: number) => `${(60 - 50 * Math.cos(Math.PI * at)).toFixed(2)} ${(58 - 50 * Math.sin(Math.PI * at)).toFixed(2)}`;
  return `M ${point(from)} A 50 50 0 0 1 ${point(to)}`;
};
/** Two figures: the rate swings too much to carry more. */
const about = (rate: number) => compact.format(Number(rate.toPrecision(2)));

/**
 * How much of what the person started is at work, as a dial at the foot of Home's list: one equal part for each task that
 * runs or waits for them, filled while it works. A single line until they open it.
 */
export function HomeRate({
  needsYou,
  running,
  items,
  current,
  onPick,
}: {
  needsYou: HomeRun[];
  running: HomeRun[];
  items: readonly SessionListItem[];
  /** The task whose work is on the right. */
  current?: string;
  onPick: (key: string) => void;
}) {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(OPEN_KEY) === "1";
    } catch {
      return false;
    }
  });
  const toggle = () => {
    setOpen(!open);
    try {
      localStorage.setItem(OPEN_KEY, open ? "0" : "1");
    } catch {
      // It still opens for this visit.
    }
  };
  const failed = useReadings([...running, ...needsYou].filter((run) => run.working.length));
  const now = Date.now();
  const parts = [...running, ...needsYou].map((run) => {
    const key = taskKey(run.task);
    const use = run.working.length ? measure(run, items, failed.has(key), now) : undefined;
    return {
      key,
      name: run.task.name,
      use,
      on: !!use && !use.none,
      says: use ? (use.none ? `used nothing for ${use.none} min` : "working") : run.asks.length ? "waits for you" : "between steps",
    };
  });
  parts.sort((a, b) => Number(b.on) - Number(a.on));
  const uses = parts.flatMap(({ use }) => use ?? []);
  const unknown = uses.filter((use) => !use.known);
  const rate = uses.reduce((sum, use) => sum + use.rate, 0);
  const hour = uses.reduce((sum, use) => sum + use.hour, 0);
  const says = !uses.length
    ? running.length
      ? "Between steps"
      : "Nothing is running"
    : !rate && unknown.length
      ? unknown.every((use) => use.never)
        ? "Usage cannot be read"
        : "Reading usage…"
      : "";
  // The list shows a quiet one under Running, so the sentence counts it as working too. Its part of the dial stays empty.
  const on = uses.length;
  const none = uses.filter((use) => use.none);
  const never = unknown.filter((use) => use.never).length;
  const counts = [
    parts.length &&
      (on === parts.length
        ? on === 1
          ? "Your one task is working."
          : `All ${on} tasks are working.`
        : `${on || "None"} of ${parts.length} ${parts.length === 1 ? "task" : "tasks"} ${on > 1 ? "are" : "is"} working.`),
    needsYou.length && `${needsYou.length} ${needsYou.length === 1 ? "waits" : "wait"} for you.`,
    none.length && (none.length === 1 ? `1 has used nothing for ${none[0].none} min.` : `${none.length} have used nothing for over 12 min.`),
    !says && never && `${never} cannot be read.`,
  ].filter(Boolean);
  const gap = parts.length > 1 ? Math.min(open ? 0.012 : 0.03, 0.2 / parts.length) : 0;
  const Icon = open ? ChevronDown : ChevronUp;
  return (
    <section className={`home-rate${open ? " open" : ""}`} aria-label="Token rate">
      <svg viewBox="0 0 120 62" aria-hidden="true">
        {!parts.length && <path d={arc(0, 1)} />}
        {parts.map((part, i) => (
          // biome-ignore lint/a11y/noStaticElementInteractions: a shortcut to the row of the same name in the list
          // biome-ignore lint/a11y/useKeyWithClickEvents: the row does it from the keyboard
          <path
            key={part.key}
            d={arc(i / parts.length + gap, (i + 1) / parts.length - gap)}
            className={`${part.on ? "on" : ""}${part.key === current ? " current" : ""}`}
            onClick={open ? () => onPick(part.key) : undefined}
          >
            <title>{`${part.name}: ${part.says}`}</title>
          </path>
        ))}
      </svg>
      <p
        className="home-rate-now"
        title={says ? undefined : "An average, for tasks only. It counts text sent again from cache, and leaves out chats, terminal sessions and replies still being written."}
      >
        {says || (
          <>
            {unknown.length > 0 && "At least "}
            <b>{about(rate)}</b> tokens a minute
            {open && hour >= 1 && `, ${unknown.length || uses.some((use) => use.unpriced) ? "at least" : "about"} $${Math.round(hour)} an hour`}
          </>
        )}
      </p>
      <button
        type="button"
        className="iconbtn"
        aria-expanded={open}
        aria-label={open ? "Minimize token rate" : "Expand token rate"}
        title={open ? "Minimize" : "Expand"}
        onClick={toggle}
      >
        <Icon size={16} strokeWidth={1.5} aria-hidden="true" />
      </button>
      {open && counts.length > 0 && <p className="home-rate-counts">{counts.join(" ")}</p>}
    </section>
  );
}
