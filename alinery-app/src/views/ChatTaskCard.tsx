import { ArrowUpRight } from "lucide-react";
import { createContext, useContext } from "react";
import type { ChatTaskRef } from "../chat/journalRows";
import { useBoardTask } from "../sync/board";

/** Opens a task beside the conversation. Absent where a conversation has no such pane (a task's own sessions). */
export const OpenChatTaskContext = createContext<((task: ChatTaskRef) => void) | null>(null);

/** A task the agent made, in the conversation: its name, where its playbook is, and the way to open it beside the chat. */
export function ChatTaskCard({ task }: { task: ChatTaskRef }) {
  const open = useContext(OpenChatTaskContext);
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
