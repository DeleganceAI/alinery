import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { agentShellEnv, libreOfficeDir, runtimePart, whichOn, writeShims } from "./agentShell.ts";

const temp = () => mkdtempSync(join(tmpdir(), "agent-shell-"));

/** A shim is a `#!/bin/sh` script, which Windows starts from the agent's shell rather than by CreateProcess. */
const agentBash = process.platform === "win32" ? whichOn("bash", process.env.PATH ?? "") : undefined;
function fakePython(home: string) {
  mkdirSync(join(home, "bin"), { recursive: true });
  writeFileSync(join(home, "bin", "python3"), "");
}

test("the runtime beside the executable wins over the one the app unpacked", () => {
  const dir = temp();
  fakePython(join(dir, "python"));
  fakePython(join(dir, "unpacked", "python"));
  mkdirSync(join(dir, "unpacked", "skills"));
  writeFileSync(join(dir, "unpacked", "skills", "included.json"), "{}");
  const env = { ALINERY_RUNTIME_HOME: join(dir, "unpacked") };
  expect(runtimePart("python", join(dir, "daemon"), env)).toBe(join(dir, "python"));
  expect(runtimePart("skills", join(dir, "daemon"), env)).toBe(join(dir, "unpacked", "skills"));
  expect(runtimePart("python", join(dir, "nowhere", "daemon"), env)).toBe(join(dir, "unpacked", "python"));
  expect(runtimePart("python", join(dir, "nowhere", "daemon"), {})).toBeUndefined();
});

test("Python goes first on PATH, the shims last, and extra packages stay in the repository", () => {
  const env = agentShellEnv({ python: "/rt/python", shims: "/v/bin/abc", repo: "/repo", path: ["/usr/bin", "/bin"].join(delimiter) });
  expect(env.PATH).toBe([join("/rt/python", "bin"), join("/repo", ".alinery", "python-packages", "bin"), "/usr/bin", "/bin", "/v/bin/abc"].join(delimiter));
  expect(env.PYTHONUSERBASE).toBe(join("/repo", ".alinery", "python-packages"));
  expect(agentShellEnv({ repo: "/repo", path: "/usr/bin" })).toEqual({ PATH: "/usr/bin" });
});

test.skipIf(process.platform === "win32" && !agentBash)("the shims run this executable as bun", () => {
  const dir = temp();
  const shims = writeShims(dir, process.execPath);
  const run = (name: string, ...args: string[]) => (agentBash ? execFileSync(agentBash, [join(shims, name), ...args], { encoding: "utf8" }) : execFileSync(join(shims, name), args, { encoding: "utf8" }));
  expect(run("bun", "--version").trim()).toBe(Bun.version);
  expect(run("node", "-e", "console.log(6 * 7)").trim()).toBe("42");
});

test("tools are found on PATH as the shell would, by name and by extension", () => {
  const dir = temp();
  mkdirSync(join(dir, "a"));
  mkdirSync(join(dir, "b"));
  writeFileSync(join(dir, "b", "qpdf"), "#!/bin/sh\n", { mode: 0o755 });
  expect(whichOn("qpdf", [join(dir, "a"), join(dir, "b")].join(delimiter))).toBe(join(dir, "b", "qpdf"));
  expect(whichOn("soffice", join(dir, "a"))).toBeUndefined();
  if (process.platform === "win32") {
    // There is no exec bit to look for, so the extension is what a bare name has to reach.
    writeFileSync(join(dir, "a", "soffice.exe"), "");
    expect(whichOn("soffice", join(dir, "a"))).toBe(join(dir, "a", "soffice.exe"));
  } else {
    writeFileSync(join(dir, "a", "qpdf"), "", { mode: 0o644 });
    expect(whichOn("qpdf", [join(dir, "a"), join(dir, "b")].join(delimiter))).toBe(join(dir, "b", "qpdf"));
  }
});

test("LibreOffice's folder is found where the platform keeps it", () => {
  const dir = temp();
  const app = join(dir, "Applications", "LibreOffice.app", "Contents", "MacOS");
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, "soffice"), "");
  // The system /Applications copy wins over the user's, so on a Mac that has one it is the answer.
  const system = "/Applications/LibreOffice.app/Contents/MacOS";
  expect(libreOfficeDir("darwin", dir)).toBe(existsSync(join(system, "soffice")) ? system : app);
  expect(libreOfficeDir("linux", dir)).toBeUndefined();
  const programFiles = join(dir, "Program Files");
  mkdirSync(join(programFiles, "LibreOffice", "program"), { recursive: true });
  writeFileSync(join(programFiles, "LibreOffice", "program", "soffice.exe"), "");
  expect(libreOfficeDir("win32", dir, { ProgramFiles: programFiles })).toBe(join(programFiles, "LibreOffice", "program"));
  expect(libreOfficeDir("win32", dir, {})).toBeUndefined();
});

