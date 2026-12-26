// oxlint-disable effecttsgo/node-builtin-import -- Effect's file system does not tell how much room a disk has.
import * as NodeFSP from "node:fs/promises";

import type { DesktopAppControlRequest } from "@t3tools/contracts/desktopAppUpdate";
import { cliReleaseChannelOf } from "@t3tools/shared/cliRelease";
import { compareT3Versions } from "@t3tools/shared/semver";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as DesktopAppActivation from "../app/DesktopAppActivation.ts";
import * as DesktopConfig from "../app/DesktopConfig.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as DesktopState from "../app/DesktopState.ts";
import { STARTUP_FAILURE_RESTART_ATTEMPTS } from "../backend/DesktopBackendManager.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopSaveWork from "../window/DesktopSaveWork.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";
import { nextRemoteDesktopUpdateStep } from "./remoteUpdateFlow.ts";

const { logInfo, logWarning } = makeComponentLogger("desktop-service-app-update");

const BUSY_RETRY_DELAY = Duration.millis(250);
// The server gives up on the app after this long, too.
const PREPARE_TIMEOUT = Duration.minutes(19);
const DISK_TIMEOUT = Duration.seconds(30);

class Refused extends Schema.TaggedError<Refused>()("Refused", { reason: Schema.String }) {}

const MEBIBYTE = 1024 * 1024;

const freeBytes = (directory: string) =>
  Effect.promise(() =>
    NodeFSP.statfs(directory).then(
      ({ bavail, bsize }) => bavail * bsize,
      () => undefined,
    ),
  );

const refuse = (reason: string) => new Refused({ reason });

/**
 * Which release the app may move to when the background service asks. The request names none, and
 * the service could lie, so everything here comes from the app's own feed and its own rules.
 */
export function refusedRelease(input: {
  readonly appVersion: string;
  readonly offered: string;
  /** The attached service's version; undefined when the app is attached to none. */
  readonly serviceVersion: string | undefined;
}): string | null {
  const { appVersion, offered, serviceVersion } = input;
  const channel = cliReleaseChannelOf(offered);
  if (
    channel === "preview" ||
    channel !== cliReleaseChannelOf(appVersion) ||
    compareT3Versions(offered, appVersion) <= 0
  ) {
    return `T3 Code there was offered ${offered}, which is no update of ${appVersion}.`;
  }
  // Another version than the service's would ask the user there to restart the service.
  if (serviceVersion === undefined || serviceVersion === offered) return null;
  return compareT3Versions(offered, serviceVersion) > 0
    ? `A newer release, ${offered}, is out. Update the server there first, then the app.`
    : `T3 Code there only finds ${offered} so far, not ${serviceVersion}. Try again later.`;
}

/**
 * Answers the background service on this machine: which version this app is, and "update yourself".
 * Nobody may be sitting there, so this never opens a dialog; it refuses and says why instead.
 */
