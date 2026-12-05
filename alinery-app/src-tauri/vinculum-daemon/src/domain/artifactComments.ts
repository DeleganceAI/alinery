// Human review comments on a task's artifacts: the comment, draft and review-pending files, and the prepared
// "address these comments" prompt. Ports alinery-core `artifact_comments.rs` byte for byte where a file is written: the
// comments markdown is what an agent reads, and its hash is what proves the prompt a person sent is the one on disk.
// Everything here is synchronous, so two calls cannot interleave; the files are written atomically.
import { type Dirent, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeAtomic } from "../platform/fs.ts";
import { DomainError } from "../platform/lock.ts";
import { parseSessionMeta } from "../sync/parsers/sessionMeta.ts";
import { artifactFilePath, artifactTextHash, resolveArtifactPath } from "./artifactFiles.ts";
import { artifactsDir, readTaskChecked, safeComponent, sessionsDir, taskDir } from "./taskFiles.ts";
import { checkWorktreeRelPath, worktreeFilePath } from "./worktreeFiles.ts";

export type Comment = {
  id: string;
  artifact: string;
  anchor_id: string;
  anchor_kind: string;
  anchor_label: string;
  anchor_excerpt: string;
  line_start: number;
  line_end: number;
  body: string;
  created_at_ms: number;
  /** The teammate who wrote it on the shared copy; absent on the owner's own comment. */
  author?: string;
};
/** Where a teammate's comment came from: who wrote it and when. */
export type CommentOrigin = { author: string; created_at_ms: number };
/** What a reviewer typed: where in the artifact it is anchored, and the text. */
export type CommentInput = Pick<Comment, "anchor_id" | "anchor_kind" | "anchor_label" | "anchor_excerpt" | "line_start" | "line_end" | "body">;
export type Draft = CommentInput & { artifact: string; artifact_hash: string; updated_at_ms: number; stale: boolean };
export type PendingStatus = { artifact: string; review: string };
export type Snapshot = { artifact: string; review: string; comments_hash: string };
export type Provenance = { type: "artifact_comments"; items: Snapshot[] } | { type: "review_approval"; review_artifact: string };
export type PreparedAction = { text: string; provenance: Provenance };

const refuse = (message: string) => new DomainError("invalid_argument", message);

// A comment target is an artifact name, or `repo:<path>` for a file of the task's worktree. A colon is never valid in an
// artifact name, so the two cannot collide. A worktree file keeps its comment, review and pending files under the task's
// `repo-comments/`, mirroring its path, so commenting never writes into the worktree.
const REPO_TARGET = "repo:";
const repoPathOf = (target: string) => (target.startsWith(REPO_TARGET) ? target.slice(REPO_TARGET.length) : undefined);
/** How a target is named to a person or an agent: the artifact name, or the worktree-relative path. */
export const targetDisplayName = (target: string) => repoPathOf(target) ?? target;

/** The file a target's text is read from. */
function sourcePath(repo: string, slug: string, target: string): string {
  const path = repoPathOf(target);
  return path === undefined ? artifactFilePath(repo, slug, target) : worktreeFilePath(repo, slug, path);
}

/** Where one of a target's comment files lives (its name is the target's stem plus a suffix). */
function sidecarPath(repo: string, slug: string, name: string): string {
  const path = repoPathOf(name);
  if (path === undefined) return artifactFilePath(repo, slug, name);
  if (safeComponent(slug) !== slug) throw refuse(`invalid task slug: ${slug}`);
  return resolveArtifactPath(repo, `.alinery/tasks/${slug}/repo-comments/${path}`);
}

/** The worktree file a `repo:` target stands for, checked; undefined for an artifact target. */
export function repoTargetFile(repo: string, slug: string, target: string): string | undefined {
  const path = repoPathOf(target);
  return path === undefined ? undefined : worktreeFilePath(repo, slug, path);
}

/** The task's `repo-comments/` directory. */
export const repoCommentsDir = (repo: string, slug: string) => join(taskDir(repo, slug), "repo-comments");

