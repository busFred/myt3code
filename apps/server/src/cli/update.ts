import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  CLI_RELEASE_BASE_URL_ENV,
  CLI_RELEASE_CHANNELS,
  cliReleaseIndexPageUrl,
  cliReleaseChannelOf,
  newestCliReleaseVersion,
  releaseAssetUrl,
  updateFeedFileName,
  type CliReleaseChannel,
  CLI_RELEASE_BUILD_FILE,
  CLI_RELEASE_REPOSITORY,
  cliReleaseAssetUrl,
  parseReleaseBuild,
} from "@t3tools/shared/cliRelease";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";
import * as Prompt from "effect/cli/Prompt";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientError from "effect/http/HttpClientError";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { appImagePath } from "@t3tools/shared/linuxAppImage";
import { compareT3Versions } from "@t3tools/shared/semver";
import * as Exit from "effect/Exit";
import * as BootService from "../cloud/bootService.ts";
import {
  ensurePinnedRuntimeInstalled,
  findPosixLaunchers,
  generatedWindowsShimTarget,
  launcherOwnsVersionsDir,
  isUnpublishedRelease,
  pinnedRuntimePaths,
  PinnedRuntimeInstallError,
  PinnedRuntimePreflightBlockedError,
  pinnedRuntimeVersionsDir,
  prunePinnedRuntimes,
  recordPinnedRuntimeLauncher,
  resolveLauncherPath,
  windowsShimTarget,
  writePosixLauncher,
  downloadVerifiedReleaseAsset,
  type PinnedRuntimeProgress,
  ownedLauncherTarget,
  readRecordedLaunchers,
  repointOwnedLaunchers,
  windowsLauncherScript,
} from "../cloud/pinnedRuntime.ts";
import {
  decodeServiceUnit,
  isExactServiceVersion,
  SERVICE_UNIT_ENV,
} from "../cloud/serviceProtocol.ts";
import { runStagedServicePreflight } from "../cloud/servicePreflight.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { managedUpdateMirror, managedUpdateRefusal } from "../policy/managedUpdates.ts";
import * as ProcessRunner from "../processRunner.ts";
import { isProcessAlive, readPersistedServerRuntimeState } from "../serverRuntimeState.ts";
import { projectLocationFlags, resolveCliAuthConfig } from "./config.ts";
import { followLauncherSymlinks, hostShellWord } from "./invocation.ts";
import { createUpdateProgress } from "./updateProgress.ts";
import * as CliService from "./service.ts";
import { BUILD_COMMIT } from "../buildCommit.ts";
import {
  type DesktopAppPlan,
  canSwitchDebPackage,
  installDesktopApp,
  readDesktopAppHandoffFailures,
  isWindowsAppRunning,
  planDesktopAppUpdate,
  readDesktopAppBuild,
} from "./desktopApp.ts";

import packageJson from "../../package.json" with { type: "json" };

export class CliUpdateError extends Schema.TaggedError<CliUpdateError>()("CliUpdateError", {
  reason: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.reason;
  }
}

const ReleaseIndex = Schema.Array(
  Schema.Struct({
    tag_name: Schema.String,
    draft: Schema.optional(Schema.Boolean),
    prerelease: Schema.optional(Schema.Boolean),
  }),
);
const decodeReleaseIndex = Schema.decodeUnknownEffect(Schema.fromJsonString(ReleaseIndex));

const RELEASE_INDEX_TIMEOUT = Duration.seconds(30);
const RELEASE_INDEX_MAX_PAGES = 10;

const isPinnedRuntimeInstallError = Schema.is(PinnedRuntimeInstallError);

const resolveGithubToken = (
  explicitToken: string | undefined,
  environment: Readonly<Record<string, string | undefined>>,
): string | undefined =>
  explicitToken?.trim() ||
  environment.GH_TOKEN?.trim() ||
  environment.GITHUB_TOKEN?.trim() ||
  undefined;

const buildAuthenticatedUpdateCommand = (input: {
  readonly requestedVersion?: string | undefined;
  readonly channel?: CliReleaseChannel | undefined;
  readonly allowDowngrade?: boolean;
  readonly assumeYes?: boolean;
}): string => {
  const parts = ["t3", "update"];
  if (input.requestedVersion !== undefined) {
    parts.push(input.requestedVersion);
  } else if (input.channel !== undefined) {
    parts.push("--channel", input.channel);
  }
  if (input.allowDowngrade) parts.push("--allow-downgrade");
  if (input.assumeYes) parts.push("--yes");
  parts.push("--github-token", "$(gh auth token)");
  return parts.join(" ");
};

export const resolveNewestVersion = Effect.fn("cli.update.resolve_newest")(function* (
  channel: CliReleaseChannel,
  explicitGithubToken?: string | undefined,
  retryCommand?: string | undefined,
) {
  const httpClient = yield* HttpClient.HttpClient;
  const environment = yield* HostProcess.Environment;
  const githubToken = resolveGithubToken(explicitGithubToken, environment);
  // GitHub includes every asset and release note. Try a short first page for frequent
  // background checks, then restart at page one at full size to avoid skipping releases.
  const recentCount = channel === "nightly" ? 5 : 20;
  for (let page = channel === "preview" ? 1 : 0; page <= RELEASE_INDEX_MAX_PAGES; page += 1) {
    const url = page === 0 ? cliReleaseIndexPageUrl(1, recentCount) : cliReleaseIndexPageUrl(page);
    const request = HttpClientRequest.get(url).pipe(
      HttpClientRequest.setHeader("Accept", "application/vnd.github+json"),
    );
    const authenticatedRequest =
      githubToken === undefined
        ? request
        : HttpClientRequest.setHeader(request, "Authorization", `Bearer ${githubToken}`);
    const body = yield* httpClient.execute(authenticatedRequest).pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.text),
      Effect.mapError((error) => {
        const status =
          HttpClientError.isHttpClientError(error) && error.reason._tag === "StatusCodeError"
            ? error.reason.response.status
            : undefined;
        if (githubToken !== undefined && (status === 401 || status === 403)) {
          return new CliUpdateError({
            reason:
              "GitHub rejected the provided token while listing t3 releases. Check `--github-token` (or GH_TOKEN / GITHUB_TOKEN).",
            cause: error,
          });
        }
        return new CliUpdateError({ reason: "Could not list t3 releases.", cause: error });
      }),
      Effect.timeoutOrElse({
        duration: RELEASE_INDEX_TIMEOUT,
        orElse: () => Effect.fail(new CliUpdateError({ reason: "Timed out listing t3 releases." })),
      }),
    );
    const releases = yield* decodeReleaseIndex(body).pipe(
      Effect.mapError(
        (cause) =>
          new CliUpdateError({ reason: "The t3 release index had an unexpected shape.", cause }),
      ),
    );
    const version = newestCliReleaseVersion(releases, channel, {
      includeDrafts: channel === "preview" && githubToken !== undefined,
    });
    if (version !== undefined) return version;
    if (releases.length === 0) break;
  }
  if (channel === "preview") {
    const command = retryCommand ?? buildAuthenticatedUpdateCommand({ channel: "preview" });
    return yield* new CliUpdateError({
      reason:
        githubToken === undefined
          ? `No published preview release was found. If it's behind auth, run \`${command}\`.`
          : `No preview release was found. Make sure your GitHub token has access to ${CLI_RELEASE_REPOSITORY}.`,
    });
  }
  return yield* new CliUpdateError({ reason: `No published ${channel} release was found.` });
});

