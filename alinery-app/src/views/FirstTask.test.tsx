import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DEFAULT_APPEARANCE } from "../appearance";
import * as ipc from "../ipc";
import { saveProjectStart } from "../onboarding";
import { readPlaybook } from "../sync/playbooks";
import { providerCatalog } from "../sync/providers";
import { readEffectiveConfig } from "../sync/settings";
import { createTaskForRepo, TaskRefused, writeDraftForRepo } from "../sync/tasks";
import * as guard from "../taskMutationGuard";
import { bundledPlaybook } from "../test/bundledPlaybook";
import { toast } from "../toast";
import type { Config, CreateTaskResult, Task } from "../types";
import { KINDS } from "./FirstTask";
import { OnboardingFlow } from "./OnboardingFlow";

vi.mock("../WindowChrome", () => ({ ResizeHandles: () => null, WindowControls: () => null, useWindowFullscreen: () => false }));
vi.mock("../sync/playbooks", () => ({ readPlaybook: vi.fn() }));
vi.mock("../sync/providers", () => ({ providerCatalog: vi.fn() }));
vi.mock("../sync/settings", () => ({ readEffectiveConfig: vi.fn() }));
vi.mock("../sync/tasks", async (actual) => ({ ...(await actual<typeof import("../sync/tasks")>()), createTaskForRepo: vi.fn(), writeDraftForRepo: vi.fn() }));

const repo = "/project";
const config = { active_repo: repo, known_repos: [repo], appearance: DEFAULT_APPEARANCE };
const signedIn = { providers: [], custom: [], models: [{ provider: "demo", id: "model" }] };
const signedOut = { ...signedIn, models: [] };
const ready: CreateTaskResult = { creation: "ready", start: "started", task: { slug: "task" } as Task, errors: [], sessions: [], executions: [] };
const props = { onChangeRepo: vi.fn(), onAddFiles: vi.fn(), onOpenProviderSetup: vi.fn(), onCompleteToWorkspace: vi.fn(), onBusy: vi.fn() };
const flow = (providerSetupOpen = false, active_repo = repo) => (
  <OnboardingFlow {...props} appConfig={{ ...config, active_repo }} initialStep="kickoff" providerSetupOpen={providerSetupOpen} />
);
const settings = (draft_autosave = true, model = "demo/model") => ({ defaults: { harness: "vinculum", model, draft_autosave } }) as Config;
const button = (name: string) => screen.getByRole("button", { name });
const box = () => screen.findByRole("textbox", { name: "Say it in a sentence" });
const sentence = "Build a tracker. Include a search field.";
const send = async (text = sentence) => {
  const field = await box();
  fireEvent.change(field, { target: { value: text } });
  fireEvent.keyDown(field, { key: "Enter" });
};
const hands = () => document.querySelectorAll(".ring-hand").length;
const automatic = ["research", "structure", "tdd", "implementation"];

beforeEach(() => {
  vi.spyOn(ipc, "accountStatus").mockResolvedValue({ signedIn: false, email: null, plan: null, paid: false, unavailable: false });
  vi.spyOn(ipc, "accountRefresh").mockRejectedValue(new Error("offline"));
  vi.mocked(readPlaybook).mockImplementation(bundledPlaybook);
  vi.mocked(providerCatalog).mockResolvedValue(signedIn);
  vi.mocked(readEffectiveConfig).mockResolvedValue(settings());
  vi.mocked(createTaskForRepo).mockResolvedValue(ready);
  vi.mocked(writeDraftForRepo).mockResolvedValue(ready.task as Task);
});
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

it("loads the four bundled kinds in order with their real stop counts", async () => {
  render(flow());
  expect((await screen.findAllByRole("radio")).map((radio) => radio.parentElement?.textContent)).toEqual([
    "Make or change something7 steps. Needs your OK at 2 steps.",
    "Fix something that is broken5 steps. Needs your OK at 4 steps.",
    "Choose between ways to do it5 steps. Needs your OK at the end.",
    "Make one small, clear change1 step. Needs your OK at the end.",
  ]);
  expect(readPlaybook).toHaveBeenCalledWith({ scope: "bundled", key: "superdevelop" }, repo);
  expect(await box()).toHaveProperty("placeholder", "Send invoice reminders three days before they are due");
  expect(hands()).toBe(2);
});

