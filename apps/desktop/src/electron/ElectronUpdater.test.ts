// oxlint-disable effecttsgo/node-builtin-import -- Intercepts the spawn electron-updater requires natively.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { AppUpdater, autoUpdater } from "electron-updater";
import type * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeModule from "node:module";
import { vi } from "vite-plus/test";

// electron-updater requires Electron natively, outside vi.mock's reach, and builds its
// autoUpdater singleton as soon as it is imported.
const nativeUpdater = vi.hoisted(() => {
  const NodeModule = process.getBuiltinModule("node:module");
  const NodeEvents = process.getBuiltinModule("node:events");
  const require = NodeModule.createRequire(import.meta.url);
  const electronPath = NodeModule.createRequire(require.resolve("electron-updater")).resolve(
    "electron",
  );
  const electronModule = new NodeModule.Module(electronPath);
  electronModule.filename = electronPath;
  electronModule.loaded = true;
  electronModule.exports = {
    app: {
      getVersion: () => "1.0.0",
      getName: () => "T3 Code",
      isPackaged: true,
      quit: () => undefined,
      once: () => undefined,
    },
    autoUpdater: new NodeEvents.EventEmitter(),
  };
  require.cache[electronPath] = electronModule;
  return electronModule.exports.autoUpdater as InstanceType<typeof NodeEvents.EventEmitter>;
});

import * as ElectronUpdater from "./ElectronUpdater.ts";

const childProcess = NodeModule.createRequire(import.meta.url)("node:child_process") as {
  spawn: (
    command: string,
    args: ReadonlyArray<string>,
    options: NodeChildProcess.SpawnOptions,
  ) => NodeChildProcess.ChildProcess;
};

describe.skipIf(HostProcess.Platform.defaultValue() !== "darwin")(
  "ElectronUpdater macOS install",
  () => {
    it.effect(
      "retries a failed macOS install without fetching the staged archive again and stages a replacement",
      () =>
        Effect.gen(function* () {
          const updater = yield* ElectronUpdater.ElectronUpdater;
          autoUpdater.logger = null;
          yield* updater.setAutoInstallOnAppQuit(false);
          const checkForUpdates = vi
            .fn(() => nativeUpdater.emit("update-downloaded"))
            .mockImplementationOnce(() =>
              nativeUpdater.emit("error", new Error("Local feed unavailable")),
            );
          const quitAndInstall = vi.fn().mockImplementationOnce(() => {
            nativeUpdater.emit("error", new Error("Installer refused to relaunch"));
          });
          Object.assign(nativeUpdater, { checkForUpdates, quitAndInstall });
          const before = nativeUpdater.listenerCount("update-downloaded");
          const failure = yield* Effect.flip(updater.prepareInstall);
          assert.equal(failure._tag, "ElectronUpdaterQuitAndInstallError");
          assert.equal(nativeUpdater.listenerCount("update-downloaded"), before);
          assert.equal(quitAndInstall.mock.calls.length, 0);
          checkForUpdates.mockClear();
          checkForUpdates.mockImplementationOnce(() => true);
          const slow = yield* updater.prepareInstall.pipe(Effect.flip, Effect.forkChild);
          yield* TestClock.adjust("45 seconds");
          assert.equal((yield* Fiber.join(slow))._tag, "ElectronUpdaterQuitAndInstallError");
          const retry = yield* updater.prepareInstall.pipe(
            Effect.forkChild({ startImmediately: true }),
          );
          assert.equal(checkForUpdates.mock.calls.length, 1);
          nativeUpdater.emit("update-downloaded");
          yield* Fiber.join(retry);
          assert.equal(nativeUpdater.listenerCount("update-downloaded"), before);
          assert.equal(quitAndInstall.mock.calls.length, 0);
          const onError = vi.fn();
          yield* updater.on("error", onError);
          const install = updater.quitAndInstall({ isSilent: true, isForceRunAfter: true });
          yield* install;
          assert.equal(onError.mock.calls.length, 1);

          yield* updater.prepareInstall;
          yield* install;
          assert.equal(checkForUpdates.mock.calls.length, 1);
          assert.equal(quitAndInstall.mock.calls.length, 2);

          autoUpdater.emit("update-downloaded", {
            version: "1.0.2",
            downloadedFile: "/cache/update.zip",
            files: [],
            path: "update.zip",
            sha512: "test",
            releaseDate: "2026-12-14T00:00:00Z",
          });
          yield* updater.prepareInstall;
          assert.equal(checkForUpdates.mock.calls.length, 2);
        }).pipe(Effect.provide(ElectronUpdater.layer.pipe(Layer.provide(NodeServices.layer)))),
    );
  },
);

