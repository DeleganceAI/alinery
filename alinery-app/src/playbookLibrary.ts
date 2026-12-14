// One library, one status vocabulary. Each playbook answers three questions: where it came from (origin), where it
// lives (range), and whether it matches the community copy (state). The Playbooks page reads only this.
import { loopInputWarnings } from "playbook-engine/src/playbook.ts";
import type { CommunityImportRow, CommunitySummary, DownloadStatusRow, NormalizedStep, PlaybookCandidate, PlaybookRef, PublicationLink } from "./types";

/** What a playbook that parses should still be told (the engine's `loopInputWarnings`). Worked out from the step graph
 *  wherever a playbook is shown, never stored, so it follows every change to the file. */
export const playbookWarnings = (steps: NormalizedStep[] | undefined): string[] => (steps ? loopInputWarnings({ steps }).map((w) => w.message) : []);

/** What Copy fix prompt puts on the clipboard: everything an outside AI needs to repair the playbook's warned steps. */
/** `simulated`: the problems are what the Debug view's rollout search saw happen, in place of the warnings. */
export const playbookFixPrompt = (name: string | undefined, warnings: string[], simulated = false): string =>
  [
    `Please fix a problem in my Alinery playbook${name ? ` "${name}"` : ""}.`,
    "",
    simulated ? "The problem. Alinery simulated runs of this playbook on its real scheduler, and this happened:" : "The problem:",
    ...warnings.map((w) => `- ${w}`),
    "",
    "Why it happens: Alinery starts a step as soon as each of its inputs has a file. Inside a loop the files named above are rewritten at different times, so the step starts once with a mix of new and old files, and then starts again when the rest arrive.",
    "",
    "Common causes:",
    "- A step that reviews or decides reads a file and also a second file that was made from the first (for example the evidence and the draft written from it).",
    "- A step reads a file that it rewrites itself, together with a result that is made later from that file.",
    "- A step joins two branches that run side by side, and reads one result file from each.",
    "- A step re-reads a background file (a brief, a plan) that the loop rewrites on every pass, although it only needs it as fixed context.",
    "",
    "Ways to fix the structure. Pick the one that fits what the step is for, and explain your choice to me before you change anything:",
    "- Remove an input the step does not really need. Often the file made last already contains what matters from the earlier one.",
    "- Give the step only the file that is made last in the loop, and make sure the step that writes it includes what the later step needs.",
    "- Have one step write both files, so they always arrive together.",
    "- Move a file that should not change between passes out of the loop, so it is made once.",
    "- For branches that run side by side, have them all write into one collection (a wildcard output) and read it in one merge step with a `complete` input. The engine then waits for every branch.",
    "- Reorder or merge steps so each step in the loop reads from the step just before it.",
    "",
    "Declare every file a step reads as an input. Do not tell a step in its prompt to find a file by name, by path or by which is newest: the engine chooses the files.",
    "",
    "If you have the Alinery MCP tools, read the playbook with alinery_read_playbook and save it with alinery_save_playbook. The reply lists `warnings` until the problem is gone.",
  ].join("\n");

// A playbook's provenance on this disk: shipped with the app, written here (global or in a repo), committed to a repo's
// alinery/playbooks, your published listing with no copy here, or a community download.
export type Origin =
  | { kind: "alinery" } // ships with the app
  | { kind: "local"; scope: "global" | "repo" } // yours, written on this machine
  | { kind: "team" } // committed in alinery/playbooks, changed through git
  | { kind: "published" } // your listing with no copy here
  | { kind: "download"; label: string; id: string };
export type Range = "All repos" | "This repo";
export type LinkState =
  | "builtin" // ships with Alinery
  | "team" // committed in the repository's alinery/playbooks, changed through git
  | "broken" // the definition does not read
  | "yours" // yours, and whether it is published is not known (signed out, or the list failed)
  | "private" // yours, never published
  | "live" // your listing matches this file
  | "changed" // you saved after publishing
  | "remote" // your listing, with no copy on this machine
  | "downloaded" // a download whose listing is not checked yet
  | "synced" // a download, unedited and current
  | "edited" // a download you edited, nothing newer upstream
  | "update" // the author published a newer version
  | "diverged" // edited here, and updated upstream
  | "withdrawn"; // the listing is gone

