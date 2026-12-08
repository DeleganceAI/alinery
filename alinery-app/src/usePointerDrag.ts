import type { PointerEvent as ReactPointerEvent } from "react";
import { useCallback, useEffect, useRef } from "react";

type PointerDragHandlers = {
  onMove: (event: PointerEvent) => void;
  onComplete: (event: PointerEvent) => void;
};

export function usePointerDrag() {
  const detachRef = useRef<(() => void) | null>(null);

  const stop = useCallback(() => {
    detachRef.current?.();
  }, []);

  useEffect(() => stop, [stop]);

  const start = useCallback((event: ReactPointerEvent<HTMLElement>, handlers: PointerDragHandlers) => {
    event.currentTarget.setPointerCapture?.(event.pointerId);
    detachRef.current?.();
    const pointerId = event.pointerId;
    // A drag is not a text selection: without this, moving a divider selects whatever the pointer passes over. A class
    // and a rule in theme.css, because much of the app turns selection on by name and a style on the body loses to that.
    document.documentElement.classList.add("pointer-dragging");

    const move = (moveEvent: PointerEvent) => {
      if (moveEvent.pointerId === pointerId) handlers.onMove(moveEvent);
    };
    const complete = (completeEvent: PointerEvent) => {
      if (completeEvent.pointerId !== pointerId) return;
      detach();
      handlers.onComplete(completeEvent);
    };
    // A drag that outruns its handle crosses selectable text, and the webview would start selecting it.
    const noSelect = (selectEvent: Event) => selectEvent.preventDefault();
    const detach = () => {
      document.removeEventListener("selectstart", noSelect);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", complete);
      window.removeEventListener("pointercancel", complete);
      document.documentElement.classList.remove("pointer-dragging");
      if (detachRef.current === detach) detachRef.current = null;
    };

    detachRef.current = detach;
    document.addEventListener("selectstart", noSelect);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", complete);
    window.addEventListener("pointercancel", complete);
  }, []);

  return { start, stop };
}
