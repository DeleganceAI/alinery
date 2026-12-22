import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { addFirstFilesForRepo, type FirstFiles, listFirstFilesForRepo } from "../sync/git";
import { AddFilesDialog } from "./AddFilesDialog";

vi.mock("../WindowChrome", () => ({ ResizeHandles: () => null, WindowControls: () => null, useWindowFullscreen: () => false }));
vi.mock("../sync/git", () => ({ addFirstFilesForRepo: vi.fn(), listFirstFilesForRepo: vi.fn() }));
beforeEach(() => void vi.mocked(addFirstFilesForRepo).mockResolvedValue(undefined));
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const found: FirstFiles = {
  rows: [
    { path: "src/", files: 1200, bytes: 2 * 1024 * 1024, reason: null, inside: ["app/main.ts", "docs/pins.txt"] },
    { path: "notes.md", files: 1, bytes: 512, reason: null, inside: [] },
    { path: "src/.env", files: 1, bytes: 20, reason: "private", inside: [] },
    { path: "movie.mov", files: 1, bytes: 80 * 1024 * 1024, reason: "large", inside: [] },
    { path: "other/", files: 1, bytes: 0, reason: "repository", inside: [] },
  ],
  packages: ["node_modules"],
  unlisted: false,
  unreadable: false,
};
const nothing: FirstFiles = { rows: [], packages: [], unlisted: false, unreadable: false };
const show = (next = found) => {
  const onDone = vi.fn();
  render(<AddFilesDialog repo="/code/atlas" found={next} onDone={onDone} />);
  return onDone;
};
const box = (name: RegExp) => screen.getByRole("checkbox", { name });
const button = (name: string | RegExp) => screen.getByRole("button", { name });

it("starts with what may be private or is very large left out, and says how much it will add", async () => {
  const onDone = show();
  expect(screen.getAllByRole("checkbox").map((b) => (b as HTMLInputElement).checked)).toEqual([false, false, false, true, true]);
  expect(box(/^src\/\.envMay hold passwords or keys, 20 B/)).toBeTruthy();
  expect(box(/^other/)).toHaveProperty("disabled", true);
  expect(screen.getByText(/node_modules/)).toBeTruthy();
  expect(document.activeElement).toBe(button("Not now"));
  fireEvent.click(box(/^notes/));
  fireEvent.click(box(/^movie/));
  await act(async () => fireEvent.click(button("Add 1,201 files (82 MB)")));
  expect(addFirstFilesForRepo).toHaveBeenCalledExactlyOnceWith("/code/atlas", ["src/", "movie.mov"]);
  expect(onDone).toHaveBeenCalledExactlyOnceWith(true);
});

it("adds nothing on Not now or Escape, and cannot add an empty choice", () => {
  const onDone = show();
  fireEvent.click(button("Not now"));
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  expect(onDone.mock.calls).toEqual([[false], [false]]);
  fireEvent.click(box(/^src$/));
  fireEvent.click(box(/^notes/));
  expect(button("Add files")).toHaveProperty("disabled", true);
  expect(addFirstFilesForRepo).not.toHaveBeenCalled();
});

it("stays open and unchanged while adding, and after a failure can be tried again", async () => {
  let fail: (e: Error) => void = () => {};
  vi.mocked(listFirstFilesForRepo).mockResolvedValue(found);
  vi.mocked(addFirstFilesForRepo).mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
  const onDone = show();
  fireEvent.click(button(/^Add/));
  expect(button("Adding 1,201 files…")).toHaveProperty("disabled", true);
  fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
  await act(async () => fail(new Error('error: open("notes.md"): Permission denied')));
  expect(screen.getByRole("alert").textContent).toContain("Permission denied");
  expect(onDone).not.toHaveBeenCalled();
  expect(document.activeElement).toBe(button(/^Add 1,201/));
  await act(async () => fireEvent.click(button(/^Add 1,201/)));
  expect(onDone).toHaveBeenCalledExactlyOnceWith(true);
});

it("opens a folder to the names adding it would commit", () => {
  show({ ...found, unreadable: true });
  const src = button("1,200 files, 2.0 MB in src");
  expect(screen.queryByText(/main\.ts/)).toBeNull();
  fireEvent.click(src);
  expect(src.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByLabelText("Files in src").textContent).toBe("app/main.ts\ndocs/pins.txt");
  expect(box(/^src$/)).toHaveProperty("checked", true);
  expect(screen.getByText(/names Alinery can't read/)).toBeTruthy();
});

it("is done when the files went in but the answer was lost, and only then", async () => {
  vi.mocked(addFirstFilesForRepo).mockRejectedValue(new Error("connection lost"));
  const onDone = show();
  for (const left of [found, { ...nothing, unlisted: true }]) {
    vi.mocked(listFirstFilesForRepo).mockResolvedValueOnce(left);
    await act(async () => fireEvent.click(button(/^Add 1,201/)));
    expect(screen.getByRole("alert").textContent).toContain("connection lost");
  }
  // Nothing left to list, and the daemon says these are not in: something else was committed.
  vi.mocked(listFirstFilesForRepo).mockResolvedValue(nothing);
  vi.mocked(addFirstFilesForRepo).mockRejectedValueOnce(new Error("connection lost")).mockRejectedValueOnce(new Error("already has files"));
  await act(async () => fireEvent.click(button(/^Add 1,201/)));
  expect(screen.getByRole("alert").textContent).toContain("already has files");
  expect(onDone).not.toHaveBeenCalled();
  vi.mocked(addFirstFilesForRepo).mockRejectedValueOnce(new Error("connection lost")).mockResolvedValueOnce(undefined);
  await act(async () => fireEvent.click(button(/^Add 1,201/)));
  expect(onDone).toHaveBeenCalledExactlyOnceWith(true);
});

it("only explains when there is too much to list", () => {
  const onDone = show({ ...nothing, unlisted: true });
  expect(screen.getByRole("dialog", { name: "Tasks can't see the files in atlas yet" }).textContent).toContain("could not list the files");
  expect(screen.queryByRole("button", { name: /Add/ })).toBeNull();
  fireEvent.click(button("Continue"));
  expect(onDone).toHaveBeenCalledWith(false);
});
