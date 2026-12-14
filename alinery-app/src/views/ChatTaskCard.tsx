import { Bot, ChevronDown, ChevronRight } from "lucide-react";
import { createContext, useContext, useEffect, useState } from "react";
import { ChatMarkdown } from "../chat/CopyMessage";
import type { ChatTaskOffer, ChatTaskRef, ChatTaskTarget } from "../chat/journalRows";
import { PlaybookRingMark } from "../PlaybookRing";
import { useBoardTask, useTaskActivityMap } from "../sync/board";
import { promptChatThread } from "../sync/chat";
import { readPlaybook } from "../sync/playbooks";
import { useRepoSettings } from "../sync/settings";
import { createTaskForRepo } from "../sync/tasks";
import type { PlaybookRef, ScopedPlaybook, TaskActivityStatus } from "../types";
import { useStartingBranches } from "../useStartingBranches";
import { ChatModelBar } from "./ChatModelBar";
import { errorMessage } from "./chatThreadSession";

/**
 * The conversation a task card sits in: its repository and thread, the two ways to open a task (beside the chat, or as
 * the task's own page), the new-task form for an offer, the repositories the create page would offer, and the Providers
 * dialog. Absent where a conversation has no such pane (a task's own sessions), and there no card shows.
 */
export const OpenChatTaskContext = createContext<{
  repoPath: string;
  threadId: string;
  open: (task: ChatTaskRef) => void;
  openPage: (task: ChatTaskRef) => void;
  openEditor: (offer: ChatTaskOffer, target?: ChatTaskTarget) => void;
  openProviders: () => void;
  knownRepos?: string[];
} | null>(null);

const STATE: Record<TaskActivityStatus, string> = {
  running: "Running",
  waiting_for_input: "Waiting on you",
  waiting_for_approval: "Waiting on you",
  failed: "Failed",
  completed: "Completed",
};

// ponytail: the task an offer became is remembered on this machine only, so another device shows Create task again.
// The journal would hold it if the daemon recorded the create against the call.
const madeKey = (id: string) => `alinery.chatProposalTask.${id}`;
// The repository it was made in: an offer may create outside the conversation's own repository.
const madeRepoKey = (id: string) => `alinery.chatProposalTaskRepo.${id}`;
function readMade(id: string): { slug: string; repo: string } | null {
  try {
    const slug = localStorage.getItem(madeKey(id));
    return slug ? { slug, repo: localStorage.getItem(madeRepoKey(id)) ?? "" } : null;
  } catch {
    return null;
  }
}

/**
 * A task in the conversation, offered or made: its playbook, its name and what it is about, open or closed. An offer
 * carries Create task, which makes the task started, and the repository and starting branch it will be created from,
 * both changeable there; a made task carries the two ways to open it. `task` is set when the agent made the task itself.
 */
