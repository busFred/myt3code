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
 * Brings a browser tab back into view, including one whose floating preview was closed. It floats
 * over chat unless the open panel already holds it or it cannot float; then the panel shows it.
 */
export function showPreviewTab(
  threadRef: ScopedThreadRef,
  tabId: string,
  options: { readonly canFloat: boolean },
): void {
  const panel = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef);
  const docked =
    panel.isOpen &&
    panel.surfaces.some((surface) => surface.kind === "preview" && surface.resourceId === tabId);
  if (docked || !options.canFloat) {
    useRightPanelStore.getState().openBrowser(threadRef, tabId);
    setActivePreviewTab(threadRef, tabId);
    return;
  }
  usePreviewMiniPlayerStore.getState().open(threadRef, browserMiniPlayerSource(tabId));
}
