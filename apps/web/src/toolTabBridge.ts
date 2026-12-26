import type { AnyRouter } from "@tanstack/react-router";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";

import {
  activeChatTab,
  allPaneTabs,
  type ChatPane,
  type ChatPaneLayout,
  type ChatPaneSize,
  chatPanes,
  chatTabKey,
  type ClosedPaneTab,
  closePaneTab,
  closePaneTabs,
  findChatPane,
  findPaneTabWindow,
  focusedChatPane,
  keepLastChatPane,
  MAIN_PANE_WINDOW,
  openPaneTab,
  type PaneLayouts,
  paneWindowId,
  paneWindowIds,
  paneWindowSpace,
  pinChatTab,
  placeToolTab,
  removeChatTab,
  replaceChatTab,
  rewriteChatThreadRef,
  setWindowPaneLayout,
  showsSingleChatPane,
  type ToolTab,
  windowPaneLayout,
} from "./chatPaneLayout.logic";
import {
  askedPaneId,
  chatPaneGridSize,
  followPaneFocus,
  forgetClosedPlaces,
  ownerChatKeys,
  paneTabThreadRef,
  readToolSurface,
  rememberClosedTab,
  requestPaneFocus,
  setChatPaneRouter,
} from "./chatPaneActions";
import { updateChatPaneLayout, updatePaneLayouts, useChatPaneStore } from "./chatPaneStore";
import { panelSurfaceMiniPlayerSource } from "./components/preview/agentOpenedPreviews";
import { useComposerDraftStore } from "./composerDraftStore";
import { getClientSettings } from "./hooks/useSettings";
import { isEditableFocused } from "./lib/editableFocus";
import { resolveStorage } from "./lib/storage";
import { isTerminalFocused } from "./lib/terminalFocus";
import { previewMiniPlayerSourceKey, usePreviewMiniPlayerStore } from "./previewMiniPlayerStore";
import { setActivePreviewTab } from "./previewStateStore";
import {
  isPreviewFileSurface,
  ISSUES_PANEL_REF,
  PULL_REQUESTS_PANEL_REF,
  type RightPanelSurface,
  selectThreadRightPanelState,
  type ThreadRightPanelState,
  useRightPanelStore,
} from "./rightPanelStore";
import { paneWindowInUse, paneWindowView, revealPaneWindow } from "./threadPopoutStore";

/**
 * Keeps the tool tabs of the editor layout in step with `rightPanelStore`, which owns what they
 * show. The store's changes place, swap and close tabs; the tabs on screen are written back as
 * each thread's open panel and active surface, so code that reads those keeps working.
 */

export interface PanelChange {
  readonly threadRef: ScopedThreadRef;
  readonly before: ThreadRightPanelState;
  readonly after: ThreadRightPanelState;
  /** The user did it, as the store's action count says; otherwise an agent or a sync did. */
  readonly byUser: boolean;
  readonly closing: boolean;
}

export interface PaneContext {
  readonly size: ChatPaneSize;
  /** The group whose own menu asked for the tab. */
  readonly askedPaneId: number | null;
  /** The keys the thread's chat tab can have. */
  readonly ownerChatKeys: ReadonlySet<string>;
  /** Whether the layout is the one for a surface. Each window's layout follows only its own. */
  readonly isHere?: (surfaceId: string) => boolean;
  /** Whether another window shows the thread's chat, so a tool here opens beside the focused tab. */
  readonly chatElsewhere?: boolean;
  /** Whether a text field or terminal has the keyboard. */
  readonly typing: boolean;
  readonly holdsFiles: (tab: ToolTab) => boolean;
  /** Whether a sync added the tab and the user has not seen it, so its place means nothing. */
  readonly unseen: (tab: ToolTab) => boolean;
}