it("has a plain sentence for every step of the real playbooks, and none for a step that is gone", async () => {
  for (const { key, does } of KINDS) {
    const { definition } = await bundledPlaybook({ scope: "bundled", key });
    expect(Object.keys(does)).toEqual(definition.step.map((step) => step.key));
  }
});

it.each(["fresh", "git"] as const)("omits bugs and uses the right example and warning for %s", async (origin) => {
  saveProjectStart(repo, origin);
  render(flow());
  expect(await screen.findAllByRole("radio")).toHaveLength(3);
  expect(screen.queryByRole("radio", { name: /^Fix/ })).toBeNull();
  expect(await box()).toHaveProperty(
    "placeholder",
    origin === "fresh" ? "A small app that tracks who borrowed which book" : "Send invoice reminders three days before they are due",
  );
  expect(!!screen.queryByText(/files that were already in this folder/)).toBe(origin === "git");
  expect(!!screen.queryByRole("button", { name: "Choose files to add…" })).toBe(origin === "git");
});

it("treats the project as any other once its files are added, and keeps the sentence", async () => {
  saveProjectStart(repo, "git");
  render(flow());
  fireEvent.change(await box(), { target: { value: sentence } });
  props.onAddFiles.mockResolvedValueOnce(false);
  await act(async () => fireEvent.click(button("Choose files to add…")));
  expect(screen.getAllByRole("radio")).toHaveLength(3);
  props.onAddFiles.mockResolvedValueOnce(true);
  await act(async () => fireEvent.click(button("Choose files to add…")));
  expect(screen.queryByText(/files that were already in this folder/)).toBeNull();
  expect(screen.getByRole("radio", { name: /^Fix/ })).toBeTruthy();
  expect(await box()).toHaveProperty("value", sentence);
  expect(document.activeElement).toBe(await box());
});

it("asks for the files once while they are being listed", async () => {
  saveProjectStart(repo, "git");
  render(flow());
  await box();
  let done: (added: boolean) => void = () => {};
  props.onAddFiles.mockImplementationOnce(() => new Promise((resolve) => (done = resolve)));
  fireEvent.click(button("Choose files to add…"));
  fireEvent.click(button("Listing the files…"));
  expect(props.onAddFiles).toHaveBeenCalledTimes(1);
  await act(async () => done(false));
  expect(button("Choose files to add…").getAttribute("aria-disabled")).toBe("false");
});

it("says why the files could not be listed, and leaves the note", async () => {
  const shown = vi.spyOn(toast, "error");
  saveProjectStart(repo, "git");
  render(flow());
  await box();
  props.onAddFiles.mockRejectedValueOnce(new Error("no answer"));
  await act(async () => fireEvent.click(button("Choose files to add…")));
  expect(shown).toHaveBeenCalledWith("Couldn't list the files in this folder. no answer");
  expect(button("Choose files to add…")).toBeTruthy();
});

