import {
  CommandId,
  MessageId,
  type OrchestrationV2AppThread,
  OrchestratorMcpFailure,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";

import { firstLineTitle } from "../../firstLineTitle.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { dispatchFailure, newCommandId, readThread } from "../../threadAccess.ts";
import { MessageToolkit } from "./tools.ts";

const SIDE_CHAT_TITLE_MAX = 80;

/** Another agent started the thread and reads its result, on this machine or a linked one. */
const isSubagentThread = (thread: OrchestrationV2AppThread) =>
  thread.lineage.relationshipToParent === "subagent" || thread.delegatedFrom !== undefined;

const handlers = {
  send_to_user: McpToolAccess.actsAsCaller((input) =>
    Effect.succeed({
      sentMessage: input.message,
      message: "Shown to the user. Don't repeat it.",
    }),
  ),
  ask_user: McpToolAccess.actsAsCaller((input, activeRunId) =>
    Effect.gen(function* () {
      if (activeRunId === null) {
        return yield* new OrchestratorMcpFailure({
          code: "parent_not_active",
          message: "A question card needs a running turn. Put the question in your reply instead.",
        });
      }
      const { threads, projection } = yield* readThread();
      if (isSubagentThread(projection.thread)) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            "A subagent does not ask the user. Go on with your assumption and name it in your result, or end your turn with the question: the agent that started you answers it.",
        });
      }
      const random = yield* SecureRandom.SecureRandom;
      const key = yield* random.uuidV4();
      const itemId = TurnItemId.make(`turn-item:ask-user:${key}`);
      const last = input.questions.length - 1;
      const [first, ...rest] = input.questions.map((question, index) => ({
        id: String(index),
        header: question.header ?? "Question",
        question:
          index === last
            ? `${question.question}\n\nUntil you answer: ${input.assumption}`
            : question.question,
        options: (question.options ?? []).map(({ label, description }) => ({
          label,
          description: description ?? label,
        })),
        ...(question.multiSelect === undefined ? {} : { multiSelect: question.multiSelect }),
      }));
      yield* threads
        .dispatch({
          type: "user_input_request.record",
          commandId: CommandId.make(`mcp:ask-user:${key}`),
          threadId: projection.thread.id,
          runId: activeRunId,
          requestId: RuntimeRequestId.make(`ask-user:${key}`),
          turnItemId: itemId,
          questions: [first!, ...rest],
        })
        .pipe(Effect.mapError(dispatchFailure));
      return {
        itemId,
        message: "The card is showing. Carry on with your assumption; don't wait or ask again.",
      };
    }),
  ),
  open_side_chat: McpToolAccess.actsAsCaller(({ question }) =>
    Effect.gen(function* () {
      const { threads, projection, scope } = yield* readThread();
      const { thread } = projection;
      if (thread.lineage.sideChat === true || isSubagentThread(thread)) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            "Side chats belong to the user's main threads, and this is a subagent or a side chat. Answer here instead.",
        });
      }
      const commandId = yield* newCommandId();
      const threadId = ThreadId.make(`${commandId}:side-chat`);
      // The first message names the side chat, as it does for one the user starts.
      const title = Array.from(firstLineTitle(question) ?? question)
        .slice(0, SIDE_CHAT_TITLE_MAX)
        .join("");
      yield* threads
        .dispatch({
          type: "thread.fork",
          commandId,
          sourceThreadId: thread.id,
          targetThreadId: threadId,
          sourcePoint: { type: "latest_stable" },
          sideChat: true,
          title,
          createdBy: "agent",
          creationSource: "mcp",
        })
        .pipe(Effect.mapError(dispatchFailure));
      yield* threads
        .dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`${commandId}:question`),
          threadId,
          messageId: MessageId.make(`${commandId}:question`),
          text: question,
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "agent",
          creationSource: "mcp",
        })
        .pipe(
          Effect.mapError(dispatchFailure),
          // Nobody would answer in a side chat that never got its question.
          Effect.tapError(() =>
            threads
              .dispatch({
                type: "thread.delete",
                commandId: CommandId.make(`${commandId}:discard`),
                threadId,
                onlyIfUnused: true,
              })
              .pipe(Effect.ignore({ log: true })),
          ),
        );
      return { threadId, link: McpInvocationContext.threadLinkFor(scope, threadId, title) };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof MessageToolkit.tools>;

export const layer = McpToolAccess.toLayer(MessageToolkit, handlers);
