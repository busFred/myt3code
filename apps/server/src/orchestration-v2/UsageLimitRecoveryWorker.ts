import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { routineSpan } from "@t3tools/shared/observability";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import { routineSpan } from "@t3tools/shared/observability";
import * as DelegateLaunches from "./DelegateLaunches.ts";
import {
  earlyResumeCommand,
  limitRecoveryCommand,
  MAX_OVERDUE_ARM_MS,
} from "./usageLimitRecovery.ts";

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

/** How often a queue waiting for its next try behind a limit is looked at. */
const RETRY_CHECK_MS = 5 * 60_000;

const heldLater = (heldAt: number | null, nowMs: number) =>
  heldAt !== null && heldAt > nowMs ? heldAt : Infinity;

export const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const launches = yield* DelegateLaunches.DelegateLaunches;
  const due = DueHint.make();
  let seenAnswers = 0;

  type Limited = Effect.Success<ReturnType<typeof projections.getLimitRecoveryCandidates>>[number];
  /**
   * Goes on with a thread whose usage limit ended, by its reset or because the login answers again.
   * Every start here needs a claim, and a refused one is taken back. Returns whether
   * it started something, or when to look again.
   */
  const goOn = Effect.fnUntraced(function* (thread: Limited, nowMs: number) {
    if (
      thread.archivedAt !== null ||
      thread.settledOverride === "settled" ||
      thread.latestRunId === null
    )
      return Infinity;
    const wakesAt = thread.snoozedUntil == null ? 0 : DateTime.toEpochMillis(thread.snoozedUntil);
    if (wakesAt > nowMs) return wakesAt;
    const failedAt = DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt);
    const stated = Date.parse(thread.usageLimitResetAt ?? "");
    // As in limitRecoveryCommand, one that was past when the run failed says nothing.
    const resetAt = stated > failedAt ? stated : Infinity;
    // Without a reset nothing says when to go on, so what an idle thread held is tried once its hold
    // is over.
    const holdOver =
      resetAt === Infinity && thread.unattendedHeldAt !== null && thread.unattendedHeldAt <= nowMs;
    const claim = (instanceId: Limited["providerInstanceId"], model: string) =>
      launches.claimTry(instanceId, model, failedAt, resetAt <= nowMs || holdOver);
    // At its reset an armed thread resumes as a candidate of the sweep.
    if (
      thread.limitRecovery?.autoResume === true &&
      thread.limitRecovery.runId === thread.latestRunId
    ) {
      if (resetAt <= nowMs || earlyResumeCommand(thread, 0) === null) return Infinity;
      const allowed = yield* claim(thread.providerInstanceId, thread.model);
      const command = allowed && earlyResumeCommand(thread, allowed.answeredAt);
      if (!command) return Infinity;
      const { storedEvents } = yield* threads.dispatch(command);
      if (storedEvents.some(({ event }) => event.type === "run.created")) return true;
      yield* allowed.giveBack;
      return Infinity;
    }
    if (thread.unattendedQueueAt === null) return Infinity;
    if (thread.unattendedQueueAt > nowMs) return thread.unattendedQueueAt;
    const started = yield* orchestrator.startQueueAfterLimit(thread.id, thread.latestRunId, claim);
    if (started) return true;
    // The claim spaces refused tries out; look again until it allows the next one.
    if (resetAt <= nowMs || holdOver) return nowMs + RETRY_CHECK_MS;
    return Math.min(resetAt, heldLater(thread.unattendedHeldAt, nowMs));
  });
  yield* forkParked(
    Stream.runForEach(orchestrator.streamReactorEvents("withTurnItems"), (event) =>
      affectsLimitRecovery(event) ? due.invalidate : Effect.void,
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  return Effect.fn("UsageLimitRecoveryWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    const answers = yield* launches.answerCount;
    if (answers === seenAnswers && (yield* due.isIdle(nowMs))) return;
    seenAnswers = answers;
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: preferences.autoResumeLimitedThreads,
      snooze: preferences.snoozeLimitedThreads,
    });
    let acted = false;
    const handled = new Set<ThreadId>();
    for (const thread of candidates) {
      const command = limitRecoveryCommand(
        thread,
        preferences.autoResumeLimitedThreads,
        nowMs,
        preferences.snoozeLimitedThreads,
      );
      if (command === null) continue;
      acted = true;
      handled.add(thread.id);
      yield* Effect.gen(function* () {
        if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
          yield* orchestrator.autoArmLimitRecovery({
            commandId: command.commandId,
            threadId: command.threadId,
            limitRecovery: command.limitRecovery,
          });
        } else {
          yield* threads.dispatch(command);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
            threadId: thread.id,
            cause,
          }),
        ),
      );
    }
    let wakeAt = Infinity;
    const limited = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: false,
      snooze: false,
      limitsAfter: DateTime.subtract(now, { milliseconds: MAX_OVERDUE_ARM_MS }),
    });
    for (const thread of limited) {
      if (handled.has(thread.id)) continue;
      // A failure keeps its claim: whatever started may still be there.
      const next = yield* goOn(thread, nowMs).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.early-resume-failed", {
            threadId: thread.id,
            cause,
          }).pipe(Effect.as(true as const)),
        ),
      );
      if (next === true) acted = true;
      else wakeAt = Math.min(wakeAt, next);
    }
    // A sweep that acted, or failed to, re-checks on the next tick.
    if (acted) return;
    const armedAt = yield* projections.getLimitRecoveryWakeAt(now);
    yield* due.record(readVersion, Math.min(wakeAt, armedAt ?? Infinity), nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);
