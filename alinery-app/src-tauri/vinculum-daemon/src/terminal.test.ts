import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { killPty, startShell, subscribeOutput, writePty, type OutputFrame } from "./terminal.ts";

test("a no-harness shell can be written, detached, and reattached from scrollback", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vinculum-pty-"));
  const scroll = join(dir, "s.scrollback");
  const id = "shell";
  startShell(id, dir, scroll, 80, 24, () => undefined);
  // What a terminal sends on Enter: a bare LF is not a line to `cmd.exe`, and unix turns the CR
  // into one either way.
  writePty(id, "echo vinculum-pty-ok\r\n");
  const deadline = Date.now() + 4000;
  let text = "";
  while (Date.now() < deadline) {
    try {
      text = readFileSync(scroll, "utf8");
    } catch {
      text = "";
    }
    if (text.includes("vinculum-pty-ok")) break;
    await Bun.sleep(40);
  }
  expect(text).toContain("vinculum-pty-ok");
  const frames: OutputFrame[] = [];
  const sub = subscribeOutput(id, 0, (f) => frames.push(f));
  expect(sub).toBeDefined();
  const replay = Buffer.concat(sub!.frames.map((f) => ("data" in f ? f.data : Buffer.alloc(0)))).toString("utf8");
  expect(replay).toContain("vinculum-pty-ok");
  sub!.unsubscribe();
  killPty(id);
});

test("a shell started by a daemon with no TERM or locale still gets both", async () => {
  // What an app opened from the Finder passes on. Without TERM, zsh draws backspace as a space.
  const names = ["TERM", "LANG", "LC_ALL", "LC_CTYPE"] as const;
  const saved = names.map((name) => [name, process.env[name]] as const);
  const dir = mkdtempSync(join(tmpdir(), "vinculum-pty-"));
  const scroll = join(dir, "s.scrollback");
  const run = async (id: string, pattern: RegExp) => {
    startShell(id, dir, scroll, 80, 24, () => undefined, "/bin/sh");
    writePty(id, 'echo "env=$TERM,$LANG,$LC_CTYPE."\n');
    const deadline = Date.now() + 4000;
    let text = "";
    while (Date.now() < deadline && !pattern.test(text)) {
      await Bun.sleep(40);
      try {
        text = readFileSync(scroll, "utf8");
      } catch {
        /* no output yet */
      }
    }
    killPty(id);
    expect(text).toMatch(pattern);
  };
  try {
    for (const name of names) delete process.env[name];
    await run("bare", /env=xterm-256color,\w+\.UTF-8,\./);
    process.env.TERM = "dumb";
    process.env.LC_CTYPE = "de_DE.UTF-8";
    await run("own-locale", /env=xterm-256color,,de_DE\.UTF-8\./);
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});
