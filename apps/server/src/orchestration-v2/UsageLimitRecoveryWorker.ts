import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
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
import { isModelAnswer } from "./RunExecutionService.ts";
import { earlyResumeCommand, limitRecoveryCommand } from "./usageLimitRecovery.ts";

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

const FIRST_ANSWER_WAIT = Duration.minutes(5);

/**
 * Starts what a usage limit held in ordinary threads once their login answers again: threads set
 * to resume at the reset, and queues in which an agent's or a schedule's message waits. One thread
 * goes at a time. Its first answer lets the next one go, and anything else leaves the rest waiting
 * for the reset or for the login's next answer. Everyone else's threads stay as they are.
 */
export const watchRecoveries = Effect.gen(function* () {
  const launches = yield* DelegateLaunches.DelegateLaunches;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const scope = yield* Effect.scope;

  type Limited = Effect.Success<ReturnType<typeof projections.getLimitRecoveryCandidates>>[number];

  /** The run it started, if the thread still stands as its limited run left it. */
  const start = Effect.fnUntraced(function* (thread: Limited) {
    const command = earlyResumeCommand(thread);
    if (command === null)
      return yield* orchestrator.startQueueAfterLimit(thread.id, thread.latestRunId!);
    const { storedEvents } = yield* threads.dispatch(command);
    return storedEvents
      .flatMap(({ event }) => (event.type === "run.created" ? [event.payload.id] : []))
      .at(-1);
  });

  const awaitAnswer = (thread: Limited, runId: RunId, afterSequence: number) =>
    orchestrator.streamStoredEventsFrom({ threadId: thread.id, afterSequence }).pipe(
      Stream.map(({ event }) => {
        if (event.type === "turn-item.updated" && isModelAnswer(event.payload, runId)) return true;
        if (event.type !== "run.updated" || event.payload.id !== runId) return undefined;
        const { status } = event.payload;
        if (status === "queued" || status === "starting" || status === "running") return undefined;
        return status === "completed" || status === "waiting";
      }),
      Stream.filter((answered) => answered !== undefined),
      Stream.runHead,
      Effect.timeoutOption(FIRST_ANSWER_WAIT),
      Effect.map((head) => Option.getOrElse(Option.flatten(head), () => false)),
    );

  const round = Effect.fn("UsageLimitRecoveryWorker.round")(
    function* (login: string) {
      const seen = new Set<ThreadId>();
      while (true) {
        const now = yield* DateTime.now;
        const limited = yield* projections.getLimitRecoveryCandidates({
          now,
          autoResume: false,
          snooze: false,
          activeLimitsOnly: true,
        });
        let started: { thread: Limited; runId: RunId; afterSequence: number } | undefined;
        for (const thread of limited) {
          if (
            seen.has(thread.id) ||
            thread.archivedAt !== null ||
            thread.settledOverride === "settled" ||
            (thread.snoozedUntil != null && DateTime.isGreaterThan(thread.snoozedUntil, now)) ||
            thread.latestRunCompletedAt == null ||
            (yield* launches.limitEnded(
              thread.providerInstanceId,
              thread.latestRunModel,
              DateTime.toEpochMillis(thread.latestRunCompletedAt),
            )) !== login
          )
            continue;
          seen.add(thread.id);
          const afterSequence = yield* orchestrator.getThreadEventSequence(thread.id);
          const runId = yield* start(thread).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.limit-recovery.early-resume-failed", {
                threadId: thread.id,
                cause,
              }).pipe(Effect.as(undefined)),
            ),
          );
          if (runId === undefined) continue;
          started = { thread, runId, afterSequence };
          break;
        }
        if (started === undefined) return;
        if (!(yield* awaitAnswer(started.thread, started.runId, started.afterSequence)))
          return yield* launches.doubtRecovery(login);
      }
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("orchestration-v2.limit-recovery.round-failed", { cause }),
    ),
  );

  // One fiber per login. An answer during a round asks for one more, whatever that round saw.
  const rounds = new Map<string, Queue.Queue<void>>();
  yield* forkParked(
    launches.recoveries.pipe(
      Stream.runForEach((login) =>
        Effect.gen(function* () {
          let wake = rounds.get(login);
          if (wake === undefined) {
            wake = yield* Queue.sliding<void>(1);
            rounds.set(login, wake);
            yield* Queue.take(wake).pipe(
              Effect.andThen(round(login)),
              Effect.forever,
              Effect.forkIn(scope),
            );
          }
          yield* Queue.offer(wake, undefined);
        }),
      ),
    ),
  );
});

export const makeSweep = Effect.gen(function* () {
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
