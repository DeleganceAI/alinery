import { type ReactNode, useRef, useState } from "react";
import { usePointerDrag } from "./usePointerDrag";

const SHARE_KEY = "alinery.filesSplit";
const clamp = (share: number) => Math.min(85, Math.max(15, Math.round(share)));

/**
 * Two lists, one above the other, each scrolling by itself, with a divider to drag between them: a task's artifacts over
 * its worktree, so a thousand artifacts do not push the worktree out of reach. The upper list is as tall as its rows up
 * to its share of the height, so a short one leaves the room to the lower. The share is kept here, not in the page: a
 * drag redraws only this.
 */
export function StackedLists({ upper, lower }: { upper: ReactNode; lower: ReactNode }) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [share, setShare] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(SHARE_KEY));
      return saved > 0 ? clamp(saved) : 50;
    } catch {
      return 50;
    }
  });
  const { start } = usePointerDrag();
  const save = (next: number) => {
    const clamped = clamp(next);
    setShare(clamped);
    try {
      localStorage.setItem(SHARE_KEY, String(clamped));
    } catch {}
  };
  const at = (clientY: number) => {
    const rect = boxRef.current?.getBoundingClientRect();
    return rect && rect.height > 0 ? ((clientY - rect.top) / rect.height) * 100 : share;
  };
  return (
    <div className="stacked-lists" ref={boxRef}>
      <div className="artifactlist" style={{ maxHeight: `${share}%` }}>
        {upper}
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: the divider is a drag handle, as PaneResizer's is */}
      <div
        className="stacked-lists-resizer"
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize the file lists"
        aria-valuemin={15}
        aria-valuemax={85}
        aria-valuenow={share}
        tabIndex={0}
        onPointerDown={(event) => {
          event.preventDefault();
          start(event, { onMove: (move) => setShare(clamp(at(move.clientY))), onComplete: (end) => save(at(end.clientY)) });
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowUp") save(share - 5);
          else if (event.key === "ArrowDown") save(share + 5);
        }}
      />
      <div className="artifactlist">{lower}</div>
    </div>
  );
}
