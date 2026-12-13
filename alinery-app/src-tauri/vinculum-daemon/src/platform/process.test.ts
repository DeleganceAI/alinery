import { expect, test } from "bun:test";
import { processAlive, signalChild, signalDetachedGroup, spawnDetached } from "./process.ts";

test("spawnDetached starts the child in its own process group", async () => {
  const child = spawnDetached(["sh", "-c", "ps -o pgid= -p $$"], { stdout: "pipe" });
  const pgid = Number((await new Response(child.stdout).text()).trim());
  await child.exited;
  expect(pgid).toBe(child.pid);
  expect(pgid).not.toBe(process.pid);
});

test("detached MCP cleanup terminates the process group and is safe after exit", async () => {
  const child = spawnDetached(["sh", "-c", "sleep 30 & echo $!; wait"], { stdout: "pipe" });
  const reader = child.stdout.getReader();
  const first = await reader.read();
  const descendant = Number(new TextDecoder().decode(first.value).trim());
  expect(descendant).toBeGreaterThan(0);
  await signalDetachedGroup(child, "mcp-restart");
  await child.exited;
  for (let attempt = 0; attempt < 20 && processAlive(descendant); attempt++) await new Promise((resolve) => setTimeout(resolve, 20));
  expect(processAlive(descendant)).toBe(false);
  await signalDetachedGroup(child, "mcp-restart");
});

test("detached MCP cleanup kills a live descendant after its leader already exited", async () => {
  const child = spawnDetached(["sh", "-c", "trap '' TERM; sleep 30 & echo $!; exit 0"], { stdout: "pipe" });
  const reader = child.stdout.getReader();
  const first = await reader.read();
  const descendant = Number(new TextDecoder().decode(first.value).trim());
  await child.exited;
  expect(processAlive(descendant)).toBe(true);
  await signalDetachedGroup(child, "mcp-restart");
  for (let attempt = 0; attempt < 30 && processAlive(descendant); attempt++) await new Promise((resolve) => setTimeout(resolve, 20));
  expect(processAlive(descendant)).toBe(false);
});

test("detached MCP cleanup kills a TERM-ignoring descendant when its leader exits on TERM", async () => {
  const child = spawnDetached(["sh", "-c", "trap '' TERM; sleep 30 & echo $!; trap - TERM; wait"], { stdout: "pipe" });
  const reader = child.stdout.getReader();
  const first = await reader.read();
  const descendant = Number(new TextDecoder().decode(first.value).trim());
  await signalDetachedGroup(child, "mcp-restart");
  await child.exited;
  for (let attempt = 0; attempt < 30 && processAlive(descendant); attempt++) await new Promise((resolve) => setTimeout(resolve, 20));
  expect(processAlive(descendant)).toBe(false);
});

test("signalChild delivers the signal, and a child that already exited is not an error", async () => {
  const child = spawnDetached(["sleep", "30"], {});
  signalChild(child, "SIGTERM", "session-kill");
  expect(await child.exited).not.toBe(0);
  expect(child.signalCode).toBe("SIGTERM");
  signalChild(child, "SIGTERM", "session-kill");
});
