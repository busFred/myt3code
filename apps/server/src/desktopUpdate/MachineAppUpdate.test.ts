import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { DesktopAppUpdateFailedError } from "@t3tools/contracts/desktopAppUpdate";
import type { ManagedPolicyDocument } from "@t3tools/contracts/managedPolicy";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSelfUpdate from "../cloud/selfUpdate.ts";
import * as ServiceLauncherClient from "../cloud/serviceLauncherClient.ts";
import { SERVICE_LAUNCHER_PROTOCOL } from "../cloud/serviceProtocol.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as DesktopTelemetryReceiver from "../resourceTelemetry/DesktopTelemetryReceiver.ts";
import { encodeAsar } from "../testUtils/asar.ts";
import * as DesktopAppControl from "./DesktopAppControl.ts";
import * as DesktopAppUpdate from "./DesktopAppUpdate.ts";
import * as MachineAppUpdate from "./MachineAppUpdate.ts";

const OLD = "1.1.0";
const NEW = "1.2.0";
const OLD_BUILD = "aaaaaaaaaaaa";
const NEW_BUILD = "bbbbbbbbbbbb";

type Presence = DesktopAppControl.DesktopAppPresence;
const closed: Presence = { _tag: "closed" };
const silent: Presence = { _tag: "silent" };
const open = (version: string): Presence => ({ _tag: "open", version });

interface Options {
  readonly app?: "appimage" | "deb" | "nsis" | "none";
  readonly version?: string;
  readonly presence?: Presence;
  /** What Windows says about the app's process; "unknown" when neither tool answers. */
  readonly process?: "running" | "none" | "unknown";
  readonly checksum?: "right" | "wrong" | "missing";
  /** Runs while the installer downloads. */
  readonly onDownload?: (
    presence: Ref.Ref<Presence>,
    image: { readonly fs: FileSystem.FileSystem; readonly path: string },
  ) => Effect.Effect<void>;
  readonly onAsked?: (presence: Ref.Ref<Presence>) => Effect.Effect<void>;
  readonly refusal?: string;
  readonly installs?: string;
  readonly policy?: ManagedPolicyDocument;
}

const manifest = (version: string, build: string) =>
  JSON.stringify({ version, t3codeCommitHash: build });