/** Every `repo:` target with comments or a pending review, read from the files themselves (links are not followed). */
export function repoCommentTargets(repo: string, slug: string): string[] {
  const found = new Set<string>();
  const walk = (dir: string) => {
    let entries: ReturnType<typeof readdirSync<Dirent>>;
    try {
      entries = readdirSync(dir, { withFileTypes: true }) as never;
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && (entry.name.endsWith(".comments.json") || entry.name.endsWith(".review-pending.json"))) {
        try {
          const target = JSON.parse(readFileSync(path, "utf8"))?.artifact;
          if (typeof target === "string" && repoPathOf(target) !== undefined) found.add(target);
        } catch {
          /* an unreadable file names no target; the next write replaces it */
        }
      }
    }
  };
  walk(repoCommentsDir(repo, slug));
  return [...found].sort(byBytes);
}

/** Checks a target's name without requiring its file to exist. */
function checkTarget(repo: string, slug: string, target: string): void {
  const path = repoPathOf(target);
  if (path === undefined) artifactFilePath(repo, slug, target);
  else checkWorktreeRelPath(path);
}
const COMMENT_LIMITS = { label: 120, excerpt: 500 };
const now = () => Date.now();

/** Rust's `str::lines`: a line ends at `\n` (and drops the `\r` before it); a last line without one keeps what it has. */
function lines(text: string): string[] {
  if (text === "") return [];
  const parts = text.split("\n");
  const last = parts.pop() as string;
  const out = parts.map((p) => (p.endsWith("\r") ? p.slice(0, -1) : p));
  if (last !== "") out.push(last);
  return out;
}

const byBytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
export const clampChars = (value: string, max: number) => [...value].slice(0, max).join("");
export const escapeCommentMarkdown = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/**
 * `artifact_comment_stem`: the name without its extension (a directory part stays). A PDF keeps its extension: it is
 * built from a source that often has its name (`paper.md`, `paper.pdf`), and the two must not share comment files.
 */
export function artifactCommentStem(name: string): string {
  const repoPath = repoPathOf(name);
  if (repoPath !== undefined) return REPO_TARGET + artifactCommentStem(repoPath);
  const slash = name.lastIndexOf("/");
  const file = name.slice(slash + 1);
  const dot = isPdf(file) ? -1 : file.lastIndexOf(".");
  return dot > 0 ? name.slice(0, slash + 1) + file.slice(0, dot) : name;
}

const isPdf = (name: string) => /\.pdf$/i.test(name);
/** The page a comment on a PDF is on, from its anchor (`page:N`, or `<kind>:<detail>@page:N`); a PDF has no lines. */
const pageOf = (anchorId: string) => /(?:^|@)page:(\d+)$/.exec(anchorId)?.[1];

const sidecarName = (artifact: string, suffix: string) => `${artifactCommentStem(artifact)}${suffix}`;
export function commentsJsonName(repo: string, slug: string, artifact: string): string {
  checkTarget(repo, slug, artifact);
  return sidecarName(artifact, ".comments.json");
}
export const commentsMarkdownName = (repo: string, slug: string, artifact: string) => (checkTarget(repo, slug, artifact), sidecarName(artifact, ".comments.md"));
export const reviewPendingName = (repo: string, slug: string, artifact: string) => (checkTarget(repo, slug, artifact), sidecarName(artifact, ".review-pending.json"));

export function draftsPath(repo: string, slug: string): string {
  if (!safeComponent(slug)) throw refuse("invalid task slug");
  return resolveArtifactPath(repo, `.alinery/tasks/${slug}/artifact-comment-drafts.json`);
}

const removeIfExists = (path: string) => rmSync(path, { force: true });

function writeFile(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeAtomic(path, text);
}

// ---- reads -------------------------------------------------------------------------------------------------

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const text = (o: Record<string, unknown>, k: string): string => (typeof o[k] === "string" ? (o[k] as string) : fail(k));
const uint = (o: Record<string, unknown>, k: string, max = Number.MAX_SAFE_INTEGER): number => (typeof o[k] === "number" && Number.isSafeInteger(o[k]) && (o[k] as number) >= 0 && (o[k] as number) <= max ? (o[k] as number) : fail(k));
const fail = (k: string): never => {
  throw new Error(`invalid ${k}`);
};

