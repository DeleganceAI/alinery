export type ChatStampParts = { date?: boolean; time?: boolean };

// Constructing this per row per render dominated the chat webview while subagent frames were streaming.
const CHAT_STAMP = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

/** Journal stamp: date and/or time, matching the Chat demo (`Sep 5 12:11`). */
export function formatChatStamp(at: number, parts: ChatStampParts = {}): string {
  const showDate = parts.date !== false;
  const showTime = parts.time !== false;
  if (!showDate && !showTime) return "";
  const bits = CHAT_STAMP.formatToParts(new Date(at));
  const g = (type: Intl.DateTimeFormatPartTypes) => bits.find((p) => p.type === type)?.value ?? "";
  const date = `${g("month")} ${g("day")}`;
  const time = `${g("hour")}:${g("minute")}`;
  if (showDate && showTime) return `${date} ${time}`;
  if (showDate) return date;
  return time;
}

/** @deprecated Prefer formatChatStamp — kept for call sites that always want both. */
export function formatTinyTime(at: number): string {
  return formatChatStamp(at, { date: true, time: true });
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const s = ms / 1000;
  if (s < 10) return `${s.toFixed(1)}s`;
  if (s < 60) return `${Math.round(s)}s`;
  const m = Math.floor(s / 60);
  const rem = Math.round(s % 60);
  return `${m}m ${rem}s`;
}

export function formatIso(at: number): string {
  return new Date(at).toISOString();
}

export function formatContextUsage(tokens?: number, window?: number): string {
  if (tokens == null) return "";
  const used = formatTokenCount(tokens);
  // Vinculum sends contextWindow 0 when the provider has no known limit. Still show accumulated tokens.
  if (window == null || !Number.isFinite(window) || window <= 0) return `${used}/?`;
  return `${used}/${formatTokenCount(window)} (${Math.round((tokens / window) * 100)}%)`;
}

/** Composer footer: `128 chars`. */
export function formatComposerStats(codePoints: number): string {
  return `${codePoints.toLocaleString()} chars`;
}

export function formatTokenCount(n: number): string {
  if (n >= 1000) {
    const rounded = Math.round((n / 1000) * 10) / 10;
    return Number.isInteger(rounded) ? `${rounded}k` : `${rounded.toFixed(1)}k`;
  }
  return String(n);
}

const COMPACTION_REASONS = new Map([
  ["manual", "on request"],
  ["threshold", "automatic"],
  ["overflow", "context was full"],
]);

/** Why the harness compacted the context, in plain words. A reason it adds later shows as it is. */
export function formatCompactionReason(reason: string): string {
  return COMPACTION_REASONS.get(reason) ?? reason;
}