const makeHarness = Effect.fn("test.make_machine_app_harness")(function* (options: Options = {}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-machine-app-test-" });
  const app = options.app ?? "appimage";
  const version = options.version ?? OLD;
  const presence = yield* Ref.make(options.presence ?? closed);
  const asked = yield* Ref.make(0);
  const commands: string[] = [];
  const urls: string[] = [];
  const installer = new TextEncoder().encode(manifest(options.installs ?? NEW, NEW_BUILD));

  const appImage = path.join(baseDir, "Applications", "T3-Code.AppImage");
  const localAppData = path.join(baseDir, "local");
  const nsisDir = path.join(localAppData, "Programs", "t3code");
  const asar = path.join(nsisDir, "resources", "app.asar");
  if (app === "appimage") {
    yield* fs.makeDirectory(path.dirname(appImage), { recursive: true });
    yield* fs.writeFileString(appImage, manifest(version, OLD_BUILD));
  }
  if (app === "nsis") {
    yield* fs.makeDirectory(path.dirname(asar), { recursive: true });
    yield* fs.writeFile(asar, encodeAsar({ "package.json": manifest(version, OLD_BUILD) }));
    yield* fs.writeFileString(path.join(nsisDir, "T3 Code (Beta).exe"), "");
  }

  const result = (stdout: string, code = 0) => ({
    stdout,
    stderr: "",
    code: ChildProcessSpawner.ExitCode(code),
    timedOut: false,
    stdoutTruncated: false,
    stderrTruncated: false,
    stdoutInvalidUtf8: false,
    stderrInvalidUtf8: false,
  });
  const runner = ProcessRunner.ProcessRunner.of({
    run: ({ command, args, env }) =>
      Effect.gen(function* () {
        commands.push([path.basename(command), ...args.filter((arg) => arg.length < 20)].join(" "));
        if (command === appImage) {
          const text = yield* fs.readFileString(appImage);
          if (args[0] === "--version") return result(JSON.parse(text).version);
          // Without this the image would open its window.
          expect(env?.ELECTRON_RUN_AS_NODE).toBe("1");
          return result(text);
        }
        if (command === "dpkg-query") {
          return app === "deb"
            ? result("/opt/T3 Code/resources/app.asar\n")
            : result("not installed", 1);
        }
        if (command === "powershell.exe" || command === "tasklist") {
          return options.process === "unknown"
            ? result("", 1)
            : result(options.process === "running" ? "running" : "");
        }
        if (command.endsWith(".exe")) {
          const text = yield* fs.readFileString(command);
          yield* fs.writeFile(asar, encodeAsar({ "package.json": text }));
          return result("");
        }
        return result("", 1);
      }).pipe(Effect.orDie),
  });
  const httpClient = HttpClient.make((request) =>
    Effect.gen(function* () {
      urls.push(request.url);
      const answer = (body: string | Uint8Array<ArrayBuffer>, status = 200) =>
        HttpClientResponse.fromWeb(request, new Response(body, { status }));
      if (request.url.endsWith("/BUILD")) return answer(NEW_BUILD);
      if (request.url.endsWith("/SHA256SUMS")) {
        const digest = yield* Effect.promise(() => crypto.subtle.digest("SHA-256", installer));
        const sum =
          options.checksum === "wrong" ? "0".repeat(64) : Hex.encode(new Uint8Array(digest));
        return answer(
          options.checksum === "missing"
            ? `${sum}  something-else\n`
            : `${sum}  T3-Code-x86_64.AppImage\n${sum}  T3-Code-${NEW}-x64.exe\n`,
        );
      }
      if (options.onDownload) yield* options.onDownload(presence, { fs, path: appImage });
      return answer(installer);
    }),
  );
  const config = yield* ServerConfig.ServerConfig.pipe(
    Effect.provide(ServerConfig.layerTest(process.cwd(), baseDir)),
  );
  const layerHost = Layer.mergeAll(
    Layer.succeed(HostProcess.Platform, app === "nsis" ? "win32" : "linux"),
    Layer.succeed(HostProcess.Architecture, "x64"),
    Layer.succeed(HostProcess.HomeDirectory, baseDir),
    Layer.succeed(HostProcess.Environment, { LOCALAPPDATA: localAppData }),
    Layer.succeed(ProcessRunner.ProcessRunner, runner),
    Layer.succeed(HttpClient.HttpClient, httpClient),
    Layer.succeed(
      ServiceLauncherClient.ServiceLauncherClient,
      ServiceLauncherClient.ServiceLauncherClient.of({
        managed: true,
        protocol: SERVICE_LAUNCHER_PROTOCOL,
        requestUpdate: () => Effect.die("unexpected server update"),
        prepareTrial: () => Effect.undefined,
      }),
    ),
    ServerConfig.layer({ ...config, mode: "web" }),
    ManagedPolicy.layerTest(options.policy),
  );
  const selfUpdate = yield* ServerSelfUpdate.make().pipe(
    Effect.provide(
      Layer.provideMerge(
        DesktopAppUpdate.layer.pipe(
          Layer.provide(Layer.mergeAll(DesktopTelemetryReceiver.layerTest({}), NodeCrypto.layer)),
        ),
        ServerSecretStore.layer.pipe(
          Layer.provide(NodeCrypto.layer),
          Layer.provideMerge(layerHost),
        ),
      ),
    ),
  );
  const machineApp = yield* MachineAppUpdate.make(NEW).pipe(
    Effect.provideService(ServerSelfUpdate.ServerSelfUpdate, selfUpdate),
    Effect.provideService(DesktopAppControl.DesktopAppControl, {
      presence: Ref.get(presence),
      requestUpdate: (onRestarting) =>
        Effect.gen(function* () {
          yield* Ref.update(asked, (count) => count + 1);
          if (options.refusal !== undefined) {
            return yield* new DesktopAppUpdateFailedError({ reason: options.refusal });
          }
          yield* onRestarting;
          if (options.onAsked) yield* options.onAsked(presence);
        }),
    }),
    Effect.provide(layerHost),
  );
  const installed = app === "nsis" ? fs.readFile(asar) : fs.readFile(appImage);
  return { machineApp, selfUpdate, asked, commands, urls, installed, fs, appImage };
});

const update = (harness: { readonly machineApp: MachineAppUpdate.MachineAppUpdate["Service"] }) =>
  harness.machineApp.update.pipe(
    Stream.runCollect,
    Effect.map((events) => Array.from(events)),
  );
const failure = (harness: Parameters<typeof update>[0]) =>
  update(harness).pipe(
    Effect.flip,
    Effect.map((error) => error.reason),
  );

