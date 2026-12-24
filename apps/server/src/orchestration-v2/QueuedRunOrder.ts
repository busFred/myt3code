import {
  type ChatAttachment,
  getProviderAttachmentLimitError,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  startsWithProviderCommand,
  type MessageId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import { isDelegatedTaskMessage } from "@t3tools/provider-core/server/IdAllocator";
import { makeExpandedCitationLengthMeter } from "@t3tools/shared/assistantCitations";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import * as DateTime from "effect/DateTime";

/**
 * The thread's newest run. A run merged into a batch keeps its higher ordinal but never ran; the
 * run it names carries its work, so it never counts as newest.
 */
export function latestRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs">,
): OrchestrationV2Run | undefined {
  let latest: OrchestrationV2Run | undefined;
  for (const run of projection.runs) {
    if (run.batchedIntoRunId !== undefined) continue;
    if (latest === undefined || run.ordinal > latest.ordinal) latest = run;
  }
  return latest;
}

// Stored queue positions only order runs within one of these lanes; nothing keeps them comparable
// across lanes, so each lane is ordered by itself.
const LANES = ["completion", "notification", "message"] as const;

function queueLane(
  message: Pick<OrchestrationV2ConversationMessage, "delegatedCompletion" | "notification">,
): (typeof LANES)[number] {
  if (message.delegatedCompletion !== undefined) return "completion";
  return message.notification === undefined ? "message" : "notification";
}

/** A delegated completion or wake notification: delivered in request order, never moved by hand. */
export function isAutomaticCompletionRun(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
  run: OrchestrationV2Run,
): boolean {
  return projection.messages.some(
    (message) => message.id === run.userMessageId && queueLane(message) !== "message",
  );
}

export function queuedRunsInDeliveryOrder(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
): ReadonlyArray<OrchestrationV2Run> {
  const queued = projection.runs.filter((run) => run.status === "queued");
  if (queued.length < 2) return queued;

  const queuedIds = new Set(queued.map((run) => run.userMessageId));
  const laneByMessageId = new Map<MessageId, (typeof LANES)[number]>();
  for (const message of projection.messages) {
    if (queuedIds.has(message.id)) laneByMessageId.set(message.id, queueLane(message));
  }
  queued.sort(
    (left, right) =>
      (left.queuePosition ?? left.ordinal) - (right.queuePosition ?? right.ordinal) ||
      left.ordinal - right.ordinal,
  );
  const laneOf = (run: OrchestrationV2Run) => laneByMessageId.get(run.userMessageId) ?? "message";
  if (queued.every((run) => laneOf(run) === "message")) return queued;
  const lanes = LANES.map((lane) => ({
    runs: queued.filter((run) => laneOf(run) === lane),
    index: 0,
  }));
  // Each lane keeps its queue order and the lanes interleave by request time, so no kind can
  // hold another back while more of it keeps arriving.
  const ordered: Array<OrchestrationV2Run> = [];
  for (;;) {
    let next:
      | { readonly lane: (typeof lanes)[number]; readonly run: OrchestrationV2Run }
      | undefined;
    for (const lane of lanes) {
      const run = lane.runs[lane.index];
      if (
        run !== undefined &&
        (next === undefined ||
          DateTime.toEpochMillis(run.requestedAt) < DateTime.toEpochMillis(next.run.requestedAt))
      ) {
        next = { lane, run };
      }
    }
    if (next === undefined) return ordered;
    ordered.push(next.run);
    next.lane.index += 1;
  }
}

export interface QueuedAgentMessage {
  readonly run: OrchestrationV2Run;
  readonly message: OrchestrationV2ConversationMessage;
}

