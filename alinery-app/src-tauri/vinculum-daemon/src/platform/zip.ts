// The one place the daemon runs the host's Info-ZIP `zip` and `unzip`: no zip library in TypeScript, because
// a library that writes no zip64 caps an archive at 4 GiB or 65,535 entries, and the host's tool does not. Every spawn
// here has an argument vector, never a shell, so a file name is never parsed by one.
//
// Windows has neither tool, and its `tar.exe` cannot append to an archive, so the same operations run on .NET's ZipFile
// through PowerShell: one fixed script, with the paths as single-quoted literals (a doubled quote is the only escape
// there) and the file list on stdin. It reads the external attributes Info-ZIP writes, so a symlink entry is refused too.
import { rmSync } from "node:fs";
import { basename, dirname } from "node:path";

export type ToolResult = { code: number; stdout: string; stderr: string };

/** What a missing tool says, with the hint the setup probe gives for git: the person installs it where the daemon runs. */
function missing(tool: string): Error {
  return new Error(`${tool} is not installed on the machine this repository lives on; install it there (for example \`apt install ${tool}\` or \`brew install ${tool}\`) and try again`);
}

async function run(tool: "zip" | "unzip", args: string[], options: { cwd?: string; input?: string } = {}): Promise<ToolResult> {
  let child: Bun.Subprocess<"ignore" | "pipe", "pipe", "pipe">;
  try {
    child = Bun.spawn([tool, ...args], {
      cwd: options.cwd,
      stdin: options.input === undefined ? "ignore" : new Blob([options.input]),
      stdout: "pipe",
      stderr: "pipe",
    }) as never;
  } catch {
    throw missing(tool);
  }
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { code, stdout, stderr };
}

const fail = (what: string, r: ToolResult) => new Error(`${what}: ${r.stderr.trim() || r.stdout.trim() || `exit ${r.code}`}`);

const isWindows = process.platform === "win32";

/** A PowerShell single-quoted literal: the only escape is a doubled quote. */
const psLit = (s: string) => `'${s.replaceAll("'", "''")}'`;

/** `Add-Type` and a UTF-8 stdout, because PowerShell 5.1 otherwise writes its redirected output in the OEM code page. */
const PS_PRELUDE = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# A redirected stderr gets PowerShell's error records as CLIXML, so the message is written here instead.
trap { [Console]::Error.WriteLine($_.Exception.Message); exit 1 }
Add-Type -AssemblyName System.IO.Compression.FileSystem
$utf8 = New-Object System.Text.UTF8Encoding($false)
$out = New-Object System.IO.StreamWriter([System.Console]::OpenStandardOutput(), $utf8)
$out.NewLine = [string][char]10

`;

/** The entry's type, as `unzip -Z`'s first column: the unix mode is the high half of the external attributes, and a
 * DOS-made entry carries none, where a name ending in `/` is the only thing that says directory. */
const PS_ENTRY_TYPE = `function EntryType($e) {
  $mode = ($e.ExternalAttributes -shr 16) -band 0xFFFF
  switch ($mode -shr 12) {
    0xA { return 'l' }
    0x4 { return 'd' }
    0x1 { return 'p' }
    0x2 { return 'c' }
    0x6 { return 'b' }
    0xC { return 's' }
  }
  if ($mode -eq 0 -and $e.FullName.EndsWith('/')) { return 'd' }
  return '-'
}
`;

/** Run a PowerShell script with no argument vector at all: the script is base64 and the names arrive on stdin, so no
 * file name is ever parsed by a shell. */
async function ps(script: string, input?: string): Promise<ToolResult> {
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const child = Bun.spawn(["powershell", "-NoProfile", "-NonInteractive", "-EncodedCommand", encoded], {
    stdin: input === undefined ? "ignore" : new Blob([input]),
    stdout: "pipe",
    stderr: "pipe",
  }) as Bun.Subprocess<"ignore" | "pipe", "pipe", "pipe">;
  const [stdout, stderr, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { code, stdout, stderr };
}

/** Create the archive, or add to it: the names arrive one per line, relative to `base`, as `zip -@` takes them. */
async function psAdd(archive: string, base: string, names: string[]): Promise<ToolResult> {
  return ps(
    `${PS_PRELUDE}$mode = if (Test-Path -LiteralPath ${psLit(archive)}) { 'Update' } else { 'Create' }
$zip = [System.IO.Compression.ZipFile]::Open(${psLit(archive)}, $mode)
$base = ${psLit(base)}
foreach ($n in [Console]::In.ReadToEnd().Split([char]10)) {
  if ($n -eq '') { continue }
  $file = Join-Path $base $n
  if (Test-Path -LiteralPath $file -PathType Leaf) {
    [void][System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $file, $n)
  }
}
$zip.Dispose()`,
    `${names.join("\n")}\n`,
  );
}

/**
 * `zip -q -X -D -nw <archive> -@` with its cwd at `base` and `names` on stdin: each name is added as written, relative to
 * `base`, with no directory entries, no extra attributes and no wildcard handling. A name that has vanished since it was
 * listed is a warning, not a failure (a session's file moving while a backup runs is normal): zip exits 0 for it, and 12 or
 * 18 when nothing was left to add or a file could not be read, which is the same thing here.
 */
export async function zipAdd(archive: string, base: string, names: string[]): Promise<void> {
  if (names.length === 0) return;
  if (isWindows) {
    const r = await psAdd(archive, base, names);
    if (r.code !== 0) throw fail("zip", r);
    return;
  }
  const r = await run("zip", ["-q", "-X", "-D", "-nw", archive, "-@"], { cwd: base, input: `${names.join("\n")}\n` });
  if (r.code !== 0 && r.code !== 12 && r.code !== 18) throw fail("zip", r);
}

/** `zip -q -j -X <archive> <file>`: the file at the archive's root, whatever directory it came from. */
export async function zipAddRoot(archive: string, file: string): Promise<void> {
  if (isWindows) {
    const r = await psAdd(archive, dirname(file), [basename(file)]);
    if (r.code !== 0) throw fail("zip", r);
    return;
  }
  const r = await run("zip", ["-q", "-j", "-X", archive, file]);
  if (r.code !== 0) throw fail("zip", r);
}

/** One entry's bytes as text (`unzip -p`). */
export async function unzipText(archive: string, entry: string): Promise<string> {
  if (isWindows) {
    const r = await ps(`${PS_PRELUDE}$zip = [System.IO.Compression.ZipFile]::OpenRead(${psLit(archive)})
