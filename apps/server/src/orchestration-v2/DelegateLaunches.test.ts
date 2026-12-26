import { assert, describe, it } from "@effect/vitest";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  ProviderThreadId,
  RunAttemptId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as DelegateLaunches from "./DelegateLaunches.ts";

const codex = ProviderInstanceId.make("codex");
const resetAt = "1970-01-05T00:00:00.000Z";
const slot = { capacity: 10, release: Effect.void };

/** Logins that report no usage windows; the last one is any provider without a known login. */
const logins = [
  { driver: "codex", auth: { status: "authenticated", type: "apiKey" } },
  {
    driver: "claudeAgent",
    auth: { status: "authenticated", type: "customEndpoint", endpoint: "https://proxy.test" },
  },
  { driver: "cursor", auth: { status: "unknown" } },
] as const;
type Login = { readonly driver: string; readonly auth: ServerProvider["auth"] };

const login = (
  checkedAt: string,
  usedPercent?: number,
  { driver, auth }: Login = logins[0],
): ServerProvider =>
  ({
    instanceId: codex,
    driver: ProviderDriverKind.make(driver),
    auth,
    checkedAt,
    models: [],
    ...(usedPercent === undefined
      ? {}
      : {
          usageLimits: { checkedAt, windows: [{ id: "primary", usedPercent, resetsAt: resetAt }] },
        }),
  }) as unknown as ServerProvider;

/** A service whose login reports what `reports` holds, and the launches it let through. */
const setup = Effect.fnUntraced(function* (as: Login = logins[0]) {
  const snapshot = login("1970-01-01T00:00:00.000Z", undefined, as);
  const reports = yield* SubscriptionRef.make<ReadonlyArray<ServerProvider>>([snapshot]);
  const instance = {
    instanceId: codex,
    driverKind: snapshot.driver,
    // Shared by every instance on the same stored login, unless the login is an endpoint or a key.
    auth: { credentialBinding: { owner: "cli", key: "stored" } },
    snapshot: { getSnapshot: Effect.map(SubscriptionRef.get(reports), ([current]) => current!) },
  } as unknown as ProviderInstance;
  const layer = DelegateLaunches.layer.pipe(
    Layer.provide(
      Layer.effect(
        ProviderInstanceRegistry.ProviderInstanceRegistry,
        Effect.map(ProviderInstanceRegistry.ProviderInstanceRegistry, (empty) => ({
          ...empty,
          getInstance: () => Effect.succeed(instance),
          listInstances: Effect.succeed([instance]),
        })),
      ).pipe(Layer.provide(ProviderInstanceRegistry.layerEmpty)),
    ),
    Layer.provide(
      Layer.effect(
        ProviderRegistry.ProviderRegistry,
        Effect.map(ProviderRegistry.ProviderRegistry, (empty) => ({
          ...empty,
          getProviders: SubscriptionRef.get(reports),
          streamChanges: SubscriptionRef.changes(reports).pipe(Stream.drop(1)),
        })),
      ).pipe(Layer.provide(ProviderRegistry.layerEmpty)),
    ),
  );
  const launches = yield* DelegateLaunches.DelegateLaunches.pipe(
    Effect.provide(yield* Layer.build(layer)),
  );
  const started: Array<string> = [];
  const refuse = Effect.fnUntraced(function* (
    attempt: string,
    model = "gpt",
    modelCooldown?: { model: string; resetAt: string; accountResetAt?: string },
    reset: string | null = resetAt,
  ) {
    yield* launches.observe(
      codex,
      {
        id: TurnItemId.make(`limit:${attempt}`),
        providerThreadId: ProviderThreadId.make(attempt),
        startedAt: yield* DateTime.now,
        updatedAt: yield* DateTime.now,
        status: "failed",
        failure: {
          class: "usage_limit",
          code: "usageLimitExceeded",
          message: "You've hit your usage limit.",
          resetAt: reset,
          retryable: false,
        },
      } as never,
      { timedRetries: new Map(), model, modelCooldown },
    );
    yield* launches.finish(RunAttemptId.make(attempt), false);
  });
  /** A delegated run that launches once it may and then stays open. */
  const delegate = (attempt: string, options: { parent?: string; model?: string } = {}) =>
    launches
      .acquire(
        codex,
        ThreadId.make(options.parent ?? "parent"),
        RunAttemptId.make(attempt),
        slot,
        options.model ?? "gpt",
      )
      .pipe(
        Effect.flatMap(({ valid }) => valid),
        Effect.map((valid) => assert.isTrue(valid)),
        Effect.andThen(launches.accepted(RunAttemptId.make(attempt))),
        Effect.andThen(Effect.sync(() => started.push(attempt))),
        Effect.andThen(Effect.never),
        Effect.forkScoped,
      );
  /** A direct run on the login gets an answer to a request made `ago`. */
  const answer = Effect.fnUntraced(function* (model: string, ago: Duration.Input) {
    yield* launches.answered(codex, {
      model,
      at: DateTime.toEpochMillis(yield* DateTime.now) - Duration.toMillis(ago),
    });
  });
  return { launches, reports, started, refuse, delegate, answer };
});

