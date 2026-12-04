import { describe, expect, it } from "vitest";
import { type ConfirmChoice, defaultFocusKey } from "./confirm-focus";

// Review finding 8: every destructive dialog focused its danger button, so Enter on a
// freshly-opened confirm accepted it. These assertions are the contract that Enter is
// never the destructive answer.
describe("defaultFocusKey", () => {
  // confirmDanger's shape: danger first (product convention), cancel second.
  const dangerChoices: ConfirmChoice[] = [
    { key: "confirm", label: "Delete everything", tone: "danger" },
    { key: "cancel", label: "Cancel", tone: "ghost" },
  ];

  it("focuses cancel on a destructive confirm, not the danger button", () => {
    expect(defaultFocusKey({ choices: dangerChoices, defaultKey: "cancel" })).toBe("cancel");
  });

  it("focuses cancel even when confirmDanger forgets to pass defaultKey", () => {
    expect(defaultFocusKey({ choices: dangerChoices })).toBe("cancel");
  });

  it("defaults to cancel for the default two-button dialog", () => {
    expect(defaultFocusKey({})).toBe("cancel");
  });

  // The quit dialog: leave-running is the documented default, "close all" kills sessions.
  it("focuses leave-running on the quit dialog, never close-all", () => {
    const quitChoices: ConfirmChoice[] = [
      { key: "leave", label: "Quit, leave sessions running" },
      { key: "stop", label: "Quit & close all repos", tone: "danger" },
      { key: "cancel", label: "Cancel", tone: "ghost" },
    ];
    expect(defaultFocusKey({ choices: quitChoices, defaultKey: "leave" })).toBe("leave");
  });

  // First-run telemetry consent: Enter must accept Don't share, never Share.
  it("focuses opt-out on the first-run telemetry dialog", () => {
    const telemetryChoices: ConfirmChoice[] = [
      { key: "keep", label: "Share anonymous usage" },
      { key: "opt-out", label: "Don't share", tone: "ghost" },
    ];
    expect(defaultFocusKey({ choices: telemetryChoices, defaultKey: "opt-out", cancelKey: "later" })).toBe("opt-out");
  });

  it("honours a custom cancelKey", () => {
    expect(
      defaultFocusKey({
        choices: [
          { key: "wipe", label: "Wipe", tone: "danger" },
          { key: "nope", label: "Back", tone: "ghost" },
        ],
        cancelKey: "nope",
      }),
    ).toBe("nope");
  });

  it("ignores a defaultKey that is not among the choices", () => {
    expect(defaultFocusKey({ choices: dangerChoices, defaultKey: "typo" })).toBe("cancel");
  });

  it("ignores destructive default and cancel keys while a safe choice exists", () => {
    expect(defaultFocusKey({ choices: dangerChoices, defaultKey: "confirm" })).toBe("cancel");
    expect(defaultFocusKey({ choices: dangerChoices, cancelKey: "confirm" })).toBe("cancel");
  });

  it("falls back to the last non-danger choice when there is no cancel", () => {
    expect(
      defaultFocusKey({
        choices: [
          { key: "purge", label: "Purge", tone: "danger" },
          { key: "later", label: "Later" },
        ],
      }),
    ).toBe("later");
  });

  // Degenerate: danger is the only button. Focus has nowhere safe to go, but the rule
  // above it must have been tried first — this is the documented last resort.
  it("only focuses a danger button when it is the sole choice", () => {
    expect(defaultFocusKey({ choices: [{ key: "boom", label: "Boom", tone: "danger" }] })).toBe("boom");
  });

  it("preserves the chosen keys when every choice is destructive or the list is empty", () => {
    const choices: ConfirmChoice[] = ["a", "b", "c"].map((key) => ({ key, label: key, tone: "danger" }));
    expect(defaultFocusKey({ choices, defaultKey: "a", cancelKey: "b" })).toBe("a");
    expect(defaultFocusKey({ choices, cancelKey: "b" })).toBe("b");
    expect(defaultFocusKey({ choices, cancelKey: "missing" })).toBe("c");
    expect(defaultFocusKey({ choices: [], cancelKey: "back" })).toBe("back");
  });

  it("always focuses a safe choice when one exists, including with custom default and cancel keys", () => {
    const keys = ["a", "b", "c"];
    for (const danger of [["a"], ["b"], ["c"], ["a", "b"], ["a", "c"], ["b", "c"]]) {
      const choices: ConfirmChoice[] = keys.map((key) => ({ key, label: key, tone: danger.includes(key) ? "danger" : "ghost" }));
      for (const defaultKey of [undefined, "missing", ...keys]) {
        for (const cancelKey of [undefined, "missing", ...keys]) {
          const focused = defaultFocusKey({ choices, defaultKey, cancelKey });
          expect(choices.find((choice) => choice.key === focused)?.tone).toBe("ghost");
        }
      }
    }
  });
});
