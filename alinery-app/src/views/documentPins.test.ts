import { describe, expect, it } from "vitest";
import { DOCUMENT_PINS_KEY, readDocumentPins, setDocumentPinned } from "./documentPins";

const pin = (name: string) => ({ repoKey: "/r", taskSlug: "t", name, taskName: "Task" });
function storage(saved: string | null = null) {
  const box = { value: saved, full: false };
  const access = () => ({
    getItem: (key: string) => (key === DOCUMENT_PINS_KEY ? box.value : null),
    setItem: (_key: string, value: string) => {
      if (box.full) throw new Error("quota");
      box.value = value;
    },
  });
  return { box, access };
}

describe("document pins", () => {
  it("keeps a pin once, in the order pinned, and takes it off again", () => {
    const { access } = storage();
    expect(readDocumentPins(access)).toEqual([]);
    setDocumentPinned(pin("a.md"), true, access);
    setDocumentPinned(pin("b.md"), true, access);
    expect(setDocumentPinned(pin("b.md"), true, access)).toEqual([pin("a.md"), pin("b.md")]);
    expect(setDocumentPinned(pin("a.md"), false, access)).toEqual([pin("b.md")]);
    expect(readDocumentPins(access)).toEqual([pin("b.md")]);
  });

  it("adds to what another window saved since", () => {
    const { box, access } = storage();
    setDocumentPinned(pin("a.md"), true, access);
    box.value = JSON.stringify({ version: 1, documents: [pin("a.md"), pin("other-window.md")] });
    expect(setDocumentPinned(pin("b.md"), true, access)?.map(({ name }) => name)).toEqual(["a.md", "other-window.md", "b.md"]);
  });

  it("never writes over pins it cannot read", () => {
    for (const saved of ["{", "null", '{"version":2,"documents":[]}', '{"version":1,"documents":[{"name":"a.md"}]}']) {
      const { box, access } = storage(saved);
      expect(readDocumentPins(access)).toBeUndefined();
      expect(setDocumentPinned(pin("a.md"), true, access)).toBeUndefined();
      expect(box.value).toBe(saved);
    }
  });

  it("says so when the save fails", () => {
    const { box, access } = storage();
    box.full = true;
    expect(setDocumentPinned(pin("a.md"), true, access)).toBeUndefined();
  });
});