function runJoinsBatch(run: OrchestrationV2Run): boolean {
  return (
    run.status === "queued" &&
    run.queueHeld !== true &&
    run.queueStandalone !== true &&
    run.steerWhenReadyRunId === undefined &&
    run.freshContext !== true &&
    run.restartContinuationOfRunId === undefined &&
    run.manualContinuationOfRunId === undefined &&
    run.usageLimitContinuationOfRunId === undefined &&
    run.delegatedTaskId === undefined &&
    run.sourcePlanRef === undefined &&
    run.delegatedCompletion === undefined &&
    // A result is asked of one whole turn, so a run that asks for one runs alone.
    run.outputSchema === undefined
  );
}

function messageJoinsBatch(
  message: OrchestrationV2ConversationMessage,
  threadId: OrchestrationV2Run["threadId"],
  followsThreadSelection: boolean,
): boolean {
  return (
    message.role === "user" &&
    message.createdBy === "agent" &&
    (message.linkedSender !== undefined ||
      (message.senderThreadId !== undefined && message.senderThreadId !== threadId)) &&
    message.batchedMessageCount === undefined &&
    message.context === undefined &&
    message.notification === undefined &&
    message.delegatedCompletion === undefined &&
    message.scheduledTaskId === undefined &&
    message.idleCompaction === undefined &&
    message.workflowScript === undefined &&
    // One that names no model runs on the thread's pick at start; it never joins a pinned one.
    (message.followsThreadSelection === true) === followsThreadSelection &&
    !isDelegatedTaskMessage(message.id) &&
    !startsWithProviderCommand(message.text)
  );
}

/**
 * The queued messages from other threads that start with `head` as one run: `head` and the ones
 * right behind it, stopping at the first that is not one (such as a person's message), at a run
 * put ahead of its queue, or before the text or files would pass the provider's prompt limits.
 * Empty when there is nothing to merge. `ordered` is the queue in delivery order.
 */
export function queuedAgentMessageBatch(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs" | "messages" | "turnItems">,
  head: OrchestrationV2Run,
  ordered: ReadonlyArray<OrchestrationV2Run> = queuedRunsInDeliveryOrder(projection),
): ReadonlyArray<QueuedAgentMessage> {
  if (!runJoinsBatch(head)) return [];
  const start = ordered.findIndex((run) => run.id === head.id);
  const next = start === -1 ? undefined : ordered[start + 1];
  if (next === undefined || !runJoinsBatch(next)) return [];
  let messages: ReadonlyMap<MessageId, OrchestrationV2ConversationMessage> | undefined;
  let followsThreadSelection: boolean | undefined;
  let runsWithUserItem: ReadonlySet<OrchestrationV2Run["id"]> | undefined;
  // The provider-start check's length of the batch text, kept as each message joins.
  const meter = makeExpandedCitationLengthMeter("agent");
  let entryPrefixesLength = 0;
  const batch: Array<QueuedAgentMessage> = [];
  const attachments: Array<ChatAttachment> = [];
  for (const run of ordered.slice(start)) {
    if (!runJoinsBatch(run)) break;
    messages ??= new Map(projection.messages.map((message) => [message.id, message]));
    const message = messages.get(run.userMessageId);
    followsThreadSelection ??= message?.followsThreadSelection === true;
    if (
      message === undefined ||
      !messageJoinsBatch(message, projection.thread.id, followsThreadSelection) ||
      // The model recorded when a message that names none was queued says nothing about its turn.
      (!followsThreadSelection && !modelSelectionsEqual(run.modelSelection, head.modelSelection))
    ) {
      break;
    }
    // A steer that fell back to the queue keeps its own user item.
    runsWithUserItem ??= new Set(
      projection.turnItems.flatMap((item) =>
        item.type === "user_message" && item.runId !== null ? [item.runId] : [],
      ),
    );
    if (runsWithUserItem.has(run.id)) break;
    const count = batch.length + 1;
    const prefixLength = batchEntryPrefix(count, "", message).length;
    const measured = meter.measure(
      `${BATCH_SEPARATOR}${batchEntryRest(message, attachments.length)}`,
    );
    // Every header names the count, so each grows with its digits.
    const length =
      batchHeadline("").length +
      entryPrefixesLength +
      prefixLength +
      (count + 1) * String(count).length +
      measured.length;
    if (
      batch.length > 0 &&
      (length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS ||
        getProviderAttachmentLimitError([...attachments, ...message.attachments]) !== undefined)
    )
      break;
    attachments.push(...message.attachments);
    measured.keep();
    entryPrefixesLength += prefixLength;
    batch.push({ run, message });
  }
  return batch.length > 1 ? batch : [];
}