export interface PanelFollowed {
  readonly layout: ChatPaneLayout;
  /** Preview tabs another preview took the place of, whose surfaces nothing shows any more. */
  readonly replaced: ReadonlyArray<ToolTab>;
  readonly closed: ReadonlyArray<ClosedPaneTab>;
  /** The tab a user action asked for. */
  readonly opened: ToolTab | null;
  /** Tabs added behind the others. */
  readonly behind: ReadonlyArray<ToolTab>;
}

const isFileSurface = (surface: RightPanelSurface) =>
  surface.kind === "files" || surface.kind === "file";

/** Whether `next` took the place of `old` in its thread's panel, rather than joining it. */
function takesPlaceOf(old: RightPanelSurface, next: RightPanelSurface, sameIndex: boolean) {
  if (isFileSurface(old) && isFileSurface(next)) {
    return (
      sameIndex || old.kind === "files" || (isPreviewFileSurface(old) && isPreviewFileSurface(next))
    );
  }
  if (old.kind !== next.kind) return false;
  return old.id === "browser:new" || old.id === "device";
}

/** The surface a user action opened, or null when it changed something else, such as a name. */
function requestedSurface({
  before,
  after,
}: Pick<PanelChange, "before" | "after">): RightPanelSurface | null {
  const active = after.surfaces.find((surface) => surface.id === after.activeSurfaceId);
  if (!after.isOpen || !active || active.kind === "thread") return null;
  if (active.id !== before.activeSurfaceId) return active;
  const changed = after.surfaces.filter((surface) => !before.surfaces.includes(surface));
  return changed.length === 0 || changed.includes(active) ? active : null;
}

