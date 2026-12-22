import { type UIEvent, useLayoutEffect, useMemo, useRef } from "react";
import { ChatComposer } from "../ChatComposer";
import { withLocalBuiltins } from "../chat/commands";
import type { ChatPrefs } from "../chat/visibility";
import * as ipc from "../ipc";
import { readChatThreadImage } from "../sync/chat";
import { toast } from "../toast";
import type { ChatThread } from "../types";
import { ChatPane } from "./ChatPane";
import type { ChatThreadHandle } from "./chatThreadSession";

/** One thread's conversation and composer, without a rail or a title: the pinned window's body, and a chat picked on Home. */
export function ChatThreadBody({ chat, thread, visibility }: { chat: ChatThreadHandle; thread: ChatThread; visibility: ChatPrefs }) {
  const root = useRef<HTMLDivElement>(null);
  const pinToEnd = useRef(true);
  const compactionState = useMemo(
    () => (chat.observation?.state ? { compactions: chat.observation.state.compactions, failure: chat.observation.state.compactionFailure } : undefined),
    [chat.observation?.state],
  );

  // A prompt's images are the thread's own copies, read back by name. The scope names the thread, so a
  // cached read from one thread is never served to another.
  const repo = thread.repo_path;
  const id = thread.session.id;
  const readThreadImages = useMemo(() => ({ scope: `thread:${repo}/${id}`, read: (name: string) => readChatThreadImage(repo, id, name) }), [repo, id]);

  // The journal usually arrives a frame after the pane. Stay armed until there is something to land on,
  // then stop so a later message follows the auto-scroll setting instead of this reopen.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the list mounts with the thread, which can happen before the journal replaces the empty entries
  useLayoutEffect(() => {
    if (!pinToEnd.current) return;
    const list = root.current?.querySelector<HTMLElement>(".chat-list");
    if (!list) return;
    list.scrollTop = list.scrollHeight;
    if (!pinToEnd.current) return;
    if (list.scrollHeight > list.clientHeight || chat.transcript.entries.length > 0) pinToEnd.current = false;
  }, [repo, id, chat.transcript.entries]);

  const releasePinIfScrolledAway = (event: UIEvent<HTMLElement>) => {
    if (!pinToEnd.current) return;
    const list = event.target;
    if (!(list instanceof HTMLElement) || !list.classList.contains("chat-list")) return;
    if (list.scrollHeight - list.scrollTop - list.clientHeight >= 72) pinToEnd.current = false;
  };

  return (
    <div className="quick-chat-body" ref={root} onScrollCapture={releasePinIfScrolledAway}>
      {chat.inTerminal ? (
        <div className="quick-chat-empty">
          <p>This thread is open in the terminal.</p>
        </div>
      ) : (
        <ChatPane
          entries={chat.transcript.entries}
          status={chat.activity.status}
          compactionState={compactionState}
          visibility={visibility}
          atStart={chat.transcript.fileStart === 0}
          turnRetry={chat.turnRetry}
          onRetryStalled={chat.retryStalled}
          agentBusy={chat.observation?.state?.agent.state === "busy"}
          readImage={readThreadImages}
        />
      )}
      {chat.disconnected !== null ? (
        <div className="chat-banner" role="alert">
          <span>Lost the connection to Ava in this thread.</span>
          <button type="button" className="btn small" onClick={() => chat.reconnect()}>
            Reconnect
          </button>
        </div>
      ) : chat.canRecover ? (
        <div className="chat-banner chat-banner-recover" role="status">
          <span>This thread exited. The conversation is saved.</span>
          <button type="button" className="btn small" onClick={() => chat.recover()}>
            Recover
          </button>
        </div>
      ) : null}
      {chat.error ? (
        <div className="chat-banner" role="alert">
          <span>{chat.error}</span>
        </div>
      ) : null}
      {chat.inTerminal ? null : (
        <ChatComposer
          body={chat.draft}
          status={chat.activity.status}
          catalog={withLocalBuiltins(chat.transcript.commands)}
          sending={chat.sending}
          showHints={visibility.showComposerHints}
          attachments={chat.attachments}
          onAttach={() => {
            void ipc
              .pickAttachmentFilesDialog()
              .then((paths) => chat.stagePaths(paths))
              .catch((error: unknown) => toast.error(String(error)));
          }}
          onRemoveAttachment={(id) => chat.removeAttachment(id)}
          onClear={() => chat.clearComposer()}
          onPasteFiles={chat.stageBlobs}
          onBodyChange={chat.setDraft}
          onSend={() => {
            chat.send();
          }}
          onAbort={chat.abort}
          onSendNow={chat.sendNowEnabled ? () => chat.sendNow() : undefined}
          sendNowEnabled={chat.sendNowEnabled}
          queued={chat.transcript.queued}
          onRemoveQueued={chat.removeQueued}
        />
      )}
    </div>
  );
}