describe.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
  "ElectronUpdater AppImage install",
  () => {
    it.live("relaunches the installed AppImage without the updating process's descriptors", () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-appimage-install-" });
        const appImagePath = path.join(dir, "T3-Code.AppImage");
        const stagedPath = path.join(dir, "T3-Code-1.0.1.AppImage");
        const fdReportPath = path.join(dir, "relaunched-fds.txt");
        yield* fileSystem.writeFileString(appImagePath, "old AppImage");
        yield* fileSystem.writeFileString(
          stagedPath,
          `#!/bin/sh\nls /proc/self/fd > '${fdReportPath}'\n`,
        );
        yield* fileSystem.chmod(stagedPath, 0o755);

        yield* Effect.acquireRelease(
          Effect.sync(() => vi.stubEnv("APPIMAGE", appImagePath)),
          () => Effect.sync(() => vi.unstubAllEnvs()),
        );

        autoUpdater.logger = null;
        Object.assign(autoUpdater, {
          downloadedUpdateHelper: {
            file: stagedPath,
            downloadedFileInfo: { isAdminRightsRequired: false },
          },
        });

        // Electron's main process holds the AppImage runtime's keepalive pipe and some
        // Chromium files without O_CLOEXEC. Node cannot hold such a descriptor, so the
        // relaunch runs with fd 7 opened that way to stand in for them.
        const relaunched = yield* Deferred.make<void>();
        const realSpawn = childProcess.spawn;
        yield* Effect.acquireRelease(
          Effect.sync(() => {
            childProcess.spawn = (command, args, options) => {
              const child = realSpawn(
                "bash",
                ["-c", 'exec 7</dev/null; exec "$@"', "leaky-parent", command, ...args],
                options,
              );
              child.once("exit", () => Deferred.doneUnsafe(relaunched, Effect.void));
              return child;
            };
            NodeModule.syncBuiltinESMExports();
          }),
          () =>
            Effect.sync(() => {
              childProcess.spawn = realSpawn;
              NodeModule.syncBuiltinESMExports();
            }),
        );

        const electronUpdater = yield* ElectronUpdater.ElectronUpdater;
        yield* electronUpdater.quitAndInstall({ isSilent: true, isForceRunAfter: true });
        yield* Deferred.await(relaunched);

        const descriptors = (yield* fileSystem.readFileString(fdReportPath)).trim().split("\n");
        assert.notInclude(
          descriptors,
          "7",
          `relaunched AppImage inherited the updating process's fd 7 (open fds: ${descriptors.join(" ")})`,
        );
      }).pipe(Effect.provide(ElectronUpdater.layer.pipe(Layer.provideMerge(NodeServices.layer)))),
    );
  },
);

// electron-updater's own check, provider and feed-file choice, configured as DesktopUpdates
// configures the stable track, reading a fake GitHub release feed.
const checkStableFeed = async (current: string, latestTag: string) => {
  const userDataPath = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-updater-order-"));
  const requested: Array<string> = [];
  const feed: Record<string, string> = {
    "/owner/repo/releases.atom": `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><entry><id>1</id><title>${latestTag}</title><link href="https://github.com/owner/repo/releases/tag/${latestTag}"/><content>notes</content></entry></feed>`,
    "/owner/repo/releases/latest": JSON.stringify({ tag_name: latestTag }),
  };
  // electron-updater picks the Linux feed file by architecture; pin it to x64.
  vi.stubEnv("TEST_UPDATER_ARCH", "x64");
  const feedFile = "latest-linux.yml";
  feed[`/owner/repo/releases/download/${latestTag}/${feedFile}`] =
    `version: ${latestTag.slice(1)}\npath: T3-Code.AppImage\nsha512: abc\nreleaseDate: '2026-12-01T00:00:00.000Z'\n`;
  const app = {
    version: current,
    name: "T3 Code",
    isPackaged: true,
    appUpdateConfigPath: NodePath.join(userDataPath, "app-update.yml"),
    userDataPath,
    baseCachePath: userDataPath,
    whenReady: () => Promise.resolve(),
    onQuit: () => undefined,
    quit: () => undefined,
    relaunch: () => undefined,
  };
  const updater = new (AppUpdater as unknown as new (options: null, app: unknown) => AppUpdater)(
    null,
    app,
  );
  Object.assign(updater, {
    _testOnlyOptions: { platform: "linux" },
    httpExecutor: {
      request: async (options: { readonly path: string }) => {
        const path = options.path.split("?")[0] ?? "";
        requested.push(path);
        const body = feed[path];
        if (body === undefined) throw new Error(`unexpected request ${path}`);
        return body;
      },
    },
  });
  updater.logger = null;
  updater.setFeedURL({ provider: "github", owner: "owner", repo: "repo" });
  updater.channel = "latest";
  updater.allowPrerelease = false;
  updater.allowDowngrade = false;
  updater.autoDownload = false;
  ElectronUpdater.useT3VersionOrder(updater);
  try {
    const result = await updater.checkForUpdates();
    return {
      available: result?.isUpdateAvailable,
      version: result?.updateInfo.version,
      feedFile: requested
        .find((path) => path.endsWith(".yml"))
        ?.split("/")
        .at(-1),
    };
  } finally {
    vi.unstubAllEnvs();
    NodeFS.rmSync(userDataPath, { recursive: true, force: true });
  }
};