export function followPanelChange(
  layout: ChatPaneLayout,
  change: PanelChange,
  context: PaneContext,
): PanelFollowed {
  const { threadRef, before, after, byUser, closing } = change;
  const threadKey = scopedThreadKey(threadRef);
  const { size, holdsFiles, isHere = () => true } = context;
  const toolTab = (surface: RightPanelSurface): ToolTab => ({
    kind: "tool",
    threadRef,
    surfaceId: surface.id,
  });
  const ownTabs = (pane: ChatPane) =>
    pane.tabs.filter(
      (tab): tab is ToolTab => tab.kind === "tool" && scopedThreadKey(tab.threadRef) === threadKey,
    );
  const modeOf = (surface: RightPanelSurface) =>
    isPreviewFileSurface(surface) ? "preview" : "pinned";
  const wasThere = (surface: RightPanelSurface) =>
    before.surfaces.some((entry) => entry.id === surface.id);

  let next = layout;
  const closed: ClosedPaneTab[] = [];
  const behind: ToolTab[] = [];
  const added = after.surfaces.filter(
    (surface) => surface.kind !== "thread" && !wasThere(surface) && isHere(surface.id),
  );
  const joining = [...added];
  for (const tab of chatPanes(layout.root).flatMap(ownTabs)) {
    if (after.surfaces.some((surface) => surface.id === tab.surfaceId)) continue;
    const index = before.surfaces.findIndex((surface) => surface.id === tab.surfaceId);
    const old = before.surfaces[index];
    const successor = old
      ? joining.findIndex((surface) =>
          takesPlaceOf(old, surface, after.surfaces.indexOf(surface) === index),
        )
      : -1;
    if (successor !== -1) {
      const [surface] = joining.splice(successor, 1);
      next = replaceChatTab(next, chatTabKey(tab), toolTab(surface!));
      continue;
    }
    const pane = findChatPane(next, tab)!;
    if (byUser && closing) {
      const result = closePaneTab(next, pane.id, chatTabKey(tab));
      if (result.closed) closed.push(result.closed);
      next = result.layout;
    } else next = removeChatTab(next, pane.id, chatTabKey(tab));
  }
  for (const surface of after.surfaces) {
    const old = before.surfaces.find((entry) => entry.id === surface.id);
    if (old && isPreviewFileSurface(old) && !isPreviewFileSurface(surface)) {
      next = pinChatTab(next, toolTab(surface));
    }
  }

  const ownerPane = () =>
    chatPanes(next.root).find(
      (pane) => pane.activeTabKey !== null && context.ownerChatKeys.has(pane.activeTabKey),
    ) ?? (context.chatElsewhere ? focusedChatPane(next) : undefined);
  /** Adds a tab nobody asked to see: behind the others, without changing the grid. */
  const addBehind = (surface: RightPanelSurface) => {
    const owner = ownerPane();
    if (!owner || findChatPane(next, toolTab(surface))) return;
    const beside = chatPanes(next.root).find((pane) => pane !== owner && ownTabs(pane).length > 0);
    behind.push(toolTab(surface));
    next = placeToolTab(next, toolTab(surface), {
      // A page's session can arrive before the menu action that is opening it finishes.
      askedPaneId: context.askedPaneId ?? beside?.id ?? null,
      fromPaneId: owner.id,
      size,
      holdsFiles,
      split: false,
      mode: modeOf(surface),
      reveal: "none",
    });
  };
  /** Shows a tab without moving the keyboard, or adds it behind when it would cover the user's. */
  const reveal = (surface: RightPanelSurface) => {
    const tab = toolTab(surface);
    const existing = findChatPane(next, tab);
    if (existing) {
      if (existing.id === next.focusedPaneId && context.typing) return;
      next = openPaneTab(next, tab, { paneId: existing.id, mode: "route", reveal: "activate" });
      return;
    }
    const owner = ownerPane();
    if (!owner) return;
    next = placeToolTab(next, tab, {
      fromPaneId: owner.id,
      size,
      holdsFiles,
      mode: modeOf(surface),
      reveal: "none",
    });
    const pane = findChatPane(next, tab)!;
    if (pane.id !== next.focusedPaneId) {
      next = openPaneTab(next, tab, { paneId: pane.id, mode: "route", reveal: "activate" });
    }
  };

  let opened: ToolTab | null = null;
  let replaced: ToolTab[] = [];
  if (closing) {
    // Closing picks a neighbor in the store; the group picks its own.
  } else if (byUser) {
    const surface = requestedSurface(change);
    const hidden = before.surfaces.find((entry) => entry.id === before.activeSurfaceId);
    if (surface && isHere(surface.id)) {
      opened = toolTab(surface);
      const unseenPane = context.unseen(opened) ? findChatPane(next, opened) : undefined;
      if (unseenPane) next = removeChatTab(next, unseenPane.id, chatTabKey(opened));
      const tabs = chatPanes(next.root).flatMap((pane) => pane.tabs);
      const focused = focusedChatPane(next);
      const shown = focused && activeChatTab(focused);
      const fromOwnTool = shown?.kind === "tool" && scopedThreadKey(shown.threadRef) === threadKey;
      next = placeToolTab(next, opened, {
        askedPaneId: context.askedPaneId ?? (fromOwnTool ? focused!.id : null),
        fromPaneId: ownerPane()?.id ?? next.focusedPaneId,
        size,
        holdsFiles,
        mode: modeOf(surface),
      });
      replaced = tabs.filter(
        (tab): tab is ToolTab => tab.kind === "tool" && !findChatPane(next, tab),
      );
    } else if (before.isOpen && !after.isOpen && hidden) {
      // Hiding the panel, as moving its browser into a floating preview does, puts the tab away.
      const pane = findChatPane(next, toolTab(hidden));
      if (pane) next = removeChatTab(next, pane.id, chatTabKey(toolTab(hidden)));
    }
  } else {
    const active = after.surfaces.find((surface) => surface.id === after.activeSurfaceId);
    // When the active surface left, the store fell back to another one, which nobody revealed.
    const fellBack =
      before.activeSurfaceId !== null &&
      !after.surfaces.some((surface) => surface.id === before.activeSurfaceId);
    if (
      active &&
      active.kind !== "thread" &&
      isHere(active.id) &&
      after.isOpen &&
      (!before.isOpen || active.id !== before.activeSurfaceId) &&
      (!fellBack || added.includes(active))
    ) {
      reveal(active);
    }
  }
  for (const surface of added) {
    if (surface.id !== opened?.surfaceId) addBehind(surface);
  }
  return { layout: next, replaced, closed, opened, behind };
}