export function ChatTaskCard({ id, offer, task }: { id: string; offer: ChatTaskOffer; task?: ChatTaskRef }) {
  const pane = useContext(OpenChatTaskContext);
  const [slug, setSlug] = useState(() => task?.slug ?? readMade(id)?.slug ?? null);
  const [madeRepo, setMadeRepo] = useState(() => task?.repoPath ?? readMade(id)?.repo ?? "");
  const [pickedRepo, setPickedRepo] = useState("");
  const repoPath = (slug ? madeRepo : pickedRepo) || pane?.repoPath || "";
  const [expanded, setExpanded] = useState(!slug);
  const [playbook, setPlaybook] = useState<{ repoPath: string; scoped: ScopedPlaybook } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const live = useBoardTask(pane && slug ? repoPath : undefined, slug ?? "");
  const activity = useTaskActivityMap(slug ? [{ repoPath, taskSlug: slug }] : [], Boolean(pane && slug))[`${repoPath}:${slug}`]?.status;
  const defaultModel = useRepoSettings(pane && !slug ? repoPath : "").settings?.effective.defaults.model;
  // The repository and starting branch the Create task will use, the same choices the create page offers.
  const branches = useStartingBranches(pane && !slug ? repoPath : "", null);
  const repoChoices = !repoPath || (pane?.knownRepos ?? []).includes(repoPath) ? (pane?.knownRepos ?? []) : [repoPath, ...(pane?.knownRepos ?? [])];
  const [pickedModel, setPickedModel] = useState("");
  const model = pickedModel || defaultModel || "";
  const scope = offer.playbook?.scope;
  const key = offer.playbook?.key;
  useEffect(() => {
    if (!pane || !repoPath || !scope || !key) return;
    let current = true;
    readPlaybook({ scope, key } as PlaybookRef, repoPath).then(
      (found) => current && setPlaybook({ repoPath, scoped: found }),
      (e) => current && !slug && setError(errorMessage(e)),
    );
    return () => {
      current = false;
    };
  }, [pane, repoPath, scope, key, slug]);
  if (!pane) return null;
  const made = slug ? { repoPath, slug, name: offer.name } : null;
  // The playbook the task is created from must exist in the repository it is created in; a re-read after a
  // repository change stands for the new repository only.
  const scopedPlaybook = playbook && playbook.repoPath === repoPath ? playbook.scoped : null;

  async function create() {
    if (!scopedPlaybook || !pane || !branches.choices.ready) return;
    setBusy(true);
    setError("");
    try {
      const result = await createTaskForRepo({
        repoPath,
        request: {
          name: offer.name,
          description: offer.description,
          playbook: { reference: scopedPlaybook.source.reference, source: scopedPlaybook.source_text },
          // Unpicked, the daemon's own default stands.
          ...(pickedModel ? { launch_defaults: { harness: "vinculum", model: pickedModel } } : {}),
          base_ref: branches.baseRef,
          start: true,
        },
      });
      if (!result.task) throw new Error(result.errors.map((e) => e.message).join("; ") || "The task was not created.");
      const created = result.task.slug;
      try {
        localStorage.setItem(madeKey(id), created);
        localStorage.setItem(madeRepoKey(id), repoPath);
      } catch {
        // Without storage the card still becomes the task for this visit.
      }
      setSlug(created);
      setMadeRepo(repoPath);
      setExpanded(false);
      pane.open({ repoPath, slug: created, name: offer.name });
      if (result.errors.length) setError(result.errors.map((e) => e.message).join("; "));
      // ponytail: the agent hears of the create as a message from the user, which it answers. A note that starts no
      // turn needs a daemon call for it.
      void promptChatThread(
        pane.repoPath,
        pane.threadId,
        `For your information, no reply or action needed: I pressed Create task. "${offer.name}" now exists as task ${created} and is running.`,
      ).catch(() => {});
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const revise = () =>
    void promptChatThread(
      pane.repoPath,
      pane.threadId,
      `I want to revise the proposed task "${offer.name}" before creating it. Ask me what I would like to change, then propose it again.`,
    ).catch((e) => setError(errorMessage(e)));
  const playbookTitle = scopedPlaybook?.definition.title ?? live?.playbook_title ?? key ?? "Task";
  const state = made ? (activity ? STATE[activity] : "Created") : "Proposed task";
  const name = live?.name || offer.name;
  return (
    <section className="chat-task" aria-label={`${state}: ${name}`}>
      <button type="button" className="chat-task-head" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
        {scopedPlaybook ? <PlaybookRingMark steps={scopedPlaybook.definition.step} /> : <span className="chat-task-ring-gap" />}
        <span className="chat-task-titles">
          <span className="chat-task-kicker">
            {[playbookTitle, made ? live?.current_step_title : ""].filter(Boolean).join(" · ")}
            <span className="chat-task-state" data-state={made ? (activity ?? "created") : "proposed"}>
              {state}
            </span>
          </span>
          <span className="chat-task-name">{name}</span>
        </span>
        <ChevronRight className="chat-task-chev" size={14} aria-hidden="true" />
      </button>
      {expanded && offer.description ? (
        <div className="chat-task-ticket">
          <ChatMarkdown text={offer.description} showBlockCopyButtons={false} />
        </div>
      ) : null}
      {error ? (
        <div className="chat-task-error" role="alert">
          {error}
        </div>
      ) : null}
      {!made ? (
        <div className="create-repository-source">
          <label className="create-field">
            <span>Repository</span>
            <span className="field-select">
              <select
                value={repoPath}
                disabled={busy}
                onChange={(event) => {
                  setError("");
                  setPickedRepo(event.target.value);
                  branches.refresh(true);
                }}
              >
                {repoChoices.map((repo) => (
                  <option key={repo} value={repo}>
                    {repo}
                  </option>
                ))}
              </select>
              <ChevronDown size={16} strokeWidth={1.5} aria-hidden="true" />
            </span>
          </label>
          <div className="create-source-field">
            <label className="create-field">
              <span>Starting branch</span>
              <span className="field-select">
                <select
                  value={branches.baseRef ?? ""}
                  disabled={branches.loading || !!branches.error || busy}
                  onChange={(event) => {
                    const next = event.target.value;
                    if (!branches.choices.options.some((option) => option.value === next)) return;
                    branches.pickBaseRef(next);
                  }}
                >
                  {branches.baseRef === null ? (
                    <option value="" disabled>
                      {branches.loading ? "Loading…" : "Choose a branch"}
                    </option>
                  ) : null}
                  {branches.baseRef !== null && !branches.choices.options.some((option) => option.value === branches.baseRef) ? (
                    <option value={branches.baseRef} disabled>
                      {branches.choices.unavailableLabel}
                    </option>
                  ) : null}
                  {branches.choices.options.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <ChevronDown size={16} strokeWidth={1.5} aria-hidden="true" />
              </span>
            </label>
            {branches.error ? (
              <button type="button" className="btn ghost" aria-label="Retry starting branches" disabled={branches.loading || busy} onClick={() => branches.refresh(false)}>
                Retry
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      {!made && branches.choices.problem ? (
        <div className="hint create-source-hint" role="status">
          {branches.choices.problem}
        </div>
      ) : null}
      <div className="chat-task-actions">
        {made ? (
          <>
            <button type="button" className="btn primary small" onClick={() => pane.open(made)}>
              View here
            </button>
            <button type="button" className="btn ghost small" onClick={() => pane.openPage(made)}>
              Open in Tasks
            </button>
          </>
        ) : (
          <>
            <button type="button" className="btn primary small" disabled={!scopedPlaybook || busy || !branches.choices.ready} onClick={() => void create()}>
              {busy ? "Creating…" : "Create task"}
            </button>
            <button type="button" className="btn ghost small" disabled={busy} onClick={revise}>
              Revise with Ava
            </button>
            <button type="button" className="btn ghost small" disabled={busy} onClick={() => pane.openEditor(offer, { repoPath, baseRef: branches.baseRef })}>
              Open in editor
            </button>
            {model ? (
              <ChatModelBar
                icon={<Bot size={14} aria-hidden="true" />}
                model={model}
                repoPath={repoPath}
                title="The model this task's sessions start on"
                thinking={undefined}
                thinkingLevels={undefined}
                disabledReason={null}
                onPickModel={setPickedModel}
                onPickThinking={() => {}}
                onProviders={pane.openProviders}
              />
            ) : null}
          </>
        )}
      </div>
    </section>
  );
}
