import type { MessageId, NodeId } from "@t3tools/contracts/baseSchemas";
import {
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  startsWithProviderCommand,
  type OrchestrationV2Notification,
} from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import {
  type ChatAttachment,
  getProviderAttachmentLimitError,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
} from "@t3tools/contracts/chatAttachment";
import { isDelegatedTaskMessage } from "@t3tools/provider-core/server/IdAllocator";
import { makeExpandedCitationLengthMeter } from "@t3tools/shared/assistantCitations";
import { modelSelectionsEqual } from "@t3tools/shared/model";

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

/** Its text alone is what the sender asked, so it can share a prompt. */
function isPlainPrompt(message: OrchestrationV2ConversationMessage): boolean {
  return (
    message.role === "user" &&
    message.batchedMessageCount === undefined &&
    message.context === undefined &&
    message.notification === undefined &&
    message.delegatedCompletion === undefined &&
    message.idleCompaction === undefined &&
    message.workflowScript === undefined &&
    !isDelegatedTaskMessage(message.id) &&
    !startsWithProviderCommand(message.text)
  );
}

/** Whether a held message can go into a running turn: its text alone is what the sender asked. */
export function steersWhenReleased(
  run: OrchestrationV2Run,
  message: OrchestrationV2ConversationMessage | undefined,
): boolean {
  return (
    message !== undefined &&
    isPlainPrompt(message) &&
    runJoinsBatch({ ...run, queueHeld: false }) &&
    run.explicitQueue !== true
  );
}

/** A finished delegated task or another notice T3 Code wrote itself, whose text is the prompt. */
export function isServerWake(message: OrchestrationV2ConversationMessage): boolean {
  const source = message.notification?.source;
  return (
    message.role === "user" &&
    message.createdBy === "agent" &&
    // A provider's own wake replays output it already produced.
    message.creationSource === "server" &&
    (message.delegatedCompletion !== undefined || source !== undefined) &&
    // A pull request wake is checked and rewritten when it starts.
    !(source?.kind === "monitor" && source.pullRequest !== undefined) &&
    message.batchedMessageCount === undefined &&
    message.context === undefined &&
    message.idleCompaction === undefined &&
    message.scheduledTaskId === undefined &&
    message.text !== "" &&
    !startsWithProviderCommand(message.text)
  );
}

function fromAnotherThread(
  message: OrchestrationV2ConversationMessage,
  threadId: OrchestrationV2Run["threadId"],
): boolean {
  return (
    message.linkedSender !== undefined ||
    (message.senderThreadId !== undefined && message.senderThreadId !== threadId)
  );
}

function messageJoinsBatch(
  message: OrchestrationV2ConversationMessage,
  threadId: OrchestrationV2Run["threadId"],
  followsThreadSelection: boolean,
  heldForLater: boolean,
): boolean {
  return (
    isPlainPrompt(message) &&
    message.createdBy === "agent" &&
    // An agent outside T3 Code's threads can send for later too, and shares that turn.
    (fromAnotherThread(message, threadId) || (heldForLater && message.creationSource === "mcp")) &&
    message.scheduledTaskId === undefined &&
    // One that names no model runs on the thread's pick at start; it never joins a pinned one.
    (message.followsThreadSelection === true) === followsThreadSelection
  );
}

export const DELEGATED_RESULT_INLINE_BYTES = 16_000;
/** Room for the line that names a result left out of the prompt. */
const RESULT_REFERENCE_CHARS = 1_000;

/** Whether another message still fits the provider's limits for one prompt. */
function makeBatchBudget() {
  // The provider-start check's length of the batch text, kept as each message joins.
  const meter = makeExpandedCitationLengthMeter("agent");
  const attachments: Array<ChatAttachment> = [];
  let entryPrefixesLength = 0;
  let count = 0;
  let resultsLength = 0;
  let sources: BatchSources = "threads";
  return {
    add(message: OrchestrationV2ConversationMessage): boolean {
      const next = count + 1;
      const named = batchSources(sources, message);
      const prefixLength = batchEntryPrefix(next, "", message).length;
      // A batch's results share the space one wake has, and the rest are only named.
      const text =
        message.delegatedCompletion === undefined
          ? message.text
          : message.text.slice(
              0,
              Math.max(
                DELEGATED_RESULT_INLINE_BYTES - resultsLength,
                RESULT_REFERENCE_CHARS * message.delegatedCompletion.taskIds.length,
              ),
            );
      const measured = meter.measure(
        `${BATCH_SEPARATOR}${batchEntryRest({ ...message, text }, attachments.length)}`,
      );
      // Every header names the count, so each grows with its digits.
      const length =
        batchHeadline("", named).length +
        entryPrefixesLength +
        prefixLength +
        (next + 1) * String(next).length +
        measured.length;
      if (
        count > 0 &&
        (length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS ||
          getProviderAttachmentLimitError([...attachments, ...message.attachments]) !== undefined)
      )
        return false;
      attachments.push(...message.attachments);
      measured.keep();
      entryPrefixesLength += prefixLength;
      if (message.delegatedCompletion !== undefined) resultsLength += text.length;
      count = next;
      sources = named;
      return true;
    },
  };
}

