import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type {
  DesktopAppControlRequest,
  DesktopSaveWorkResult,
} from "@t3tools/contracts/desktopAppUpdate";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import type * as DesktopAppActivation from "../app/DesktopAppActivation.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopSaveWork from "../window/DesktopSaveWork.ts";
import * as DesktopServiceAppUpdate from "./DesktopServiceAppUpdate.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";
import { makeHarness, type UpdatesHarnessOptions } from "./updatesTestHarness.ts";

type Sent = Parameters<DesktopAppActivation.DesktopAppControlSession["send"]>[0];

const run = (input: {
  readonly offered: string | null;
  readonly serviceVersion?: string;
  readonly saved?: DesktopSaveWorkResult;
  readonly hungUp?: boolean;
  /** The app runs its own server instead of using the service. */
  readonly ownServer?: boolean;
  readonly harness?: UpdatesHarnessOptions;
  /** An AppImage whose new version is this large, on a disk with this much room. */
  readonly disk?: { readonly size: number; readonly free: number | "no answer" };
  readonly afterInstall?: (harness: ReturnType<typeof makeHarness>) => void;
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const downloadedFile = `${yield* fs.makeTempDirectoryScoped()}/update`;
    if (input.disk) yield* fs.writeFile(downloadedFile, new Uint8Array(input.disk.size));
    const harness: ReturnType<typeof makeHarness> = makeHarness({
      checkForUpdates: Effect.sync(() =>
        input.offered === null
          ? harness.emit("update-not-available")
          : harness.emit("update-available", { version: input.offered }),
      ),
      downloadUpdate: Effect.sync(() =>
        harness.emit("update-downloaded", { version: input.offered, downloadedFile }),
      ),
      ...(input.disk
        ? { platform: "linux" as const, env: { APPIMAGE: "/apps/T3-Code.AppImage" } }
        : {}),
      ...input.harness,
    });
    const sent: Sent[] = [];
    const saveWork = DesktopSaveWork.DesktopSaveWork.of({
      saveAll: Effect.sync(() => {
        harness.installSteps.push("save");
        return input.saved ?? "saved";
      }),
      answer: () => Effect.void,
    });
    yield* Effect.scoped(
      Effect.gen(function* () {
        const state = yield* DesktopState.DesktopState;
        const owner = {
          pid: 123,
          port: 3773,
          serviceManaged: true,
          serverVersion: input.serviceVersion ?? "1.2.4",
        };
        yield* Ref.set(
          state.localBackendAttachment,
          input.ownServer
            ? Option.none()
            : Option.some({
                owner,
                readOwner: Effect.succeedSome(owner),
                getBearerToken: Effect.succeed("bearer"),
                confirmQuit: () => Effect.die("an update must not ask about the service"),
              }),
        );
        yield* (yield* DesktopUpdates.DesktopUpdates).configure;
        const answer = yield* DesktopServiceAppUpdate.makeAnswer(() =>
          input.disk?.free === "no answer" ? Effect.never : Effect.succeed(input.disk?.free),
        );
        const ask = (type: DesktopAppControlRequest["type"]) =>
          answer(
            { version: 1, requestId: "ask-1", type },
            { send: (message) => void sent.push(message), closed: () => input.hungUp === true },
          );
        yield* ask("app-status");
        const updating = yield* ask("update-app").pipe(Effect.forkChild);
        yield* TestClock.adjust("5 seconds");
        input.afterInstall?.(harness);
        yield* TestClock.adjust("5 seconds");
        if (input.disk?.free === "no answer") yield* TestClock.adjust("1 minute");
        // The size of the download is read from a real file, which the test clock does not wait for.
        yield* TestClock.withLive(Fiber.join(updating).pipe(Effect.timeoutOption("300 millis")));
        yield* Fiber.interrupt(updating);
      }),
    ).pipe(
      Effect.provideService(DesktopSaveWork.DesktopSaveWork, saveWork),
      Effect.provide(Layer.merge(harness.layer, TestClock.layer())),
    );
    return { harness, sent };
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect("saves every window, says it restarts, then installs", () =>
  Effect.gen(function* () {
    const { harness, sent } = yield* run({ offered: "1.2.4" });
    assert.deepEqual(sent, [
      { type: "app-status", appVersion: "1.2.3" },
      { type: "update-started" },
      { type: "update-restarting" },
    ]);
    assert.equal(harness.installSteps[0], "save");
    assert.equal(harness.installSteps.at(-1), "quitAndInstall");
    assert.deepEqual(harness.dialogs, []);
  }),
);

it.effect.each<{ name: string; input: Parameters<typeof run>[0]; reason: RegExp }>([
  {
    name: "unsaved changes",
    input: { offered: "1.2.4", saved: "unsaved" },
    reason: /typed or spoken that is not saved/,
  },
  {
    name: "a window that could not save",
    input: { offered: "1.2.4", saved: "failed" },
    reason: /could not save what was typed/,
  },
  {
    name: "a WSL server at work",
    input: { offered: "1.2.4", saved: "working", harness: { wslBackend: true } },
    reason: /such as one in WSL\. It still works on a thread/,
  },
  {
    name: "work on the app's own server, such as one in WSL only",
    input: { offered: "1.2.4", saved: "working", ownServer: true },
    reason: /such as one in WSL\. It still works on a thread/,
  },
  {
    name: "a disk that does not answer",
    input: { offered: "1.2.4", disk: { size: 10, free: "no answer" } },
    reason: /could not check that the new version fits/,
  },
  {
    name: "no room for the new AppImage beside the old one",
    input: { offered: "1.2.4", disk: { size: 3 * 1024 * 1024, free: 2 * 1024 * 1024 } },
    reason: /no room for the new version: it needs 3 MB, 2 MB are free/,
  },
  {
    name: "a release newer than the service",
    input: { offered: "1.2.5" },
    reason: /^A newer release, 1\.2\.5, is out\. Update the server there first/,
  },
  {
    name: "a feed that does not have the service's release yet",
    input: { offered: "1.2.4", serviceVersion: "1.2.5" },
    reason: /only finds 1\.2\.4 so far, not 1\.2\.5/,
  },
  { name: "no release", input: { offered: null }, reason: /no release newer than 1\.2\.3/ },
  {
    name: "an older release",
    input: { offered: "1.2.2", serviceVersion: "1.2.2" },
    reason: /1\.2\.2, which is no update of 1\.2\.3/,
  },
  {
    name: "a service that hung up",
    input: { offered: "1.2.4", hungUp: true },
    reason: /hung up/,
  },
  {
    name: "a Debian package, whose install asks for a password",
    input: { offered: "1.2.4", harness: { platform: "linux", packageType: "deb" } },
    reason: /could not start the install/,
  },
  {
    name: "company rules",
    input: {
      offered: "1.2.4",
      harness: {
        policy: {
          mode: "off",
          feedUrl: undefined,
          allowNightly: false,
          message: "Example says no.",
        },
      },
    },
    reason: /^Example says no\.$/,
  },
  {
    name: "an install that fails after it started",
    input: {
      offered: "1.2.4",
      afterInstall: (harness) => harness.emit("error", new Error("disk full")),
    },
    reason: /install/,
  },
])("refuses with a reason and without a dialog: $name", ({ input, reason }) =>
  Effect.gen(function* () {
    const { harness, sent } = yield* run(input);
    const last = sent.at(-1);
    assert.equal(last?.type, "update-refused");
    assert.match(last?.type === "update-refused" ? last.reason : "", reason);
    assert.deepEqual(harness.dialogs, []);
    if (input.afterInstall === undefined) assert.equal(harness.quitAndInstalls(), 0);
  }),
);

it.effect.each<{ name: string; input: Parameters<typeof run>[0] }>([
  {
    name: "work on a server that goes on without the app",
    input: { offered: "1.2.4", saved: "working" },
  },
  { name: "room for both AppImages", input: { offered: "1.2.4", disk: { size: 10, free: 10 } } },
])("installs with $name", ({ input }) =>
  Effect.gen(function* () {
    const { harness } = yield* run(input);
    assert.equal(harness.quitAndInstalls(), 1);
  }),
);

const failedInstall = JSON.stringify({ fromVersion: "1.2.3", targetVersion: "1.2.4" });
it.effect.each<{ name: string; input: Parameters<typeof run>[0]; refuses: string | undefined }>([
  {
    name: "updates turned off",
    input: {
      offered: "1.2.4",
      harness: {
        policy: {
          mode: "off",
          feedUrl: undefined,
          allowNightly: false,
          message: "Example says no.",
        },
      },
    },
    refuses: "Example says no.",
  },
  {
    name: "an update that did not apply",
    input: { offered: "1.2.4", harness: { installRecord: failedInstall } },
    refuses: "Update 1.2.4 did not apply there. Retry it in T3 Code there",
  },
  {
    name: "a WSL server that never starts",
    input: { offered: "1.2.4", harness: { wslBackend: true, wslRestartAttempt: 3 } },
    refuses: "A server there, such as the one in WSL, does not start",
  },
  {
    name: "a WSL server that is still starting",
    input: { offered: "1.2.4", harness: { wslBackend: true, wslRestartAttempt: 1 } },
    refuses: undefined,
  },
  {
    name: "a newer release than the one that did not apply",
    input: { offered: "1.2.5", serviceVersion: "1.2.5", harness: { installRecord: failedInstall } },
    refuses: undefined,
  },
])("says in its status whether it always refuses: $name", ({ input, refuses }) =>
  Effect.gen(function* () {
    const { sent } = yield* run(input);
    assert.deepEqual(sent[0], {
      type: "app-status",
      appVersion: "1.2.3",
      ...(refuses === undefined ? {} : { refuses }),
    });
  }),
);

it("never leaves the release track of the app", () => {
  const refused = (offered: string) =>
    DesktopServiceAppUpdate.refusedRelease({
      appVersion: "1.2.3",
      offered,
      serviceVersion: offered,
    });
  assert.isNull(refused("1.2.3-rev.1"));
  assert.match(refused("1.3.0-nightly.20261101.1") ?? "", /no update of/);
  assert.match(refused("1.3.0-preview.20261101.1") ?? "", /no update of/);
});
