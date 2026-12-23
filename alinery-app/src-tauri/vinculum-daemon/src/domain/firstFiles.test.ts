import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { git, systemLookup } from "../platform/git.ts";
import { addFirstFiles, listFirstFiles } from "./firstFiles.ts";
import { ensureRepoReady } from "./settings.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function sh(dir: string, ...args: string[]) {
  const r = Bun.spawnSync(["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString()}`);
  return r.stdout.toString().trim();
}

const put = (dir: string, path: string, text = "x") => {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
};

/** A folder with these files in it, set up the way opening it from the setup screen does. */
async function folder(files: string[], beforeOpening: (dir: string) => void = () => {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "alinery-first-files-")));
  dirs.push(dir);
  for (const path of files) put(dir, path);
  sh(dir, "init", "-q", "-b", "main");
  beforeOpening(dir);
  await ensureRepoReady(dir);
  return dir;
}
const NOTHING = { rows: [], packages: [], unlisted: false, unreadable: false };
const committed = (dir: string) => sh(dir, "ls-tree", "-r", "--name-only", "HEAD").split("\n").filter(Boolean);
const rowsOf = async (dir: string) => Object.fromEntries((await listFirstFiles(dir)).rows.map((r) => [r.path, r.reason ?? "ok"]));

test("lists the top level, and gives what should not slip in a row of its own", async () => {
  const dir = await folder(["notes.md", "src/main.ts", "src/lib/a.ts", "src/.env", "src/.env.example", "build/out.log", "node_modules/a/i.js", "web/node_modules/b/i.js", "web/index.html", ".DS_Store"], (d) => {
    put(d, ".gitignore", "build/\n");
    put(d, "movie.mov");
    truncateSync(join(d, "movie.mov"), 50 * 1024 * 1024);
    symlinkSync("/etc/passwd", join(d, "link"));
    put(d, "other/a.txt");
    sh(join(d, "other"), "init", "-q");
  });
  const found = await listFirstFiles(dir);
  expect(await rowsOf(dir)).toEqual({ ".gitignore": "ok", "notes.md": "ok", "src/": "ok", "src/.env": "private", "movie.mov": "large", "web/": "ok", link: "ok", "other/": "repository" });
  expect(found.rows.find((r) => r.path === "src/")).toEqual({ path: "src/", files: 3, bytes: 3, reason: undefined, inside: [".env.example", "lib/a.ts", "main.ts"] });
  expect(found.rows.filter((r) => r.inside.length).map((r) => r.path)).toEqual(["src/", "web/"]);
  expect(found.packages).toEqual(["node_modules"]);
  expect(found.unlisted).toBe(false);
});

test("goes by the name for what may be private, and leaves ordinary files alone", async () => {
  const secret = [
    ...[".env", ".env.local", "prod.env", ".dev.vars", ".npmrc", "prod.tfvars", "id_ed25519", "server.pem", "small.key", "example.com.pem", "ios_dist.p12", "AuthKey_9ABCDEF123.p8", "terraform.tfstate.backup"],
    ...["client_secret_1.json", "credentials", "AWS credentials.txt", "passwords.txt", "Chrome Passwords.csv", "rootkey.csv", "me_accessKeys.csv", "serviceAccountKey.json", "my-service-account.json"],
    ...["my-sample-app-firebase-adminsdk-k3x9z-1a2b.json", "template-service-account.json", "example.com.env"],
    ...["wp-config.php", "local.settings.json", "key.properties", "arduino_secrets.h", "kubeconfig", ".aws/config", ".kube/config"],
  ];
  const plain = [
    ...[".env.example", "example.env", ".env.dist", "secrets.example.toml", "credentials.example.json", "serviceaccount.yaml", "id_rsa.pub", "secrets.ts", "credentials.md", "passwords.tsx"],
    ...["keyboard.txt", "keys.ts", "environment.yml", "gradle.properties", "settings.json", "deck.key"],
  ];
  const dir = await folder([...secret, ...plain], (d) => put(d, "deck.key", "k".repeat(40 * 1024)));
  const rows = await rowsOf(dir);
  for (const path of secret) expect([path, rows[path]]).toEqual([path, "private"]);
  for (const path of plain) expect([path, rows[path]]).toEqual([path, "ok"]);
});

