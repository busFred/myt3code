import { ClientSettingsSchema } from "@t3tools/contracts/settings";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { applyLanguage } from "../../i18n/messages.ts";
import * as DesktopClientSettings from "../../settings/DesktopClientSettings.ts";
import * as DesktopSnapShot from "../../snapShot/DesktopSnapShot.ts";
import * as DesktopTray from "../../window/DesktopTray.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import * as DesktopWindow from "../../window/DesktopWindow.ts";

export const getClientSettings = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.GET_CLIENT_SETTINGS_CHANNEL,
  payload: Schema.Void,
  result: Schema.NullOr(ClientSettingsSchema),
  handler: Effect.fn("desktop.ipc.clientSettings.get")(function* () {
    const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
    return Option.getOrNull(yield* clientSettings.get);
  }),
});

export const setClientSettings = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.SET_CLIENT_SETTINGS_CHANNEL,
  payload: ClientSettingsSchema,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.clientSettings.set")(function* (settings) {
    const clientSettings = yield* DesktopClientSettings.DesktopClientSettings;
    const snapShot = yield* DesktopSnapShot.DesktopSnapShot;
    const before = yield* clientSettings.get.pipe(Effect.orElseSucceed(() => Option.none()));
    const tray = yield* DesktopTray.DesktopTray;
    yield* clientSettings.set(settings);
    // The file is saved, so the renderer is told now. A failing or stuck follow-up must not make
    // the save look failed or hold up the renderer's next save.
    yield* snapShot.configure(settings).pipe(
      Effect.andThen(tray.configure(settings.keepRunningInTray)),
      Effect.andThen(applyLanguage(settings.language)),
      // The layouts have title bars of different height, and the system draws buttons in them.
      Effect.andThen(
        Option.getOrNull(before)?.layoutMode === settings.layoutMode
          ? Effect.void
          : (yield* DesktopWindow.DesktopWindow).syncAppearance,
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("Client settings saved, but applying them failed.", { cause }),
      ),
      Effect.forkDetach({ startImmediately: true }),
    );
  }),
});