/**
 * What starts with `head` as one run, or empty when nothing joins it. T3 Code's own wakes join from
 * anywhere in the queue; another thread's message only until the first run that cannot, such as a
 * person's, so it overtakes none. `ordered` is the queue in delivery order.
 */
export function queuedAgentMessageBatch(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs" | "messages" | "turnItems">,
  head: OrchestrationV2Run,
  ordered: ReadonlyArray<OrchestrationV2Run> = queuedRunsInDeliveryOrder(projection),
  heldForLater: ReadonlySet<OrchestrationV2Run["id"]> = new Set(),
  conversationOf: (
    run: OrchestrationV2Run,
    message: OrchestrationV2ConversationMessage,
  ) => string | null | undefined = () => undefined,
): ReadonlyArray<QueuedAgentMessage> {
  if (!runJoinsBatch(head)) return [];
  const start = ordered.findIndex((run) => run.id === head.id);
  if (start === -1 || start === ordered.length - 1) return [];
  const messages = new Map(projection.messages.map((message) => [message.id, message]));
  let runsWithUserItem: ReadonlySet<OrchestrationV2Run["id"]> | undefined;
  let headFollows: boolean | undefined;
  let headConversation: string | null | undefined;
  let messagesJoin = true;
  const budget = makeBatchBudget();
  const batch: Array<QueuedAgentMessage> = [];
  const joins = (run: OrchestrationV2Run, message: OrchestrationV2ConversationMessage) => {
    const wake = isServerWake(message);
    const follows = wake
      ? message.delegatedCompletion !== undefined ||
        message.notification?.source.kind === "monitor" ||
        modelSelectionsEqual(run.modelSelection, projection.thread.modelSelection)
      : message.followsThreadSelection === true;
    const conversation = conversationOf(run, message);
    if (batch.length === 0) {
      headFollows = follows;
      headConversation = conversation;
    }
    if (
      !runJoinsBatch(run) ||
      follows !== headFollows ||
      conversation !== headConversation ||
      // The model recorded when a message that names none was queued says nothing about its turn.
      (!follows && !modelSelectionsEqual(run.modelSelection, head.modelSelection))
    )
      return false;
    if (wake) return true;
    if (
      !messagesJoin ||
      !messageJoinsBatch(message, projection.thread.id, follows, heldForLater.has(run.id))
    )
      return false;
    // A steer that fell back to the queue keeps its own user item.
    runsWithUserItem ??= new Set(
      projection.turnItems.flatMap((item) =>
        item.type === "user_message" && item.runId !== null ? [item.runId] : [],
      ),
    );
    return !runsWithUserItem.has(run.id);
  };
  for (const run of ordered.slice(start)) {
    const message = messages.get(run.userMessageId);
    if (message !== undefined && joins(run, message)) {
      if (!budget.add(message)) break;
      batch.push({ run, message });
      continue;
    }
    if (batch.length === 0) return [];
    messagesJoin = false;
  }
  return batch.length > 1 ? batch : [];
}

/**
 * The messages held for later that go into the prompt of the turn `wake` starts, for a provider
 * that takes none mid-turn. A person's prompt, a command, and a turn that owes a result of its own
 * take none.
 */
export function heldMessagesForPrompt(
  projection: Pick<OrchestrationV2ThreadProjection, "thread" | "messages">,
  wake: ReadonlyArray<QueuedAgentMessage>,
  held: ReadonlyArray<OrchestrationV2Run>,
): ReadonlyArray<QueuedAgentMessage> {
  const budget = makeBatchBudget();
  for (const { message } of wake) {
    if (
      !isPlainPrompt(message) ||
      (message.scheduledTaskId === undefined &&
        (message.createdBy !== "agent" || message.creationSource !== "mcp"))
    )
      return [];
    budget.add(message);
  }
  const joined: Array<QueuedAgentMessage> = [];
  for (const run of held) {
    const message = projection.messages.find((candidate) => candidate.id === run.userMessageId);
    if (
      message === undefined ||
      !runJoinsBatch(run) ||
      !messageJoinsBatch(message, projection.thread.id, true, true)
    )
      continue;
    if (!budget.add(message)) break;
    joined.push({ run, message });
  }
  return joined;
}

