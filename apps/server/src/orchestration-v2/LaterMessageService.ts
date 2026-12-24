import { isRunHeldForLater, type ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

/**
 * Delivers `later` messages an idle thread holds. The time is stored on each message, so a
 * restart picks every hold up again and delivers the overdue ones at once.
 */
export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const eventSink = yield* EventSink.EventSinkV2;

  const deliverWhenDue = Effect.fn("LaterMessageService.deliverWhenDue")(
    function* (threadId: ThreadId) {
      while (true) {
        const heldUntil = yield* orchestrator.deliverLaterMessages(threadId);
        if (heldUntil === undefined) return;
        yield* Effect.sleep(DateTime.distance(yield* DateTime.now, heldUntil));
      }
    },
    (effect, threadId) =>
      effect.pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Failed to deliver messages held for later", { threadId, cause }),
        ),
      ),
  );

  const start = Effect.fn("LaterMessageService.start")(function* () {
    // Each pass reads the thread again, so a newer message replaces the waiting timer.
    const timers = yield* FiberMap.make<ThreadId>();
    const watch = (threadId: ThreadId) => FiberMap.run(timers, threadId, deliverWhenDue(threadId));
    yield* forkParked(
      Effect.gen(function* () {
        const afterSequence = yield* eventSink.latestSequence();
        yield* Effect.forEach(yield* projections.getRecoveryThreadIds("later-messages"), watch, {
          discard: true,
        });
        yield* eventSink
          .stream({ afterSequence, eventType: "run.created" })
          .pipe(
            Stream.runForEach(({ event }) =>
              event.type === "run.created" && isRunHeldForLater(event.payload)
                ? watch(event.threadId)
                : Effect.void,
            ),
          );
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("Stopped watching for messages held for later", { cause }),
        ),
      ),
    );
  });
  return { start };
});
