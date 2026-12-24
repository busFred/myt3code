const CLIENT_SETTINGS_CHANNEL = "t3code:client-settings";
let channel: BroadcastChannel | null | undefined;

/** One channel for the page, since a channel does not hear its own messages. */
function clientSettingsChannel(): BroadcastChannel | null {
  if (channel === undefined) {
    channel =
      typeof window === "undefined" || typeof BroadcastChannel === "undefined"
        ? null
        : new BroadcastChannel(CLIENT_SETTINGS_CHANNEL);
  }
  return channel;
}

/** Tells the desktop app's other windows that this device's settings were saved. */
export function announceClientSettingsSaved(): void {
  clientSettingsChannel()?.postMessage(null);
}

export function onClientSettingsSavedElsewhere(listener: () => void): () => void {
  const heard = clientSettingsChannel();
  heard?.addEventListener("message", listener);
  return () => heard?.removeEventListener("message", listener);
}
