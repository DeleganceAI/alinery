import { expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { artifactsDir, relatedLinkName, relatedLinksDir, syncRelatedLinks } from "./taskFiles.ts";

test("related tasks are linked into the task, and only links are removed", () => {
  const repo = mkdtempSync(join(tmpdir(), "related-"));
  const other = mkdtempSync(join(tmpdir(), "related-other-"));
  try {
    const theirArtifacts = artifactsDir(other, "their-task");
    mkdirSync(theirArtifacts, { recursive: true });
    writeFileSync(join(theirArtifacts, "01-plan.md"), "theirs");
    mkdirSync(artifactsDir(repo, "my-task"), { recursive: true });
    // Something the user left in `related/`, which is not ours to remove.
    const dir = relatedLinksDir(repo, "my-task");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "keep.md"), "keep");

    const link = join(dir, relatedLinkName(other, "their-task"));
    syncRelatedLinks(repo, "my-task", [{ repo_path: other, slug: "their-task", name: "" }]);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(link, "01-plan.md"), "utf8")).toBe("theirs");

    syncRelatedLinks(repo, "my-task", []);
    expect(existsSync(link)).toBe(false);
    expect(existsSync(join(dir, "keep.md"))).toBe(true);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(other, { recursive: true, force: true });
  }
});
