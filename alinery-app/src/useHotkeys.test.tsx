import { act, cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfirmHost, confirmDanger } from "./confirm";
import { TaskRunGraph } from "./TaskRunGraph";
import type * as IpcFixtures from "./test/mockIpc";
import type { SessionDisplayMeta } from "./types";
import { type Handlers, useHotkeys } from "./useHotkeys";

vi.mock("./ipc", async () => {
  const { mockIpc } = await vi.importActual<typeof IpcFixtures>("./test/mockIpc");
  return mockIpc();
});

afterEach(cleanup);

function Probe({ handlers, controls = false, isMac }: { handlers: Handlers; controls?: boolean; isMac?: boolean }) {
  useHotkeys(handlers, isMac);
  return controls ? (
    <>
      <input aria-label="input" />
      <textarea aria-label="textarea" />
      <div role="textbox" aria-label="editable" contentEditable />
    </>
  ) : null;
}

const handlers = (overrides: Partial<Handlers> = {}): Handlers => ({
  overlayOpen: false,
  isFullscreen: false,
  board: "list",
  gridCount: 1,
  toggleSearch: vi.fn(),
  openCreate: vi.fn(),
  goList: vi.fn(),
  goGrid: vi.fn(),
  goHome: vi.fn(),
  goChat: vi.fn(),
  goNotifications: vi.fn(),
  goSettings: vi.fn(),
  archiveSelected: vi.fn(),
  duplicateSelected: vi.fn(),
  openSelected: vi.fn(),
  toggleGlow: vi.fn(),
  sync: vi.fn(),
  back: vi.fn(),
  moveRow: vi.fn(),
  moveCol: vi.fn(),
  toggleTerminalDrawer: vi.fn(),
  killTerminalDrawer: vi.fn(),
  toggleQuickChat: vi.fn(),
  focusQuickChat: vi.fn(() => false),
  ...overrides,
});

function commandCallbacks(value: Handlers) {
  return [
    value.toggleSearch,
    value.openCreate,
    value.goList,
    value.goHome,
    value.goChat,
    value.goGrid,
    value.goNotifications,
    value.goSettings,
    value.archiveSelected,
    value.openSelected,
    value.toggleGlow,
    value.sync,
    value.back,
    value.moveRow,
    value.moveCol,
    value.toggleTerminalDrawer,
    value.killTerminalDrawer,
    value.toggleQuickChat,
    value.focusQuickChat,
  ];
}

