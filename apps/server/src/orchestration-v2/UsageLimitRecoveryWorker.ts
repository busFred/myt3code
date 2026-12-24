import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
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
  snoozedPastLimit,
} from "./usageLimitRecovery.ts";

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

/**
 * Once a login answers again, starts what its limit held in ordinary threads: queued messages,
 * and threads set to resume at the reset. The launch gate then lets them in one by one, and a new
 * refusal keeps the rest waiting there. A thread left stopped with nothing queued stays stopped.
 */
export const watchRecoveries = Effect.gen(function* () {
  const launches = yield* DelegateLaunches.DelegateLaunches;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const resume = Effect.fn("UsageLimitRecoveryWorker.resumeRecovered")(function* () {
    const now = yield* DateTime.now;
    const limited = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: false,
      snooze: false,
      activeLimitsOnly: true,
    });
    for (const thread of limited) {
      if (
        thread.archivedAt !== null ||
        thread.settledOverride === "settled" ||
        thread.latestRunCompletedAt == null ||
        thread.latestRunModel == null ||
        snoozedPastLimit(thread, now) ||
        !(yield* launches.limitEnded(
          thread.providerInstanceId,
          thread.latestRunModel,
          DateTime.toEpochMillis(thread.latestRunCompletedAt),
        ))
      )
        continue;
      const command = earlyResumeCommand(thread, now);
      yield* Effect.suspend(() =>
        command === null
          ? orchestrator.startQueue(thread.id)
          : threads.dispatch(command).pipe(Effect.asVoid),
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.early-resume-failed", {
            threadId: thread.id,
            cause,
          }),
        ),
      );
    }
  });
  yield* forkParked(
    launches.recoveries.pipe(
      Stream.runForEach(() =>
        resume().pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("orchestration-v2.limit-recovery.recovery-sweep-failed", { cause }),
          ),
        ),
      ),
    ),
  );
});

const makeSweep = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const due = DueHint.make();
  yield* forkParked(
    Stream.runForEach(orchestrator.streamReactorEvents("withTurnItems"), (event) =>
      affectsLimitRecovery(event) ? due.invalidate : Effect.void,
    ),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));
  return Effect.fn("UsageLimitRecoveryWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: preferences.autoResumeLimitedThreads,
      snooze: preferences.snoozeLimitedThreads,
    });
    let acted = false;
    for (const thread of candidates) {
      const command = limitRecoveryCommand(
        thread,
        preferences.autoResumeLimitedThreads,
        nowMs,
        preferences.snoozeLimitedThreads,
      );
      if (command === null) continue;
      acted = true;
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
    // A sweep that acted, or failed to, re-checks on the next tick.
    if (acted) return;
    const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
    yield* due.record(readVersion, wakeAt ?? Infinity, nowMs);
  });
});

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    yield* watchRecoveries;
    const sweep = yield* makeSweep;
    const scheduler = yield* Scheduler.Scheduler;
    yield* scheduler.register("usage-limit-recovery", sweep());
  }),
);
