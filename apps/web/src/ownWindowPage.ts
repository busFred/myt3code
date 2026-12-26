import { useSyncExternalStore } from "react";

import { isLimitsWindowPage } from "./limitsWindow/openLimits";
import { isSettingsWindowPage } from "./settingsWindow/openSettings";

/** Whether this page is the settings or limits window, which starts only what it needs. */
export const isOwnWindowPage = (): boolean => isSettingsWindowPage() || isLimitsWindowPage();

const isVisible = () => document.visibilityState === "visible";
let shown = typeof document === "undefined" || !isOwnWindowPage() || isVisible();

/**
 * Whether anyone has seen this page. The desktop app loads the settings and limits windows ahead,
 * hidden: until one is opened it talks to its own server only and starts no work.
 */
export const hasBeenShown = (): boolean => shown;

/** Runs `listener` once, when the page is seen for the first time. */
export function onFirstShown(listener: () => void): () => void {
  if (shown) return () => {};
  const check = () => {
    if (!isVisible()) return;
    shown = true;
    document.removeEventListener("visibilitychange", check);
    listener();
  };
  document.addEventListener("visibilitychange", check);
  return () => document.removeEventListener("visibilitychange", check);
}

export const useHasBeenShown = (): boolean =>
  useSyncExternalStore(onFirstShown, hasBeenShown, hasBeenShown);
