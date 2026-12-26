import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useNavigate } from "@tanstack/react-router";
import { type M, msg } from "gt-react";
import type { ClientSettings } from "@t3tools/contracts/settings";
import { toastManager } from "./components/ui/toast";
import { useOwnerWindow } from "./lib/ownerWindow";
import {
  closeThreadPopout,
  openThreadPopout,
  useThreadPopoutStore,
  threadPopoutsSupported,
} from "./threadPopoutStore";
import { buildThreadRouteParams } from "./threadRoutes";
import { getClientSettings } from "./hooks/useSettings";
import { loadedVscodeLayout } from "./vscodeLayout";

/** Whether the layout in use can move a thread out of the main window. */
export const threadPopoutsOffered = (
  settings: Pick<ClientSettings, "layoutMode" | "threadPopoutWindowsEnabled">,
) =>
  threadPopoutsSupported &&
  (settings.layoutMode === "vscode" || settings.threadPopoutWindowsEnabled);

/** Returns the thread to the main window: its own window closes, or its tab moves. */
export function returnThread(threadRef: ScopedThreadRef): void {
  if (getClientSettings().layoutMode === "vscode")
    loadedVscodeLayout()?.moveTabToMainWindow({ kind: "server", threadRef });
  else closeThreadPopout(threadRef);
}

/** Opens the thread in its own window. A failure leaves the thread where it is and says so. */
export function popOutThread(threadRef: ScopedThreadRef, m: M): void {
  if (getClientSettings().layoutMode === "vscode") {
    loadedVscodeLayout()?.moveTabToNewWindow({ kind: "server", threadRef });
    return;
  }
  const reportFailure = (error?: unknown) => {
    toastManager.add({
      type: "error",
      title: m(msg("Could not open the thread window")),
      ...(error instanceof Error ? { description: error.message } : {}),
    });
  };
  void openThreadPopout(threadRef, () => import("./components/threadPopoutChat")).then((opened) => {
    if (!opened) reportFailure();
  }, reportFailure);
}

/**
 * For the chat a thread pop-out shows: closes the window and shows its thread in the main window,
 * which comes to the front. Null in the main window, which has nowhere to return to.
 */
export function useReturnToMainWindow(): (() => void) | null {
  const view = useOwnerWindow();
  // In a pop-out this is the pop-out's router, which brings the main window forward.
  const navigate = useNavigate();
  const threadRef = useThreadPopoutStore(
    (state) => state.popouts.find((popout) => popout.window === view)?.threadRef ?? null,
  );
  if (threadRef === null) return null;
  return () => {
    closeThreadPopout(threadRef);
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(threadRef) });
  };
}