describe("useHotkeys", () => {
  it("leaves Enter on native controls to the focused control while keeping board shortcuts", () => {
    const active = handlers();
    render(
      <>
        <Probe handlers={active} />
        <button type="button">
          <span>Sort by Name</span>
        </button>
        <a href="#task">Task link</a>
        <select aria-label="Sort order">
          <option>Name</option>
        </select>
        <details>
          <summary>Filters</summary>
        </details>
      </>,
    );
    for (const target of [
      screen.getByRole("button", { name: "Sort by Name" }),
      screen.getByText("Sort by Name"),
      screen.getByRole("link"),
      screen.getByRole("combobox"),
      screen.getByText("Filters"),
    ]) {
      target.focus();
      const event = createEvent.keyDown(target, { key: "Enter", cancelable: true });
      fireEvent(target, event);
      expect(event.defaultPrevented).toBe(false);
      expect(active.openSelected).not.toHaveBeenCalled();
    }

    fireEvent.keyDown(document.body, { key: "Enter" });
    expect(active.openSelected).toHaveBeenCalledOnce();
    const sort = screen.getByRole("button", { name: "Sort by Name" });
    fireEvent.keyDown(sort, { key: "Enter", metaKey: true });
    expect(active.openSelected).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(sort, { key: "Escape" });
    expect(active.back).toHaveBeenCalledOnce();
  });

  it("takes Ctrl as the command key where there is no ⌘", () => {
    // jsdom reports a Linux user agent, so this is the Windows/Linux branch of the modifier.
    const active = handlers();
    render(<Probe handlers={active} />);
    fireEvent.keyDown(document.body, { key: "n", ctrlKey: true });
    expect(active.openCreate).toHaveBeenCalledOnce();
    fireEvent.keyDown(document.body, { key: "e", ctrlKey: true });
    expect(active.archiveSelected).toHaveBeenCalledOnce();
    fireEvent.keyDown(document.body, { key: "1", ctrlKey: true });
    expect(active.goHome).toHaveBeenCalledOnce();
    fireEvent.keyDown(document.body, { key: "2", ctrlKey: true });
    expect(active.goChat).toHaveBeenCalledOnce();
  });

  it("leaves the run graph open when Escape returns keyboard pan focus", () => {
    const active = handlers({ board: null });
    const worker: SessionDisplayMeta = {
      id: "worker",
      name: "worker",
      worktree: "/work",
      created: 1,
      archived: false,
      phase: "worker",
      harness: "vinculum",
      model: "",
      playbook: "retained",
      generic: false,
      harness_resume_token: "",
    };
    render(
      <>
        <Probe handlers={active} />
        <TaskRunGraph sessions={[worker]} state={null} onOpenSession={vi.fn()} onOpenArtifact={vi.fn()} />
      </>,
    );
    const pan = screen.getByRole("button", { name: "Pan run graph" });
    const canvas = screen.getByRole("region", { name: "Run graph canvas" });
    fireEvent.click(pan);
    expect(document.activeElement).toBe(canvas);
    fireEvent.keyDown(canvas, { key: "ArrowRight" });
    fireEvent.keyDown(canvas, { key: "Escape" });
    expect(document.activeElement).toBe(pan);
    expect(active.back).not.toHaveBeenCalled();
    fireEvent.keyDown(pan, { key: "Escape" });
    expect(active.back).toHaveBeenCalledOnce();
  });

  it("cancels Switch to Terminal with Escape without navigating back", async () => {
    const active = handlers({ board: null });
    render(
      <>
        <Probe handlers={active} />
        <ConfirmHost />
      </>,
    );
    let answer!: Promise<boolean>;
    act(() => {
      answer = confirmDanger("Switch to Terminal?", "Stop the agent’s current work and switch to Terminal?", "Stop and switch");
    });
    const dialog = screen.getByRole("alertdialog", { name: "Switch to Terminal?" });
    const cancel = screen.getByText("Cancel", { selector: "button" });
    expect(document.activeElement).toBe(cancel);

    // jsdom does not perform Escape's native dialog-cancel default action.
    // Dispatch the key first, then the browser's cancel event separately.
    expect(fireEvent.keyDown(cancel, { key: "Escape" })).toBe(true);
    expect(active.back).not.toHaveBeenCalled();
    fireEvent(dialog, new Event("cancel", { cancelable: true }));
    await expect(answer).resolves.toBe(false);
    expect(screen.queryByRole("alertdialog")).toBeNull();

    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(active.back).toHaveBeenCalledOnce();
  });

  it("opens search with Command-K before an overlay takes ownership", () => {
    const active = handlers({ overlayOpen: true });
    render(<Probe handlers={active} />);

    fireEvent.keyDown(window, { key: "k", metaKey: true });
    fireEvent.keyDown(window, { key: "ArrowDown" });

    expect(active.toggleSearch).toHaveBeenCalledOnce();
    expect(active.moveRow).not.toHaveBeenCalled();
  });

  it("routes ⌘D and leaves Control+D to the focused surface on macOS", () => {
    const active = handlers();
    render(<Probe handlers={active} isMac />);

    fireEvent.keyDown(document.body, { key: "d", code: "KeyD", metaKey: true });
    const event = createEvent.keyDown(document.body, { key: "D", code: "KeyD", ctrlKey: true, cancelable: true });
    fireEvent(document.body, event);

    expect(active.duplicateSelected).toHaveBeenCalledOnce();
    expect(event.defaultPrevented).toBe(false);
    for (const callback of commandCallbacks(active)) expect(callback).not.toHaveBeenCalled();
  });

  it.each([
    ["a", "KeyA"],
    ["e", "KeyE"],
    ["k", "KeyK"],
  ] as const)("leaves Control-%s unhandled by global hotkeys on macOS", (key, code) => {
    const active = handlers();
    render(<Probe handlers={active} isMac />);

    const event = createEvent.keyDown(document.body, { key, code, ctrlKey: true, cancelable: true });
    fireEvent(document.body, event);

    expect(event.defaultPrevented).toBe(false);
    for (const callback of [...commandCallbacks(active), active.duplicateSelected]) expect(callback).not.toHaveBeenCalled();
  });

  it.each(["input", "textarea", "editable"])("leaves Control-K from %s controls to native editing on macOS", (label) => {
    const active = handlers();
    render(<Probe handlers={active} controls isMac />);
    const target = screen.getByLabelText(label);

    const event = createEvent.keyDown(target, { key: "k", code: "KeyK", ctrlKey: true, cancelable: true });
    fireEvent(target, event);

    expect(event.defaultPrevented).toBe(false);
    for (const callback of [...commandCallbacks(active), active.duplicateSelected]) expect(callback).not.toHaveBeenCalled();
  });

  it("does not duplicate while an overlay is open", () => {
    const active = handlers({ overlayOpen: true });
    render(<Probe handlers={active} />);

    fireEvent.keyDown(document.body, { key: "d", code: "KeyD", metaKey: true });

    expect(active.duplicateSelected).not.toHaveBeenCalled();
  });

  it.each(["input", "textarea", "editable"])("does not duplicate from %s controls", (label) => {
    const active = handlers();
    render(<Probe handlers={active} controls />);

    fireEvent.keyDown(screen.getByLabelText(label), { key: "d", code: "KeyD", metaKey: true });

    expect(active.duplicateSelected).not.toHaveBeenCalled();
  });

  it.each([
    ["1", "goHome"],
    ["2", "goChat"],
    ["3", "goGrid"],
    ["4", "goList"],
    ["8", "goNotifications"],
    ["9", "goSettings"],
    [",", "goSettings"],
  ] as const)("maps Command-%s to only %s", (key, handler) => {
    const active = handlers();
    render(<Probe handlers={active} />);

    fireEvent.keyDown(document.body, { key, metaKey: true });

    expect(active[handler]).toHaveBeenCalledOnce();
    for (const other of ["goHome", "goChat", "goList", "goNotifications", "goSettings", "goGrid"] as const) {
      if (other !== handler) expect(active[other]).not.toHaveBeenCalled();
    }
  });

  it("shifts every later shortcut right as Grid views are added", () => {
    const active = handlers({ gridCount: 3 });
    render(<Probe handlers={active} />);

    fireEvent.keyDown(document.body, { key: "2", metaKey: true });
    fireEvent.keyDown(document.body, { key: "4", metaKey: true });
    fireEvent.keyDown(document.body, { key: "6", metaKey: true });
    fireEvent.keyDown(document.body, { key: "7", metaKey: true });

    expect(active.goChat).toHaveBeenCalledOnce();
    expect(active.goGrid).toHaveBeenCalledTimes(1);
    expect(active.goGrid).toHaveBeenCalledWith(1);
    expect(active.goList).toHaveBeenCalledOnce();
  });

  it("leaves Command-5 through Command-7 unassigned after Tasks", () => {
    const active = handlers();
    render(<Probe handlers={active} />);

    for (const key of ["5", "6", "7"]) fireEvent.keyDown(document.body, { key, metaKey: true });
    for (const handler of ["goHome", "goChat", "goList", "goNotifications", "goSettings", "goGrid"] as const) {
      expect(active[handler]).not.toHaveBeenCalled();
    }
  });

  it("puts Tasks on Command-3 with no Grid views, with fixed Home, Chat, Notifications and Settings shortcuts", () => {
    const active = handlers({ gridCount: 0 });
    render(<Probe handlers={active} />);
    fireEvent.keyDown(document.body, { key: "1", metaKey: true });
    expect(active.goHome).toHaveBeenCalledOnce();
    fireEvent.keyDown(document.body, { key: "2", metaKey: true });
    expect(active.goChat).toHaveBeenCalledOnce();
    fireEvent.keyDown(document.body, { key: "3", metaKey: true });
    expect(active.goList).toHaveBeenCalledOnce();
    expect(active.goGrid).not.toHaveBeenCalled();
    fireEvent.keyDown(document.body, { key: "8", metaKey: true });
    fireEvent.keyDown(document.body, { key: "9", metaKey: true });
    expect(active.goNotifications).toHaveBeenCalledOnce();
    expect(active.goSettings).toHaveBeenCalledOnce();
  });

  it.each(["input", "textarea", "editable"])("toggles pinned chats from %s", (label) => {
    const active = handlers();
    render(<Probe handlers={active} controls />);
    const target = screen.getByLabelText(label);
    const event = createEvent.keyDown(target, { key: "/", code: "Slash", metaKey: true, cancelable: true });
    fireEvent(target, event);
    expect(event.defaultPrevented).toBe(true);
    expect(active.toggleQuickChat).toHaveBeenCalledOnce();
  });

  it.each(["input", "textarea", "editable"])("toggles pinned chats from Control-slash in %s", (label) => {
    const active = handlers();
    render(<Probe handlers={active} controls />);
    const target = screen.getByLabelText(label);
    const event = createEvent.keyDown(target, { key: "/", code: "Slash", ctrlKey: true, cancelable: true });
    fireEvent(target, event);
    expect(event.defaultPrevented).toBe(true);
    expect(active.toggleQuickChat).toHaveBeenCalledOnce();
  });

  it("does not toggle pinned chats from Shift-slash", () => {
    const active = handlers();
    render(<Probe handlers={active} />);
    const shifted = createEvent.keyDown(document.body, { key: "?", code: "Slash", metaKey: true, shiftKey: true, cancelable: true });
    fireEvent(document.body, shifted);
    const ctrlShifted = createEvent.keyDown(document.body, { key: "?", code: "Slash", ctrlKey: true, shiftKey: true, cancelable: true });
    fireEvent(document.body, ctrlShifted);
    expect(shifted.defaultPrevented).toBe(false);
    expect(ctrlShifted.defaultPrevented).toBe(false);
    expect(active.toggleQuickChat).not.toHaveBeenCalled();
  });

  it.each([
    ["meta", true],
    ["ctrl", false],
  ] as const)("focuses the pinned chat composer from %s+>", (_name, meta) => {
    const active = handlers({ focusQuickChat: vi.fn(() => true) });
    render(<Probe handlers={active} controls />);
    const target = screen.getByLabelText("textarea");
    const event = createEvent.keyDown(target, {
      key: ">",
      code: "Period",
      metaKey: meta,
      ctrlKey: !meta,
      shiftKey: true,
      cancelable: true,
    });
    fireEvent(target, event);
    expect(event.defaultPrevented).toBe(true);
    expect(active.focusQuickChat).toHaveBeenCalledOnce();
    expect(active.toggleQuickChat).not.toHaveBeenCalled();
  });

  it("accepts Shift+Period when the key event reports the unshifted character", () => {
    const active = handlers({ focusQuickChat: vi.fn(() => true) });
    render(<Probe handlers={active} />);
    const event = createEvent.keyDown(document.body, { key: ".", code: "Period", metaKey: true, shiftKey: true, cancelable: true });
    fireEvent(document.body, event);
    expect(event.defaultPrevented).toBe(true);
    expect(active.focusQuickChat).toHaveBeenCalledOnce();
  });

  it("leaves the key alone when the floater cannot take focus, and ignores Command-period", () => {
    const active = handlers();
    render(<Probe handlers={active} controls />);
    const target = screen.getByLabelText("textarea");
    const missed = createEvent.keyDown(target, { key: ">", code: "Period", ctrlKey: true, shiftKey: true, cancelable: true });
    fireEvent(target, missed);
    const plain = createEvent.keyDown(target, { key: ".", code: "Period", metaKey: true, cancelable: true });
    fireEvent(target, plain);
    expect(missed.defaultPrevented).toBe(false);
    expect(plain.defaultPrevented).toBe(false);
    expect(active.focusQuickChat).toHaveBeenCalledOnce();
  });

  it.each(["input", "textarea", "editable"])("does not open Home or Chat from %s", (label) => {
    const active = handlers();
    render(<Probe handlers={active} controls />);
    fireEvent.keyDown(screen.getByLabelText(label), { key: "1", metaKey: true });
    fireEvent.keyDown(screen.getByLabelText(label), { key: "2", metaKey: true });
    expect(active.goHome).not.toHaveBeenCalled();
    expect(active.goChat).not.toHaveBeenCalled();
  });
});