function parseComment(v: unknown): Comment {
  if (!isObject(v)) return fail("comment");
  return {
    id: text(v, "id"),
    artifact: text(v, "artifact"),
    anchor_id: text(v, "anchor_id"),
    anchor_kind: text(v, "anchor_kind"),
    anchor_label: text(v, "anchor_label"),
    anchor_excerpt: text(v, "anchor_excerpt"),
    line_start: uint(v, "line_start", 2 ** 32 - 1),
    line_end: uint(v, "line_end", 2 ** 32 - 1),
    body: text(v, "body"),
    created_at_ms: uint(v, "created_at_ms"),
    ...(typeof v.author === "string" && v.author !== "" ? { author: v.author } : {}),
  };
}

function parseDraft(v: unknown): Draft {
  if (!isObject(v)) return fail("draft");
  return {
    artifact: text(v, "artifact"),
    anchor_id: text(v, "anchor_id"),
    anchor_kind: text(v, "anchor_kind"),
    anchor_label: text(v, "anchor_label"),
    anchor_excerpt: text(v, "anchor_excerpt"),
    line_start: uint(v, "line_start", 2 ** 32 - 1),
    line_end: uint(v, "line_end", 2 ** 32 - 1),
    body: text(v, "body"),
    artifact_hash: text(v, "artifact_hash"),
    updated_at_ms: uint(v, "updated_at_ms"),
    stale: false,
  };
}

/** The comments of one artifact; an unreadable file is an error, a missing one is none. */
export function loadComments(repo: string, slug: string, artifact: string): Comment[] {
  const path = sidecarPath(repo, slug, commentsJsonName(repo, slug, artifact));
  if (!existsSync(path)) return [];
  try {
    const file = JSON.parse(readFileSync(path, "utf8"));
    if (!isObject(file)) return fail("file");
    uint(file, "version", 2 ** 32 - 1);
    text(file, "artifact");
    if (!Array.isArray(file.comments)) return fail("comments");
    return file.comments.map(parseComment);
  } catch (error) {
    throw new DomainError("failed_precondition", `parse artifact comments ${path}: ${(error as Error).message}`);
  }
}

export function loadDrafts(repo: string, slug: string): Draft[] {
  const path = draftsPath(repo, slug);
  if (!existsSync(path)) return [];
  try {
    const file = JSON.parse(readFileSync(path, "utf8"));
    if (!isObject(file)) return fail("file");
    uint(file, "version", 2 ** 32 - 1);
    if (!Array.isArray(file.drafts)) return fail("drafts");
    return file.drafts.map(parseDraft);
  } catch (error) {
    throw new DomainError("failed_precondition", `parse artifact comment drafts ${path}: ${(error as Error).message}`);
  }
}

/** The hash of an artifact's text now (`artifact_hash_for`); throws when the file cannot be read. */
export function artifactHashFor(repo: string, slug: string, artifact: string): string {
  const path = sourcePath(repo, slug, artifact);
  try {
    // A PDF's bytes are not text: as UTF-8 every invalid byte reads the same, and a rebuilt PDF could hash as the old one.
    return artifactTextHash(readFileSync(path, isPdf(artifact) ? "latin1" : "utf8"));
  } catch (error) {
    throw new DomainError("not_found", `read ${path}: ${(error as Error).message}`);
  }
}

/** The drafts of a task, each marked stale when its artifact changed since the draft was saved. */
export function listDrafts(repo: string, slug: string): Draft[] {
  const hashes = new Map<string, string | undefined>();
  return loadDrafts(repo, slug).map((draft) => {
    if (!hashes.has(draft.artifact)) {
      try {
        hashes.set(draft.artifact, artifactHashFor(repo, slug, draft.artifact));
      } catch {
        hashes.set(draft.artifact, undefined);
      }
    }
    return { ...draft, stale: hashes.get(draft.artifact) !== draft.artifact_hash };
  });
}

export function readArtifactText(repo: string, slug: string, name: string): string {
  const path = sourcePath(repo, slug, name);
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    throw new DomainError("not_found", `read ${path}: ${(error as Error).message}`);
  }
}

// ---- drafts ------------------------------------------------------------------------------------------------

