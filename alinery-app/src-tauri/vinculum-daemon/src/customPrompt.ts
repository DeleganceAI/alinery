import { defineExtension, section } from "@earendil-works/pi-durable";
import type { Message } from "@earendil-works/pi-ai";
import { currentGlobal } from "./domain/settings.ts";

export function currentCustomPrompt(appConfig: string): string {
  try {
    return currentGlobal(appConfig).customSystemPrompt.trim();
  } catch {
    return "";
  }
}

/** Titling replays history, so only that entry's own custom section identifies its prefix. */
export function withoutCustomSystemPrompt(message: Message): Message {
  if (message.role !== "system" || !message.sections || !("custom-system-prompt" in message.sections)) return message;
  const custom = message.sections["custom-system-prompt"];
  const prefix = typeof custom === "string" && custom ? `${custom}\n\n` : "";
  const sections = { ...message.sections };
  delete sections["custom-system-prompt"];
  return {
    ...message,
    content: prefix && message.content.startsWith(prefix) ? message.content.slice(prefix.length) : message.content,
    sections,
  };
}

export function customPromptExtension(appConfig: string) {
  return defineExtension({
    name: "alinery-custom-prompt",
    sections: [
      section(
        "custom-system-prompt",
        () => currentCustomPrompt(appConfig) || undefined,
        { tag: false },
      ),
    ],
  });
}
