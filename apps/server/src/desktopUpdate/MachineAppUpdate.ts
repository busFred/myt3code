import {
  type DesktopAppReport,
  type DesktopAppUpdateEvent,
  DesktopAppUpdateFailedError,
  type DesktopAppUpdateStage,
} from "@t3tools/contracts/desktopAppUpdate";
import {
  CLI_RELEASE_BASE_URL_ENV,
  cliReleaseChannelOf,
  desktopUpdateChannelOf,
} from "@t3tools/shared/cliRelease";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { compareT3Versions } from "@t3tools/shared/semver";
import * as Cause from "effect/Cause";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpClient from "effect/http/HttpClient";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import packageJson from "../../package.json" with { type: "json" };
import {
  type DesktopAppBuild,
  type DesktopAppInstall,
  findWindowsApp,
  installDesktopApp,
  locateDesktopApp,
  planDesktopAppUpdate,
  readDesktopAppBuild,
  readInstalledAppBuild,
} from "../cli/desktopApp.ts";
import { fetchReleaseBuild } from "../cli/update.ts";
import { bootServiceProgramOf, bootServiceUnitPath } from "../cloud/bootService.ts";
import { downloadVerifiedReleaseAsset, launcherOwnsVersionsDir } from "../cloud/pinnedRuntime.ts";
import * as ServerSelfUpdate from "../cloud/selfUpdate.ts";
import * as ServiceLauncherClient from "../cloud/serviceLauncherClient.ts";
import { decodeServiceUnit } from "../cloud/serviceProtocol.ts";
import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { managedUpdateMirror, managedUpdateRefusal } from "../policy/managedUpdates.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as DesktopAppControl from "./DesktopAppControl.ts";

/** A Windows installer can take minutes while Defender scans it, and the app starts after it. */
const REOPEN_TIMEOUT = Duration.minutes(5);
const REOPEN_POLL = Schedule.spaced(Duration.seconds(1));

/**
 * The desktop app installed on this background service's machine. It is only ever brought to the
 * version this server runs, so a client asks for "the update" and never names one.
 */
export class MachineAppUpdate extends Context.Service<
  MachineAppUpdate,
  {
    /** Null where there is no desktop app, or this server has nothing to do with it. */
    readonly report: Effect.Effect<DesktopAppReport | null>;
    /** Joins the update that is running, if one is. It goes on when nobody listens any more. */
    readonly update: Stream.Stream<DesktopAppUpdateEvent, DesktopAppUpdateFailedError>;
  }
>()("t3/desktopUpdate/MachineAppUpdate") {}

type JobState =
  | DesktopAppUpdateEvent
  | { readonly type: "failed"; readonly error: DesktopAppUpdateFailedError };

const fail = (reason: string) => new DesktopAppUpdateFailedError({ reason });

