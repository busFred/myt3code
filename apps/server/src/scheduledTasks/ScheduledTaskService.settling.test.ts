import { expect, it } from "@effect/vitest";
import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ScheduledTaskId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";
import type { OrchestrationV2ServerCommand } from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import {
  type CapturedTurn,
  makeCapturingCodexAdapter,
} from "../../testkit/CapturingCodexAdapter.ts";
import { makeThread } from "../../testkit/PersistenceFixtures.ts";
import { makeScheduledTaskServiceLayer } from "../../testkit/ScheduledTaskHarness.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

const decodeUpsertInput = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);
const START = Date.parse("2026-07-01T09:00:00.000Z");
const threadId = ThreadId.make("thread:checked");
const projectId = ProjectId.make("project-checked");
const at = (time: string) => `2026-07-01T${time}.000Z`;

type Command = Pick<OrchestrationV2ServerCommand, "type"> & Record<string, unknown>;

/** One thread, and a server over the test's database that can restart. */
const makeWorld = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* TestClock.setTime(START);
  const runDueWork = yield* Ref.make<Effect.Effect<void>>(Effect.void);
  const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
  let commands = 0;

  const boot = Effect.gen(function* () {
    const services = yield* Layer.build(
      makeScheduledTaskServiceLayer({
        sql,
        adapters: [
          makeCapturingCodexAdapter(turns, {
            response: "Found something.",
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
          }),
        ],
        scheduler: {
          register: (name, work) =>
            name !== "scheduled-tasks"
              ? Effect.void
              : Effect.context<Effect.Services<typeof work>>().pipe(
                  Effect.flatMap((context) =>
                    Ref.set(runDueWork, work.pipe(Effect.provideContext(context), Effect.ignore)),
                  ),
                ),
        },
      }),
    );
    const tasks = Context.get(services, ScheduledTaskService.ScheduledTaskService);
    const threads = Context.get(services, ThreadManagementService.ThreadManagementService);
    const worker = Context.get(services, EffectWorker.OrchestrationEffectWorkerV2);

    /** Waits for the turns that are under way, so the thread can be settled. */
    const idle = Effect.gen(function* () {
      yield* worker.drain();
      yield* threads.waitForThread({ projectId, threadId, timeoutMs: 60_000 });
      yield* worker.drain();
    });
    const dispatch = (command: Command) =>
      threads.dispatch({
        commandId: CommandId.make(`command:${(commands += 1)}`),
        threadId,
        ...command,
      } as OrchestrationV2ServerCommand);
    /** Runs the due tasks at a time of day and waits until each one has moved on. */
    const pollAt = Effect.fnUntraced(function* (time: string) {
      yield* TestClock.setTime(Date.parse(at(time)));
      yield* Effect.flatten(Ref.get(runDueWork));
      yield* tasks.subscribeList().pipe(
        Stream.filter(({ tasks }) =>
          tasks.every(
            (task) =>
              task.lastRunStatus !== "running" &&
              (task.nextRunAt === null || task.nextRunAt > at(time)),
          ),
        ),
        Stream.runHead,
      );
      yield* idle;
    });
    const save = Effect.fnUntraced(function* (
      name: string,
      input: Partial<ScheduledTaskUpsertInput> = {},
    ) {
      return (yield* tasks.upsert(
        yield* decodeUpsertInput({
          id: `scheduled-task:${name}`,
          title: name,
          prompt: `Check ${name}`,
          enabled: true,
          schedule: { type: "interval", everyMs: 3_600_000 },
          projectId,
          threadId,
          workspaceStrategy: { type: "root" },
          modelSelection: { instanceId: "codex", model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
          ...input,
        }),
      )).task;
    });
    const read = Effect.fnUntraced(function* (name: string) {
      const task = (yield* tasks.find(ScheduledTaskId.make(`scheduled-task:${name}`)))!;
      return {
        enabled: task.enabled,
        ...(task.pausedWhileSettled === undefined
          ? {}
          : { pausedWhileSettled: task.pausedWhileSettled }),
        nextRunAt: task.nextRunAt,
        runCount: task.runCount,
      };
    });
    const turnOn = (name: string, enabled = true) =>
      tasks.setEnabled({ id: ScheduledTaskId.make(`scheduled-task:${name}`), enabled });
    return { services, tasks, idle, dispatch, pollAt, save, read, turnOn };
  });

  const seedThread = Effect.fnUntraced(function* (
    server: Effect.Success<typeof boot>,
    id: ThreadId = threadId,
  ) {
    const now = yield* DateTime.now;
    yield* Context.get(server.services, EventSink.EventSinkV2).write({
      events: [
        {
          id: EventId.make(`seed:${id}`),
          type: "thread.created",
          threadId: id,
          occurredAt: now,
          payload: makeThread(id, now, { projectId }),
        },
      ],
    });
  });
  return { boot, seedThread, turns };
});

