import { expect, test } from "vitest";
import { askedOption, formatAnswers } from "./questionAnswers";

const q = (question: string) => ({ question, options: [] });

test("one question is answered as an explicit pair, never a bare answer", () => {
  expect(formatAnswers([q("Which provider?")], [" GitHub "])).toBe("Q: Which provider?\nA: GitHub");
});

test("several questions go back paired, and a blank one says so", () => {
  expect(formatAnswers([q("Which provider?"), q("Keep read access?"), q("Anything else?")], ["GitHub", undefined, "  "])).toBe(
    "Q: Which provider?\nA: GitHub\n\nQ: Keep read access?\nA: (no answer)\n\nQ: Anything else?\nA: (no answer)",
  );
});

test("a recommendation written into the label becomes the flag", () => {
  expect(askedOption({ label: "Seed JS (Recommended)", description: "d", recommended: false })).toEqual({ label: "Seed JS", description: "d", recommended: true });
  expect(askedOption({ label: "Live fetch", description: "", recommended: true })).toEqual({ label: "Live fetch", description: "", recommended: true });
  expect(askedOption({ label: "Both", description: "", recommended: false }).recommended).toBe(false);
});