it("retries when none loads and selects the first readable kind", async () => {
  vi.mocked(readPlaybook).mockRejectedValue(new Error("missing"));
  render(flow());
  await screen.findByText(/Couldn't load.*playbook/);
  vi.mocked(readPlaybook).mockImplementation(bundledPlaybook).mockRejectedValueOnce(new Error("missing"));
  fireEvent.click(button("Retry"));
  const radios = await screen.findAllByRole("radio");
  expect(radios).toHaveLength(3);
  expect(radios[0]).toHaveProperty("checked", true);
  expect(await box()).toHaveProperty("placeholder", "The login test fails about one time in five");
});

it("sends on Enter only outside composition, moves focus, and restores the full sentence on Change this", async () => {
  render(flow());
  const field = await box();
  expect(document.activeElement).not.toBe(field);
  fireEvent.change(field, { target: { value: sentence } });
  expect(fireEvent.keyDown(field, { key: "Enter", shiftKey: true })).toBe(true);
  expect(fireEvent.keyDown(field, { key: "Enter", isComposing: true })).toBe(true);
  // WebKit sends the Enter that ends a composition after it, marked only by this code.
  expect(fireEvent.keyDown(field, { key: "Enter", keyCode: 229 })).toBe(true);
  expect(await box()).toBe(field);
  fireEvent.keyDown(field, { key: "Enter" });
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Build a tracker" }));
  fireEvent.click(button("Change this"));
  expect(document.activeElement).toBe(await box());
  expect(await box()).toHaveProperty("value", sentence);
  expect(createTaskForRepo).not.toHaveBeenCalled();
});

it("keeps the hands, footer, ring selection and mandatory stops in sync, clearing optional stops on kind change", async () => {
  render(flow());
  await send();
  expect(screen.getByText("clarify.md")).toBeTruthy();
  fireEvent.click(screen.getByRole("checkbox"));
  expect(hands()).toBe(3);
  expect(screen.getByText("Needs your OK at 3 steps, and may ask you questions.")).toBeTruthy();
  fireEvent.click(button("Next step"));
  expect(button("Investigate").getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(button("Back"));
  expect(screen.getByRole("checkbox")).toHaveProperty("checked", true);
  // At either end the button does nothing but keeps focus, so a keyboard walk does not fall off it.
  expect(button("Back")).toMatchObject({ disabled: false, ariaDisabled: "true" });
  fireEvent.click(button("Back"));
  expect(screen.getByText("Step 1 of 7")).toBeTruthy();
  fireEvent.keyDown(button("Decide"), { key: "Enter" });
  expect(screen.getByText("It always stops here, so you can check it before it goes on.")).toBeTruthy();
  expect(screen.queryByRole("checkbox")).toBeNull();
  fireEvent.click(button("Prepare Review"));
  expect(button("Next step")).toMatchObject({ disabled: false, ariaDisabled: "true" });
  fireEvent.click(button("Next step"));
  expect(screen.getByText("Step 7 of 7")).toBeTruthy();
  expect(screen.getByText("It always stops here, so you can look at the result.")).toBeTruthy();
  expect(screen.queryByRole("checkbox")).toBeNull();
  fireEvent.click(button("Change this"));
  expect(screen.getByRole("radio", { name: /Make or change.*3 steps/ })).toHaveProperty("checked", true);
  expect(hands()).toBe(3);
  fireEvent.click(screen.getByRole("radio", { name: /^Make one small/ }));
  fireEvent.click(button("Send"));
  expect(hands()).toBe(1);
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.getByText("Needs your OK at the end, and may ask you questions.")).toBeTruthy();
  fireEvent.click(button("Change this"));
  fireEvent.click(screen.getByRole("radio", { name: /^Make or change/ }));
  fireEvent.click(button("Send"));
  expect(hands()).toBe(2);
});

it("uses the loaded prompt, filename and destination rule for an unfamiliar endpoint", async () => {
  vi.mocked(readPlaybook).mockImplementationOnce(async (ref) => {
    const book = await bundledPlaybook(ref);
    Object.assign(book.definition.step[0], { key: "new", title: "Custom", outputs: [{ path: "folder/first.md" }], prompt: "## Intro\n\nA new step." });
    return book;
  });
  render(flow());
  await send();
  expect(screen.getByText("A new step.")).toBeTruthy();
  expect(screen.getByText("first.md")).toBeTruthy();
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(hands()).toBe(3);
});

it("claims one creation, locks the walkthrough and sends exactly the shown source and optional stop", async () => {
  let finish!: (result: CreateTaskResult) => void;
  vi.mocked(createTaskForRepo).mockReturnValue(new Promise((resolve) => (finish = resolve)));
  render(flow());
  await send();
  fireEvent.click(screen.getByRole("checkbox"));
  const start = button("Start this task");
  fireEvent.click(start);
  fireEvent.click(start);
  expect(guard.currentKind()).toBe("create");
  expect(screen.getByText("Creating task…")).toBeTruthy();
  expect(props.onBusy).toHaveBeenCalledWith("create");
  expect(button("Change this")).toHaveProperty("disabled", true);
  expect(button("Next step")).toHaveProperty("disabled", true);
  expect(screen.getByRole("checkbox")).toHaveProperty("disabled", true);
  expect(button("Skip to Home")).toHaveProperty("disabled", false);
  expect(screen.queryByRole("button", { name: "Decide" })).toBeNull();
  expect(props.onCompleteToWorkspace).not.toHaveBeenCalled();
  await act(async () => finish(ready));
  const reference = { scope: "bundled", key: "superdevelop" } as const;
  expect(createTaskForRepo).toHaveBeenCalledExactlyOnceWith({
    repoPath: repo,
    request: {
      start: true,
      name: "Build a tracker",
      description: sentence,
      playbook: { reference, source: (await bundledPlaybook(reference)).source_text },
      auto_advance_steps: automatic,
      launch_defaults: { harness: "vinculum", model: "demo/model" },
    },
  });
  expect(props.onCompleteToWorkspace).toHaveBeenCalledOnce();
  expect(props.onBusy).toHaveBeenLastCalledWith(null);
  expect(guard.currentKind()).toBeNull();
});

it("allows another start only after a definite refusal", async () => {
  vi.mocked(createTaskForRepo).mockRejectedValueOnce(new TaskRefused("Bad branch"));
  render(flow());
  await send();
  fireEvent.click(button("Start this task"));
  expect((await screen.findByRole("alert")).textContent).toBe("Your first task was not created.Bad branch");
  expect(button("Start this task")).toHaveProperty("disabled", false);
  fireEvent.click(button("Start this task"));
  await waitFor(() => expect(props.onCompleteToWorkspace).toHaveBeenCalledOnce());
});

it("treats a queued start as started, like the new-task form", async () => {
  vi.mocked(createTaskForRepo).mockResolvedValue({ ...ready, start: "queued" });
  render(flow());
  await send();
  fireEvent.click(button("Start this task"));
  await waitFor(() => expect(props.onCompleteToWorkspace).toHaveBeenCalledOnce());
});

// The sentence is kept as a draft only when it is not known to be a task already.
it.each([
  ["partial", { ...ready, creation: "partial" }, /partly created/i, 0],
  ["failed start", { ...ready, start: "failed" }, /couldn't start/i, 0],
  ["errors", { ...ready, errors: [{ message: "missing file" }] }, /missing file/, 0],
  ["lost reply", null, /couldn't confirm/i, 1],
] as const)("prevents duplicate creation after %s", async (_, result, explanation, drafts) => {
  if (result) vi.mocked(createTaskForRepo).mockResolvedValue(result as CreateTaskResult);
  else vi.mocked(createTaskForRepo).mockRejectedValue(new Error("disconnected"));
  render(flow());
  await send();
  fireEvent.click(button("Start this task"));
  await screen.findByText(explanation);
  expect(document.activeElement?.textContent).toMatch(explanation);
  expect(button("Start this task")).toHaveProperty("disabled", true);
  fireEvent.click(button("Start this task"));
  expect(createTaskForRepo).toHaveBeenCalledOnce();
  expect(props.onCompleteToWorkspace).not.toHaveBeenCalled();
  fireEvent.click(button("Skip to Home"));
  await waitFor(() => expect(props.onCompleteToWorkspace).toHaveBeenCalledOnce());
  expect(writeDraftForRepo).toHaveBeenCalledTimes(drafts);
});

it("can be left while the task is being created, and still says when it was not", async () => {
  let refuse!: (error: Error) => void;
  vi.mocked(createTaskForRepo).mockReturnValue(new Promise((_, reject) => (refuse = reject)));
  const show = vi.spyOn(toast, "error");
  const view = render(flow());
  await send();
  fireEvent.click(button("Start this task"));
  fireEvent.click(button("Skip to Home"));
  expect(props.onCompleteToWorkspace).toHaveBeenCalledOnce();
  // It may be a task already, so it is not a draft yet.
  expect(writeDraftForRepo).not.toHaveBeenCalled();
  view.unmount();
  await act(async () => refuse(new TaskRefused("Bad branch")));
  expect(writeDraftForRepo).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ description: sentence }));
  expect(show).toHaveBeenCalledWith("Your first task was not created. What you wrote is saved as a draft. Bad branch");
  expect(guard.currentKind()).toBeNull();
});