// Needs the runtime's Python (pypdfium2): beside this executable or at ALINERY_RUNTIME_HOME, which the app sets.
const runtimePython = runtimePart("python", process.execPath, process.env);
test.skipIf(!runtimePython)("the pdftoppm shim draws pages under poppler's names, and refuses an option it lacks", () => {
  const dir = temp();
  const shims = writeShims(dir, process.execPath);
  const env = { ...process.env, ...agentShellEnv({ python: runtimePython, shims, repo: dir, path: "/usr/bin:/bin" }) };
  const run = (...args: string[]) => execFileSync("pdftoppm", args, { cwd: dir, env, encoding: "utf8", stdio: "pipe" });
  execFileSync("python3", ["-I", "-c", "import pypdfium2 as p, sys\nd = p.PdfDocument.new()\nfor _ in range(12): d.new_page(200, 100)\nd.save(sys.argv[1])", "deck.pdf"], { cwd: dir, env });
  run("-jpeg", "-r", "36", "-f", "9", "-l", "10", "deck.pdf", "slide");
  run("-png", "-scale-to", "400", "-f", "2", "-singlefile", "deck.pdf", "one");
  expect(readdirSync(dir).filter((n) => /\.(jpg|png)$/.test(n)).sort()).toEqual(["one.png", "slide-09.jpg", "slide-10.jpg"]);
  expect(() => run("-cropbox", "deck.pdf", "x")).toThrow("-cropbox is not supported");
});

test.skipIf(!runtimePython)("the qpdf shim merges, picks, rotates, splits and encrypts as the skills show, and names real qpdf for the rest", () => {
  const dir = temp();
  const shims = writeShims(dir, process.execPath);
  const env = { ...process.env, ...agentShellEnv({ python: runtimePython, shims, repo: dir, path: "/usr/bin:/bin" }) };
  const run = (...args: string[]) => execFileSync("qpdf", args, { cwd: dir, env, encoding: "utf8", stdio: "pipe" });
  const py = (code: string) => execFileSync("python3", ["-I", "-c", code], { cwd: dir, env, encoding: "utf8" }).trim();
  // Each page carries its own width (100 + its number; b.pdf's from 151) so the page order can be read back.
  py("from pypdf import PdfWriter\nfor name, n, base in (('a.pdf', 10, 100), ('b.pdf', 3, 150)):\n w = PdfWriter()\n for i in range(n): w.add_blank_page(base + i + 1, 100)\n w.write(name)");
  const widths = (file: string) => py(`from pypdf import PdfReader\nprint(' '.join(str(int(p.mediabox.width) - 100) for p in PdfReader('${file}').pages))`);
  run("--empty", "--pages", "a.pdf", "b.pdf", "--", "merged.pdf");
  expect(widths("merged.pdf")).toBe("1 2 3 4 5 6 7 8 9 10 51 52 53");
  run("a.pdf", "--pages", "a.pdf", "1,3-5,8,10-z", "--", "picked.pdf");
  expect(widths("picked.pdf")).toBe("1 3 4 5 8 10");
  run("--empty", "--pages", "a.pdf", "z-9", "b.pdf", "r1", "--", "mixed.pdf");
  expect(widths("mixed.pdf")).toBe("10 9 53");
  run("a.pdf", "rotated.pdf", "--rotate=+90:1");
  expect(py("from pypdf import PdfReader\nprint([p.rotation for p in PdfReader('rotated.pdf').pages][:2])")).toBe("[90, 0]");
  run("--split-pages=3", "a.pdf", "group_%02d.pdf");
  expect(readdirSync(dir).filter((n) => n.startsWith("group_")).sort()).toEqual(["group_01-03.pdf", "group_04-06.pdf", "group_07-09.pdf", "group_10-10.pdf"]);
  run("--encrypt", "u", "o", "256", "--print=none", "--", "a.pdf", "locked.pdf");
  expect(run("--show-encryption", "locked.pdf")).toContain("print: not allowed");
  run("--password=u", "--decrypt", "locked.pdf", "open.pdf");
  expect(run("--show-encryption", "open.pdf")).toContain("File is not encrypted");
  expect(() => run("--check", "a.pdf")).toThrow("brew install qpdf");
  expect(() => run("a.pdf", "a.pdf")).toThrow("must not be one of the inputs");
});
