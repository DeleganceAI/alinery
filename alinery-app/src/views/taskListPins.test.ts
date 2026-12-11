import { describe, expect, it } from "vitest";
import { type PinnedRootPreference, readTaskPins, refreshPinRecognition, TASK_PINS_STORAGE_KEY, writeTaskPins } from "./taskListPins";

const pin = (taskSlug = "root", repoKey = "/r"): PinnedRootPreference => ({
  repoKey,
  taskSlug,
  recognition: { taskName: taskSlug, repositoryName: "r", serverLabel: "This computer" },
});
const storage = (raw: string | null) => () => ({
  getItem: () => raw,
  setItem: (_key: string, value: string) => {
    raw = value;
  },
});
describe("pin document", () => {
  it("distinguishes absence, valid and duplicate recovery without writes", () => {
    expect(readTaskPins(storage(null)).status).toBe("absent");
    const record = storage(JSON.stringify({ version: 1, roots: [pin(), pin(), pin("next")], ignored: true }));
    expect(readTaskPins(record)).toMatchObject({ status: "loaded", duplicateRecovery: true, document: { roots: [pin(), pin("next")] } });
    expect(record().getItem()).toContain('"ignored"');
  });
  it.each(["{", "null", JSON.stringify({ version: 1, roots: [pin(), { ...pin(), taskSlug: "" }] }), JSON.stringify({ version: 1, roots: [pin("bad\0")] })])(
    "rejects a whole malformed document: %s",
    (raw) => {
      expect(readTaskPins(storage(raw)).status).toBe("unreadable");
    },
  );
  it.each([2, "1", 1.5, null])("rejects unsupported version %s", (version) => {
    expect(readTaskPins(storage(JSON.stringify({ version, roots: [] }))).status).toBe("unsupported-version");
  });
  it("retains exact identities and isolates profiles", () => {
    const a = storage(null);
    const b = storage(null);
    const roots = [pin(" A ", "alinery+ssh://Host//Some/Path")];
    expect(writeTaskPins({ version: 1, roots }, a)).toBe(true);
    expect(readTaskPins(a)).toMatchObject({ document: { roots } });
    expect(readTaskPins(b).status).toBe("absent");
    expect(TASK_PINS_STORAGE_KEY).toBe("alinery:task-list:pins");
  });
  it("guards access, denied and quota errors", () => {
    const denied = () => {
      throw new Error("denied");
    };
    expect(readTaskPins(denied).status).toBe("unreadable");
    expect(writeTaskPins({ version: 1, roots: [] }, denied)).toBe(false);
    expect(
      writeTaskPins({ version: 1, roots: [] }, () => ({
        getItem: () => null,
        setItem: () => {
          throw new DOMException("Quota", "QuotaExceededError");
        },
      })),
    ).toBe(false);
  });
  it("refreshes only valid exact current recognition without reordering", () => {
    const roots = [pin(), pin("b")];
    expect(refreshPinRecognition(roots, [])).toBe(roots);
    expect(refreshPinRecognition(roots, [{ ...pin(), recognition: { ...pin().recognition, taskName: "Renamed" } }])).toEqual([
      { ...pin(), recognition: { ...pin().recognition, taskName: "Renamed" } },
      pin("b"),
    ]);
  });
});