describe("delegate launches behind a usage limit", () => {
  it.effect.each(logins)("start again once a run on a $driver login gets an answer", (as) =>
    Effect.gen(function* () {
      const { started, refuse, delegate, answer } = yield* setup(as);
      yield* TestClock.adjust("1 hour");
      yield* refuse("first");
      yield* delegate("a", { parent: "one" });
      yield* delegate("b", { parent: "two" });
      // An answer to a request from before the limit proves nothing.
      yield* answer("gpt", "2 minutes");
      yield* TestClock.adjust("5 minutes");
      assert.deepEqual(started, []);
      yield* answer("gpt", "1 minute");
      yield* TestClock.adjust("1 minute");
      assert.sameMembers(started, ["a", "b"]);
    }).pipe(Effect.scoped),
  );

  it.effect.each(logins)("try one launch at a time while nothing confirms a $driver limit", (as) =>
    Effect.gen(function* () {
      const { launches, started, refuse, delegate, answer } = yield* setup(as);
      yield* refuse("first");
      yield* delegate("a", { parent: "one" });
      yield* delegate("b", { parent: "two" });
      yield* delegate("c", { parent: "one" });
      yield* TestClock.adjust("1 second");
      assert.deepEqual(yield* launches.waitingFor(codex, RunAttemptId.make("b"), "gpt"), {
        kind: "usage_limit",
        provider: PROVIDER_DISPLAY_NAMES[ProviderDriverKind.make(as.driver)]!,
        until: Date.parse(resetAt),
        nextTryAt: 10 * 60_000,
      });
      const held = yield* launches.waitingFor(codex, RunAttemptId.make("b"), "gpt");
      // People and agents read these, so they stay one line and two short sentences.
      assert.match(
        DelegateLaunches.launchWaitLabel(held!, () => "TIME"),
        /^[\w ]+ usage limit until TIME\. Next try TIME\.$/,
      );
      assert.match(
        DelegateLaunches.launchWaitReason(held!),
        /^Held by a [\w ]+ usage limit until [\dTZ:-]+\. Next try [\dTZ:-]+, or sooner once any turn on this login gets an answer\.$/,
      );
      yield* TestClock.adjust("599 seconds");
      assert.deepEqual(started, ["a"]);
      assert.isUndefined(yield* launches.waitingFor(codex, RunAttemptId.make("a"), "gpt"));
      // While that one runs the others wait for it, and longer than they did for the first.
      yield* TestClock.adjust("5 minutes");
      yield* refuse("a");
      yield* TestClock.adjust("24 minutes");
      assert.deepEqual(started, ["a"]);
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(started, ["a", "b"]);
      yield* TestClock.adjust("1 minute");
      yield* answer("gpt", "30 seconds");
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(started, ["a", "b", "c"]);
    }).pipe(Effect.scoped),
  );

  it.effect("wait for the reset once a usage report confirms the limit", () =>
    Effect.gen(function* () {
      const { reports, started, refuse, delegate } = yield* setup();
      yield* refuse("first");
      yield* delegate("a");
      yield* TestClock.adjust("5 minutes");
      yield* SubscriptionRef.set(reports, [login("1970-01-01T00:05:00.000Z", 100)]);
      yield* TestClock.adjust("2 days");
      assert.deepEqual(started, []);
      yield* TestClock.adjust("2 days");
      assert.deepEqual(started, ["a"]);
    }).pipe(Effect.scoped),
  );

  it.effect("start on any model once another model answers on the login", () =>
    Effect.gen(function* () {
      const { started, refuse, delegate, answer } = yield* setup();
      yield* refuse("first", "limited");
      yield* delegate("limited", { model: "limited" });
      yield* delegate("other", { model: "other", parent: "two" });
      yield* TestClock.adjust("1 minute");
      yield* answer("other", "30 seconds");
      yield* TestClock.adjust("1 minute");
      assert.sameMembers(started, ["other", "limited"]);
    }).pipe(Effect.scoped),
  );

  // Claude names the model or window a limit belongs to, so its reset stands as before.
  it.effect("keep a named model cooldown until its reset or that model's answer", () =>
    Effect.gen(function* () {
      const { started, refuse, delegate, answer } = yield* setup(logins[1]);
      yield* refuse("first", "opus", { model: "opus", resetAt });
      yield* delegate("opus", { model: "opus" });
      yield* TestClock.adjust("1 second");
      yield* answer("sonnet", 500);
      yield* TestClock.adjust("2 days");
      assert.deepEqual(started, []);
      yield* answer("opus", 500);
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(started, ["opus"]);
    }).pipe(Effect.scoped),
  );

  it.effect("keep a named cooldown that came with an account limit after the account answers", () =>
    Effect.gen(function* () {
      const { started, refuse, delegate, answer } = yield* setup(logins[1]);
      yield* refuse("first", "opus", {
        model: "opus",
        resetAt,
        accountResetAt: "1970-01-01T01:00:00.000Z",
      });
      yield* delegate("opus", { model: "opus" });
      yield* delegate("sonnet", { model: "sonnet", parent: "two" });
      yield* TestClock.adjust("1 minute");
      yield* answer("sonnet", 500);
      yield* TestClock.adjust("1 day");
      assert.deepEqual(started, ["sonnet"]);
    }).pipe(Effect.scoped),
  );

  it.effect("keep a confirmed limit confirmed when it refuses again", () =>
    Effect.gen(function* () {
      const { reports, started, refuse, delegate } = yield* setup();
      yield* refuse("first");
      yield* delegate("a");
      yield* TestClock.adjust("5 minutes");
      yield* SubscriptionRef.set(reports, [login("1970-01-01T00:05:00.000Z", 100)]);
      yield* TestClock.adjust("1 minute");
      yield* refuse("second", "gpt", undefined, "1970-01-05T00:01:00.000Z");
      yield* TestClock.adjust("2 days");
      assert.deepEqual(started, []);
    }).pipe(Effect.scoped),
  );

  it.effect("space trials further apart also when none of them answers", () =>
    Effect.gen(function* () {
      const { started, refuse, delegate } = yield* setup();
      yield* refuse("first");
      for (const name of ["a", "b", "c", "d"]) yield* delegate(name, { parent: name });
      yield* TestClock.adjust("1 second");
      // Refusals of the user's own turns say nothing new and move nothing.
      yield* TestClock.adjust("8 minutes");
      yield* refuse("own");
      yield* TestClock.adjust("2 minutes");
      assert.deepEqual(started, ["a"]);
      yield* TestClock.adjust("29 minutes");
      assert.deepEqual(started, ["a"]);
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(started, ["a", "b"]);
      yield* TestClock.adjust("89 minutes");
      assert.deepEqual(started, ["a", "b"]);
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(started, ["a", "b", "c"]);
    }).pipe(Effect.scoped),
  );

  it.effect("try one at a time after a refusal that names no reset", () =>
    Effect.gen(function* () {
      const { launches, started, refuse, delegate, answer } = yield* setup();
      yield* refuse("first", "gpt", undefined, null);
      yield* delegate("a", { parent: "one" });
      yield* delegate("b", { parent: "two" });
      yield* TestClock.adjust("1 second");
      assert.deepEqual(yield* launches.waitingFor(codex, RunAttemptId.make("a"), "gpt"), {
        kind: "usage_limit",
        provider: "Codex",
        nextTryAt: 10 * 60_000,
      });
      yield* TestClock.adjust("9 minutes");
      assert.deepEqual(started, []);
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(started, ["a"]);
      yield* answer("gpt", 500);
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(started, ["a", "b"]);
    }).pipe(Effect.scoped),
  );

  it.effect("let one early try of an ordinary thread through per answer", () =>
    Effect.gen(function* () {
      const { launches, refuse, answer } = yield* setup();
      const claim = (model = "gpt", failedAt = 0) => launches.claimTry(codex, model, failedAt);
      yield* TestClock.adjust("1 minute");
      assert.isUndefined(yield* claim());
      // An answer counts even with nothing held, as after a restart, but not one from before the
      // thread stopped.
      yield* answer("gpt", 500);
      assert.isUndefined(yield* claim("gpt", 60_000));
      const count = yield* launches.answerCount;
      const first = yield* claim();
      assert.isDefined(first);
      assert.isUndefined(yield* claim());
      yield* first!.giveBack;
      assert.isDefined(yield* claim());

      // A refused try closes the login again, and the next answer waits out the first delay.
      yield* TestClock.adjust("1 second");
      yield* refuse("try");
      yield* TestClock.adjust("1 minute");
      yield* answer("gpt", 500);
      assert.isAbove(yield* launches.answerCount, count);
      assert.isUndefined(yield* claim());
      yield* TestClock.adjust("9 minutes");
      const second = yield* claim();
      assert.isDefined(second);
      // Its own answer lets the next thread go, and ends the delays.
      yield* TestClock.adjust("1 second");
      yield* answer("gpt", 500);
      assert.isDefined(yield* claim());

      // A limit of one model holds only that model.
      yield* TestClock.adjust("1 second");
      yield* refuse("fable", "fable", { model: "fable", resetAt });
      yield* answer("gpt", 500);
      assert.isUndefined(yield* claim("fable"));
      assert.isDefined(yield* claim("gpt"));
    }).pipe(Effect.scoped),
  );

  it.effect("do not trust a stored reset after a restart", () =>
    Effect.gen(function* () {
      const { launches, started, delegate } = yield* setup();
      yield* launches.observe(codex, { resetAt, model: "gpt", updatedAt: yield* DateTime.now });
      yield* delegate("a");
      yield* TestClock.adjust("1 minute");
      assert.deepEqual(started, ["a"]);
    }).pipe(Effect.scoped),
  );
});
