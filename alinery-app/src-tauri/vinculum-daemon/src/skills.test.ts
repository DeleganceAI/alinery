import { mkdtempSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, test } from "bun:test";
import { includedSkills, offeredSkill, skillCatalog } from "./skills.ts";

function skill(dir: string, name: string, body: string) {
  const path = join(dir, "skills", name);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, "SKILL.md"), body);
}

describe("skill catalog", () => {
  const bundle = join(import.meta.dir, "../skills");

  test("bundled skills keep catalog and attribution fields and use valid default keys", () => {
    const skills = includedSkills(bundle);
    const names = new Set(skills.map(({ name }) => name));
    expect(names.size).toBeGreaterThan(0);
    const defaults: string[] = JSON.parse(readFileSync(join(bundle, "included.json"), "utf8")).off_by_default;
    expect(new Set(defaults).size).toBe(defaults.length);
    for (const name of defaults) expect(names.has(name), name).toBe(true);
    const fields = new Set(["name", "description", "disable-model-invocation", "author", "license", "version"]);
    for (const { name, path } of skills) {
      const source = readFileSync(path, "utf8");
      const header = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(source);
      expect(header, path).not.toBeNull();
      const metadata = Bun.YAML.parse(header![1]);
      expect(Object.keys(metadata).filter((key) => !fields.has(key)), path).toEqual([]);
      expect(metadata.name, path).toBe(name);
      expect(metadata.description?.trim(), path).toBeTruthy();
      const disabled = String(metadata["disable-model-invocation"]) === "true";
      expect(offeredSkill(source)?.name, path).toBe(disabled ? undefined : name);
    }
  });

  test("Python helper invocations in the bundled skill guides resolve", async () => {
    for await (const guide of new Bun.Glob("**/*.md").scan({ cwd: bundle })) {
      const text = readFileSync(join(bundle, guide), "utf8");
      for (const [, relative] of text.matchAll(/\bpython(?:3)?\s+(scripts\/[\w./-]+)/g)) {
        const helper = join(bundle, dirname(guide), relative);
        expect(statSync(helper, { throwIfNoEntry: false })?.isFile(), `${guide}: ${relative}`).toBe(true);
      }
    }
  });

  test("offers one valid skill and skips the rest without pasting a body", () => {
    const agent = mkdtempSync(join(tmpdir(), "alinery-skills-"));
    skill(agent, "b-valid", "---\nname: valid-skill\ndescription: Use this one\n---\nSECRET BODY\n");
    skill(agent, "a-blank", "---\nname: missing-description\n---\nSECRET BODY\n");
    skill(agent, "c-hidden", "---\nname: hidden-skill\ndescription: Do not offer\ndisable-model-invocation: true # manual only\n---\nSECRET BODY\n");
    skill(agent, "d-collision", "---\nname: valid-skill\ndescription: Later copy\n---\nSECRET BODY\n");
    const catalog = skillCatalog(agent) ?? "";
    expect(catalog).toContain("valid-skill");
    expect(catalog).toContain("Use this one");
    expect(catalog).toContain(join(agent, "skills", "b-valid", "SKILL.md"));
    expect(catalog).not.toContain("SECRET BODY");
    expect(catalog).not.toContain("missing-description");
    expect(catalog).not.toContain("hidden-skill");
    expect(catalog).not.toContain("Later copy");
    expect(catalog).not.toContain("d-collision");
  });
});