/** The windows as one thread's panel change leaves them. */
interface PanelFollowedInWindows extends Omit<PanelFollowed, "layout"> {
  readonly layouts: PaneLayouts;
}

/**
 * Applies a panel change to every window. A surface stays in the window that has its tab, and one
 * that takes another's place goes to that tab's window. A new one opens where it was asked for:
 * the group whose menu asked, the focused tool of the same thread, then the chat's window, the one
 * in use first. Pages are always the main window's.
 */
export function followPanelChangeInWindows(
  current: PaneLayouts,
  change: PanelChange,
  context: Omit<PaneContext, "isHere" | "chatElsewhere" | "size" | "typing"> & {
    readonly sizeOf: (windowId: number) => ChatPaneSize;
    readonly isTyping: (windowId: number) => boolean;
    readonly windowInUse: number;
  },
): PanelFollowedInWindows {
  const { threadRef, before, after, byUser } = change;
  let layouts = current;
  const threadKey = scopedThreadKey(threadRef);
  const ids = paneWindowIds(layouts);
  const windowOf = (surfaceId: string) =>
    findPaneTabWindow(layouts, { kind: "tool", threadRef, surfaceId }, MAIN_PANE_WINDOW);
  const showsChat = (id: number) =>
    chatPanes(windowPaneLayout(layouts, id).root).some(
      ({ activeTabKey }) => activeTabKey !== null && context.ownerChatKeys.has(activeTabKey),
    );
  const showsOwnTool = (id: number) => {
    const pane = focusedChatPane(windowPaneLayout(layouts, id));
    const tab = pane && activeChatTab(pane);
    return tab?.kind === "tool" && scopedThreadKey(tab.threadRef) === threadKey;
  };
  const asked = context.askedPaneId === null ? undefined : paneWindowId(context.askedPaneId);
  const holdsChat = (id: number) =>
    chatPanes(windowPaneLayout(layouts, id).root).some((pane) =>
      pane.tabs.some((tab) => context.ownerChatKeys.has(chatTabKey(tab))),
    );
  // What a workspace's window asks for stays in the workspace, also while the main one has the chat.
  const { windowInUse } = context;
  const workspace = byUser ? paneWindowSpace(layouts, windowInUse) : null;
  const places =
    workspace === null ? ids : ids.filter((id) => paneWindowSpace(layouts, id) === workspace);
  const chatWindow = showsChat(windowInUse) ? windowInUse : places.find(showsChat);
  const newHome =
    asked !== undefined && ids.includes(asked)
      ? asked
      : byUser && showsOwnTool(windowInUse)
        ? windowInUse
        : (chatWindow ??
          places.find(holdsChat) ??
          (workspace === null ? MAIN_PANE_WINDOW : windowInUse));
  const requested = byUser && !change.closing ? requestedSurface(change) : null;
  const from = requested && windowOf(requested.id);
  // A workspace and the main window can show the same chat, so a tool goes to the one that asks.
  if (
    requested &&
    requested.kind !== "preview" &&
    from !== undefined &&
    from !== null &&
    paneWindowSpace(layouts, from) !== paneWindowSpace(layouts, newHome)
  )
    layouts = closePaneTabs(layouts, [{ kind: "tool", threadRef, surfaceId: requested.id }]);
  const homeOf = (surface: RightPanelSurface, index: number) => {
    if (surface.kind === "preview") return MAIN_PANE_WINDOW;
    const own = windowOf(surface.id);
    if (own !== undefined) return own;
    const old = before.surfaces.find(
      (entry, at) =>
        !after.surfaces.some(({ id }) => id === entry.id) &&
        windowOf(entry.id) !== undefined &&
        takesPlaceOf(entry, surface, at === index),
    );
    return (old && windowOf(old.id)) ?? newHome;
  };
  const homes = new Map<string, number>(
    after.surfaces.map((surface, index) => [surface.id, homeOf(surface, index)]),
  );
  return ids.reduce<PanelFollowedInWindows>(
    (all, id) => {
      const { layout, ...result } = followPanelChange(windowPaneLayout(all.layouts, id), change, {
        ...context,
        askedPaneId: asked === id ? context.askedPaneId : null,
        size: context.sizeOf(id),
        typing: context.isTyping(id),
        isHere: (surfaceId) => homes.get(surfaceId) === id,
        chatElsewhere: chatWindow !== undefined && chatWindow !== id,
      });
      return {
        layouts: setWindowPaneLayout(
          all.layouts,
          id,
          id === MAIN_PANE_WINDOW ? keepLastChatPane(layout) : layout,
        ),
        replaced: [...all.replaced, ...result.replaced],
        closed: [...all.closed, ...result.closed],
        behind: [...all.behind, ...result.behind],
        opened: all.opened ?? result.opened,
      };
    },
    { layouts, replaced: [], closed: [], opened: null, behind: [] },
  );
}