function writeDrafts(repo: string, slug: string, drafts: Draft[]): void {
  const path = draftsPath(repo, slug);
  if (drafts.length === 0) return removeIfExists(path);
  const rows = drafts.map(({ stale: _stale, ...d }) => ({
    artifact: d.artifact,
    anchor_id: d.anchor_id,
    anchor_kind: d.anchor_kind,
    anchor_label: d.anchor_label,
    anchor_excerpt: d.anchor_excerpt,
    line_start: d.line_start,
    line_end: d.line_end,
    body: d.body,
    artifact_hash: d.artifact_hash,
    updated_at_ms: d.updated_at_ms,
  }));
  writeFile(path, JSON.stringify({ version: 1, drafts: rows }, null, 2));
}

export function deleteDraft(repo: string, slug: string, artifact: string, anchorId: string): void {
  checkTarget(repo, slug, artifact);
  writeDrafts(
    repo,
    slug,
    loadDrafts(repo, slug).filter((d) => d.artifact !== artifact || d.anchor_id !== anchorId),
  );
}

/** An empty body deletes the draft; otherwise the draft replaces the one at the same anchor, stamped with the artifact's hash. */
export function saveDraft(repo: string, slug: string, artifact: string, input: CommentInput): void {
  if (input.body === "") return deleteDraft(repo, slug, artifact, input.anchor_id);
  const artifactHash = artifactHashFor(repo, slug, artifact);
  const drafts = loadDrafts(repo, slug).filter((d) => d.artifact !== artifact || d.anchor_id !== input.anchor_id);
  drafts.push({
    ...input,
    artifact,
    anchor_label: clampChars(input.anchor_label, COMMENT_LIMITS.label),
    anchor_excerpt: clampChars(input.anchor_excerpt, COMMENT_LIMITS.excerpt),
    artifact_hash: artifactHash,
    updated_at_ms: now(),
    stale: false,
  });
  drafts.sort((a, b) => byBytes(a.artifact, b.artifact) || a.line_start - b.line_start || a.updated_at_ms - b.updated_at_ms);
  writeDrafts(repo, slug, drafts);
}

// ---- comments ----------------------------------------------------------------------------------------------

/** The attachment an area comment's excerpt names (the app's `areaImageExcerpt`): the picture of what the comment is about. */
const areaImage = (excerpt: string) => /^!\[area\]\(attachments\/([^)/\s]+)\)$/.exec(excerpt.trim())?.[1];

function commentsMarkdown(artifact: string, comments: Comment[], attachments: string): string {
  const stem = artifactCommentStem(artifact);
  const shown = targetDisplayName(artifact);
  let markdown = `# Human comments for ${shown}\n\nGenerated by Alinery from \`${targetDisplayName(stem)}.comments.json\`. Read this file alongside \`${shown}\` before acting on the design.\n`;
  for (const c of comments) {
    const author = c.author ? `- Author: ${escapeCommentMarkdown(c.author)}\n` : "";
    const page = pageOf(c.anchor_id);
    markdown += `\n## Comment ${c.id} — ${escapeCommentMarkdown(c.anchor_label)}\n\n${author}- Anchor: \`${c.anchor_id}\`\n- ${page ? `Page: ${page}` : `Lines: ${c.line_start}-${c.line_end}`}\n\nContext:\n\n`;
    const image = areaImage(c.anchor_excerpt);
    // The excerpt's path is relative to the artifacts directory, not to this file: an agent needs the file itself.
    if (image) markdown += `> A picture of the area the comment is about: \`${join(attachments, image)}\`. Look at it.\n`;
    else for (const line of lines(escapeCommentMarkdown(c.anchor_excerpt))) markdown += `> ${line}\n`;
    markdown += `\n<comment id="${c.id}" line_start="${c.line_start}" line_end="${c.line_end}">\n${escapeCommentMarkdown(c.body)}\n</comment>\n`;
  }
  return markdown;
}

export function writeCommentsMarkdown(repo: string, slug: string, artifact: string, comments: Comment[]): void {
  writeFile(sidecarPath(repo, slug, commentsMarkdownName(repo, slug, artifact)), commentsMarkdown(artifact, comments, join(artifactsDir(repo, slug), "attachments")));
}

