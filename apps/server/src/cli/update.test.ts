import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { ManagedUpdatesPolicy } from "@t3tools/contracts/managedPolicy";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";
import * as TestConsole from "effect/testing/TestConsole";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import { vi } from "vite-plus/test";
import {
  type CliShimTarget,
  readCliShimRuntime,
  readCliShimTarget,
  renderCliShim,
} from "@t3tools/shared/desktopCliShim";
import * as BootService from "../cloud/bootService.ts";
import { SERVICE_LAUNCHER_PROTOCOL } from "../cloud/serviceProtocol.ts";
import {
  pinnedRuntimePaths,
  posixLauncherScript,
  prunePinnedRuntimes,
  readPosixLauncherTarget,
  resolveLauncherPath,
  windowsLauncherScript,
} from "../cloud/pinnedRuntime.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProcessRunner from "../processRunner.ts";
import {
  repointLauncher,
  resolveMirrorVersion,
  resolveNewestVersion,
  runUpdate,
  repointRecordedLaunchers,
} from "./update.ts";
import { serviceChildProgram } from "../serviceLauncher.ts";
import { encodeAsar } from "../testUtils/asar.ts";
import packageJson from "../../package.json" with { type: "json" };

// lsof listing one process, so prune sees a process list in which no runtime is running.
const unrelatedLsof = ProcessRunner.ProcessRunner.of({
  run: () =>
    Effect.succeed({
      stdout: "p1\nftxt\nn/usr/bin/true\n",
      stderr: "",
      code: ChildProcessSpawner.ExitCode(0),
      timedOut: false,
      stdoutTruncated: false,
      stderrTruncated: false,
      stdoutInvalidUtf8: false,
      stderrInvalidUtf8: false,
    }),
});

const emptyBootServiceLayer = (input: { readonly baseDir: string; readonly logsDir: string }) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const homeDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-update-service-home-" });
      const runner = ProcessRunner.ProcessRunner.of({
        run: (command) =>
          command.command === "busctl"
            ? Effect.succeed({
                stdout: "",
                stderr: "",
                code: ChildProcessSpawner.ExitCode(1),
                timedOut: false,
                stdoutTruncated: false,
                stderrTruncated: false,
                stdoutInvalidUtf8: false,
                stderrInvalidUtf8: false,
              })
            : Effect.die(`unexpected boot service command: ${command.command}`),
      });
      return BootService.layer({
        baseDir: input.baseDir,
        logsDir: input.logsDir,
        cliVersion: "0.0.0",
      }).pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(ProcessRunner.ProcessRunner, runner),
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make(() => Effect.die("unexpected boot service http request")),
            ),
            Layer.succeed(HostProcess.Platform, "linux"),
            Layer.succeed(HostProcess.UserId, 1000),
            ConfigProvider.layer(ConfigProvider.fromEnv({ env: { HOME: homeDir } })),
          ),
        ),
      );
    }),
  );

const unusedProcessRunnerLayer = Layer.succeed(
  ProcessRunner.ProcessRunner,
  ProcessRunner.ProcessRunner.of({
    run: () => Effect.die("unexpected process run"),
  }),
);

// A release from before BUILD files answers 404 for it; nothing else may be fetched.
const noReleaseLookups = HttpClient.make((request) =>
  request.url.endsWith("/BUILD")
    ? Effect.succeed(HttpClientResponse.fromWeb(request, new Response("", { status: 404 })))
    : Effect.die("unexpected release lookup"),
);

it.effect("authenticates each release page until the requested channel is found", () =>
  Effect.gen(function* () {
    const pages: string[] = [];
    const httpClient = HttpClient.make((request) => {
      const url = new URL(request.url);
      assert.equal(url.origin, "https://api.github.com");
      assert.equal(url.pathname, "/repos/busFred/myt3code/releases");
      assert.equal(request.headers.accept, "application/vnd.github+json");
      assert.equal(request.headers.authorization, "Bearer gh-token");
      const page = url.searchParams.get("page") ?? "";
      pages.push(`${page}/${url.searchParams.get("per_page")}`);
      const tag_name = page === "1" ? "v1.2.4-preview.20260101.1" : "v1.2.3";
      return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json([{ tag_name }])));
    });
    const version = yield* resolveNewestVersion("stable").pipe(
      Effect.provideService(HostProcess.Environment, { GH_TOKEN: "gh-token" }),
      Effect.provideService(HttpClient.HttpClient, httpClient),
    );
    assert.equal(version, "1.2.3");
    assert.deepStrictEqual(pages, ["1/20", "1/100", "2/100"]);
  }),
);

it.effect("reads the newest version from the update feed file a mirror publishes", () =>
  Effect.gen(function* () {
    const requested: string[] = [];
    const mirror = {
      organization: "Example Corp",
      feedUrl: "https://updates.example.com/t3code/?token=abc",
    };
    const resolve = (
      channel: "stable" | "nightly" | "preview",
      platform: NodeJS.Platform,
      arch: string,
      feed: string,
    ) =>
      resolveMirrorVersion(mirror, channel).pipe(
        Effect.map((version): string => version),
        Effect.catchTags({ CliUpdateError: (error) => Effect.succeed(`error: ${error.reason}`) }),
        Effect.provideService(HostProcess.Platform, platform),
        Effect.provideService(HostProcess.Architecture, arch),
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make((request) => {
            requested.push(request.url);
            return Effect.succeed(HttpClientResponse.fromWeb(request, new Response(feed)));
          }),
        ),
      );

    assert.equal(
      yield* resolve("stable", "darwin", "arm64", "version: 1.4.0\nfiles: []\n"),
      "1.4.0",
    );
    assert.equal(
      yield* resolve("nightly", "linux", "arm64", "version: '1.5.0-nightly.20261101.2'\n"),
      "1.5.0-nightly.20261101.2",
    );
    assert.equal(
      yield* resolve("stable", "win32", "x64", "'version': '1.4.0'\nfiles: []\n"),
      "1.4.0",
    );
    assert.deepStrictEqual(requested, [
      "https://updates.example.com/t3code/latest-mac.yml?token=abc",
      "https://updates.example.com/t3code/nightly-linux-arm64.yml?token=abc",
      "https://updates.example.com/t3code/latest.yml?token=abc",
    ]);
    // A feed for the wrong track is not trusted to mean the requested one.
    assert.include(
      yield* resolve("stable", "win32", "x64", "version: 1.5.0-nightly.20261101.2\n"),
      "Could not read latest.yml from Example Corp's update mirror.",
    );
    assert.include(yield* resolve("preview", "win32", "x64", ""), "has no preview builds");
  }),
);

it.layer(NodeServices.layer)("t3 update under a managed policy", (it) => {
  const runWithPolicy = (
    updates: ManagedUpdatesPolicy,
    input: { readonly channel?: "stable" | "nightly"; readonly requestedVersion?: string } = {},
    httpClient = HttpClient.make(() => Effect.die("unexpected release lookup")),
  ) =>
    runUpdate({
      baseDir: "/unused",
      logsDir: "/unused",
      databasePath: "/unused",
      serverRuntimeStatePath: "/unused",
      channel: input.channel,
      requestedVersion: input.requestedVersion,
      allowDowngrade: false,
      assumeYes: true,
    }).pipe(
      Effect.flip,
      Effect.provide(
        Layer.mergeAll(
          ManagedPolicy.layerTest({
            schemaVersion: 1,
            organization: "Example Corp",
            limits: { updates },
          }),
          // Refusals happen before the update touches the network, the service, or a process.
          emptyBootServiceLayer({ baseDir: "/unused", logsDir: "/unused" }),
          unusedProcessRunnerLayer,
          Layer.succeed(HttpClient.HttpClient, httpClient),
        ),
      ),
    );

  it.effect("refuses to update when updates are off", () =>
    Effect.gen(function* () {
      const error = yield* runWithPolicy({ mode: "off" });
      assert.equal(error.message, "Example Corp manages T3 Code updates.");
    }),
  );

  it.effect("refuses nightly releases when the policy disallows them", () =>
    Effect.gen(function* () {
      const byChannel = yield* runWithPolicy(
        { mode: "auto", allowNightly: false },
        { channel: "nightly" },
      );
      const byVersion = yield* runWithPolicy(
        { mode: "auto", allowNightly: false },
        { channel: "stable", requestedVersion: "1.2.0-nightly.20261028.1" },
      );
      for (const error of [byChannel, byVersion]) {
        assert.equal(
          error.message,
          "Example Corp manages T3 Code updates. Only stable releases can be installed.",
        );
      }
    }),
  );

  it.effect("looks for updates on the policy's mirror, never the public releases", () =>
    Effect.gen(function* () {
      const requested: string[] = [];
      const error = yield* runWithPolicy(
        { mode: "auto", feedUrl: "https://updates.example.com/t3code" },
        { channel: "stable" },
        HttpClient.make((request) => {
          requested.push(new URL(request.url).origin);
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response("", { status: 404 })),
          );
        }),
      );
      assert.include(error.message, "from Example Corp's update mirror");
      assert.deepStrictEqual(requested, ["https://updates.example.com"]);
    }),
  );
});

