// Personal to this webview profile, independent of native settings writers and sort preferences.
// Identity is exact; recognition is a label, never task truth. Reject unreadable/future documents
// without overwriting them. A failed save is not persistence, even though this visit remains usable.
export const TASK_PINS_STORAGE_KEY = "alinery:task-list:pins";
export type PinnedRootPreference = {
  repoKey: string;
  taskSlug: string;
  recognition: { taskName: string; repositoryName: string; serverLabel: string };
};
export type TaskPinsDocument = { version: 1; roots: PinnedRootPreference[] };
export type PinReadResult =
  | { status: "absent"; document: TaskPinsDocument }
  | { status: "loaded"; document: TaskPinsDocument; duplicateRecovery: boolean }
  | { status: "unreadable" | "unsupported-version" };
export type PinStorage = Pick<Storage, "getItem" | "setItem">;
export type PinStorageAccess = () => PinStorage;
export const browserPinStorage: PinStorageAccess = () => window.localStorage;
const object = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
export function validPin(value: unknown): value is PinnedRootPreference {
  if (!object(value) || !text(value.repoKey) || !text(value.taskSlug) || value.repoKey.includes("\0") || value.taskSlug.includes("\0") || !object(value.recognition)) return false;
  return text(value.recognition.taskName) && text(value.recognition.repositoryName) && text(value.recognition.serverLabel);
}
export const pinIdentity = (pin: Pick<PinnedRootPreference, "repoKey" | "taskSlug">) => JSON.stringify([pin.repoKey, pin.taskSlug]);
export function readTaskPins(storage: PinStorageAccess = browserPinStorage): PinReadResult {
  try {
    const raw = storage().getItem(TASK_PINS_STORAGE_KEY);
    if (raw === null) return { status: "absent", document: { version: 1, roots: [] } };
    const value: unknown = JSON.parse(raw);
    if (!object(value)) return { status: "unreadable" };
    if (value.version !== 1) return { status: "unsupported-version" };
    if (!Array.isArray(value.roots) || !value.roots.every(validPin)) return { status: "unreadable" };
    const seen = new Set<string>();
    const roots: PinnedRootPreference[] = [];
    for (const pin of value.roots) {
      const key = pinIdentity(pin);
      if (seen.has(key)) continue;
      seen.add(key);
      roots.push({
        repoKey: pin.repoKey,
        taskSlug: pin.taskSlug,
        recognition: { taskName: pin.recognition.taskName, repositoryName: pin.recognition.repositoryName, serverLabel: pin.recognition.serverLabel },
      });
    }
    return { status: "loaded", document: { version: 1, roots }, duplicateRecovery: roots.length !== value.roots.length };
  } catch {
    return { status: "unreadable" };
  }
}
export function writeTaskPins(document: TaskPinsDocument, storage: PinStorageAccess = browserPinStorage): boolean {
  try {
    storage().setItem(TASK_PINS_STORAGE_KEY, JSON.stringify(document));
    return true;
  } catch {
    return false;
  }
}
/** Only the controller supplies resolved current roots/configuration. Missing/stale inputs do nothing. */
export function refreshPinRecognition(roots: PinnedRootPreference[], current: PinnedRootPreference[]): PinnedRootPreference[] {
  const byKey = new Map(current.filter(validPin).map((pin) => [pinIdentity(pin), pin]));
  let changed = false;
  const next = roots.map((pin) => {
    const fresh = byKey.get(pinIdentity(pin));
    if (!fresh || JSON.stringify(fresh.recognition) === JSON.stringify(pin.recognition)) return pin;
    changed = true;
    return { ...pin, recognition: fresh.recognition };
  });
  return changed ? next : roots;
}
