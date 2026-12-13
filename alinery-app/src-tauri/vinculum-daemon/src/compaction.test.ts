import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "bun:test";
import { compactionChoiceFromConfig, compactionPolicyFor, compactionThreshold, harnessCompaction, readHarnessSettings, STREAM_TIMEOUT_MS } from "./compaction.ts";

const on = { enabled: true, basis: "percent" as const, percent: 80, tokens: 128_000 };

test("a blank config compacts at 80 percent", () => {
  expect(compactionChoiceFromConfig("")).toEqual({ enabled: true, basis: "percent", percent: 80, tokens: 128_000 });
  expect(compactionChoiceFromConfig("[appearance]\nchat_auto_compaction = false\n")).toMatchObject({ enabled: false });
});

test("percent and token limits become the free room Pi keeps", () => {
  expect(compactionThreshold(100_000, on)).toBe(80_000);
  expect(compactionPolicyFor(on, 100_000).reserveTokens).toBe(20_000);
  expect(compactionThreshold(100_000, { ...on, basis: "tokens", tokens: 50_000 })).toBe(50_000);
  expect(compactionThreshold(100_000, { ...on, basis: "tokens", tokens: 900_000 })).toBe(100_000);
  expect(compactionPolicyFor({ ...on, basis: "tokens", tokens: 900_000 }, 100_000).reserveTokens).toBe(0);
});

test("turning it off disables the policy, including the model override", () => {
  const settings = harnessCompaction(
    { enabled: false, basis: "tokens", percent: 80, tokens: 10 },
    [{ provider: "alinery", id: "small", contextWindow: 32_000 }],
  );
  expect(settings.enabled).toBe(false);
  expect(settings.modelOverrides?.["alinery/small"]?.enabled).toBe(false);
});

test("harness settings request agent and provider retries without overriding delays", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vinculum-retry-settings-"));
  try {
    const config = join(dir, "app.toml");
    await writeFile(config, "");
    const settings = readHarnessSettings(config, { getModels: () => [] });
    expect(settings).toMatchObject({ retry: { maxRetries: 5 }, stream: { maxRetries: 3 } });
    expect(settings.retry?.baseDelayMs).toBeUndefined();
    expect(settings.retry?.maxAgentDelayMs).toBeUndefined();
    expect(settings.compaction).toBeDefined();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("missing and unreadable configs keep retry settings and Pi's compaction defaults", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vinculum-retry-settings-"));
  try {
    for (const config of [join(dir, "missing.toml"), dir]) {
      expect(readHarnessSettings(config, { getModels: () => [] })).toEqual({
        retry: { maxRetries: 5 },
        stream: { timeoutMs: STREAM_TIMEOUT_MS, maxRetries: 3 },
      });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the stream timeout is set even when the config cannot be read", () => {
  const settings = readHarnessSettings("/nonexistent/app.toml", { getModels: () => [] });
  expect(settings.stream?.timeoutMs).toBe(STREAM_TIMEOUT_MS);
  expect(settings.compaction).toBeUndefined();
});
