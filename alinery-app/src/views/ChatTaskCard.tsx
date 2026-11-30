import { ChevronRight } from "lucide-react";
import { createContext, useContext, useEffect, useState } from "react";
import { ChatMarkdown } from "../chat/CopyMessage";
import type { ChatTaskOffer, ChatTaskRef } from "../chat/journalRows";
import { PlaybookRingMark } from "../PlaybookRing";
import { useBoardTask } from "../sync/board";
import { promptChatThread } from "../sync/chat";
import { readPlaybook } from "../sync/playbooks";
import { useRepoSettings } from "../sync/settings";
import { createTaskForRepo } from "../sync/tasks";
import type { PlaybookRef, ScopedPlaybook } from "../types";
import { errorMessage } from "./chatThreadSession";

/**
 * The conversation a task card sits in: its repository and thread, and the two ways to open a task (beside the chat, or
 * as the task's own page). Absent where a conversation has no such pane (a task's own sessions), and there no card shows.
 */
export const OpenChatTaskContext = createContext<{ repoPath: string; threadId: string; open: (task: ChatTaskRef) => void; openPage: (task: ChatTaskRef) => void } | null>(null);

// ponytail: the task an offer became is remembered on this machine only, so another device shows Create task again.
// The journal would hold it if the daemon recorded the create against the call.
const madeKey = (id: string) => `alinery.chatProposalTask.${id}`;
function readMade(id: string): string | null {
  try {
    return localStorage.getItem(madeKey(id));
  } catch {
    return null;
  }
}

/** The ticket's first sentence: what a closed card says the task is about. */
export function ticketSummary(markdown: string): string {
  const line =
    markdown
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith("#")) ?? "";
  return /^.*?[.!?](?=\s|$)/.exec(line)?.[0] ?? line;
}

/**
 * A task in the conversation, offered or made: its playbook, its name and what it is about, open or closed. An offer
 * carries Create task, which makes the task started; a made task carries the two ways to open it. `task` is set when
 * the agent made the task itself.
 */
export function ChatTaskCard({ id, offer, task }: { id: string; offer: ChatTaskOffer; task?: ChatTaskRef }) {
  const pane = useContext(OpenChatTaskContext);
  const repoPath = task?.repoPath ?? pane?.repoPath ?? "";
  const [slug, setSlug] = useState(() => task?.slug ?? readMade(id));
  const [expanded, setExpanded] = useState(!slug);
  const [playbook, setPlaybook] = useState<ScopedPlaybook | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const live = useBoardTask(pane && slug ? repoPath : undefined, slug ?? "");
  const model = useRepoSettings(pane && !slug ? repoPath : "").settings?.effective.defaults.model;
  const scope = offer.playbook?.scope;
  const key = offer.playbook?.key;
  useEffect(() => {
    if (!pane || !repoPath || !scope || !key) return;
    let current = true;
    readPlaybook({ scope, key } as PlaybookRef, repoPath).then(
      (found) => current && setPlaybook(found),
      (e) => current && !slug && setError(errorMessage(e)),
    );
    return () => {
      current = false;
    };
  }, [pane, repoPath, scope, key, slug]);
  if (!pane) return null;
  const made = slug ? { repoPath, slug, name: offer.name } : null;

  async function create() {
    if (!playbook || !pane) return;
    setBusy(true);
    setError("");
    try {
      const result = await createTaskForRepo({
        repoPath,
        request: { name: offer.name, description: offer.description, playbook: { reference: playbook.source.reference, source: playbook.source_text }, start: true },
      });
      if (!result.task) throw new Error(result.errors.map((e) => e.message).join("; ") || "The task was not created.");
      const created = result.task.slug;
      try {
        localStorage.setItem(madeKey(id), created);
      } catch {
        // Without storage the card still becomes the task for this visit.
      }
      setSlug(created);
      setExpanded(false);
      pane.open({ repoPath, slug: created, name: offer.name });
      if (result.errors.length) setError(result.errors.map((e) => e.message).join("; "));
      // ponytail: the agent hears of the create as a message from the user, which it answers. A note that starts no
      // turn needs a daemon call for it.
      void promptChatThread(
        repoPath,
        pane.threadId,
        `For your information, no reply or action needed: I pressed Create task. "${offer.name}" now exists as task ${created} and is running.`,
      ).catch(() => {});
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const playbookTitle = playbook?.definition.title ?? live?.playbook_title ?? key ?? "Task";
  const status = made ? (live?.current_step_title ?? "Created") : "Proposed task";
  const name = live?.name || offer.name;
  return (
    <section className="chat-task" data-made={made ? "yes" : "no"} aria-label={`${made ? "Task" : "Proposed task"}: ${name}`}>
      <button type="button" className="chat-task-head" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}>
        {playbook ? <PlaybookRingMark steps={playbook.definition.step} /> : <span className="chat-task-ring-gap" />}
        <span className="chat-task-titles">
          <span className="chat-task-kicker">
            {playbookTitle} · {status}
          </span>
          <span className="chat-task-name">{name}</span>
          {!expanded && offer.description ? <span className="chat-task-summary">{ticketSummary(offer.description)}</span> : null}
        </span>
        <ChevronRight className="chat-task-chev" size={14} aria-hidden="true" />
      </button>
      {expanded ? (
        <div className="chat-task-body">
          {offer.description ? (
            <div className="chat-task-ticket">
              <ChatMarkdown text={offer.description} showBlockCopyButtons={false} />
            </div>
          ) : null}
          <dl className="chat-task-facts">
            {playbook ? (
              <>
                <dt>Playbook</dt>
                <dd>
                  {playbook.definition.title} · {playbook.definition.step.map((step) => step.title || step.key).join(" → ")}
                </dd>
              </>
            ) : null}
            {!made && model ? (
              <>
                <dt>Model</dt>
                <dd>{model}</dd>
              </>
            ) : null}
          </dl>
        </div>
      ) : null}
      {error ? (
        <div className="chat-task-error" role="alert">
          {error}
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
          <button type="button" className="btn primary small" disabled={!playbook || busy} onClick={() => void create()}>
            {busy ? "Creating…" : "Create task"}
          </button>
        )}
      </div>
    </section>
  );
}