/** Adds a comment (the body is trimmed; an empty one is refused), rewrites the comments file and its markdown, and returns every comment of the artifact. */
export function addComment(repo: string, slug: string, artifact: string, input: CommentInput, origin?: CommentOrigin): Comment[] {
  const body = input.body.trim();
  if (body === "") throw refuse("comment body is empty");
  const comments = loadComments(repo, slug, artifact);
  const createdAt = origin?.created_at_ms ?? now();
  let id = `c${createdAt}`;
  for (let suffix = 2; comments.some((c) => c.id === id); suffix++) id = `c${createdAt}_${suffix}`;
  comments.push({
    id,
    artifact,
    anchor_id: input.anchor_id,
    anchor_kind: input.anchor_kind,
    anchor_label: clampChars(input.anchor_label, COMMENT_LIMITS.label),
    anchor_excerpt: clampChars(input.anchor_excerpt, COMMENT_LIMITS.excerpt),
    line_start: input.line_start,
    line_end: input.line_end,
    body,
    created_at_ms: createdAt,
    ...(origin ? { author: origin.author } : {}),
  });
  const page = (c: Comment) => Number(pageOf(c.anchor_id) ?? 0);
  comments.sort((a, b) => a.line_start - b.line_start || page(a) - page(b) || a.created_at_ms - b.created_at_ms);
  writeFile(sidecarPath(repo, slug, commentsJsonName(repo, slug, artifact)), JSON.stringify({ version: 1, artifact, comments }, null, 2));
  writeCommentsMarkdown(repo, slug, artifact, comments);
  return comments;
}

/** Removes one comment not yet sent. The last one takes both files with it, as sending does. An unknown id is a no-op: a retry, or a send, got there first. */
export function deleteComment(repo: string, slug: string, artifact: string, id: string): void {
  const comments = loadComments(repo, slug, artifact);
  const kept = comments.filter((c) => c.id !== id);
  if (kept.length === comments.length) return;
  const jsonPath = sidecarPath(repo, slug, commentsJsonName(repo, slug, artifact));
  if (kept.length === 0) {
    removeIfExists(jsonPath);
    removeIfExists(sidecarPath(repo, slug, commentsMarkdownName(repo, slug, artifact)));
    return;
  }
  writeFile(jsonPath, JSON.stringify({ version: 1, artifact, comments: kept }, null, 2));
  writeCommentsMarkdown(repo, slug, artifact, kept);
}

// ---- review pending ----------------------------------------------------------------------------------------

function nextReviewName(repo: string, slug: string, artifact: string): string {
  const stem = artifactCommentStem(artifact);
  for (let i = 1; i <= 999; i++) {
    const name = `${stem}.review-${String(i).padStart(3, "0")}.md`;
    if (!existsSync(sidecarPath(repo, slug, name))) return name;
  }
  throw refuse(`too many review files for ${artifact}`);
}

function writeReviewPending(repo: string, slug: string, artifact: string, review: string): void {
  const path = sidecarPath(repo, slug, reviewPendingName(repo, slug, artifact));
  sidecarPath(repo, slug, review);
  writeFile(path, JSON.stringify({ version: 1, artifact, review, artifact_hash_at_send: artifactHashFor(repo, slug, artifact), created_at_ms: now() }, null, 2));
}

type PendingFile = { version: number; artifact: string; review: string; artifact_hash_at_send: string; created_at_ms: number };
function readPendingFile(path: string): PendingFile {
  const o = JSON.parse(readFileSync(path, "utf8"));
  if (!isObject(o)) return fail("file");
  return { version: uint(o, "version", 2 ** 32 - 1), artifact: text(o, "artifact"), review: text(o, "review"), artifact_hash_at_send: text(o, "artifact_hash_at_send"), created_at_ms: uint(o, "created_at_ms") };
}

/**
 * The review a person sent for an artifact and has not yet seen answered. A pending mark whose artifact changed since (the
 * agent answered) is removed here, as `artifact_review_pending_status_for` always did, so the answer clears the mark.
 */
export function pendingStatus(repo: string, slug: string, artifact: string): PendingStatus | undefined {
  const path = sidecarPath(repo, slug, reviewPendingName(repo, slug, artifact));
  if (!existsSync(path)) return undefined;
  let pending: PendingFile;
  try {
    pending = readPendingFile(path);
  } catch (error) {
    throw new DomainError("failed_precondition", `parse ${path}: ${(error as Error).message}`);
  }
  if (pending.artifact !== artifact || artifactHashFor(repo, slug, artifact) !== pending.artifact_hash_at_send) {
    removeIfExists(path);
    return undefined;
  }
  return { artifact: pending.artifact, review: pending.review };
}

