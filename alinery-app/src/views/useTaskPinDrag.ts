import { type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { usePointerDrag } from "../usePointerDrag";
import { beginPinDrag, cancelPinDrag, finishPinDrag, movePinDrag, type PinDragState } from "./taskPinOrder";

const ROW_DRAG_THRESHOLD = 4;

export function useTaskPinDrag({
  order,
  repositorySignature,
  nameOf,
  collection,
  onCommit,
  onActiveChange,
  onPreview,
}: {
  order: string[];
  repositorySignature: string;
  nameOf: (key: string) => string;
  collection: RefObject<HTMLDivElement | null>;
  onPreview: (order: string[] | null) => void;
  onCommit: (order: string[]) => void;
  onActiveChange: (active: boolean) => void;
}) {
  const [state, setState] = useState<PinDragState | null>(null);
  const [announcement, announce] = useState("");
  const transaction = useRef<PinDragState | null>(null);
  const latest = useRef({ order, repositorySignature, nameOf, onCommit, onActiveChange, onPreview });
  latest.current = { order, repositorySignature, nameOf, onCommit, onActiveChange, onPreview };
  const pointer = usePointerDrag();
  const frame = useRef<number | null>(null);
  const pointerY = useRef(0);
  const focusSource = useRef<string | null>(null);
  const stopScroll = () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  };
  const handle = (key: string) =>
    [...(collection.current?.querySelectorAll<HTMLElement>("[data-row-key]") ?? [])]
      .find((row) => row.dataset.rowKey === key)
      ?.querySelector<HTMLElement>('[data-control="reorder"]');
  const update = (next: PinDragState) => {
    if (next === transaction.current) return;
    transaction.current = next;
    setState(next);
    latest.current.onPreview(next.preview);
    focusSource.current = next.source;
    announce(`${latest.current.nameOf(next.source)}, position ${next.preview.indexOf(next.source) + 1} of ${next.preview.length}`);
  };
  const valid = (active: PinDragState) =>
    active.repositorySignature === latest.current.repositorySignature &&
    active.original.length === latest.current.order.length &&
    active.original.every((key) => latest.current.order.includes(key));
  const end = (commit: boolean) => {
    const active = transaction.current;
    if (!active) return;
    const shouldCommit = commit && valid(active);
    pointer.stop();
    stopScroll();
    transaction.current = null;
    setState(null);
    latest.current.onPreview(null);
    latest.current.onActiveChange(false);
    if (shouldCommit) {
      const result = finishPinDrag(active);
      if (result.changed) latest.current.onCommit(result.order);
    } else cancelPinDrag(active);
    announce(`${latest.current.nameOf(active.source)} family ${shouldCommit ? "dropped" : "reorder cancelled"}.`);
    focusSource.current = active.source;
  };
  const start = (key: string, mode: PinDragState["mode"]) => {
    const next = beginPinDrag(latest.current.order, key, latest.current.repositorySignature, mode);
    if (!next || transaction.current) return false;
    transaction.current = next;
    setState(next);
    latest.current.onPreview(next.preview);
    latest.current.onActiveChange(true);
    focusSource.current = key;
    announce(
      `Picked up ${latest.current.nameOf(key)} family, position ${next.preview.indexOf(key) + 1} of ${next.preview.length}. Use Up and Down to move, Space to drop, Escape to cancel.`,
    );
    return true;
  };
  const targetPointer = () => {
    const active = transaction.current;
    if (!active || active.mode !== "pointer") return;
    if (!valid(active)) {
      end(false);
      return;
    }
    const rows = [...(collection.current?.querySelectorAll<HTMLElement>("[data-family-key]") ?? [])];
    const remaining = active.preview.filter((key) => key !== active.source);
    let index = 0;
    for (const key of remaining) {
      const block = rows.filter((row) => row.dataset.familyKey === key);
      if (!block.length) continue;
      const top = block[0].getBoundingClientRect().top;
      const bottom = block[block.length - 1].getBoundingClientRect().bottom;
      if (pointerY.current > (top + bottom) / 2) index++;
      else break;
    }
    update(movePinDrag(active, index));
  };
  const scroll = () => {
    frame.current = null;
    if (transaction.current?.mode !== "pointer") return;
    const element = collection.current;
    if (element) {
      const rect = element.getBoundingClientRect();
      const y = pointerY.current;
      const speed =
        y < rect.top + 32 ? -12 * Math.min(1, Math.max(0, (rect.top + 32 - y) / 32)) : y > rect.bottom - 32 ? 12 * Math.min(1, Math.max(0, (y - rect.bottom + 32) / 32)) : 0;
      if (speed) {
        element.scrollTop = Math.max(0, Math.min(element.scrollTop + speed, element.scrollHeight - element.clientHeight));
        targetPointer();
      }
    }
    if (transaction.current?.mode === "pointer") frame.current = requestAnimationFrame(scroll);
  };
  // The handle picks its family up at once. Anywhere else on the row a press is still a click that opens the task, so
  // the family is picked up only once the pointer has travelled, and the click that ends that drag opens nothing.
  const track = (key: string, event: ReactPointerEvent<HTMLElement>, immediate: boolean) => {
    if (event.button !== 0 || event.isPrimary === false || transaction.current) return;
    const origin = { x: event.clientX, y: event.clientY };
    let dragging = false;
    const begin = () => {
      dragging = start(key, "pointer");
      if (dragging) frame.current = requestAnimationFrame(scroll);
      return dragging;
    };
    if (immediate) {
      event.preventDefault();
      event.stopPropagation();
      if (!begin()) return;
    }
    pointerY.current = event.clientY;
    pointer.start(event, {
      onMove: (move) => {
        if (!dragging && (Math.hypot(move.clientX - origin.x, move.clientY - origin.y) < ROW_DRAG_THRESHOLD || !begin())) return;
        move.preventDefault();
        pointerY.current = move.clientY;
        targetPointer();
      },
      onComplete: (complete) => {
        if (!dragging) return;
        if (!immediate) {
          const swallow = (click: MouseEvent) => {
            click.preventDefault();
            click.stopPropagation();
          };
          window.addEventListener("click", swallow, { capture: true, once: true });
          setTimeout(() => window.removeEventListener("click", swallow, { capture: true }), 0);
        }
        end(complete.type === "pointerup");
      },
    });
  };
  const onPointerDown = (key: string, event: ReactPointerEvent<HTMLElement>) => track(key, event, true);
  const onRowPointerDown = (key: string, event: ReactPointerEvent<HTMLElement>) => {
    if (!(event.target as HTMLElement).closest("button, a, input, select, [role=menu]")) track(key, event, false);
  };
  const onKeyDown = (key: string, event: ReactKeyboardEvent<HTMLElement>) => {
    const active = transaction.current;
    if (!active) {
      if (event.key === " " && !event.repeat && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        event.stopPropagation();
        start(key, "keyboard");
      } else if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
      }
      return;
    }
    if ([" ", "Enter", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") end(false);
      if (active.mode !== "keyboard") return;
      if (event.key === " " && !event.repeat) end(true);
      if (event.key === "ArrowUp" || event.key === "ArrowDown") update(movePinDrag(active, active.preview.indexOf(active.source) + (event.key === "ArrowUp" ? -1 : 1)));
    }
  };
  useLayoutEffect(() => {
    const key = focusSource.current;
    if (!key) return;
    focusSource.current = null;
    const target = handle(key);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: "nearest" });
  });
  // Cancel conservatively on identity/configuration replacement, not activity, labels or filter changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: transaction identity boundaries only
  useLayoutEffect(() => {
    if (transaction.current && !valid(transaction.current)) end(false);
  }, [repositorySignature, JSON.stringify(order)]);
  useEffect(() => {
    const owned = (event: KeyboardEvent) => {
      if (!transaction.current) return;
      // Handle-local keys already ran. Capture the rest of the transaction's owned keys before App's window listener.
      if (
        [" ", "Enter", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key) ||
        ((event.metaKey || event.ctrlKey) && ["e", "d"].includes(event.key.toLowerCase()))
      ) {
        if ((event.target as HTMLElement | null)?.closest('[data-control="reorder"]')) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (event.key === "Escape") end(false);
      }
    };
    // Document bubble precedes the app's window bubble listener, while native handle keys remain local.
    document.addEventListener("keydown", owned);
    return () => {
      document.removeEventListener("keydown", owned);
      pointer.stop();
      stopScroll();
      transaction.current = null;
    };
  }, []);
  return { state, announcement, onPointerDown, onRowPointerDown, onKeyDown, cancel: () => end(false), isActive: () => transaction.current !== null };
}
