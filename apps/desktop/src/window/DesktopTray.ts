import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { msg } from "gt-i18n";

import * as Electron from "electron";

import * as DesktopAssets from "../app/DesktopAssets.ts";
import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as DesktopState from "../app/DesktopState.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { CLIENT_SETTINGS_SAVED_CHANNEL } from "../ipc/channels.ts";
import { m, onLocaleChange } from "../i18n/messages.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import * as DesktopClientSettings from "../settings/DesktopClientSettings.ts";
import * as DesktopWindow from "./DesktopWindow.ts";

export class DesktopTray extends Context.Service<
  DesktopTray,
  {
    readonly initialize: Effect.Effect<void>;
    readonly configure: (enabled: boolean) => Effect.Effect<void>;
    /** Applies a changed close window behavior: asking offers the tray, so it needs the icon too. */
    readonly sync: Effect.Effect<void>;
  }
>()("@t3tools/desktop/window/DesktopTray") {}

const { logWarning } = makeComponentLogger("desktop-tray");

/** @public */
export const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const assets = yield* DesktopAssets.DesktopAssets;
  const state = yield* DesktopState.DesktopState;
  const desktopWindow = yield* DesktopWindow.DesktopWindow;
  const electronApp = yield* ElectronApp.ElectronApp;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
  const desktopSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const context = yield* Effect.context<never>();
  const runPromise = Effect.runPromiseWith(context);
  const configureMutex = yield* Semaphore.make(1);
  let tray: Electron.Tray | null = null;
  let keepsRunning = false;

  const activate = () => {
    void runPromise(
      desktopWindow.activate.pipe(
        Effect.catchCause((cause) => logWarning("failed to focus the desktop window", { cause })),
      ),
    );
  };

  const applyContextMenu = (target: Electron.Tray) => {
    target.setContextMenu(
      Electron.Menu.buildFromTemplate([
        { label: m(msg`Open ${{ appName: environment.displayName }}`), click: activate },
        { type: "separator" },
        {
          label: m(msg`Quit ${{ appName: environment.displayName }}`),
          click: () => {
            void runPromise(electronApp.quit);
          },
        },
      ]),
    );
  };

  const unsubscribeLocaleChange = onLocaleChange(() => {
    if (tray === null) return;
    try {
      applyContextMenu(tray);
    } catch (error) {
      void runPromise(logWarning("failed to refresh the tray menu for locale change", { error }));
    }
  });

  const destroyTray = Effect.gen(function* () {
    yield* Ref.set(state.closeToTray, false);
    yield* Ref.set(state.trayActive, false);
    const previous = tray;
    tray = null;
    previous?.destroy();
  });
  const publish = Effect.gen(function* () {
    yield* Ref.set(state.trayActive, tray !== null);
    yield* Ref.set(state.closeToTray, tray !== null && keepsRunning);
  });

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      unsubscribeLocaleChange();
    }).pipe(Effect.andThen(destroyTray)),
  );

  const applyEnabled = Effect.gen(function* () {
    if (environment.platform === "darwin") return;
    if (tray !== null) return yield* publish;
    const iconPaths = yield* assets.iconPaths;
    // Tray icons need a real image; a missing or undecodable asset leaves the
    // feature off so window close keeps its normal quit behavior.
    const created = yield* Effect.sync(() => {
      if (environment.platform === "win32") {
        const icoPath = Option.getOrNull(iconPaths.ico);
        return icoPath === null ? null : new Electron.Tray(icoPath);
      }
      const pngPath = Option.getOrNull(iconPaths.png);
      if (pngPath === null) return null;
      const image = Electron.nativeImage.createFromPath(pngPath).resize({ width: 32, height: 32 });
      return image.isEmpty() ? null : new Electron.Tray(image);
    });
    if (created === null) {
      yield* logWarning("no tray icon image is available; close to tray stays off");
      return;
    }
    tray = created;
    tray.setToolTip(environment.displayName);
    applyContextMenu(tray);
    tray.on("click", activate);
    yield* publish;
  }).pipe(
    Effect.catchCause((cause) =>
      destroyTray.pipe(
        Effect.catchCause((cleanupCause) =>
          logWarning("failed to destroy the unfinished tray", { cause: cleanupCause }),
        ),
        Effect.andThen(logWarning("failed to configure the system tray", { cause })),
      ),
    ),
  );

  const applyDisabled = Effect.gen(function* () {
    if (tray === null) return;
    yield* destroyTray;
    const mainWindow = yield* electronWindow.currentMainOrFirst;
    if (
      Option.isSome(mainWindow) &&
      !mainWindow.value.isDestroyed() &&
      !mainWindow.value.isVisible()
    ) {
      yield* desktopWindow.activate.pipe(
        Effect.catchCause((cause) =>
          logWarning("failed to reveal the hidden desktop window", { cause }),
        ),
      );
    }
  });

  const apply = Effect.gen(function* () {
    const { closeWindowBehavior } = yield* desktopSettings.get;
    yield* keepsRunning || closeWindowBehavior === "ask" ? applyEnabled : applyDisabled;
  });

  /** An earlier version kept this choice among the desktop app's own settings. */
  const moveSavedChoice = Effect.gen(function* () {
    const settings = yield* desktopSettings.get;
    if (!settings.movesCloseToTray) return;
    const stored = yield* clientSettings.get;
    yield* clientSettings.set({
      ...Option.getOrElse(stored, () => DEFAULT_CLIENT_SETTINGS),
      keepRunningInTray: true,
    });
    yield* desktopSettings.setCloseWindowBehavior(settings.closeWindowBehavior);
    yield* electronWindow.sendAll(CLIENT_SETTINGS_SAVED_CHANNEL);
  }).pipe(
    Effect.catch((error) =>
      logWarning("could not move the saved tray choice; it is tried again at the next start", {
        message: error.message,
      }),
    ),
  );

  return DesktopTray.of({
    initialize: moveSavedChoice.pipe(
      Effect.andThen(clientSettings.get),
      Effect.flatMap((stored) => {
        keepsRunning = Option.isSome(stored) && stored.value.keepRunningInTray;
        return apply;
      }),
      // Covers the read too, so a toggle made meanwhile is applied after it, not overwritten.
      configureMutex.withPermits(1),
      Effect.catch((error) =>
        logWarning("could not read client settings for the tray toggle", {
          message: error.message,
        }),
      ),
      Effect.withSpan("desktop.tray.initialize"),
    ),
    configure: Effect.fn("desktop.tray.configure")(function* (enabled) {
      yield* configureMutex
        .withPermits(1)(
          Effect.suspend(() => {
            keepsRunning = enabled;
            return apply;
          }),
        )
        .pipe(
          Effect.catchCause((cause) => logWarning("failed to update the system tray", { cause })),
        );
    }),
    sync: configureMutex
      .withPermits(1)(apply)
      .pipe(
        Effect.catchCause((cause) => logWarning("failed to update the system tray", { cause })),
        Effect.withSpan("desktop.tray.sync"),
      ),
  });
});

export const layer = Layer.effect(DesktopTray, make);