it("shows the sentence box while a slow account refresh is still out", async () => {
  let answer!: (value: typeof signedIn) => void;
  vi.mocked(providerCatalog).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  vi.mocked(ipc.accountRefresh).mockReturnValue(new Promise(() => {}));
  render(flow());
  await screen.findAllByRole("radio");
  await act(async () => window.dispatchEvent(new Event("focus")));
  await act(async () => answer(signedIn));
  expect(await box()).toBeTruthy();
});

it("distinguishes loading, failure and no account, then refreshes after the accounts dialog closes", async () => {
  let fail!: (error: Error) => void;
  vi.mocked(providerCatalog)
    .mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
    .mockResolvedValueOnce(signedOut);
  const view = render(flow());
  await screen.findAllByRole("radio");
  expect(screen.getByText(/Checking your AI providers/)).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByText("Sign in to a provider")).toBeNull();
  await act(async () => fail(new Error("offline")));
  expect(screen.getByText("Couldn't check your AI providers.")).toBeTruthy();
  expect(screen.queryByText("Sign in to a provider")).toBeNull();
  fireEvent.click(button("Retry"));
  await screen.findByText("Sign in to a provider");
  fireEvent.click(screen.getByRole("radio", { name: /^Fix/ }));
  expect(hands()).toBe(4);
  button("Sign in to a provider").focus();
  fireEvent.click(button("Sign in to a provider"));
  expect(props.onOpenProviderSetup).toHaveBeenCalledWith("accounts");
  view.rerender(flow(true));
  view.rerender(flow(false));
  expect(await box()).toHaveProperty("placeholder", "The login test fails about one time in five");
  expect(document.activeElement).toBe(await box());
  expect(providerCatalog).toHaveBeenLastCalledWith(repo);
});

