import { browserPinStorage, type PinStorageAccess } from "./taskListPins";

// Personal to this webview profile, like the task pins. A document from a later version, or one that cannot be read, is
// never written over.
export const DOCUMENT_PINS_KEY = "alinery:home:document-pins";
/** `taskName` is only a label, for when the task cannot be read. */
export type DocumentPin = { repoKey: string; taskSlug: string; name: string; taskName: string };
type DocumentRef = Pick<DocumentPin, "repoKey" | "taskSlug" | "name">;

export const documentKey = ({ repoKey, taskSlug, name }: DocumentRef) => JSON.stringify([repoKey, taskSlug, name]);

const validPin = (value: unknown): value is DocumentPin =>
  typeof value === "object" && value !== null && ["repoKey", "taskSlug", "name", "taskName"].every((field) => typeof (value as Record<string, unknown>)[field] === "string");

/** Undefined when the saved pins cannot be read. */
export function readDocumentPins(storage: PinStorageAccess = browserPinStorage): DocumentPin[] | undefined {
  try {
    const raw = storage().getItem(DOCUMENT_PINS_KEY);
    if (raw === null) return [];
    const saved = JSON.parse(raw);
    return saved?.version === 1 && Array.isArray(saved.documents) && saved.documents.every(validPin) ? saved.documents : undefined;
  } catch {
    return undefined;
  }
}

/** Pins or unpins one document on top of what is saved now, which another window may have changed. Undefined when nothing was saved. */
export function setDocumentPinned(pin: DocumentPin, pinned: boolean, storage: PinStorageAccess = browserPinStorage): DocumentPin[] | undefined {
  const saved = readDocumentPins(storage);
  if (!saved) return undefined;
  const others = saved.filter((other) => documentKey(other) !== documentKey(pin));
  const documents = pinned ? [...others, pin] : others;
  try {
    storage().setItem(DOCUMENT_PINS_KEY, JSON.stringify({ version: 1, documents }));
    return documents;
  } catch {
    return undefined;
  }
}