export type Tone = "dim" | "ok" | "act" | "warn" | "bad";

export type LibraryRow = {
  id: string;
  title: string;
  description: string;
  reference: PlaybookRef | null;
  candidate: PlaybookCandidate | null;
  origin: Origin;
  range: Range | null;
  state: LinkState;
  /** The listing you publish this as: linked when you published it, else matched by key. */
  publication: CommunitySummary | null;
  importRow: CommunityImportRow | null;
  download: DownloadStatusRow | null;
};

export const SIGNAL_STATES = new Set<LinkState>(["update", "changed", "diverged", "withdrawn"]);

export function rangeOf(reference: PlaybookRef): Range {
  return reference.scope === "repo" ? "This repo" : "All repos";
}

export function originLabel(origin: Origin): string {
  switch (origin.kind) {
    case "alinery":
      return "Alinery";
    case "local":
      return origin.scope === "global" ? "Global" : "Repo";
    case "team":
      return "Committed";
    case "published":
      return "Published";
    case "download":
      return `@${origin.label}`;
  }
}

/** The status column's words and tone. */
export function statusOf(row: Pick<LibraryRow, "state" | "publication" | "importRow" | "download">): { label: string; tone: Tone } {
  const have = row.importRow?.importedVersion ?? row.download?.importedVersion;
  const remote = row.download?.remoteVersion;
  switch (row.state) {
    case "builtin":
      return { label: "Built in", tone: "dim" };
    case "team":
      return { label: "Team · read-only", tone: "dim" };
    case "broken":
      return { label: "Can't read", tone: "bad" };
    case "yours":
      return { label: "Yours", tone: "dim" };
    case "private":
      return { label: "Not published", tone: "dim" };
    case "live":
      return { label: `Live · v${row.publication?.version}`, tone: "ok" };
    case "changed":
      return { label: "Changes not published", tone: "act" };
    case "remote":
      return { label: `Live · v${row.publication?.version} · not here`, tone: "dim" };
    case "downloaded":
      return { label: `v${have}`, tone: "dim" };
    case "synced":
      return { label: `v${have} · current`, tone: "ok" };
    case "edited":
      return { label: `Edited · v${have}`, tone: "warn" };
    case "update":
      return { label: `v${have} → v${remote}`, tone: "act" };
    case "diverged":
      return { label: "Edited · update waiting", tone: "warn" };
    case "withdrawn":
      return { label: "Withdrawn by author", tone: "bad" };
  }
}

type Inputs = {
  candidates: PlaybookCandidate[];
  /** The repository's download registry. */
  imports: CommunityImportRow[];
  /** What the community says about each download; null until checked. */
  downloads: DownloadStatusRow[] | null;
  /** Your publications; null when not known (signed out or not loaded). */
  mine: CommunitySummary[] | null;
  /** Which local playbook each of your listings was published from. */
  published: PublicationLink[];
};

// ponytail: a committed playbook is told by its path; a repository that itself sits under some `alinery/playbooks/` would read as Team.
const isTeam = (candidate: PlaybookCandidate) => candidate.source.reference.scope === "repo" && !!candidate.source.path?.includes("/alinery/playbooks/");

