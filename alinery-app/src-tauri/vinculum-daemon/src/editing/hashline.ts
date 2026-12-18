/** Hashline anchors. Nothing is stored: a tag is recomputed from the line whenever it is needed. */

const FNV_OFFSET = 2166136261;
const FNV_PRIME = 16777619;
const TAG_SPACE = 46656;
const LINE_ANCHOR = /^[1-9][0-9]*#[0-9a-z]{3}$/;

/** 3-character base-36 tag: FNV-1a of the line's UTF-8 with trailing whitespace removed. */
export function lineTag(line: string): string {
  const bytes = new TextEncoder().encode(line.trimEnd());
  let hash = FNV_OFFSET;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, FNV_PRIME) >>> 0;
  return (hash % TAG_SPACE).toString(36).padStart(3, "0");
}

/** `<n>#<h>|<text>`. `n` is the 1-indexed line in the file; `|` is followed by the exact line text. */
export function formatLine(n: number, text: string): string {
  return `${n}#${lineTag(text)}|${text}`;
}

export type ParsedAnchor = { kind: "line"; line: number; tag: string } | { kind: "top" } | { kind: "error" };

/** A line anchor is `n#h`. The exact string `"0"` is the top insert point. Anything else does not parse. */
export function parseAnchor(value: string): ParsedAnchor {
  if (value === "0") return { kind: "top" };
  if (!LINE_ANCHOR.test(value)) return { kind: "error" };
  const hash = value.indexOf("#");
  return { kind: "line", line: Number(value.slice(0, hash)), tag: value.slice(hash + 1) };
}

/** `""` is no lines. `"\n"` is one empty line. Otherwise split on `\n`, so `"a\n"` is `["a", ""]`. */
export function splitLines(content: string): string[] {
  if (content === "") return [];
  if (content === "\n") return [""];
  return content.split("\n");
}
