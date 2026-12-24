import {
  CommandId,
  MessageId,
  type OrchestrationV2ContextHandoff,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type RunAttemptId,
  type TurnItemId,
} from "@t3tools/contracts";
import { showsWorkBeforeRefusal } from "@t3tools/shared/orchestrationV2ThreadError";
import * as DateTime from "effect/DateTime";
import type { PendingOrchestrationEffectV2 } from "./EffectOutbox.ts";

/** How often a delegated task goes back to waiting after a refusal before it fails like any run. */
const MAX_REFUSED_TASK_ATTEMPTS = 8;

const WITHDRAWN = "command:limit-try-withdrawn:";

/** Whether this write took back an early try, so its run did not end. */
export const withdrewRefusedTry = (stored: Pick<OrchestrationV2StoredEvent, "commandId">) =>
  String(stored.commandId).startsWith(WITHDRAWN);

type Records = Pick<
  OrchestrationV2ThreadProjection,
  "runs" | "messages" | "turnItems" | "subagents" | "providerSessions"
>;
type EventBody = Omit<OrchestrationV2DomainEvent, "id">;

/** A steer the turn has not read yet; it can still go to the queue. */
export const isUnreadSteer = (item: OrchestrationV2TurnItem) =>
  item.type === "user_message" &&
  item.status === "pending" &&
  (item.inputIntent === "steer" || item.inputIntent === "promoted_queued_to_steer");

/** Clients show nothing for a reply its provider withdrew, and the refusal reads the same way. */
export function withdrawnItem(
  item: OrchestrationV2TurnItem,
  now: DateTime.Utc,
): OrchestrationV2TurnItem {
  const { id, threadId, runId, nodeId, parentItemId } = item;
  return {
    id,
    threadId,
    runId,
    nodeId,
    providerThreadId: item.providerThreadId ?? null,
    providerTurnId: item.providerTurnId ?? null,
    parentItemId,
    nativeItemRef: item.nativeItemRef,
    ordinal: item.ordinal,
    title: null,
    startedAt: item.startedAt,
    completedAt: now,
    updatedAt: now,
    type: "assistant_message",
    status: "cancelled",
    messageId:
      item.type === "assistant_message" ? item.messageId : MessageId.make(`withdrawn:${id}`),
    text: "",
    streaming: false,
  };
}

/**
 * Takes back a turn that its login refused before it did any work, so the refusal costs nothing: an
 * early resume leaves the thread on the limited run it had, a queued message goes back to the front
 * of the queue, and a delegated task waits for its launch again. Undefined when the turn did work
 * or has been refused too often; then it fails like any other.
 */
