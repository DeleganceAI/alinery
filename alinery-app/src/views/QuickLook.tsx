import { ArrowUpRight, FileText, Pin, PinOff, X } from "lucide-react";
import { type KeyboardEvent, lazy, Suspense, useEffect, useRef } from "react";
import type { HomeDocument } from "../homeModel";
import { Dialog, LoadingState } from "../shared";

// It brings mermaid and the file previews, which only a document needs.
export const ArtifactQuickView = lazy(() => import("./ArtifactQuickView").then((module) => ({ default: module.ArtifactQuickView })));

export const baseName = (name: string) => name.slice(name.lastIndexOf("/") + 1);

/** One document over the page. The list's own keys walk to the next one; space or escape closes. */
export function QuickLook({
  doc,
  onWalk,
  onPin,
  onOpen,
  onClose,
  onDiagramZoomOpenChange,
}: {
  doc: HomeDocument;
  onWalk: (by: number) => void;
  onPin: () => void;
  onOpen: () => void;
  onClose: () => void;
  onDiagramZoomOpenChange: (open: boolean) => void;
}) {
  const body = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the next document starts at its top
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0;
  }, [doc.key]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const from = event.target as HTMLElement;
    // A diagram opened from the document is a dialog of its own, but React still hands its keys up to here.
    if (!event.currentTarget.contains(from) || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || from.closest("input, select, textarea")) return;
    if (event.key === "ArrowDown" || event.key === "j") onWalk(1);
    else if (event.key === "ArrowUp" || event.key === "k") onWalk(-1);
    else if (event.key === " " && !from.closest("button, a, summary")) {
      // Held down, it would open and close over and over.
      if (!event.repeat) onClose();
    } else return;
    event.preventDefault();
  };
  return (
    <Dialog className="quick-look" ariaLabel="Quick look" onClose={onClose}>
      {/* A click on the header must not move focus past these keys to the dialog around them. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the dialog's own keys */}
      <div className="quick-look-box" tabIndex={-1} onKeyDown={onKeyDown}>
        <div className="quick-look-head">
          <FileText size={16} strokeWidth={1.5} aria-hidden="true" />
          <h2 aria-live="polite" title={doc.name}>
            {baseName(doc.name)}
          </h2>
          <span className="home-meta">{doc.taskName}</span>
          <PinButton doc={doc} onPin={onPin} />
          <button type="button" className="btn ghost small" onClick={onOpen}>
            Open in task
            <ArrowUpRight size={14} strokeWidth={1.5} aria-hidden="true" />
          </button>
          <button type="button" className="iconbtn" aria-label="Close" title="Close (esc)" onClick={onClose}>
            <X size={16} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>
        <div className="quick-look-body" ref={body} tabIndex={-1} data-autofocus>
          <Suspense fallback={<LoadingState label="Loading the document…" />}>
            <ArtifactQuickView repo={doc.repo} slug={doc.slug} name={doc.name} modified={doc.at} onDiagramZoomOpenChange={onDiagramZoomOpenChange} />
          </Suspense>
        </div>
      </div>
    </Dialog>
  );
}

export function PinButton({ doc, onPin }: { doc: HomeDocument; onPin: () => void }) {
  const Icon = doc.pinned ? PinOff : Pin;
  return (
    <button type="button" className="btn ghost small" onClick={onPin}>
      <Icon size={14} strokeWidth={1.5} aria-hidden="true" />
      {doc.pinned ? "Unpin" : "Pin"}
    </button>
  );
}