it.layer(NodeServices.layer)("t3 update launcher", (it) => {
  it.effect.each(["linux", "win32"] as const)(
    "repoints only owned recorded launchers on %s",
    (platform) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-update-" });
        const oldExe = path.join(root, "runtime/versions/1.0.0/t3");
        const newExe = path.join(root, "runtime/versions/2.0.0/t3");
        const launcher = path.join(root, "launch/t3");
        const foreign = path.join(root, "foreign/t3");
        const desktop = path.join(root, "bin/t3");
        const missing = path.join(root, "missing/t3");
        for (const file of [oldExe, newExe, launcher, foreign, desktop]) {
          yield* fs.makeDirectory(path.dirname(file), { recursive: true });
        }
        yield* fs.writeFileString(oldExe, "");
        yield* fs.writeFileString(newExe, "");
        const desktopContents =
          platform === "win32" ? `"${root}/app/cli" %*` : "#!/bin/sh\nexec app\n";
        yield* fs.writeFileString(desktop, desktopContents);
        if (platform === "win32") {
          yield* fs.writeFileString(launcher, `@echo off\r\n"${oldExe}" %*`);
          yield* fs.writeFileString(foreign, `@echo off\r\n"${root}/other/t3" %*`);
        } else {
          yield* fs.symlink(oldExe, launcher);
          yield* fs.symlink(path.join(root, "other/t3"), foreign);
        }
        yield* fs.writeFileString(
          path.join(root, "runtime/launchers"),
          [launcher, launcher, foreign, desktop, missing].join("\n"),
        );
        assert.isTrue(yield* repointRecordedLaunchers({ baseDir: root, targetEntryPath: newExe }));
        assert.equal(
          yield* fs.readFileString(launcher),
          platform === "win32"
            ? `@echo off\r\n"${newExe}" %* & exit /b`
            : posixLauncherScript(newExe),
        );
        assert.equal(yield* fs.readFileString(desktop), desktopContents);
        if (platform === "win32")
          assert.equal(yield* fs.readFileString(foreign), `@echo off\r\n"${root}/other/t3" %*`);
        else assert.equal(yield* fs.readLink(foreign), path.join(root, "other/t3"));
      }).pipe(Effect.scoped, Effect.provideService(HostProcess.Platform, platform)),
  );

  it.effect.each([
    { via: "the physical T3 home", symlinked: false },
    { via: "a symlink to the T3 home", symlinked: true },
    { via: "an alias to the launcher", symlinked: false, throughAlias: true },
  ])("updates the version a legacy symlink runs using $via", ({ symlinked, throughAlias }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped({ prefix: "t3-update-" }));
      const home = path.join(root, "home");
      const alias = path.join(root, "home-link");
      const baseDir = symlinked ? alias : home;
      const oldExe = path.join(home, "runtime/versions/1.0.0/t3");
      const newExe = path.join(baseDir, "runtime/versions/2.0.0/t3");
      const launcher = path.join(root, "bin/t3");
      yield* fs.makeDirectory(home);
      if (symlinked) yield* fs.symlink(home, alias);
      for (const file of [oldExe, newExe]) {
        yield* fs.makeDirectory(path.dirname(file), { recursive: true });
        yield* fs.writeFileString(file, "");
      }
      yield* fs.makeDirectory(path.dirname(launcher), { recursive: true });
      yield* fs.symlink(oldExe, launcher);
      const command = throughAlias ? path.join(root, "t3") : launcher;
      if (throughAlias) yield* fs.symlink("bin/t3", command);
      const script = path.join(root, "bin/t3-script");
      yield* fs.writeFileString(script, posixLauncherScript(oldExe), { mode: 0o755 });
      yield* fs.writeFileString(path.join(home, "runtime/launchers"), `${script}\n`);

      const repointed = yield* repointLauncher({
        launchedAs: command,
        baseDir,
        targetEntryPath: newExe,
      });

      assert.deepStrictEqual(Option.getOrUndefined(repointed), launcher);
      if (throughAlias) assert.equal(yield* fs.readLink(command), "bin/t3");
      for (const file of [launcher, script]) {
        assert.equal(yield* fs.readFileString(file), posixLauncherScript(newExe));
      }
      // Replaced, not written through.
      assert.equal(yield* fs.readFileString(oldExe), "");
    }).pipe(Effect.scoped, Effect.provideService(HostProcess.Platform, "linux")),
  );

  it.effect("repoints a recorded Windows launcher outside PATH", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped();
      const baseDir = path.join(root, "home");
      const runtimeDir = path.join(baseDir, "runtime");
      const launcher = path.join(root, "custom bin", "t3.cmd");
      const launchedAs = path.join(runtimeDir, "versions", "1.0.0", "t3.exe");
      const targetEntryPath = path.join(runtimeDir, "versions", "2.0.0", "t3.exe");
      yield* fs.makeDirectory(runtimeDir, { recursive: true });
      yield* fs.makeDirectory(path.dirname(launcher), { recursive: true });
      yield* fs.writeFileString(launcher, `@echo off\r\n"${launchedAs}" %*`);
      yield* fs.writeFileString(path.join(runtimeDir, "launchers"), `${launcher}\r\n`);
      // The shim on PATH runs the same runtime and moves with it.
      const onPath = path.join(root, "path bin", "t3.cmd");
      yield* fs.makeDirectory(path.dirname(onPath), { recursive: true });
      yield* fs.writeFileString(onPath, `@echo off\r\n"${launchedAs}" %*`);
      // An edited shim is the user's own wrapper.
      const wrapper = path.join(root, "wrapper bin", "t3.cmd");
      const wrapped = `@echo off\r\nset T3_FLAG=1\r\n"${launchedAs}" %*`;
      yield* fs.makeDirectory(path.dirname(wrapper), { recursive: true });
      yield* fs.writeFileString(wrapper, wrapped);

      const repointed = yield* repointLauncher({ launchedAs, baseDir, targetEntryPath }).pipe(
        Effect.provideService(HostProcess.Environment, {
          PATH: `${path.dirname(wrapper)};${path.dirname(onPath)}`,
        }),
      );

      assert.equal(Option.getOrUndefined(repointed), onPath);
      for (const shim of [launcher, onPath]) {
        assert.equal(
          yield* fs.readFileString(shim),
          `@echo off\r\n"${targetEntryPath}" %* & exit /b`,
        );
      }
      assert.equal(yield* fs.readFileString(wrapper), wrapped);
    }).pipe(Effect.scoped, Effect.provideService(HostProcess.Platform, "win32")),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "repoints a Windows launcher written through the physical path of a linked home",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
        const physicalHome = path.join(root, "physical");
        const linkedHome = path.join(root, "linked");
        const physicalVersions = path.join(physicalHome, "runtime", "versions");
        yield* fs.makeDirectory(physicalVersions, { recursive: true });
        yield* fs.symlink(physicalHome, linkedHome);
        const launchedAs = path.join(physicalVersions, "1.0.0", "t3.exe");
        const targetEntryPath = path.join(linkedHome, "runtime", "versions", "2.0.0", "t3.exe");
        const shim = path.join(root, "bin", "t3.cmd");
        yield* fs.makeDirectory(path.dirname(shim), { recursive: true });
        yield* fs.writeFileString(shim, `@echo off\r\n"${launchedAs}" %*`);

        const repointed = yield* repointLauncher({
          launchedAs,
          baseDir: linkedHome,
          targetEntryPath,
        }).pipe(Effect.provideService(HostProcess.Environment, { PATH: path.dirname(shim) }));

        assert.equal(Option.getOrUndefined(repointed), shim);
        assert.equal(
          yield* fs.readFileString(shim),
          `@echo off\r\n"${targetEntryPath}" %* & exit /b`,
        );
      }).pipe(Effect.scoped, Effect.provideService(HostProcess.Platform, "win32")),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "repoints a Windows launcher that names the home through a link",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
        const physicalHome = path.join(root, "physical");
        const linkedHome = path.join(root, "linked");
        const physicalVersions = path.join(physicalHome, "runtime", "versions");
        yield* fs.makeDirectory(path.join(physicalVersions, "1.0.0"), { recursive: true });
        yield* fs.writeFileString(path.join(physicalVersions, "1.0.0", "t3.exe"), "");
        yield* fs.symlink(physicalHome, linkedHome);
        const launchedAs = path.join(linkedHome, "runtime", "versions", "1.0.0", "t3.exe");
        const targetEntryPath = path.join(physicalVersions, "2.0.0", "t3.exe");
        const shim = path.join(root, "bin", "t3.cmd");
        yield* fs.makeDirectory(path.dirname(shim), { recursive: true });
        yield* fs.writeFileString(shim, `@echo off\r\n"${launchedAs}" %*`);

        const repointed = yield* repointLauncher({
          launchedAs,
          baseDir: physicalHome,
          targetEntryPath,
        }).pipe(Effect.provideService(HostProcess.Environment, { PATH: path.dirname(shim) }));

        assert.equal(Option.getOrUndefined(repointed), shim);
        assert.equal(yield* fs.readFileString(shim), windowsLauncherScript(targetEntryPath));
      }).pipe(Effect.scoped, Effect.provideService(HostProcess.Platform, "win32")),
  );

  it.effect.skipIf(HostProcess.Platform.defaultValue() === "win32")(
    "finds the script that ran this executable and rewrites it, keeping aliases and arguments",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
        const root = yield* fs.realPath(
          yield* fs.makeTempDirectoryScoped({ prefix: "t3-update-" }),
        );
        // A quote and a space in the home path exercise the script's quoting.
        const home = path.join(root, "it's home");
        const entry = (version: string) => path.join(home, "runtime/versions", version, "t3");
        for (const version of ["1.0.0", "2.0.0"]) {
          yield* fs.makeDirectory(path.dirname(entry(version)), { recursive: true });
          yield* fs.writeFileString(entry(version), '#!/bin/sh\nprintf \'[%s]\\n\' "$0" "$@"\n', {
            mode: 0o755,
          });
        }
        const launcher = path.join(root, "bin/t3");
        const alias = path.join(root, "alias/t3");
        yield* fs.makeDirectory(path.dirname(launcher), { recursive: true });
        yield* fs.makeDirectory(path.dirname(alias), { recursive: true });
        yield* fs.writeFileString(launcher, posixLauncherScript(entry("1.0.0")), { mode: 0o755 });
        yield* fs.symlink(launcher, alias);
        const repoint = (environment: Record<string, string>) =>
          repointLauncher({
            // The script execs by absolute path, so argv0 names the executable.
            launchedAs: entry("1.0.0"),
            baseDir: home,
            targetEntryPath: entry("2.0.0"),
          }).pipe(Effect.provideService(HostProcess.Environment, environment));

        assert.equal(
          Option.getOrUndefined(yield* repoint({ PATH: path.dirname(alias) })),
          launcher,
        );
        assert.equal(yield* fs.readLink(alias), launcher);
        const args = ["two words", "it's quoted", "", "*", "$HOME"];
        assert.equal(
          yield* spawner.string(ChildProcess.make(alias, args, { cwd: root })),
          [entry("2.0.0"), ...args].map((arg) => `[${arg}]\n`).join(""),
        );

        // Like the shell, a relative PATH entry resolves from the working directory, and a
        // script nobody can execute is passed over.
        const unrunnable = path.join(root, "unrunnable/t3");
        yield* fs.makeDirectory(path.dirname(unrunnable), { recursive: true });
        yield* fs.writeFileString(unrunnable, posixLauncherScript(entry("2.0.0")), { mode: 0o644 });
        yield* fs.writeFileString(launcher, posixLauncherScript(entry("2.0.0")), { mode: 0o755 });
        const relative = yield* repointLauncher({
          launchedAs: entry("2.0.0"),
          baseDir: home,
          targetEntryPath: entry("1.0.0"),
        }).pipe(
          Effect.provideService(HostProcess.Environment, {
            PATH: `${path.dirname(unrunnable)}:bin`,
          }),
          Effect.provideService(HostProcess.WorkingDirectory, root),
        );
        assert.equal(Option.getOrUndefined(relative), launcher);
        assert.equal(yield* fs.readFileString(unrunnable), posixLauncherScript(entry("2.0.0")));

        // An edited script is the user's own wrapper now.
        const edited = `${posixLauncherScript(entry("1.0.0"))}# mine\n`;
        yield* fs.writeFileString(launcher, edited);
        assert.isTrue(Option.isNone(yield* repoint({ PATH: path.dirname(launcher) })));
        assert.equal(yield* fs.readFileString(launcher), edited);

        const custom = path.join(root, "custom/bin/t3");
        yield* fs.makeDirectory(path.dirname(custom), { recursive: true });
        for (const command of [launcher, custom]) {
          yield* fs.writeFileString(command, posixLauncherScript(entry("1.0.0")), { mode: 0o755 });
        }
        yield* fs.writeFileString(path.join(home, "runtime/launchers"), `${launcher}\n${custom}\n`);
        yield* repoint({ PATH: path.dirname(launcher) });
        assert.equal(yield* fs.readFileString(custom), posixLauncherScript(entry("2.0.0")));
      }).pipe(Effect.scoped, Effect.provideService(HostProcess.Platform, "linux")),
  );

  it.effect.each([
    { name: "no launcher records", recorded: undefined },
    { name: "an empty launcher record", recorded: "" },
    { name: "whole launcher records", recorded: "/opt/t3\n" },
    { name: "Windows launcher records", recorded: "C:\\t3.cmd\r\n" },
    // An interrupted append cut this record short.
    { name: "an unterminated launcher record", recorded: "/opt/t" },
    // Another process's append is cut short after t3 update reads the records.
    { name: "a record cut short after the read", recorded: "/opt/t3\n", cut: "/opt/t" },
  ])("keeps the runtime a repointed launcher off PATH points at with $name", ({ recorded, cut }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-update-" });
      yield* TestClock.setTime(Duration.toMillis(Duration.days(1)));
      for (const version of ["1.0.0", "2.0.0"]) {
        const directory = path.join(root, "runtime/versions", version);
        yield* fs.makeDirectory(directory, { recursive: true });
        yield* fs.writeFileString(path.join(directory, "t3"), "");
        yield* fs.writeFileString(path.join(directory, ".install-complete"), `${version}\n`);
        yield* fs.utimes(path.join(directory, ".install-complete"), 0, 0);
      }
      if (recorded !== undefined) {
        yield* fs.writeFileString(path.join(root, "runtime/launchers"), recorded);
      }
      // A launcher in the T3 home itself, which neither PATH nor the default bin dir reaches.
      const launcher = path.join(root, "t3");
      yield* fs.symlink(path.join(root, "runtime/versions/1.0.0/t3"), launcher);

      const launchersFile = path.join(root, "runtime/launchers");
      yield* repointLauncher({
        launchedAs: launcher,
        baseDir: root,
        targetEntryPath: path.join(root, "runtime/versions/2.0.0/t3"),
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          readFileString: (file, encoding) =>
            fs
              .readFileString(file, encoding)
              .pipe(
                Effect.tap(() =>
                  cut === undefined || file !== launchersFile
                    ? Effect.void
                    : fs.writeFileString(file, cut, { flag: "a" }),
                ),
              ),
        }),
      );
      // A later server start prunes with no idea how this machine launches t3.
      const removed = yield* prunePinnedRuntimes({ baseDir: root, keep: [] }).pipe(
        Effect.provideService(ProcessRunner.ProcessRunner, unrelatedLsof),
        Effect.provideService(HostProcess.Platform, "darwin"),
        Effect.provideService(HostProcess.Environment, { PATH: "" }),
        Effect.provideService(HostProcess.HomeDirectory, root),
      );

      assert.deepStrictEqual(removed, ["1.0.0"]);
      assert.equal(
        yield* readPosixLauncherTarget(launcher),
        path.join(root, "runtime/versions/2.0.0/t3"),
      );
    }).pipe(Effect.provideService(HostProcess.Platform, "linux")),
  );

  it.effect("leaves a plain copy or a foreign symlink alone", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-update-" });
      const newExe = path.join(root, "runtime/versions/2.0.0/t3");
      const copy = path.join(root, "copy/t3");
      const foreign = path.join(root, "foreign/t3");
      const elsewhere = path.join(root, "elsewhere/t3");
      const otherHome = path.join(root, "other/runtime/versions/1.0.0/t3");
      const otherLauncher = path.join(root, "other/bin/t3");
      for (const file of [newExe, copy, elsewhere, otherHome]) {
        yield* fs.makeDirectory(path.dirname(file), { recursive: true });
        yield* fs.writeFileString(file, "");
      }
      yield* fs.makeDirectory(path.dirname(foreign), { recursive: true });
      yield* fs.symlink(elsewhere, foreign);
      yield* fs.makeDirectory(path.dirname(otherLauncher), { recursive: true });
      yield* fs.symlink(otherHome, otherLauncher);

      for (const launchedAs of [copy, foreign, otherLauncher, undefined]) {
        const repointed = yield* repointLauncher({
          launchedAs,
          baseDir: root,
          targetEntryPath: newExe,
        });
        assert.equal(repointed._tag, "None", launchedAs ?? "undefined");
      }
      assert.equal(yield* fs.readLink(foreign), elsewhere);
      assert.equal(yield* fs.readLink(otherLauncher), otherHome);
    }).pipe(Effect.provideService(HostProcess.Platform, "linux")),
  );

  it.effect("finds the launcher a bare command name resolved to on PATH", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const delimiter = (yield* HostProcess.Platform) === "win32" ? ";" : ":";
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-update-" });
      const launcher = path.join(root, "bin/t3");
      yield* fs.makeDirectory(path.dirname(launcher), { recursive: true });
      yield* fs.writeFileString(launcher, "", { mode: 0o755 });

      const bare = yield* resolveLauncherPath.pipe(
        Effect.provideService(HostProcess.InvokedAs, "t3"),
        Effect.provideService(HostProcess.Environment, {
          PATH: [path.join(root, "missing"), path.join(root, "bin")].join(delimiter),
        }),
        Effect.provideService(HostProcess.WorkingDirectory, root),
      );
      const relative = yield* resolveLauncherPath.pipe(
        Effect.provideService(HostProcess.InvokedAs, "./bin/t3"),
        Effect.provideService(HostProcess.Environment, { PATH: "" }),
        Effect.provideService(HostProcess.WorkingDirectory, root),
      );
      const absent = yield* resolveLauncherPath.pipe(
        Effect.provideService(HostProcess.InvokedAs, "t3"),
        Effect.provideService(HostProcess.Environment, { PATH: path.join(root, "missing") }),
        Effect.provideService(HostProcess.WorkingDirectory, root),
      );

      assert.equal(bare, launcher);
      assert.equal(relative, launcher);
      assert.equal(absent, undefined);
    }),
  );
});

