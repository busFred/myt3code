// oxlint-disable effecttsgo/node-builtin-import -- electron-updater writes its download through a native Promise API.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Path from "effect/Path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { autoUpdater, DebUpdater } from "electron-updater";
import * as NodeFS from "node:fs";
import { vi } from "vite-plus/test";

// electron-updater requires Electron natively and picks its autoUpdater class from
// resources/package-type the first time the singleton is read.
const electronApp = vi.hoisted(() => {
  const NodeModule = process.getBuiltinModule("node:module");
  const NodeEvents = process.getBuiltinModule("node:events");
  const NodeHoistedFS = process.getBuiltinModule("node:fs");
  const NodeOs = process.getBuiltinModule("node:os");
  const NodePath = process.getBuiltinModule("node:path");
  const require = NodeModule.createRequire(import.meta.url);
  const electronPath = NodeModule.createRequire(require.resolve("electron-updater")).resolve(
    "electron",
  );
  const resourcesPath = NodeHoistedFS.mkdtempSync(
    NodePath.join(NodeOs.tmpdir(), "t3-deb-resources-"),
  );
  NodeHoistedFS.writeFileSync(NodePath.join(resourcesPath, "package-type"), "deb");
  Object.assign(process, { resourcesPath });
  const state = { relaunches: 0, onQuit: (): void => undefined };
  const electronModule = new NodeModule.Module(electronPath);
  electronModule.filename = electronPath;
  electronModule.loaded = true;
  electronModule.exports = {
    app: {
      getVersion: () => "1.0.0",
      getName: () => "T3 Code",
      isPackaged: true,
      relaunch: () => {
        state.relaunches += 1;
      },
      quit: () => state.onQuit(),
      once: () => undefined,
    },
    autoUpdater: new NodeEvents.EventEmitter(),
  };
  require.cache[electronPath] = electronModule;
  return state;
});

import * as ElectronUpdater from "./ElectronUpdater.ts";

describe.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
  "ElectronUpdater .deb install",
  () => {
    it.live(
      "downloads the checksummed AppImage and rolls back a cancelled switch before retry",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-deb-install-" });
          const image = path.join(dir, "Applications", "T3-Code.AppImage");
          const launcher = path.join(dir, ".local/share/applications/t3code.desktop");
          const icon = path.join(dir, "icon.png");
          yield* fs.writeFileString(icon, "icon");
          yield* Effect.acquireRelease(
            Effect.sync(() => vi.stubEnv("XDG_CACHE_HOME", dir)),
            () => Effect.sync(() => vi.unstubAllEnvs()),
          );

          assert.instanceOf(autoUpdater, DebUpdater);
          autoUpdater.logger = null;
          autoUpdater.updateConfigPath = path.join(dir, "app-update.yml");
          yield* fs.writeFileString(
            path.join(dir, "app-update.yml"),
            "updaterCacheDirName: t3-test",
          );
          const files = [
            { url: "T3-Code-1.0.1-amd64.deb", sha512: "deb" },
            { url: "T3-Code-x86_64.AppImage", sha512: "image" },
          ];
          const spawn = vi.fn(() => Promise.resolve(true));
          Object.assign(autoUpdater, {
            spawnLog: spawn,
            updateInfoAndProvider: {
              info: { version: "1.0.1", files },
              provider: {
                resolveFiles: () =>
                  files.map((info) => ({ info, url: new URL(info.url, "https://example.org/") })),
                executor: {
                  download: (url: URL, destination: string, options: { sha512: string }) => {
                    assert.equal(url.pathname, "/T3-Code-x86_64.AppImage");
                    assert.equal(options.sha512, "image");
                    return NodeFS.promises.writeFile(destination, "verified image");
                  },
                },
              },
            },
          });
          const quit = yield* Deferred.make<void>();
          electronApp.onQuit = () => Deferred.doneUnsafe(quit, Effect.void);
          const electronUpdater = yield* ElectronUpdater.ElectronUpdater;
          yield* electronUpdater.setAutoInstallOnAppQuit(false);
          yield* electronUpdater.downloadUpdate;
          const restriction = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";
          const localFs = FileSystem.FileSystem.of({
            ...fs,
            exists: (file) => (file === restriction ? Effect.succeed(true) : fs.exists(file)),
            readFileString: (file) => {
              if (file === restriction) return Effect.succeed("1");
              if (file === "/usr/share/applications/t3code.desktop")
                return Effect.succeed(
                  "[Desktop Entry]\nName=T3 Code (Beta)\nExec=/opt/t3code %U\nIcon=t3code\nStartupWMClass=com.t3tools.T3Code\nMimeType=x-scheme-handler/t3code;\n",
                );
              return fs.readFileString(file);
            },
            copyFile: (from, to) =>
              fs.copyFile(from.startsWith("/usr/share/icons/") ? icon : from, to),
          });
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
          let prompts = 0;
          // The layer captures its install services, so the mocks go in when the service is made.
          const services = yield* Effect.context<
            FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner
          >().pipe(
            Effect.provideService(FileSystem.FileSystem, localFs),
            Effect.provideService(
              ChildProcessSpawner.ChildProcessSpawner,
              ChildProcessSpawner.make((command) => {
                if (command._tag !== "StandardCommand") return Effect.die("unexpected pipeline");
                assert.equal(command.command, "/usr/bin/pkexec");
                assert.include(command.args.join(" "), "/usr/bin/dpkg -r t3code");
                assert.include(command.args.join(" "), `"${image}" flags=(unconfined)`);
                return spawner.spawn(
                  ChildProcess.make("/bin/sh", ["-c", ++prompts === 1 ? "exit 126" : "exit 0"]),
                );
              }),
            ),
          );
          const install = ElectronUpdater.make(services)
            .quitAndInstall({ isSilent: true, isForceRunAfter: true })
            .pipe(
              Effect.provideService(HostProcess.HomeDirectory, dir),
              Effect.provideService(HostProcess.Environment, {}),
            );
          yield* Effect.flip(install);
          assert.isFalse(yield* fs.exists(image));
          assert.isFalse(yield* fs.exists(launcher));
          assert.isFalse(yield* Deferred.isDone(quit));
          yield* install;
          yield* Deferred.await(quit);
          assert.equal(prompts, 2);
          assert.equal(yield* fs.readFileString(image), "verified image");
          assert.equal((yield* fs.stat(image)).mode & 0o777, 0o755);
          const entry = yield* fs.readFileString(launcher);
          assert.include(entry, `Exec="${image}" %U`);
          assert.include(entry, "StartupWMClass=com.t3tools.T3Code");
          assert.include(entry, "MimeType=x-scheme-handler/t3code;");
          assert.equal(electronApp.relaunches, 0);
          assert.include(spawn.mock.calls.flat(2), image);
        }).pipe(
          Effect.provide(ElectronUpdater.layer),
          Effect.provideService(HostProcess.Architecture, "x64"),
          Effect.provide(NodeServices.layer),
        ),
    );
  },
);