test("adds only the chosen rows, byte for byte, and a task's worktree has them", async () => {
  const odd = "we ird/:(top)[a]*\nb.txt";
  const dir = await folder(["src/main.ts", "src/.env", "skip/me.txt", odd]);
  const before = readFileSync(join(dir, "src/.env"), "utf8");
  await addFirstFiles(dir, ["src/", "we ird/"]);
  expect(sh(dir, "ls-tree", "-r", "-z", "--name-only", "HEAD").split("\0").filter(Boolean)).toEqual(["src/main.ts", odd]);
  expect(sh(dir, "status", "--porcelain").split("\n").sort()).toEqual(["?? .gitignore", "?? skip/", "?? src/.env"]);
  expect(readFileSync(join(dir, "src/.env"), "utf8")).toBe(before);
  sh(dir, "worktree", "add", "-q", join(dir, ".alinery/worktrees/t"), "-b", "t");
  expect(existsSync(join(dir, ".alinery/worktrees/t/src/main.ts"))).toBe(true);
  expect(existsSync(join(dir, ".alinery/worktrees/t/src/.env"))).toBe(false);
  // One time only: the history has files now.
  expect(await listFirstFiles(dir)).toEqual(NOTHING);
  await expect(addFirstFiles(dir, ["skip/"])).rejects.toThrow("already has files");
});

test("a password file that turns up after the list was shown stays out", async () => {
  const dir = await folder(["src/main.ts"]);
  const { rows } = await listFirstFiles(dir);
  put(dir, "src/.env");
  put(dir, "src/new.ts");
  await addFirstFiles(dir, rows.map((r) => r.path));
  expect(committed(dir)).toEqual([".gitignore", "src/main.ts", "src/new.ts"]);
});

test("a private file goes in when it is chosen; a repository inside the folder never does", async () => {
  const dir = await folder([".env"], (d) => {
    put(d, "other/a.txt");
    sh(join(d, "other"), "init", "-q");
  });
  await expect(addFirstFiles(dir, ["other/"])).rejects.toThrow("None of the chosen files");
  await expect(addFirstFiles(dir, ["../outside", "/etc/passwd"])).rejects.toThrow("None of the chosen files");
  await addFirstFiles(dir, [".env", "other/"]);
  expect(committed(dir)).toEqual([".env"]);
});

test("a chosen name is that file only, never a pattern", async () => {
  const dir = await folder(["a*.txt", "ab.txt"]);
  await addFirstFiles(dir, ["a*.txt"]);
  expect(committed(dir)).toEqual(["a*.txt"]);
});

test("a folder with nothing of the person's in it, or with a history, gets no offer", async () => {
  expect((await listFirstFiles(await folder([]))).rows).toEqual([]);
  const dir = await folder(["a.txt"], (d) => {
    sh(d, "add", "a.txt");
    sh(d, "commit", "-qm", "mine");
    put(d, "b.txt");
  });
  expect((await listFirstFiles(dir)).rows).toEqual([]);
  await expect(addFirstFiles(dir, ["b.txt"])).rejects.toThrow("already has files");
  expect(committed(dir)).toEqual(["a.txt"]);
});

