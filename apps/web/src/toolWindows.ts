import type { AnyRouter } from "@tanstack/react-router";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { getMessages, msg } from "gt-react";

import {
  chatPaneGridSize,
  followPaneFocus,
  keepChatPaneTab,
  paneTabThreadRef,
  readToolSurface,
  requestPaneFocus,
} from "./chatPaneActions";
import {
  chatTabKey,
  type ClosedPaneTab,
  closePaneTab,
  findChatPane,
  isChatTab,
  keepLastChatPane,
  type PaneTab,
  reopenPaneTab,
  type ToolTab,
} from "./chatPaneLayout.logic";
import { updateChatPaneLayout, useChatPaneStore } from "./chatPaneStore";
import { toastManager } from "./components/ui/toast";
import { getClientSettings } from "./hooks/useSettings";
import { focusTerminal } from "./lib/terminalFocus";
import type { RightPanelSurface, ThreadRightPanelState } from "./rightPanelStore";
import { popOutThread } from "./threadPopoutActions";
import {
  closePopout,
  isThreadPoppedOut,
  moveToolPopout,
  openToolPopout,
  revealPopout,
  threadPopoutsSupported,
  type ToolPopout,
  useThreadPopoutStore,
} from "./threadPopoutStore";
import { takesPlaceOf } from "./toolTabBridge";

/**
 * Single tools of the editor layout in their own windows. The surface stays in `rightPanelStore`;
 * only its tab leaves the layout, and comes back when the window closes.
 */

const WINDOW_KINDS: ReadonlySet<RightPanelSurface["kind"]> = new Set([
  "files",
  "file",
  "diff",
  "pull-request",
  "pull-requests",
  "issue",
  "device",
  "terminal",
]);

let paneRouter: AnyRouter | undefined;

/** Where each window's tab was, by window name. */
const places = new Map<string, ClosedPaneTab>();

const poppedOutTools = (threadRef: ScopedThreadRef): ToolPopout[] => {
  const key = scopedThreadKey(threadRef);
  return useThreadPopoutStore
    .getState()
    .popouts.filter(
      (popout): popout is ToolPopout =>
        popout.tool !== null && scopedThreadKey(popout.threadRef) === key,
    );
};

const windowsOffered = () =>
  threadPopoutsSupported && getClientSettings().threadPopoutWindowsEnabled;

/** Whether a tab's menu offers a window. A page does, to say why it has to stay. */
export function canMoveToNewWindow(tab: PaneTab): boolean {
  const threadRef = paneTabThreadRef(tab);
  if (!windowsOffered() || threadRef === null || isThreadPoppedOut(threadRef)) return false;
  if (isChatTab(tab)) return tab.kind === "server";
  const kind = readToolSurface(tab)?.kind;
  return kind !== undefined && (kind === "preview" || WINDOW_KINDS.has(kind));
}

/** Closes a tool's window without bringing its tab back. */
function dropToolWindow(popout: ToolPopout) {
  places.delete(popout.name);
  closePopout(popout);
}

/** Moves a tab to a window of its own. False where windows are not offered. */
export function moveTabToNewWindow(tab: PaneTab): boolean {
  if (!windowsOffered()) return false;
  void moveTab(tab);
  return true;
}

async function moveTab(tab: PaneTab) {
  const m = await getMessages();
  const threadRef = paneTabThreadRef(tab);
  if (threadRef === null || isThreadPoppedOut(threadRef)) return;
  if (tab.kind === "server") return popOutThread(threadRef, m);
  const kind = isChatTab(tab) ? null : readToolSurface(tab)?.kind;
  if (tab.kind === "tool" && kind && WINDOW_KINDS.has(kind)) {
    const opened = await openToolWindow(tab).catch(() => false);
    if (!opened) toastManager.add({ type: "error", title: m(msg("Could not open the window")) });
    return;
  }
  toastManager.add({
    type: "info",
    title:
      kind === "preview"
        ? m(msg("Browser tabs stay in the main window"))
        : tab.kind === "draft"
          ? m(msg("Send a message first to move this chat to its own window"))
          : m(msg("This tab stays in the main window")),
    ...(kind === "preview"
      ? { description: m(msg("Moving the page to another window would close it.")) }
      : {}),
  });
}

