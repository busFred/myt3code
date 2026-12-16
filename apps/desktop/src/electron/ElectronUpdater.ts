import { desktopAppAssetFileName } from "@t3tools/shared/cliRelease";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { AppImageSetupError, switchToAppImage } from "@t3tools/shared/linuxAppImage";
import * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type { ChildProcessSpawner } from "effect/process";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import { msg } from "gt-i18n";
import { m } from "../i18n/messages.ts";
import { compareT3Versions } from "@t3tools/shared/semver";
import * as Electron from "electron";
import {
  AppImageUpdater,
  AppUpdater,
  autoUpdater,
  DebUpdater,
  MacUpdater,
} from "electron-updater";

type AutoUpdater = typeof autoUpdater;
type SpawnLog = (cmd: string, args?: Array<string>, ...rest: Array<unknown>) => Promise<boolean>;

// Electron holds the AppImage runtime's keepalive pipe and some files without O_CLOEXEC; a
// relaunched AppImage inherits them, so old runtimes and FUSE mounts never exit. bash (AppRun
// already needs it; dash cannot close multi-digit fds) closes them before exec'ing the AppImage.
// -p skips BASH_ENV and exported functions in the helper only; the AppImage still receives both.
const CLOSE_INHERITED_FDS =
  'for fd in /proc/self/fd/*; do fd=${fd##*/}; case $fd in *[!0-9]*|[012]) ;; *) eval "exec $fd>&-" ;; esac; done';

const relaunchWithoutInheritedDescriptors = (updater: AppImageUpdater) => {
  const spawnLog = (AppImageUpdater.prototype as unknown as { spawnLog: SpawnLog }).spawnLog;
  (updater as unknown as { spawnLog: SpawnLog }).spawnLog = function (cmd, args = [], ...rest) {
    return spawnLog.call(
      this,
      "bash",
      ["-p", "-c", `${CLOSE_INHERITED_FDS}; exec "$@"`, cmd, cmd, ...args],
      ...rest,
    );
  };
};

// AppImageUpdater requires a running AppImage for differential updates. Keep the .deb
// provider and its checksummed download cache, selecting the full image from the same feed.
const downloadAppImage = (updater: DebUpdater, arch: string) => {
  updater["doDownloadUpdate"] = async (downloadUpdateOptions) => {
    const { info, provider } = downloadUpdateOptions.updateInfoAndProvider;
    const name = desktopAppAssetFileName(info.version, "appimage", arch);
    const fileInfo = provider
      .resolveFiles(info)
      .find((file) => file.url.pathname.split("/").at(-1) === name);
    if (!fileInfo?.info.sha512)
      throw new Error("No AppImage with a SHA-512 checksum in the update feed.");
    return updater["executeDownload"]({
      fileExtension: "AppImage",
      fileInfo,
      downloadUpdateOptions,
      task: (file, options) => provider["executor"].download(fileInfo.url, file, options),
    });
  };
};

const installAppImage = Effect.fn("ElectronUpdater.installAppImage")(function* (
  updater: DebUpdater,
  isSilent: boolean,
  isForceRunAfter: boolean,
  t3Home: string | undefined,
) {
  const download = updater["downloadedUpdateHelper"];
  if (!download?.file || !download.downloadedFileInfo?.sha512) {
    return yield* new AppImageSetupError({
      reason: m(msg("No verified AppImage is ready to install.")),
    });
  }
  const fs = yield* FileSystem.FileSystem;
  const file = download.file;
  // A cancelled password prompt keeps the verified download for the retry.
  const image = yield* switchToAppImage(file, "pkexec", t3Home).pipe(
    Effect.tap(() => fs.remove(file, { force: true }).pipe(Effect.ignore)),
  );
  if (isForceRunAfter) {
    // Wait for the old app to release its single-instance lock. Its relaunch helper
    // was removed with the package.
    yield* Effect.tryPromise({
      try: () =>
        updater["spawnLog"](
          "/bin/bash",
          [
            "-p",
            "-c",
            `${CLOSE_INHERITED_FDS}; /usr/bin/tail --pid="$1" -f /dev/null; exec "$2"`,
            "t3",
            String(process.pid),
            image,
          ],
          { ...process.env, APPIMAGE_SILENT_INSTALL: "true" },
        ),
      catch: (cause) =>
        new AppImageSetupError({
          reason: m(msg("The AppImage was installed. Open T3 Code from the applications menu.")),
          cause,
        }),
    });
  }
  updater["doInstall"] = () => true;
  updater.quitAndInstall(isSilent, isForceRunAfter);
});