test("runs no hook, asks for no signature, needs no identity, and leaves what else was staged", async () => {
  const dir = await folder(["a.txt", "staged.txt"], (d) => {
    sh(d, "add", "staged.txt");
    for (const key of ["user.name", "user.email"]) sh(d, "config", key, "");
    sh(d, "config", "user.useConfigOnly", "true");
    sh(d, "config", "commit.gpgsign", "true");
    sh(d, "config", "gpg.program", "/usr/bin/false");
    for (const hook of ["pre-commit", "commit-msg", "post-commit", "prepare-commit-msg", "post-index-change"]) {
      put(d, `.git/hooks/${hook}`, `#!/bin/sh\ntouch "${d}/hook-ran"\nexit 1\n`);
      chmodSync(join(d, ".git/hooks", hook), 0o755);
    }
  });
  await addFirstFiles(dir, ["a.txt"]);
  expect(committed(dir)).toEqual(["a.txt"]);
  expect(existsSync(join(dir, "hook-ran"))).toBe(false);
  expect(sh(dir, "show", "-s", "--format=%an <%ae>", "HEAD")).toBe("Alinery <alinery@users.noreply.local>");
  expect(sh(dir, "diff", "--cached", "--name-only")).toBe("staged.txt");
});

test("a file Git cannot read stops the add, with nothing committed, and it can be tried again", async () => {
  const dir = await folder(["a.txt", "locked.txt"]);
  chmodSync(join(dir, "locked.txt"), 0o000);
  await expect(addFirstFiles(dir, ["a.txt", "locked.txt"])).rejects.toThrow("locked.txt");
  expect(committed(dir)).toEqual([]);
  chmodSync(join(dir, "locked.txt"), 0o644);
  await addFirstFiles(dir, ["a.txt", "locked.txt"]);
  expect(committed(dir)).toEqual(["a.txt", "locked.txt"]);
});

test("an add that fails leaves nothing staged that was not, and does not undo what was", async () => {
  const dir = await folder(["a.txt", "mine.txt"], (d) => sh(d, "add", "mine.txt"));
  // Git takes this lock last, after the files are staged.
  put(dir, ".git/refs/heads/main.lock", "");
  await expect(addFirstFiles(dir, ["a.txt", "mine.txt"])).rejects.toThrow("main.lock");
  expect(sh(dir, "ls-files", "--cached")).toBe("mine.txt");
  await expect(addFirstFiles(dir, ["mine.txt"])).rejects.toThrow("main.lock");
  expect(sh(dir, "ls-files", "--cached")).toBe("mine.txt");
  rmSync(join(dir, ".git/refs/heads/main.lock"));
  await addFirstFiles(dir, ["a.txt", "mine.txt"]);
  expect(committed(dir)).toEqual(["a.txt", "mine.txt"]);
});

test("an add asked again says whether the files are in", async () => {
  const dir = await folder(["a.txt", "docs/b.txt", "docs/c.txt"]);
  sh(dir, "add", "a.txt", "docs/b.txt");
  sh(dir, "commit", "-qm", "from a terminal");
  await expect(addFirstFiles(dir, ["docs/"])).rejects.toThrow("Add the rest with Git");
  await addFirstFiles(dir, ["a.txt"]);
  expect(sh(dir, "rev-list", "--count", "HEAD")).toBe("2");
});

test("a folder that went away, or a history Git cannot read, is an error and not an empty list", async () => {
  const dir = await folder(["a.txt"]);
  put(dir, ".git/refs/heads/broken", `${"1".repeat(40)}\n`);
  await expect(listFirstFiles(dir)).rejects.toThrow("broken");
  await expect(addFirstFiles(dir, ["a.txt"])).rejects.toThrow("broken");
  rmSync(dir, { recursive: true });
  await expect(listFirstFiles(dir)).rejects.toThrow();
  await expect(addFirstFiles(dir, ["a.txt"])).rejects.toThrow();
});

test("no offer while no branch is checked out", async () => {
  const dir = await folder(["a.txt"]);
  sh(dir, "checkout", "-q", "--detach");
  expect(await listFirstFiles(dir)).toEqual(NOTHING);
});

