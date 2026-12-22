import type { SessionUsage } from "./sync/tasks";

/** Everything sent plus everything received. A call sends the whole conversation again; the part the provider served from its cache still counts as sent. */
export const tokensOf = (usage: SessionUsage) => usage.input + usage.cacheWrite + usage.cacheRead + usage.output;

/** A reading of the run's token total: when, in ms, and how many. */
export type Sample = [at: number, total: number];
/** The total at a moment, on the straight line joining the readings around it. After the last one it is the last one's. */
function totalAt(samples: Sample[], at: number): number {
  const after = samples.findIndex(([when]) => when >= at);
  if (after === 0) return samples[0][1];
  if (after < 0) return samples[samples.length - 1][1];
  const [t0, v0] = samples[after - 1];
  const [t1, v1] = samples[after];
  return v0 + ((v1 - v0) * (at - t0)) / (t1 - t0);
}

/**
 * Tokens a minute over the `windowMs` up to `now`: what the newest reading holds less the total at the start of it. As
 * `now` moves on with no new tokens, the window slides past them and the rate falls away smoothly to 0, rather than
 * dropping to 0 the moment no session is mid-turn. 0 until there are two readings.
 */
export function ratePerMinute(samples: Sample[], now = samples[samples.length - 1]?.[0] ?? 0, windowMs = 60_000): number {
  if (samples.length < 2) return 0;
  const start = Math.max(samples[0][0], now - windowMs);
  const span = now - start;
  return span > 0 ? Math.max(0, ((samples[samples.length - 1][1] - totalAt(samples, start)) / span) * 60_000) : 0;
}

/** Readings further apart than this were not one watch: nobody knows what happened between them. */
export const WATCH_GAP_MS = 60_000;
export type RunReadings = {
  samples: Sample[];
  /** The last reading of every session since it was watched. One that cannot be read for a moment keeps its own, so coming back adds nothing false. */
  sessions: Map<string, SessionUsage>;
  /** The sessions the last reply had. */
  read: Set<string>;
  /** Since when it has been read without a gap, and since when, within that, the total has not changed. */
  from: number;
  still: number;
};

/**
 * Each task's readings, kept while the app runs and shared by its Run tab and Home. A panel that kept its own started
 * every visit with one reading, so the rate read 0 until the next one ten seconds later and then jumped. With the
 * earlier readings still here, the first reading on coming back gives the rate at once: the tokens since the last visit
 * over the time away, or over the last minute when the visit was that recent.
 */
// ponytail: never pruned, sixty readings a task for the app's lifetime; store them in the daemon if the history
// should outlive the app or the map's size ever matters.
const readings = new Map<string, RunReadings>();
const keyOf = (repo: string, slug: string) => `${repo}\n${slug}`;
export const readingsOf = (repo: string, slug: string) => readings.get(keyOf(repo, slug));
/** For tests: readings from one test must not set the next one's rate. */
export const forgetRunReadings = () => readings.clear();

export function addReading(repo: string, slug: string, rows: SessionUsage[], at = Date.now()) {
  const was = readingsOf(repo, slug);
  const lastAt = was?.samples[was.samples.length - 1]?.[0];
  const watched = lastAt !== undefined && at - lastAt <= WATCH_GAP_MS;
  // One the first read after time away leaves out counts as new when it turns up. Else all it used meanwhile would be one burst.
  const sessions = new Map(watched ? was?.sessions : []);
  let first = 0;
  for (const row of rows) {
    // Found while watching, it may have been there all along, unreadable. Found after time away, it was used meanwhile.
    if (watched && !sessions.has(row.sessionId)) first += tokensOf(row);
    sessions.set(row.sessionId, row);
  }
  const total = [...sessions.values()].reduce((sum, row) => sum + tokensOf(row), 0);
  // What a session had used before it was first read here is not use since the last reading.
  const samples = (was?.samples ?? []).map(([when, before]): Sample => [when, before + first]);
  const last = samples[samples.length - 1];
  readings.set(keyOf(repo, slug), {
    // Ten minutes of ten-second readings.
    samples: [...samples, [at, total] as Sample].slice(-60),
    sessions,
    read: new Set(rows.map((row) => row.sessionId)),
    from: was && watched ? was.from : at,
    still: was && watched && !first && last[1] === total ? was.still : at,
  });
}
