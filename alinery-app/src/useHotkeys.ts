import { useEffect, useRef } from "react";

// Continuous nav (j/k/h/l) is bare, discrete commands are ⌘+key (plan §5.1). Flip this
// to require ⌘ for nav too — then remap search off ⌘K to break the collision.
export const NAV_REQUIRES_CMD = false;

/** macOS is the only platform whose command key is Meta — Windows and Linux have no ⌘. */
export function isMacPlatform(userAgent = navigator.userAgent): boolean {
  return userAgent.includes("Macintosh");
}

/** The key this platform's shortcuts actually use, for the labels that name them. */
export const commandKeyLabel = () => (isMacPlatform() ? "⌘" : "Ctrl");

export type Handlers = {
  overlayOpen: boolean;
  isFullscreen: boolean;
  board: "grid" | "list" | "sessions" | "notifications" | null; // nav only active on a board view
  // Digits run left to right through Grid views, Tasks, Sessions, and Chat.
  gridCount: number;
  toggleSearch: () => void;
  openCreate: () => void;
  goList: () => void;
  goGrid: (slot: number) => void;
  goChat: () => void;
  goNotifications: () => void;
  goSettings: () => void;
  archiveSelected: () => void;
  duplicateSelected: () => void;
  openSelected: () => void;
  toggleGlow: () => void;
  sync: () => void;
  back: () => void;
  moveRow: (d: number) => void;
  moveCol: (d: number) => void;
  toggleTerminalDrawer: () => void;
  killTerminalDrawer: () => void;
  toggleQuickChat: () => void;
  /** True when the caret landed in the floater. False leaves the key alone. */
  focusQuickChat: () => boolean;
};

// One global keydown listener installed once at App level (plan §5.3). Reads the latest
// handlers via a ref so the listener itself never re-binds.
export function useHotkeys(handlers: Handlers, isMac = isMacPlatform()) {
  const ref = useRef(handlers);
  ref.current = handlers;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const H = ref.current;
      const k = e.key;
      // ⌘ on macOS, Ctrl on Windows and Linux. Meta is accepted everywhere — a Mac keyboard on
      // Windows still sends it — but Ctrl is only ours where there is no ⌘: on macOS Ctrl+E/K/D
      // belong to the focused surface, which is what the Control-* cases below pin.
      const appCommand = e.metaKey || (!isMac && e.ctrlKey);

      // 1. ⌘K always toggles search. ⌘/ and Ctrl+/ always toggle pinned chats, including from a text field.
      //    ⌘> and Ctrl+> (Shift+Period on a US keyboard) move the caret into that window when it is open.
      if (appCommand && k.toLowerCase() === "k") {
        e.preventDefault();
        H.toggleSearch();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.code === "Slash" && !e.shiftKey && !e.altKey) {
        e.preventDefault();
        H.toggleQuickChat();
        return;
      }
      const greaterThan = e.key === ">" || (e.shiftKey && e.code === "Period");
      if ((e.metaKey || e.ctrlKey) && !e.altKey && greaterThan) {
        if (H.focusQuickChat()) e.preventDefault();
        return;
      }
      // 2. An overlay owns its own keys (search/create modal handle arrows/enter/esc).
      if (H.overlayOpen) return;
      // 3. Typing guard: never hijack a focused text field. Its own handlers do Esc/⌘⏎.
      const t = e.target as HTMLElement | null;
      if (t?.closest("input,textarea,[contenteditable]")) return;
      // 4. Bare Esc backs out of the current view — except in native fullscreen, where
      //    Esc is macOS's own "exit fullscreen" shortcut; let the OS own it exclusively
      //    there instead of also firing back-navigation underneath it.
      if (k === "Escape") {
        if (!H.isFullscreen) H.back();
        return;
      }
      // 5. ⌘+key commands.
      if (appCommand) {
        // Prefer e.code: Shift+` yields e.key === "~" on some layouts.
        if (e.code === "Backquote") {
          if (e.shiftKey) return end(e, H.killTerminalDrawer);
          return end(e, H.toggleTerminalDrawer);
        }
        const lk = k.toLowerCase();
        if (lk === "n") return end(e, H.openCreate);
        // ⌘1..⌘7 follow the top bar left to right: Chat, the Grid views, then Tasks.
        // Three Grid views ends Tasks at ⌘5, so ⌘8 and ⌘9 never move.
        const digit = "1234567".indexOf(k);
        if (digit >= 0) {
          if (digit === 0) return end(e, H.goChat);
          if (digit <= H.gridCount) return end(e, () => H.goGrid(digit - 1));
          if (digit === H.gridCount + 1) return end(e, H.goList);
          return;
        }
        if (k === "8") return end(e, H.goNotifications);
        if (k === "9" || k === ",") return end(e, H.goSettings);
        if (lk === "e") return end(e, H.archiveSelected);
        if (lk === "d") return end(e, H.duplicateSelected);
        if (lk === "g") return end(e, H.toggleGlow);
        if (lk === "r" && e.shiftKey) return end(e, H.sync);
        if (k === "Enter") return end(e, H.openSelected);
        if (NAV_REQUIRES_CMD) navKey(e, k, H);
        return;
      }
      // 6. Bare nav on board views.
      if (k === "Enter" && t?.closest("button,a[href],select,summary")) return;
      if (!NAV_REQUIRES_CMD && H.board && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) navKey(e, k, H);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isMac]);
}

function end(e: KeyboardEvent, fn: () => void) {
  e.preventDefault();
  fn();
}

function navKey(e: KeyboardEvent, k: string, H: Handlers) {
  switch (k) {
    case "j":
    case "ArrowDown":
      return end(e, () => H.moveRow(1));
    case "k":
    case "ArrowUp":
      return end(e, () => H.moveRow(-1));
    case "l":
    case "ArrowRight":
      return end(e, () => H.moveCol(1));
    case "h":
    case "ArrowLeft":
      return end(e, () => H.moveCol(-1));
    case "Enter":
      return end(e, H.openSelected);
  }
}
