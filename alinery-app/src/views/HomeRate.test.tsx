import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HomeRun } from "../homeModel";
import { forgetRunReadings } from "../runRate";
import { taskKey } from "../shared";
import { readRunUsage, type SessionUsage } from "../sync/tasks";
import type { BoardTask, SessionListItem } from "../types";
import { executionRecord } from "./executionTestFixture";
import { HomeRate } from "./HomeRate";

vi.mock("../ipc", async () => (await import("../test/mockIpc")).mockIpc());
vi.mock("../sync/tasks", async (actual) => ({ ...(await actual<typeof import("../sync/tasks")>()), readRunUsage: vi.fn() }));

const MINUTE = 60_000;
const START = Date.UTC(2026, 11, 22, 9);
/** What each task's one session has used so far. One left out cannot be read. */
let used: Record<string, Partial<SessionUsage> | undefined> = {};
let items: SessionListItem[] = [];

const run = (slug: string, over: Partial<HomeRun> = {}): HomeRun => ({
  task: { slug, name: `Task ${slug}`, repo_path: "/r" } as BoardTask,
  asks: [],
  working: [executionRecord({ owner_session_id: `s-${slug}` })],
  ...over,
});
const waits = (slug: string) => run(slug, { asks: [{ reason: "review" }], working: [] });
/** A session that has worked for `minutes` when the test starts. */
const session = (slug: string, minutes: number, harness = "vinculum") =>
  ({ id: `s-${slug}`, task_slug: slug, repo_path: "/r", harness, created: START / 1000 - minutes * 60 }) as SessionListItem;
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const now = () => document.querySelector(".home-rate-now")?.textContent;
const counts = () => document.querySelector(".home-rate-counts")?.textContent;
const lit = () => [...document.querySelectorAll(".home-rate > svg path")].map((path) => path.classList.contains("on"));
async function show(running: HomeRun[], needsYou: HomeRun[] = [], onPick = vi.fn()) {
  const view = render(<HomeRate running={running} needsYou={needsYou} items={items} onPick={onPick} />);
  await pass(0);
  return view;
}
const expand = () => fireEvent.click(screen.getByRole("button", { name: "Expand token rate" }));

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  forgetRunReadings();
  used = {};
  items = [];
  const saved = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => saved.set(key, value) });
  vi.mocked(readRunUsage).mockReset();
  vi.mocked(readRunUsage).mockImplementation(async (_repo, slug) => {
    const row = used[slug];
    return row ? [{ sessionId: `s-${slug}`, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, unpriced: 0, ...row }] : [];
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("starts as one line and stays as the person left it", async () => {
  items = [session("a", 10)];
  used.a = { cacheRead: 1_000_000, cost: 2 };
  const view = await show([run("a")], [waits("b")]);
  expect(now()).toBe("100K tokens a minute");
  expect(counts()).toBeUndefined();
  expand();
  expect(now()).toBe("100K tokens a minute, about $12 an hour");
  expect(counts()).toBe("1 of 2 tasks is working. 1 waits for you.");
  view.unmount();
  await show([run("a")]);
  expect(counts()).toBe("Your one task is working.");
  fireEvent.click(screen.getByRole("button", { name: "Minimize token rate" }));
  expect(counts()).toBeUndefined();
});

it("uses a task's own average until it has watched five minutes, then those five minutes", async () => {
  items = [session("a", 10)];
  used.a = { output: 1_000_000 };
  await show([run("a")]);
  await pass(4 * MINUTE);
  // 1M over the 14 minutes it has worked. The four watched minutes alone would read 0.
  expect(now()).toBe("71K tokens a minute");
  used.a = { output: 1_500_000 };
  await pass(MINUTE);
  expect(now()).toBe("100K tokens a minute");
});

it("adds up tasks, and says at least when one of them cannot be read", async () => {
  items = [session("a", 10), session("b", 10), session("t", 10, "claude")];
  used.a = { output: 1_000_000 };
  used.b = { output: 500_000 };
  await show([run("a"), run("b"), run("t")]);
  expect(now()).toBe("At least 150K tokens a minute");
  expand();
  expect(counts()).toBe("All 3 tasks are working. 1 cannot be read.");
});

it("never calls unread usage zero", async () => {
  items = [session("a", 10)];
  await show([run("a")]);
  expect(now()).toBe("Reading usage…");
  cleanup();
  items = [session("a", 10, "claude")];
  await show([run("a")]);
  expect(now()).toBe("Usage cannot be read");
  cleanup();
  items = [session("a", 10)];
  vi.mocked(readRunUsage).mockRejectedValue(new Error("offline"));
  await show([run("a")]);
  expect(now()).toBe("Usage cannot be read");
});

it("says when a task has used nothing for twelve minutes, but not when it cannot tell", async () => {
  items = [session("a", 10), session("b", 10), session("t", 10, "claude")];
  used.a = { output: 1_000_000 };
  used.b = { output: 1_000_000 };
  await show([run("a"), run("b"), run("t")]);
  expand();
  for (let i = 0; i < 12; i++) {
    used.b = { output: 1_000_000 + i * 100_000 };
    await pass(MINUTE);
  }
  // The list has it under Running, so the words do not say otherwise. Only its part of the dial is empty.
  expect(counts()).toBe("All 3 tasks are working. 1 has used nothing for 12 min. 1 cannot be read.");
  expect(lit()).toEqual([true, true, false]);
});

it("reads nothing while nothing works or the window is hidden, and at once when it is seen again", async () => {
  await show([run("a", { working: [] })], [waits("b")]);
  expect(now()).toBe("Between steps");
  await pass(MINUTE);
  expect(readRunUsage).not.toHaveBeenCalled();
  cleanup();
  await show([]);
  expect(now()).toBe("Nothing is running");
  cleanup();

  const visible = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const view = await show([run("a")]);
  await pass(MINUTE);
  expect(readRunUsage).not.toHaveBeenCalled();
  visible.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(readRunUsage).toHaveBeenCalledTimes(1);
  await pass(10_000);
  expect(readRunUsage).toHaveBeenCalledTimes(2);
  view.unmount();
  await pass(MINUTE);
  expect(readRunUsage).toHaveBeenCalledTimes(2);
  visible.mockRestore();
});

it("does not ask again while a slow project has not answered", async () => {
  vi.mocked(readRunUsage).mockReturnValue(new Promise(() => {}));
  await show([run("a")]);
  await pass(MINUTE);
  expect(readRunUsage).toHaveBeenCalledTimes(1);
});

it("picks a task from its part of the open dial", async () => {
  const onPick = vi.fn();
  items = [session("a", 10)];
  used.a = { output: 1 };
  await show([run("a")], [waits("b")], onPick);
  const part = () => screen.getByText("Task b: waits for you").closest("path") as Element;
  fireEvent.click(part());
  expect(onPick).not.toHaveBeenCalled();
  expand();
  fireEvent.click(part());
  expect(onPick).toHaveBeenCalledWith(taskKey(waits("b").task));
});

it("waits for a task's sessions before it says a rate, so all it ever used never reads as one minute's", async () => {
  used.a = { output: 40_000_000 };
  const view = await show([run("a")]);
  expect(now()).toBe("Reading usage…");
  items = [session("a", 240)];
  view.rerender(<HomeRate running={[run("a")]} needsYou={[]} items={items} onPick={vi.fn()} />);
  expect(now()).toBe("170K tokens a minute");
});

it("does not say 0 on coming back while the first read is still out", async () => {
  items = [session("a", 10)];
  used.a = { output: 1_000_000 };
  const view = await show([run("a")]);
  for (let i = 1; i <= 6; i++) {
    used.a = { output: 1_000_000 + i * 100_000 };
    await pass(MINUTE);
  }
  expect(now()).toBe("100K tokens a minute");
  view.unmount();
  await pass(10 * MINUTE);
  vi.mocked(readRunUsage).mockReturnValue(new Promise(() => {}));
  await show([run("a")]);
  // 1.6M over the 26 minutes since it started.
  expect(now()).toBe("62K tokens a minute");
});

it("does not hold a night of waiting against a task that has just been answered", async () => {
  items = [session("a", 600)];
  used.a = { output: 1_000_000 };
  await show([run("a")]);
  expect(now()).toBe("1.7K tokens a minute");
  for (let i = 1; i <= 12; i++) {
    used.a = { output: 1_000_000 + i * 80_000 };
    await pass(10_000);
  }
  expect(now()).toBe("480K tokens a minute");
});

it("says at least while a working session is missing from the reply, whatever it had before", async () => {
  items = [session("a", 10), session("b", 10)];
  used.a = { output: 1_000_000 };
  used.b = { output: 1_000_000 };
  await show([run("a"), run("b")]);
  expect(now()).toBe("200K tokens a minute");
  used.b = undefined;
  await pass(10_000);
  expect(now()).toMatch(/^At least /);
});

it("takes nothing from a finished step for one that runs in a terminal", async () => {
  items = [{ ...session("a", 30), id: "s-before", ended_at: START / 1000 - 600 }, session("a", 10, "claude")];
  vi.mocked(readRunUsage).mockResolvedValue([{ sessionId: "s-before", input: 0, output: 1_000_000, cacheRead: 0, cacheWrite: 0, cost: 0, unpriced: 0 }]);
  await show([run("a")]);
  expect(now()).toBe("Usage cannot be read");
});

it("does not read again because rows changed places", async () => {
  const view = await show([run("a"), run("b")]);
  expect(readRunUsage).toHaveBeenCalledTimes(2);
  view.rerender(<HomeRate running={[run("b"), run("a")]} needsYou={[]} items={items} onPick={vi.fn()} />);
  await pass(0);
  expect(readRunUsage).toHaveBeenCalledTimes(2);
});

it("does not call it a burst when the first read after time away leaves a session out", async () => {
  items = [session("a", 10)];
  used.a = { output: 1_000_000 };
  const view = await show([run("a")]);
  view.unmount();
  await pass(30 * MINUTE);
  used.a = undefined;
  await show([run("a")]);
  used.a = { output: 4_000_000 };
  await pass(10_000);
  for (let i = 1; i <= 12; i++) {
    used.a = { output: 4_000_000 + i * 16_000 };
    await pass(10_000);
  }
  // 4.2M over 42 minutes. The 3M it used meanwhile is not two minutes' use.
  expect(now()).toBe("99K tokens a minute");
});

it("stops giving a number once every read fails", async () => {
  items = [session("a", 10)];
  used.a = { output: 1_000_000 };
  await show([run("a")]);
  vi.mocked(readRunUsage).mockRejectedValue(new Error("no answer"));
  await pass(10_000);
  expect(now()).toMatch(/^At least /);
  await pass(2 * MINUTE);
  expect(now()).toBe("Usage cannot be read");
});

it("says that a terminal step beside a quiet one cannot be read, and does not wait for it", async () => {
  items = [session("a", 10), { ...session("a", 10, "claude"), id: "s-terminal" }];
  used.a = { output: 0 };
  const both = run("a", { working: [executionRecord({ owner_session_id: "s-a" }), executionRecord({ owner_session_id: "s-terminal" })] });
  await show([both]);
  expect(now()).toBe("Usage cannot be read");
  used.a = { output: 960_000 };
  await pass(10_000);
  expand();
  expect(now()).toMatch(/^At least /);
  expect(counts()).toBe("Your one task is working. 1 cannot be read.");
});
