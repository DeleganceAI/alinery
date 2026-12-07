import { afterEach, describe, expect, it, vi } from "vitest";
import { keepsContextMenu, onSelectedText } from "./contextMenu";

const select = (rects: Partial<DOMRect>[] | null) =>
  vi
    .spyOn(document, "getSelection")
    .mockReturnValue(rects === null ? null : ({ isCollapsed: rects.length === 0, rangeCount: 1, getRangeAt: () => ({ getClientRects: () => rects }) } as unknown as Selection));

describe("the webview's context menu", () => {
  afterEach(() => vi.restoreAllMocks());

  it("stays on a field, a link and the terminal, and nowhere else without a selection", () => {
    document.body.innerHTML = `<p id="p">text</p><textarea id="t"></textarea><a href="https://example.com"><b id="a">link</b></a><a id="bare">no href</a><div class="xterm"><canvas id="x"></canvas></div>`;
    const at = (id: string) => keepsContextMenu(document.getElementById(id));
    expect(at("t")).toBe(true);
    expect(at("a")).toBe(true);
    expect(at("x")).toBe(true);
    expect(at("p")).toBe(false);
    expect(at("bare")).toBe(false);
    select([{ left: 0, right: 10, top: 0, bottom: 10 }]);
    expect(at("p")).toBe(true);
  });

  it("knows a click on the selected text from one beside it", () => {
    expect(onSelectedText({ clientX: 5, clientY: 5 })).toBe(false);
    select([{ left: 0, right: 10, top: 0, bottom: 10 }]);
    expect(onSelectedText({ clientX: 5, clientY: 5 })).toBe(true);
    expect(onSelectedText({ clientX: 50, clientY: 5 })).toBe(false);
  });
});
