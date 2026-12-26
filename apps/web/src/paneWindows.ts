import { getMessages, msg } from "gt-react";

import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  chatPaneGridSize,
  closeWorkspace,
  ownerChatKeys,
  paneTabThreadRef,
  returnWindowTabs,
  windowThread,
} from "./chatPaneActions";
import {
  chatPanes,
  chatTabKey,
  closeWorkspaceChats,
  focusedChatPane,
  MAIN_PANE_WINDOW,
  type PaneWindow,
  type PaneWindowBounds,
  showsSingleChatPane,
  windowPaneLayout,
} from "./chatPaneLayout.logic";
import { updatePaneLayouts, useChatPaneStore } from "./chatPaneStore";
import { toastManager } from "./components/ui/toast";
import {
  closePanePopouts,
  closePopout,
  closeThreadPopout,
  findPanePopout,
  openPanePopout,
  paneWindowKey,
  setMainHoldsChat,
  type PoppedOutPanes,
  useThreadPopoutStore,
} from "./threadPopoutStore";
import { writeShownTabs } from "./toolTabBridge";
import { readProjects, readThreadShells } from "./state/entities";
import {
  areWorkspacesLoaded,
  readWorkspace,
  readWorkspaces,
  subscribeWorkspaces,
} from "./workspaces/data";
import { workspaceThreads } from "./workspaces/members";
import type { Workspace } from "./workspaces/types";

/**
 * The native windows of the editor layout. `chatPaneStore` says which windows there are and what
 * they show; this opens and closes native windows to match, and hears where the user puts them.
 */

// Wayland does not tell where windows are. The desktop app then reports a size without a place.
let positionsKnown = true;
export const windowPositionsKnown = () => positionsKnown;

function holdsChat(windowId: number): PoppedOutPanes["holdsChat"] {
  return (threadRef, shown = false) => {
    const layout = windowPaneLayout(useChatPaneStore.getState(), windowId);
    const keys = ownerChatKeys(threadRef);
    if (!shown)
      return chatPanes(layout.root).some((pane) =>
        pane.tabs.some((tab) => keys.has(chatTabKey(tab))),
      );
    const focused = focusedChatPane(layout);
    const single = showsSingleChatPane(layout, chatPaneGridSize(windowId));
    return (single && focused ? [focused] : chatPanes(layout.root)).some(
      ({ activeTabKey }) => activeTabKey !== null && keys.has(activeTabKey),
    );
  };
}

const isInStore = (windowId: number) =>
  useChatPaneStore.getState().windows.some((entry) => entry.id === windowId);

/** Closes the tabs of threads that a change to a workspace took out of its list. */
function closeChatsTakenOut(before: Workspace, after: Workspace) {
  const listed = (workspace: Workspace) =>
    workspaceThreads(workspace, readThreadShells(), readProjects()).shown;
  const kept = new Set(listed(after));
  const keys = new Set(
    listed(before)
      .filter((thread) => !kept.has(thread))
      .flatMap(({ environmentId, id }) => [...ownerChatKeys({ environmentId, threadId: id })]),
  );
  if (keys.size > 0) updatePaneLayouts((layouts) => closeWorkspaceChats(layouts, after.id, keys));
}

