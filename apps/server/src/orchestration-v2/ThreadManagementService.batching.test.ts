import { expect, it } from "@effect/vitest";
import { CommandId, MessageId, ProjectId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Run,
  OrchestrationV2StoredEvent,
  OrchestrationV2ThreadProjection,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

const layerReceiptsTest = CommandReceiptStore.layer.pipe(
  Layer.provide(SqlitePersistence.layerMemory),
);

it.effect("waitForThread on a queued run batched into another answers with that run", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-batched");
    const threadId = ThreadId.make("thread:thread-management:wait-batched");
    const runId = RunId.make("run:thread-management:wait-batched");
    const headId = RunId.make("run:thread-management:wait-batched:head");
    const subscribed = yield* Deferred.make<void>();
    const mergedRead = yield* Deferred.make<void>();
    const headEventFiltered = yield* Deferred.make<void>();
    const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
    type Runs = Array<Pick<OrchestrationV2Run, "id" | "status" | "batchedIntoRunId">>;
    let runs: Runs = [
      { id: headId, status: "queued" },
      { id: runId, status: "queued" },
    ];
    // The head starts with this run's message; this run ends without running.
    const merged = { id: runId, status: "cancelled" as const, batchedIntoRunId: headId };
    const headRunning: Runs = [{ id: headId, status: "running" }, merged];
    const stored = (sequence: number, payload: Runs[number]) =>
      ({
        sequence,
        event: { threadId, type: "run.updated", payload },
      }) as unknown as OrchestrationV2StoredEvent;
    // Tells the test when the wait's event filter reads this event, so it is done with earlier ones.
    const observed = (event: OrchestrationV2StoredEvent) =>
      ({
        sequence: event.sequence,
        get event() {
          Deferred.doneUnsafe(headEventFiltered, Effect.void);
          return event.event;
        },
      }) as OrchestrationV2StoredEvent;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadEventSequence: () => Effect.succeed(0),
          restartContinuationPending: () => Effect.succeed(false),
          streamStoredEventsFrom: (input) =>
            input?.eventType === "run.updated"
              ? Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                  Stream.drain,
                  Stream.concat(Stream.fromQueue(events)),
                )
              : Stream.never,
          // Like the store, a run filter returns only the runs it names.
          getThreadRecords: (_threadId, _fields, filter) =>
            Effect.suspend(() => {
              const projection = {
                thread: { id: threadId, projectId, deletedAt: null },
                runs: runs.filter(
                  (run) => filter?.runIds === undefined || filter.runIds.includes(run.id),
                ),
              } as unknown as OrchestrationV2ThreadProjection;
              // The read for the merged run's update sees the head still running and finishes
              // only after the head's terminal update passed the event filter.
              return runs === headRunning
                ? Deferred.succeed(mergedRead, undefined).pipe(
                    Effect.andThen(Deferred.await(headEventFiltered)),
                    Effect.as(projection),
                  )
                : Effect.succeed(projection);
            }),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const fiber = yield* service
      .waitForThread({ projectId, threadId, runId, timeoutMs: 60 * 60 * 1_000 })
      .pipe(Effect.forkChild);
    yield* Effect.raceFirst(Deferred.await(subscribed), Fiber.await(fiber));
    runs = headRunning;
    yield* Queue.offer(events, stored(1, merged));
    yield* Deferred.await(mergedRead);
    runs = [{ id: headId, status: "failed" }, merged];
    yield* Queue.offer(events, stored(2, runs[0]!));
    yield* Queue.offer(
      events,
      observed(
        stored(3, {
          id: RunId.make("run:thread-management:wait-batched:other"),
          status: "running",
        }),
      ),
    );

    expect(yield* Fiber.join(fiber)).toMatchObject({
      timedOut: false,
      run: { id: headId, status: "failed" },
    });
  }),
);

