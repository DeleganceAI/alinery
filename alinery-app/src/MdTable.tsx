import type { ComponentProps } from "react";
import { useEffect, useRef, useState } from "react";

/**
 * A markdown table that scrolls sideways when it is wider than the page. Its horizontal scrollbar is a second, synced
 * scroller pinned to the bottom of whatever is showing the document (`position: sticky`), so a table whose end is off
 * screen can be scrolled from the part that is on screen.
 */
export function MdTable({ node: _node, ...props }: ComponentProps<"table"> & { node?: unknown }) {
  const scroller = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  // The table's full width while it overflows, 0 while it fits (no bar).
  const [overflowWidth, setOverflowWidth] = useState(0);
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setOverflowWidth(el.scrollWidth > el.clientWidth ? el.scrollWidth : 0));
    observer.observe(el);
    if (el.firstElementChild) observer.observe(el.firstElementChild);
    return () => observer.disconnect();
  }, []);
  // Writing an equal scrollLeft fires no scroll event, so the two handlers cannot feed each other.
  const follow = (from: HTMLDivElement | null, to: HTMLDivElement | null) => {
    if (from && to && to.scrollLeft !== from.scrollLeft) to.scrollLeft = from.scrollLeft;
  };
  return (
    <div className="md-table-wrap">
      <div className="md-table-scroll" ref={scroller} onScroll={() => follow(scroller.current, bar.current)}>
        <table {...props} />
      </div>
      <div className="md-table-xbar" ref={bar} hidden={overflowWidth === 0} aria-hidden="true" onScroll={() => follow(bar.current, scroller.current)}>
        <div style={{ width: overflowWidth }} />
      </div>
    </div>
  );
}