/** Puts a panel saved by an older version beside its thread's chat, which keeps the focus. */
export function placeSavedPanel(
  layout: ChatPaneLayout,
  threadRef: ScopedThreadRef,
  panel: ThreadRightPanelState,
  fromPaneId: number,
  size: ChatPaneSize,
): ChatPaneLayout {
  const surfaces = panel.surfaces.filter((surface) => surface.kind !== "thread");
  if (!panel.isOpen || surfaces.length === 0) return layout;
  const toolTab = ({ id }: RightPanelSurface): ToolTab => ({
    kind: "tool",
    threadRef,
    surfaceId: id,
  });
  const active = surfaces.find((surface) => surface.id === panel.activeSurfaceId) ?? surfaces[0]!;
  let next = layout;
  let paneId: number | null = null;
  for (const surface of surfaces) {
    const tab = toolTab(surface);
    next = placeToolTab(next, tab, {
      askedPaneId: paneId,
      fromPaneId,
      size,
      holdsFiles: () => false,
      mode: isPreviewFileSurface(surface) ? "preview" : "pinned",
      reveal: "none",
    });
    paneId ??= findChatPane(next, tab)!.id;
  }
  return paneId === fromPaneId
    ? next
    : openPaneTab(next, toolTab(active), { paneId, mode: "route", reveal: "activate" });
}

/** The tool tabs on screen, the focused group's first. */
function shownToolTabs(layout: ChatPaneLayout, size: ChatPaneSize): ToolTab[] {
  const focused = focusedChatPane(layout);
  const others = showsSingleChatPane(layout, size)
    ? []
    : chatPanes(layout.root).filter((pane) => pane !== focused);
  return (focused ? [focused, ...others] : others)
    .map(activeChatTab)
    .filter((tab): tab is ToolTab => tab?.kind === "tool");
}

/** A thread's panel as its tabs on screen (`shownIds`, the focused one first) make it. */
export function panelOnScreen(
  panel: ThreadRightPanelState,
  shownIds: ReadonlyArray<string>,
  focusedId: string | null,
): ThreadRightPanelState {
  const activeSurfaceId =
    focusedId ??
    (panel.activeSurfaceId !== null && shownIds.includes(panel.activeSurfaceId)
      ? panel.activeSurfaceId
      : (shownIds[0] ?? panel.activeSurfaceId));
  const isOpen = shownIds.length > 0;
  return panel.isOpen === isOpen && panel.activeSurfaceId === activeSurfaceId
    ? panel
    : { ...panel, isOpen, activeSurfaceId };
}

const NO_PANEL: ThreadRightPanelState = { isOpen: false, activeSurfaceId: null, surfaces: [] };
const PAGE_PANEL_KEYS = new Set(
  [PULL_REQUESTS_PANEL_REF, ISSUES_PANEL_REF].map((ref) => scopedThreadKey(ref)),
);
const isThreadPanel = (threadKey: string) =>
  !PAGE_PANEL_KEYS.has(threadKey) && !threadKey.endsWith(":workflows-panel");

