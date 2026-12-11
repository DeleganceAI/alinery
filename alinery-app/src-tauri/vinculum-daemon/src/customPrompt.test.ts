import { beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Message, SystemMessage } from "@earendil-works/pi-ai";
import { customPromptExtension, withoutCustomSystemPrompt } from "./customPrompt.ts";
import * as log from "./platform/log.ts";

const info = spyOn(log, "appendInfo");
const exception = spyOn(log, "appendException");

function renderer(appConfig: string): () => Promise<string | undefined> {
  const extension = customPromptExtension(appConfig);
  expect(extension.name).toBe("alinery-custom-prompt");
  expect(extension.sections?.length).toBe(1);
  const prompt = extension.sections![0];
  expect(prompt.key).toBe("custom-system-prompt");
  expect(prompt.tag).toBe(false);
  return () => Promise.resolve(prompt.render({} as never, {} as never));
}

describe("custom system prompt", () => {
  let dir: string;
  let appConfig: string;

  beforeEach(() => {
    info.mockClear();
    exception.mockClear();
    dir = mkdtempSync(join(tmpdir(), "alinery-custom-prompt-"));
    appConfig = join(dir, "app.toml");
  });

  test("title filtering uses each stored entry's own value and preserves every other message and section", () => {
    const stored = {
      role: "system",
      content: "custom A\n\nBaseline system\nexact suffix",
      sections: { "custom-system-prompt": "custom A", instructions: "Unrelated section\nbytes" },
      timestamp: 1,
    } satisfies SystemMessage;
    const filtered = withoutCustomSystemPrompt(stored) as SystemMessage;
    expect(filtered.content).toBe("Baseline system\nexact suffix");
    expect(filtered.sections).toEqual({ instructions: "Unrelated section\nbytes" });

    const clearedPatch: SystemMessage = {
      role: "system",
      content: "",
      sections: { "custom-system-prompt": null, instructions: "Unrelated section\nbytes" },
      timestamp: 2,
    };
    expect(withoutCustomSystemPrompt(clearedPatch)).toEqual({
      ...clearedPatch,
      sections: { instructions: "Unrelated section\nbytes" },
    });
    const untouched: Message = {
      role: "system",
      content: "Baseline system\nexact suffix",
      sections: { instructions: "Unrelated section\nbytes" },
      timestamp: 3,
    };
    expect(withoutCustomSystemPrompt(untouched)).toBe(untouched);
    const user: Message = { role: "user", content: [{ type: "text", text: "custom A must remain user text" }], timestamp: 4 };
    expect(withoutCustomSystemPrompt(user)).toBe(user);
  });

  test("omits absent, empty, and whitespace-only settings without logging", async () => {
    const render = renderer(appConfig);
    expect(await render()).toBeUndefined();
    writeFileSync(appConfig, '[global]\ncustom_system_prompt = ""\n');
    expect(await render()).toBeUndefined();
    writeFileSync(appConfig, '[global]\ncustom_system_prompt = " \\t  "\n');
    expect(await render()).toBeUndefined();
    expect(info).not.toHaveBeenCalled();
    expect(exception).not.toHaveBeenCalled();
    rmSync(dir, { recursive: true, force: true });
  });

  test("trims only the outside and reloads edits between renders", async () => {
    writeFileSync(appConfig, '[global]\ncustom_system_prompt = """  first\\nsecond  \\n  third  """\n');
    const render = renderer(appConfig);
    expect(await render()).toBe("first\nsecond  \n  third");
    writeFileSync(appConfig, '[global]\ncustom_system_prompt = "edited"\n');
    expect(await render()).toBe("edited");
    expect(info).not.toHaveBeenCalled();
    expect(exception).not.toHaveBeenCalled();
    rmSync(dir, { recursive: true, force: true });
  });

  test("omits the section for missing, malformed, and unreadable configuration without diagnostics", async () => {
    const render = renderer(appConfig);
    expect(await render()).toBeUndefined();
    writeFileSync(appConfig, '[global]\ncustom_system_prompt = "private text"\n');
    expect(await render()).toBe("private text");
    writeFileSync(appConfig, "this is not TOML");
    expect(await render()).toBeUndefined();
    expect(await render()).toBeUndefined();
    rmSync(appConfig, { force: true });
    expect(await render()).toBeUndefined();
    expect(info).not.toHaveBeenCalled();
    expect(exception).not.toHaveBeenCalled();
    rmSync(dir, { recursive: true, force: true });
  });
});
