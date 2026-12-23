// The files that were in a folder before it had a Git history: list them for the person to check, then commit the ones they chose.
// A task's worktree is cut from HEAD, so until then it cannot see them.
import { lstatSync, type Stats } from "node:fs";
import { basename, join } from "node:path";
import { git, systemLookup } from "../platform/git.ts";
import { DomainError } from "../platform/lock.ts";
import { gitIdentityArgs } from "./gitActions.ts";

export type FirstFileRow = { path: string; files: number; bytes: number; reason?: "private" | "large" | "repository"; inside: string[] };
export type FirstFiles = { rows: FirstFileRow[]; packages: string[]; unlisted: boolean; unreadable: boolean };

/** More than this is not a list a person can check, and usually a home folder picked by mistake. */
const FILE_CAP = 20_000;
const ROW_CAP = 500;
const LIST_MS = 10_000;
/** 20,000 small files take about 20 seconds; this only ends an add that is stuck, on a disk that went away for one. */
const ADD_MS = 10 * 60_000;
/** GitHub warns about a file from here on. */
const LARGE_FILE = 50 * 1024 * 1024;
/** Every task's worktree is a full copy. */
const LARGE_FOLDER = 1024 * 1024 * 1024;

/** shortcut: the common folders that tools fill; add a name when a real project shows another. */
const PACKAGES = ["node_modules", ".venv", "venv", "__pycache__", ".tox", ".terraform", ".next"];
const packageFlags = PACKAGES.map((name) => `--exclude=${name}/`);

const PRIVATE_FOLDERS = [".ssh", ".aws", ".gnupg", ".kube"];
/** What only ever holds a key, or in Terraform's state every secret of a deployment. */
const KEY_FILE = /.\.(pem|key|p8|p12|pfx|jks|keystore|kdbx|ppk|tfstate(\..+)?)$/i;
const PRIVATE_NAME = new RegExp(
  `^(${[
    String.raw`\.env(\..+)?|.+\.env|\.envrc|\.dev\.vars(\..+)?|.+\.tfvars(\.json)?`,
    String.raw`\.netrc|\.npmrc|\.pypirc|\.htpasswd|\.pgpass|\.git-credentials|\.vault_pass|credentials|id_(rsa|dsa|ecdsa|ed25519)(_.+)?`,
    String.raw`wp-config\.php|kubeconfig(\.ya?ml)?|arduino_secrets\.h|local\.settings\.json|key(store)?\.properties`,
    // Only as JSON: `helm create` writes a harmless serviceaccount.yaml.
    String.raw`(.*[-_. ])?service[-_]?account([-_]?key)?([-_. ].*)?\.json`,
    String.raw`(.*[-_. ])?(credentials?|secrets?|passwords?|accesskeys|rootkey|firebase-adminsdk)([-_. ].*)?\.(json|ya?ml|toml|ini|txt|csv)`,
  ].join("|")})$`,
  "i",
);
/** At the end only: Firebase starts a real key's name with the project's, which can be `my-sample-app`. */
const PLACEHOLDER_NAME = /(^|[-_.])(example|sample|template)(\.[^.]+)?$|\.dist$/i;

function isPrivate(path: string, bytes: number): boolean {
  const name = basename(path);
  if (path.split("/").some((part) => PRIVATE_FOLDERS.includes(part))) return true;
  // Keynote saves decks as `.key` too, and no private key is this big.
  if (KEY_FILE.test(name)) return !/\.key$/i.test(name) || bytes < 32 * 1024;
  return PRIVATE_NAME.test(name) && !PLACEHOLDER_NAME.test(name);
}

const failed = (message: string) => new DomainError("failed_precondition", message);

/** A question to Git. A folder or disk that went away is an error, never an empty answer. */
async function ask(repo: string, args: string[]): Promise<string> {
  const r = await git(repo, args, systemLookup(), { timeoutMs: LIST_MS });
  if (r.code !== 0) throw failed(r.stderr.trim() || "Git did not answer.");
  return r.stdout;
}

/**
 * One commit in the whole repository, with nothing in it: the starter commit `ensureInitialCommit` makes, or one like it. What a
 * task's run left is kept under `refs/alinery/` and is not history of theirs.
 * With no branch checked out it does not count: a commit made there leaves the folder on the next checkout.
 * shortcut: a task that committed on its own branch ends the offer; look at that branch's parent if people ask for it back.
 */
async function historyIsEmpty(repo: string): Promise<boolean> {
  const commits = await ask(repo, ["rev-list", "--max-count=2", "--exclude=refs/alinery/*", "--all", "HEAD"]);
  if (commits.trim().split("\n").length !== 1 || (await ask(repo, ["ls-tree", "HEAD"])) !== "") return false;
  return (await ask(repo, ["rev-parse", "--abbrev-ref", "HEAD"])).trim() !== "HEAD";
}

type Found = { rows: Map<string, FirstFileRow & { paths: string[] }>; packages: Set<string>; unreadable: boolean };