describe("desktop updater version order", () => {
  it("offers a fork revision to the release it follows", async () => {
    const check = await checkStableFeed("0.1.14", "v0.1.14-rev.1");
    assert.deepStrictEqual([check.available, check.version], [true, "0.1.14-rev.1"]);
    assert.strictEqual(check.feedFile, "latest-linux.yml");
  });

  it("never offers the plain release to a revision built on it", async () => {
    const check = await checkStableFeed("0.1.14-rev.1", "v0.1.14");
    assert.strictEqual(check.available, false);
  });

  it("moves a revision build to the next release through the stable feed file", async () => {
    const check = await checkStableFeed("0.1.14-rev.2", "v0.1.15");
    assert.deepStrictEqual([check.available, check.version], [true, "0.1.15"]);
    assert.strictEqual(check.feedFile, "latest-linux.yml");
  });

  it("offers a later revision to an earlier one", async () => {
    const check = await checkStableFeed("0.1.14-rev.2", "v0.1.14-rev.10");
    assert.strictEqual(check.available, true);
  });

  it.effect("keeps electron-updater's same-version, rollout and downgrade rules", () =>
    Effect.gen(function* () {
      const updater = new (AppUpdater as unknown as new (
        options: null,
        app: unknown,
      ) => AppUpdater)(null, { version: "0.1.14-rev.1" });
      ElectronUpdater.useT3VersionOrder(updater);
      const isUpdateAvailable = (version: string) =>
        (
          updater as unknown as { isUpdateAvailable: (info: object) => Promise<boolean> }
        ).isUpdateAvailable({ version, files: [], path: "", sha512: "", releaseDate: "" });
      const decide = (version: string) => Effect.promise(() => isUpdateAvailable(version));

      assert.strictEqual(yield* decide("0.1.14-rev.1"), false);
      // The flag is module-wide, so it is cleared even when the assertion fails.
      yield* Effect.gen(function* () {
        const service = yield* ElectronUpdater.ElectronUpdater;
        yield* service.setAcceptSameVersion(true).pipe(
          Effect.andThen(decide("0.1.14-rev.1")),
          Effect.tap((accepted) => Effect.sync(() => assert.strictEqual(accepted, true))),
          Effect.ensuring(service.setAcceptSameVersion(false)),
        );
      }).pipe(Effect.provide(ElectronUpdater.layer.pipe(Layer.provideMerge(NodeServices.layer))));

      assert.strictEqual(yield* decide("0.1.14"), false);
      updater.allowDowngrade = true;
      assert.strictEqual(yield* decide("0.1.14"), true);
      updater.allowDowngrade = false;

      updater.isUserWithinRollout = () => false;
      assert.strictEqual(yield* decide("0.1.15"), false);
      updater.isUserWithinRollout = () => true;
      updater.isUpdateSupported = () => false;
      assert.strictEqual(yield* decide("0.1.15"), false);
      updater.isUpdateSupported = () => true;
      assert.strictEqual(yield* decide("0.1.15"), true);

      const invalid = yield* Effect.promise(() =>
        isUpdateAvailable("not-a-version").catch((error: { code?: string }) => error.code),
      );
      assert.strictEqual(invalid, "ERR_UPDATER_INVALID_VERSION");
    }),
  );
});
