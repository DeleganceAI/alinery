// A PDF in a canvas panel or a file tab: pdf.js draws each page to a canvas at the panel's width, under an invisible
// text layer so its words can be selected. Given a `review`, each page is a commentable block, so the gestures of a
// markdown artifact (click, select text, Option-drag an area) work on it. Loaded lazily (CanvasFiles.tsx).
// The legacy build: the webview is the machine's WebKit, which on an older macOS lacks what the modern build assumes.
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { CommentableMarkdownBlock, type CommentReview, CommentSurface } from "../ArtifactMarkdown";
import { onSelectedText } from "../contextMenu";
import { takeChars } from "../diff";
import { errorMessage } from "./chatThreadSession";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/** ponytail: pages are drawn up front; past this many the rest wait for Save a copy. Draw on scroll if decks get long. */
const MAX_PAGES = 50;

/** The zoom steps: a page's width as a share of the panel's. Past 4 a page's canvas nears WebKit's size limit. */
const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];

type Doc = Awaited<ReturnType<typeof pdfjs.getDocument>["promise"]>;
/** One page drawn at a time, in order: `tail` is the last page's drawing. */
type Queue = { tail: Promise<unknown> };

/** The text layer is laid out in page units times this factor (pdf.js reads it from CSS), so it follows the page's width. */
function fitTextLayer(box: HTMLElement) {
  const base = Number(box.dataset.baseWidth);
  if (base > 0 && box.clientWidth > 0) box.style.setProperty("--total-scale-factor", String(box.clientWidth / base));
}

function PdfPage({
  doc,
  n,
  queue,
  zoom,
  review,
  onText,
  onError,
}: {
  doc: Doc;
  n: number;
  queue: Queue;
  zoom: number;
  review?: CommentReview;
  onText: () => void;
  onError: (e: unknown) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const [text, setText] = useState("");
  const commentable = Boolean(review);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the callbacks only report; a page is drawn once per document
  useEffect(() => {
    const canvas = canvasRef.current;
    const layerEl = textRef.current;
    const box = canvas?.parentElement;
    if (!canvas || !layerEl || !box) return;
    let live = true;
    let layer: pdfjs.TextLayer | undefined;
    queue.tail = queue.tail.then(async () => {
      if (!live) return;
      try {
        const page = await doc.getPage(n);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: (box.clientWidth || 600) / base.width });
        const ratio = window.devicePixelRatio || 1;
        canvas.width = Math.floor(viewport.width * ratio);
        canvas.height = Math.floor(viewport.height * ratio);
        await page.render({ canvas, viewport, transform: ratio === 1 ? undefined : [ratio, 0, 0, ratio, 0, 0] }).promise;
        if (!live) return;
        box.dataset.baseWidth = String(base.width);
        fitTextLayer(box);
        layerEl.replaceChildren();
        // The stream, not `getTextContent()`: that reads it with `for await`, which WebKit's streams do not have.
        layer = new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: layerEl, viewport });
        await layer.render();
        if (!live) return;
        setText(layer.textContentItemsStr.join(" ").replace(/\s+/g, " ").trim());
        onText();
      } catch (e) {
        if (live) onError(e);
      }
    });
    const resized = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(() => fitTextLayer(box));
    resized?.observe(box);
    return () => {
      live = false;
      layer?.cancel();
      resized?.disconnect();
    };
    // `commentable`: with it the page's elements are other elements, and a new canvas is blank.
    // `zoom`: the page is drawn again at its new width, so it stays sharp; until then the old drawing is stretched.
  }, [doc, n, queue, commentable, zoom]);

  const drawn: ReactNode = (
    <>
      <canvas ref={canvasRef} aria-label={`Page ${n}`} />
      <div ref={textRef} className="textLayer" />
    </>
  );
  if (!review) return <div className="canvas-pdf-page">{drawn}</div>;
  // The id is the page number alone: a rebuilt PDF keeps its comments on their pages.
  const label = `Page ${n}`;
  return (
    <CommentableMarkdownBlock
      tag="div"
      anchorKind="page"
      anchor={{ anchor_id: `page:${n}`, anchor_kind: "page", anchor_label: label, anchor_excerpt: takeChars(text, 500) || label, line_start: 0, line_end: 0 }}
      comments={review.comments}
      draftAnchorIds={review.active ? [...review.draftAnchorIds, review.active.anchor_id] : review.draftAnchorIds}
      onAddComment={review.onAddComment}
      className="canvas-pdf-page"
    >
      {drawn}
    </CommentableMarkdownBlock>
  );
}