/** Keeps the native windows in step with the store until it is stopped, which closes them. */
export function startPaneWindows(
  View: PoppedOutPanes["View"],
  ensurePierreIconSprite: (doc: Document) => void,
): () => void {
  let stopped = false;
  let leaving = false;
  const opening = new Set<number>();
  const reported = new Map<string, PaneWindowBounds>();
  // Reloading or quitting closes the windows too, and they must come back.
  const isLeaving = () => stopped || leaving || window.desktopBridge?.isQuitting?.() === true;

  const saveBounds = (name: string) => {
    const bounds = reported.get(name);
    const popout = useThreadPopoutStore.getState().popouts.find((entry) => entry.name === name);
    if (!bounds || !popout?.panes) return;
    const { id } = popout.panes;
    updatePaneLayouts((layouts) => ({
      ...layouts,
      windows: layouts.windows.map((entry) => (entry.id === id ? { ...entry, bounds } : entry)),
    }));
  };

  const open = async ({ id, bounds, isHome = false }: PaneWindow) => {
    opening.add(id);
    const opened = await openPanePopout(
      {
        id,
        View,
        holdsChat: holdsChat(id),
        isHome,
        onClosed: () => {
          if (!isLeaving()) returnWindowTabs(id);
        },
      },
      ensurePierreIconSprite,
      bounds,
    ).catch(() => false);
    opening.delete(id);
    if (isLeaving()) return;
    const popout = findPanePopout(id);
    if (popout) saveBounds(popout.name);
    else if (isInStore(id)) {
      // It failed, or the user closed it before it showed anything.
      returnWindowTabs(id);
      if (!opened)
        toastManager.add({
          type: "error",
          title: (await getMessages())(msg("Could not open the window")),
        });
    }
    void sync();
  };

  const sync = () => {
    for (const { panes, ...popout } of useThreadPopoutStore.getState().popouts) {
      // This layout shows a thread as tabs, so a window the native layout opened for one goes.
      if (panes === null) {
        if (popout.threadRef) closeThreadPopout(popout.threadRef);
      } else if (!isInStore(panes.id)) closePopout(findPanePopout(panes.id));
    }
    return Promise.all(
      useChatPaneStore
        .getState()
        .windows.filter(({ id }) => !opening.has(id) && !findPanePopout(id))
        .map(open),
    );
  };

  const syncThreads = () => {
    const { paneThreads } = useThreadPopoutStore.getState();
    const next = Object.fromEntries(
      useChatPaneStore.getState().windows.map(({ id }) => {
        const target = windowThread(id);
        return [paneWindowKey(id), target && paneTabThreadRef(target)] as const;
      }),
    );
    // A quote is gone to once: a chat that leaves the screen starts afresh when it returns.
    const { citations } = useThreadPopoutStore.getState();
    const shownCitations = Object.entries(citations).filter(([key]) => {
      const ref = parseScopedThreadKey(key);
      return ref && useChatPaneStore.getState().windows.some(({ id }) => holdsChat(id)(ref, true));
    });
    if (shownCitations.length < Object.keys(citations).length)
      useThreadPopoutStore.setState({ citations: Object.fromEntries(shownCitations) });
    const keyOf = (ref: ScopedThreadRef | null | undefined) => ref && scopedThreadKey(ref);
    const keys = new Set([...Object.keys(paneThreads), ...Object.keys(next)]);
    if ([...keys].some((key) => keyOf(paneThreads[key]) !== keyOf(next[key])))
      useThreadPopoutStore.setState({ paneThreads: next });
  };

  // A deleted workspace's windows close. Their tabs stay for an undo, until the next start.
  let known: ReadonlyArray<Workspace> = [];
  const followWorkspaces = (starting = false) => {
    if (!areWorkspacesLoaded()) return;
    const before = known;
    known = readWorkspaces();
    for (const workspace of known) {
      const old = before.find(({ id }) => id === workspace.id);
      if (old) closeChatsTakenOut(old, workspace);
    }
    const { windows, closedWorkspaces = {} } = useChatPaneStore.getState();
    const open = windows.flatMap(({ workspaceId }) => workspaceId ?? []);
    for (const id of new Set([...open, ...(starting ? Object.keys(closedWorkspaces) : [])]))
      if (readWorkspace(id) === null) closeWorkspace(id, starting);
  };

  const onPageHide = () => {
    leaving = true;
  };
  window.addEventListener("pagehide", onPageHide);
  const hadFocus = document.hasFocus();
  const restores = useChatPaneStore.getState().windows.length > 0;
  const stops = [
    setMainHoldsChat(holdsChat(MAIN_PANE_WINDOW)),
    subscribeWorkspaces(() => followWorkspaces()),
    window.desktopBridge?.onThreadPopoutBounds?.((name, bounds) => {
      positionsKnown = bounds.x !== undefined;
      reported.set(name, bounds);
      saveBounds(name);
    }),
    useChatPaneStore.subscribe((state, previous) => {
      if (state !== previous) syncThreads();
      if (state.windows !== previous.windows) void sync();
    }),
    // The tab in use decides which of a thread's tools counts as its active one.
    useThreadPopoutStore.subscribe((state, previous) => {
      if (state.workingKey !== previous.workingKey) writeShownTabs();
    }),
    () => window.removeEventListener("pagehide", onPageHide),
  ];
  followWorkspaces(true);
  syncThreads();
  void sync().then(() => {
    // Each window opens in front, and the app starts in its main one.
    if (restores && hadFocus && !stopped) void window.desktopBridge?.revealWindow();
  });
  return () => {
    stopped = true;
    for (const stop of stops) stop?.();
    closePanePopouts();
  };
}