const PAUSED = { enabled: false, pausedWhileSettled: true, nextRunAt: null };
const settle: Command = { type: "thread.settle" };
const unsettle: Command = { type: "thread.unsettle", reason: "user" };
const write: Command = {
  type: "message.dispatch",
  text: "Go on",
  attachments: [],
  dispatchMode: { type: "start_immediately" },
  createdBy: "user",
  creationSource: "web",
};
const message = (id: string): Command => ({ ...write, messageId: MessageId.make(`message:${id}`) });

const world = <A, E>(
  test: (world: Effect.Success<typeof makeWorld>) => Effect.Effect<A, E, Scope.Scope>,
) =>
  makeWorld.pipe(
    Effect.flatMap(test),
    Effect.scoped,
    Effect.provide(SqlitePersistence.layerMemory),
  );

it.effect("settling pauses repeating checks only, and reopening goes on at the normal time", () =>
  world(({ boot, seedThread }) =>
    Effect.gen(function* () {
      const server = yield* boot;
      yield* seedThread(server);
      yield* server.save("hourly");
      yield* server.save("daily", { schedule: { type: "fixed_time", timeOfDay: "23:59" } });
      yield* server.save("stopped", { enabled: false });
      yield* server.save("once", { schedule: { type: "once", runAt: at("11:30:00") } });
      yield* server.save("own-threads", { threadId: null, threadMode: "new_thread" });
      const daily = yield* server.read("daily");

      yield* server.dispatch(settle);
      expect(yield* server.read("hourly")).toEqual({ ...PAUSED, runCount: 0 });
      expect(yield* server.read("daily")).toEqual({ ...PAUSED, runCount: 0 });
      expect(yield* server.read("stopped")).toEqual({
        enabled: false,
        nextRunAt: null,
        runCount: 0,
      });
      expect((yield* server.read("once")).enabled).toBe(true);
      expect((yield* server.read("own-threads")).enabled).toBe(true);
      yield* server.turnOn("own-threads", false);

      // Two hourly times pass. The one-time wake-up runs and reopens the thread.
      yield* server.pollAt("10:00:05");
      yield* server.pollAt("11:00:05");
      expect((yield* server.read("hourly")).runCount).toBe(0);
      yield* server.pollAt("11:30:05");
      expect(yield* server.read("hourly")).toEqual({
        enabled: true,
        nextRunAt: at("12:00:00"),
        runCount: 0,
      });
      expect(yield* server.read("daily")).toEqual(daily);
      expect((yield* server.read("stopped")).enabled).toBe(false);
      yield* server.pollAt("12:00:05");
      expect((yield* server.read("hourly")).runCount).toBe(1);
    }),
  ),
);

it.effect("a check turned on while its thread is settled runs until the next settling", () =>
  world(({ boot, seedThread }) =>
    Effect.gen(function* () {
      const server = yield* boot;
      yield* seedThread(server);
      yield* server.save("kept");
      yield* server.save("held");
      yield* server.dispatch(settle);
      yield* server.turnOn("kept");
      expect(yield* server.read("kept")).toEqual({
        enabled: true,
        nextRunAt: at("10:00:00"),
        runCount: 0,
      });
      expect(yield* server.read("held")).toEqual({ ...PAUSED, runCount: 0 });

      // Its run reopens the thread, so the other check goes on too, at its own next time.
      yield* server.pollAt("10:00:05");
      expect((yield* server.read("kept")).runCount).toBe(1);
      expect(yield* server.read("held")).toEqual({
        enabled: true,
        nextRunAt: at("11:00:00"),
        runCount: 0,
      });
      yield* server.dispatch(settle);
      expect(yield* server.read("kept")).toEqual({ ...PAUSED, runCount: 1 });
      expect(yield* server.read("held")).toEqual({ ...PAUSED, runCount: 0 });

      // Archiving pauses one that was kept on through the settling before it.
      yield* server.turnOn("kept");
      yield* server.dispatch({ type: "thread.archive" });
      expect(yield* server.read("kept")).toEqual({ ...PAUSED, runCount: 1 });
      yield* server.dispatch({ type: "thread.unarchive" });
      yield* server.dispatch(unsettle);
      expect((yield* server.read("held")).enabled).toBe(true);
    }),
  ),
);