export const make = Effect.fn("desktopUpdate.machineAppUpdate.make")(function* (
  serverVersion: string = packageJson.version,
) {
  const config = yield* ServerConfig.ServerConfig;
  const launcher = yield* ServiceLauncherClient.ServiceLauncherClient;
  const selfUpdate = yield* ServerSelfUpdate.ServerSelfUpdate;
  const control = yield* DesktopAppControl.DesktopAppControl;
  const policy = yield* ManagedPolicy.ManagedPolicy;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const httpClient = yield* HttpClient.HttpClient;
  const scope = yield* Scope.Scope;
  const context = yield* Effect.context<
    | FileSystem.FileSystem
    | Path.Path
    | ProcessRunner.ProcessRunner
    | ChildProcessSpawner.ChildProcessSpawner
    | HttpClient.HttpClient
  >();

  const channel = cliReleaseChannelOf(serverVersion);
  const available = launcher.managed && config.devUrl === undefined && channel !== "preview";
  const releaseBaseUrl =
    managedUpdateMirror(policy.document)?.feedUrl ??
    Option.getOrUndefined(yield* Config.String(CLI_RELEASE_BASE_URL_ENV).pipe(Config.option));

  const isBehind = (version: string) => compareT3Versions(version, serverVersion) < 0;

  const fileOf = (app: DesktopAppInstall) =>
    app.kind === "appimage"
      ? app.appImage
      : app.kind === "other"
        ? app.asar
        : path.join(app.installDir, "resources", "app.asar");

  // Reading an AppImage mounts it, and every client that connects asks.
  const lastRead = yield* Ref.make(Option.none<{ key: string; build: DesktopAppBuild }>());
  const readInstalled = Effect.fn("MachineAppUpdate.readInstalled")(function* (
    app: DesktopAppInstall,
  ) {
    const file = fileOf(app);
    const info = yield* fs.stat(file).pipe(Effect.option);
    const key = Option.match(info, {
      onNone: () => undefined,
      onSome: ({ size, mtime, ino }) =>
        `${file}:${size}:${Option.getOrUndefined(mtime)?.getTime() ?? ""}:${Option.getOrElse(ino, () => 0)}`,
    });
    const known = yield* Ref.get(lastRead);
    if (key !== undefined && Option.isSome(known) && known.value.key === key) {
      return known.value.build;
    }
    const build = yield* readInstalledAppBuild(app);
    if (key !== undefined && build.version !== undefined) {
      yield* Ref.set(lastRead, Option.some({ key, build }));
    }
    return build;
  });

  const readServiceProgram = Effect.gen(function* () {
    const unitPath = yield* bootServiceUnitPath();
    if (unitPath === undefined) return undefined;
    const unit = yield* fs.readFile(unitPath).pipe(Effect.map(decodeServiceUnit), Effect.option);
    return Option.getOrUndefined(Option.flatMapNullishOr(unit, bootServiceProgramOf));
  });

  /** Why nobody can update this app from elsewhere, and what to do on its machine instead. */
  const byHandReason = Effect.fn("MachineAppUpdate.byHandReason")(function* (
    app: DesktopAppInstall,
    presence: DesktopAppControl.DesktopAppPresence,
    version: string | undefined,
  ) {
    const refusal = managedUpdateRefusal(policy.document, channel);
    if (refusal !== undefined) return refusal;
    if (app.kind === "deb") {
      return "needs your password there one last time. Run t3 update in a terminal there";
    }
    if (app.kind === "other") return "can't be updated from here. Install the new version there";
    if (version === undefined) return "its version could not be read. Update it there";
    if (desktopUpdateChannelOf(version) !== desktopUpdateChannelOf(serverVersion)) {
      return "follows another update track. Change it there";
    }
    if (presence._tag === "open" && presence.refuses !== undefined) {
      return `can't update itself: ${presence.refuses.replace(/\.$/, "")}`;
    }
    if (app.kind !== "nsis" || !isBehind(version)) return undefined;
    const program = yield* readServiceProgram;
    if (program !== undefined && launcherOwnsVersionsDir(path, app.installDir, program)) {
      return "the background service runs from its folder. Install the new version there";
    }
    // Its installer closes whatever runs from the folder, so only an app that is surely closed,
    // or one that can be asked to close itself, may be updated.
    if (presence._tag === "open") return undefined;
    if (presence._tag === "silent") return "is open there. Restart it there to update it";
    const running =
      app.executable === undefined ? undefined : yield* findWindowsApp(app.executable);
    if (running === true) return "is open there. Restart it there to update it";
    return running === undefined ? "may be open there. Update it there" : undefined;
  });

  const look = Effect.fn("MachineAppUpdate.look")(function* () {
    const app = yield* locateDesktopApp(config.baseDir);
    if (app === undefined) return undefined;
    const presence: DesktopAppControl.DesktopAppPresence =
      app.kind === "other" ? { _tag: "closed" } : yield* control.presence;
    const installed = yield* readInstalled(app);
    const version = presence._tag === "open" ? presence.version : installed.version;
    const byHand = yield* byHandReason(app, presence, version);
    return { app, presence, version, byHand };
  });

  const askOpenApp = Effect.fn("MachineAppUpdate.askOpenApp")(function* (
    app: DesktopAppInstall,
    enter: (stage: DesktopAppUpdateStage) => Effect.Effect<void>,
  ) {
    yield* control.requestUpdate(enter("restarting"));
    const updated = (presence: DesktopAppControl.DesktopAppPresence) =>
      presence._tag === "open" && !isBehind(presence.version);
    // The old app can answer while it quits, and once more when its installer is slow.
    const back = yield* control.presence.pipe(
      Effect.repeat({ until: updated, schedule: REOPEN_POLL }),
      Effect.timeoutOption(REOPEN_TIMEOUT),
    );
    if (Option.isSome(back) && back.value._tag === "open") {
      return { type: "complete", version: back.value.version } as const;
    }
    const presence = yield* control.presence;
    if (presence._tag === "open") {
      return yield* fail(
        `T3 Code there restarted, but is still on ${presence.version}. Update it there.`,
      );
    }
    const { version } = yield* readInstalled(app);
    if (version === undefined || isBehind(version)) {
      return yield* fail("T3 Code there closed to update and did not come back. Open it there.");
    }
    return {
      type: "complete",
      version,
      note: "it was updated but did not reopen. Open T3 Code there",
    } as const;
  });

  const installOverClosedApp = Effect.fn("MachineAppUpdate.installOverClosedApp")(function* (
    app: DesktopAppInstall,
    enter: (stage: DesktopAppUpdateStage) => Effect.Effect<void>,
  ) {
    const publishedBuild = yield* fetchReleaseBuild(serverVersion, releaseBaseUrl);
    if (publishedBuild === undefined) {
      return yield* fail(
        `Could not read the release ${serverVersion} from there. Try again later.`,
      );
    }
    const plan = yield* planDesktopAppUpdate({
      baseDir: config.baseDir,
      targetVersion: serverVersion,
      publishedBuild,
      allowDowngrade: false,
      releaseBaseUrl,
      serviceProgram: yield* readServiceProgram,
    });
    if (plan?.decision.action === "current") {
      return { type: "complete", version: serverVersion } as const;
    }
    if (
      plan === undefined ||
      plan.decision.action === "skip" ||
      plan.handoff ||
      plan.install === undefined ||
      plan.install.kind === "deb" ||
      plan.fileName === undefined ||
      plan.checksum === undefined
    ) {
      return yield* fail(
        plan?.decision.action === "skip"
          ? plan.decision.note
          : "The desktop app there can't be updated from here.",
      );
    }
    const installer = yield* downloadVerifiedReleaseAsset({
      httpClient,
      version: serverVersion,
      fileName: plan.fileName,
      expected: plan.checksum,
      releaseBaseUrl,
      label: "desktop app",
    }).pipe(
      Effect.mapError((error) =>
        fail(
          error.step.endsWith("checksum")
            ? "The download did not match the release's checksum, so nothing was changed."
            : `Could not finish ${error.step}.`,
        ),
      ),
    );
    // The download takes long enough for someone to open, update, move or remove the app.
    const now = yield* look();
    if (now === undefined) return yield* fail("The desktop app there was removed meanwhile.");
    if (now.version !== undefined && !isBehind(now.version)) {
      return { type: "complete", version: now.version } as const;
    }
    if (now.byHand !== undefined) return yield* fail(`The app ${now.byHand}.`);
    if (now.presence._tag === "open") return yield* askOpenApp(now.app, enter);
    if (now.app.kind !== app.kind || fileOf(now.app) !== fileOf(app)) {
      return yield* fail("The desktop app there was moved meanwhile. Try again.");
    }
    yield* installDesktopApp({
      install: plan.install,
      installer,
      fileName: plan.fileName,
      baseDir: config.baseDir,
      reopen: false,
      handoff: false,
    }).pipe(Effect.mapError((error) => fail(error.reason)));
    const after = yield* readDesktopAppBuild(app, {
      checksum: plan.checksum,
      targetVersion: serverVersion,
      publishedBuild,
    });
    if (after.version !== serverVersion || after.build !== publishedBuild) {
      return yield* fail(
        `The app still reports ${after.version ?? "an unknown version"} after the install.`,
      );
    }
    return {
      type: "complete",
      version: serverVersion,
      // Only an AppImage: its file can change while an older app that can't be asked runs from it.
      ...(now.presence._tag === "silent" ? { note: "quit and reopen T3 Code there" } : {}),
    } as const;
  });

  const run = Effect.fn("MachineAppUpdate.run")(function* (
    enter: (stage: DesktopAppUpdateStage) => Effect.Effect<void>,
  ) {
    const found = available ? yield* look() : undefined;
    if (found === undefined) return yield* fail("There is no desktop app to update there.");
    if (found.version !== undefined && !isBehind(found.version)) {
      return { type: "complete", version: found.version } as const;
    }
    if (found.byHand !== undefined) return yield* fail(`The app ${found.byHand}.`);
    yield* Effect.logInfo("Updating the desktop app on this machine.", {
      from: found.version,
      to: serverVersion,
      open: found.presence._tag,
      platform,
    });
    return found.presence._tag === "open"
      ? yield* askOpenApp(found.app, enter)
      : yield* installOverClosedApp(found.app, enter);
  });

  const job = yield* Ref.make(Option.none<SubscriptionRef.SubscriptionRef<JobState>>());
  const starting = yield* Semaphore.make(1);
  const joinOrStart = starting.withPermits(1)(
    Effect.gen(function* () {
      const running = yield* Ref.get(job);
      if (Option.isSome(running)) return running.value;
      const state = yield* SubscriptionRef.make<JobState>({ type: "progress", stage: "updating" });
      yield* Ref.set(job, Option.some(state));
      yield* selfUpdate
        .exclusive(run((stage) => SubscriptionRef.set(state, { type: "progress", stage })))
        .pipe(
          Effect.provideContext(context),
          Effect.catchTags({
            ServerSelfUpdateError: (error) => Effect.fail(fail(error.reason)),
          }),
          Effect.catchCause((cause) =>
            Option.match(Cause.findErrorOption(cause), {
              onSome: (error) => Effect.fail(error),
              onNone: () =>
                Effect.logError("The desktop app update failed unexpectedly.", cause).pipe(
                  Effect.andThen(Effect.fail(fail("The update stopped unexpectedly. Try again."))),
                ),
            }),
          ),
          Effect.result,
          Effect.flatMap((result) =>
            SubscriptionRef.set(
              state,
              Result.isSuccess(result) ? result.success : { type: "failed", error: result.failure },
            ),
          ),
          Effect.ensuring(Ref.set(job, Option.none())),
          Effect.forkIn(scope),
        );
      return state;
    }),
  );

  return MachineAppUpdate.of({
    report: Effect.gen(function* () {
      const found = available ? yield* look() : undefined;
      if (found === undefined) return null;
      return {
        version: found.version ?? null,
        open: found.presence._tag !== "closed",
        ...(found.byHand === undefined ? {} : { byHand: found.byHand }),
      };
    }).pipe(Effect.provideContext(context), Effect.withSpan("MachineAppUpdate.report")),
    update: Stream.unwrap(Effect.map(joinOrStart, SubscriptionRef.changes)).pipe(
      Stream.takeUntil((state) => state.type !== "progress"),
      Stream.mapEffect((state) =>
        state.type === "failed" ? Effect.fail(state.error) : Effect.succeed(state),
      ),
    ),
  });
});

export const layer = Layer.effect(MachineAppUpdate, make()).pipe(
  Layer.provide(DesktopAppControl.layer),
  Layer.provide(ProcessRunner.layer),
);