/** The rows, each with the files adding it would commit. Null: too many to list, or too slow. */
async function scan(repo: string): Promise<Found | null> {
  const listed = await git(repo, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--exclude=.DS_Store", ...packageFlags], systemLookup(), { timeoutMs: LIST_MS });
  if (listed.code > 128) return null;
  if (listed.code !== 0) throw failed(`git ls-files failed: ${listed.stderr.trim()}`);
  const found: Found = { rows: new Map(), packages: new Set(), unreadable: false };
  const { rows } = found;
  const paths = [...new Set(listed.stdout.split("\0"))].filter((path) => {
    // `--exclude` does not hold back what a `git add .` by hand already staged.
    const folder = path.split("/").slice(0, -1).find((part) => PACKAGES.includes(part));
    if (folder) found.packages.add(folder);
    return path !== "" && !folder && !path.startsWith(".alinery/");
  });
  if (paths.length > FILE_CAP) return null;

  for (const path of paths) {
    let stat: Stats;
    try {
      stat = lstatSync(join(repo, path));
    } catch {
      // Gone since git listed it, or its name is not UTF-8 and what was decoded is not its name.
      if (path.includes("\uFFFD")) found.unreadable = true;
      continue;
    }
    // Git lists a folder only when it is a repository of its own. Adding it would record a commit id and none of its files.
    const reason = stat.isDirectory() ? "repository" : isPrivate(path, stat.size) ? "private" : stat.size >= LARGE_FILE ? "large" : undefined;
    const slash = path.indexOf("/");
    const key = reason || slash < 0 ? path : path.slice(0, slash + 1);
    const row = rows.get(key) ?? { path: key, files: 0, bytes: 0, reason, inside: [], paths: [] };
    rows.set(key, row);
    row.paths.push(path);
    if (key !== path) row.inside.push(path.slice(key.length));
    row.files += 1;
    row.bytes += stat.isDirectory() ? 0 : stat.size;
  }
  if (rows.size > ROW_CAP) return null;
  for (const row of rows.values()) if (row.bytes >= LARGE_FOLDER) row.reason ??= "large";
  return found;
}

export async function listFirstFiles(repo: string): Promise<FirstFiles> {
  const nothing = { rows: [], packages: [], unlisted: false, unreadable: false };
  if (!(await historyIsEmpty(repo))) return nothing;
  const found = await scan(repo);
  if (!found) return { ...nothing, unlisted: true };
  // Opening the project wrote `.gitignore`; alone it is not a file of theirs.
  if ([...found.rows.keys()].every((path) => path === ".gitignore")) return { ...nothing, unlisted: found.unreadable };
  const packages = await git(repo, ["ls-files", "-z", "--others", "--ignored", "--directory", ...packageFlags], systemLookup(), { timeoutMs: LIST_MS });
  for (const path of packages.stdout.split("\0")) found.packages.add(basename(path));
  return {
    rows: [...found.rows.values()].map(({ paths: _, ...row }) => row),
    packages: PACKAGES.filter((name) => found.packages.has(name)),
    unlisted: false,
    unreadable: found.unreadable,
  };
}

const adding = new Set<string>();

/**
 * Commit the chosen rows. The folder is listed again here, so a password file that turned up since the person looked has a row
 * they did not choose and stays out. Hooks and signing are off: this can run before anyone could answer a prompt. What the person
 * had staged and did not choose stays staged; a chosen file goes in as it is on disk, whatever version of it was staged.
 */
export async function addFirstFiles(repo: string, chosen: string[]): Promise<void> {
  if (adding.has(repo)) throw failed("These files are already being added.");
  adding.add(repo);
  try {
    const empty = await historyIsEmpty(repo);
    const found = await scan(repo);
    if (!found) throw failed("Alinery could not list the files here again, so it added none.");
    const paths = chosen.flatMap((path) => {
      const row = found.rows.get(path);
      return row && row.reason !== "repository" ? row.paths : [];
    });
    if (paths.length === 0) throw new DomainError("invalid_argument", "None of the chosen files are here any more.");
    if (!empty) {
      // Asked again because the first answer was lost: say whether they went in.
      const inHistory = new Set((await ask(repo, ["ls-tree", "-r", "-z", "--name-only", "HEAD"])).split("\0"));
      if (paths.every((path) => inHistory.has(path))) return;
      throw failed("This project already has files in its Git history. Add the rest with Git.");
    }
    const run = async (args: string[], on = paths, timeoutMs = ADD_MS) => {
      const whole = ["--literal-pathspecs", "-c", "core.hooksPath=/dev/null", ...args, "--pathspec-from-file=-", "--pathspec-file-nul"];
      const r = await git(repo, whole, systemLookup(), { input: on.join("\0"), timeoutMs });
      if (r.code > 128) throw failed("Git stopped before it had added them.");
      if (r.code !== 0) throw failed(r.stderr.trim() || r.stdout.trim() || `git exited with ${r.code}`);
    };
    const staged = new Set((await ask(repo, ["ls-files", "-z", "--cached"])).split("\0"));
    try {
      await run(["add"]);
      await run([...(await gitIdentityArgs(repo)), "commit", "--quiet", "--no-gpg-sign", "-m", "Add existing files"]);
    } catch (e) {
      // Leave nothing staged that was not. With no paths at all, `reset` would take out what they had staged too.
      // When another git held the index, ours staged nothing, and what is there now is what that one staged.
      const ours = String(e).includes("index.lock") ? [] : paths.filter((path) => !staged.has(path));
      if (ours.length) await run(["reset", "--quiet"], ours, LIST_MS).catch(() => {});
      throw e;
    }
  } finally {
    adding.delete(repo);
  }
}