it.effect("a pause made while settled outlasts reopening, and an edit does not make one", () =>
  world(({ boot, seedThread }) =>
    Effect.gen(function* () {
      const server = yield* boot;
      yield* seedThread(server);
      yield* server.save("paused");
      yield* server.save("edited");
      yield* server.dispatch(settle);
      yield* server.turnOn("paused", false);
      // An app that knows nothing of settling saves back the "off" it was shown.
      const edited = yield* server.save("edited", { enabled: false, title: "New title" });
      expect(edited).toMatchObject({ ...PAUSED, title: "New title" });
      yield* server.dispatch(unsettle);
      expect(yield* server.read("paused")).toEqual({
        enabled: false,
        nextRunAt: null,
        runCount: 0,
      });
      expect((yield* server.read("edited")).enabled).toBe(true);
    }),
  ),
);

it.effect(
  "a restart keeps the pause, and reopening catches up nothing the server slept through",
  () =>
    world(({ boot, seedThread }) =>
      Effect.gen(function* () {
        yield* Effect.scoped(
          Effect.gen(function* () {
            const server = yield* boot;
            yield* seedThread(server);
            yield* server.save("hourly");
            yield* server.dispatch(settle);
          }),
        );
        yield* TestClock.setTime(Date.parse(at("15:20:00")));
        const server = yield* boot;
        expect(yield* server.read("hourly")).toEqual({ ...PAUSED, runCount: 0 });
        // The thread reopens before the first look at due tasks.
        yield* server.dispatch(message("after-restart"));
        yield* server.pollAt("15:20:05");
        expect(yield* server.read("hourly")).toEqual({
          enabled: true,
          nextRunAt: at("16:00:00"),
          runCount: 0,
        });
        yield* server.pollAt("16:00:05");
        expect((yield* server.read("hourly")).runCount).toBe(1);
      }),
    ),
);

it.effect.each([
  ["a check that found nothing", {}],
  ["the inactivity rule", { settledAt: DateTime.makeUnsafe(START - 3_600_000) }],
] as const)("a thread settled by %s leaves its checks running, past a restart too", ([, settled]) =>
  world(({ boot, seedThread }) =>
    Effect.gen(function* () {
      const autoSettle = Effect.fnUntraced(function* (server: Effect.Success<typeof boot>) {
        yield* server.dispatch({
          type: "thread.auto-settle",
          snapshotAt: yield* DateTime.now,
          keepsChecks: true,
          ...settled,
        });
      });
      yield* Effect.scoped(
        Effect.gen(function* () {
          const server = yield* boot;
          yield* seedThread(server);
          yield* server.save("hourly");
          yield* autoSettle(server);
          expect((yield* server.read("hourly")).enabled).toBe(true);
        }),
      );
      const server = yield* boot;
      yield* server.pollAt("10:00:05");
      expect(yield* server.read("hourly")).toEqual({
        enabled: true,
        nextRunAt: at("11:00:00"),
        runCount: 1,
      });
    }),
  ),
);

it.effect("settling or archiving by hand pauses the checks an idle thread kept", () =>
  world(({ boot, seedThread }) =>
    Effect.gen(function* () {
      const server = yield* boot;
      yield* seedThread(server);
      yield* server.save("hourly");
      yield* server.dispatch({
        type: "thread.auto-settle",
        snapshotAt: yield* DateTime.now,
        settledAt: DateTime.makeUnsafe(START - 3_600_000),
        keepsChecks: true,
      });
      yield* server.save("hourly", { title: "Edited while idle" });
      yield* server.dispatch({ type: "thread.archive" });
      expect(yield* server.read("hourly")).toEqual({ ...PAUSED, runCount: 0 });
      yield* server.dispatch({ type: "thread.unarchive" });
      expect((yield* server.read("hourly")).enabled).toBe(true);
      yield* server.dispatch(settle);
      expect(yield* server.read("hourly")).toEqual({ ...PAUSED, runCount: 0 });
    }),
  ),
);
