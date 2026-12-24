import { CommandId, MessageId, type OrchestrationV2Command, type RunId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import type * as ProjectionStore from "./ProjectionStore.ts";

export const MAX_OVERDUE_ARM_MS = 24 * 60 * 60 * 1000;

type LimitedThread = ProjectionStore.ProjectionLimitRecoveryCandidate & {
  /** The limited run that the latest one tried to continue. */
  readonly continuedRunId?: RunId | null;
};

/** Continues an armed thread before its reset, once its login has shown that it takes work. */
export function earlyResumeCommand(thread: LimitedThread): OrchestrationV2Command | null {
  if (thread.limitRecovery?.autoResume !== true) return null;
  const command = limitRecoveryCommand(thread, false, Date.parse(thread.usageLimitResetAt ?? ""));
  // Its own id: an early try that changes nothing must not use up the resume at the reset.
  return command?.type === "message.dispatch"
    ? {
        ...command,
        commandId: CommandId.make(`${command.commandId}:early`),
        messageId: MessageId.make(`${command.messageId}:early`),
        usageLimitEnded: true,
      }
    : null;
}

export function limitRecoveryCommand(
  thread: LimitedThread,
  autoResumeSetting: boolean,
  nowMs: number,
  snooze = false,
): OrchestrationV2Command | null {
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.latestRunId ||
    !thread.usageLimitResetAt ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    (thread.pendingRuntimeRequest !== null && thread.pendingRuntimeRequest.blocking !== false)
  )
    return null;
  const resetMs = Date.parse(thread.usageLimitResetAt);
  // An already-expired window reported with a fresh failure cannot start a retry loop.
  if (
    !Number.isFinite(resetMs) ||
    resetMs <= DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt)
  )
    return null;
  const identity = `${thread.id}:${thread.latestRunId}:${resetMs}`;
  const recovery = thread.limitRecovery;
  if (recovery?.runId !== thread.latestRunId || recovery.resetAt !== thread.usageLimitResetAt) {
    if (nowMs - resetMs > MAX_OVERDUE_ARM_MS) return null;
    // An early try was refused before the reset someone asked to resume at. The request moves on.
    const autoResume =
      autoResumeSetting ||
      (recovery?.autoResume === true &&
        recovery.runId === thread.continuedRunId &&
        DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt) <
          Date.parse(recovery.resetAt));
    if (!autoResume && (!snooze || resetMs <= nowMs)) return null;
    return {
      type: "thread.metadata.update",
      commandId: CommandId.make(`limit-arm:${identity}`),
      threadId: thread.id,
      limitRecovery: {
        runId: thread.latestRunId,
        resetAt: thread.usageLimitResetAt,
        autoResume,
        snooze: snooze && resetMs > nowMs,
      },
    };
  }
  if (
    !recovery.autoResume ||
    resetMs > nowMs ||
    (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs)
  )
    return null;
  const deliveryIdentity = `${identity}:${recovery.requestId ?? "legacy"}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(`limit-resume:${deliveryIdentity}`),
    messageId: MessageId.make(`limit-resume:${deliveryIdentity}`),
    threadId: thread.id,
    usageLimitContinuationOfRunId: thread.latestRunId,
    ...(recovery.requestId === undefined
      ? {}
      : { usageLimitRecoveryRequestId: recovery.requestId }),
    text: "Continue where you left off.",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  };
}
