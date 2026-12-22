import { beforeEach, expect, it } from "vitest";
import { addReading, forgetRunReadings, ratePerMinute, readingsOf } from "./runRate";
import type { SessionUsage } from "./sync/tasks";

beforeEach(() => forgetRunReadings());

it("reads the token rate from the last minute, and lets it fall away smoothly once tokens stop", () => {
  expect(ratePerMinute([])).toBe(0);
  expect(ratePerMinute([[0, 5]])).toBe(0);
  const samples: [number, number][] = [
    [0, 0],
    [100_000, 1000],
    [130_000, 4000],
  ];
  // The minute from 70s: 1000 * 70/100 = 700 at its start, 4000 at its end.
  expect(ratePerMinute(samples)).toBe(3300);
  // No new tokens: the minute slides on and the rate shrinks with it, not to 0 at once.
  expect(ratePerMinute(samples, 160_000)).toBe(3000);
  expect(ratePerMinute(samples, 175_000)).toBe(1500);
  expect(ratePerMinute(samples, 190_000)).toBe(0);
  // Long after the last reading it stays 0. It used to jump back up to everything read so far.
  expect(ratePerMinute(samples, 200_000)).toBe(0);
  // Less than a minute of readings: the rate is over what there is.
  expect(
    ratePerMinute([
      [0, 0],
      [30_000, 3000],
    ]),
  ).toBe(6000);
});

const used = (sessionId: string, output: number): SessionUsage => ({ sessionId, input: 0, output, cacheRead: 0, cacheWrite: 0, cost: 0, unpriced: 0 });
const read = (at: number, ...rows: SessionUsage[]) => addReading("/r", "t", rows, at);
const totals = () => readingsOf("/r", "t")?.samples.map(([, total]) => total - (readingsOf("/r", "t")?.samples[0][1] ?? 0));

it("adds nothing for a session that cannot be read for a moment, working or finished", () => {
  read(0, used("works", 100), used("finished", 5000));
  read(10_000, used("works", 150));
  read(20_000, used("finished", 5000));
  read(30_000, used("works", 300), used("finished", 5000));
  expect(totals()).toEqual([0, 50, 50, 200]);
});

it("does not count what a session had used before it was first read", () => {
  read(0, used("works", 100));
  read(10_000, used("works", 100), used("late", 9000));
  read(20_000, used("works", 100), used("late", 9400));
  expect(totals()).toEqual([0, 0, 400]);
});

it("knows since when it has watched without a gap, and since when nothing was used", () => {
  read(0, used("a", 1));
  read(10_000, used("a", 2));
  read(20_000, used("a", 2));
  expect(readingsOf("/r", "t")).toMatchObject({ from: 0, still: 10_000 });
  // Nobody watched for an hour, so nobody can say that nothing was used all that time.
  read(3_620_000, used("a", 2));
  expect(readingsOf("/r", "t")).toMatchObject({ from: 3_620_000, still: 3_620_000 });
});

it("counts what a new session used while nobody watched, so the rate is there on coming back", () => {
  read(0, used("first", 100_000));
  read(600_000, used("first", 100_000), used("second", 3_000_000));
  expect(ratePerMinute(readingsOf("/r", "t")?.samples ?? [])).toBe(300_000);
});

it("does not say that nothing was used when a new session turns up with use of its own", () => {
  read(0, used("a", 1));
  read(10_000, used("a", 1), used("late", 9000));
  expect(readingsOf("/r", "t")).toMatchObject({ from: 0, still: 10_000 });
});