const editorLayoutOn = () => getClientSettings().layoutMode === "vscode";

const holdsFiles = (tab: ToolTab) => {
  const surface = readToolSurface(tab);
  return surface !== null && isFileSurface(surface);
};

// The bridge's own store writes are not actions to follow.
let writing = false;

function writePanels(
  update: (panels: Record<string, ThreadRightPanelState>) => Record<string, ThreadRightPanelState>,
) {
  const { byThreadKey } = useRightPanelStore.getState();
  const next = update(byThreadKey);
  if (next === byThreadKey) return;
  writing = true;
  try {
    useRightPanelStore.setState({ byThreadKey: next });
  } finally {
    writing = false;
  }
}

/** Drops surfaces without the history entry a user's close leaves. */
function forgetSurfaces(tabs: ReadonlyArray<ToolTab>) {
  writePanels((panels) => {
    const next = { ...panels };
    for (const tab of tabs) {
      const key = scopedThreadKey(tab.threadRef);
      const panel = next[key];
      if (!panel) continue;
      const surfaces = panel.surfaces.filter((surface) => surface.id !== tab.surfaceId);
      next[key] = {
        ...panel,
        surfaces,
        activeSurfaceId: surfaces.some((surface) => surface.id === panel.activeSurfaceId)
          ? panel.activeSurfaceId
          : (surfaces[0]?.id ?? null),
      };
    }
    return next;
  });
}

const SAVED_PANEL_PLACED_KEY = "t3code:chat-pane-tools:v1";
const panelStorage = () =>
  resolveStorage(typeof window === "undefined" ? undefined : window.localStorage);
let panelPlaced = false;

/** Whether this browser ever turned a saved panel into tabs, which happens once. */
function savedPanelPlaced() {
  panelPlaced ||= panelStorage().getItem(SAVED_PANEL_PLACED_KEY) !== null;
  return panelPlaced;
}

let threadsWithTabs: ReadonlySet<string> = new Set();
const unseenTabs = new Set<string>();
let focusedToolKey: string | null = null;

/** Writes the tabs on screen back as each thread's open panel and active surface. */
export function writeShownTabs() {
  const layouts = useChatPaneStore.getState();
  // Until the panel an older version saved has its tabs, no tab on screen does not mean closed.
  if (layouts.layout.root === null || !savedPanelPlaced()) return;
  const inUse = paneWindowInUse();
  const ids = [inUse, ...paneWindowIds(layouts).filter((id) => id !== inUse)];
  const shown = ids.flatMap((id) =>
    shownToolTabs(windowPaneLayout(layouts, id), chatPaneGridSize(id)),
  );
  for (const tab of shown) unseenTabs.delete(chatTabKey(tab));
  const pane = focusedChatPane(windowPaneLayout(layouts, inUse));
  const active = pane && activeChatTab(pane);
  const focused = active?.kind === "tool" ? active : null;
  const withTabs = new Set<string>();
  const affected = new Set(threadsWithTabs);
  for (const group of ids.flatMap((id) => chatPanes(windowPaneLayout(layouts, id).root))) {
    for (const tab of group.tabs) {
      if (tab.kind === "tool") withTabs.add(scopedThreadKey(tab.threadRef));
    }
    const owner = activeChatTab(group);
    const ref = owner && paneTabThreadRef(owner);
    if (ref) affected.add(scopedThreadKey(ref));
  }
  for (const key of withTabs) affected.add(key);
  threadsWithTabs = withTabs;
  writePanels((panels) => {
    const next = { ...panels };
    let changed = false;
    for (const key of affected) {
      const panel = panels[key];
      const threadRef = parseScopedThreadKey(key);
      if (!panel || !threadRef) continue;
      const ids = shown
        .filter((tab) => scopedThreadKey(tab.threadRef) === key)
        .map((tab) => tab.surfaceId);
      const written = panelOnScreen(
        panel,
        ids,
        focused && scopedThreadKey(focused.threadRef) === key ? focused.surfaceId : null,
      );
      if (written === panel) continue;
      next[key] = written;
      changed = true;
    }
    return changed ? next : panels;
  });
  // A page or device draws in one place, so its tab coming on screen ends its floating preview.
  const miniPlayer = usePreviewMiniPlayerStore.getState();
  for (const tab of shown) {
    const source = panelSurfaceMiniPlayerSource(readToolSurface(tab));
    const floating = miniPlayer.byThreadKey[scopedThreadKey(tab.threadRef)]?.source;
    if (
      source &&
      floating &&
      previewMiniPlayerSourceKey(source) === previewMiniPlayerSourceKey(floating)
    ) {
      miniPlayer.close(tab.threadRef);
    }
  }
  const key = focused && chatTabKey(focused);
  if (key === focusedToolKey) return;
  focusedToolKey = key;
  const surface = focused && readToolSurface(focused);
  if (focused && surface?.kind === "preview" && surface.resourceId) {
    setActivePreviewTab(focused.threadRef, surface.resourceId);
  }
}