// Without terminals, update skips its restart prompt whatever runs the test.
// The desktop app runs `t3 update` itself through its bundled CLI, on Electron.
const insideDesktopApp = Effect.acquireRelease(
  Effect.sync(() =>
    Object.defineProperty(process.versions, "electron", { configurable: true, value: "40.0.0" }),
  ),
  () => Effect.sync(() => Reflect.deleteProperty(process.versions, "electron")),
);

const sha256Hex = (bytes: Uint8Array) =>
  Effect.promise(() => crypto.subtle.digest("SHA-256", bytes)).pipe(
    Effect.map((digest) =>
      Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(""),
    ),
  );

const withoutTerminals = Effect.acquireRelease(
  Effect.sync(() =>
    [process.stdin, process.stdout].map((stream) => {
      const descriptor = Object.getOwnPropertyDescriptor(stream, "isTTY");
      Object.defineProperty(stream, "isTTY", { configurable: true, value: false });
      return { stream, descriptor };
    }),
  ),
  (saved) =>
    Effect.sync(() => {
      for (const { stream, descriptor } of saved) {
        if (descriptor === undefined) Reflect.deleteProperty(stream, "isTTY");
        else Object.defineProperty(stream, "isTTY", descriptor);
      }
    }),
);

it.layer(NodeServices.layer)("t3 update checks the database before switching", (it) => {
  const preflightOutput = (stdout: string, code = 0) => ({
    stdout,
    stderr: code === 0 ? "" : "Unknown command: __service-preflight",
    code: ChildProcessSpawner.ExitCode(code),
    timedOut: false,
    stdoutTruncated: false,
    stderrTruncated: false,
    stdoutInvalidUtf8: false,
    stderrInvalidUtf8: false,
  });
  const blockedReason = "This database has migrations that t3@0.1.8 does not know: 79_example.";

  it.effect.each([
    {
      name: "installs an older target that accepts this database",
      targetVersion: "0.1.8",
      launcherProtocol: 3,
      preflight: preflightOutput(
        JSON.stringify({ status: "ready", version: "0.1.8", launcherProtocol: 3 }),
      ),
      failure: undefined,
    },
    {
      name: "refuses an older target the database is too new for",
      targetVersion: "0.1.8",
      launcherProtocol: 3,
      preflight: preflightOutput(
        JSON.stringify({ status: "blocked", version: "0.1.8", reason: blockedReason }),
      ),
      failure: blockedReason,
    },
    {
      name: "refuses an older target too old to check the database",
      targetVersion: "0.1.8",
      launcherProtocol: 3,
      preflight: preflightOutput("", 1),
      failure:
        "t3@0.1.8 could not confirm it supports this database (its check exited with code 1), so t3 did not switch to it.",
    },
    {
      // Newer builds keep accepting the current launcher protocol, which may drop 3.
      name: "checks a newer target with the current launcher protocol",
      targetVersion: "99.0.0",
      launcherProtocol: SERVICE_LAUNCHER_PROTOCOL,
      preflight: preflightOutput(
        JSON.stringify({
          status: "ready",
          version: "99.0.0",
          launcherProtocol: SERVICE_LAUNCHER_PROTOCOL,
        }),
      ),
      failure: undefined,
    },
  ])("$name", ({ targetVersion, launcherProtocol, preflight, failure }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-update-" });
      const databasePath = path.join(baseDir, "userdata", "statev2.sqlite");
      const runtime = pinnedRuntimePaths(path, baseDir, targetVersion, "linux");
      yield* fs.makeDirectory(runtime.versionDir, { recursive: true });
      yield* fs.writeFileString(runtime.entryPath, "");
      yield* fs.writeFileString(runtime.sentinelPath, `${targetVersion}\n`);
      const service = emptyBootServiceLayer({ baseDir, logsDir: baseDir });
      const preflightArgs: Array<ReadonlyArray<string>> = [];
      const runner = ProcessRunner.ProcessRunner.of({
        run: (input) => {
          if (input.args?.includes("__service-preflight") === true) {
            preflightArgs.push(input.args);
            return Effect.succeed(preflight);
          }
          // A target's --version always answers, whatever its database support.
          return input.args?.includes("--version") === true
            ? Effect.succeed(preflightOutput(`t3 v${targetVersion}\n`))
            : unrelatedLsof.run(input);
        },
      });

      const exit = yield* runUpdate({
        baseDir,
        logsDir: baseDir,
        databasePath,
        serverRuntimeStatePath: path.join(baseDir, "server-runtime.json"),
        channel: undefined,
        requestedVersion: targetVersion,
        allowDowngrade: true,
        assumeYes: true,
      }).pipe(
        Effect.exit,
        Effect.provideService(HostProcess.HomeDirectory, baseDir),
        Effect.provide(
          Layer.mergeAll(
            service,
            Layer.succeed(ProcessRunner.ProcessRunner, runner),
            ManagedPolicy.layerTest(),
            Layer.succeed(HttpClient.HttpClient, noReleaseLookups),
            Layer.fresh(TestConsole.layer),
          ),
        ),
      );

      const error = Option.getOrUndefined(Exit.findErrorOption(exit));
      assert.equal(error?.message, failure);
      assert.equal(Exit.isSuccess(exit), failure === undefined);
      assert.deepEqual(preflightArgs, [
        [
          "__service-preflight",
          "--database-path",
          databasePath,
          "--launcher-protocol",
          String(launcherProtocol),
        ],
      ]);
    }).pipe(
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Environment, { PATH: "" }),
    ),
  );

  it.effect("does not blame GH_TOKEN when a custom release base URL answers 401", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-update-mirror-401-" });
      const service = emptyBootServiceLayer({ baseDir, logsDir: baseDir });

      const error = yield* runUpdate({
        baseDir,
        logsDir: baseDir,
        databasePath: path.join(baseDir, "userdata", "statev2.sqlite"),
        serverRuntimeStatePath: path.join(baseDir, "server-runtime.json"),
        channel: undefined,
        requestedVersion: "99.0.0",
        allowDowngrade: false,
        assumeYes: true,
      }).pipe(
        Effect.flip,
        Effect.provideService(HostProcess.HomeDirectory, baseDir),
        Effect.provide(
          Layer.mergeAll(
            service,
            Layer.succeed(ProcessRunner.ProcessRunner, unrelatedLsof),
            ManagedPolicy.layerTest(),
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make((request) => {
                assert.isUndefined(request.headers.authorization);
                return Effect.succeed(
                  HttpClientResponse.fromWeb(
                    request,
                    new Response("Unauthorized", { status: 401 }),
                  ),
                );
              }),
            ),
            Layer.fresh(TestConsole.layer),
          ),
        ),
      );

      assert.notInclude(error.message, "GitHub rejected");
    }).pipe(
      Effect.provideService(HostProcess.Platform, "linux"),
      Effect.provideService(HostProcess.Architecture, "x64"),
      Effect.provideService(HostProcess.Environment, {
        PATH: "",
        GH_TOKEN: "gh-secret",
        T3CODE_RELEASE_BASE_URL: "https://mirror.example.com/t3code",
      }),
    ),
  );
});