it("focuses the sentence box once the accounts dialog closes, when the sign-in was noticed while it was open", async () => {
  vi.mocked(providerCatalog).mockResolvedValueOnce(signedOut);
  const view = render(flow());
  fireEvent.click(await screen.findByRole("button", { name: "Sign in to a provider" }));
  view.rerender(flow(true));
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(document.activeElement).not.toBe(await box());
  view.rerender(flow(false));
  expect(document.activeElement).toBe(await box());
});

it("refreshes the account before the catalog on focus, retains known state on failure and blocks Start after sign-out", async () => {
  render(flow());
  await send();
  vi.mocked(providerCatalog).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(signedOut);
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(ipc.accountRefresh).toHaveBeenCalledOnce();
  expect(vi.mocked(ipc.accountRefresh).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(providerCatalog).mock.invocationCallOrder[1]);
  expect(screen.getByText("Couldn't check your AI providers.")).toBeTruthy();
  expect(button("Retry")).toBeTruthy();
  expect(button("Start this task")).toHaveProperty("disabled", false);
  await act(async () => window.dispatchEvent(new Event("focus")));
  expect(button("Start this task")).toHaveProperty("disabled", true);
  expect(button("Sign in to a provider")).toBeTruthy();
});

it("ignores a late catalog from a previous repository and a start reply after unmount", async () => {
  let late!: (value: typeof signedOut) => void;
  vi.mocked(providerCatalog).mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
  const view = render(flow());
  view.rerender(flow(false, "/other"));
  await box();
  await act(async () => late(signedOut));
  let finish!: (value: CreateTaskResult) => void;
  vi.mocked(createTaskForRepo).mockReturnValue(new Promise((resolve) => (finish = resolve)));
  await send();
  fireEvent.click(button("Start this task"));
  expect(createTaskForRepo).toHaveBeenCalledWith(expect.objectContaining({ repoPath: "/other" }));
  view.unmount();
  await act(async () => finish(ready));
  expect(props.onCompleteToWorkspace).not.toHaveBeenCalled();
  expect(guard.currentKind()).toBeNull();
});

