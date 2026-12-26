import { ClientSettingsSchema, type ClientSettings } from "@t3tools/contracts/settings";

import { onClientSettingsSavedElsewhere } from "./lib/otherWindows";
import { getLocalStorageItem, setLocalStorageItem } from "./hooks/useLocalStorage";

const CLIENT_SETTINGS_STORAGE_KEY = "t3code:client-settings:v1";

function hasWindow(): boolean {
  return typeof window !== "undefined";
}

export function readBrowserClientSettings(): ClientSettings | null {
  if (!hasWindow()) {
    return null;
  }

  return getLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, ClientSettingsSchema);
}

export function writeBrowserClientSettings(settings: ClientSettings): void {
  if (!hasWindow()) {
    return;
  }

  setLocalStorageItem(CLIENT_SETTINGS_STORAGE_KEY, settings, ClientSettingsSchema);
}

/** Hears another tab or, in the desktop app, another window or the app itself save the client settings. */
export function subscribeClientSettingsSavedElsewhere(onChange: () => void): () => void {
  const stops = [
    subscribeBrowserClientSettingsWrites(onChange),
    onClientSettingsSavedElsewhere(onChange),
    hasWindow() ? window.desktopBridge?.onClientSettingsSaved?.(onChange) : undefined,
  ];
  return () => {
    for (const stop of stops) stop?.();
  };
}

/** Storage events fire only for other tabs' writes; a null key means storage was cleared. */
function subscribeBrowserClientSettingsWrites(onChange: () => void): () => void {
  if (!hasWindow()) {
    return () => undefined;
  }
  const handleStorage = (event: StorageEvent) => {
    if (event.key === CLIENT_SETTINGS_STORAGE_KEY || event.key === null) {
      onChange();
    }
  };
  const target = window;
  target.addEventListener("storage", handleStorage);
  return () => target.removeEventListener("storage", handleStorage);
}
