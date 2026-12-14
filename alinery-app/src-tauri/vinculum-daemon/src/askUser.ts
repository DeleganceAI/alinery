// alinery_ask_user: how a task session's agent asks the user something. It does not block. The questions go into the
// Attention doc, so they survive a restart, mark the session as waiting for input and show as a card above the composer
// (QuestionCard.tsx); the agent ends its turn. The answers are the user's next message in `Q: … / A: …` form — one pair
// per question — which clears the wait (`prompt` in main.ts). Any other message the user sends also clears the wait but
// is new input, not an answer.
import { randomUUID } from "node:crypto";
import { Type } from "@earendil-works/pi-ai";
import { type ConversationId, defineDoc, defineExtension, defineTool, section } from "@earendil-works/pi-durable";
import { askedQuestions, type WaitQuestion } from "./domain/sessions.ts";

export const Attention = defineDoc<{ wait: null | { kind: "input" | "approval"; correlationId: string; prompt?: string; questions?: WaitQuestion[] } }>({
  kind: "alinery.attention",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  checkpointWhen: () => false,
  initial: () => ({ wait: null }),
});

const ASK_INSTRUCTION =
  "When you need the user to decide or clarify something before you can continue, call alinery_ask_user with every open question, then end your turn. Do not ask in prose alone: only the tool shows the user that you are waiting. The user's reply answers your questions when it is in `Q: … / A: …` form; any other message is new input, not an answer.";

/** `isTask` says whether the calling conversation is a task session; `hasQueued`, whether a message of the user's already waits on it. */
export function askUserExtension(isTask: (env: unknown, conversationId: ConversationId) => boolean, hasQueued: (env: unknown, conversationId: ConversationId) => Promise<boolean> = async () => false) {
  const tool = defineTool({
    name: "alinery_ask_user",
    description:
      "Ask the user one or more questions. They see a card with each question and its options, and can also type their own answer. " +
      "The call returns at once; end your turn after it. The answers arrive as the user's next message in `Q: … / A: …` form, one pair per question. Any other message is new input, not an answer to these questions.",
    parameters: Type.Object({
      questions: Type.Array(
        Type.Object({
          question: Type.String({ description: "One question, complete on its own." }),
          options: Type.Optional(
            Type.Array(Type.Object({ label: Type.String({ description: "A short answer the user can pick." }), description: Type.Optional(Type.String({ description: "One line on what picking it means." })), recommended: Type.Optional(Type.Boolean({ description: "True on the one option you recommend, if any. Do not write it in the label." })) }), {
              description: "Suggested answers. Leave out for a free-text question.",
            }),
          ),
        }),
        { minItems: 1 },
      ),
    }),
    execute: async (args, api, context) => {
      if (!isTask(api.env, api.conversationId)) return { output: [{ type: "text", text: "Only a task session can ask this way. Ask in your reply instead." }], isError: true };
      const questions = askedQuestions(args.questions);
      if (questions.length === 0) return { output: [{ type: "text", text: "Give at least one question with text." }], isError: true };
      // That message runs as the next turn and would leave these questions on screen, already overtaken.
      const overtaken = { output: [{ type: "text" as const, text: "Not shown: the user already sent a message that is waiting for you. End your turn and read it first, then ask again if you still need to." }] };
      if (await hasQueued(api.env, api.conversationId)) return overtaken;
      const correlationId = randomUUID();
      await api.commit(async (tx) => {
        (await tx.doc(Attention, api.conversationId)).wait = { kind: "input", correlationId, prompt: questions[0]?.question, questions };
      }, context);
      // The check above and the write are two steps, and a message can arrive between them. Its sender looked for a
      // question to clear before this one existed, so it is taken back here: one side or the other always sees both.
      if (await hasQueued(api.env, api.conversationId)) {
        await api.commit(async (tx) => {
          const attention = await tx.doc(Attention, api.conversationId);
          if (attention.wait?.correlationId === correlationId) attention.wait = null;
        }, context);
        return overtaken;
      }
      return { output: [{ type: "text", text: `Shown to the user (${questions.length} question${questions.length === 1 ? "" : "s"}). End your turn now; the reply arrives as your next message in Q: … / A: … form — anything else is new input.` }] };
    },
  });
  return { tool, extension: defineExtension({ name: "alinery-ask-user", tools: [tool], sections: [section("ask-user", (input) => (isTask(input.env, input.conversationId) ? ASK_INSTRUCTION : undefined))] }) };
}
