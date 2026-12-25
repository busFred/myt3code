import type { DesktopAppControlRequest } from "@t3tools/contracts";
import { cliReleaseChannelOf } from "@t3tools/shared/cliRelease";
import { compareT3Versions } from "@t3tools/shared/semver";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as DesktopAppActivation from "../app/DesktopAppActivation.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopSaveWork from "../window/DesktopSaveWork.ts";
import * as DesktopUpdates from "./DesktopUpdates.ts";
import { nextRemoteDesktopUpdateStep } from "./remoteUpdateFlow.ts";

const { logInfo, logWarning } = makeComponentLogger("desktop-service-app-update");

const BUSY_RETRY_DELAY = Duration.millis(250);
// The server gives up on the app after this long, too.
const PREPARE_TIMEOUT = Duration.minutes(19);

class Refused extends Schema.TaggedError<Refused>()("Refused", { reason: Schema.String }) {}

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
export const makeAnswer = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const state = yield* DesktopState.DesktopState;
  const updates = yield* DesktopUpdates.DesktopUpdates;
  const saveWork = yield* DesktopSaveWork.DesktopSaveWork;
  const { appVersion } = environment;

  const checkRelease = Effect.fnUntraced(function* (offered: string) {
    const attachment = yield* Ref.get(state.localBackendAttachment);
    const owner = Option.isSome(attachment) ? yield* attachment.value.readOwner : Option.none();
    const reason = refusedRelease({
      appVersion,
      offered,
      serviceVersion:
        Option.isSome(owner) && owner.value.serviceManaged === true
          ? owner.value.serverVersion
          : undefined,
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
    const saved = yield* saveWork.saveAll;
    if (saved === "unsaved") {
      return yield* refuse(
        "T3 Code there has unsaved changes or a half-written answer. Finish that there, then try again.",
      );
    }
    if (saved === "failed") {
      return yield* refuse(
        "T3 Code there could not save what was typed, so it did not restart. Restart it there to update.",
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
      ? Effect.sync(() => session.send({ type: "app-status", appVersion }))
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
  yield* activation.answerControl(yield* makeAnswer);
});
