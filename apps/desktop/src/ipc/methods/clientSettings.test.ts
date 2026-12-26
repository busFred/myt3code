import { assert, describe, it } from "@effect/vitest";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import * as ElectronApp from "../../electron/ElectronApp.ts";
import * as DesktopClientSettings from "../../settings/DesktopClientSettings.ts";
import * as DesktopSnapShot from "../../snapShot/DesktopSnapShot.ts";
import * as DesktopTray from "../../window/DesktopTray.ts";
import { setClientSettings } from "./clientSettings.ts";
import * as DesktopWindow from "../../window/DesktopWindow.ts";

const event = { sender: { id: 1 } };

const layer = (configure: Effect.Effect<void>, written: Array<unknown>) =>
  Layer.mergeAll(
    Layer.mock(DesktopClientSettings.DesktopClientSettings)({
      get: Effect.succeedNone,
      set: (settings) => Effect.sync(() => void written.push(settings)),
    }),
    Layer.mock(DesktopWindow.DesktopWindow)({ syncAppearance: Effect.void }),
    Layer.mock(DesktopSnapShot.DesktopSnapShot)({ configure: () => configure }),
    Layer.mock(DesktopTray.DesktopTray)({ configure: () => Effect.void }),
    Layer.mock(ElectronApp.ElectronApp)({ preferredSystemLanguages: Effect.succeed(["en-US"]) }),
  );

describe("setClientSettings IPC", () => {
  it.effect("answers once the file is written when applying the settings fails", () => {
    const written: Array<unknown> = [];
    return Effect.gen(function* () {
      const exit = yield* Effect.exit(setClientSettings.handler(DEFAULT_CLIENT_SETTINGS, event));
      assert(Exit.isSuccess(exit));
      assert.strictEqual(written.length, 1);
    }).pipe(Effect.provide(layer(Effect.die(new Error("capture setup failed")), written)));
  });

  it.effect("answers without waiting for applying the settings to finish", () => {
    const written: Array<unknown> = [];
    return Effect.gen(function* () {
      const fiber = yield* Effect.race(
        setClientSettings.handler(DEFAULT_CLIENT_SETTINGS, event).pipe(Effect.as("answered")),
        Effect.sleep("1 minute").pipe(Effect.as("stuck")),
      ).pipe(Effect.forkChild({ startImmediately: true }));
      yield* TestClock.adjust("1 minute");
      assert.strictEqual(yield* Fiber.join(fiber), "answered");
      assert.strictEqual(written.length, 1);
    }).pipe(Effect.provide(layer(Effect.never, written)));
  });
});