export async function openToolWindow(tab: ToolTab): Promise<boolean> {
  const { threadRef, surfaceId } = tab;
  const key = chatTabKey(tab);
  // A preview file's tab would give way to the next file, also in its own window.
  keepChatPaneTab(tab);
  let place: ClosedPaneTab | null = null;
  const find = () => useThreadPopoutStore.getState().popouts.find((popout) => popout.key === key);
  const opened = await openToolPopout(
    key,
    threadRef,
    {
      surfaceId,
      onThreadGone: () => {
        for (const popout of poppedOutTools(threadRef)) dropToolWindow(popout);
      },
    },
    () => import("./components/ToolPopoutView"),
    () => {
      const { layout } = useChatPaneStore.getState();
      const pane = findChatPane(layout, tab);
      if (!pane || readToolSurface(tab) === null || isThreadPoppedOut(threadRef)) return false;
      const result = closePaneTab(layout, pane.id, key);
      place = result.closed;
      updateChatPaneLayout(() => keepLastChatPane(result.layout));
      return true;
    },
  );
  const popout = find();
  if (!popout || place === null) return opened;
  places.set(popout.name, place);
  if (paneRouter) void followPaneFocus(paneRouter, { replace: true });
  const surface = readToolSurface(tab);
  if (surface?.kind === "terminal") focusTerminal(threadRef, surface.activeTerminalId);
  return opened;
}

const hasSurface = (panel: ThreadRightPanelState, id: string) =>
  panel.surfaces.some((surface) => surface.id === id);

/**
 * Keeps a thread's tool windows on their surfaces as its panel changes, and hides those surfaces
 * from the layout: `without` leaves them out of a panel state.
 */
export function followToolWindows(
  threadRef: ScopedThreadRef,
  before: ThreadRightPanelState,
  after: ThreadRightPanelState,
) {
  const hidden = new Set<string>();
  for (const popout of poppedOutTools(threadRef)) {
    const { surfaceId } = popout.tool;
    hidden.add(surfaceId);
    if (hasSurface(after, surfaceId)) continue;
    const index = before.surfaces.findIndex((surface) => surface.id === surfaceId);
    const old = before.surfaces[index];
    const successor =
      old &&
      after.surfaces.find(
        (surface, at) =>
          !hasSurface(before, surface.id) &&
          !hidden.has(surface.id) &&
          takesPlaceOf(old, surface, at === index),
      );
    if (!successor) {
      dropToolWindow(popout);
      continue;
    }
    hidden.add(successor.id);
    moveToolPopout(
      popout,
      chatTabKey({ kind: "tool", threadRef, surfaceId: successor.id }),
      successor.id,
    );
  }
  return {
    without: (panel: ThreadRightPanelState): ThreadRightPanelState =>
      hidden.size === 0
        ? panel
        : {
            ...panel,
            surfaces: panel.surfaces.filter((surface) => !hidden.has(surface.id)),
            activeSurfaceId:
              panel.activeSurfaceId !== null && hidden.has(panel.activeSurfaceId)
                ? null
                : panel.activeSurfaceId,
          },
    reveal: (surfaceId: string | undefined) => {
      const popout = poppedOutTools(threadRef).find(({ tool }) => tool.surfaceId === surfaceId);
      if (popout) revealPopout(popout);
    },
  };
}

/** Brings a closed window's tab back, and gives a thread that gets its own window its tools. */
export function followPopoutWindows(router: AnyRouter): () => void {
  paneRouter = router;
  const stop = useThreadPopoutStore.subscribe((state, previous) => {
    if (state.popouts === previous.popouts) return;
    for (const popout of state.popouts) {
      // The thread's window draws all of its tools, and a terminal draws once.
      if (popout.tool === null && !previous.popouts.includes(popout))
        for (const tool of poppedOutTools(popout.threadRef)) closePopout(tool);
    }
    const names = new Set(state.popouts.map((popout) => popout.name));
    for (const { name, threadRef, tool } of previous.popouts) {
      const place = places.get(name);
      if (tool === null || names.has(name) || !place) continue;
      places.delete(name);
      const tab: ToolTab = { kind: "tool", threadRef, surfaceId: tool.surfaceId };
      if (readToolSurface(tab) === null) continue;
      updateChatPaneLayout((layout) =>
        reopenPaneTab(layout, { ...place, tab }, chatPaneGridSize()),
      );
      void followPaneFocus(router);
      requestPaneFocus();
    }
  });
  // Reloading or quitting closes the windows too, and the saved layout needs their tabs.
  const returnTools = () => {
    for (const popout of useThreadPopoutStore.getState().popouts)
      if (popout.tool) closePopout(popout);
  };
  window.addEventListener("pagehide", returnTools);
  return () => {
    stop();
    window.removeEventListener("pagehide", returnTools);
  };
}
