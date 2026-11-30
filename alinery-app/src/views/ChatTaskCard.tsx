import { ArrowUpRight } from "lucide-react";
import { createContext, useContext, useEffect, useState } from "react";
import { ChatMarkdown } from "../chat/CopyMessage";
import type { ChatTaskProposal, ChatTaskRef } from "../chat/journalRows";
import { PlaybookRingMark } from "../PlaybookRing";
import { useBoardTask } from "../sync/board";
import { readPlaybook } from "../sync/playbooks";
import { createTaskForRepo } from "../sync/tasks";
import type { PlaybookRef, ScopedPlaybook } from "../types";
import { errorMessage } from "./chatThreadSession";

/** The conversation's repository and the way to open a task beside it. Absent where a conversation has no such pane (a task's own sessions). */
export const OpenChatTaskContext = createContext<{ repoPath: string; open: (task: ChatTaskRef) => void } | null>(null);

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

/** A task the agent offers: its playbook, its ticket, and the button that makes and starts it. Once made it is the task's card. */
export function ChatTaskProposalCard({ id, proposal }: { id: string; proposal: ChatTaskProposal }) {
  const pane = useContext(OpenChatTaskContext);
  const repoPath = pane?.repoPath ?? "";
  const { scope, key } = proposal.playbook;
  const [slug, setSlug] = useState(() => readMade(id));
  const [playbook, setPlaybook] = useState<ScopedPlaybook | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!repoPath || slug) return;
    let live = true;
    readPlaybook({ scope, key } as PlaybookRef, repoPath).then(
      (found) => live && setPlaybook(found),
      (e) => live && setError(errorMessage(e)),
    );
    return () => {
      live = false;
    };
  }, [repoPath, scope, key, slug]);
  if (!pane) return null;
  if (slug) return <ChatTaskCard task={{ repoPath, slug, name: proposal.name }} />;

  async function create() {
    if (!playbook || !pane) return;
    setBusy(true);
    setError("");
    try {
      const result = await createTaskForRepo({
        repoPath,
        request: { name: proposal.name, description: proposal.description, playbook: { reference: playbook.source.reference, source: playbook.source_text }, start: true },
      });
      if (!result.task) throw new Error(result.errors.map((e) => e.message).join("; ") || "The task was not created.");
      try {
        localStorage.setItem(madeKey(id), result.task.slug);
      } catch {
        // Without storage the card still becomes the task for this visit.
      }
      setSlug(result.task.slug);
      pane.open({ repoPath, slug: result.task.slug, name: proposal.name });
      if (result.errors.length) setError(result.errors.map((e) => e.message).join("; "));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="chat-task-proposal" aria-label={`Proposed task: ${proposal.name}`}>
      <header className="chat-task-proposal-head">
        {playbook ? <PlaybookRingMark steps={playbook.definition.step} /> : null}
        <span className="chat-task-proposal-playbook">
          {playbook ? playbook.definition.title : key}
          {playbook ? <span className="chat-task-card-step"> · {playbook.definition.step.length} steps</span> : null}
        </span>
      </header>
      <div className="chat-task-card-name">{proposal.name}</div>
      {proposal.description ? (
        <div className="chat-task-proposal-ticket">
          <ChatMarkdown text={proposal.description} showBlockCopyButtons={false} />
        </div>
      ) : null}
      {error ? (
        <div className="chat-task-proposal-error" role="alert">
          {error}
        </div>
      ) : null}
      <button type="button" className="btn primary small" disabled={!playbook || busy} onClick={() => void create()}>
        {busy ? "Creating…" : "Create task"}
      </button>
    </section>
  );
}

/** A task the agent made, in the conversation: its name, where its playbook is, and the way to open it beside the chat. */
export function ChatTaskCard({ task }: { task: ChatTaskRef }) {
  const open = useContext(OpenChatTaskContext)?.open;
  const live = useBoardTask(open ? task.repoPath : undefined, task.slug);
  if (!open) return null;
  const step = [live?.playbook_title, live?.current_step_title].filter(Boolean).join(" · ");
  return (
    <button type="button" className="chat-task-card" onClick={() => open(task)}>
      <span className="chat-task-card-name">{live?.name || task.name}</span>
      <span className="chat-task-card-step">{step || "Task"}</span>
      <span className="chat-task-card-open">
        Open <ArrowUpRight size={12} aria-hidden="true" />
      </span>
    </button>
  );
}
