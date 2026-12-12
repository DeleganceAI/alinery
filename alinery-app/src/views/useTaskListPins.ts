import { useCallback, useEffect, useRef, useState } from "react";
import {
  browserPinStorage,
  type PinnedRootPreference,
  type PinStorageAccess,
  readTaskPins,
  refreshPinRecognition,
  type TaskPinsDocument,
  validPin,
  writeTaskPins,
} from "./taskListPins";

export function useTaskListPins(currentRecognition: PinnedRootPreference[] = [], dragging = false, storage: PinStorageAccess = browserPinStorage) {
  const [initial] = useState(() => readTaskPins(storage));
  const canSave = initial.status === "absent" || initial.status === "loaded";
  const [roots, setRoots] = useState<PinnedRootPreference[]>(() => (canSave ? initial.document.roots : []));
  const [saveFailed, setSaveFailed] = useState(false);
  const latest = useRef(roots);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const allowRecognitionSave = useRef(!(initial.status === "loaded" && initial.duplicateRecovery));
  const dirtyRecognition = useRef(false);
  const cancelTimer = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = undefined;
  }, []);
  const save = (next: PinnedRootPreference[]) => {
    if (!canSave) return;
    dirtyRecognition.current = false;
    const document: TaskPinsDocument = { version: 1, roots: next };
    setSaveFailed(!writeTaskPins(document, storage));
  };
  const commit = (next: PinnedRootPreference[]) => {
    if (!next.every(validPin)) return;
    cancelTimer();
    const refreshed = refreshPinRecognition(next, currentRecognition);
    if (JSON.stringify(refreshed) === JSON.stringify(latest.current)) return;
    allowRecognitionSave.current = true;
    latest.current = refreshed;
    setRoots(refreshed);
    save(refreshed);
  };
  const refreshRecognition = (current: PinnedRootPreference[]) => {
    cancelTimer();
    const next = refreshPinRecognition(latest.current, current);
    if (next !== latest.current) {
      latest.current = next;
      setRoots(next);
      dirtyRecognition.current = true;
    }
    if (!dragging && dirtyRecognition.current && canSave && allowRecognitionSave.current) timer.current = setTimeout(() => save(latest.current), 500);
  };
  const recognitionKey = JSON.stringify(currentRecognition);
  // biome-ignore lint/correctness/useExhaustiveDependencies: value-keyed current recognition and transaction boundary
  useEffect(() => {
    refreshRecognition(currentRecognition);
    return cancelTimer;
  }, [recognitionKey, dragging, canSave]);
  useEffect(() => cancelTimer, [cancelTimer]);
  return {
    roots,
    refreshRecognition,
    commit,
    retrySave: () => {
      if (dragging) return;
      cancelTimer();
      save(latest.current);
    },
    saveFailed,
    readWarning: !canSave
      ? initial.status === "unsupported-version"
        ? "Saved pins use an unsupported format and could not be read. Changes here are for this visit only."
        : "Saved pins could not be read. Changes here are for this visit only."
      : "",
    duplicateRecovery: initial.status === "loaded" && initial.duplicateRecovery,
  };
}