/** The version an update mirror's feed file for this platform offers on `channel`. */
export const resolveMirrorVersion = Effect.fn("cli.update.resolve_mirror")(function* (
  mirror: { readonly organization: string; readonly feedUrl: string },
  channel: CliReleaseChannel,
) {
  if (channel === "preview") {
    return yield* new CliUpdateError({
      reason: `${mirror.organization}'s update mirror has no preview builds.`,
    });
  }
  const httpClient = yield* HttpClient.HttpClient;
  const fileName = updateFeedFileName(
    channel === "nightly" ? "nightly" : "latest",
    yield* HostProcess.Platform,
    yield* HostProcess.Architecture,
  );
  const url = releaseAssetUrl(mirror.feedUrl, fileName);
  // Not the URL, whose query can hold the mirror's access token.
  const unreadable = new CliUpdateError({
    reason: `Could not read ${fileName} from ${mirror.organization}'s update mirror.`,
  });
  const body = yield* httpClient.get(url).pipe(
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap((response) => response.text),
    Effect.mapError(() => unreadable),
    Effect.timeoutOrElse({
      duration: RELEASE_INDEX_TIMEOUT,
      orElse: () => Effect.fail(unreadable),
    }),
  );
  const { fromYaml } = yield* Effect.promise(() => import("@t3tools/shared/schemaYaml"));
  const { version } = yield* Schema.decodeEffect(
    fromYaml(Schema.Struct({ version: Schema.String })),
  )(body).pipe(Effect.mapError(() => unreadable));
  if (!isExactServiceVersion(version) || cliReleaseChannelOf(version) !== channel) {
    return yield* unreadable;
  }
  return version;
});

/** The commit release `version` was built from, from its BUILD asset; undefined for older releases. */
export const fetchReleaseBuild = Effect.fn("cli.update.fetch_release_build")(function* (
  version: string,
  releaseBaseUrl: string | undefined,
) {
  const httpClient = yield* HttpClient.HttpClient;
  return yield* httpClient
    .get(cliReleaseAssetUrl(version, CLI_RELEASE_BUILD_FILE, releaseBaseUrl))
    .pipe(
      Effect.flatMap(HttpClientResponse.filterStatusOk),
      Effect.flatMap((response) => response.text),
      Effect.map(parseReleaseBuild),
      Effect.timeout(RELEASE_INDEX_TIMEOUT),
      Effect.orElseSucceed(() => undefined),
    );
});

const RELEASE_CHANGED = "the release changed during the update. Run `t3 update` again.";

const describeBuild = (build: {
  readonly version?: string | undefined;
  readonly build?: string | undefined;
}) => `${build.version ?? "an unknown version"} (build ${build.build ?? "unknown"})`;

/**
 * Only a launcher that already points into this home's `runtime/versions` tree is touched; a
 * plain copy of the executable, or a launcher for some other install, is left alone. It is
 * recorded before it moves, so prune never meets a repointed launcher it does not know about.
 */