type PanelStore = ReturnType<typeof useRightPanelStore.getState>;

function followPanels(router: AnyRouter, state: PanelStore, previous: PanelStore) {
  if (writing || state.byThreadKey === previous.byThreadKey || !editorLayoutOn()) return;
  const layouts = useChatPaneStore.getState();
  if (layouts.layout.root === null) return;
  const isTyping = (windowId: number) => {
    const doc = paneWindowView(windowId)?.document;
    return doc !== undefined && (isEditableFocused(doc.activeElement) || isTerminalFocused(doc));
  };
  const windowInUse = paneWindowInUse();
  const replaced: ToolTab[] = [];
  let next: PaneLayouts = layouts;
  let opened: ToolTab | null = null;
  let closedByUser = false;
  for (const key of new Set([
    ...Object.keys(previous.byThreadKey),
    ...Object.keys(state.byThreadKey),
  ])) {
    const before = previous.byThreadKey[key] ?? NO_PANEL;
    const after = state.byThreadKey[key] ?? NO_PANEL;
    const threadRef = parseScopedThreadKey(key);
    if (before === after || threadRef === null || !isThreadPanel(key)) continue;
    const result = followPanelChangeInWindows(
      next,
      {
        threadRef,
        before,
        after,
        byUser:
          state.userActionRevisionByThreadKey[key] !== previous.userActionRevisionByThreadKey[key],
        closing: state.closeRevisionByThreadKey[key] !== previous.closeRevisionByThreadKey[key],
      },
      {
        sizeOf: chatPaneGridSize,
        isTyping,
        windowInUse,
        askedPaneId: askedPaneId(key),
        unseen: (tab) => unseenTabs.has(chatTabKey(tab)),
        ownerChatKeys: ownerChatKeys(threadRef),
        holdsFiles,
      },
    );
    next = result.layouts;
    replaced.push(...result.replaced);
    for (const tab of result.behind) unseenTabs.add(chatTabKey(tab));
    for (const closed of result.closed) rememberClosedTab(closed);
    closedByUser ||= result.closed.length > 0;
    if (result.opened) {
      opened = result.opened;
      const windowId = findPaneTabWindow(next, opened, windowInUse)!;
      const layout = windowPaneLayout(next, windowId);
      if (
        chatPanes(layout.root).length > 1 &&
        useRightPanelStore.getState().consumeMaximizeRequest(threadRef)
      ) {
        next = setWindowPaneLayout(next, windowId, { ...layout, maximized: true });
      }
    }
  }
  updatePaneLayouts(() => next);
  if (replaced.length > 0) forgetSurfaces(replaced);
  writeShownTabs();
  const settled = useChatPaneStore.getState();
  const focusOf = (value: PaneLayouts, windowId: number) => {
    const pane = focusedChatPane(windowPaneLayout(value, windowId));
    return `${String(pane?.id)}:${String(pane?.activeTabKey)}`;
  };
  const openedIn = opened && findPaneTabWindow(settled, opened, windowInUse);
  const mainMoved = focusOf(settled, MAIN_PANE_WINDOW) !== focusOf(layouts, MAIN_PANE_WINDOW);
  if (openedIn === MAIN_PANE_WINDOW || mainMoved)
    void followPaneFocus(router, { replace: openedIn !== MAIN_PANE_WINDOW });
  if (opened !== null) {
    const windowId = openedIn ?? MAIN_PANE_WINDOW;
    revealPaneWindow(windowId);
    requestPaneFocus(windowId);
    return;
  }
  for (const windowId of paneWindowIds(settled)) {
    if (focusOf(settled, windowId) === focusOf(layouts, windowId)) continue;
    if (closedByUser || !isTyping(windowId)) requestPaneFocus(windowId);
  }
}