it.layer(NodeServices.layer)("t3 update prunes the runtimes it replaced", (it) => {
  it.effect("removes the older runtime this t3 came from, and keeps one still running", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-update-prune-" });
      const targetVersion = "99.0.0";
      const now = Duration.toMillis(Duration.days(1));
      yield* TestClock.setTime(now);
      // The running t3's own version, one an older process still runs, and the target.
      for (const version of [packageJson.version, "0.0.9", targetVersion]) {
        const runtime = pinnedRuntimePaths(path, baseDir, version, "darwin");
        yield* fs.makeDirectory(runtime.versionDir, { recursive: true });
        yield* fs.writeFileString(runtime.entryPath, "");
        yield* fs.writeFileString(runtime.sentinelPath, `${version}\n`);
        yield* fs.utimes(runtime.sentinelPath, 0, 0);
      }
      const running = pinnedRuntimePaths(path, baseDir, "0.0.9", "darwin").entryPath;
      const service = Layer.mock(BootService.BootService, {
        status: Effect.succeed<BootService.BootServiceStatus>({
          supported: true,
          installed: false,
          current: false,
          unitPath: path.join(baseDir, "t3code.service"),
          logPath: path.join(baseDir, "boot-service.log"),
        }),
      });
      const runner = ProcessRunner.ProcessRunner.of({
        run: (input) =>
          unrelatedLsof.run(input).pipe(
            Effect.map((result) => ({
              ...result,
              stdout: input.args?.includes("__service-preflight")
                ? JSON.stringify({
                    status: "ready",
                    version: targetVersion,
                    launcherProtocol: SERVICE_LAUNCHER_PROTOCOL,
                  })
                : input.args?.includes("--version")
                  ? `t3 v${targetVersion}\n`
                  : `p42\nftxt\nn${running}\n`,
            })),
          ),
      });

      yield* runUpdate({
        baseDir,
        logsDir: baseDir,
        databasePath: path.join(baseDir, "statev2.sqlite"),
        serverRuntimeStatePath: path.join(baseDir, "server-runtime.json"),
        channel: undefined,
        requestedVersion: targetVersion,
        allowDowngrade: false,
        assumeYes: true,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            service,
            Layer.succeed(ProcessRunner.ProcessRunner, runner),
            ManagedPolicy.layerTest(),
            Layer.succeed(HttpClient.HttpClient, noReleaseLookups),
            Layer.fresh(TestConsole.layer),
          ),
        ),
      );

      const versions = (yield* fs.readDirectory(
        path.join(baseDir, "runtime", "versions"),
      )).toSorted();
      assert.deepEqual(versions, ["0.0.9", targetVersion]);
    }).pipe(
      Effect.provideService(HostProcess.Platform, "darwin"),
      Effect.provideService(HostProcess.Environment, { PATH: "" }),
    ),
  );
});