function agentSender(message: OrchestrationV2ConversationMessage): string {
  return message.linkedSender === undefined
    ? `the agent in T3 thread ${JSON.stringify(message.senderThreadId)}`
    : `the agent in T3 thread ${JSON.stringify(message.linkedSender.threadId)} on linked environment ${JSON.stringify(message.linkedSender.environmentId)}`;
}

// Spaces, including invisible ones, that a line can hide a header behind.
const BLANK = String.raw`[\p{Zs}\t\u180E\u200B-\u200D\u2060\uFEFF]`;
const HEADER_LOOKALIKE = new RegExp(
  String.raw`^((?:${BLANK}|>)*)(\[${BLANK}*T3${BLANK}*Code${BLANK}*:)`,
  "gimu",
);

/** A body line cannot pass for one of the batch's own headers. */
function framedBody(text: string): string {
  return text.replace(HEADER_LOOKALIKE, "$1\\$2");
}

const BATCH_SEPARATOR = "\n\n";

const batchHeadline = (count: number | string) =>
  `[T3 Code: ${count} queued messages from other threads' agents, not the user, sent together by T3 Code, oldest first.]`;

// No citation can reach into a header's count, which spaces surround.
const batchEntryPrefix = (
  index: number,
  count: number | string,
  message: OrchestrationV2ConversationMessage,
) => `[T3 Code: message ${index} of ${count}, sent ${DateTime.formatIso(message.createdAt)} by `;

// Providers list a prompt's files after its text, in order, so each file is named by its place there.
const batchEntryFiles = (
  attachments: ReadonlyArray<Pick<ChatAttachment, "name">>,
  filesBefore: number,
) =>
  attachments.length === 0
    ? ""
    : `[T3 Code: files sent with this message, numbered as attached to this prompt: ${attachments
        .map((attachment, index) => `${filesBefore + index + 1} ${JSON.stringify(attachment.name)}`)
        .join(", ")}.]\n`;

const batchEntryRest = (message: OrchestrationV2ConversationMessage, filesBefore: number) =>
  `${agentSender(message)}.]\n${batchEntryFiles(message.attachments, filesBefore)}${framedBody(message.text)}`;

function batchedAgentMessagesText(
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
): string {
  let files = 0;
  return [
    batchHeadline(messages.length),
    ...messages.map((message, index) => {
      const filesBefore = files;
      files += message.attachments.length;
      return `${batchEntryPrefix(index + 1, messages.length, message)}${batchEntryRest(message, filesBefore)}`;
    }),
  ].join(BATCH_SEPARATOR);
}

/** The head message carrying the whole batch; a sender stays only when every message has it. */
export function batchedAgentMessage(
  batch: ReadonlyArray<QueuedAgentMessage>,
  updatedAt: DateTime.Utc,
): OrchestrationV2ConversationMessage {
  const messages = batch.map((entry) => entry.message);
  const head = messages[0]!;
  const sameSender = messages.every(
    (message) =>
      message.senderThreadId === head.senderThreadId &&
      message.linkedSender?.threadId === head.linkedSender?.threadId &&
      message.linkedSender?.environmentId === head.linkedSender?.environmentId,
  );
  const { senderThreadId, linkedSender, ...rest } = head;
  return {
    ...rest,
    ...(sameSender && senderThreadId !== undefined ? { senderThreadId } : {}),
    ...(sameSender && linkedSender !== undefined ? { linkedSender } : {}),
    text: batchedAgentMessagesText(messages),
    attachments: messages.flatMap((message) => message.attachments),
    batchedMessageCount: messages.length,
    updatedAt,
  };
}
