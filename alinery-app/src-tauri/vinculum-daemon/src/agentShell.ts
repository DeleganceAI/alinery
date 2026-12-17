// What an agent's shell gets beyond the daemon's own environment, so the office skills run on any machine: the bundled
// Python first on PATH, extra Python packages kept per repository, and `bun` (with `node`, `npm` and `npx` as
// fallbacks), `pdftoppm` (drawn by the bundled Python's pypdfium2) and `qpdf` (written on its pypdf) when the machine has
// no such command.
//
// The Python is the runtime's `python/` (scripts/python-runtime/stage.sh), found by `runtimePart`. The shims run this
// executable as the Bun CLI (BUN_BE_BUN=1).
import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { writeAtomic } from "./platform/fs.ts";
import pdftoppm from "./shims/pdftoppm.py" with { type: "text" };
import qpdf from "./shims/qpdf.py" with { type: "text" };

/** A directory of the runtime (`python` or `skills`): beside this executable on an ssh host, or in the runtime the app
 * unpacked for its local daemon (ALINERY_RUNTIME_HOME, `pi_durable::local_runtime_home`). */
export function runtimePart(part: "python" | "skills", execPath: string, env: NodeJS.ProcessEnv): string | undefined {
  const probe = part === "python" ? join("bin", "python3") : "included.json";
  for (const home of [dirname(execPath), env.ALINERY_RUNTIME_HOME]) {
    if (home && existsSync(join(home, part, probe))) return join(home, part);
  }
  return undefined;
}

// ponytail: npm and npx map onto bun's nearest commands; flags bun lacks fail loudly, which beats having no npm at all.
const SHIMS: Record<string, string> = { bun: "", node: "", npm: "", npx: "x" };

/** Writes the shims for this executable once, in a directory named by its path, so daemons of two builds never share one. */
export function writeShims(vinculumDir: string, execPath: string): string {
  const dir = join(vinculumDir, "bin", createHash("sha256").update(execPath).digest("hex").slice(0, 12));
  mkdirSync(dir, { recursive: true });
  for (const [name, sub] of Object.entries(SHIMS)) {
    const script = `#!/bin/sh\nBUN_BE_BUN=1 exec '${execPath.replaceAll("'", "'\\''")}' ${sub}${sub ? " " : ""}"$@"\n`;
    writeAtomic(join(dir, name), script, 0o755);
  }
  // python3 is the bundled one, first on the agent's PATH; -I keeps the working directory's modules out.
  for (const [name, source] of Object.entries({ pdftoppm, qpdf })) {
    writeAtomic(join(dir, `${name}.py`), source);
    writeAtomic(join(dir, name), `#!/bin/sh\nexec python3 -I "$(dirname "$0")/${name}.py" "$@"\n`, 0o755);
  }
  return dir;
}

/** Where the platform keeps LibreOffice's `soffice` off PATH — inside the app on macOS, under Program Files on
 * Windows, which does not put it on PATH — so the skills, which call it by name, find it either way. Windows'
 * copy carries its extension, where the macOS one is the bare name. */
export function libreOfficeDir(platform = process.platform, home = homedir(), env: NodeJS.ProcessEnv = process.env): string | undefined {
  const dirs =
    platform === "darwin"
      ? ["/Applications", join(home, "Applications")].map((apps) => join(apps, "LibreOffice.app", "Contents", "MacOS"))
      : platform === "win32"
        ? [env.ProgramFiles, env["ProgramFiles(x86)"]].filter((root): root is string => Boolean(root)).map((root) => join(root, "LibreOffice", "program"))
        : [];
  return dirs.find((dir) => existsSync(join(dir, platform === "win32" ? "soffice.exe" : "soffice")));
}

/** LibreOffice's `soffice`, looked up now (it may be installed while the daemon runs): on PATH, or where the platform
 * keeps it. */
export function findSoffice(path = process.env.PATH ?? ""): string | undefined {
  const found = whichOn("soffice", path);
  if (found) return found;
  const dir = libreOfficeDir();
  return dir ? join(dir, process.platform === "win32" ? "soffice.exe" : "soffice") : undefined;
}

export function agentShellEnv(o: { python?: string; shims?: string; repo: string; path?: string; libreOffice?: string }): Record<string, string> {
  const userBase = join(o.repo, ".alinery", "python-packages");
  const front = o.python ? [join(o.python, "bin"), join(userBase, "bin")] : [];
  // The shims go last: a real node or bun on the machine wins.
  const parts = [...front, ...(o.path ?? "").split(delimiter).filter(Boolean), ...(o.libreOffice ? [o.libreOffice] : []), ...(o.shims ? [o.shims] : [])];
  return { PATH: parts.join(delimiter), ...(o.python ? { PYTHONUSERBASE: userBase, PIP_DISABLE_PIP_VERSION_CHECK: "1" } : {}) };
}

/** The programs the office skills reach for, found as the agent's shell would find them. */
export const OFFICE_TOOLS = ["python3", "bun", "soffice", "pdftoppm", "qpdf"] as const;

/** What Windows appends to a program's name in a PATH entry (`PATHEXT`), so `soffice` finds `soffice.exe`. */
function windowsNames(name: string, env: NodeJS.ProcessEnv): string[] {
  return (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .filter(Boolean)
    .map((extension) => `${name}${extension.toLowerCase()}`);
}

export function whichOn(name: string, path: string, platform = process.platform, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const names = platform === "win32" ? [name, ...windowsNames(name, env)] : [name];
  for (const dir of path.split(delimiter).filter(Boolean)) {
    for (const candidate of names) {
      try {
        accessSync(join(dir, candidate), constants.X_OK);
        return join(dir, candidate);
      } catch {}
    }
  }
  return undefined;
}