it.layer(NodeServices.layer)("machine app update", (it) => {
  it.effect.each<{ name: string; options: Options; report: unknown }>([
    { name: "no app", options: { app: "none" }, report: null },
    {
      name: "a closed AppImage",
      options: {},
      report: { version: OLD, open: false },
    },
    {
      name: "an open app's own version, not the one on disk",
      options: { version: NEW, presence: open(OLD) },
      report: { version: OLD, open: true },
    },
    {
      name: "an AppImage too old to be asked",
      options: { presence: silent },
      report: { version: OLD, open: true },
    },
    {
      name: "an open app that refuses every time",
      options: { presence: { _tag: "open", version: OLD, refuses: "Updates are off." } },
      report: { version: OLD, open: true, byHand: "can't update itself: Updates are off" },
    },
    {
      name: "a Debian package",
      options: { app: "deb" },
      report: {
        version: null,
        open: false,
        byHand: "needs your password there one last time. Run t3 update in a terminal there",
      },
    },
    {
      name: "a closed Windows app",
      options: { app: "nsis", process: "none" },
      report: { version: OLD, open: false },
    },
    {
      name: "a Windows app too old to be asked",
      options: { app: "nsis", presence: silent },
      report: {
        version: OLD,
        open: true,
        byHand: "is open there. Restart it there to update it",
      },
    },
    {
      name: "a Windows app that runs without answering",
      options: { app: "nsis", process: "running" },
      report: {
        version: OLD,
        open: false,
        byHand: "is open there. Restart it there to update it",
      },
    },
    {
      name: "a Windows app nobody can tell is closed",
      options: { app: "nsis", process: "unknown" },
      report: { version: OLD, open: false, byHand: "may be open there. Update it there" },
    },
    {
      name: "another update track",
      options: { version: "1.1.0-nightly.20261101.1" },
      report: {
        version: "1.1.0-nightly.20261101.1",
        open: false,
        byHand: "follows another update track. Change it there",
      },
    },
  ])("reports $name", ({ options, report }) =>
    Effect.gen(function* () {
      const { machineApp } = yield* makeHarness(options);
      expect(yield* machineApp.report).toEqual(report);
    }),
  );

  it.effect.each<{ name: string; options: Options }>([
    { name: "AppImage", options: {} },
    { name: "Windows app", options: { app: "nsis", process: "none" } },
  ])("installs over a closed $name and leaves it closed", ({ options }) =>
    Effect.gen(function* () {
      const harness = yield* makeHarness(options);
      expect(yield* update(harness)).toEqual([
        { type: "progress", stage: "updating" },
        { type: "complete", version: NEW },
      ]);
      expect(yield* harness.machineApp.report).toEqual({ version: NEW, open: false });
      expect(harness.urls.every((url) => url.includes(NEW))).toBe(true);
      // Nothing starts the app: no --force-run, and the image only ran as plain Node.
      expect(harness.commands.filter((command) => command.includes("force-run"))).toEqual([]);
      expect(yield* Ref.get(harness.asked)).toBe(0);
    }),
  );

  it.effect.each<{ name: string; options: Options; reason: RegExp }>([
    {
      name: "a wrong checksum",
      options: { checksum: "wrong" },
      reason: /did not match the release's checksum/,
    },
    { name: "a missing checksum", options: { checksum: "missing" }, reason: /lists no checksum/ },
    {
      name: "a Debian package",
      options: { app: "deb" },
      reason: /needs your password/,
    },
    {
      name: "a Windows app opened during the download",
      options: {
        app: "nsis",
        process: "none",
        onDownload: (presence) => Ref.set(presence, silent),
      },
      reason: /is open there/,
    },
    {
      name: "company rules",
      options: {
        policy: {
          schemaVersion: 1,
          organization: "Example",
          limits: { updates: { mode: "off" } },
        },
      },
      reason: /Example/,
    },
  ])("changes nothing with $name", ({ options, reason }) =>
    Effect.gen(function* () {
      const harness = yield* makeHarness(options);
      const before = options.app === "deb" ? undefined : yield* harness.installed;
      expect(yield* failure(harness)).toMatch(reason);
      if (before !== undefined) expect(yield* harness.installed).toEqual(before);
      expect(harness.commands.some((command) => /sudo|pkexec|kill/.test(command))).toBe(false);
    }),
  );

  it.effect("fails when what it installed reads back as another version", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ app: "nsis", process: "none", installs: OLD });
      expect(yield* failure(harness)).toBe("The app still reports 1.1.0 after the install.");
    }),
  );

  it.effect("names the restart left to do when an older app runs from the changed image", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({ presence: silent });
      expect((yield* update(harness)).at(-1)).toEqual({
        type: "complete",
        version: NEW,
        note: "quit and reopen T3 Code there",
      });
    }),
  );

  it.effect("an app opened during the download is asked, not replaced", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        onDownload: (presence) => Ref.set(presence, open(OLD)),
        onAsked: (presence) => Ref.set(presence, open(NEW)),
      });
      const before = yield* harness.installed;
      expect((yield* update(harness)).at(-1)).toEqual({ type: "complete", version: NEW });
      expect(yield* Ref.get(harness.asked)).toBe(1);
      expect(yield* harness.installed).toEqual(before);
    }),
  );

  it.effect("an app that moved on during the download is left as it is", () =>
    Effect.gen(function* () {
      const updatedThere = yield* makeHarness({
        onDownload: (presence) => Ref.set(presence, open(NEW)),
        refusal: "asked though it is done",
      });
      expect((yield* update(updatedThere)).at(-1)).toEqual({ type: "complete", version: NEW });
      expect(yield* Ref.get(updatedThere.asked)).toBe(0);

      const newer = manifest("1.3.0", "cccccccccccc");
      const ahead = yield* makeHarness({
        onDownload: (_, image) => image.fs.writeFileString(image.path, newer).pipe(Effect.orDie),
      });
      expect((yield* update(ahead)).at(-1)).toEqual({ type: "complete", version: "1.3.0" });
      expect(yield* ahead.fs.readFileString(ahead.appImage)).toBe(newer);

      const removed = yield* makeHarness({
        onDownload: (_, image) => image.fs.remove(image.path).pipe(Effect.orDie),
      });
      expect(yield* failure(removed)).toBe("The desktop app there was removed meanwhile.");
      expect(yield* removed.fs.exists(removed.appImage)).toBe(false);
    }),
  );

  it.effect("an open app is done only when the new version answers", () =>
    Effect.gen(function* () {
      const restarting = yield* Deferred.make<Ref.Ref<Presence>>();
      const harness = yield* makeHarness({
        presence: open(OLD),
        onAsked: (presence) => Deferred.succeed(restarting, presence).pipe(Effect.asVoid),
      });
      const running = yield* update(harness).pipe(Effect.forkChild);
      const presence = yield* Deferred.await(restarting);
      yield* TestClock.adjust("20 seconds");
      yield* Ref.set(presence, closed);
      yield* TestClock.adjust("60 seconds");
      expect(running.pollUnsafe()).toBeUndefined();
      yield* Ref.set(presence, open(NEW));
      yield* TestClock.adjust("2 seconds");
      expect((yield* Fiber.join(running)).at(-1)).toEqual({ type: "complete", version: NEW });
      expect(harness.urls).toEqual([]);
    }),
  );

  it.effect.each<{ name: string; end: Presence; replaced: boolean; outcome: unknown }>([
    {
      name: "comes back on the old version",
      end: open(OLD),
      replaced: false,
      outcome: "T3 Code there restarted, but is still on 1.1.0. Update it there.",
    },
    {
      name: "never comes back",
      end: closed,
      replaced: false,
      outcome: "T3 Code there closed to update and did not come back. Open it there.",
    },
    {
      name: "updated but did not reopen",
      end: closed,
      replaced: true,
      outcome: {
        type: "complete",
        version: NEW,
        note: "it was updated but did not reopen. Open T3 Code there",
      },
    },
  ])("says so when the app $name", ({ end, replaced, outcome }) =>
    Effect.gen(function* () {
      const restarting = yield* Deferred.make<Ref.Ref<Presence>>();
      const harness = yield* makeHarness({
        presence: open(OLD),
        onAsked: (presence) => Deferred.succeed(restarting, presence).pipe(Effect.asVoid),
      });
      const running = yield* update(harness).pipe(
        Effect.map((events) => events.at(-1)),
        Effect.catch((error) => Effect.succeed(error.reason)),
        Effect.forkChild,
      );
      yield* Ref.set(yield* Deferred.await(restarting), end);
      if (replaced) {
        yield* harness.fs.writeFileString(harness.appImage, `${manifest(NEW, NEW_BUILD)} `);
      }
      yield* TestClock.adjust("6 minutes");
      expect(yield* Fiber.join(running)).toEqual(outcome);
    }),
  );

  it.effect("passes on why the app refused", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness({
        presence: open(OLD),
        refusal: "Settings there has unsaved changes.",
      });
      expect(yield* failure(harness)).toBe("Settings there has unsaved changes.");
    }),
  );

  it.effect("a second request joins the first, and no server update starts meanwhile", () =>
    Effect.gen(function* () {
      const downloading = yield* Deferred.make<void>();
      const go = yield* Deferred.make<void>();
      const harness = yield* makeHarness({
        onDownload: () =>
          Deferred.succeed(downloading, undefined).pipe(Effect.andThen(Deferred.await(go))),
      });
      const first = yield* update(harness).pipe(Effect.forkChild);
      yield* Deferred.await(downloading);
      const second = yield* update(harness).pipe(Effect.forkChild({ startImmediately: true }));
      expect(
        (yield* harness.selfUpdate.update({ targetVersion: "9.9.9" }).pipe(Effect.flip)).reason,
      ).toMatch(/desktop app on this machine is being updated first/);
      // The one who asked first leaves; the update goes on for the other.
      yield* Fiber.interrupt(first);
      yield* Deferred.succeed(go, undefined);
      expect((yield* Fiber.join(second)).at(-1)).toEqual({ type: "complete", version: NEW });
      expect(harness.urls.filter((url) => url.endsWith(".AppImage"))).toHaveLength(1);
    }),
  );
});
