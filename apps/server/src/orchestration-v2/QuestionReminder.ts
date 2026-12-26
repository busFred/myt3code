import {
  isDelegatedAppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { MessageId, type RunId } from "@t3tools/contracts/baseSchemas";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { endsWithQuestion } from "@t3tools/shared/unaskedQuestion";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as ServerSettings from "../serverSettings.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

export const QUESTION_REMINDER_TEXT =
  "Your reply asks the user something, and nobody is told about it. Ask it with a question card: blocking if you cannot go on, otherwise `ask_user` with the context they need. If it is no question to the user, or you were told never to ask the user, end the turn without changing anything.";

const MESSAGE_PREFIX = "message:question-reminder:";
const reminderMessageId = (runId: RunId) => MessageId.make(`${MESSAGE_PREFIX}${runId}`);
export const isQuestionReminder = (messageId: MessageId) => messageId.startsWith(MESSAGE_PREFIX);
const isReminderRun = (run: Pick<OrchestrationV2Run, "userMessageId">) =>
  isQuestionReminder(run.userMessageId);

/** What the user answers in the thread instead of by a message. */
const CARD_TYPES = [
  "user_input_request",
  "secret_request",
  "link_request",
  "handoff_request",
  "feedback_request",
  "proposed_plan",
] as const satisfies ReadonlyArray<OrchestrationV2TurnItem["type"]>;
const isCard = (item: OrchestrationV2TurnItem) => CARD_TYPES.some((type) => type === item.type);

/** Whether a run answered a reminder: its own, one that joined it, or one it goes on from. */
function answersReminder(runs: ReadonlyArray<OrchestrationV2Run>, source: OrchestrationV2Run) {
  const seen = new Set<RunId>();
  for (let run: OrchestrationV2Run | undefined = source; run !== undefined && !seen.has(run.id);) {
    const { id } = run;
    seen.add(id);
    if (
      isReminderRun(run) ||
      runs.some((other) => other.batchedIntoRunId === id && isReminderRun(other))
    )
      return true;
    const earlier: RunId | undefined =
      run.restartContinuationOfRunId ??
      run.usageLimitContinuationOfRunId ??
      run.manualContinuationOfRunId;
    run = runs.find((other) => other.id === earlier);
  }
  return false;
}

const isFromUser = (message: OrchestrationV2ConversationMessage | undefined) =>
  message?.createdBy === "user" && message.scheduledTaskId === undefined;

/** The waiting reminders that came too late: the user wrote since, so they are reading along. */
export function overtakenQuestionReminders(
  projection: Pick<OrchestrationV2ThreadProjection, "runs" | "messages">,
  /** Their message is on its way, so it is not in the projection. */
  userWrites: boolean,
): ReadonlyArray<OrchestrationV2Run> {
  const waiting = projection.runs.filter((run) => run.status === "queued" && isReminderRun(run));
  if (userWrites || waiting.length === 0) return waiting;
  const messages = new Map(projection.messages.map((message) => [message.id, message]));
  return waiting.filter((reminder) =>
    projection.runs.some(
      (run) =>
        (run.status === "queued" || run.ordinal > reminder.ordinal) &&
        isFromUser(messages.get(run.userMessageId)),
    ),
  );
}

/**
 * For a turn that ends well: undefined unless its last message asks the user something that no card
 * asks, else what queues one more turn that says so. The events belong in the write that ends the
 * turn, under the thread's lock: clients then see the thread go on, not finish and start again.
 */
export const planQuestionReminder = Effect.fn("QuestionReminder.plan")(function* (input: {
  readonly run: OrchestrationV2Run;
  readonly capabilities: OrchestrationV2ProviderCapabilities;
}) {
  const { run, capabilities } = input;
  if (!capabilities.planning.supportsStructuredQuestions && !capabilities.tools.supportsMcpTools)
    return undefined;
  const settings = yield* ServerSettings.ServerSettingsService;
  if (!(yield* settings.getSettings).remindUnaskedQuestions) return undefined;
  const store = yield* ProjectionStore.ProjectionStoreV2;
  const ids = yield* IdAllocator.IdAllocatorV2;
  const { thread, turnItems } = yield* store.getThreadRecords(run.threadId, ["turnItems"], {
    turnItemRunIds: [run.id],
    turnItemTypes: ["assistant_message", ...CARD_TYPES],
  });
  if (isDelegatedAppThread(thread) || thread.lineage.workflowStep === true) return undefined;
  let last: Extract<OrchestrationV2TurnItem, { type: "assistant_message" }> | undefined;
  for (const item of turnItems) {
    if (isCard(item)) return undefined;
    if (
      item.type === "assistant_message" &&
      item.parentItemId === null &&
      item.text.trim() !== "" &&
      (last === undefined || item.ordinal > last.ordinal)
    )
      last = item;
  }
  if (last === undefined || !endsWithQuestion(last.text)) return undefined;

  const { providerInstanceId, providerThreadId, modelSelection, threadId } = run;
  if (providerThreadId === null) return undefined;
  return Effect.gen(function* () {
    const { thread, runs, runtimeRequests, turnItems } = yield* store.getThreadRecords(
      run.threadId,
      ["runs", "runtimeRequests", "turnItems"],
      {
        runtimeRequestStatuses: ["pending"],
        turnItemTypes: CARD_TYPES.filter((type) => type !== "proposed_plan"),
        turnItemStatuses: ["pending", "running", "waiting"],
      },
    );
    if (
      thread.archivedAt !== null ||
      thread.deletedAt !== null ||
      thread.settledOverride === "settled" ||
      (thread.handoff !== undefined && thread.handoff.state !== "failed") ||
      runtimeRequests.length > 0 ||
      turnItems.length > 0 ||
      answersReminder(runs, run)
    )
      return [];
    const queued = runs.filter((other) => other.status === "queued");
    const waiting = yield* store.getMessagesById(
      run.threadId,
      queued.map((other) => other.userMessageId),
    );
    if ([...waiting.values()].some(isFromUser)) return [];

    const now = yield* DateTime.now;
    const ordinal = runs.reduce((max, other) => Math.max(max, other.ordinal), 0) + 1;
    const runId = ids.derive.run({ threadId: run.threadId, ordinal });
    const nodeId = ids.derive.rootNode({ runId });
    const attemptId = ids.derive.runAttempt({ runId, attemptOrdinal: 1 });
    const base = { threadId, runId, nodeId, providerInstanceId, occurredAt: now };
    const events: ReadonlyArray<Omit<OrchestrationV2DomainEvent, "id">> = [
      {
        ...base,
        type: "run.created",
        payload: {
          id: runId,
          threadId,
          ordinal,
          providerInstanceId,
          modelSelection,
          providerThreadId,
          userMessageId: reminderMessageId(run.id),
          rootNodeId: nodeId,
          activeAttemptId: attemptId,
          status: "queued",
          queuePosition:
            queued.reduce((max, other) => Math.max(max, other.queuePosition ?? other.ordinal), 0) +
            1,
          requestedAt: now,
          startedAt: null,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      },
      {
        ...base,
        type: "run-attempt.created",
        payload: {
          id: attemptId,
          runId,
          attemptOrdinal: 1,
          rootNodeId: nodeId,
          providerInstanceId,
          providerThreadId,
          providerTurnId: null,
          reason: "initial",
          status: "pending",
          startedAt: null,
          completedAt: null,
        },
      },
      {
        ...base,
        type: "node.updated",
        payload: {
          id: nodeId,
          threadId,
          runId,
          parentNodeId: null,
          rootNodeId: nodeId,
          kind: "root_turn",
          status: "pending",
          countsForRun: true,
          providerThreadId,
          providerTurnId: null,
          nativeItemRef: null,
          runtimeRequestId: null,
          checkpointScopeId: null,
          startedAt: null,
          completedAt: null,
        },
      },
      {
        ...base,
        type: "message.updated",
        payload: {
          createdBy: "agent",
          creationSource: "server",
          id: reminderMessageId(run.id),
          threadId,
          runId,
          nodeId,
          role: "user",
          text: QUESTION_REMINDER_TEXT,
          attachments: [],
          streaming: false,
          createdAt: now,
          updatedAt: now,
          notification: {
            source: { kind: "system" },
            outcome: "updated",
            summary: "Asked for a question card",
            detail: QUESTION_REMINDER_TEXT,
          },
        },
      },
    ];
    return yield* Effect.forEach(events, (event) =>
      Effect.map(
        ids.allocate.event({ threadId }),
        (id) => ({ ...event, id }) as OrchestrationV2DomainEvent,
      ),
    );
  });
});

/** A turn ends as it did, reminder or not, so nothing here may fail it. */
export const withoutReminderOnFailure =
  <B>(fallback: B) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A | B, never, R> =>
    effect.pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logWarning("Could not check a reply for a question without a card", {
            cause,
          }).pipe(Effect.as(fallback)),
      ),
      Effect.orDie,
    );
