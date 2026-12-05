export function isVinculumHarness(key: string): boolean {
  return key === "vinculum";
}

type RecoverableExecution = { owner_session_id: string; lifecycle: string; receipt_id: string | null };

/** A Vinculum step that stopped before acceptance. The conversation is still in the session file. */
export function sessionIsRecoverable(harness: string, sessionId: string, execution: RecoverableExecution | null | undefined): boolean {
  return isVinculumHarness(harness) && execution?.owner_session_id === sessionId && execution.lifecycle === "failed" && !execution.receipt_id;
}

/**
 * An ended Vinculum session that belongs to no step. Only its process is gone: the conversation reopens from the
 * session file as it was, and no playbook work restarts.
 */
export function sessionIsResumable(harness: string, generic: boolean, execution: unknown, ended: boolean): boolean {
  return isVinculumHarness(harness) && generic && ended && !execution;
}

/** Terminal word for a session that is not live. Null means the live status still applies. */
export function sessionTerminalLabel(
  harness: string,
  sessionId: string,
  execution: RecoverableExecution | null | undefined,
  ended: boolean,
): "Recoverable" | "Completed" | "Ready to advance" | "Exited" | null {
  if (execution && execution.owner_session_id !== sessionId) return ended ? "Exited" : null;
  if (sessionIsRecoverable(harness, sessionId, execution)) return "Recoverable";
  if (execution?.lifecycle === "finishing") return "Ready to advance";
  if (execution?.lifecycle === "completed" || execution?.receipt_id) return "Completed";
  if (ended) return "Exited";
  return null;
}
