import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { browserMiniPlayerSource, usePreviewMiniPlayerStore } from "~/previewMiniPlayerStore";
import { whenPreviewTabKnown, setActivePreviewTab } from "~/previewStateStore";
import { startPanelOpen, useRightPanelStore, selectThreadRightPanelState } from "~/rightPanelStore";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";

export function showPreviewPopup(
  threadRef: ScopedThreadRef,
  popupTabId: string,
  from: "panel" | "floating",
): void {
  const openPanel = startPanelOpen();
  whenPreviewTabKnown(threadRef, popupTabId, () => {
    if (from === "floating") {
      usePreviewMiniPlayerStore.getState().open(threadRef, browserMiniPlayerSource(popupTabId));
    } else {
      openPanel(() => useRightPanelStore.getState().openBrowser(threadRef, popupTabId));
    }
  });
}

/**
 * Brings `threadRef`'s browser tab back into view, including one whose floating preview was
 * closed, over `hostRef`'s chat: the thread itself, or the chat whose panel hosts it. It floats
 * unless the open panel already holds it or it cannot float; then the panel shows it.
 */
export function showPreviewTab(
  hostRef: ScopedThreadRef,
  threadRef: ScopedThreadRef,
  tabId: string,
  options: { readonly canFloat: boolean },
): void {
  const hosted = scopedThreadKey(hostRef) !== scopedThreadKey(threadRef);
  const panel = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, hostRef);
  const docked =
    !hosted &&
    panel.isOpen &&
    panel.surfaces.some((surface) => surface.kind === "preview" && surface.resourceId === tabId);
  if (docked || !options.canFloat) {
    useRightPanelStore.getState().openBrowser(threadRef, tabId);
    setActivePreviewTab(threadRef, tabId);
    return;
  }
  usePreviewMiniPlayerStore
    .getState()
    .open(hostRef, browserMiniPlayerSource(tabId, hosted ? threadRef.threadId : undefined));
}
