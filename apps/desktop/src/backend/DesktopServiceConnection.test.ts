import * as NodeSqlite from "node:sqlite";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { SERVICE_RESTART_PENDING_FILE } from "@t3tools/shared/bootServiceUnitPath";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as HostProcess from "@t3tools/shared/HostProcess";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import * as DesktopWindow from "../window/DesktopWindow.ts";
import * as DesktopWslEnvironment from "../wsl/DesktopWslEnvironment.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import { prepareLocalBackend } from "./DesktopServiceConnection.ts";

it.layer(NodeServices.layer)("desktop service connection", (it) => {
  it.effect("starts its own server without the bundled CLI when no service can exist", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-desktop-no-service-" });
      const stateDir = path.join(baseDir, "userdata");
      yield* fs.makeDirectory(stateDir);
      const result = yield* prepareLocalBackend().pipe(
        Effect.provide(
          Layer.mergeAll(
            DesktopState.layer,
            DesktopAppSettings.layerTest(DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS),
            Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
              path,
              baseDir,
              stateDir,
              serverRoot: "/bundled",
              appVersion: "1.2.3",
              platform: "linux",
              homeDirectory: baseDir,
            } as DesktopEnvironment.DesktopEnvironment["Service"]),
            Layer.succeed(
              ChildProcessSpawner.ChildProcessSpawner,
              ChildProcessSpawner.make(() => Effect.die("the bundled CLI must not run")),
            ),
            Layer.mock(DesktopWslEnvironment.DesktopWslEnvironment, {}),
            Layer.mock(ElectronDialog.ElectronDialog, {}),
            Layer.mock(ElectronWindow.ElectronWindow, {}),
            Layer.mock(DesktopWindow.DesktopWindow, {}),
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make(() => Effect.die("no request expected")),
            ),
          ),
        ),
        Effect.provideService(HostProcess.Environment, {}),
      );
      assert.equal(result, "own");
    }),
  );

  it.effect.each([
    { choice: undefined, stopped: false, stopFails: false },
    { choice: "app-only", stopped: false, stopFails: false },
    { choice: "app-and-service", stopped: true, stopFails: false },
    { choice: "app-and-service", stopped: true, stopFails: true },
  ] as const)("quit choice $choice, stop failure=$stopFails", (input) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-desktop-service-" });
      const stateDir = path.join(baseDir, "userdata");
      yield* fs.makeDirectory(stateDir);
      const runtime = {
        pid: process.pid,
        port: 3773,
        origin: "http://127.0.0.1:3773",
        serviceManaged: true,
        serverVersion: "1.2.3",
      };
      yield* fs.writeFileString(
        path.join(stateDir, "server-runtime.json"),
        JSON.stringify(runtime),
      );
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const db = new NodeSqlite.DatabaseSync(path.join(stateDir, "server-owner.sqlite"));
          db.exec("BEGIN EXCLUSIVE");
          return db;
        }),
        (db) => Effect.sync(() => db.close()),
      );
      const calls: ReadonlyArray<string>[] = [];
      const errors: string[] = [];
      let exchanges = 0;
      const spawner = ChildProcessSpawner.make((command) => {
        if (command._tag !== "StandardCommand")
          return Effect.die("expected direct bundled CLI invocation");
        const args = command.args.map((arg) => {
          if (typeof arg !== "string") throw new Error("unexpected redacted CLI argument");
          return arg;
        });
        calls.push(args);
        assert.equal(command.command, process.execPath);
        assert.equal(args[0], "/bundled/apps/server/dist/bin.mjs");
        assert.deepEqual(args.slice(-2), ["--base-dir", baseDir]);
        assert.equal(command.options.env?.ELECTRON_RUN_AS_NODE, "1");
        const stdout = args.includes("status")
          ? JSON.stringify({
              installed: true,
              running: true,
              current: true,
              installedBaseDir: baseDir,
              problems: [],
            })
          : args.includes("pair")
            ? JSON.stringify({
                credential: `PAIR${calls.length}`,
                expiresAt: "2026-11-17T00:00:00Z",
                httpBaseUrl: runtime.origin,
              })
            : "Stopped.";
        return Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(456),
            exitCode: Effect.succeed(
              ChildProcessSpawner.ExitCode(input.stopFails && args.includes("stop") ? 1 : 0),
            ),
            exitStatus: Effect.succeed({
              _tag: "Exited",
              code: ChildProcessSpawner.ExitCode(input.stopFails && args.includes("stop") ? 1 : 0),
            }),
            isRunning: Effect.succeed(false),
            kill: () => Effect.die("must never signal the attached server"),
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: Stream.make(new TextEncoder().encode(stdout)),
            stderr: Stream.empty,
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          }),
        );
      });
      const layer = Layer.mergeAll(
        DesktopState.layer,
        DesktopAppSettings.layerTest({
          ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
          serviceConnectionRemembered: true,
        }),
        Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
          path,
          baseDir,
          stateDir,
          serverRoot: "/bundled",
          appVersion: "1.2.3",
        } as DesktopEnvironment.DesktopEnvironment["Service"]),
        Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
        Layer.mock(DesktopWslEnvironment.DesktopWslEnvironment, {}),
        Layer.mock(ElectronDialog.ElectronDialog, {
          showErrorBox: (title) =>
            Effect.sync(() => {
              errors.push(title);
            }),
        }),
        Layer.mock(ElectronWindow.ElectronWindow, { currentMainOrFirst: Effect.succeedNone }),
        Layer.mock(DesktopWindow.DesktopWindow, { activate: Effect.void }),
        Layer.succeed(
          HttpClient.HttpClient,
          HttpClient.make((request) => {
            exchanges++;
            if (exchanges === 1)
              return Effect.succeed(
                HttpClientResponse.fromWeb(
                  request,
                  new Response(
                    JSON.stringify({
                      _tag: "EnvironmentAuthInvalidError",
                      code: "auth_invalid",
                      reason: "missing_credential",
                      traceId: "test",
                    }),
                    { status: 401, headers: { "content-type": "application/json" } },
                  ),
                ),
              );

            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(
                  JSON.stringify({
                    access_token: `bearer-${exchanges}`,
                    issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
                    token_type: "Bearer",
                    expires_in: 3600,
                    scope: "orchestration:read",
                  }),
                  { headers: { "content-type": "application/json" } },
                ),
              ),
            );
          }),
        ),
      );
      yield* Effect.gen(function* () {
        assert.equal(yield* prepareLocalBackend(), "attach");
        const state = yield* DesktopState.DesktopState;
        const attachment = Option.getOrThrow(yield* Ref.get(state.localBackendAttachment));
        assert.equal(yield* attachment.getBearerToken, "bearer-2");
        assert.equal(yield* attachment.getBearerToken, "bearer-2");
        assert.equal(calls.filter((args) => args.includes("pair")).length, 2);
        if (input.choice !== undefined) {
          yield* Ref.set(state.pendingQuitChoice, Option.some(input.choice));
        }
        assert.isTrue(yield* attachment.confirmQuit(() => true));
        assert.equal(
          calls.some((args) => args.includes("stop")),
          input.stopped,
        );
        assert.equal(errors.length, input.stopFails ? 1 : 0);
      }).pipe(Effect.provide(layer));
    }),
  );
});