export function planRefusedTryWithdrawal(input: {
  readonly run: OrchestrationV2Run;
  readonly rootNode: OrchestrationV2ExecutionNode;
  readonly attempt: OrchestrationV2RunAttempt;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly restoredHandoffs: ReadonlyArray<OrchestrationV2ContextHandoff>;
  readonly refusal: string;
  /** The run's own items and subagents, and the thread's queued runs, sessions and messages. */
  readonly records: Records;
  readonly promptItemId: TurnItemId;
  readonly nextAttemptId: RunAttemptId;
  readonly now: DateTime.Utc;
}):
  | {
      readonly commandId: CommandId;
      readonly events: ReadonlyArray<EventBody>;
      readonly effects: ReadonlyArray<PendingOrchestrationEffectV2>;
    }
  | undefined {
  const { run, rootNode, attempt, providerThread, records, now } = input;
  const { threadId } = run;
  const isTry = run.limitTryOfRunId !== undefined;
  if (!isTry && attempt.attemptOrdinal > MAX_REFUSED_TASK_ATTEMPTS) return undefined;
  // The run stored no more than its prompt and the refusal. A task's child has no queue for steers.
  const refusedOnly =
    records.subagents.length === 0 &&
    records.turnItems.every(
      (item) =>
        item.id === input.promptItemId ||
        (isTry && isUnreadSteer(item)) ||
        !showsWorkBeforeRefusal(item, input.refusal),
    );
  if (!refusedOnly) return undefined;
  const isContinuation = isTry && run.usageLimitContinuationOfRunId !== undefined;
  const base = {
    threadId,
    runId: run.id,
    nodeId: rootNode.id,
    providerInstanceId: run.providerInstanceId,
    occurredAt: now,
  };
  const { limitTryOfRunId: _limitTryOfRunId, ...waitingRun } = {
    ...run,
    startedAt: null,
    completedAt: null,
  };
  const nextAttempt: OrchestrationV2RunAttempt = {
    id: input.nextAttemptId,
    runId: run.id,
    attemptOrdinal: attempt.attemptOrdinal + 1,
    rootNodeId: attempt.rootNodeId,
    providerInstanceId: attempt.providerInstanceId,
    providerThreadId: attempt.providerThreadId,
    providerTurnId: null,
    reason: "retry",
    status: "pending",
    startedAt: null,
    completedAt: null,
  };
  const waiting = records.runs
    .filter((candidate) => candidate.status === "queued")
    .toSorted(
      (left, right) =>
        (left.queuePosition ?? left.ordinal) - (right.queuePosition ?? right.ordinal) ||
        left.ordinal - right.ordinal,
    );
  const session = records.providerSessions
    .filter((candidate) => candidate.providerInstanceId === run.providerInstanceId)
    .toSorted((left, right) => DateTime.Order(right.updatedAt, left.updatedAt))[0];
  const commandId = CommandId.make(
    isTry ? `${WITHDRAWN}${attempt.id}` : `command:limit-task-waits:${attempt.id}`,
  );
  const events: Array<EventBody> = [
    {
      ...base,
      type: "run-attempt.updated",
      payload: {
        ...attempt,
        status: isContinuation ? "cancelled" : "failed",
        completedAt: now,
      },
    },
    ...(isContinuation
      ? []
      : [{ ...base, type: "run-attempt.updated" as const, payload: nextAttempt }]),
    {
      ...base,
      type: "node.updated",
      payload: isContinuation
        ? { ...rootNode, status: "cancelled", completedAt: now }
        : {
            ...rootNode,
            status: "pending",
            providerTurnId: null,
            startedAt: null,
            completedAt: null,
          },
    },
    { ...base, type: "provider-thread.updated", payload: { ...providerThread, updatedAt: now } },
    // A stored session error would hide that the thread's own failure is a usage limit.
    ...(session === undefined || session.lastError === null
      ? []
      : [
          {
            ...base,
            type: "provider-session.updated" as const,
            payload: {
              ...session,
              status: session.status === "error" ? ("ready" as const) : session.status,
              lastError: null,
              updatedAt: now,
            },
          },
        ]),
    ...input.restoredHandoffs.map((handoff) => ({
      ...base,
      type: "context-handoff.updated" as const,
      payload: { ...handoff, updatedAt: now },
    })),
    ...records.turnItems.flatMap((item): Array<EventBody> => {
      const update = (payload: OrchestrationV2TurnItem): Array<EventBody> => [
        { ...base, type: "turn-item.updated", payload },
      ];
      // T3 Code's own notice says what holds the task, which is still so.
      if (item.type === "system_notice" && item.nativeItemRef === null) return [];
      if (item.type === "error" || item.type === "system_notice")
        return update(withdrawnItem(item, now));
      if (item.type === "assistant_message")
        return item.text === "" ? [] : update(withdrawnItem(item, now));
      // The queue hides a prompt that waits, but not a notification.
      if (isTry && item.type === "notification") return update(withdrawnItem(item, now));
      // A cancelled run that never started hides the prompt only as a queued one.
      if (isContinuation && item.id === input.promptItemId && item.type === "user_message")
        return update({
          ...item,
          inputIntent: "queued_turn",
          status: "cancelled",
          completedAt: now,
          updatedAt: now,
        });
      return [];
    }),
    ...records.messages
      .filter((message) => message.role === "assistant" && message.text !== "")
      .map((message) => ({
        ...base,
        type: "message.updated" as const,
        payload: { ...message, text: "", streaming: false, updatedAt: now },
      })),
    ...(isTry && !isContinuation
      ? waiting.map((queued, index) => ({
          ...base,
          runId: queued.id,
          type: "run.updated" as const,
          payload: { ...queued, queuePosition: index + 2 },
        }))
      : []),
    {
      ...base,
      type: "run.updated",
      payload: isContinuation
        ? { ...run, status: "cancelled", queuePosition: null, startedAt: null, completedAt: now }
        : {
            ...waitingRun,
            activeAttemptId: input.nextAttemptId,
            ...(isTry ? { status: "queued", queuePosition: 1 } : { status: "starting" }),
          },
    },
  ];
  return {
    commandId,
    events,
    effects: isTry
      ? []
      : [
          {
            id: `effect:${commandId}:provider-turn.start:${run.id}`,
            commandId,
            threadId,
            request: { type: "provider-turn.start", runId: run.id },
          },
        ],
  };
}
