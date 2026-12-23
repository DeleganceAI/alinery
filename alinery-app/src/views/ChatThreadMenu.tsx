import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export type ChatThreadMenuItem = { sep: true } | { label: string; icon: ReactNode; danger?: boolean; disabled?: boolean; onSelect: () => void };

function enabledItems(menu: HTMLElement | null): HTMLElement[] {
  return Array.from(menu?.querySelectorAll<HTMLElement>("button:not(:disabled)") ?? []);
}

export function ChatThreadMenu({ x, y, items, onClose, returnFocus }: { x: number; y: number; items: ChatThreadMenuItem[]; onClose: () => void; returnFocus: HTMLElement | null }) {
  const menu = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState({ left: x, top: y });

  useLayoutEffect(() => {
    const el = menu.current;
    if (!el) return;
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    let left = x;
    let top = y;
    if (x + width > window.innerWidth - 8) left = x - width;
    if (y + height > window.innerHeight - 8) top = y - height;
    left = Math.max(8, Math.min(left, window.innerWidth - 8 - width));
    top = Math.max(8, Math.min(top, window.innerHeight - 8 - height));
    setPos({ left, top });
    el.querySelector<HTMLElement>("button:not(:disabled)")?.focus();
  }, [x, y]);

  useEffect(() => {
    const onDown = (event: MouseEvent) => {
      if (!menu.current?.contains(event.target as Node)) onClose();
    };
    const onScroll = () => onClose();
    const onResize = () => onClose();
    const scroller = document.querySelector(".chat-rail-scroll");
    document.addEventListener("mousedown", onDown);
    scroller?.addEventListener("scroll", onScroll);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("mousedown", onDown);
      scroller?.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
    };
  }, [onClose]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      returnFocus?.focus();
      return;
    }
    const found = enabledItems(menu.current);
    if (found.length === 0) return;
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Tab") return;
    event.preventDefault();
    const at = found.findIndex((el) => el === document.activeElement);
    const next = event.key === "ArrowUp" || (event.key === "Tab" && event.shiftKey) ? (at - 1 + found.length) % found.length : (at + 1 + found.length) % found.length;
    found[next]?.focus();
  };

  return createPortal(
    <div
      ref={menu}
      className="repo-menu chat-thread-menu"
      role="menu"
      style={{ left: pos.left, top: pos.top }}
      onKeyDown={onKeyDown}
      onMouseDown={(event) => event.preventDefault()}
    >
      {items.map((item) =>
        "sep" in item ? (
          <div key="sep" className="chat-thread-menu-sep" />
        ) : (
          <button
            key={item.label}
            type="button"
            role="menuitem"
            className={`repo-opt-main${item.danger ? " danger" : ""}`}
            disabled={item.disabled}
            onClick={() => {
              onClose();
              item.onSelect();
            }}
          >
            {item.icon}
            {item.label}
          </button>
        ),
      )}
    </div>,
    document.body,
  );
}