$e = $zip.GetEntry(${psLit(entry)})
if ($null -eq $e) { throw 'no such entry' }
$s = $e.Open()
$s.CopyTo([Console]::OpenStandardOutput())
$s.Dispose()
$zip.Dispose()`);
    if (r.code !== 0) throw fail(`${archive}: ${entry}`, r);
    return r.stdout;
  }
  const r = await run("unzip", ["-p", archive, entry]);
  if (r.code !== 0) throw fail(`${archive}: ${entry}`, r);
  return r.stdout;
}

/** `unzip -Z1`: every entry name, one per line. */
export async function unzipNames(archive: string): Promise<string[]> {
  if (isWindows) {
    const r = await ps(`${PS_PRELUDE}$zip = [System.IO.Compression.ZipFile]::OpenRead(${psLit(archive)})
foreach ($e in $zip.Entries) { $out.WriteLine($e.FullName) }
$out.Flush()
$zip.Dispose()`);
    if (r.code !== 0) throw fail(archive, r);
    return r.stdout.split("\n").filter((l) => l !== "");
  }
  const r = await run("unzip", ["-Z1", archive]);
  if (r.code !== 0) throw fail(archive, r);
  return r.stdout.split("\n").filter((l) => l !== "");
}

/**
 * The entry types: the first mode character of each line of `unzip -Z` (`-` file, `d` directory, `l` symlink, ...). `-Z1`
 * prints names only and cannot show a symlink; `-Z` does, on Apple's unzip and on Debian's alike.
 */
export async function unzipTypes(archive: string): Promise<string[]> {
  if (isWindows) {
    const r = await ps(`${PS_PRELUDE}${PS_ENTRY_TYPE}$zip = [System.IO.Compression.ZipFile]::OpenRead(${psLit(archive)})
foreach ($e in $zip.Entries) { $out.WriteLine((EntryType $e)) }
$out.Flush()
$zip.Dispose()`);
    if (r.code !== 0) throw fail(archive, r);
    return r.stdout.split("\n").filter((l) => l !== "");
  }
  const r = await run("unzip", ["-Z", archive]);
  if (r.code !== 0) throw fail(archive, r);
  return r.stdout.split("\n").flatMap((l) => (/^[-dlbcps?][-rwxsStTa]{6,9}\s/.test(l) ? [l[0] as string] : []));
}

/**
 * `unzip -q -o <archive> -x <skip> -d <into>`. Never `-:`: with it Debian's unzip writes `../x` outside the target.
 * Exit 1 is a warning (a name unzip rewrote), not a failure.
 */
export async function unzipInto(archive: string, into: string, skip: string): Promise<void> {
  if (isWindows) {
    const r = await ps(`${PS_PRELUDE}$zip = [System.IO.Compression.ZipFile]::OpenRead(${psLit(archive)})
$into = [System.IO.Path]::GetFullPath(${psLit(into)})
$root = $into + [System.IO.Path]::DirectorySeparatorChar
foreach ($e in $zip.Entries) {
  if ($e.FullName -eq ${psLit(skip)}) { continue }
  $target = [System.IO.Path]::GetFullPath((Join-Path $into $e.FullName))
  if (-not $target.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase)) { throw "unsafe archive entry: $($e.FullName)" }
  if ($e.FullName.EndsWith('/')) { [void][System.IO.Directory]::CreateDirectory($target); continue }
  [void][System.IO.Directory]::CreateDirectory([System.IO.Path]::GetDirectoryName($target))
  [void][System.IO.Compression.ZipFileExtensions]::ExtractToFile($e, $target, $true)
}
$zip.Dispose()`);
    if (r.code !== 0) {
      rmSync(into, { recursive: true, force: true });
      throw fail(archive, r);
    }
    return;
  }
  const r = await run("unzip", ["-q", "-o", archive, "-x", skip, "-d", into]);
  if (r.code !== 0 && r.code !== 1) {
    rmSync(into, { recursive: true, force: true });
    throw fail(archive, r);
  }
}

/** The uncompressed size of each entry, in the order `unzipNames` lists them (the fourth column of `unzip -Z`). */
export async function unzipSizes(archive: string): Promise<number[]> {
  if (isWindows) {
    const r = await ps(`${PS_PRELUDE}$zip = [System.IO.Compression.ZipFile]::OpenRead(${psLit(archive)})
foreach ($e in $zip.Entries) { $out.WriteLine($e.Length) }
$out.Flush()
$zip.Dispose()`);
    if (r.code !== 0) throw fail(archive, r);
    return r.stdout.split("\n").filter((l) => l !== "").map(Number);
  }
  const r = await run("unzip", ["-Z", archive]);
  if (r.code !== 0) throw fail(archive, r);
  return r.stdout.split("\n").flatMap((l) => (/^[-dlbcps?][-rwxsStTa]{6,9}\s/.test(l) ? [Number(l.trim().split(/\s+/)[3])] : []));
}
