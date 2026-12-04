// A PDF in a canvas panel or a file tab: pdf.js draws each page to a canvas at the panel's width, under an invisible
// text layer so its words can be selected. Given a `review`, each page is a commentable block, so the gestures of a
// markdown artifact (click, select text, Option-drag an area) work on it. Loaded lazily (CanvasFiles.tsx).
// The legacy build: the webview is the machine's WebKit, which on an older macOS lacks what the modern build assumes.
import * as pdfjs from "pdfjs-dist/legacy/build/pdf.mjs";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { CommentableMarkdownBlock, type CommentReview, CommentSurface } from "../ArtifactMarkdown";
import { takeChars } from "../diff";
import { errorMessage } from "./chatThreadSession";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/** ponytail: pages are drawn up front; past this many the rest wait for Save a copy. Draw on scroll if decks get long. */
const MAX_PAGES = 50;

type Doc = Awaited<ReturnType<typeof pdfjs.getDocument>["promise"]>;
/** One page drawn at a time, in order: `tail` is the last page's drawing. */
type Queue = { tail: Promise<unknown> };

/** The text layer is laid out in page units times this factor (pdf.js reads it from CSS), so it follows the page's width. */
function fitTextLayer(box: HTMLElement) {
  const base = Number(box.dataset.baseWidth);
  if (base > 0 && box.clientWidth > 0) box.style.setProperty("--total-scale-factor", String(box.clientWidth / base));
}

function PdfPage({ doc, n, queue, review, onText, onError }: { doc: Doc; n: number; queue: Queue; review?: CommentReview; onText: () => void; onError: (e: unknown) => void }) {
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
  }, [doc, n, queue, commentable]);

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
          review={review}
          onText={() => setTexts((count) => count + 1)}
          onError={(e) => setNote(`Couldn't show this PDF: ${errorMessage(e)}`)}
        />
      ))
    : null;
  return (
    <div className="canvas-pdf">
      {note && <p className="dim">{note}</p>}
      <div className="canvas-pdf-pages">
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
