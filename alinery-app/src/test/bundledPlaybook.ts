import { readFileSync } from "node:fs";
import { parsePlaybookDocument } from "playbook-engine/src/playbook-md.ts";
import type { PlaybookRef, ScopedPlaybook } from "../types";

export async function bundledPlaybook(reference: PlaybookRef): Promise<ScopedPlaybook> {
  const source_text = readFileSync(`src-tauri/playbooks/${reference.key}/playbook.md`, "utf8");
  const { document, diagnostics } = parsePlaybookDocument(source_text);
  if (!document) throw new Error(JSON.stringify(diagnostics));
  return { source: { reference, path: null }, source_text, definition: document, modified_at_ms: null };
}
