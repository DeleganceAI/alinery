import { SendHorizontal } from "lucide-react";
import { type RefObject, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import * as ipc from "../ipc";
import { readProjectStart } from "../onboarding";
import { stepHasDestination } from "../PlaybookGraph";
import { PlaybookRing, promptExcerpt, RingReadout } from "../PlaybookRing";
import { InlineStatus, vinculumDefaultModel } from "../shared";
import { readPlaybook } from "../sync/playbooks";
import { providerCatalog } from "../sync/providers";
import { readEffectiveConfig } from "../sync/settings";
import { createTaskForRepo, TaskRefused, type WriteDraftArgs, writeDraftForRepo } from "../sync/tasks";
import * as taskMutationGuard from "../taskMutationGuard";
import { toast } from "../toast";
import type { NormalizedStep, ScopedPlaybook } from "../types";

type Kind = { key: string; name: string; eg: string; fresh?: string; why: string; does: Record<string, string> };

export const KINDS: Kind[] = [
  {
    key: "superdevelop",
    name: "Make or change something",
    eg: "Send invoice reminders three days before they are due",
    fresh: "A small app that tracks who borrowed which book",
    why: "For a change worth getting right. You approve the design before anything is built.",
    does: {
      "research-questions": "Works out what you mean, and asks you what only you can decide.",
      research: "Reads the project to answer the rest of its own questions.",
      design: "Writes the design and why it chose it.",
      structure: "Cuts the design into small steps, in order.",
      tdd: "Writes down how you will both know that it works.",
      implementation: "Makes the change, one planned step at a time.",
      pr: "Checks the result and tells you what to do next.",
    },
  },
  {
    key: "bug-hunting",
    name: "Fix something that is broken",
    eg: "The login test fails about one time in five",
    why: "For something that is broken. It investigates the cause, then you decide what to do.",
    does: {
      rca: "Tries to reproduce the problem and traces the cause. Nothing is fixed yet.",
      solutions: "Explains your options, including whether a fix is needed.",
      design: "Writes down what will change and where, before anything does.",
      implementation: "Makes the change and runs the tests.",
      pr: "Writes the note that explains the change to other people.",
    },
  },
  {
    key: "solution-exploration",
    name: "Choose between ways to do it",
    eg: "What is the best way to speed up the export page?",
    fresh: "Should sign-up be a form or a shared calendar?",
    why: "For a question with more than one answer. It compares the ways and writes no code.",
    does: {
      clarify: "Works out what you need to know, and what would settle it.",
      design: "Works out one way to do it, in full.",
      plan: "Follows that way through the project to see how hard it is.",
      check: "Decides whether another way is worth working out.",
      synthesize: "Puts the ways side by side and explains the tradeoffs.",
    },
  },
  {
    key: "one-shot",
    name: "Make one small, clear change",
    eg: "Rename the Export button to Download",
    fresh: "One page that says when the workshop is",
    why: "For something small and clear. It does it in one go, then shows you.",
    does: { implementation: "Makes the change, tests it and writes the note." },
  },
];

function nameOf(text: string) {
  // The daemon derives the branch from the name, dropping punctuation and turning spaces into dashes.
  const first =
    text
      .replace(/^(?:[^\p{Alphabetic}\p{N}]+|\d+[.)]\s+)+/u, "")
      .split(/\.(?=\s|$)|\n/)[0]
      .trim() || "First task";
  return first.length <= 72 ? first : `${first.slice(0, 72).replace(/\s+\S*$|[\uD800-\uDBFF]$/, "")}…`;
}

const continues = (steps: NormalizedStep[], step: NormalizedStep) => step.auto_advance_default && stepHasDestination(steps, step);
function stopWords(steps: NormalizedStep[]) {
  const count = steps.filter((s) => !continues(steps, s)).length;
  return count < 2 ? "Needs your OK at the end" : `Needs your OK at ${count} steps`;
}

/** "made": the task exists but needs a look. "unknown": the reply was lost, so it may exist. Neither can start again. */
export type FirstTaskStatus = "creating" | "made" | "unknown" | null;

