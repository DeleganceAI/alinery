import { type RefObject, type UIEvent, useEffect, useRef } from "react";

/** One scroll for a conversation: follow new output while the reader is at the bottom, and stay put once they scroll up. */
export function useFollowEnd<Stream extends HTMLElement, Content extends HTMLElement>(
  enabled = true,
): { stream: RefObject<Stream | null>; content: RefObject<Content | null>; onScroll: (event: UIEvent<Stream>) => void } {
  const stream = useRef<Stream>(null);
  const content = useRef<Content>(null);
  const stick = useRef(true);
  useEffect(() => {
    const el = stream.current;
    if (!enabled || !el || !content.current || typeof ResizeObserver === "undefined") return;
    stick.current = true;
    const observer = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(content.current);
    // The stream itself shrinks when the box under it grows (the question card, a taller composer): keep the last line in view.
    observer.observe(el);
    return () => observer.disconnect();
  }, [enabled]);
  return {
    stream,
    content,
    onScroll: (event) => {
      const el = event.currentTarget;
      stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 72;
    },
  };
}
