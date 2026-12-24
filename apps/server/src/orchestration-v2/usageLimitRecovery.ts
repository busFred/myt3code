import { CommandId, MessageId, type RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2Command } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import type * as ProjectionStore from "./ProjectionStore.ts";

export const MAX_OVERDUE_ARM_MS = 24 * 60 * 60 * 1000;

type LimitedThread = ProjectionStore.ProjectionLimitRecoveryCandidate & {
  /** The limited run that the latest one, itself limited after some work, went on from early. */
  readonly limitTryOfRunId?: RunId | null;
};

/** Resumes an armed thread before its reset, once per answer of its login. */
export function earlyResumeCommand(
  thread: LimitedThread,
  answeredAt: number,
): Extract<OrchestrationV2Command, { type: "message.dispatch" }> | null {
  const command = limitRecoveryCommand(thread, false, Date.parse(thread.usageLimitResetAt ?? ""));
  // Its own id: a try that changes nothing must not use up the resume at the reset.
  return command?.type === "message.dispatch"
    ? {
        ...command,
        commandId: CommandId.make(`${command.commandId}:early:${answeredAt}`),
        messageId: MessageId.make(`${command.messageId}:early:${answeredAt}`),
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
    resetMs <=
      DateTime.toEpochMillis(
        thread.latestRunCompletedAt ?? thread.latestRunRequestedAt ?? thread.updatedAt,
      )
  )
    return null;
  const identity = `${thread.id}:${thread.latestRunId}:${resetMs}`;
  const recovery = thread.limitRecovery;
  // The request moves on from a run that worked early and then met the next limit.
  const autoResume =
    autoResumeSetting ||
    (recovery?.autoResume === true && recovery.runId === thread.limitTryOfRunId);
  if (recovery?.runId !== thread.latestRunId || recovery.resetAt !== thread.usageLimitResetAt) {
    if (nowMs - resetMs > MAX_OVERDUE_ARM_MS) return null;
    // A per-thread resume of the run a refused continuation retries still applies.
    const resumes =
      autoResume ||
      (recovery?.autoResume === true && recovery.runId === thread.refusedContinuationOfRunId);
    if (!resumes && (!snooze || resetMs <= nowMs)) return null;
    return {
      type: "thread.metadata.update",
      commandId: CommandId.make(`limit-arm:${identity}`),
      threadId: thread.id,
      limitRecovery: {
        runId: thread.latestRunId,
        resetAt: thread.usageLimitResetAt,
        autoResume: resumes,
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