it.effect("waitForThread without a run id follows a cancelled run batched into a later head", () =>
  Effect.gen(function* () {
    const projectId = ProjectId.make("project:thread-management:wait-batched-latest");
    const threadId = ThreadId.make("thread:thread-management:wait-batched-latest");
    const doneId = RunId.make("run:thread-management:wait-batched-latest:done");
    const queuedId = RunId.make("run:thread-management:wait-batched-latest:queued");
    const headId = RunId.make("run:thread-management:wait-batched-latest:head");
    const subscribed = yield* Deferred.make<void>();
    const events = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
    type Runs = Array<Pick<OrchestrationV2Run, "id" | "ordinal" | "status" | "batchedIntoRunId">>;
    const done = { id: doneId, ordinal: 1, status: "completed" as const };
    let runs: Runs = [done, { id: queuedId, ordinal: 2, status: "queued" }];
    // Another run started ahead of the queued one, so the head's ordinal is above its own.
    const merged = {
      id: queuedId,
      ordinal: 2,
      status: "cancelled" as const,
      batchedIntoRunId: headId,
    };
    const stored = (sequence: number, payload: Runs[number]) =>
      ({
        sequence,
        event: { threadId, type: "run.updated", payload },
      }) as unknown as OrchestrationV2StoredEvent;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadEventSequence: () => Effect.succeed(0),
          restartContinuationPending: () => Effect.succeed(false),
          streamStoredEventsFrom: (input) =>
            input?.eventType === "run.updated"
              ? Stream.fromEffect(Deferred.succeed(subscribed, undefined)).pipe(
                  Stream.drain,
                  Stream.concat(Stream.fromQueue(events)),
                )
              : Stream.never,
          getThreadRecords: () =>
            Effect.sync(
              () =>
                ({
                  thread: { id: threadId, projectId, deletedAt: null },
                  runs,
                }) as unknown as OrchestrationV2ThreadProjection,
            ),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    const service = yield* ThreadManagementService.ThreadManagementService.pipe(
      Effect.provide(layerTest),
    );
    const fiber = yield* service
      .waitForThread({ projectId, threadId, timeoutMs: 60 * 60 * 1_000 })
      .pipe(Effect.forkChild);
    yield* Effect.raceFirst(Deferred.await(subscribed), Fiber.await(fiber));
    runs = [done, merged, { id: headId, ordinal: 3, status: "running" }];
    yield* Queue.offer(events, stored(1, merged));
    runs = [done, merged, { id: headId, ordinal: 3, status: "completed" }];
    yield* Queue.offer(events, stored(2, runs[2]!));

    expect(yield* Fiber.join(fiber)).toMatchObject({
      timedOut: false,
      run: { id: headId, status: "completed" },
    });
  }),
);

it.effect("sendToThread reports a message batched into another run as delivered", () => {
  const projectId = ProjectId.make("project:thread-management:send-batched");
  const threadId = ThreadId.make("thread:thread-management:send-batched");
  const messageId = MessageId.make("message:thread-management:send-batched");
  const runId = RunId.make("run:thread-management:send-batched");
  const layerTest = ThreadManagementService.layer.pipe(
    Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
    Layer.provide(
      Layer.mock(Orchestrator.OrchestratorV2)({
        getThreadRecords: () =>
          Effect.succeed({
            thread: {
              id: threadId,
              projectId,
              deletedAt: null,
              archivedAt: null,
              worktreePath: null,
              modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "test" },
            },
            // A retry, or another start, finds the queued run already merged into the next turn.
            runs: [
              { id: RunId.make("run:thread-management:send-batched:head"), status: "running" },
              {
                id: runId,
                status: "cancelled",
                batchedIntoRunId: RunId.make("run:thread-management:send-batched:head"),
              },
            ],
            providerTurns: [],
            messages: [{ id: messageId, runId }],
            turnItems: [],
          } as unknown as OrchestrationV2ThreadProjection),
        dispatch: () => Effect.succeed({ sequence: 1, storedEvents: [] } as never),
      }),
    ),
    Layer.provide(ServerSettings.layerTest()),
    Layer.provideMerge(layerReceiptsTest),
  );
  return Effect.gen(function* () {
    const sent = yield* (yield* ThreadManagementService.ThreadManagementService).sendToThread({
      projectId,
      threadId,
      commandId: CommandId.make("command:thread-management:send-batched"),
      messageId,
      text: "Status",
      attachments: [],
      mode: "queue",
      createdBy: "agent",
      creationSource: "mcp",
    });
    expect(sent).toMatchObject({
      delivery: "queued",
      run: { id: runId },
      batchedInto: { id: "run:thread-management:send-batched:head", status: "running" },
    });
  }).pipe(Effect.provide(layerTest));
});

it.effect("Force stop of a batch's run is not superseded by the queued runs it took", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread:thread-management:force-stop-batched");
    const headId = RunId.make("run:head");
    let killed = false;
    const layerTest = ThreadManagementService.layer.pipe(
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(
        Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadRecords: () =>
            Effect.succeed({
              thread: { id: threadId, deletedAt: null },
              runs: [
                { id: headId, ordinal: 1, status: "completed" },
                {
                  id: RunId.make("run:merged"),
                  ordinal: 2,
                  status: "cancelled",
                  batchedIntoRunId: headId,
                },
              ],
              providerThreads: [],
              providerTurns: [],
            } as unknown as OrchestrationV2ThreadProjection),
        }),
      ),
      Layer.provide(
        Layer.succeed(AgentScope, {
          ...AgentScope.defaultValue(),
          kill: () => Effect.sync(() => (killed = true)),
        }),
      ),
      Layer.provide(ServerSettings.layerTest()),
      Layer.provide(layerReceiptsTest),
    );
    yield* Effect.gen(function* () {
      const service = yield* ThreadManagementService.ThreadManagementService;
      yield* service.forceStopThread({ threadId, runId: headId });
    }).pipe(Effect.provide(layerTest));
    expect(killed).toBe(true);
  }),
);