export function libraryRows({ candidates, imports, downloads, mine, published }: Inputs): LibraryRow[] {
  const downloadById = new Map((downloads ?? []).map((row) => [row.id, row]));
  const linked = new Set(published.map((link) => link.id));
  const used = new Set<string>();
  const rows: LibraryRow[] = candidates.map((candidate) => {
    const reference = candidate.source.reference;
    const id = `${reference.scope}/${reference.key}`; // playbookRefKey, without shared.tsx's window imports
    const base = {
      id,
      title: candidate.title || reference.key,
      description: candidate.description || "",
      reference,
      candidate,
      range: rangeOf(reference),
      publication: null,
      importRow: null,
      download: null,
    };
    if (reference.scope === "bundled") return { ...base, origin: { kind: "alinery" }, state: candidate.diagnostics.length ? "broken" : "builtin" };
    if (isTeam(candidate)) return { ...base, origin: { kind: "team" }, state: candidate.diagnostics.length ? "broken" : "team" };
    const importRow = imports.find((item) => item.localKey === reference.key && (item.localScope ?? "repo") === reference.scope);
    if (importRow) {
      const download = downloadById.get(importRow.id) ?? null;
      // A download of your own listing is a local copy that tracks the listing, so it reads live or changed like any source
      // and offers Publish again. Only a global copy can be that source; a repository copy never is.
      const publication = reference.scope === "global" ? (mine?.find((item) => item.id === importRow.id) ?? null) : null;
      if (publication) {
        const hash = candidate.body_sha256;
        const state: LinkState = candidate.diagnostics.length ? "broken" : hash !== undefined && hash !== publication.bodySha256 ? "changed" : "live";
        return { ...base, origin: { kind: "download", label: importRow.label, id: importRow.id }, state, importRow, download, publication };
      }
      const edited = download?.locallyEdited ?? importRow.locallyEdited ?? false;
      const state: LinkState = candidate.diagnostics.length
        ? "broken"
        : download?.remoteMissing
          ? "withdrawn"
          : download?.updateAvailable
            ? edited
              ? "diverged"
              : "update"
            : edited
              ? "edited"
              : download && !download.error
                ? "synced"
                : "downloaded";
      return { ...base, origin: { kind: "download", label: importRow.label, id: importRow.id }, state, importRow, download };
    }
    // Only a global playbook is a listing's source. A repository playbook is always unpublished or a copy, so it never claims a
    // listing; the listing shows as remote instead, ready to download globally. A listing published before links were recorded
    // matches by key, and only while no other copy is linked to it.
    const link = reference.scope === "global" ? published.find((item) => item.reference.scope === "global" && item.reference.key === reference.key) : undefined;
    const publication =
      reference.scope !== "global"
        ? null
        : ((link ? mine?.find((item) => item.id === link.id) : mine?.find((item) => item.playbookKey === reference.key && !linked.has(item.id) && !used.has(item.id))) ?? null);
    if (publication) used.add(publication.id);
    const hash = candidate.body_sha256;
    const state: LinkState = candidate.diagnostics.length
      ? "broken"
      : mine === null
        ? "yours"
        : !publication
          ? "private"
          : hash !== undefined && hash !== publication.bodySha256
            ? "changed"
            : "live";
    return { ...base, origin: { kind: "local", scope: reference.scope }, state, publication };
  });
  // Your published playbooks with no copy here, so republishing or downloading your own work starts from the same list.
  for (const publication of mine ?? []) {
    if (used.has(publication.id) || imports.some((item) => item.id === publication.id)) continue;
    rows.push({
      id: `listing:${publication.id}`,
      title: publication.title || publication.playbookKey,
      description: publication.description,
      reference: null,
      candidate: null,
      origin: { kind: "published" },
      range: null,
      state: "remote",
      publication,
      importRow: null,
      download: null,
    });
  }
  return rows;
}

/** `at` is the line's place in the diff, a stable key for rendering. */
export type DiffLine = { at: number; kind: "same" | "del" | "add"; text: string };

/** Line diff of `before` → `after` by longest common subsequence: `del` only in before, `add` only in after.
 * ponytail: O(lines²) memory; a 256 KiB playbook is a few thousand lines, so a Myers diff waits until that hurts. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split("\n");
  const b = after.split("\n");
  const width = b.length + 1;
  const lcs = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) lcs[i * width + j] = a[i] === b[j] ? lcs[(i + 1) * width + j + 1] + 1 : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1]);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const at = out.length;
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push({ at, kind: "same", text: a[i] });
      i++;
      j++;
    } else if (i < a.length && (j === b.length || lcs[(i + 1) * width + j] >= lcs[i * width + j + 1])) out.push({ at, kind: "del", text: a[i++] });
    else out.push({ at, kind: "add", text: b[j++] });
  }
  return out;
}