export function clearPending(repo: string, slug: string, artifact: string): void {
  removeIfExists(sidecarPath(repo, slug, reviewPendingName(repo, slug, artifact)));
}

// ---- prepare, finalize, archive ----------------------------------------------------------------------------

/** The review file already holding exactly this markdown, else the first free `<stem>.review-NNN.md`. */
function preparedReviewName(repo: string, slug: string, artifact: string, markdown: string): string {
  const stem = artifactCommentStem(artifact);
  let firstAvailable: string | undefined;
  for (let i = 1; i <= 999; i++) {
    const name = `${stem}.review-${String(i).padStart(3, "0")}.md`;
    const path = sidecarPath(repo, slug, name);
    if (existsSync(path)) {
      if (readFileSync(path, "utf8") === markdown) return name;
    } else firstAvailable ??= name;
  }
  if (!firstAvailable) throw refuse(`too many review files for ${artifact}`);
  return firstAvailable;
}

/** Writes the comments markdown and its review copy for each artifact and returns the prompt that points an agent at them. */
export function prepareCommentsPrompt(repo: string, slug: string, artifacts: string[]): PreparedAction {
  if (artifacts.length === 0) throw refuse("no artifact comments selected");
  const items: Snapshot[] = [];
  const rows: string[] = [];
  for (const artifact of artifacts) {
    const comments = loadComments(repo, slug, artifact);
    if (comments.length === 0) throw refuse(`no comments to prepare for ${artifact}`);
    writeCommentsMarkdown(repo, slug, artifact, comments);
    const markdown = readFileSync(sidecarPath(repo, slug, commentsMarkdownName(repo, slug, artifact)), "utf8");
    const review = preparedReviewName(repo, slug, artifact, markdown);
    const reviewPath = sidecarPath(repo, slug, review);
    if (!existsSync(reviewPath)) writeFile(reviewPath, markdown);
    items.push({ artifact, review, comments_hash: artifactTextHash(markdown) });
    rows.push(`- \`${targetDisplayName(artifact)}\` → \`${reviewPath}\``);
  }
  const first = items[0];
  const prompt =
    rows.length === 1
      ? `Human review comments were added for \`${targetDisplayName(first.artifact)}\`. Read \`${sidecarPath(repo, slug, first.review)}\`, address each comment in this session, and update \`${targetDisplayName(first.artifact)}\` if the design should change; otherwise explain why no change is needed.`
      : [
          "Human review comments were added for multiple artifacts:",
          rows.join("\n"),
          "",
          "Read each review file alongside its paired artifact, address every comment in this session, and update the corresponding artifact when needed; otherwise explain why no change is needed.",
        ].join("\n");
  // An agent told to update a PDF would try to edit its bytes.
  const built = artifacts.some(isPdf) ? "\n\nA PDF is built from other files: to change it, change its source and build it again." : "";
  return { text: prompt + built, provenance: { type: "artifact_comments", items } };
}

export function validateFinalization(repo: string, slug: string, items: Snapshot[]): void {
  if (items.length === 0) throw refuse("artifact comment provenance is empty");
  for (const item of items) {
    checkTarget(repo, slug, item.artifact);
    const stem = artifactCommentStem(item.artifact);
    const suffix = item.review.startsWith(`${stem}.review-`) && item.review.endsWith(".md") ? item.review.slice(`${stem}.review-`.length, -".md".length) : undefined;
    if (!(suffix !== undefined && /^[0-9]{3}$/.test(suffix))) throw refuse(`invalid prepared review for ${item.artifact}`);
    const path = sidecarPath(repo, slug, item.review);
    let review: string;
    try {
      review = readFileSync(path, "utf8");
    } catch (error) {
      throw new DomainError("not_found", `read ${path}: ${(error as Error).message}`);
    }
    if (artifactTextHash(review) !== item.comments_hash) throw refuse(`prepared review hash mismatch for ${item.artifact}`);
  }
}