it.layer(NodeServices.layer)("service version on attach", (it) => {
  it.effect.each([
    { version: "1.2.3", responses: [0], exits: [0], updates: 1, expectedVersion: "1.2.4" },
    { version: "1.2.3", responses: [1], exits: [], updates: 0, expectedVersion: "1.2.3" },
    { version: "1.2.3", responses: [0, 0], exits: [1, 0], updates: 2, expectedVersion: "1.2.4" },
    { version: "1.2.3", responses: [0, 1], exits: [1], updates: 1, expectedVersion: "1.2.3" },
    { version: "1.2.4", responses: [], exits: [], updates: 0, expectedVersion: "1.2.4" },
    // An update is already restarting the service: wait for it, and ask only if it never comes.
    {
      version: "1.2.3",
      responses: [],
      exits: [],
      updates: 0,
      expectedVersion: "1.2.4",
      pending: "switches",
    },
    {
      version: "1.2.3",
      responses: [1],
      exits: [],
      updates: 0,
      expectedVersion: "1.2.3",
      pending: "never comes",
    },
    {
      version: "1.2.3",
      responses: [1],
      exits: [],
      updates: 0,
      expectedVersion: "1.2.3",
      pending: "old",
    },
    { version: "1.2.5", responses: [], exits: [], updates: 0, expectedVersion: "1.2.5" },
    {
      version: "1.2.3",
      responses: [1, 1],
      exits: [],
      updates: 0,
      expectedVersion: "1.2.3",
      pairFails: true,
      result: "quit",
    },
    {
      version: "1.2.3",
      responses: [1, 0],
      exits: [0],
      updates: 1,
      expectedVersion: "1.2.4",
      pairFails: true,
    },
  ])("v$version, responses=$responses, pairFails=$pairFails, pending=$pending", (input) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-desktop-service-update-" });
      const stateDir = path.join(baseDir, "userdata");
      yield* fs.makeDirectory(stateDir);
      const runtimePath = path.join(stateDir, "server-runtime.json");
      const owner = {
        pid: process.pid,
        port: 3773,
        serviceManaged: true,
        serverVersion: input.version,
      };
      yield* fs.writeFileString(runtimePath, JSON.stringify(owner));
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const db = new NodeSqlite.DatabaseSync(path.join(stateDir, "server-owner.sqlite"));
          db.exec("BEGIN EXCLUSIVE");
          return db;
        }),
        (db) => Effect.sync(() => db.close()),
      );
      const pendingPath = path.join(baseDir, "runtime", SERVICE_RESTART_PENDING_FILE);
      if (input.pending !== undefined) {
        yield* TestClock.setTime(Duration.toMillis(Duration.days(1)));
        yield* fs.makeDirectory(path.dirname(pendingPath));
        yield* fs.writeFileString(pendingPath, "1.2.4\n");
        const writtenAt =
          Duration.toSeconds(Duration.days(1)) - (input.pending === "old" ? 600 : 5);
        yield* fs.utimes(pendingPath, writtenAt, writtenAt);
      }
      const waits = input.pending === "switches" || input.pending === "never comes";
      const waiting = yield* Deferred.make<void>();
      let updates = 0;
      let dialogs = 0;
      let splashes = 0;
      const spawner = ChildProcessSpawner.make((command) => {
        if (command._tag !== "StandardCommand") return Effect.die("expected bundled CLI");
        const updating = command.args.includes("update");
        const pairing = command.args.includes("pair");
        const code = updating
          ? (input.exits[updates++] ?? 1)
          : pairing && input.pairFails === true
            ? 1
            : 0;
        if (updating) assert.deepEqual(command.args.slice(1, 4), ["update", "1.2.4", "--yes"]);
        const exitCode = (
          updating && code === 0
            ? fs.writeFileString(
                runtimePath,
                JSON.stringify({ ...owner, serverVersion: "1.2.4", port: 4773 }),
              )
            : Effect.void
        ).pipe(Effect.orDie, Effect.as(ChildProcessSpawner.ExitCode(code)));
        return Effect.succeed(
          ChildProcessSpawner.makeHandle({
            pid: ChildProcessSpawner.ProcessId(456),
            exitCode,
            exitStatus: Effect.map(exitCode, (code) => ({ _tag: "Exited" as const, code })),
            isRunning: Effect.succeed(false),
            kill: () => Effect.die("must not signal the service"),
            unref: Effect.succeed(Effect.void),
            stdin: Sink.drain,
            stdout: Stream.make(
              new TextEncoder().encode(
                JSON.stringify(
                  pairing
                    ? {
                        credential: "PAIR",
                        expiresAt: "2026-11-17T00:00:00Z",
                        httpBaseUrl: "http://127.0.0.1:3773",
                      }
                    : { installed: true, running: true, current: true, problems: [] },
                ),
              ),
            ),
            stderr: Stream.make(new TextEncoder().encode("fixture download failed")),
            all: Stream.empty,
            getInputFd: () => Sink.drain,
            getOutputFd: () => Stream.empty,
          }),
        );
      });
      yield* Effect.gen(function* () {
        const preparing = yield* Effect.forkChild(prepareLocalBackend());
        if (waits) {
          yield* Deferred.await(waiting);
          assert.equal(dialogs, 0);
          if (input.pending === "switches") {
            yield* fs.writeFileString(
              runtimePath,
              JSON.stringify({ ...owner, serverVersion: "1.2.4" }),
            );
          }
          yield* TestClock.adjust(Duration.minutes(2));
        }
        const result = yield* Fiber.join(preparing);
        assert.equal(result, input.result ?? "attach");
        const state = yield* DesktopState.DesktopState;
        const attachment = yield* Ref.get(state.localBackendAttachment);
        if (result === "attach") {
          assert.equal(Option.getOrThrow(attachment).owner.serverVersion, input.expectedVersion);
          assert.equal(
            Option.getOrThrow(attachment).owner.port,
            input.exits.at(-1) === 0 ? 4773 : 3773,
          );
        } else assert.isTrue(Option.isNone(attachment));
        assert.equal(updates, input.updates);
        assert.equal(dialogs, input.responses.length);
        assert.equal(splashes, input.updates > 0 || waits ? 1 : 0);
        assert.equal(
          (yield* (yield* DesktopAppSettings.DesktopAppSettings).get).closeWindowBehavior,
          "ask",
        );
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            DesktopState.layer,
            DesktopAppSettings.layerTest({
              ...DesktopAppSettings.DEFAULT_DESKTOP_SETTINGS,
              serviceConnectionRemembered: true,
            }),
            Layer.succeed(DesktopEnvironment.DesktopEnvironment, {
              path,
              baseDir,
              stateDir,
              serverRoot: "/bundled",
              appVersion: "1.2.4",
            } as DesktopEnvironment.DesktopEnvironment["Service"]),
            Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Layer.mock(DesktopWslEnvironment.DesktopWslEnvironment, {}),
            Layer.mock(ElectronDialog.ElectronDialog, {
              showMessageBox: (options) =>
                Effect.sync(() => {
                  if (options.title === "Couldn't update the background service")
                    assert.include(options.detail, "fixture download failed");
                  else if (dialogs === 0)
                    assert.include(options.message, "older than this app (v1.2.4)");
                  else assert.include(options.message, "can't sign in to the background service");
                  return { response: input.responses[dialogs++] ?? 99, checkboxChecked: false };
                }),
            }),
            Layer.mock(ElectronWindow.ElectronWindow, { currentMainOrFirst: Effect.succeedNone }),
            Layer.mock(DesktopWindow.DesktopWindow, {
              showUpdatingServiceSplash: Effect.sync(() => {
                splashes++;
              }).pipe(Effect.andThen(Deferred.succeed(waiting, undefined)), Effect.asVoid),
            }),
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make((request) =>
                Effect.succeed(
                  HttpClientResponse.fromWeb(
                    request,
                    new Response(
                      JSON.stringify({
                        access_token: "bearer",
                        issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
                        token_type: "Bearer",
                        expires_in: 3600,
                        scope: "orchestration:read",
                      }),
                      { headers: { "content-type": "application/json" } },
                    ),
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    }),
  );
});