export const repointLauncher = Effect.fn("cli.update.repoint_launcher")(function* (input: {
  readonly launchedAs: string | undefined;
  readonly baseDir: string;
  readonly targetEntryPath: string;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  if (input.launchedAs === undefined) return Option.none<string>();
  const versionsDir = pinnedRuntimeVersionsDir(path, input.baseDir);
  const remember = (launcher: string) =>
    recordPinnedRuntimeLauncher({ baseDir: input.baseDir, launcher }).pipe(
      Effect.mapError(
        (cause) =>
          new CliUpdateError({ reason: `Could not record the t3 launcher at ${launcher}.`, cause }),
      ),
    );

  if (platform === "win32") {
    // A shim written through the physical home still belongs to a home named through a junction.
    const realVersionsDir = yield* fs
      .realPath(versionsDir)
      .pipe(Effect.orElseSucceed(() => versionsDir));
    // So does a shim written through a junction to this home.
    const ownsTarget = (candidate: string) =>
      launcherOwnsVersionsDir(path, versionsDir, candidate) ||
      launcherOwnsVersionsDir(path, realVersionsDir, candidate)
        ? Effect.succeed(true)
        : fs.realPath(candidate).pipe(
            Effect.map((real) => launcherOwnsVersionsDir(path, realVersionsDir, real)),
            Effect.orElseSucceed(() => false),
          );
    const repointed: Array<string> = [];
    for (const shimPath of yield* findWindowsShims(input.launchedAs, versionsDir)) {
      const current = yield* fs.readFileString(shimPath).pipe(Effect.option);
      // Only a shim exactly as written; an edited one is the user's own wrapper.
      const quoted = Option.isSome(current) ? generatedWindowsShimTarget(current.value) : undefined;
      if (quoted === undefined || !(yield* ownsTarget(quoted))) continue;
      yield* remember(shimPath);
      yield* fs.writeFileString(shimPath, windowsLauncherScript(input.targetEntryPath)).pipe(
        Effect.mapError(
          (cause) =>
            new CliUpdateError({
              reason: `Could not rewrite the t3 launcher at ${shimPath}.`,
              cause,
            }),
        ),
      );
      repointed.push(shimPath);
    }
    return Option.fromNullishOr(repointed[0]);
  }

  // Keep outer aliases intact. A legacy launcher is the link that points into runtime/versions.
  const legacy = yield* followLauncherSymlinks(input.launchedAs);
  const launchers = yield* findPosixLaunchers({
    launchedAs: legacy?.launcher ?? input.launchedAs,
    versionsDir,
  });
  for (const launcher of launchers) {
    yield* remember(launcher);
    yield* writePosixLauncher({
      launcher,
      executable: input.targetEntryPath,
      exclusive: false,
    }).pipe(
      Effect.mapError(
        (cause) =>
          new CliUpdateError({
            reason: `Could not repoint the t3 launcher at ${launcher}.`,
            cause,
          }),
      ),
    );
  }
  return Option.fromNullishOr(launchers[0]);
});

/** Whether a recorded launcher of this home points at a runtime version older than `version`. */
const hasLauncherOnOlderVersion = Effect.fn("cli.update.has_launcher_on_older_version")(
  function* (input: { readonly baseDir: string; readonly version: string }) {
    const path = yield* Path.Path;
    const versionsDir = pinnedRuntimeVersionsDir(path, input.baseDir);
    for (const launcher of yield* readRecordedLaunchers(input.baseDir)) {
      const target = yield* ownedLauncherTarget(launcher, versionsDir).pipe(
        Effect.orElseSucceed(() => undefined),
      );
      const launcherVersion =
        target === undefined ? undefined : path.relative(versionsDir, target).split(/[\\/]/)[0];
      if (
        launcherVersion !== undefined &&
        isExactServiceVersion(launcherVersion) &&
        compareT3Versions(launcherVersion, input.version) < 0
      ) {
        return true;
      }
    }
    return false;
  },
);

/** Moves every launcher this home owns to the target, warning about any it could not rewrite. */
export const repointRecordedLaunchers = Effect.fn("cli.update.repoint_recorded_launchers")(
  function* (input: { readonly baseDir: string; readonly targetEntryPath: string }) {
    const { repointed, failed } = yield* repointOwnedLaunchers(input);
    for (const { launcher, cause } of failed) {
      yield* Console.warn(`Could not repoint the t3 launcher at ${launcher}: ${cause}`);
    }
    return repointed;
  },
);

/** Windows executables see their own path, so locate the installer shims by matching their target. */
const findWindowsShims = Effect.fn("cli.update.find_windows_shims")(function* (
  executablePath: string,
  versionsDir?: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const environment = yield* HostProcess.Environment;
  const candidates = [
    ...(environment["T3CODE_INSTALL_BIN_DIR"] ? [environment["T3CODE_INSTALL_BIN_DIR"]] : []),
    ...(environment["PATH"] ?? environment["Path"] ?? "").split(";"),
  ]
    .filter((entry) => entry.trim().length > 0)
    .map((directory) => ({
      shimPath: path.join(directory, "t3.cmd"),
      parseTarget: windowsShimTarget,
    }));
  if (versionsDir !== undefined) {
    const recorded = yield* fs
      .readFileString(path.join(path.dirname(versionsDir), "launchers"))
      .pipe(Effect.orElseSucceed(() => ""));
    for (const shimPath of recorded.split(/\r?\n/)) {
      if (path.isAbsolute(shimPath) && path.basename(shimPath).toLowerCase() === "t3.cmd") {
        candidates.push({ shimPath, parseTarget: generatedWindowsShimTarget });
      }
    }
  }
  const shims: Array<string> = [];
  const seen = new Set<string>();
  for (const { shimPath, parseTarget } of candidates) {
    const key = path.resolve(shimPath).toLowerCase();
    if (seen.has(key)) continue;
    const contents = yield* fs.readFileString(shimPath).pipe(Effect.option);
    if (Option.isNone(contents)) continue;
    const target = parseTarget(contents.value);
    if (
      target !== undefined &&
      path.resolve(target).toLowerCase() === path.resolve(executablePath).toLowerCase()
    ) {
      seen.add(key);
      shims.push(shimPath);
    }
  }
  return shims;
});

/** The first of {@link findWindowsShims}: the shim a user most likely ran. */
export const findWindowsShim = (executablePath: string, versionsDir?: string) =>
  findWindowsShims(executablePath, versionsDir).pipe(Effect.map((shims) => shims[0]));

const updateFlags = {
  ...projectLocationFlags,
  channel: Flag.Literals("channel", CLI_RELEASE_CHANNELS).pipe(
    Flag.withDescription(
      "Release channel to follow. Defaults to the channel this t3 was published on.",
    ),
    Flag.optional,
  ),
  allowDowngrade: Flag.Boolean("allow-downgrade").pipe(
    Flag.withDescription("Allow moving to an older version than the one running."),
    Flag.withDefault(false),
  ),
  reinstall: Flag.Boolean("reinstall").pipe(
    Flag.withDescription(
      "Download and verify the target version again even when it is installed, and replace it.",
    ),
    Flag.withDefault(false),
  ),
  yes: Flag.Boolean("yes").pipe(
    Flag.withAlias("y"),
    Flag.withDescription(
      "Restart the background service and update the desktop app without asking. Required from a script, where there is no prompt.",
    ),
    Flag.withDefault(false),
  ),
  githubToken: Flag.String("github-token").pipe(
    Flag.withDescription(
      "GitHub token for listing and downloading unlisted preview releases. Defaults to GH_TOKEN or GITHUB_TOKEN.",
    ),
    Flag.optional,
  ),
};

const versionArgument = Argument.String("version").pipe(
  Argument.withDescription(
    "Exact version to install. Defaults to the newest release on the channel.",
  ),
  Argument.optional,
);

export const updateCommand = Command.make("update", {
  ...updateFlags,
  version: versionArgument,
}).pipe(
  Command.withDescription(
    "Download a newer t3 and switch this machine to it, including the background service when one is installed.",
  ),
  Command.withHandler((flags) =>
    Effect.gen(function* () {
      const logLevel = yield* GlobalFlag.LogLevel;
      const config = yield* resolveCliAuthConfig(flags, logLevel);
      return yield* runUpdate({
        baseDir: config.baseDir,
        logsDir: config.logsDir,
        databasePath: config.dbPath,
        serverRuntimeStatePath: config.serverRuntimeStatePath,
        channel: Option.getOrUndefined(flags.channel),
        requestedVersion: Option.getOrUndefined(flags.version),
        allowDowngrade: flags.allowDowngrade,
        assumeYes: flags.yes,
        githubToken: Option.getOrUndefined(flags.githubToken),
        reinstall: flags.reinstall,
      }).pipe(
        Effect.provide(
          Layer.mergeAll(CliService.layer(config), ProcessRunner.layer, ManagedPolicy.layer),
        ),
      );
    }),
  ),
);

const findForegroundServer = Effect.fn("cli.update.find_foreground_server")(function* (input: {
  readonly serverRuntimeStatePath: string;
  readonly serviceInstalled: boolean;
}) {
  const state = yield* readPersistedServerRuntimeState(input.serverRuntimeStatePath);
  if (Option.isNone(state) || state.value.serviceManaged || !isProcessAlive(state.value.pid)) {
    return undefined;
  }
  if (input.serviceInstalled && (yield* belongsToBootService(state.value.pid))) return undefined;
  return state.value;
});

const belongsToBootService = Effect.fn("cli.update.belongs_to_boot_service")(function* (
  pid: number,
) {
  const platform = yield* HostProcess.Platform;
  const fs = yield* FileSystem.FileSystem;
  const runner = yield* ProcessRunner.ProcessRunner;
  if (platform === "linux") {
    const cgroup = yield* fs.readFileString(`/proc/${pid}/cgroup`).pipe(Effect.option);
    return Option.isSome(cgroup) && cgroup.value.includes("/t3code.service");
  }
  if (platform === "darwin") {
    const parent = yield* runner
      .run({
        command: "ps",
        args: ["-o", "ppid=", "-p", String(pid)],
        timeout: Duration.seconds(5),
      })
      .pipe(Effect.option);
    const ppid = Option.isSome(parent) && parent.value.code === 0 ? parent.value.stdout.trim() : "";
    if (!/^\d+$/.test(ppid)) return false;
    const command = yield* runner
      .run({ command: "ps", args: ["-o", "command=", "-p", ppid], timeout: Duration.seconds(5) })
      .pipe(
        Effect.map((result) => (result.code === 0 ? result.stdout : "")),
        Effect.orElseSucceed(() => ""),
      );
    return /__service-launcher/.test(command);
  }
  return false;
});

interface UpdateInput {
  readonly baseDir: string;
  readonly logsDir: string;
  readonly databasePath: string;
  readonly serverRuntimeStatePath: string;
  readonly channel: CliReleaseChannel | undefined;
  readonly requestedVersion: string | undefined;
  readonly allowDowngrade: boolean;
  readonly assumeYes: boolean;
  readonly githubToken?: string | undefined;
  readonly reinstall?: boolean;
}

interface DeferredRestart {
  restart?: {
    readonly run: Effect.Effect<void, BootService.BootServiceError>;
    readonly version: string;
  };
}

const performUpdate = Effect.fn("cli.update.run")(function* (
  input: UpdateInput,
  deferred: DeferredRestart,
) {
  const reinstall = input.reinstall === true;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const runner = yield* ProcessRunner.ProcessRunner;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const environment = yield* HostProcess.Environment;
  const httpClient = yield* HttpClient.HttpClient;
  const service = yield* BootService.BootService;
  const policy = yield* ManagedPolicy.ManagedPolicy;
  const mirror = managedUpdateMirror(policy.document);
  const githubToken = resolveGithubToken(input.githubToken, environment);

  const currentVersion = packageJson.version;
  const channel = input.channel ?? cliReleaseChannelOf(currentVersion);
  const refusal = managedUpdateRefusal(
    policy.document,
    input.requestedVersion === undefined ? channel : cliReleaseChannelOf(input.requestedVersion),
  );
  if (refusal !== undefined) {
    return yield* new CliUpdateError({ reason: refusal });
  }
  if (input.requestedVersion !== undefined && !isExactServiceVersion(input.requestedVersion)) {
    return yield* new CliUpdateError({
      reason: `'${input.requestedVersion}' is not an exact t3 version.`,
    });
  }
  const retryCommand = buildAuthenticatedUpdateCommand({
    requestedVersion: input.requestedVersion,
    channel: input.channel,
    allowDowngrade: input.allowDowngrade,
    assumeYes: input.assumeYes,
  });
  const progress = createUpdateProgress();
  progress.status("Checking for updates...");
  const targetVersion = yield* (
    input.requestedVersion !== undefined
      ? Effect.succeed(input.requestedVersion)
      : mirror === undefined
        ? resolveNewestVersion(channel, githubToken, retryCommand)
        : resolveMirrorVersion(mirror, channel)
  ).pipe(Effect.ensuring(Effect.sync(progress.finish)));
  const targetChannel = cliReleaseChannelOf(targetVersion);

  const currentChannel = cliReleaseChannelOf(currentVersion);
  if (targetChannel === "preview" && currentChannel !== "preview") {
    yield* Console.log(
      [
        `t3@${targetVersion} is a preview build.`,
        "  Preview builds are cut by maintainers from unreleased branches to exercise the release",
        "  pipeline. They can be broken, receive no fixes, and are never offered as updates; you",
        `  will have to switch back to ${currentChannel} yourself with \`t3 update --channel ${currentChannel} --allow-downgrade\`.`,
      ].join("\n"),
    );
    if (!(process.stdin.isTTY && process.stdout.isTTY)) {
      return yield* new CliUpdateError({
        reason:
          "Refusing to install a preview build without confirmation. Run this from a terminal to confirm, or pass --channel preview from an interactive shell.",
      });
    }
    const confirmed = yield* Prompt.run(
      Prompt.Confirm({ message: "Install the preview build anyway?", initial: false }),
    ).pipe(Effect.catchTags({ QuitError: () => Effect.succeed(false) }));
    if (!confirmed) {
      yield* Console.log("Left as is.");
      return;
    }
  }

  const releaseBaseUrl =
    mirror?.feedUrl ?? (environment[CLI_RELEASE_BASE_URL_ENV]?.trim() || undefined);
  const publishedBuild = yield* fetchReleaseBuild(targetVersion, releaseBaseUrl);

  const status = yield* service.status;
  // Service names are per user, so another home's unit belongs to a different install.
  const servesThisHome = status.installedBaseDir !== undefined && status.otherBaseDir === undefined;
  const serviceInstalled = status.supported && status.installed && servesThisHome;
  const foreground = yield* findForegroundServer({
    serverRuntimeStatePath: input.serverRuntimeStatePath,
    serviceInstalled,
  });
  const serviceVersion = serviceInstalled ? status.installedVersion : undefined;
  const executableCurrent = targetVersion === currentVersion;
  const restartPending = status.problems?.includes("restart-pending") === true;

  const runtimePaths = pinnedRuntimePaths(path, input.baseDir, targetVersion, platform);
  const alreadyOnDisk = yield* fs.readFileString(runtimePaths.sentinelPath).pipe(
    Effect.map((sentinel) => sentinel.trim() === targetVersion),
    Effect.orElseSucceed(() => false),
  );
  const runningFromTarget = launcherOwnsVersionsDir(
    path,
    runtimePaths.versionDir,
    yield* HostProcess.ExecutablePath,
  );
  const runtimeBuild = alreadyOnDisk
    ? ((yield* fs.readFileString(path.join(runtimePaths.versionDir, CLI_RELEASE_BUILD_FILE)).pipe(
        Effect.map(parseReleaseBuild),
        Effect.orElseSucceed(() => undefined),
      )) ?? (runningFromTarget ? BUILD_COMMIT : undefined))
    : undefined;
  // Releases are republished under the same version with new commits; a runtime from before
  // BUILD files existed counts as an older build.
  let rebuilt =
    !reinstall && alreadyOnDisk && publishedBuild !== undefined && runtimeBuild !== publishedBuild;
  // Set when the runtime keeps its old build this run; the app then waits too, never ahead of it.
  let rebuildHeldBack = false;
  const insideService = BootService.runsInsideService({
    path,
    platform,
    baseDir: input.baseDir,
    executablePath: yield* HostProcess.ExecutablePath,
    serviceUnit: environment[SERVICE_UNIT_ENV],
  });
  // Replacing files the service runs from stops it first, and with it a t3 started inside it.
  const stopsItself = insideService && serviceInstalled && alreadyOnDisk;
  if ((reinstall || rebuilt) && platform === "win32" && (runningFromTarget || stopsItself)) {
    if (reinstall) {
      return yield* new CliUpdateError({
        reason: runningFromTarget
          ? `This t3 is running from the t3@${targetVersion} runtime being replaced. Run the reinstall from the desktop app or another t3 version.`
          : `Reinstalling t3@${targetVersion} stops the background service, which this t3 runs inside. Run the reinstall from the desktop app or a terminal outside T3 Code.`,
      });
    }
    yield* Console.log(
      `A newer build of ${targetVersion} is published (build ${publishedBuild}), but this t3 runs ${runningFromTarget ? "from the runtime it would replace" : "inside the background service, which replacing it stops"}. Use T3 Code → Help → Reinstall This Version.`,
    );
    rebuilt = false;
    rebuildHeldBack = true;
  }
  let replace = reinstall || rebuilt;

  const firstWindowsActivation =
    platform === "win32" &&
    serviceInstalled &&
    !(yield* fs.exists(path.join(input.baseDir, "runtime", "current", "t3.exe")));
  const isServiceCurrent = () =>
    !serviceInstalled ||
    (!replace &&
      (!firstWindowsActivation || rebuildHeldBack) &&
      serviceVersion === targetVersion &&
      (executableCurrent ? status.current : (status.problems ?? []).length === 0));
  let serviceCurrent = isServiceCurrent();
  const newestInstalled =
    serviceVersion !== undefined && compareT3Versions(serviceVersion, currentVersion) > 0
      ? serviceVersion
      : currentVersion;
  const serviceProgram = serviceInstalled
    ? yield* fs.readFile(status.unitPath).pipe(
        Effect.map((unit) => BootService.bootServiceProgramOf(decodeServiceUnit(unit))),
        Effect.orElseSucceed(() => undefined),
      )
    : undefined;
  const appPlan = yield* planDesktopAppUpdate({
    baseDir: input.baseDir,
    targetVersion,
    publishedBuild,
    allowDowngrade: input.allowDowngrade,
    releaseBaseUrl,
    serviceProgram: serviceProgram ?? undefined,
  });
  if (appPlan !== undefined) {
    for (const code of yield* readDesktopAppHandoffFailures(input.baseDir)) {
      yield* Console.log(
        `The desktop app installer the last update started in the background failed (exit code ${code}).`,
      );
    }
  }
  const appHeldBackNote =
    "The desktop app was left as is so it stays on the runtime's build. T3 Code → Help → Reinstall This Version moves both.";
  let appStale = appPlan?.decision.action === "install" && !rebuildHeldBack;
  let appNote =
    appPlan?.decision.action === "skip"
      ? appPlan.decision.note
      : appPlan?.decision.action === "install" && rebuildHeldBack
        ? appHeldBackNote
        : undefined;

  // The desktop app's bundled CLI is always on the app's version, so a stale `t3` launcher
  // is the only sign that an installed copy still needs to move.
  const launcherOnOlderVersion =
    executableCurrent &&
    (yield* hasLauncherOnOlderVersion({ baseDir: input.baseDir, version: targetVersion }));
  let launcherStale = launcherOnOlderVersion && serviceCurrent && !replace;
  if (executableCurrent && serviceCurrent && !replace && !launcherStale && !appStale) {
    const build = runtimeBuild === undefined ? "" : `, build ${runtimeBuild}`;
    yield* Console.log(
      serviceVersion !== undefined
        ? `t3 and its background service are already on ${targetVersion} (${targetChannel}${build}).`
        : `t3 is already on ${targetVersion} (${targetChannel}${build}).`,
    );
    if (appNote !== undefined) yield* Console.log(`  ${appNote}`);
    return;
  }
  if (!input.allowDowngrade && compareT3Versions(targetVersion, newestInstalled) < 0) {
    return yield* new CliUpdateError({
      reason: `t3@${targetVersion} is older than the installed ${newestInstalled}. Pass --allow-downgrade to install it anyway.`,
    });
  }

  progress.heading(
    reinstall
      ? `Reinstalling T3 Code ${targetVersion} (${targetChannel}).`
      : rebuilt
        ? `A newer build of ${targetVersion} is published.`
        : executableCurrent && restartPending
          ? `The background service is still running the version before ${targetVersion} (${targetChannel}).`
          : executableCurrent && serviceInstalled && !serviceCurrent
            ? `Updating the background service ${serviceVersion ?? "(unknown version)"} -> ${targetVersion} (${targetChannel}).`
            : executableCurrent && !launcherStale
              ? `Updating the desktop app to ${targetVersion} (${targetChannel}).`
              : alreadyOnDisk
                ? "Switching T3 Code"
                : "Updating T3 Code",
    rebuilt
      ? `build ${runtimeBuild ?? "unknown"} → ${publishedBuild}`
      : executableCurrent || reinstall
        ? ""
        : `${currentVersion} → ${targetVersion}${targetChannel === "stable" ? "" : ` (${targetChannel})`}`,
  );
  const interactive = process.stdin.isTTY && process.stdout.isTTY;
  const confirmUpdate = (message: string) =>
    Prompt.run(Prompt.Confirm({ message, initial: true })).pipe(
      Effect.catchTags({ QuitError: () => Effect.succeed(false) }),
    );
  const describeAppUpdate = (plan: DesktopAppPlan) =>
    Console.log(
      [
        `  The desktop app is on ${describeBuild(plan.current)}; this release is ${targetVersion} (build ${publishedBuild}).${platform === "win32" ? " Its installer closes T3 Code while it runs." : ""}`,
        ...(plan.install?.kind === "deb"
          ? [
              "  This removes the system-wide Debian package and installs an AppImage for your account. It needs your password one last time.",
            ]
          : []),
      ].join("\n"),
    );
  // The answer for the service and the app, when one question covers both.
  let bothConfirmed: boolean | undefined;
  let restartService = false;
  if (serviceInstalled && !serviceCurrent) {
    yield* Console.log(
      "  A background service is installed for this T3 home. Restarting it interrupts anything running in it: agent turns, terminals, remote clients.",
    );
    if (input.assumeYes) {
      restartService = true;
    } else if (interactive && appStale && appPlan !== undefined) {
      yield* describeAppUpdate(appPlan);
      bothConfirmed = yield* confirmUpdate(
        "Restart the service and update the desktop app once the downloads are verified?",
      );
      restartService = bothConfirmed;
    } else if (interactive) {
      restartService = yield* confirmUpdate(
        "Restart the background service once the download is verified?",
      );
    } else {
      yield* Console.log(
        "  Not a terminal, so the service keeps running its current version. Rerun with --yes to restart it now, or run `t3 service restart` later.",
      );
    }
  }
  // Replacing a runtime on Windows stops the service, which the user just declined.
  if (rebuilt && platform === "win32" && serviceInstalled && !restartService) {
    yield* Console.log(
      `  A newer build of ${targetVersion} is published (build ${publishedBuild}), but replacing the runtime stops the background service, so both were left as is. Rerun with --yes when the service can restart.`,
    );
    rebuilt = false;
    rebuildHeldBack = true;
    replace = reinstall;
    serviceCurrent = isServiceCurrent();
    launcherStale = launcherOnOlderVersion && serviceCurrent && !replace;
    if (appStale) appNote = appHeldBackNote;
    appStale = false;
  }
  let updateApp = false;
  if (appStale && appPlan !== undefined) {
    if (bothConfirmed === undefined) yield* describeAppUpdate(appPlan);
    if (input.assumeYes) {
      updateApp = true;
    } else if (interactive) {
      updateApp =
        bothConfirmed ??
        (yield* confirmUpdate("Update the desktop app once its installer is verified?"));
      if (!updateApp) {
        appNote = "The desktop app was left as is. Run `t3 update` again to update it.";
      }
    } else {
      yield* Console.log(
        "  Not a terminal, so the desktop app was left as is. Rerun with --yes to update it.",
      );
    }
  }
  const restartsAroundItself =
    platform === "win32" && insideService && restartService && serviceInstalled && !serviceCurrent;
  if (updateApp && restartsAroundItself && appPlan?.handoff === true) {
    // That installer outlives this t3, but not the service's restart, which would cut it short.
    updateApp = false;
    appNote = "The desktop app was left as is. It downloads this version when you next open it.";
  }
  // Only the app had anything to do here, so the runtime and launchers stay as they are.
  const appOnly = executableCurrent && serviceCurrent && !replace && !launcherStale;
  if (appOnly && !updateApp) {
    yield* Console.log(appNote === undefined ? "Left as is." : `  ${appNote}`);
    return;
  }

  const runtime = yield* ensurePinnedRuntimeInstalled({
    onProgress: progress.report,
    baseDir: input.baseDir,
    version: targetVersion,
    fs,
    path,
    runner,
    httpClient,
    platform,
    arch,
    releaseBaseUrl,
    githubToken: releaseBaseUrl === undefined ? githubToken : undefined,
    requirePublishedRelease: mirror !== undefined,
    replaceExisting: replace,
    aroundReplace:
      platform === "win32"
        ? (swap) =>
            service.withStopped(swap).pipe(
              Effect.mapError((error) =>
                error._tag === "PinnedRuntimeInstallError"
                  ? error
                  : new PinnedRuntimeInstallError({
                      step: "stopping the background service to replace the runtime",
                      cause: error,
                    }),
              ),
            )
        : undefined,
    validate: (runtime) =>
      runStagedServicePreflight({
        runner,
        runtime,
        targetVersion,
        databasePath: input.databasePath,
      }).pipe(
        Effect.catchTags({
          PinnedRuntimeInstallError: (error) =>
            Effect.fail(
              error.exitCode === undefined
                ? error
                : new PinnedRuntimePreflightBlockedError({
                    version: targetVersion,
                    reason: `t3@${targetVersion} could not confirm it supports this database (its check exited with code ${error.exitCode}), so t3 did not switch to it.`,
                  }),
            ),
        }),
      ),
  }).pipe(
    Effect.ensuring(Effect.sync(progress.finish)),
    Effect.catchTags({
      PinnedRuntimePreflightBlockedError: (error) =>
        Effect.fail(new CliUpdateError({ reason: error.reason })),
    }),
    Effect.catchIf(
      (error): error is PinnedRuntimeInstallError =>
        isPinnedRuntimeInstallError(error) &&
        releaseBaseUrl === undefined &&
        githubToken !== undefined &&
        error.downloadHost === "api.github.com" &&
        (error.httpStatus === 401 || error.httpStatus === 403),
      (error) =>
        Effect.fail(
          new CliUpdateError({
            reason:
              "GitHub rejected the provided token while downloading t3. Check `--github-token` (or GH_TOKEN / GITHUB_TOKEN).",
            cause: error,
          }),
        ),
    ),
    Effect.catchIf(isUnpublishedRelease, () => {
      if (mirror !== undefined) {
        return Effect.fail(
          new CliUpdateError({
            reason: `${mirror.organization}'s update mirror has no t3@${targetVersion} for this machine.`,
          }),
        );
      }
      if (githubToken === undefined) {
        return Effect.fail(
          new CliUpdateError({
            reason: `No release archive was found for t3@${targetVersion}. If it's behind auth, run \`${retryCommand}\`.`,
          }),
        );
      }
      return Effect.fail(
        new CliUpdateError({
          reason: `No release archive was found for t3@${targetVersion}. Make sure the release exists and your GitHub token has access to ${CLI_RELEASE_REPOSITORY}.`,
        }),
      );
    }),
  );

  // The release may be republished between the BUILD lookup and the download.
  const installedBuild = yield* fs
    .readFileString(path.join(runtimePaths.versionDir, CLI_RELEASE_BUILD_FILE))
    .pipe(
      Effect.map(parseReleaseBuild),
      Effect.orElseSucceed(() => undefined),
    );
  const releaseChanged =
    publishedBuild !== undefined &&
    installedBuild !== undefined &&
    installedBuild !== publishedBuild;

  // An app-only run would otherwise move launchers on a newer runtime back to this one.
  const launchedAs =
    !appOnly && (yield* HostProcess.IsExecutable) ? yield* resolveLauncherPath : undefined;
  const repointed = yield* repointLauncher({
    launchedAs,
    baseDir: input.baseDir,
    targetEntryPath: runtime.entryPath,
  });

  // Every other launcher moves too, so no two t3 commands run different builds.
  const recordedRepointed = appOnly
    ? false
    : yield* repointRecordedLaunchers({
        baseDir: input.baseDir,
        targetEntryPath: runtime.entryPath,
      });

  // The app's installer closes it; reopen it only when it was open and the service switches now.
  const appStep =
    updateApp && !releaseChanged && appPlan?.install !== undefined && appPlan.fileName !== undefined
      ? runDesktopAppStep({
          plan: { ...appPlan, install: appPlan.install },
          fileName: appPlan.fileName,
          baseDir: input.baseDir,
          targetVersion,
          publishedBuild,
          releaseBaseUrl,
          reopen:
            appPlan.install.kind === "nsis" &&
            appPlan.install.executable !== undefined &&
            !(restartService && insideService) &&
            (yield* isWindowsAppRunning(appPlan.install.executable)),
          onProgress: progress.report,
        }).pipe(Effect.ensuring(Effect.sync(progress.finish)))
      : undefined;
  // Run from the app's own executable on Windows, its installer would close this t3, so it runs last.
  const awaitedAppStep = appPlan?.handoff === true ? undefined : appStep;
  // The installer reopens the app. With the service's version selected before it and the restart
  // after it, the app finds a restart pending and waits instead of offering the same update.
  let appOutcome = restartsAroundItself ? undefined : awaitedAppStep && (yield* awaitedAppStep);

  // Use today's service manager for the target version. Inside the service it hands off to
  // the target CLI, so stopping this process cannot interrupt the switch.
  let servicePlan: BootService.BootServicePlan | undefined;
  if (serviceInstalled && !serviceCurrent) {
    yield* Console.log(
      restartService
        ? "Restarting the background service..."
        : "Updating the background service...",
    );
    if (firstWindowsActivation && restartService) {
      yield* Console.log(
        "  Windows may ask once more for firewall access when the service starts.",
      );
    }
    servicePlan = yield* BootService.BootService.pipe(
      Effect.flatMap((target) =>
        target.install({
          allowDowngrade: input.allowDowngrade,
          start: restartService,
          deferRestart: true,
        }),
      ),
      Effect.provide(
        BootService.layer({
          baseDir: input.baseDir,
          logsDir: input.logsDir,
          cliVersion: targetVersion,
        }),
      ),
      Effect.mapError(
        (error) =>
          new CliUpdateError({
            reason: `t3@${targetVersion} is installed but the background service could not be ${restartService ? "updated" : "pointed at it"}: ${error.message}`,
          }),
      ),
    );
  }

  if (servicePlan?.restart !== undefined) {
    deferred.restart = { run: servicePlan.restart, version: targetVersion };
  }
  if (restartsAroundItself && awaitedAppStep !== undefined) appOutcome = yield* awaitedAppStep;

  // A handed-off service install rewrites the unit later, while the old launcher may be stopped.
  if (servicePlan?.handedOff !== true) {
    // A stopped service's unit still names the launcher runtime it will start.
    const unit = yield* fs
      .readFile(status.unitPath)
      .pipe(Effect.map(decodeServiceUnit), Effect.option);
    // The runtime this t3 runs from is kept as a running process, not by its version.
    yield* prunePinnedRuntimes({
      baseDir: input.baseDir,
      keep: [targetVersion],
      references: Option.toArray(Option.flatMapNullishOr(unit, BootService.bootServiceProgramOf)),
    });
  }

  progress.success(`Installed T3 Code ${targetVersion}`);
  if (appOnly) {
    // Nothing new to run: the runtime and launchers were already current.
  } else if (Option.isSome(repointed) || recordedRepointed) {
    yield* Console.log("  Run t3 to get started.\n");
  } else {
    // Command Prompt and PowerShell share no quoted form, so Windows keeps the bare path.
    const entry =
      platform === "win32" ? runtime.entryPath : hostShellWord(platform, runtime.entryPath);
    yield* Console.log(`  Run ${entry}\n`);
  }
  if (installedBuild !== undefined || publishedBuild !== undefined) {
    yield* Console.log(
      `  t3 runtime: ${describeBuild({ version: targetVersion, build: installedBuild })}`,
    );
  }
  let appFailure: string | undefined;
  if (appOutcome?._tag === "failed") {
    appFailure = appOutcome.reason;
  } else if (appOutcome?._tag === "pending") {
    yield* Console.log(
      `  The desktop app installer needs administrator rights and there is no terminal to ask for a password. To finish, run: ${appOutcome.command}`,
    );
  } else if (appOutcome?._tag === "installed") {
    if (appOutcome.after.version === targetVersion && appOutcome.after.build === publishedBuild) {
      const start =
        appPlan?.install?.kind === "deb"
          ? ". Replaced the Debian package with ~/Applications/T3-Code.AppImage. Quit T3 Code and reopen it from the applications menu."
          : platform === "win32"
            ? ""
            : ". Quit and reopen T3 Code to start it.";
      yield* Console.log(`  Desktop app: ${describeBuild(appOutcome.after)}${start}`);
    } else if (appOutcome.after.version === targetVersion && appOutcome.after.build !== undefined) {
      appFailure = `it reports build ${appOutcome.after.build}, not ${publishedBuild}: ${RELEASE_CHANGED}`;
    } else {
      appFailure = `it still reports ${describeBuild(appOutcome.after)} after installing ${targetVersion} (build ${publishedBuild}).`;
    }
  } else if (updateApp && releaseChanged) {
    yield* Console.log("  The desktop app was left as is, so it does not mix builds.");
  } else if (appPlan?.decision.action === "current") {
    yield* Console.log(`  Desktop app: ${describeBuild(appPlan.current)}`);
  } else if (appNote !== undefined) {
    yield* Console.log(`  ${appNote}`);
  }
  if (servicePlan?.restart !== undefined) {
    // `runUpdate` announces and runs this one last.
  } else if (servicePlan?.handedOff === true) {
    yield* Console.log(
      `  Background service switching to ${targetVersion} outside this session, since this session runs inside it and disconnects when it restarts. Result: ${servicePlan.logPath}`,
    );
  } else if (servicePlan !== undefined && restartService) {
    yield* Console.log(`  Background service restarted on ${targetVersion}`);
  } else if (serviceInstalled && serviceCurrent) {
    yield* Console.log(`  Background service already on ${targetVersion}`);
  } else if (serviceInstalled) {
    // A pending restart means the service already points at serviceVersion but runs an older one.
    const running =
      serviceVersion === undefined
        ? "an unknown version"
        : restartPending
          ? `the version before ${serviceVersion}`
          : serviceVersion;
    yield* Console.log(
      `  Background service still running ${running}. Run \`t3 service restart\` when you are ready to switch it to ${targetVersion}.`,
    );
  } else if (status.installed && status.installedBaseDir === undefined) {
    yield* Console.log(
      `  A background service definition was found, but its T3 home could not be determined, so it was left unchanged. Check ${status.unitPath}.`,
    );
  } else if (status.installed && !servesThisHome) {
    yield* Console.log(
      `  The background service serves ${status.installedBaseDir} and was left unchanged.`,
    );
  }
  if (foreground !== undefined) {
    yield* Console.log(
      `  A server started by hand is still running at ${foreground.origin} (pid ${foreground.pid}). Stop it and start it again to pick up ${targetVersion}.`,
    );
  }
  if (releaseChanged) {
    return yield* new CliUpdateError({
      reason: `t3@${targetVersion} installed build ${installedBuild}, not the ${publishedBuild} it looked up: ${RELEASE_CHANGED}`,
    });
  }
  if (appPlan?.handoff === true && appStep !== undefined) {
    const handoff = yield* appStep;
    if (handoff._tag === "failed") {
      appFailure = handoff.reason;
    } else {
      yield* Console.log(
        handoff.reopen
          ? "  The desktop app installer is running in the background; T3 Code reopens when it's done."
          : "  The desktop app installer finishes in the background.",
      );
    }
  }
  if (appFailure !== undefined) {
    return yield* new CliUpdateError({
      reason: `t3@${targetVersion} is installed, but the desktop app was not updated: ${appFailure} Run \`t3 update\` again to retry the app.`,
    });
  }
});

/** Time for the last line to leave this process: Windows writes to pipes asynchronously. */
const RESTART_NOTICE_DELAY = Duration.seconds(2);

export const runUpdate = Effect.fnUntraced(function* (input: UpdateInput) {
  const deferred: DeferredRestart = {};
  const outcome = yield* performUpdate(input, deferred).pipe(Effect.exit);
  const { restart } = deferred;
  if (restart === undefined) return yield* outcome;
  // Nothing after the restart is sure to run or to be read, so everything else comes first.
  const failure = Exit.findErrorOption(outcome);
  if (Option.isSome(failure)) yield* Console.log(`  ${failure.value.message}`);
  yield* Console.log(
    `  Restarting the background service on ${restart.version} now. This command runs inside it, so the connection drops here. That is expected: T3 Code is back within about two minutes, and this update needs no retry.`,
  );
  yield* Effect.sleep(RESTART_NOTICE_DELAY);
  yield* restart.run.pipe(
    Effect.mapError(
      (error) =>
        new CliUpdateError({
          reason: `t3@${restart.version} is installed but the background service could not be restarted: ${error.message}`,
        }),
    ),
  );
  return yield* outcome;
});

const runDesktopAppStep = Effect.fn("cli.update.desktop_app")(
  function* (input: {
    readonly plan: DesktopAppPlan & { readonly install: NonNullable<DesktopAppPlan["install"]> };
    readonly fileName: string;
    readonly baseDir: string;
    readonly targetVersion: string;
    readonly publishedBuild: string | undefined;
    readonly releaseBaseUrl: string | undefined;
    readonly reopen: boolean;
    readonly onProgress: (progress: PinnedRuntimeProgress) => void;
  }) {
    const { plan } = input;
    yield* Console.log("Updating the desktop app...");
    const checksum = plan.checksum;
    if (checksum === undefined) {
      return {
        _tag: "failed",
        reason: "the release lists no checksum for its installer.",
      } as const;
    }
    if (plan.install.kind === "deb" && !(yield* canSwitchDebPackage)) {
      const downgrade =
        plan.current.version !== undefined &&
        compareT3Versions(plan.current.version, input.targetVersion) > 0;
      return {
        _tag: "pending",
        command: `sudo -v && t3 update ${hostShellWord("linux", input.targetVersion)} --base-dir ${hostShellWord("linux", input.baseDir)} --yes${downgrade ? " --allow-downgrade" : ""}`,
      } as const;
    }
    const installer = yield* downloadVerifiedReleaseAsset({
      httpClient: yield* HttpClient.HttpClient,
      version: input.targetVersion,
      fileName: input.fileName,
      expected: checksum,
      releaseBaseUrl: input.releaseBaseUrl,
      label: "desktop app installer",
      onProgress: input.onProgress,
    });
    yield* installDesktopApp({
      install: plan.install,
      installer,
      fileName: input.fileName,
      baseDir: input.baseDir,
      reopen: input.reopen,
      handoff: plan.handoff,
    });
    // The installer is still running and closes this t3 when it replaces the app.
    if (plan.handoff) return { _tag: "handedOff", reopen: input.reopen } as const;
    const installed =
      plan.install.kind === "deb"
        ? { kind: "appimage" as const, appImage: yield* appImagePath }
        : plan.install;
    const after = yield* readDesktopAppBuild(installed, {
      checksum,
      targetVersion: input.targetVersion,
      publishedBuild: input.publishedBuild,
    });
    return { _tag: "installed", after } as const;
  },
  Effect.catchTags({
    PinnedRuntimeInstallError: (error) =>
      Effect.succeed({
        _tag: "failed",
        reason: error.step.endsWith("checksum")
          ? `its installer did not match the release checksum; ${RELEASE_CHANGED}`
          : `could not finish ${error.step}.`,
      } as const),
    DesktopAppUpdateError: (error) =>
      Effect.succeed({ _tag: "failed", reason: error.reason } as const),
  }),
);
