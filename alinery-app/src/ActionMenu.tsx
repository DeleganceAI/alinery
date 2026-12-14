import { EllipsisVertical } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

export type ActionMenuItem = { label: string; icon?: ReactNode; onSelect: () => void; danger?: boolean; disabled?: boolean };

/** Kebab menu for a row's secondary actions. Follows RepoSelect's dropdown idiom — outside click and Escape close it,
 *  Escape returns focus. Clicks and menu keys stay inside it, so it can sit in a row that is itself clickable. */
export function ActionMenu({ label, items }: { label: string; items: ActionMenuItem[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const menu = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
    const onDown = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    // Tabbing out has to close it too. Without this the popup stays mounted over the row below,
    // and since Enter fires click rather than mousedown, a keyboard user can leave two menus open.
    const onFocusOut = (e: FocusEvent) => {
      if (!box.current?.contains(e.relatedTarget as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    box.current?.addEventListener("focusout", onFocusOut);
    const boxEl = box.current;
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      boxEl?.removeEventListener("focusout", onFocusOut);
    };
  }, [open]);

  // Arrow keys, because aria-haspopup promises a menu and RepoSelect's idiom has them. Activation and arrow keys stop
  // here so a list's own row navigation never also acts on them.
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === " " || e.key === "Enter" || e.key.startsWith("Arrow")) e.stopPropagation();
    if (!open || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
    e.preventDefault();
    const found = Array.from(menu.current?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? []);
    if (found.length === 0) return;
    const at = found.findIndex((el) => el === document.activeElement);
    const next = e.key === "ArrowDown" ? (at + 1 + found.length) % found.length : (at - 1 + found.length) % found.length;
    found[next]?.focus();
  };

  // Focus goes back to the trigger, which is why the trigger must not be the thing a busy state disables:
  // focusing a button that this same commit disables drops focus to <body> for the whole wait.
  const run = (action: () => void) => () => {
    setOpen(false);
    trigger.current?.focus();
    action();
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: only keeps the menu's own clicks and keys from reaching a clickable row.
    <div className="connection-menu" ref={box} onClick={(e) => e.stopPropagation()} onKeyDown={onKeyDown}>
      <button
        type="button"
        ref={trigger}
        data-control="menu"
        className="connection-menu-trigger"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        <EllipsisVertical size={16} strokeWidth={2} aria-hidden="true" />
      </button>
      {open && (
        // biome-ignore lint/a11y/useSemanticElements: a menu of buttons is the pattern RepoSelect uses.
        // WebKit does not focus a clicked button, so pressing an item would blur the focused one to nowhere and the
        // focusout below would unmount the menu before the click lands. Keeping focus where it is avoids that.
        <div className="repo-menu connection-menu-list" role="menu" aria-label={label} ref={menu} onMouseDown={(e) => e.preventDefault()}>
          {items.map((item) => (
            <button key={item.label} type="button" role="menuitem" className={`repo-opt-main${item.danger ? " danger" : ""}`} disabled={item.disabled} onClick={run(item.onSelect)}>
              {item.icon}
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