test("what another git staged while it held the index stays staged", async () => {
  const dir = await folder(["a.txt"]);
  // Stands in for the other git: it lets go of the index right after ours was refused.
  const tool = join(dirname(dir), `${basename(dir)}-git`);
  dirs.push(tool);
  writeFileSync(tool, `#!/bin/sh\ncase " $* " in *" add "*) touch "${dir}/.git/index.lock"; "${Bun.which("git")}" "$@"; code=$?; rm "${dir}/.git/index.lock"; "${Bun.which("git")}" -C "${dir}" add a.txt; exit $code;; esac\nexec "${Bun.which("git")}" "$@"\n`, { mode: 0o755 });
  const before = process.env.ALINERY_GIT_PATH;
  process.env.ALINERY_GIT_PATH = tool;
  try {
    await expect(addFirstFiles(dir, ["a.txt"])).rejects.toThrow("index.lock");
  } finally {
    if (before === undefined) delete process.env.ALINERY_GIT_PATH;
    else process.env.ALINERY_GIT_PATH = before;
  }
  expect(sh(dir, "ls-files", "--cached")).toBe("a.txt");
});

test("two adds at once make one commit, and the other says so", async () => {
  const dir = await folder(["a.txt"]);
  const both = await Promise.allSettled([addFirstFiles(dir, ["a.txt"]), addFirstFiles(dir, ["a.txt"])]);
  expect(both.map((r) => (r.status === "rejected" ? r.reason.message : "added"))).toEqual(["added", "These files are already being added."]);
  expect(sh(dir, "rev-list", "--count", "HEAD")).toBe("2");
});

test("packages staged by hand stay out, and are named", async () => {
  const dir = await folder(["a.txt", "node_modules/a/i.js", "web/.venv/b.py", "notes/venv"], (d) => sh(d, "add", "."));
  expect(await rowsOf(dir)).toEqual({ ".gitignore": "ok", "a.txt": "ok", "notes/": "ok" });
  expect((await listFirstFiles(dir)).packages).toEqual(["node_modules", ".venv"]);
});

test("a task that ran does not end the offer; a history beside this one does", async () => {
  const dir = await folder(["a.txt"]);
  const commit = (message: string) => sh(dir, "commit-tree", "-m", message, sh(dir, "write-tree"));
  sh(dir, "update-ref", "refs/alinery/executions/t/e1", commit("what a run left"));
  expect(await rowsOf(dir)).toMatchObject({ "a.txt": "ok" });
  sh(dir, "update-ref", "refs/heads/other", commit("theirs"));
  expect(await listFirstFiles(dir)).toEqual(NOTHING);
});

test("a name that is not UTF-8 is left out and said, and the rest is still offered", async () => {
  const dir = await folder(["a.txt"]);
  // This disk refuses such a name, so it is put in the index only: Git lists it the same way.
  const blob = sh(dir, "hash-object", "-w", "a.txt");
  const info = Buffer.concat([Buffer.from(`100644 ${blob}\tcaf`), Buffer.from([0xe9]), Buffer.from(".txt\0")]);
  expect(Bun.spawnSync(["git", "-C", dir, "update-index", "-z", "--index-info"], { stdin: info }).exitCode).toBe(0);
  const found = await listFirstFiles(dir);
  expect([found.rows.map((r) => r.path), found.unreadable]).toEqual([[".gitignore", "a.txt"], true]);
  rmSync(join(dir, "a.txt"));
  expect(await listFirstFiles(dir)).toEqual({ ...NOTHING, unlisted: true });
});

test("a folder with too much in it to check is not listed", async () => {
  const dir = await folder(Array.from({ length: 501 }, (_, i) => `f${i}.txt`));
  expect(await listFirstFiles(dir)).toEqual({ ...NOTHING, unlisted: true });
  await expect(addFirstFiles(dir, ["f1.txt"])).rejects.toThrow("added none");
});

test("git stopped by its time limit answers with a code above 128", async () => {
  const dir = await folder([]);
  sh(dir, "config", "alias.wait", "!sleep 1");
  expect((await git(dir, ["wait"], systemLookup(), { timeoutMs: 50 })).code).toBeGreaterThan(128);
});