type BatchSources = "threads" | "agents" | "server";

const isFromThread = (message: OrchestrationV2ConversationMessage) =>
  message.linkedSender !== undefined || message.senderThreadId !== undefined;

const batchSources = (
  before: BatchSources,
  message: OrchestrationV2ConversationMessage,
): BatchSources =>
  before === "server" || isServerWake(message)
    ? "server"
    : before === "agents" || !isFromThread(message)
      ? "agents"
      : "threads";

function agentSender(message: OrchestrationV2ConversationMessage): string {
  if (message.delegatedCompletion !== undefined) return "T3 Code about finished delegated tasks";
  if (isServerWake(message)) return "T3 Code";
  if (message.scheduledTaskId !== undefined)
    return `T3 Code's scheduled task ${JSON.stringify(message.scheduledTaskId)}`;
  if (!isFromThread(message)) return "an agent outside T3 Code's threads, through its tools";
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

const BATCH_SOURCE_NAMES: Record<BatchSources, string> = {
  threads: "other threads' agents",
  agents: "other agents and schedules",
  server: "T3 Code and other agents",
};

const batchHeadline = (count: number | string, sources: BatchSources) =>
  `[T3 Code: ${count} queued messages from ${BATCH_SOURCE_NAMES[sources]}, not the user, sent together by T3 Code, oldest first.]`;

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
    batchHeadline(messages.length, messages.reduce<BatchSources>(batchSources, "threads")),
    ...messages.map((message, index) => {
      const filesBefore = files;
      files += message.attachments.length;
      return `${batchEntryPrefix(index + 1, messages.length, message)}${batchEntryRest(message, filesBefore)}`;
    }),
  ].join(BATCH_SEPARATOR);
}

/** Whether both came from the same agent, here or in a linked environment. */
export function sameAgentSender(
  left: Pick<OrchestrationV2ConversationMessage, "createdBy" | "senderThreadId" | "linkedSender">,
  right: Pick<OrchestrationV2ConversationMessage, "createdBy" | "senderThreadId" | "linkedSender">,
): boolean {
  return (
    left.createdBy === "agent" &&
    right.createdBy === "agent" &&
    left.senderThreadId === right.senderThreadId &&
    left.linkedSender?.environmentId === right.linkedSender?.environmentId &&
    left.linkedSender?.threadId === right.linkedSender?.threadId
  );
}

/** A `later` message that its sender's newer ones passed, with the time that puts it in order. */
export function overtakenAgentMessage(
  message: OrchestrationV2ConversationMessage,
  updatedAt: DateTime.Utc,
): OrchestrationV2ConversationMessage {
  return {
    ...message,
    text: `[T3 Code: sent ${DateTime.formatIso(message.createdAt)}, before newer messages you already have, by ${agentSender(message)}.]\n${framedBody(message.text)}`,
    batchedMessageCount: 1,
    updatedAt,
  };
}

/** The delegated tasks whose results a batch carries. */
export function batchedTaskIds(batch: ReadonlyArray<QueuedAgentMessage>): ReadonlyArray<NodeId> {
  return batch.flatMap(({ message }) => message.delegatedCompletion?.taskIds ?? []);
}

/**
 * The first message carrying the whole batch; a sender stays only when every message has it.
 * `wakes` has the text for all its delegated results, which make one entry, and the notification
 * the timeline shows for a batch of nothing but T3 Code's own wakes.
 */
export function batchedAgentMessage(
  batch: ReadonlyArray<QueuedAgentMessage>,
  updatedAt: DateTime.Utc,
  wakes?: { readonly resultsText: string; readonly notification: OrchestrationV2Notification },
): OrchestrationV2ConversationMessage {
  const { notification, ...head } = batch[0]!.message;
  const everyMessage = batch.map((entry) => entry.message);
  const results = everyMessage.find((message) => message.delegatedCompletion !== undefined);
  const messages = everyMessage
    .flatMap((message) =>
      message.delegatedCompletion === undefined
        ? [message]
        : message === results
          ? [{ ...message, text: wakes?.resultsText ?? message.text }]
          : [],
    )
    .toSorted((left, right) => DateTime.Order(left.createdAt, right.createdAt));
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
    ...(wakes !== undefined && everyMessage.every(isServerWake)
      ? { notification: wakes.notification }
      : {}),
    text: messages.length === 1 ? messages[0]!.text : batchedAgentMessagesText(messages),
    attachments: messages.flatMap((message) => message.attachments),
    batchedMessageCount: messages.length,
    ...(notification?.sourceRunId === undefined
      ? {}
      : { batchedSourceRunId: notification.sourceRunId }),
    updatedAt,
  };
}
