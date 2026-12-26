import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import * as DesktopState from "../app/DesktopState.ts";
import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopSaveWork from "../window/DesktopSaveWork.ts";

/** What another machine's update asks this app before it restarts with nobody there. */
export const makeUnattendedInstallChecks = Effect.gen(function* () {
  const state = yield* DesktopState.DesktopState;
  const backends = yield* DesktopBackendPool.DesktopBackendPool;
  const saveWork = yield* DesktopSaveWork.DesktopSaveWork;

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

  /** Saves every window. Why the app may not restart after that, or null. */
  const saveAndCheck = Effect.gen(function* () {
    const saved = yield* saveWork.saveAll;
    if (saved === "unsaved") {
      return "T3 Code there has something typed or spoken that is not saved or sent yet. Finish that there, then try again.";
    }
    if (saved === "failed") {
      return "T3 Code there could not save what was typed, so it did not restart. Restart it there to update.";
    }
    if (saved === "working" && (yield* hostedServers).length > 0) {
      return Option.isSome(yield* Ref.get(state.localBackendAttachment))
        ? "T3 Code there also runs a server that stops with it, such as one in WSL. It still works on a thread, or can't be asked. Let it finish, then try again."
        : "T3 Code there still works on a thread, or can't be asked. Let it finish, then try again.";
    }
    return null;
  });

  return { hostedServers, saveAndCheck };
});
