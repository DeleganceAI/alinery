/** Whether the pointer is on the selected text itself, not merely somewhere while a selection exists. */
export function onSelectedText(event: { clientX: number; clientY: number }): boolean {
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false;
  const { clientX: x, clientY: y } = event;
  return [...selection.getRangeAt(0).getClientRects()].some((r) => x >= r.left && x <= r.right && y >= r.top && y <= r.bottom);
}

/**
 * A right click shows the webview's own menu (Reload, and Inspect Element in a dev build), which is no part of the app.
 * It stays where it does something: on a text field, on selected text (Copy, Look Up), on a link (Copy Link), and on
 * the terminal, whose selection is xterm's own and never the document's (Copy, Paste).
 */
export function keepsContextMenu(target: EventTarget | null): boolean {
  if (target instanceof HTMLElement && (target.isContentEditable || target.closest("input, textarea, .xterm, a[href]"))) return true;
  return !(document.getSelection()?.isCollapsed ?? true);
}
