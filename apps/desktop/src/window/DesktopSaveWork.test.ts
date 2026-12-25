import { assert, it } from "@effect/vitest";
import type { DesktopSaveWorkResult } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Queue from "effect/Queue";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopSaveWork from "./DesktopSaveWork.ts";

type Answer = DesktopSaveWorkResult | "silent" | "crashed" | undefined;

it.effect.each<{
  name: string;
  main: Answer;
  settings?: Answer;
  limits?: Answer;
  result: DesktopSaveWorkResult;
}>([
  { name: "all saved", main: "saved", settings: "saved", limits: "saved", result: "saved" },
  { name: "unsaved settings", main: "saved", settings: "unsaved", result: "unsaved" },
  { name: "one failed", main: "failed", settings: "unsaved", result: "failed" },
  { name: "one that does not answer", main: "saved", limits: "silent", result: "failed" },
  {
    name: "a crashed page beside a saved one",
    main: "saved",
    settings: "crashed",
    result: "saved",
  },
  { name: "no window", main: undefined, result: "saved" },
])("asks every window and takes the worst answer: $name", ({ main, settings, limits, result }) =>
  Effect.gen(function* () {
    const asked = yield* Queue.unbounded<{ id: number; request: number }>();
    const replies = new Map<number, Answer>([
      [1, main],
      [2, settings],
      [3, limits],
    ]);
    const written: number[] = [];
    const service = DesktopSaveWork.make(
      Effect.sync(() =>
        [...replies].flatMap(([id, reply]) =>
          reply === undefined
            ? []
            : [
                {
                  isDestroyed: () => false,
                  webContents: {
                    id,
                    isCrashed: () => reply === "crashed",
                    session: { flushStorageData: () => void written.push(id) },
                    send: (_channel: string, request: number) => {
                      Queue.offerUnsafe(asked, { id, request });
                    },
                  },
                },
              ],
        ),
      ),
    );
    yield* Queue.take(asked).pipe(
      Effect.flatMap(({ id, request }) => {
        const reply = replies.get(id);
        if (reply === undefined || reply === "silent" || reply === "crashed") return Effect.void;
        // An answer from another page must not stand in for this one's.
        return service
          .answer(id + 100, request, "failed")
          .pipe(Effect.andThen(service.answer(id, request, reply)));
      }),
      Effect.forever,
      Effect.forkChild,
    );
    const saving = yield* service.saveAll.pipe(Effect.forkChild);
    if (limits === "silent") yield* TestClock.adjust("10 seconds");
    assert.equal(yield* Fiber.join(saving), result);
    assert.equal(written.length > 0, result === "saved" && main !== undefined);
  }),
);