export default function CanvasPdf({ bytes, review }: { bytes: Uint8Array; review?: CommentReview }) {
  const [doc, setDoc] = useState<Doc>();
  const [note, setNote] = useState("");
  // Counts the text layers drawn so far: saved text comments are painted on text that arrives page by page.
  const [texts, setTexts] = useState(0);
  const [zoom, setZoom] = useState(1);
  const viewRef = useRef<HTMLDivElement>(null);
  // Cmd or Ctrl with the wheel zooms, as in any PDF viewer (a trackpad pinch arrives as Ctrl with the wheel where the
  // webview reports it so). Not passive: the pane must not scroll as well.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `step` only sets state
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    let turned = 0;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      turned += e.deltaY;
      if (Math.abs(turned) < 40) return;
      step(turned < 0 ? 1 : -1);
      turned = 0;
    };
    view.addEventListener("wheel", onWheel, { passive: false });
    return () => view.removeEventListener("wheel", onWheel);
  }, []);
  // Hold the right button and drag to move the pages: the left button already selects text or draws a comment's area.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const onDown = (down: MouseEvent) => {
      // On the selected text the right button opens the menu (Copy, Look Up) instead.
      if (down.button !== 2 || onSelectedText(down)) return;
      down.preventDefault();
      // The box that scrolls the view: a file tab's preview, or the canvas panel.
      let scroller = view.parentElement;
      while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
      if (!scroller) return;
      const box = scroller;
      const from = { x: down.clientX, y: down.clientY, left: box.scrollLeft, top: box.scrollTop };
      view.classList.add("panning");
      const move = (e: MouseEvent) => box.scrollTo(from.left - (e.clientX - from.x), from.top - (e.clientY - from.y));
      const up = () => {
        view.classList.remove("panning");
        document.removeEventListener("mousemove", move);
        document.removeEventListener("mouseup", up);
      };
      document.addEventListener("mousemove", move);
      document.addEventListener("mouseup", up);
    };
    // A right click here moves the pages: no menu, except on the selected text itself.
    const noMenu = (e: MouseEvent) => {
      if (!onSelectedText(e)) e.preventDefault();
    };
    // Capture: the class that stops the word under the pointer being selected is on before anything else runs.
    view.addEventListener("mousedown", onDown, true);
    view.addEventListener("contextmenu", noMenu);
    return () => {
      view.removeEventListener("mousedown", onDown, true);
      view.removeEventListener("contextmenu", noMenu);
    };
  }, []);
  // In a file view the zoom buttons join the file's own row of buttons; anywhere else they sit over the pages.
  const [tools, setTools] = useState<Element | null>(null);
  useEffect(() => setTools(viewRef.current?.closest(".canvas-file")?.querySelector(".canvas-file-tools") ?? null), []);
  const step = (by: number) => setZoom((z) => ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, ZOOMS.indexOf(z) + by))] ?? 1);
  useEffect(() => {
    // pdf.js transfers the buffer to its worker: give it a copy, so the bytes stay for Save a copy.
    const task = pdfjs.getDocument({ data: bytes.slice(), enableXfa: false });
    let live = true;
    setNote("");
    setDoc(undefined);
    task.promise.then(
      (loaded) => {
        if (!live) return;
        if (loaded.numPages > MAX_PAGES) setNote(`Showing the first ${MAX_PAGES} of ${loaded.numPages} pages.`);
        setDoc(loaded);
      },
      (e: unknown) => live && setNote(`Couldn't show this PDF: ${errorMessage(e)}`),
    );
    return () => {
      live = false;
      void task.destroy();
    };
  }, [bytes]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new document starts a new queue
  const queue = useMemo<Queue>(() => ({ tail: Promise.resolve() }), [doc]);
  const pages = doc
    ? Array.from({ length: Math.min(doc.numPages, MAX_PAGES) }, (_, i) => (
        <PdfPage
          // biome-ignore lint/suspicious/noArrayIndexKey: a page is its number
          key={i}
          doc={doc}
          n={i + 1}
          queue={queue}
          zoom={zoom}
          review={review}
          onText={() => setTexts((count) => count + 1)}
          onError={(e) => setNote(`Couldn't show this PDF: ${errorMessage(e)}`)}
        />
      ))
    : null;
  const zoomBar = doc ? (
    <div className="canvas-pdf-zoom">
      <button type="button" className="btn ghost small" aria-label="Zoom out" disabled={zoom === ZOOMS[0]} onClick={() => step(-1)}>
        −
      </button>
      <button type="button" className="btn ghost small" title="Back to the panel's width" disabled={zoom === 1} onClick={() => setZoom(1)}>
        {Math.round(zoom * 100)}%
      </button>
      <button type="button" className="btn ghost small" aria-label="Zoom in" disabled={zoom === ZOOMS[ZOOMS.length - 1]} onClick={() => step(1)}>
        +
      </button>
    </div>
  ) : null;
  return (
    <div className="canvas-pdf" ref={viewRef}>
      {note && <p className="dim">{note}</p>}
      {zoomBar && (tools ? createPortal(zoomBar, tools) : zoomBar)}
      <div className="canvas-pdf-pages" style={{ gridTemplateColumns: `${zoom * 100}%`, justifyContent: zoom < 1 ? "center" : undefined }}>
        {review ? (
          <CommentSurface review={review} rendered={texts}>
            {pages}
          </CommentSurface>
        ) : (
          pages
        )}
      </div>
    </div>
  );
}
