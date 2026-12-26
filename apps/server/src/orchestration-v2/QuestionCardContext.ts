import { EventId, RuntimeRequestId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2QuestionContextPart,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import {
  htmlRenderFromToolItem,
  SEND_TO_USER_TOOL_NAME,
  sentMessageFromToolItem,
} from "@t3tools/shared/toolOutput";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

import type * as ProjectionStore from "./ProjectionStore.ts";

type CardItem = Extract<OrchestrationV2TurnItem, { readonly type: "user_input_request" }>;
type TurnItemEvent = Extract<OrchestrationV2DomainEvent, { readonly type: "turn-item.updated" }>;
interface ToolItem {
  readonly toolName: string | null;
  readonly input?: unknown;
  readonly output?: unknown;
}

const MAX_QUESTION_LENGTH = 2_000;
const MAX_ANSWER_LENGTH = 8_000;
const MAX_REPLIES = 10;

const decodeToolItem = Schema.decodeUnknownEffect(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.String,
      toolName: Schema.String,
      input: Schema.optional(Schema.Unknown),
      output: Schema.optional(Schema.Unknown),
    }),
  ),
);

const clip = (text: string, maxLength: number) =>
  text.length <= maxLength ? text : `${text.slice(0, maxLength).trimEnd()}…`;

/** What a tool call showed the user, or null when it showed nothing. */
function shownPart(item: ToolItem): OrchestrationV2QuestionContextPart | null {
  const page = htmlRenderFromToolItem(item);
  if (page !== undefined) {
    const { heights, ...reference } = page;
    return {
      type: "html",
      ...reference,
      ...(heights === undefined
        ? {}
        : { heights: heights.map(([width, height]) => [width, height]) }),
    };
  }
  // The card can follow so closely that the message's own call has not reported back yet.
  const pending =
    item.output === undefined &&
    resolveT3McpToolId(item.toolName) === SEND_TO_USER_TOOL_NAME &&
    typeof item.input === "object" &&
    item.input !== null &&
    "message" in item.input &&
    typeof item.input.message === "string"
      ? item.input.message
      : undefined;
  const markdown = sentMessageFromToolItem(item) ?? pending;
  return markdown === undefined || markdown.trim() === "" ? null : { type: "markdown", markdown };
}

const shownParts = (items: Iterable<ToolItem>) =>
  Array.from(items, shownPart).filter((part) => part !== null);

/**
 * Fills in what a question card shows next to its question, as its events are written: the
 * messages and pages its agent showed right before a card it waits on, and the answers to what the
 * user asked in the chat while a card was open. Stored with the card, so it is still there when the
 * thread has moved on.
 */