/** The prompt went to the agent: mark each artifact's review pending and drop the comments the prompt carried (unless they changed since). */
export function finalizeComments(repo: string, slug: string, items: Snapshot[]): void {
  validateFinalization(repo, slug, items);
  for (const item of items) {
    const pendingPath = sidecarPath(repo, slug, reviewPendingName(repo, slug, item.artifact));
    let finalized = false;
    try {
      const pending = readPendingFile(pendingPath);
      finalized = pending.artifact === item.artifact && pending.review === item.review;
    } catch {
      /* no pending mark yet */
    }
    if (!finalized) writeReviewPending(repo, slug, item.artifact, item.review);
    const markdownPath = sidecarPath(repo, slug, commentsMarkdownName(repo, slug, item.artifact));
    let matches = false;
    try {
      matches = artifactTextHash(readFileSync(markdownPath, "utf8")) === item.comments_hash;
    } catch {
      /* gone */
    }
    if (matches) {
      removeIfExists(sidecarPath(repo, slug, commentsJsonName(repo, slug, item.artifact)));
      removeIfExists(markdownPath);
    }
  }
}

/** Sends the comments as a review file without a session: copies the markdown to the next review name, marks it pending and clears the comments. Returns the review's name. */
export function archiveComments(repo: string, slug: string, artifact: string): string {
  const comments = loadComments(repo, slug, artifact);
  if (comments.length === 0) throw refuse(`no comments to archive for ${artifact}`);
  const markdownName = commentsMarkdownName(repo, slug, artifact);
  const markdownPath = sidecarPath(repo, slug, markdownName);
  if (!existsSync(markdownPath)) writeCommentsMarkdown(repo, slug, artifact, comments);
  const review = nextReviewName(repo, slug, artifact);
  writeFile(sidecarPath(repo, slug, review), readFileSync(markdownPath, "utf8"));
  writeReviewPending(repo, slug, artifact, review);
  removeIfExists(sidecarPath(repo, slug, commentsJsonName(repo, slug, artifact)));
  removeIfExists(markdownPath);
  return review;
}

/** The prompt that asks a review session to approve through its own GitHub capability. */
export function prepareReviewApproval(repo: string, slug: string, reviewArtifact: string): PreparedAction {
  const task = readTaskChecked(repo, slug);
  const path = artifactFilePath(repo, slug, reviewArtifact);
  let st: ReturnType<typeof statSync>;
  try {
    st = statSync(path);
  } catch (error) {
    throw new DomainError("not_found", `read ${path}: ${(error as Error).message}`);
  }
  if (!st.isFile()) throw refuse(`review findings artifact is not a file: ${path}`);
  const resolved = realpathSync(path);
  const prUrl = typeof task.pr_url === "string" ? task.pr_url : "";
  const pr = prUrl === "" ? "PR URL: not set in Alinery task metadata; infer it from the checked-out branch/remote if possible." : `PR URL: ${prUrl}`;
  return {
    text: [
      "Review playbook action: approve this PR through the harness, not through Alinery.",
      pr,
      `Review findings artifact: ${reviewArtifact}`,
      `Review findings path: ${resolved}`,
      "Read the findings artifact. If it contains no blocking work, submit an approving GitHub PR review or comment using your own GitHub capability.",
      "Do not ask Alinery/the local app to call a GitHub approval API; the approval/comment is harness-owned.",
      "After submitting or deciding not to submit, write or update the review-response artifact with the decision and evidence.",
    ].join("\n"),
    provenance: { type: "review_approval", review_artifact: reviewArtifact },
  };
}

/** The session's message went out: finalize what its prompts carried. Everything is checked before anything is changed. */
export function finalizeSessionMessageActions(repo: string, id: string, slug: string, actions: Provenance[]): void {
  const metaPath = join(sessionsDir(repo, slug), `${id}.meta.json`);
  let entity: ReturnType<typeof parseSessionMeta>;
  try {
    entity = parseSessionMeta(readFileSync(metaPath, "utf8"), slug, id);
  } catch (error) {
    throw new DomainError("not_found", `read ${metaPath}: ${(error as Error).message}`);
  }
  if (entity?.value.case !== "session") throw new DomainError("failed_precondition", `parse ${metaPath}`);
  if (entity.value.value.id !== id) throw refuse("session id mismatch");
  for (const action of actions) {
    if (action.type === "artifact_comments") validateFinalization(repo, slug, action.items);
    else artifactFilePath(repo, slug, action.review_artifact);
  }
  for (const action of actions) if (action.type === "artifact_comments") finalizeComments(repo, slug, action.items);
}

export { artifactsDir };