export const makeAnswer = Effect.fn("desktop.serviceAppUpdate.makeAnswer")(function* (
  readFreeBytes: (directory: string) => Effect.Effect<number | undefined> = freeBytes,
) {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const state = yield* DesktopState.DesktopState;
  const updates = yield* DesktopUpdates.DesktopUpdates;
  const saveWork = yield* DesktopSaveWork.DesktopSaveWork;
  const backends = yield* DesktopBackendPool.DesktopBackendPool;
  const config = yield* DesktopConfig.DesktopConfig;
  const fs = yield* FileSystem.FileSystem;
  const { appVersion } = environment;

  const serviceVersion = Effect.gen(function* () {
    const attachment = yield* Ref.get(state.localBackendAttachment);
    const owner = Option.isSome(attachment) ? yield* attachment.value.readOwner : Option.none();
    return Option.isSome(owner) && owner.value.serviceManaged === true
      ? owner.value.serverVersion
      : undefined;
  });

  /** Servers that end with the app: those in WSL, and its own one when it uses no service. */
  const hostedServers = Effect.gen(function* () {
    const attached = Option.isSome(yield* Ref.get(state.localBackendAttachment));
    const snapshots = yield* Effect.forEach(yield* backends.list, (instance) =>
      attached && instance.id === DesktopBackendPool.PRIMARY_INSTANCE_ID
        ? Effect.succeedNone
        : Effect.asSome(instance.snapshot),
    );
    return snapshots.flatMap(Option.toArray).filter((snapshot) => snapshot.desiredRunning);
  });

  /** What would end every request the same way, so that nobody keeps offering this update. */
  const alwaysRefuses = Effect.gen(function* () {
    const disabledReason = yield* updates.disabledReason;
    if (Option.isSome(disabledReason)) return disabledReason.value;
    const current = yield* updates.getState;
    if (!current.enabled) return "Automatic updates are off there";
    // Whether it works on a thread cannot be asked, so each try would end there.
    const neverStarts = (yield* hostedServers).some(
      ({ ready, restartAttempt }) => !ready && restartAttempt >= STARTUP_FAILURE_RESTART_ATTEMPTS,
    );
    if (neverStarts) return "A server there, such as the one in WSL, does not start";
    const failed = current.notAppliedVersion;
    if (failed === undefined) return undefined;
    // A newer release than the failed one gets its own try.
    const wanted = (yield* serviceVersion) ?? failed;
    return compareT3Versions(wanted, failed) <= 0
      ? `Update ${failed} did not apply there. Retry it in T3 Code there`
      : undefined;
  });

  /**
   * electron-updater deletes the AppImage before it moves the new one there, so without room for
   * both there could be no app left at all.
   */
  const checkRoom = Effect.fnUntraced(function* () {
    if (Option.isNone(config.appImagePath)) return;
    const downloaded = yield* updates.downloadedFile;
    const readSize = Option.isNone(downloaded)
      ? Effect.undefined
      : fs.stat(downloaded.value).pipe(
          Effect.map((info) => Number(info.size)),
          Effect.orElseSucceed(() => undefined),
        );
    const folder = environment.path.dirname(config.appImagePath.value);
    // A disk on the network can leave a question without an answer.
    const [size, free] = yield* Effect.all([readSize, readFreeBytes(folder)]).pipe(
      Effect.timeoutOrElse({
        duration: DISK_TIMEOUT,
        orElse: () => Effect.succeed([undefined, undefined] as const),
      }),
    );
    if (size === undefined || free === undefined) {
      return yield* refuse(
        "T3 Code there could not check that the new version fits on the disk. Update it there.",
      );
    }
    if (free < size) {
      return yield* refuse(
        `The disk there has no room for the new version: it needs ${Math.ceil(size / MEBIBYTE)} MB, ${Math.floor(free / MEBIBYTE)} MB are free.`,
      );
    }
  });

  const checkRelease = Effect.fnUntraced(function* (offered: string) {
    const reason = refusedRelease({
      appVersion,
      offered,
      serviceVersion: yield* serviceVersion,
    });
    if (reason !== null) return yield* refuse(reason);
  });

  const prepare = Effect.fn("desktop.serviceAppUpdate.prepare")(function* () {
    const attempts = { checks: 0, downloads: 0 };
    while (true) {
      const current = yield* updates.getState;
      if (
        current.status === "checking" ||
        current.status === "downloading" ||
        (yield* updates.isActionActive)
      ) {
        yield* Effect.sleep(BUSY_RETRY_DELAY);
        continue;
      }
      // An offer found hours ago may not be the newest any more.
      const step =
        attempts.checks === 0
          ? ({ action: "check" } as const)
          : nextRemoteDesktopUpdateStep(current, attempts, null);
      switch (step.action) {
        case "wait":
          yield* Effect.sleep(BUSY_RETRY_DELAY);
          break;
        case "check": {
          const { checked } = yield* updates.check("background-service");
          if (checked) attempts.checks += 1;
          else yield* Effect.sleep(BUSY_RETRY_DELAY);
          break;
        }
        case "download": {
          if (current.availableVersion === null) {
            return yield* refuse("T3 Code there lost the update it had found. Try again.");
          }
          yield* checkRelease(current.availableVersion);
          const { accepted } = yield* updates.downloadVersion(current.availableVersion);
          if (accepted) attempts.downloads += 1;
          else yield* Effect.sleep(BUSY_RETRY_DELAY);
          break;
        }
        case "install":
          if (current.downloadedVersion === null) {
            return yield* refuse("T3 Code there lost the update it had downloaded. Try again.");
          }
          return current.downloadedVersion;
        case "done":
          return yield* refuse(
            step.outcome === "failed"
              ? (step.reason ?? "T3 Code there could not download the update.")
              : `T3 Code there finds no release newer than ${appVersion} yet. Try again later.`,
          );
      }
    }
  });

  const update = Effect.fn("desktop.serviceAppUpdate.update")(function* (
    session: DesktopAppActivation.DesktopAppControlSession,
  ) {
    const disabledReason = yield* updates.disabledReason;
    if (Option.isSome(disabledReason)) return yield* refuse(disabledReason.value);
    const version = yield* prepare().pipe(
      Effect.timeoutOrElse({
        duration: PREPARE_TIMEOUT,
        orElse: () => Effect.fail(refuse("T3 Code there did not finish the download in time.")),
      }),
    );
    yield* checkRelease(version);
    // The service stopped or gave up meanwhile. The download stays for the next try.
    if (session.closed()) return yield* refuse("The background service hung up.");
    yield* checkRoom();
    const saved = yield* saveWork.saveAll;
    if (saved === "unsaved") {
      return yield* refuse(
        "T3 Code there has something typed or spoken that is not saved or sent yet. Finish that there, then try again.",
      );
    }
    if (saved === "failed") {
      return yield* refuse(
        "T3 Code there could not save what was typed, so it did not restart. Restart it there to update.",
      );
    }
    if (saved === "working" && (yield* hostedServers).length > 0) {
      return yield* refuse(
        "T3 Code there also runs a server that stops with it, such as one in WSL. It still works on a thread, or can't be asked. Let it finish, then try again.",
      );
    }
    yield* logInfo("installing because the background service asked", { version });
    session.send({ type: "update-restarting" });
    const { changes } = yield* updates.subscribe;
    const result = yield* updates.installPrepared(version, { unattended: true });
    if (!result.accepted || result.failed) {
      return yield* refuse(
        result.state.message ?? "T3 Code there could not start the install. Update it there.",
      );
    }
    // The install reports what goes wrong later. Without that the app quits, which closes the
    // connection, and that is how the service knows.
    const failed = yield* changes.pipe(
      Stream.filter((current) => current.errorContext === "install"),
      Stream.runHead,
    );
    return yield* refuse(
      Option.getOrNull(Option.map(failed, (current) => current.message)) ??
        "T3 Code there could not install the update. Update it there.",
    );
  }, Effect.scoped);

  const oneAtATime = yield* Semaphore.make(1);
  return (
    request: DesktopAppControlRequest,
    session: DesktopAppActivation.DesktopAppControlSession,
  ) =>
    request.type === "app-status"
      ? Effect.map(alwaysRefuses, (refuses) =>
          session.send({
            type: "app-status",
            appVersion,
            ...(refuses === undefined ? {} : { refuses }),
          }),
        )
      : Effect.sync(() => session.send({ type: "update-started" })).pipe(
          Effect.andThen(oneAtATime.withPermits(1)(update(session))),
          Effect.catchTags({ Refused: ({ reason }) => Effect.succeed(reason) }),
          Effect.catchCause((cause) =>
            logWarning("the update the background service asked for failed", {
              cause: String(cause),
            }).pipe(Effect.as("The update stopped unexpectedly in T3 Code there. Try again.")),
          ),
          Effect.tap((reason) => logInfo("did not update for the service", { reason })),
          Effect.flatMap((reason) =>
            Effect.sync(() => session.send({ type: "update-refused", reason })),
          ),
        );
});

export const listen = Effect.gen(function* () {
  const activation = yield* DesktopAppActivation.DesktopAppActivation;
  yield* activation.answerControl(yield* makeAnswer());
});
