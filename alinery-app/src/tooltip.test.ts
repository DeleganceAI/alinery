import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { installTooltips } from "./tooltip";

let uninstall: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = `<button id="b" title="Copy path"><svg></svg></button><p id="p">text</p>`;
  uninstall = installTooltips();
});
afterEach(() => {
  uninstall();
  vi.useRealTimers();
});

const over = (id: string) => document.getElementById(id)?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));

test("a title shows as the app tooltip, never the native one, and comes back on leaving", async () => {
  const button = document.getElementById("b") as HTMLElement;
  const tip = document.querySelector(".app-tip") as HTMLElement;

  over("b");
  expect(button.hasAttribute("title")).toBe(false);
  expect(button.getAttribute("aria-label")).toBe("Copy path");
  expect(tip.hidden).toBe(true);
  vi.advanceTimersByTime(400);
  expect(tip.hidden).toBe(false);
  expect(tip.textContent).toBe("Copy path");

  // The prop changes while the pointer rests on it.
  button.setAttribute("title", "Copied");
  await Promise.resolve();
  expect(button.hasAttribute("title")).toBe(false);
  expect(tip.textContent).toBe("Copied");

  over("p");
  expect(tip.hidden).toBe(true);
  expect(button.getAttribute("title")).toBe("Copied");
  expect(button.hasAttribute("aria-label")).toBe(false);
});