it("saves the sentence, model, playbook and stops on Skip", async () => {
  render(flow());
  await send();
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(button("Skip to Home"));
  await waitFor(() => expect(props.onCompleteToWorkspace).toHaveBeenCalledOnce());
  expect(writeDraftForRepo).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      repoPath: repo,
      name: "Build a tracker",
      description: sentence,
      model: "demo/model",
      harness: "vinculum",
      playbook: { scope: "bundled", key: "superdevelop" },
      autoAdvance: automatic,
    }),
  );
  expect(createTaskForRepo).not.toHaveBeenCalled();
});

it.each([
  ["   ", true],
  [sentence, false],
] as const)("skips without saving %j with autosave %s", async (text, autosave) => {
  vi.mocked(readEffectiveConfig).mockResolvedValue(settings(autosave));
  render(flow());
  fireEvent.change(await box(), { target: { value: text } });
  fireEvent.click(button("Skip to Home"));
  await waitFor(() => expect(props.onCompleteToWorkspace).toHaveBeenCalledOnce());
  expect(writeDraftForRepo).not.toHaveBeenCalled();
});

it("still finishes and reports a failed draft save", async () => {
  vi.mocked(writeDraftForRepo).mockRejectedValueOnce(new Error("disk full"));
  const show = vi.spyOn(toast, "error");
  render(flow());
  fireEvent.change(await box(), { target: { value: sentence } });
  fireEvent.click(button("Skip to Home"));
  await waitFor(() => expect(props.onCompleteToWorkspace).toHaveBeenCalledOnce());
  expect(show).toHaveBeenCalledWith(expect.stringContaining("disk full"));
});

it("ends the short name at a sentence, not at a dot inside a word", async () => {
  render(flow());
  await send("Rename foo.ts to bar.ts. Keep the old import working.");
  expect(screen.getByRole("heading", { name: "Rename foo.ts to bar.ts" })).toBeTruthy();
});

it("drops a list number from the short name", async () => {
  render(flow());
  await send("1. Add a login page");
  expect(screen.getByRole("heading", { name: "Add a login page" })).toBeTruthy();
});

it("keeps a usable short name for punctuation, and leaves an unset model for the daemon to pick", async () => {
  vi.mocked(readEffectiveConfig).mockResolvedValue(settings(true, ""));
  render(flow());
  await send("...");
  fireEvent.click(button("Start this task"));
  await waitFor(() => expect(props.onCompleteToWorkspace).toHaveBeenCalledOnce());
  expect(vi.mocked(createTaskForRepo).mock.calls[0][0].request).toMatchObject({
    name: expect.stringMatching(/\w/),
    description: "...",
    launch_defaults: { model: "" },
  });
});

it("does not wait for the draft on Skip, and reports a failure that comes later", async () => {
  let fail!: (e: Error) => void;
  vi.mocked(writeDraftForRepo).mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
  const show = vi.spyOn(toast, "error");
  const view = render(flow());
  await send();
  fireEvent.click(button("Skip to Home"));
  expect(props.onCompleteToWorkspace).toHaveBeenCalledOnce();
  view.unmount();
  await act(async () => fail(new Error("offline")));
  expect(show).toHaveBeenCalledWith(expect.stringContaining("offline"));
});