export type ElectronUpdaterFeedUrl = Parameters<AutoUpdater["setFeedURL"]>[0];

export class ElectronUpdaterCheckForUpdatesError extends Schema.TaggedError<ElectronUpdaterCheckForUpdatesError>()(
  "ElectronUpdaterCheckForUpdatesError",
  {
    channel: Schema.NullOr(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Electron updater failed to check for updates on channel ${this.channel ?? "default"}.`;
  }
}

export class ElectronUpdaterDownloadUpdateError extends Schema.TaggedError<ElectronUpdaterDownloadUpdateError>()(
  "ElectronUpdaterDownloadUpdateError",
  {
    channel: Schema.NullOr(Schema.String),
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Electron updater failed to download the update on channel ${this.channel ?? "default"}.`;
  }
}

export class ElectronUpdaterQuitAndInstallError extends Schema.TaggedError<ElectronUpdaterQuitAndInstallError>()(
  "ElectronUpdaterQuitAndInstallError",
  {
    channel: Schema.NullOr(Schema.String),
    isSilent: Schema.Boolean,
    isForceRunAfter: Schema.Boolean,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `Electron updater failed to quit and install the update on channel ${this.channel ?? "default"} (silent: ${this.isSilent}, force run after: ${this.isForceRunAfter}).`;
  }
}

export const ElectronUpdaterError = Schema.Union([
  ElectronUpdaterCheckForUpdatesError,
  ElectronUpdaterDownloadUpdateError,
  ElectronUpdaterQuitAndInstallError,
]);
export type ElectronUpdaterError = typeof ElectronUpdaterError.Type;

export class ElectronUpdater extends Context.Service<
  ElectronUpdater,
  {
    readonly setFeedURL: (options: ElectronUpdaterFeedUrl) => Effect.Effect<void>;
    readonly setAutoDownload: (value: boolean) => Effect.Effect<void>;
    readonly setAutoInstallOnAppQuit: (value: boolean) => Effect.Effect<void>;
    readonly setChannel: (channel: string) => Effect.Effect<void>;
    readonly setAllowPrerelease: (value: boolean) => Effect.Effect<void>;
    readonly allowDowngrade: Effect.Effect<boolean>;
    readonly setAllowDowngrade: (value: boolean) => Effect.Effect<void>;
    /** electron-updater treats the running version as no update; a reinstall needs it offered. */
    readonly setAcceptSameVersion: (value: boolean) => Effect.Effect<void>;
    readonly setFullChangelog: (value: boolean) => Effect.Effect<void>;
    readonly setDisableDifferentialDownload: (value: boolean) => Effect.Effect<void>;
    readonly checkForUpdates: (
      manualInstall: boolean,
    ) => Effect.Effect<void, ElectronUpdaterCheckForUpdatesError>;
    readonly downloadUpdate: Effect.Effect<void, ElectronUpdaterDownloadUpdateError>;
    readonly prepareInstall: Effect.Effect<void, ElectronUpdaterQuitAndInstallError>;
    readonly quitAndInstall: (options: {
      readonly isSilent: boolean;
      readonly isForceRunAfter: boolean;
      /** The T3 home whose `bin/t3` follows a .deb install to its AppImage. */
      readonly t3Home?: string;
    }) => Effect.Effect<void, ElectronUpdaterQuitAndInstallError>;
    readonly on: <Args extends ReadonlyArray<unknown>>(
      eventName: string,
      listener: (...args: Args) => void,
    ) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("@t3tools/desktop/electron/ElectronUpdater") {}

type IsUpdateAvailable = (
  this: UpdateDecider,
  info: { readonly version: string },
) => Promise<boolean>;
type UpdateDecider = {
  readonly currentVersion: { readonly version: string };
  readonly allowDowngrade: boolean;
  isUpdateAvailable: IsUpdateAvailable;
};
let acceptSameVersion = false;

/**
 * electron-updater decides direction with plain semver, which ranks a fork's `X.Y.Z-rev.N` below
 * `X.Y.Z`. Its own check still rejects an equal, unsupported or out-of-rollout release; only the
 * direction comes from T3's order.
 */
export const useT3VersionOrder = (updater: object) => {
  const decider = updater as UpdateDecider;
  const semverDecision = (AppUpdater.prototype as unknown as UpdateDecider).isUpdateAvailable;
  decider.isUpdateAvailable = async function (info) {
    if (acceptSameVersion && info.version === this.currentVersion.version) return true;
    const eitherDirection = Object.create(this, { allowDowngrade: { value: true } });
    if (!(await semverDecision.call(eitherDirection, info))) return false;
    const order = compareT3Versions(info.version, this.currentVersion.version);
    return order > 0 || (order < 0 && this.allowDowngrade);
  };
};

const prepareInstall = (() => {
  type Preparation = Deferred.Deferred<void, ElectronUpdaterQuitAndInstallError>;
  let current: Preparation | undefined;
  let inFlight: Preparation | undefined;
  const failure = (cause: unknown) =>
    new ElectronUpdaterQuitAndInstallError({
      channel: autoUpdater.channel,
      isSilent: true,
      isForceRunAfter: true,
      cause,
    });

  const start = () => {
    const native = Electron.autoUpdater;
    const staged = Deferred.makeUnsafe<void, ElectronUpdaterQuitAndInstallError>();
    current = staged;
    inFlight = staged;
    const invalidate = () => {
      current = undefined;
    };
    const cleanup = () => {
      inFlight = undefined;
      native.removeListener("update-downloaded", ready);
      native.removeListener("update-not-available", unavailable);
      native.removeListener("error", fail);
    };
    const ready = () => {
      cleanup();
      Deferred.doneUnsafe(staged, Effect.void);
    };
    const fail = (cause: unknown) => {
      cleanup();
      autoUpdater.removeListener("update-downloaded", invalidate);
      invalidate();
      Deferred.doneUnsafe(staged, Effect.fail(failure(cause)));
    };
    const unavailable = () => fail(new Error("The downloaded macOS update is unavailable."));
    // MacUpdater closes its loopback feed on quitAndInstall. Reuse success until a new ZIP arrives.
    autoUpdater.once("update-downloaded", invalidate);
    native.once("update-downloaded", ready);
    native.once("update-not-available", unavailable);
    native.once("error", fail);
    try {
      native.checkForUpdates();
    } catch (cause) {
      fail(cause);
    }
    return staged;
  };

  // Timing out a caller cannot cancel Squirrel. Even a replacement ZIP must wait its turn.
  return Effect.fn("ElectronUpdater.prepareInstall")(
    function* () {
      if (!(autoUpdater instanceof MacUpdater)) return;
      if (!current && inFlight) yield* Deferred.await(inFlight).pipe(Effect.ignore);
      yield* Deferred.await(current ?? start());
    },
    Effect.timeoutOrElse({
      duration: "45 seconds",
      orElse: () => Effect.fail(failure(new Error("Timed out preparing the macOS update."))),
    }),
  );
})();

type InstallServices = FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner;

/** @public */
export const make = (services: Context.Context<InstallServices>) =>
  ElectronUpdater.of({
    setFeedURL: Effect.fn("ElectronUpdater.setFeedURL")(function (options) {
      return Effect.suspend(() => {
        autoUpdater.setFeedURL(options);
        return Effect.void;
      });
    }),
    setAutoDownload: Effect.fn("ElectronUpdater.setAutoDownload")(function (value) {
      return Effect.suspend(() => {
        autoUpdater.autoDownload = value;
        return Effect.void;
      });
    }),
    setAutoInstallOnAppQuit: Effect.fn("ElectronUpdater.setAutoInstallOnAppQuit")(function (value) {
      return Effect.suspend(() => {
        autoUpdater.autoInstallOnAppQuit = value;
        return Effect.void;
      });
    }),
    setChannel: Effect.fn("ElectronUpdater.setChannel")(function (channel) {
      return Effect.suspend(() => {
        autoUpdater.channel = channel;
        return Effect.void;
      });
    }),
    setAllowPrerelease: Effect.fn("ElectronUpdater.setAllowPrerelease")(function (value) {
      return Effect.suspend(() => {
        autoUpdater.allowPrerelease = value;
        return Effect.void;
      });
    }),
    allowDowngrade: Effect.sync(() => autoUpdater.allowDowngrade),
    setAllowDowngrade: Effect.fn("ElectronUpdater.setAllowDowngrade")(function (value) {
      return Effect.suspend(() => {
        autoUpdater.allowDowngrade = value;
        return Effect.void;
      });
    }),
    setAcceptSameVersion: Effect.fn("ElectronUpdater.setAcceptSameVersion")(function (value) {
      return Effect.sync(() => {
        acceptSameVersion = value;
      });
    }),
    setFullChangelog: Effect.fn("ElectronUpdater.setFullChangelog")(function (value) {
      return Effect.suspend(() => {
        autoUpdater.fullChangelog = value;
        return Effect.void;
      });
    }),
    setDisableDifferentialDownload: Effect.fn("ElectronUpdater.setDisableDifferentialDownload")(
      function (value) {
        return Effect.suspend(() => {
          autoUpdater.disableDifferentialDownload = value;
          return Effect.void;
        });
      },
    ),
    checkForUpdates: Effect.fn("ElectronUpdater.checkForUpdates")(function (manualInstall) {
      const channel = autoUpdater.channel;
      return Effect.tryPromise({
        try: () => {
          if (!manualInstall || !(autoUpdater instanceof AppImageUpdater))
            return autoUpdater.checkForUpdates();
          // AppImageUpdater skips even metadata without APPIMAGE. The activation check is
          // synchronous. Packaged apps still read resources/app-update.yml.
          const previous = autoUpdater.forceDevUpdateConfig;
          try {
            autoUpdater.forceDevUpdateConfig = true;
            return autoUpdater.checkForUpdates();
          } finally {
            autoUpdater.forceDevUpdateConfig = previous;
          }
        },
        catch: (cause) => new ElectronUpdaterCheckForUpdatesError({ channel, cause }),
      }).pipe(Effect.asVoid);
    }),
    downloadUpdate: Effect.suspend(() => {
      const channel = autoUpdater.channel;
      return Effect.tryPromise({
        try: () => autoUpdater.downloadUpdate(),
        catch: (cause) => new ElectronUpdaterDownloadUpdateError({ channel, cause }),
      }).pipe(Effect.asVoid);
    }),
    prepareInstall: prepareInstall(),
    quitAndInstall: Effect.fn("ElectronUpdater.quitAndInstall")(function ({
      isSilent,
      isForceRunAfter,
      t3Home,
    }) {
      return Effect.suspend(() => {
        const channel = autoUpdater.channel;
        if (autoUpdater instanceof AppImageUpdater)
          relaunchWithoutInheritedDescriptors(autoUpdater);
        if (autoUpdater instanceof DebUpdater) {
          return installAppImage(autoUpdater, isSilent, isForceRunAfter, t3Home).pipe(
            Effect.provide(services),
            Effect.mapError(
              (cause) =>
                new ElectronUpdaterQuitAndInstallError({
                  channel,
                  isSilent,
                  isForceRunAfter,
                  cause,
                }),
            ),
          );
        }
        return Effect.try({
          try: () => autoUpdater.quitAndInstall(isSilent, isForceRunAfter),
          catch: (cause) =>
            new ElectronUpdaterQuitAndInstallError({
              channel,
              isSilent,
              isForceRunAfter,
              cause,
            }),
        });
      });
    }),
    on: Effect.fn("ElectronUpdater.on")(function (eventName, listener) {
      const eventTarget = autoUpdater as unknown as {
        on: (eventName: string, listener: (...args: Array<unknown>) => void) => void;
        removeListener: (eventName: string, listener: (...args: Array<unknown>) => void) => void;
      };
      const untypedListener = listener as unknown as (...args: Array<unknown>) => void;
      return Effect.acquireRelease(
        Effect.sync(() => {
          eventTarget.on(eventName, untypedListener);
        }),
        () =>
          Effect.sync(() => {
            eventTarget.removeListener(eventName, untypedListener);
          }),
      ).pipe(Effect.asVoid);
    }),
  });

export const layer = Layer.effect(
  ElectronUpdater,
  Effect.gen(function* () {
    useT3VersionOrder(autoUpdater);
    if (autoUpdater instanceof DebUpdater)
      downloadAppImage(autoUpdater, yield* HostProcess.Architecture);
    return make(yield* Effect.context<InstallServices>());
  }),
);
