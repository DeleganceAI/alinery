// Every `title` in the app renders as the app's own tooltip. One listener on the document takes the `title`
// off whatever the pointer (or keyboard focus) is on, so WebKit never draws its native one, shows the text
// in `.app-tip`, and puts the attribute back on leaving. Call sites keep writing a plain `title`.
// ponytail: a control that gets no mouseover at all (a disabled button in some WebKit builds) keeps the
// native tooltip; wrap those in a span carrying the title if it shows up.

const SHOW_DELAY_MS = 400;
const GAP = 6;
const EDGE = 8;

export function installTooltips(doc: Document = document): () => void {
  const tip = doc.createElement("div");
  tip.className = "app-tip";
  tip.setAttribute("role", "tooltip");
  tip.hidden = true;
  doc.body.appendChild(tip);

  let anchor: Element | null = null;
  let text = "";
  let labelled = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  // React writes a new `title` when the prop changes mid-hover: take that one too.
  const observer = new MutationObserver(() => {
    const next = anchor?.getAttribute("title");
    if (!anchor || !next) return;
    text = next;
    anchor.removeAttribute("title");
    if (!tip.hidden) show();
  });

  function show() {
    if (!anchor?.isConnected) return release();
    tip.textContent = text;
    tip.hidden = false;
    const a = anchor.getBoundingClientRect();
    const t = tip.getBoundingClientRect();
    const view = doc.documentElement;
    const below = a.bottom + GAP;
    const top = below + t.height + EDGE <= view.clientHeight ? below : Math.max(EDGE, a.top - GAP - t.height);
    const left = Math.min(Math.max(EDGE, a.left + a.width / 2 - t.width / 2), view.clientWidth - t.width - EDGE);
    tip.style.top = `${top}px`;
    tip.style.left = `${Math.max(EDGE, left)}px`;
  }

  function hide() {
    clearTimeout(timer);
    tip.hidden = true;
  }

  function release() {
    hide();
    observer.disconnect();
    if (anchor) {
      if (!anchor.hasAttribute("title")) anchor.setAttribute("title", text);
      if (labelled) anchor.removeAttribute("aria-label");
    }
    anchor = null;
    labelled = false;
  }

  function adopt(el: Element, delay: number) {
    if (el === anchor) return;
    release();
    const title = el.getAttribute("title");
    if (!title?.trim()) return;
    anchor = el;
    text = title;
    el.removeAttribute("title");
    // An icon-only control is named by its title: keep that name while the attribute is away.
    if (!el.hasAttribute("aria-label") && !el.hasAttribute("aria-labelledby") && !el.textContent?.trim()) {
      el.setAttribute("aria-label", title);
      labelled = true;
    }
    observer.observe(el, { attributes: true, attributeFilter: ["title"] });
    timer = setTimeout(show, delay);
  }

  const titled = (target: EventTarget | null) => (target instanceof Element ? target.closest("[title]") : null);

  function onOver(e: Event) {
    const el = titled(e.target);
    if (el) adopt(el, SHOW_DELAY_MS);
    else if (anchor && !(e.target instanceof Node && anchor.contains(e.target))) release();
  }
  function onFocus(e: Event) {
    const el = titled(e.target);
    // Keyboard focus only: a click's focus would pop the tooltip over the thing just clicked.
    if (el && e.target instanceof Element && e.target.matches(":focus-visible")) adopt(el, 0);
  }
  function onLeaveDoc(e: MouseEvent) {
    if (!e.relatedTarget) release();
  }

  const listeners: [string, EventListener, boolean][] = [
    ["mouseover", onOver, false],
    ["mouseout", onLeaveDoc as EventListener, false],
    ["focusin", onFocus, false],
    ["focusout", release, false],
    ["mousedown", hide, true],
    ["keydown", hide, true],
    ["scroll", hide, true],
  ];
  for (const [type, fn, capture] of listeners) doc.addEventListener(type, fn, capture);
  return () => {
    release();
    for (const [type, fn, capture] of listeners) doc.removeEventListener(type, fn, capture);
    tip.remove();
  };
}