export function FirstTask({
  repo,
  active,
  providerSetupOpen,
  onSignIn,
  onAddFiles,
  draft,
  status,
  setStatus,
  onBusy,
  onStarted,
}: {
  repo: string;
  active: boolean;
  providerSetupOpen: boolean;
  onSignIn: () => void;
  onAddFiles: () => Promise<boolean>;
  draft: RefObject<WriteDraftArgs | null>;
  status: FirstTaskStatus;
  setStatus: (status: FirstTaskStatus) => void;
  onBusy?: (kind: "create" | null) => void;
  onStarted: () => void;
}) {
  const [origin, setOrigin] = useState(() => readProjectStart(repo));
  const [choices, setChoices] = useState<{ kind: Kind; book: ScopedPlaybook }[] | null>(null);
  const [selected, setSelected] = useState(KINDS[0].key);
  const [text, setText] = useState("");
  const [sent, setSent] = useState(false);
  const [at, setAt] = useState(0);
  const [over, setOver] = useState<string | null>(null);
  const [stops, setStops] = useState<string[]>([]);
  const [error, setError] = useState<{ msg: string; detail: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const [ready, setReady] = useState<boolean | null>(null);
  const [providerError, setProviderError] = useState(false);
  const [defaults, setDefaults] = useState<{ model: string; autosave: boolean } | null>(null);
  const [settingsError, setSettingsError] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const errorBox = useRef<HTMLDivElement>(null);
  const signedOut = useRef(false);
  const filesAdded = useRef(false);
  const [listing, setListing] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      draft.current = null;
    };
  }, [draft]);

  // The project can be picked again, and its files added, while this waits behind the Provider step.
  useEffect(() => {
    if (active) setOrigin(readProjectStart(repo));
  }, [active, repo]);

  useEffect(() => {
    if (!active || choices !== null) return;
    let cancelled = false;
    void Promise.all(
      KINDS.map(async (kind) => {
        const book = await readPlaybook({ scope: "bundled", key: kind.key }, repo).catch(() => null);
        return book?.definition.step.length ? { kind, book } : null;
      }),
    ).then((loaded) => {
      if (!cancelled) setChoices(loaded.filter((item) => item !== null));
    });
    return () => {
      cancelled = true;
    };
  }, [active, choices, repo]);

  useEffect(() => {
    if (!active) return;
    let request = 0;
    let cancelled = false;
    const check = async (focus: boolean) => {
      // The refresh can be slow. A read already on its way goes on until it answers.
      if (focus) await ipc.accountRefresh().catch(() => null);
      if (cancelled) return;
      const id = ++request;
      void providerCatalog(repo).then(
        (catalog) => {
          if (request !== id) return;
          setReady(catalog.models.length > 0);
          setProviderError(false);
        },
        () => {
          if (request === id) setProviderError(true);
        },
      );
      void readEffectiveConfig(repo).then(
        (config) => {
          if (request !== id) return;
          // Left empty, the daemon picks a model from the providers that are signed in.
          setDefaults({ model: vinculumDefaultModel(config.defaults), autosave: config.defaults.draft_autosave !== false });
          setSettingsError(false);
        },
        () => {
          if (request === id) setSettingsError(true);
        },
      );
    };
    if (!providerSetupOpen) void check(false);
    const onFocus = () => void check(true);
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      request++;
      window.removeEventListener("focus", onFocus);
    };
  }, [active, providerSetupOpen, repo, retry]);

  // Start was off while the task was being created, and the reason can be below the fold: focus also scrolls to it.
  useEffect(() => {
    if (error) errorBox.current?.focus();
  }, [error]);

  // The button that offered the files goes with them, once their dialog has closed.
  useEffect(() => {
    if (origin || !filesAdded.current) return;
    filesAdded.current = false;
    box.current?.focus();
  }, [origin]);

  // After a sign-in the box takes the place of the button that had focus.
  useEffect(() => {
    if (ready === false) signedOut.current = true;
    else if (ready && signedOut.current && !providerSetupOpen) {
      signedOut.current = false;
      // WebKit does not focus a clicked button, so focus can also be on the dialog itself.
      if (!document.activeElement?.matches("button, input, textarea, a")) box.current?.focus();
    }
  }, [ready, providerSetupOpen]);

  // There is no code to find a bug in yet.
  const offered = choices?.filter(({ kind }) => !origin || kind.key !== "bug-hunting");
  const choice = offered?.find(({ kind }) => kind.key === selected) ?? offered?.[0];
  const description = text.trim();
  const name = nameOf(description);
  const steps = choice?.book.definition.step ?? [];
  const autoAdvance = steps.filter((s) => s.auto_advance_default && !stops.includes(s.key)).map((s) => s.key);

  useEffect(() => {
    draft.current =
      choice && description && defaults?.autosave && status !== "creating" && status !== "made"
        ? {
            repoPath: repo,
            draftSlug: "",
            taskSlug: "",
            name,
            description,
            evidence: "",
            linearId: "",
            githubIssue: "",
            playbook: choice.book.source.reference,
            harness: "vinculum",
            model: defaults.model,
            autoAdvance,
            maxLiveSessions: 10,
            branchName: "",
            worktreeName: "",
          }
        : null;
  });

  if (!active) return null;

  const retryButton = (
    <button
      type="button"
      className="btn ghost small"
      onClick={() => {
        if (!choices?.length) setChoices(null);
        setRetry(retry + 1);
      }}
    >
      Retry
    </button>
  );
  if (!choice)
    return (
      <div className="first-task-loading" data-testid="onboarding-step-kickoff" role="status">
        {choices ? (
          <>
            <p>Couldn't load the playbooks.</p>
            {retryButton}
          </>
        ) : (
          "Loading playbooks…"
        )}
      </div>
    );

  const { kind, book } = choice;
  const step = steps[at];
  const ringSteps = steps.map((s) => ({ ...s, auto_advance_default: continues(steps, s) && !stops.includes(s.key) }));
  const locked = status !== null;
  const send = () => {
    if (!description || locked) return;
    flushSync(() => {
      setSent(true);
      setAt(0);
    });
    heading.current?.focus();
  };

  const addFiles = async () => {
    if (listing) return;
    setListing(true);
    try {
      if (!(await onAddFiles()) || !alive.current) return;
      filesAdded.current = true;
      setOrigin(null);
    } catch (e) {
      toast.error(`Couldn't list the files in this folder. ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setListing(false);
    }
  };

  const start = async () => {
    if (status === "creating") {
      taskMutationGuard.refuseIfBusy();
      return;
    }
    if (locked || !ready || !defaults || !taskMutationGuard.claim("create")) return;
    const kept = draft.current;
    setStatus("creating");
    onBusy?.("create");
    setError(null);
    // By the time this is known the person may have skipped ahead to Home.
    const failed = async (next: FirstTaskStatus, msg: string, detail: string) => {
      if (alive.current) {
        setStatus(next);
        setError({ msg: next ? `${msg} Choose Skip to Home to check before starting another.` : msg, detail });
        return;
      }
      const note =
        next !== "made" &&
        kept &&
        (await writeDraftForRepo(kept).then(
          () => "What you wrote is saved as a draft.",
          () => "What you wrote couldn't be saved as a draft.",
        ));
      toast.error([msg, note, detail].filter(Boolean).join(" "));
    };
    try {
      const result = await createTaskForRepo({
        repoPath: repo,
        request: {
          start: true,
          name,
          description,
          playbook: { reference: book.source.reference, source: book.source_text },
          auto_advance_steps: autoAdvance,
          launch_defaults: { harness: "vinculum", model: defaults.model },
        },
      });
      const details = [...result.errors.map((e) => e.message), ...(result.attachment_errors ?? [])];
      if (result.creation === "ready" && result.task && result.start !== "failed" && !details.length) {
        if (alive.current) onStarted();
        return;
      }
      let message = "Your first task was created but needs attention.";
      if (result.creation === "partial") message = "Your first task was only partly created.";
      else if (!result.task) message = "Couldn't confirm whether your first task was created.";
      else if (result.start === "failed") message = "Your first task was created but couldn't start.";
      void failed(result.task ? "made" : "unknown", message, details.join("\n"));
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      if (e instanceof TaskRefused) void failed(null, "Your first task was not created.", reason);
      else void failed("unknown", "Couldn't confirm whether your first task was created.", reason);
    } finally {
      taskMutationGuard.release();
      onBusy?.(null);
    }
  };

  const gate = providerError ? (
    <InlineStatus tone="error" action={retryButton}>
      Couldn't check your AI providers.
    </InlineStatus>
  ) : ready === false ? (
    <div className="first-task-gate">
      <p>Alinery runs on an AI account of your own, and none is signed in yet. Nothing can start without one.</p>
      <button type="button" className="btn" onClick={onSignIn}>
        Sign in to a provider
      </button>
    </div>
  ) : settingsError && !defaults ? (
    <InlineStatus tone="error" action={retryButton}>
      Couldn't load project settings.
    </InlineStatus>
  ) : ready === null || !defaults ? (
    <p role="status" className="first-task-meta">
      Checking your AI providers…
    </p>
  ) : null;

  return (
    <div className="first-task" data-testid="onboarding-step-kickoff">
      <div className="first-task-side">
        {sent ? (
          <>
            <div className="first-task-scroll">
              <h1 className="view-title" tabIndex={-1} ref={heading}>
                {name}
              </h1>
              <button
                type="button"
                className="first-task-change"
                disabled={locked}
                onClick={() => {
                  flushSync(() => {
                    setSent(false);
                    setError(null);
                  });
                  box.current?.focus();
                }}
              >
                Change this
              </button>
              <p className="first-task-why">{kind.why}</p>
              <section className="first-task-step" aria-label="This step" aria-live="polite">
                <div className="first-task-bar">
                  <span className="first-task-meta">
                    Step {at + 1} of {steps.length}
                  </span>
                  {steps.length > 1 && (
                    <>
                      <button type="button" className="btn ghost small" disabled={locked} aria-disabled={at === 0} onClick={() => setAt(Math.max(0, at - 1))}>
                        Back
                      </button>
                      <button
                        type="button"
                        className="btn ghost small"
                        disabled={locked}
                        aria-disabled={at === steps.length - 1}
                        onClick={() => setAt(Math.min(steps.length - 1, at + 1))}
                      >
                        Next step
                      </button>
                    </>
                  )}
                </div>
                <h2>{step.title}</h2>
                <p>{kind.does[step.key] ?? promptExcerpt(step.prompt)}</p>
                {continues(steps, step) ? (
                  <label className="first-task-wait">
                    <input
                      type="checkbox"
                      disabled={locked}
                      checked={stops.includes(step.key)}
                      onChange={(e) => setStops(e.target.checked ? [...stops, step.key] : stops.filter((key) => key !== step.key))}
                    />
                    Wait for my OK after this step
                  </label>
                ) : (
                  <p className="first-task-wait">
                    {at === steps.length - 1 ? "It always stops here, so you can look at the result." : "It always stops here, so you can check it before it goes on."}
                  </p>
                )}
                {step.outputs[0] && (
                  <p className="first-task-gives">
                    You get <code>{step.outputs[0].path.split("/").pop()}</code>
                  </p>
                )}
              </section>
              {gate}
              {error && (
                <div ref={errorBox} tabIndex={-1} className="first-task-error">
                  <InlineStatus tone="error" detail={error.detail}>
                    {error.msg}
                  </InlineStatus>
                </div>
              )}
            </div>
            <div className="first-task-start">
              <button type="button" className="btn" disabled={locked || !ready || !defaults} onClick={start}>
                {status === "creating" ? "Creating task…" : "Start this task"}
              </button>
              <span className="first-task-meta">{stopWords(ringSteps)}, and may ask you questions.</span>
            </div>
          </>
        ) : (
          <div className="first-task-scroll">
            <h1 className="view-title">What do you want to do first?</h1>
            <fieldset className="first-task-kinds" disabled={locked}>
              <legend className="first-task-why">Each kind of work has its own steps. You see them all before anything starts.</legend>
              {offered?.map(({ kind: item, book: { definition } }) => (
                <label key={item.key}>
                  <input
                    type="radio"
                    name="kind"
                    checked={kind === item}
                    onChange={() => {
                      setSelected(item.key);
                      setStops([]);
                      setOver(null);
                      setAt(0);
                    }}
                  />
                  <span>
                    <b>{item.name}</b>
                    <span className="first-task-meta">
                      {definition.step.length === 1 ? "1 step" : `${definition.step.length} steps`}. {stopWords(kind === item ? ringSteps : definition.step)}.
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
            {gate}
            {ready && defaults && (
              <div className="first-task-sentence">
                {origin === "git" && (
                  <>
                    <p>The files that were already in this folder are not in the project's Git history. A task cannot see them until you add them.</p>
                    {/* Not `disabled` while it lists: focus comes back to it when the list closes. */}
                    <button type="button" className="btn ghost small" disabled={locked} aria-disabled={listing} onClick={() => void addFiles()}>
                      {listing ? "Listing the files…" : "Choose files to add…"}
                    </button>
                  </>
                )}
                <label htmlFor="first-task-text">Say it in a sentence</label>
                <div className="chat-composer-box first-task-box">
                  <textarea
                    id="first-task-text"
                    rows={2}
                    ref={box}
                    value={text}
                    disabled={locked}
                    placeholder={origin === "fresh" ? kind.fresh : kind.eg}
                    onChange={(e) => setText(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
                      e.preventDefault();
                      send();
                    }}
                  />
                  <button type="button" className="iconbtn" aria-label="Send" title="Send (return)" disabled={!description || locked} onClick={send}>
                    <SendHorizontal size={16} strokeWidth={1.5} aria-hidden="true" />
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
      <div className="first-task-ring">
        <PlaybookRing
          steps={ringSteps}
          label={`${book.definition.title}, ${steps.length} ${steps.length === 1 ? "step" : "steps"}`}
          selectedStepKey={sent ? step.key : null}
          onSelectStep={sent && !locked ? (key) => setAt(steps.findIndex((s) => s.key === key)) : undefined}
          onHoverStep={setOver}
        >
          <RingReadout title={book.definition.title} steps={ringSteps} activeKey={over} />
        </PlaybookRing>
      </div>
    </div>
  );
}
