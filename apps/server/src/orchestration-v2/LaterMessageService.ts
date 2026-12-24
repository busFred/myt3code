import type { ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";

/**
 * Delivers `later` messages an idle thread holds. The time is stored on each message, so a
 * restart picks every hold up again and delivers the overdue ones at once.
 */
export const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;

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
    yield* forkParked(
      orchestrator.laterMessageThreads.pipe(
        Stream.runForEach((threadId) => FiberMap.run(timers, threadId, deliverWhenDue(threadId))),
        Effect.catch((cause) =>
          Effect.logWarning("Stopped watching for messages held for later", { cause }),
        ),
      ),
    );
  });
  return { start };
});
