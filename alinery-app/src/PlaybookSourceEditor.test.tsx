import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PlaybookSourceEditor } from "./PlaybookSourceEditor";

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("changes source without rewriting untouched mixed line endings or literal prompt text", () => {
  const onChange = vi.fn();
  const source = '+++\r\nkey = "review"\r\n+++\n\n<!-- alinery:step inspect -->\r\nUse \\{{TASK_NAME}} exactly.\r\n';
  render(<PlaybookSourceEditor value={source} onChange={onChange} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Playbook source" }), { target: { value: source.replace(/\r\n/g, "\n").replace("exactly.", "unchanged.\nNew line.") } });
  expect(onChange).toHaveBeenLastCalledWith(source.replace("exactly.", "unchanged.\r\nNew line."));
});

it("keeps duplicate blank lines and trailing newline when deleting across CRLF lines", () => {
  const onChange = vi.fn();
  render(<PlaybookSourceEditor value={"first\r\n\r\nremove\r\nlast\r\n"} onChange={onChange} />);
  fireEvent.change(screen.getByRole("textbox", { name: "Playbook source" }), { target: { value: "first\n\nlast\n" } });
  expect(onChange).toHaveBeenLastCalledWith("first\r\n\r\nlast\r\n");
});

// jsdom lays nothing out, so this holds the stylesheet to the rule that keeps the
// highlighted layer on the textarea in WebKit, which snaps a fractional line box down:
// the line height is whole pixels, and no line is given a second, em-based height.
it("sizes both layers from one whole-pixel line height", () => {
  const css = readFileSync("src/PlaybookSourceEditor.css", "utf8");
  expect(css).toMatch(/line-height: round\(1\.6em, 1px\);/);
  expect(css).not.toMatch(/min-height:[^;]*em/);
});