it.layer(NodeServices.layer)("t3 update of an installed t3 command", (it) => {
  const version = packageJson.version;
  const fixture = Effect.fnUntraced(function* (input: { readonly launcherVersion: string }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-update-" });
    const entries = new Map<string, string>();
    for (const name of new Set([version, input.launcherVersion])) {
      const runtime = pinnedRuntimePaths(path, baseDir, name, "linux");
      yield* fs.makeDirectory(runtime.versionDir, { recursive: true });
      yield* fs.writeFileString(runtime.entryPath, "old\n");
      yield* fs.writeFileString(runtime.sentinelPath, `${name}\n`);
      entries.set(name, runtime.entryPath);
    }
    const launcher = path.join(baseDir, "t3");
    yield* fs.symlink(entries.get(input.launcherVersion)!, launcher);
    yield* fs.writeFileString(path.join(baseDir, "runtime", "launchers"), `${launcher}\n`);
    return { baseDir, launcher, currentEntry: entries.get(version)!, runtimeDir: baseDir };
  });

  const update = (
    baseDir: string,
    options: {
      readonly reinstall?: boolean;
      readonly platform?: NodeJS.Platform;
      readonly executablePath?: string;
      readonly service?: BootService.BootServiceStatus;
      readonly install?: () => Effect.Effect<BootService.BootServicePlan>;
      /** The release's BUILD asset; absent like on releases from before it. */
      readonly build?: string;
      /** The release's app installer for this machine. */
      readonly appAsset?: { readonly name: string; readonly bytes: Uint8Array };
      readonly appImageVersion?: string;
      readonly deb?: "passwordless" | "prompt";
      readonly assumeYes?: boolean;
      readonly environment?: NodeJS.ProcessEnv;
      /** A GitHub release index to resolve from instead of requesting `version`; only `served` has files. */
      readonly releaseIndex?: { readonly tags: ReadonlyArray<string>; readonly served: string };
    },
    requests: string[] = [],
  ) => {
    const path = Path.Path;
    const target = options.releaseIndex?.served ?? version;
    return Effect.gen(function* () {
      yield* withoutTerminals;
      const fs = yield* FileSystem.FileSystem;
      const unitPath = (yield* path).join(baseDir, "t3code.service");
      const status: BootService.BootServiceStatus = options.service ?? {
        supported: true,
        installed: false,
        current: false,
        unitPath,
        logPath: unitPath,
      };
      const service = Layer.mock(BootService.BootService, {
        status: Effect.succeed(status),
        ...(options.install === undefined ? {} : { install: options.install }),
        withStopped: (operation) => operation,
      });
      vi.spyOn(BootService, "layer").mockReturnValue(service);
      const archiveName = `t3-${target}-linux-x64.tar.gz`;
      const archive = new TextEncoder().encode("archive");
      const { appAsset } = options;
      const sums = [
        `${yield* sha256Hex(archive)}  ${archiveName}`,
        ...(appAsset ? [`${yield* sha256Hex(appAsset.bytes)}  ${appAsset.name}`] : []),
      ].join("\n");
      const assets = new Map<string, string | Uint8Array>([
        ["SHA256SUMS", `${sums}\n`],
        [archiveName, archive],
        ...(options.build === undefined ? [] : [["BUILD", `${options.build}\n`] as const]),
        ...(appAsset === undefined ? [] : [[appAsset.name, appAsset.bytes] as const]),
        ...(options.releaseIndex === undefined
          ? []
          : [
              [
                "releases?per_page=20&page=1",
                JSON.stringify(options.releaseIndex.tags.map((tag_name) => ({ tag_name }))),
              ] as const,
            ]),
      ]);
      const runner = ProcessRunner.ProcessRunner.of({
        run: (input) => {
          if (options.deb && input.command === "dpkg-query") {
            return unrelatedLsof
              .run(input)
              .pipe(
                Effect.map((result) => ({ ...result, stdout: "/opt/t3code/resources/app.asar\n" })),
              );
          }
          if (options.deb === "prompt" && input.command === "sudo") {
            return unrelatedLsof
              .run(input)
              .pipe(Effect.map((result) => ({ ...result, code: ChildProcessSpawner.ExitCode(1) })));
          }
          if (input.command === "tar") {
            const staging = input.args[input.args.indexOf("-C") + 1]!;
            return fs
              .writeFileString(`${staging}/t3`, "new\n")
              .pipe(
                Effect.andThen(
                  options.build === undefined
                    ? Effect.void
                    : fs.writeFileString(`${staging}/BUILD`, `${options.build}\n`),
                ),
                Effect.orDie,
                Effect.andThen(unrelatedLsof.run(input)),
              );
          }
          if (input.args[0] === "--version") {
            const env = { ...options.environment, ...input.env };
            const reported = !input.command.endsWith(".AppImage")
              ? target
              : env.ELECTRON_RUN_AS_NODE === "1"
                ? process.version
                : (options.appImageVersion ?? target);
            return unrelatedLsof
              .run(input)
              .pipe(Effect.map((result) => ({ ...result, stdout: `${reported}\n` })));
          }
          return input.args?.includes("__service-preflight") === true
            ? unrelatedLsof.run(input).pipe(
                Effect.map((result) => ({
                  ...result,
                  stdout: JSON.stringify({
                    status: "ready",
                    version: target,
                    launcherProtocol: SERVICE_LAUNCHER_PROTOCOL,
                  }),
                })),
              )
            : unrelatedLsof.run(input);
        },
      });
      return yield* runUpdate({
        baseDir,
        logsDir: baseDir,
        databasePath: `${baseDir}/statev2.sqlite`,
        serverRuntimeStatePath: `${baseDir}/server-runtime.json`,
        channel: undefined,
        requestedVersion: options.releaseIndex === undefined ? version : undefined,
        allowDowngrade: false,
        assumeYes: options.assumeYes ?? true,
        reinstall: options.reinstall ?? false,
      }).pipe(
        Effect.andThen(TestConsole.logLines),
        Effect.map((lines) => lines.join("\n")),
        Effect.provide(
          Layer.mergeAll(
            service,
            Layer.succeed(ProcessRunner.ProcessRunner, runner),
            ManagedPolicy.layerTest(),
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make((request) => {
                requests.push(request.url);
                const body = assets.get(decodeURIComponent(request.url.split("/").pop()!));
                return Effect.succeed(
                  HttpClientResponse.fromWeb(
                    request,
                    new Response(body ?? "", { status: body === undefined ? 404 : 200 }),
                  ),
                );
              }),
            ),
            Layer.fresh(TestConsole.layer),
          ),
        ),
      );
    }).pipe(
      Effect.provideService(HostProcess.Platform, options.platform ?? "linux"),
      Effect.provideService(HostProcess.HomeDirectory, baseDir),
      Effect.provideService(HostProcess.Architecture, "x64"),
      Effect.provideService(HostProcess.Environment, options.environment ?? { PATH: "" }),
      Effect.provideService(HostProcess.ExecutablePath, options.executablePath ?? "/usr/bin/t3"),
    );
  };

  it.effect.each([
    { name: "and the app's launcher with it", runtimeBranch: true },
    { name: "and leaves an app launcher that runs only the app", runtimeBranch: false },
  ])(
    "moves a stale recorded launcher to the app's version with no service installed, $name",
    ({ runtimeBranch }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { baseDir, launcher, currentEntry } = yield* fixture({ launcherVersion: "0.0.1" });
        const appShim = `${baseDir}/bin/t3`;
        yield* fs.makeDirectory(`${baseDir}/bin`);
        const appShimBefore = renderCliShim({
          target: { kind: "direct", executable: `${baseDir}/app/t3code`, entry: "bin.mjs" },
          shimPath: appShim,
          t3Home: baseDir,
          runtime: runtimeBranch ? yield* fs.readLink(launcher) : undefined,
        });
        yield* fs.writeFileString(appShim, appShimBefore);
        const output = yield* update(baseDir, {});
        assert.include(output, "Run t3 to get started.");
        assert.equal(yield* readPosixLauncherTarget(launcher), currentEntry);
        assert.equal(yield* fs.readFileString(currentEntry), "old\n");
        const appShimAfter = yield* fs.readFileString(appShim);
        if (runtimeBranch) assert.equal(readCliShimRuntime(appShimAfter), currentEntry);
        else assert.equal(appShimAfter, appShimBefore);
      }),
  );

  it.effect.each([
    { name: "no BUILD", build: undefined },
    { name: "the runtime's BUILD", build: "aaaaaaaaaaaa" },
  ])(
    "exits early when the recorded launcher already points at this version and the release has $name",
    ({ build }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { baseDir, launcher, currentEntry } = yield* fixture({ launcherVersion: version });
        yield* fs.writeFileString(`${baseDir}/runtime/versions/${version}/BUILD`, "aaaaaaaaaaaa\n");
        const requests: string[] = [];
        const output = yield* update(baseDir, build === undefined ? {} : { build }, requests);
        assert.include(output, "already on");
        assert.isFalse(requests.some((url) => url.endsWith(".tar.gz")));
        assert.equal(yield* fs.readLink(launcher), currentEntry);
      }),
  );

  it.effect("replaces a runtime on an older build of the same version", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { baseDir, launcher, currentEntry } = yield* fixture({ launcherVersion: version });
      yield* fs.writeFileString(`${baseDir}/runtime/versions/${version}/BUILD`, "aaaaaaaaaaaa\n");
      const output = yield* update(baseDir, { build: "bbbbbbbbbbbb" });
      assert.equal(yield* fs.readFileString(currentEntry), "new\n");
      assert.equal(yield* readPosixLauncherTarget(launcher), currentEntry);
      assert.include(output, `t3 runtime: ${version} (build bbbbbbbbbbbb)`);
    }),
  );

  const desktopAppFixture = Effect.fnUntraced(function* (baseDir: string, target: CliShimTarget) {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.makeDirectory(`${baseDir}/bin`, { recursive: true });
    yield* fs.writeFileString(
      `${baseDir}/bin/t3`,
      renderCliShim({ target, shimPath: `${baseDir}/bin/t3`, t3Home: baseDir }),
    );
  });

  it.effect.each([
    { name: "reports", inside: false },
    { name: "leaves out, inside the app,", inside: true },
  ])("$name a desktop app on another build that t3 cannot replace", ({ inside }) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { baseDir } = yield* fixture({ launcherVersion: version });
      yield* fs.writeFileString(`${baseDir}/runtime/versions/${version}/BUILD`, "bbbbbbbbbbbb\n");
      const executable = `${baseDir}/app/t3code`;
      yield* fs.makeDirectory(`${baseDir}/app/resources`, { recursive: true });
      yield* fs.writeFileString(executable, "");
      yield* fs.writeFile(
        `${baseDir}/app/resources/app.asar`,
        encodeAsar({
          "package.json": JSON.stringify({ version, t3codeCommitHash: "cccccccccccc" }),
        }),
      );
      yield* desktopAppFixture(baseDir, { kind: "direct", executable, entry: "bin.mjs" });
      if (inside) yield* insideDesktopApp;
      const output = yield* update(baseDir, { build: "bbbbbbbbbbbb" });
      assert.include(output, "already on");
      const note = `Install T3 Code ${version} (build bbbbbbbbbbbb) to bring the desktop app to the same build.`;
      if (inside) assert.notInclude(output, note);
      else assert.include(output, note);
    }),
  );

  it.effect.each(["passwordless", "prompt"] as const)(
    "switches a Debian install using the release AppImage with sudo %s",
    (deb) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { baseDir } = yield* fixture({ launcherVersion: version });
        yield* fs.writeFileString(`${baseDir}/runtime/versions/${version}/BUILD`, "bbbbbbbbbbbb\n");
        const asar = `${baseDir}/app.asar`;
        yield* fs.writeFile(
          asar,
          encodeAsar({
            "package.json": JSON.stringify({ version, t3codeCommitHash: "bbbbbbbbbbbb" }),
          }),
        );
        yield* desktopAppFixture(baseDir, {
          kind: "direct",
          executable: "/opt/t3code/t3code",
          entry: "bin.mjs",
        });
        const appImage = `${baseDir}/Applications/T3-Code.AppImage`;
        const requests: string[] = [];
        const output = yield* update(
          baseDir,
          {
            build: "bbbbbbbbbbbb",
            appAsset: {
              name: "T3-Code-x86_64.AppImage",
              bytes: new TextEncoder().encode("new build"),
            },
            deb,
          },
          requests,
        ).pipe(
          Effect.provideService(
            FileSystem.FileSystem,
            FileSystem.FileSystem.of({
              ...fs,
              open: (file, options) =>
                fs.open(file === "/opt/t3code/resources/app.asar" ? asar : file, options),
              exists: (file) => {
                if (file === "/opt/t3code/t3code") return Effect.succeed(true);
                if (file.startsWith("/proc/sys/kernel/apparmor_")) return Effect.succeed(false);
                return fs.exists(file);
              },
              readFileString: (file) =>
                file === "/usr/share/applications/t3code.desktop"
                  ? Effect.succeed("[Desktop Entry]\nExec=/opt/t3code/t3code %U\nIcon=t3code\n")
                  : fs.readFileString(file),
              copyFile: (from, to) =>
                fs.copyFile(from.startsWith("/usr/share/icons/") ? asar : from, to),
            }),
          ),
          Effect.provideService(
            ChildProcessSpawner.ChildProcessSpawner,
            ChildProcessSpawner.ChildProcessSpawner.of({
              ...(yield* ChildProcessSpawner.ChildProcessSpawner),
              exitCode: (command) =>
                Effect.sync(() => {
                  if (command._tag !== "StandardCommand") throw new Error("unexpected pipeline");
                  assert.equal(command.command, "sudo");
                  assert.deepStrictEqual(command.args, ["-n", "/usr/bin/dpkg", "-r", "t3code"]);
                  return ChildProcessSpawner.ExitCode(0);
                }),
            }),
          ),
        );
        assert.equal(
          requests.some((url) => url.endsWith("/T3-Code-x86_64.AppImage")),
          deb === "passwordless",
        );
        const shim = readCliShimTarget(yield* fs.readFileString(`${baseDir}/bin/t3`));
        if (deb === "prompt") {
          assert.include(output, `sudo -v && t3 update ${version}`);
          assert.isFalse(yield* fs.exists(appImage));
          assert.equal(shim?.kind, "direct");
        } else {
          assert.include(output, `Desktop app: ${version} (build bbbbbbbbbbbb)`);
          assert.equal(yield* fs.readFileString(appImage), "new build");
          assert.deepStrictEqual(shim, { kind: "appimage", appImage, executableName: "t3code" });
        }
      }),
  );

  it.effect(
    "updates the default AppImage without a desktop launcher when t3 and its service are current",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { baseDir, currentEntry } = yield* fixture({ launcherVersion: version });
        const build = "bbbbbbbbbbbb";
        yield* fs.writeFileString(`${baseDir}/runtime/versions/${version}/BUILD`, build);
        const appImage = `${baseDir}/Applications/T3-Code.AppImage`;
        yield* fs.makeDirectory(`${baseDir}/Applications`);
        yield* fs.writeFileString(appImage, "old build", { mode: 0o755 });
        const requests: string[] = [];
        const output = yield* update(
          baseDir,
          {
            build,
            service: {
              supported: true,
              installed: true,
              current: true,
              installedVersion: version,
              installedBaseDir: baseDir,
              unitPath: `${baseDir}/t3code.service`,
              logPath: `${baseDir}/service.log`,
            },
            appImageVersion: "0.1.15-rev.6",
            appAsset: {
              name: "T3-Code-x86_64.AppImage",
              bytes: new TextEncoder().encode("new build"),
            },
          },
          requests,
        );
        assert.include(output, "The desktop app is on 0.1.15-rev.6");
        assert.include(output, `Desktop app: ${version} (build ${build})`);
        assert.isTrue(requests.some((url) => url.endsWith("/SHA256SUMS")));
        assert.isFalse(requests.some((url) => url.endsWith(".tar.gz")));
        assert.equal(yield* fs.readFileString(appImage), "new build");
        assert.equal(yield* fs.readFileString(currentEntry), "old\n");
      }),
  );

  it.effect("replaces an AppImage on another build with the verified release file", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      // A launcher on a newer runtime stays there: only the app had anything to do.
      const { baseDir, launcher } = yield* fixture({ launcherVersion: "99.0.0" });
      const launcherTarget = yield* fs.readLink(launcher);
      yield* fs.writeFileString(`${baseDir}/runtime/versions/${version}/BUILD`, "bbbbbbbbbbbb\n");
      const appImage = `${baseDir}/Apps/T3-Code-x86_64.AppImage`;
      yield* fs.makeDirectory(`${baseDir}/Apps`, { recursive: true });
      yield* fs.writeFileString(appImage, "old build");
      yield* desktopAppFixture(baseDir, { kind: "appimage", appImage, executableName: "t3code" });
      yield* insideDesktopApp;
      const published = new TextEncoder().encode("new build");
      const output = yield* update(baseDir, {
        environment: { T3CODE_CLI_PATH: `${baseDir}/bin/t3`, ELECTRON_RUN_AS_NODE: "1" },
        build: "bbbbbbbbbbbb",
        appAsset: { name: "T3-Code-x86_64.AppImage", bytes: published },
      });
      assert.equal(yield* fs.readFileString(appImage), "new build");
      assert.include(output, `Desktop app: ${version} (build bbbbbbbbbbbb)`);
      assert.equal(yield* fs.readLink(launcher), launcherTarget);
    }),
  );

  // Windows keeps the runtime's old build in both cases; the app must not move ahead of it.
  it.effect.each([
    {
      name: "a service the user did not agree to restart",
      runningFromRuntime: false,
      note: "replacing the runtime stops the background service, so both were left as is",
    },
    {
      name: "a t3 running from that runtime",
      runningFromRuntime: true,
      note: "this t3 runs from the runtime it would replace",
    },
  ])(
    "on Windows, leaves the runtime and app on the older build for $name",
    ({ runningFromRuntime, note }) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const { baseDir, currentEntry } = yield* fixture({ launcherVersion: version });
        yield* fs.writeFileString(`${baseDir}/runtime/versions/${version}/BUILD`, "aaaaaaaaaaaa\n");
        const executable = `${baseDir}/app/T3 Code (Beta).exe`;
        yield* fs.makeDirectory(`${baseDir}/app/resources`, { recursive: true });
        yield* fs.writeFileString(executable, "");
        yield* fs.writeFile(
          `${baseDir}/app/resources/app.asar`,
          encodeAsar({
            "package.json": JSON.stringify({ version, t3codeCommitHash: "aaaaaaaaaaaa" }),
          }),
        );
        const shim = `${baseDir}/bin/t3.cmd`;
        yield* fs.makeDirectory(`${baseDir}/bin`, { recursive: true });
        yield* fs.writeFileString(
          shim,
          renderCliShim({
            target: { kind: "windows", executable, entry: "bin.mjs" },
            shimPath: shim,
            t3Home: baseDir,
          }),
        );
        const unitPath = `${baseDir}/t3code-task.xml`;
        const requests: string[] = [];
        const output = yield* update(
          baseDir,
          {
            platform: "win32",
            build: "bbbbbbbbbbbb",
            assumeYes: false,
            appAsset: {
              name: `T3-Code-${version}-x64.exe`,
              bytes: new TextEncoder().encode("setup"),
            },
            ...(runningFromRuntime
              ? { executablePath: `${baseDir}/runtime/versions/${version}/t3.exe` }
              : {
                  service: {
                    supported: true,
                    installed: true,
                    current: true,
                    installedVersion: version,
                    installedBaseDir: baseDir,
                    unitPath,
                    logPath: unitPath,
                  },
                }),
          },
          requests,
        );
        assert.include(output, note);
        assert.include(
          output,
          "The desktop app was left as is so it stays on the runtime's build.",
        );
        assert.isFalse(requests.some((url) => url.endsWith(".zip") || url.endsWith(".exe")));
        assert.equal(yield* fs.readFileString(currentEntry), "old\n");
      }),
  );

  it.effect("migrates an existing Windows service once even when its version is current", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { baseDir } = yield* fixture({ launcherVersion: version });
      const runtime = pinnedRuntimePaths(yield* Path.Path, baseDir, version, "win32");
      yield* fs.writeFileString(runtime.entryPath, "server");
      const unitPath = `${baseDir}/t3code-task.xml`;
      const plan = {
        baseDir,
        unitPath,
        logPath: unitPath,
        program: [runtime.entryPath, "__service-launcher"],
      };
      yield* fs.writeFileString(
        unitPath,
        BootService.renderBootServiceTask(plan, {
          userId: "PC\theo",
          homeDir: baseDir,
          conhostPath: "conhost.exe",
        }),
      );
      const options = {
        platform: "win32" as const,
        service: {
          supported: true,
          installed: true,
          current: true,
          installedVersion: version,
          installedBaseDir: baseDir,
          unitPath,
          logPath: unitPath,
        },
        install: () =>
          Effect.promise(() => serviceChildProgram(baseDir, version, "win32")).pipe(
            Effect.as(plan),
          ),
      };
      assert.include(yield* update(baseDir, options), "firewall access");
      assert.equal(yield* fs.readFileString(`${baseDir}/runtime/current/t3.exe`), "server");
      assert.notInclude(yield* update(baseDir, options), "firewall access");
    }),
  );

  it.effect("inside the Windows service, says the connection drops before it restarts", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { baseDir } = yield* fixture({ launcherVersion: version });
      const runtime = pinnedRuntimePaths(yield* Path.Path, baseDir, version, "win32");
      yield* fs.writeFileString(runtime.entryPath, "server");
      const unitPath = `${baseDir}/t3code-task.xml`;
      const lines: Array<ReadonlyArray<unknown>> = [];
      const options = {
        platform: "win32" as const,
        // No variable says so; the path of the stable copy does.
        executablePath: `${baseDir}/runtime/current/t3.exe`,
        service: {
          supported: true,
          installed: true,
          current: false,
          installedVersion: "0.0.1",
          installedBaseDir: baseDir,
          unitPath,
          logPath: unitPath,
        },
        install: () =>
          Effect.succeed({
            baseDir,
            unitPath,
            logPath: unitPath,
            program: [runtime.entryPath, "__service-launcher"],
            handedOff: true,
            restart: Effect.map(TestConsole.logLines, (seen) => void lines.push(seen)),
          }),
      };
      yield* update(baseDir, options).pipe(TestClock.withLive);
      assert.equal(lines.length, 1);
      assert.include(String(lines[0]!.at(-1)), "the connection drops here. That is expected");

      const refused = yield* update(baseDir, { ...options, reinstall: true }).pipe(Effect.flip);
      assert.include(refused.message, "which this t3 runs inside");
      assert.equal(lines.length, 1);
    }),
  );

  it.effect("inside the Windows service, updates the app between selecting and restarting", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { baseDir } = yield* fixture({ launcherVersion: version });
      const runtime = pinnedRuntimePaths(yield* Path.Path, baseDir, version, "win32");
      yield* fs.writeFileString(runtime.entryPath, "server");
      yield* fs.writeFileString(`${runtime.versionDir}/BUILD`, "bbbbbbbbbbbb\n");
      const executable = `${baseDir}/app/T3 Code (Beta).exe`;
      yield* fs.makeDirectory(`${baseDir}/app/resources`, { recursive: true });
      yield* fs.writeFileString(executable, "");
      yield* fs.writeFile(
        `${baseDir}/app/resources/app.asar`,
        encodeAsar({
          "package.json": JSON.stringify({ version, t3codeCommitHash: "aaaaaaaaaaaa" }),
        }),
      );
      const shim = `${baseDir}/bin/t3.cmd`;
      yield* fs.makeDirectory(`${baseDir}/bin`, { recursive: true });
      yield* fs.writeFileString(
        shim,
        renderCliShim({
          target: { kind: "windows", executable, entry: "bin.mjs" },
          shimPath: shim,
          t3Home: baseDir,
        }),
      );
      const unitPath = `${baseDir}/t3code-task.xml`;
      const appStarted: Array<string> = [];
      const note = (step: string) =>
        Effect.map(TestConsole.logLines, (lines) => {
          appStarted.push(`${step} ${lines.includes("Updating the desktop app...")}`);
        });
      const run = (executablePath: string) =>
        update(baseDir, {
          platform: "win32",
          build: "bbbbbbbbbbbb",
          executablePath,
          environment: { PATH: "", T3_BOOT_SERVICE_UNIT: "t3code-task.xml" },
          appAsset: {
            name: `T3-Code-${version}-x64.exe`,
            bytes: new TextEncoder().encode("setup"),
          },
          service: {
            supported: true,
            installed: true,
            current: false,
            installedVersion: "0.0.1",
            installedBaseDir: baseDir,
            unitPath,
            logPath: unitPath,
          },
          install: () =>
            Effect.as(note("select"), {
              baseDir,
              unitPath,
              logPath: unitPath,
              program: [runtime.entryPath, "__service-launcher"],
              handedOff: true,
              restart: note("restart"),
            }),
        }).pipe(TestClock.withLive, Effect.exit);
      yield* run(`${baseDir}/runtime/current/t3.exe`);
      assert.deepEqual(appStarted, ["select false", "restart true"]);

      // From the app's own executable, the restart would cut its installer short.
      appStarted.length = 0;
      yield* run(executable);
      assert.deepEqual(appStarted, ["select false", "restart false"]);
    }),
  );

  it.effect("from the app's t3 launcher on Windows, hands the app installer off last", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { baseDir } = yield* fixture({ launcherVersion: version });
      yield* fs.writeFileString(`${baseDir}/runtime/versions/${version}/BUILD`, "bbbbbbbbbbbb\n");
      const windowsRuntime = pinnedRuntimePaths(yield* Path.Path, baseDir, version, "win32");
      yield* fs.writeFileString(windowsRuntime.entryPath, "old\n");
      yield* fs.writeFileString(windowsRuntime.sentinelPath, `${version}\n`);
      const executable = `${baseDir}/app/T3 Code (Beta).exe`;
      yield* fs.makeDirectory(`${baseDir}/app/resources`, { recursive: true });
      yield* fs.writeFileString(executable, "");
      yield* fs.writeFile(
        `${baseDir}/app/resources/app.asar`,
        encodeAsar({
          "package.json": JSON.stringify({ version, t3codeCommitHash: "aaaaaaaaaaaa" }),
        }),
      );
      const shim = `${baseDir}/bin/t3.cmd`;
      yield* fs.makeDirectory(`${baseDir}/bin`, { recursive: true });
      yield* fs.writeFileString(
        shim,
        renderCliShim({
          target: { kind: "windows", executable, entry: "bin.mjs" },
          shimPath: shim,
          t3Home: baseDir,
        }),
      );
      // The launcher runs the app's Electron executable as node, like the app's own runs.
      yield* insideDesktopApp;
      const spawned: Array<ChildProcess.StandardCommand> = [];
      const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
      const spawner = ChildProcessSpawner.make((command) => {
        if (ChildProcess.isStandardCommand(command)) spawned.push(command);
        return delegate.spawn(ChildProcess.make(process.execPath, ["-e", ""]));
      });
      // A .deb kept for a printed `sudo dpkg -i` is swept once old; a recent one may still be wanted.
      const desktopFolders = `${baseDir}/runtime/desktop`;
      for (const name of ["install-stale", "install-recent"]) {
        yield* fs.makeDirectory(`${desktopFolders}/${name}`, { recursive: true });
        yield* fs.writeFileString(`${desktopFolders}/${name}/app.deb`, "deb");
      }
      yield* TestClock.setTime(Duration.toMillis(Duration.days(1)));
      yield* fs.utimes(`${desktopFolders}/install-stale`, 0, 0);
      yield* fs.utimes(`${desktopFolders}/install-recent`, 86_400, 86_400);
      const installerName = `T3-Code-${version}-x64.exe`;
      const output = yield* update(baseDir, {
        platform: "win32",
        build: "bbbbbbbbbbbb",
        executablePath: executable,
        environment: { PATH: "", T3CODE_CLI_PATH: shim },
        appAsset: { name: installerName, bytes: new TextEncoder().encode("setup") },
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner));

      assert.equal(spawned.length, 1);
      const [handoff] = spawned;
      assert.equal(handoff!.command, "cmd.exe");
      assert.deepEqual(handoff!.args, ["/d", "/c", "install.cmd"]);
      assert.isTrue(handoff!.options.detached);
      const folder = handoff!.options.cwd!;
      assert.match(folder, /\/runtime\/desktop\/handoff-[^/]+$/);
      // The installer runs from its file after this t3 exits, and leaves its exit code behind.
      assert.equal(yield* fs.readFileString(`${folder}/${installerName}`), "setup");
      assert.deepEqual((yield* fs.readFileString(`${folder}/install.cmd`)).split("\r\n"), [
        "@echo off",
        `"%~dp0${installerName}" /S`,
        '>"%~dp0result" echo %ERRORLEVEL%',
        `del "%~dp0${installerName}"`,
        "",
      ]);
      assert.isFalse(yield* fs.exists(`${desktopFolders}/install-stale`));
      assert.isTrue(yield* fs.exists(`${desktopFolders}/install-recent`));
      // No re-read of the app, which the installer has not replaced yet.
      assert.notInclude(output, "Desktop app:");
      assert.isTrue(output.endsWith("  The desktop app installer finishes in the background."));
    }),
  );

  it.effect("leaves a recorded launcher on a newer version alone", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { baseDir, launcher } = yield* fixture({ launcherVersion: "99.0.0" });
      const before = yield* fs.readLink(launcher);
      const output = yield* update(baseDir, {});
      assert.include(output, "already on");
      assert.equal(yield* fs.readLink(launcher), before);
    }),
  );

  it.effect("leaves a recorded launcher on a fork revision of this version alone", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { baseDir, launcher } = yield* fixture({ launcherVersion: `${version}-rev.1` });
      const before = yield* fs.readLink(launcher);
      const output = yield* update(baseDir, {});
      assert.include(output, "already on");
      assert.equal(yield* fs.readLink(launcher), before);
    }),
  );

  it.effect("updates to the fork revision of the installed release from the release index", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const { baseDir, launcher } = yield* fixture({ launcherVersion: version });
      const revision = `${version}-rev.1`;
      // Listed after its release, so only version order, not listing order, picks it. An rc tag
      // is not a Stable release, however high.
      yield* update(baseDir, {
        releaseIndex: { tags: [`v${version}`, `v${revision}`, "v99.0.0-rc.1"], served: revision },
      });
      assert.equal(
        yield* readPosixLauncherTarget(launcher),
        pinnedRuntimePaths(path, baseDir, revision, "linux").entryPath,
      );
    }),
  );

  it.effect("refuses to replace a background service on a fork revision with its release", () =>
    Effect.gen(function* () {
      const { baseDir } = yield* fixture({ launcherVersion: version });
      const unitPath = `${baseDir}/t3code.service`;
      const error = yield* update(baseDir, {
        service: {
          supported: true,
          installed: true,
          current: false,
          installedVersion: `${version}-rev.1`,
          installedBaseDir: baseDir,
          unitPath,
          logPath: unitPath,
        },
      }).pipe(Effect.flip);
      assert.include(error.message, `t3@${version} is older than the installed ${version}-rev.1`);
    }),
  );

  it.effect("reinstall downloads again, swaps the runtime and repoints launchers", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { baseDir, launcher, currentEntry } = yield* fixture({ launcherVersion: version });
      const requests: string[] = [];
      yield* update(baseDir, { reinstall: true }, requests);
      assert.isTrue(requests.some((url) => url.endsWith(".tar.gz")));
      assert.equal(yield* fs.readFileString(currentEntry), "new\n");
      assert.equal(yield* readPosixLauncherTarget(launcher), currentEntry);
    }),
  );

  it.effect("reinstall on Windows refuses to replace the runtime it is running from", () =>
    Effect.gen(function* () {
      const { baseDir } = yield* fixture({ launcherVersion: version });
      const error = yield* update(baseDir, {
        reinstall: true,
        platform: "win32",
        executablePath: `${baseDir}/runtime/versions/${version}/t3.exe`,
      }).pipe(Effect.flip);
      assert.include(error.message, "being replaced");
    }),
  );
});
