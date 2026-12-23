import { ArrowUpRight, ChevronDown, Columns2, FileText, Pin, PinOff, X } from "lucide-react";
import { type KeyboardEvent, lazy, Suspense, useEffect, useRef } from "react";
import type { HomeDocument } from "../homeModel";
import { Dialog, LoadingState } from "../shared";

// It brings mermaid and the file previews, which only a document needs.
export const ArtifactQuickView = lazy(() => import("./ArtifactQuickView").then((module) => ({ default: module.ArtifactQuickView })));

export const baseName = (name: string) => name.slice(name.lastIndexOf("/") + 1);

/** One document over the page, or two side by side. The list's own keys walk to the next one; space or escape closes. */
export function QuickLook({
  doc,
  docs,
  second,
  onSecond,
  onWalk,
  onPin,
  onOpen,
  onClose,
  onDiagramZoomOpenChange,
}: {
  doc: HomeDocument;
  /** Every document that can be read now, in the list's order. */
  docs: readonly HomeDocument[];
  /** The key of the one to compare with, empty for none. */
  second: string;
  onSecond: (key: string) => void;
  onWalk: (by: number) => void;
  onPin: () => void;
  onOpen: () => void;
  onClose: () => void;
  onDiagramZoomOpenChange: (open: boolean) => void;
}) {
  const body = useRef<HTMLDivElement>(null);
  const others = docs.filter((item) => item.key !== doc.key);
  const beside = others.find((item) => item.key === second);
  const at = docs.findIndex((item) => item.key === doc.key);
  const compare = () => onSecond(beside ? "" : ((docs[at + 1] ?? docs[at - 1])?.key ?? ""));
  // The button that was pressed goes away with its bar. The document takes the keys again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per change between one and two
  useEffect(() => body.current?.focus(), [!beside]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the next document starts at its top
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0;
  }, [doc.key]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const from = event.target as HTMLElement;
    // A diagram opened from the document is a dialog of its own, but React still hands its keys up to here.
    if (!event.currentTarget.contains(from) || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || from.closest("input, select, textarea")) return;
    // Beside another, the arrows scroll the one that has the keyboard.
    if (!beside && (event.key === "ArrowDown" || event.key === "j")) onWalk(1);
    else if (!beside && (event.key === "ArrowUp" || event.key === "k")) onWalk(-1);
    else if (event.key === "c" && others.length) compare();
    else if (event.key === " " && !from.closest("button, a, summary")) {
      // Held down, it would open and close over and over.
      if (!event.repeat) onClose();
    } else return;
    event.preventDefault();
  };
  return (
    <Dialog className={`quick-look${beside ? " two" : ""}`} ariaLabel="Quick look" onClose={onClose}>
      {/* A click on the header must not move focus past these keys to the dialog around them. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: the dialog's own keys */}
      <div className="quick-look-box" tabIndex={-1} onKeyDown={onKeyDown}>
        <div className="quick-look-head">
          <FileText size={16} strokeWidth={1.5} aria-hidden="true" />
          <h2 aria-live="polite" title={doc.name}>
            {baseName(doc.name)}
          </h2>
          <span className="home-meta">{doc.taskName}</span>
          {beside ? (
            <>
              <label className="quick-look-with">
                Compare with
                <span className="field-select">
                  <select value={beside.key} onChange={(event) => onSecond(event.target.value)}>
                    {others.map((item) => (
                      <option key={item.key} value={item.key}>
                        {baseName(item.name)} · {item.taskName}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={14} strokeWidth={1.5} aria-hidden="true" />
                </span>
              </label>
              <button type="button" className="btn ghost small" title="Stop comparing (c)" onClick={compare}>
                Stop comparing
              </button>
            </>
          ) : (
            <>
              {others.length > 0 && (
                <button type="button" className="btn ghost small" title="Compare with another document (c)" onClick={compare}>
                  <Columns2 size={14} strokeWidth={1.5} aria-hidden="true" />
                  Compare
                </button>
              )}
              <PinButton doc={doc} onPin={onPin} />
              <button type="button" className="btn ghost small" onClick={onOpen}>
                Open in task
                <ArrowUpRight size={14} strokeWidth={1.5} aria-hidden="true" />
              </button>
            </>
          )}
          <button type="button" className="iconbtn" aria-label="Close" title="Close (esc)" onClick={onClose}>
            <X size={16} strokeWidth={1.5} aria-hidden="true" />
          </button>
        </div>
        <div className="quick-look-panes">
          {(beside ? [doc, beside] : [doc]).map((item, i) => (
            <section
              key={i === 0 ? "first" : "second"}
              className="quick-look-body"
              ref={i === 0 ? body : undefined}
              aria-label={`${baseName(item.name)}, ${item.taskName}`}
              // biome-ignore lint/a11y/noNoninteractiveTabindex: a pane that scrolls needs the keyboard
              tabIndex={beside ? 0 : -1}
              data-autofocus={i === 0 || undefined}
            >
              <Suspense fallback={<LoadingState label="Loading the document…" />}>
                <ArtifactQuickView repo={item.repo} slug={item.slug} name={item.name} modified={item.at} onDiagramZoomOpenChange={onDiagramZoomOpenChange} />
              </Suspense>
            </section>
          ))}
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