export function make(
  sql: SqlClient.SqlClient,
  projectionStore: Pick<
    ProjectionStore.ProjectionStoreV2["Service"],
    "getTurnItem" | "getThreadRecords"
  >,
) {
  const shownBefore = Effect.fnUntraced(function* (
    card: CardItem,
    batch: ReadonlyArray<OrchestrationV2DomainEvent>,
    index: number,
  ) {
    if (card.runId === null) return [];
    const rows = yield* sql<{ readonly payload_json: string }>`
      SELECT item.payload_json
      FROM orchestration_v2_projection_turn_items AS item
      WHERE item.run_id = ${card.runId}
        AND item.thread_id = ${card.threadId}
        AND item.provider_thread_id IS ${card.providerThreadId}
        AND item.type = 'dynamic_tool'
        AND (
          item.payload_json LIKE '%send_to_user%' OR item.payload_json LIKE '%sentMessage%'
          OR item.payload_json LIKE '%htmlRender%'
        )
        AND item.ordinal > COALESCE((
          SELECT MAX(said.ordinal)
          FROM orchestration_v2_projection_turn_items AS said
          WHERE said.run_id = ${card.runId}
            AND said.thread_id = ${card.threadId}
            AND (
              said.type = 'user_message'
              OR (
                said.provider_thread_id IS ${card.providerThreadId}
                AND (
                  said.type = 'user_input_request'
                  OR (
                    said.type = 'assistant_message'
                    AND TRIM(json_extract(said.payload_json, '$.text')) <> ''
                  )
                )
              )
            )
        ), -1)
      ORDER BY item.ordinal ASC, item.turn_item_id ASC
    `;
    const shown = new Map<string, ToolItem>();
    for (const row of rows) {
      const item = yield* decodeToolItem(row.payload_json);
      shown.set(item.id, item);
    }
    for (const event of batch.slice(0, index)) {
      if (event.type !== "turn-item.updated") continue;
      const item = event.payload;
      if (item.runId !== card.runId || item.providerThreadId !== card.providerThreadId) continue;
      if (item.type === "dynamic_tool") shown.set(item.id, item);
      else if (
        item.type === "user_message" ||
        (item.type === "user_input_request" && item.id !== card.id) ||
        (item.type === "assistant_message" && item.text.trim() !== "")
      ) {
        shown.clear();
      }
    }
    return shownParts(shown.values());
  });

  /** Adapters report a card from their own copy, which never has its context or replies. */
  const complete = Effect.fnUntraced(function* (
    event: TurnItemEvent,
    batch: ReadonlyArray<OrchestrationV2DomainEvent>,
    index: number,
  ): Effect.fn.Return<OrchestrationV2DomainEvent, unknown> {
    const card = event.payload;
    if (card.type !== "user_input_request") return event;
    const stored = yield* projectionStore.getTurnItem({ threadId: card.threadId, itemId: card.id });
    const current = stored?.type === "user_input_request" ? stored : undefined;
    let context = card.context ?? current?.context;
    if (context === undefined && current === undefined && card.responseMode !== "message") {
      const shown = yield* shownBefore(card, batch, index);
      if (shown.length > 0) context = shown;
    }
    const replies = card.replies ?? current?.replies;
    return {
      ...event,
      payload: {
        ...card,
        ...(context === undefined ? {} : { context }),
        ...(replies === undefined ? {} : { replies }),
      },
    };
  });

  /** The open cards, each with the answer of the turn that just ended, if the user asked for it. */
  const withReply = Effect.fnUntraced(function* (
    event: OrchestrationV2DomainEvent,
    batch: ReadonlyArray<OrchestrationV2DomainEvent>,
  ): Effect.fn.Return<ReadonlyArray<OrchestrationV2DomainEvent>, unknown> {
    if (event.type !== "run.updated" || event.payload.status !== "completed") return [];
    const run = event.payload;
    const requests = yield* sql<{ readonly id: string; readonly created_at: string }>`
      SELECT runtime_request_id AS id, created_at
      FROM orchestration_v2_projection_runtime_requests
      WHERE thread_id = ${event.threadId}
        AND status = 'pending'
        AND kind = 'user_input'
        AND json_extract(payload_json, '$.responseCapability.type') = 'message'
    `;
    // The message that carries an answer to another card is not a question about this one.
    if (requests.length === 0 || run.userMessageId.startsWith("async-answer:")) return [];
    const { messages } = yield* projectionStore.getThreadRecords(event.threadId, ["messages"], {
      messageIds: [run.userMessageId],
    });
    const asked = messages[0];
    if (
      asked === undefined ||
      asked.createdBy !== "user" ||
      asked.creationSource === "mcp" ||
      asked.notification !== undefined ||
      asked.scheduledTaskId !== undefined ||
      asked.text.trim() === ""
    ) {
      return [];
    }
    const askedAt = DateTime.toEpochMillis(asked.createdAt);
    const open = requests.filter(({ created_at }) => Date.parse(created_at) <= askedAt);
    if (open.length === 0) return [];
    const { turnItems } = yield* projectionStore.getThreadRecords(event.threadId, ["turnItems"], {
      turnItemRunIds: [run.id],
      turnItemTypes: ["assistant_message", "dynamic_tool"],
    });
    const items = new Map(turnItems.map((item) => [item.id, item]));
    for (const { type, payload } of batch.filter((other) => other.type === "turn-item.updated")) {
      if (type === "turn-item.updated" && payload.runId === run.id) items.set(payload.id, payload);
    }
    const ordered = [...items.values()].sort((left, right) => left.ordinal - right.ordinal);
    const reply = ordered.findLast(
      (item) =>
        item.type === "assistant_message" && item.delivery !== "async" && item.text.trim() !== "",
    );
    const answer = [
      ...shownParts(ordered.filter((item) => item.type === "dynamic_tool")),
      ...(reply?.type === "assistant_message"
        ? [{ type: "markdown" as const, markdown: clip(reply.text, MAX_ANSWER_LENGTH) }]
        : []),
    ];
    if (answer.length === 0) return [];
    const cards = yield* projectionStore.getThreadRecords(event.threadId, ["turnItems"], {
      turnItemTypes: ["user_input_request"],
      turnItemRequestIds: open.map(({ id }) => RuntimeRequestId.make(id)),
    });
    return cards.turnItems.flatMap((card): ReadonlyArray<TurnItemEvent> => {
      // A card this very turn asked can carry the same time as the message that started it.
      if (card.type !== "user_input_request" || card.runId === run.id) return [];
      const replies = card.replies ?? [];
      if (replies.some((known) => known.runId === run.id)) return [];
      const added = { runId: run.id, question: clip(asked.text, MAX_QUESTION_LENGTH), answer };
      return [
        {
          ...event,
          id: EventId.make(`${event.id}:card:${card.id}`),
          type: "turn-item.updated",
          payload: {
            ...card,
            replies: [...replies, added].slice(-MAX_REPLIES),
            updatedAt: event.occurredAt,
          },
        },
      ];
    });
  });

  return { complete, withReply };
}