/** Drops tabs whose surface is gone, as after using another layout or another window. */
function dropMissingTools() {
  updatePaneLayouts((layouts) =>
    closePaneTabs(
      layouts,
      allPaneTabs(layouts).filter((tab) => tab.kind === "tool" && readToolSurface(tab) === null),
    ),
  );
}

/**
 * Readies the saved layout for a window that just started showing it. The first time ever, the
 * shown chat's open panel becomes tabs beside it.
 */
export function adoptSavedPanels(routeRef: ScopedThreadRef | null) {
  dropMissingTools();
  if (!savedPanelPlaced()) {
    const { byThreadKey } = useRightPanelStore.getState();
    updateChatPaneLayout((layout) => {
      const pane = focusedChatPane(layout);
      return routeRef && pane
        ? placeSavedPanel(
            layout,
            routeRef,
            selectThreadRightPanelState(byThreadKey, routeRef),
            pane.id,
            chatPaneGridSize(),
          )
        : layout;
    });
    panelStorage().setItem(SAVED_PANEL_PLACED_KEY, "true");
  }
  writeShownTabs();
}

/** Moves a draft's tabs with it when sending it creates its thread somewhere else. */
function followMovedDrafts() {
  for (const draft of Object.values(useComposerDraftStore.getState().draftThreadsByThreadKey)) {
    if (!draft.promotedTo) continue;
    const from = { environmentId: draft.environmentId, threadId: draft.threadId };
    const to = draft.promotedTo;
    const fromKey = scopedThreadKey(from);
    const toKey = scopedThreadKey(to);
    if (fromKey === toKey) continue;
    writePanels((panels) => {
      const panel = panels[fromKey];
      if (!panel || panels[toKey]) return panels;
      // Terminals and pages belong to the machine they run on.
      const surfaces = panel.surfaces.filter(
        (surface) => surface.kind !== "terminal" && surface.kind !== "preview",
      );
      return { ...panels, [toKey]: { ...panel, surfaces } };
    });
    for (const id of paneWindowIds(useChatPaneStore.getState()))
      updateChatPaneLayout((layout) => rewriteChatThreadRef(layout, from, to), id);
    dropMissingTools();
  }
}

let uninstall: (() => void) | undefined;

export function installChatPaneNavigation(router: AnyRouter) {
  uninstall?.();
  setChatPaneRouter(router);
  const stops = [
    useRightPanelStore.subscribe((state, previous) => followPanels(router, state, previous)),
    useChatPaneStore.subscribe((state, previous) => {
      if (state.windows !== previous.windows) {
        const ids = paneWindowIds(state);
        for (const { id } of previous.windows) if (!ids.includes(id)) forgetClosedPlaces(id);
      }
      if (
        (state.layout !== previous.layout || state.windows !== previous.windows) &&
        editorLayoutOn()
      )
        writeShownTabs();
    }),
    useComposerDraftStore.subscribe((state, previous) => {
      if (state.draftThreadsByThreadKey !== previous.draftThreadsByThreadKey && editorLayoutOn())
        followMovedDrafts();
    }),
  ];
  uninstall = () => {
    for (const stop of stops) stop();
  };
}
