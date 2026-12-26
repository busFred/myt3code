import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { SEND_TO_USER_MAX_LENGTH, SEND_TO_USER_TOOL_NAME } from "@t3tools/shared/toolOutput";
import * as Schema from "effect/Schema";
import * as McpSchema from "effect/ai/McpSchema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";
import {
  ThreadId,
  TrimmedNonEmptyString,
  TurnItemId,
  PositiveInt,
} from "@t3tools/contracts/baseSchemas";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";

// Claude 5.1+ returns text written before a tool call only as a short summary; tool input arrives intact.
// It affects only the caller's thread, so read-only sandboxes and plan mode may use it.
const SendToUserTool = Tool.make(SEND_TO_USER_TOOL_NAME, {
  description:
    "Show the user a Markdown message in this thread, exactly as written, before your turn ends. Use it for content the user must read in full mid-turn, such as a draft, a code block, or what a question you are about to ask refers to: sent directly before a question that waits, it shows on that card too. Don't repeat it in your reply.",
  parameters: Schema.Struct({
    message: Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(SEND_TO_USER_MAX_LENGTH),
    ).annotate({ description: "Markdown, shown verbatim." }),
  }),
  success: Schema.Struct({
    sentMessage: Schema.String,
    message: Schema.String,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
  ],
})
  .annotate(Tool.Title, "Send a message to the user")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients)
  // Claude Code defers MCP tools behind ToolSearch; Anthropic says to declare this from the first request.
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true });

/** Says how long a refused text is, so the agent knows how much to cut. */
const cardText = (field: string, maxLength: number) =>
  TrimmedNonEmptyString.check(
    Schema.makeFilter(
      (text: string) =>
        text.length <= maxLength ||
        `\`${field}\` is ${text.length} characters long, the limit is ${maxLength}`,
      { toJsonSchema: () => ({ maxLength }) },
    ),
  );
const CONTEXT_MAX_LENGTH = 8_000;

const AskUserTool = Tool.make("ask_user", {
  description:
    "Show the user a question card without waiting. Write it for someone who opens it the next morning and remembers nothing: `context` says what this is about, what you found, what each choice means and what happens without an answer. Put the pictures and tables they need there, never point at a message. Question: one or two plain sentences. Options: a few words. Returns at once: go on with your assumption. The answer comes later as a message that repeats the question; a dismissed card sends nothing. If you cannot safely go on without the answer, use your blocking question tool instead. Not for subagents: put the question in your result.",
  parameters: Schema.Struct({
    context: Schema.optional(cardText("context", CONTEXT_MAX_LENGTH)).annotate({
      description:
        "Markdown above the question. Pictures and HTML pages by absolute path, each on its own line: ![title](/abs/page.html).",
    }),
    questions: Schema.optional(
      Schema.Array(
        Schema.Struct({
          question: cardText("question", 600),
          context: Schema.optional(cardText("context", CONTEXT_MAX_LENGTH)).annotate({
            description:
              "What this one of several questions is about, with its pictures and pages. The card's `context` then keeps one or two sentences for all of them.",
          }),
          header: Schema.optional(cardText("header", 40)).annotate({ description: "1-3 words." }),
          options: Schema.optional(
            Schema.Array(
              Schema.Struct({
                label: cardText("label", 80),
                description: Schema.optional(cardText("description", 300)),
                preview: Schema.optional(cardText("preview", 2_000)).annotate({
                  description: "Markdown under the option.",
                }),
              }),
            ).check(Schema.isMaxLength(9)),
          ).annotate({ description: "The user can always type an answer instead." }),
          multiSelect: Schema.optional(Schema.Boolean),
        }),
      ).check(Schema.isMinLength(1), Schema.isMaxLength(4)),
    ),
    assumption: Schema.optional(cardText("assumption", 400)).annotate({
      description: "What you do until they answer. Shown on the card.",
    }),
    itemId: Schema.optional(TurnItemId).annotate({
      description:
        "Of a card still open: replaces its `context` and nothing else. A new card needs `questions` and `assumption` instead.",
    }),
    questionNumber: Schema.optional(PositiveInt).annotate({
      description: "With `itemId`: replaces that question's own `context`. 1 is the first.",
    }),
  }),
  success: Schema.Struct({ itemId: TurnItemId, message: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SecureRandom.SecureRandom,
    HtmlRender.HtmlRender,
  ],
})
  .annotate(Tool.Title, "Ask the user without waiting")
  // Like send_to_user, it only shows something in the caller's thread, so plan mode may use it.
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenOutsideUserThreads)
  // Behind ToolSearch it loses to Claude Code's own AskUserQuestion, which always blocks.
  .annotate(Tool.Meta, { "anthropic/alwaysLoad": true });

const OpenSideChatTool = Tool.make("open_side_chat", {
  description:
    "Open a side chat of this thread that starts with the user's question; an agent answers it there with this thread's context. Only when the user asked for a side chat or picked one on a card: never suggest one. It opens beside this thread if the user has it in front. Give its `link` in your reply, and don't answer the question here too.",
  parameters: Schema.Struct({
    question: cardText("question", SEND_TO_USER_MAX_LENGTH).annotate({
      description: "The user's question or topic, in their words.",
    }),
  }),
  success: Schema.Struct({ threadId: ThreadId, link: Schema.String }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Open a side chat")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenOutsideUserThreads);

export const MessageToolkit = Toolkit.make(SendToUserTool, AskUserTool, OpenSideChatTool);
