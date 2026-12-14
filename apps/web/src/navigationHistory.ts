import { useSyncExternalStore } from "react";
import type { RouterHistory } from "@tanstack/react-router";

export type HistoryDirection = "back" | "forward";

function subscribeToNavigationHistory(onChange: () => void): () => void {
  window.navigation?.addEventListener("currententrychange", onChange);
  return () => window.navigation?.removeEventListener("currententrychange", onChange);
}

export function canNavigateHistory(direction: HistoryDirection): boolean {
  return direction === "back"
    ? (window.navigation?.canGoBack ?? false)
    : (window.navigation?.canGoForward ?? false);
}

export function navigateHistory(direction: HistoryDirection) {
  if (direction === "back") window.history.back();
  else window.history.forward();
}

export function useCanNavigateHistory(
  direction: HistoryDirection,
  history?: RouterHistory,
): boolean {
  const subscribe =
    window.navigation || history === undefined ? subscribeToNavigationHistory : history.subscribe;
  return useSyncExternalStore(subscribe, () =>
    window.navigation || history === undefined
      ? canNavigateHistory(direction)
      : direction === "back"
        ? history.canGoBack()
        : true,
  );
}
