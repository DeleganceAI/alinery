import { askConfirm } from "../confirm";

export function confirmDiscardSettingsDraft(): Promise<boolean> {
  return askConfirm({
    title: "Discard unsaved settings?",
    body: "The custom system prompt has not been saved.",
    choices: [
      { key: "discard", label: "Discard", tone: "danger" },
      { key: "cancel", label: "Cancel", tone: "ghost" },
    ],
    defaultKey: "cancel",
  }).then((key) => key === "discard");
}

export function customSystemPromptDirty(saved: string | undefined, draft: string): boolean {
  return saved !== undefined && saved !== draft;
}
