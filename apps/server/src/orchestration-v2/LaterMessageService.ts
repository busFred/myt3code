import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";

/**
 * Delivers `later` messages an idle thread holds. The time is stored on each message, so a
 * restart picks every hold up again and delivers the overdue ones at once.
 */
export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;

  // A read can fail for a moment, and nobody else would deliver these.
  const retrySlowly = Schedule.exponential("1 second").pipe(
    Schedule.modifyDelay(({ duration }) =>
      Effect.succeed(Duration.min(duration, Duration.minutes(1))),
    ),
    Schedule.upTo({ duration: Duration.days(1) }),
  );

  const start = Effect.fn("LaterMessageService.start")(function* () {
    const timers = yield* FiberMap.make<ThreadId>();
    // When each timer goes off. The messages that follow a thread's first share its time, so they
    // need no timer, and no read, of their own.
    const deadlines = new Map<ThreadId, number>();
    const deliverAt = Effect.fnUntraced(function* (threadId: ThreadId, first?: DateTime.Utc) {
      let heldUntil = first;
      while (true) {
        if (heldUntil !== undefined) {
          deadlines.set(threadId, DateTime.toEpochMillis(heldUntil));
          yield* Effect.sleep(DateTime.distance(yield* DateTime.now, heldUntil));
        }
        // From here on a new message can come too late for this read, so it gets its own timer.
        deadlines.delete(threadId);
        heldUntil = yield* orchestrator.deliverLaterMessages(threadId).pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("Retrying messages held for later", { threadId, cause }),
          ),
          Effect.retry(retrySlowly),
        );
        if (heldUntil === undefined) return;
      }
    });
    yield* forkParked(
      orchestrator.laterMessageThreads.pipe(
        Stream.runForEach(({ threadId, heldUntil }) =>
          heldUntil !== undefined && deadlines.get(threadId) === DateTime.toEpochMillis(heldUntil)
            ? Effect.void
            : FiberMap.run(timers, threadId, deliverAt(threadId, heldUntil)),
        ),
        Effect.catch((cause) =>
          Effect.logWarning("Watching for messages held for later again", { cause }),
        ),
        // Each round lists the waiting threads anew, so nothing sent in between is missed.
        Effect.andThen(Effect.sleep("10 seconds")),
        Effect.forever,
      ),
    );
  });
  return { start };
});
