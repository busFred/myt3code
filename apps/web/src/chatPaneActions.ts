import type { AnyRouter } from "@tanstack/react-router";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { getMessages, msg } from "gt-react";
import {
  activeChatTab,
  canAddChatPane,
  chatPanes,
  chatTabKey,
  type ClosedPaneTab,
  closePaneTab,
  closeThreadToolTabs,
  findChatPane,
  focusChatPane,
  focusedChatPane,
  isChatTab,
  keepLastChatPane,
  lastFocusedChatTab,
  moveChatTab,
  openChatTab,
  openPaneTab,
  openSideChatTab,
  pinChatTab,
  reconcilePromotedChatPanes,
  removeChatPane,
  removeChatTab,
  reopenPaneTab,
  resolvePromotedChatTarget,
  splitChatPane,
  toggleExpandedChatPane,
  type ChatPane,
  type ChatPaneDirection,
  type ChatPaneLayout,
  type PaneTab,
  type ToolTab,
} from "./chatPaneLayout.logic";
import { updateChatPaneLayout, useChatPaneStore } from "./chatPaneStore";
import { type ClosedView, useClosedViewStore } from "./closedViewStore";
import { openCommandPalette } from "./commandPaletteBus";
import { agentControlledBrowserCloseConfirmation } from "./components/ChatView.logic";
import { toastManager } from "./components/ui/toast";
import { useComposerDraftStore } from "./composerDraftStore";
import { createNewThreadHandler } from "./hooks/useHandleNewThread";
import { getClientSettings } from "./hooks/useSettings";
import { confirmTerminalClose } from "./lib/terminalCloseConfirm";
import { focusTerminal } from "./lib/terminalFocus";
import { requestWorkspaceFocus } from "./lib/workspaceFocus";
import { readLocalApi } from "./localApi";
import { readThreadPreviewState } from "./previewStateStore";
import {
  type RightPanelSurface,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "./rightPanelStore";
import { mSource as m } from "gt-react";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { readThreadShell } from "./state/entities";
import { environmentThreadShells } from "./state/threads";
import {
  buildDraftThreadRouteParams,
  buildThreadRouteParams,
  resolveThreadRouteTarget,
  type ThreadRouteTarget,
} from "./threadRoutes";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The focused tool tab, or the empty group (`group:<id>`), while the URL names its thread. */
    chatPaneFocus?: string;
  }
}

let mainRouter: AnyRouter | undefined;

export function setChatPaneRouter(router: AnyRouter) {
  mainRouter = router;
}

function chatPaneRoute(target: ThreadRouteTarget) {
  return target.kind === "draft"
    ? { to: "/draft/$draftId" as const, params: buildDraftThreadRouteParams(target.draftId) }
    : {
        to: "/$environmentId/$threadId" as const,
        params: buildThreadRouteParams(target.threadRef),
      };
}

export function paneTabThreadRef(tab: PaneTab): ScopedThreadRef | null {
  if (tab.kind !== "draft") return tab.threadRef;
  const drafts = useComposerDraftStore.getState();
  const draft = drafts.getDraftSession(tab.draftId);
  return draft
    ? { environmentId: draft.environmentId, threadId: draft.threadId }
    : drafts.getPromotedDraftRedirect(tab.draftId);
}

export function ownerChatKeys(threadRef: ScopedThreadRef): ReadonlySet<string> {
  const draftId = useComposerDraftStore.getState().getDraftIdByRef(threadRef);
  const keys = new Set([chatTabKey({ kind: "server", threadRef })]);
  if (draftId !== null) keys.add(chatTabKey({ kind: "draft", draftId }));
  return keys;
}

/** The chat a thread shows in: the tab it has, or its draft until the server has the thread. */
function threadChatTarget(threadRef: ScopedThreadRef): ThreadRouteTarget {
  const keys = ownerChatKeys(threadRef);
  const open = chatPanes(currentChatPaneLayout().root)
    .flatMap((pane) => pane.tabs)
    .filter(isChatTab)
    .find((tab) => keys.has(chatTabKey(tab)));
  if (open) return open;
  const draftId =
    readThreadShell(threadRef) === null
      ? useComposerDraftStore.getState().getDraftIdByRef(threadRef)
      : null;
  return draftId === null ? { kind: "server", threadRef } : { kind: "draft", draftId };
}

/** The thread a group's menu opens tools for: its active tab's, or in an empty group the last chat's. */
export function chatPaneOwner(
  layout: ChatPaneLayout,
  pane: ChatPane,
  routeTarget: ThreadRouteTarget,
): ScopedThreadRef | null {
  return paneTabThreadRef(activeChatTab(pane) ?? lastFocusedChatTab(layout) ?? routeTarget);
}

function paneTabLocation(tab: PaneTab) {
  return isChatTab(tab)
    ? { ...chatPaneRoute(tab), state: {} }
    : {
        ...chatPaneRoute(threadChatTarget(tab.threadRef)),
        state: { chatPaneFocus: chatTabKey(tab) },
      };
}

function routeTargetOf(router: AnyRouter) {
  return resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
}

/** Points the URL at the focused group's tab, while a chat page is open. */
export function followPaneFocus(
  router: AnyRouter,
  { replace = false }: { replace?: boolean } = {},
): Promise<void> {
  const route = routeTargetOf(router);
  const pane = focusedChatPane(currentChatPaneLayout());
  if (!route || !pane) return Promise.resolve();
  const tab = activeChatTab(pane);
  const destination = tab
    ? paneTabLocation(tab)
    : { ...chatPaneRoute(route), state: { chatPaneFocus: `group:${pane.id}` } };
  const { href, state } = router.history.location;
  const focus = "chatPaneFocus" in destination.state ? destination.state.chatPaneFocus : undefined;
  if (href === router.buildLocation(destination).publicHref && state.chatPaneFocus === focus) {
    return Promise.resolve();
  }
  // An empty group is no page to go back to.
  return router.navigate({ ...destination, replace: replace || tab === null });
}

/** Moves the keyboard into the focused group's tool or empty group; a chat takes it by itself. */
export function requestPaneFocus() {
  const pane = focusedChatPane(currentChatPaneLayout());
  const tab = pane && activeChatTab(pane);
  if (!pane || isChatTab(tab)) return;
  const surface = tab && readToolSurface(tab);
  // Asked first: a terminal takes a moment to mount, and focus recovery would pick another group.
  requestWorkspaceFocus({ area: "panel" });
  if (tab && surface?.kind === "terminal") focusTerminal(tab.threadRef, surface.activeTerminalId);
}

export function focusPane(router: AnyRouter, paneId: number) {
  updateChatPaneLayout(() => focusChatPane(currentChatPaneLayout(), paneId));
  return followPaneFocus(router);
}

/** Shows an open tab and focuses its group. `moveKeyboard` is false while the tab strip keeps it. */
export function showPaneTab(router: AnyRouter, tab: PaneTab, moveKeyboard = true) {
  updateChatPaneLayout(() => {
    const layout = currentChatPaneLayout();
    return openPaneTab(layout, tab, { paneId: layout.focusedPaneId, mode: "route" });
  });
  const navigated = routeTargetOf(router)
    ? followPaneFocus(router)
    : router.navigate(paneTabLocation(tab));
  if (moveKeyboard) requestPaneFocus();
  return navigated;
}

/** Shows a thread's chat, opening it when it has no tab. */
export function showThreadChat(router: AnyRouter, threadRef: ScopedThreadRef): true {
  void showPaneTab(router, threadChatTarget(threadRef));
  return true;
}

let asked: { readonly paneId: number; readonly threadKey: string } | null = null;

/** The group whose menu is opening one of the thread's tools. */
export const askedPaneId = (threadKey: string) =>
  asked?.threadKey === threadKey ? asked.paneId : null;

/** Runs a group's own menu action, so the thread's tab it opens lands in that group. */
export function openInPane(
  paneId: number,
  threadRef: ScopedThreadRef,
  run: () => void | PromiseLike<unknown>,
) {
  const mine = { paneId, threadKey: scopedThreadKey(threadRef) };
  asked = mine;
  const done = () => {
    if (asked === mine) asked = null;
  };
  const running = run();
  if (running) void Promise.resolve(running).then(done, done);
  else done();
}

interface ToolTabCloser {
  /** Closes as the tab's own button does, which can ask first. */
  readonly close: () => void;
  readonly closeConfirmed: () => void;
  /** The terminals closing the tab ends. */
  readonly terminalLabels: () => ReadonlyArray<string>;
}

const toolTabClosers = new Map<string, ToolTabCloser>();

/** A tool tab's strip item knows how to close it: it holds the confirmations and sessions. */
export function registerToolTabCloser(key: string, closer: ToolTabCloser): () => void {
  toolTabClosers.set(key, closer);
  return () => {
    if (toolTabClosers.get(key) === closer) toolTabClosers.delete(key);
  };
}

/** Asks once about everything that closing these tabs would interrupt. */
async function confirmToolTabsClose(tabs: ReadonlyArray<PaneTab>): Promise<boolean> {
  const pages: Array<RightPanelSurface> = [];
  const agentPages: Record<string, { readonly controller: "agent" }> = {};
  for (const tab of tabs) {
    if (isChatTab(tab)) continue;
    const surface = readToolSurface(tab);
    if (surface?.kind !== "preview" || surface.resourceId === null) continue;
    const { desktopByTabId } = readThreadPreviewState(tab.threadRef);
    if (desktopByTabId[surface.resourceId]?.controller !== "agent") continue;
    pages.push(surface);
    agentPages[surface.resourceId] = { controller: "agent" };
  }
  const message = agentControlledBrowserCloseConfirmation(pages, agentPages, await getMessages());
  if (message !== null) {
    const confirmed = await readLocalApi()
      ?.dialogs.confirm(message, { variant: "destructive" })
      .catch(() => false);
    if (!confirmed) return false;
  }
  const [first, ...rest] = tabs.flatMap(
    (tab) => toolTabClosers.get(chatTabKey(tab))?.terminalLabels() ?? [],
  );
  return first === undefined || (await confirmTerminalClose([first, ...rest], window));
}

export function readToolSurface(tab: ToolTab): RightPanelSurface | null {
  return (
    selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      tab.threadRef,
    ).surfaces.find((surface) => surface.id === tab.surfaceId) ?? null
  );
}

const closedPlaces = new Map<string, ClosedPaneTab>();

export function rememberClosedTab(closed: ClosedPaneTab) {
  const key = chatTabKey(closed.tab);
  closedPlaces.delete(key);
  closedPlaces.set(key, closed);
  if (closedPlaces.size > 20) closedPlaces.delete(closedPlaces.keys().next().value!);
}

function rememberClosedChat(closed: ClosedPaneTab | null) {
  if (!closed || !isChatTab(closed.tab)) return;
  const threadRef = paneTabThreadRef(closed.tab);
  if (!threadRef) return;
  rememberClosedTab(closed);
  useClosedViewStore.getState().remember({ kind: "chat", threadRef });
}

/** Puts a view that just reopened back where its tab was, and returns the history state for it. */
export function restoreClosedTab(view: ClosedView): { chatPaneFocus?: string } {
  const { threadRef } = view;
  const { activeSurfaceId } = selectThreadRightPanelState(
    useRightPanelStore.getState().byThreadKey,
    threadRef,
  );
  const tab: PaneTab | null =
    view.kind === "chat"
      ? threadChatTarget(threadRef)
      : activeSurfaceId === null
        ? null
        : { kind: "tool", threadRef, surfaceId: activeSurfaceId };
  if (!tab) return {};
  const closedKey =
    view.kind === "chat"
      ? chatTabKey(tab)
      : chatTabKey({
          kind: "tool",
          threadRef,
          surfaceId: view.kind === "browser" ? `browser:${view.snapshot.tabId}` : view.surface.id,
        });
  const place = closedPlaces.get(closedKey);
  closedPlaces.delete(closedKey);
  if (place) {
    updateChatPaneLayout(() => {
      const layout = currentChatPaneLayout();
      const pane = findChatPane(layout, tab);
      const others = pane ? removeChatTab(layout, pane.id, chatTabKey(tab)) : layout;
      return reopenPaneTab(others, { ...place, tab }, chatPaneGridSize());
    });
  }
  return paneTabLocation(tab).state;
}

export function isChatOpenInPanes(threadRef: ScopedThreadRef) {
  return findChatPane(currentChatPaneLayout(), threadChatTarget(threadRef)) !== undefined;
}

function currentChatPaneLayout() {
  return reconcilePromotedChatPanes(
    useChatPaneStore.getState().layout,
    useComposerDraftStore.getState().getPromotedDraftRedirect,
  );
}

function resolvedChatTarget(target: ThreadRouteTarget) {
  return resolvePromotedChatTarget(
    target,
    useComposerDraftStore.getState().getPromotedDraftRedirect,
  );
}

/** Keeps a preview tab open; on any other tab, gives its group the most room or shares it again. */
export function doubleClickPaneTab(pane: ChatPane, tab: PaneTab) {
  if (pane.previewTabKey === chatTabKey(tab)) return keepChatPaneTab(tab);
  updateChatPaneLayout((layout) => toggleExpandedChatPane(layout, pane.id, chatPaneGridSize()));
}

export function chatPaneGridSize() {
  const grid = document.querySelector<HTMLElement>("[data-chat-pane-grid]");
  if (grid && grid.clientWidth > 0 && grid.clientHeight > 0) {
    return { width: grid.clientWidth, height: grid.clientHeight };
  }
  const workspace = document.querySelector<HTMLElement>('[data-slot="sidebar-inset"]');
  return {
    width: workspace?.clientWidth || window.innerWidth,
    height: workspace?.clientHeight || window.innerHeight,
  };
}

function reportSplitUnavailable() {
  toastManager.add({ type: "warning", title: m(msg("No room for another chat group")) });
}

export function canOpenThreadToSide(target: ThreadRouteTarget): boolean {
  const layout = currentChatPaneLayout();
  return (
    findChatPane(layout, resolvedChatTarget(target)) !== undefined ||
    canAddChatPane(layout, layout.focusedPaneId, "right", chatPaneGridSize())
  );
}

export function keepChatPaneTab(target: PaneTab) {
  if (!isChatTab(target)) {
    const surface = readToolSurface(target);
    if (surface?.kind === "file")
      useRightPanelStore.getState().keepFile(target.threadRef, surface.relativePath);
    return;
  }
  updateChatPaneLayout(() => pinChatTab(currentChatPaneLayout(), resolvedChatTarget(target)));
}

function sideChatParent(target: ThreadRouteTarget): ThreadRouteTarget | null {
  if (target.kind !== "server") return null;
  const lineage = readThreadShell(target.threadRef)?.lineage;
  if (!lineage?.sideChat || !lineage.parentThreadId) return null;
  return {
    kind: "server",
    threadRef: { environmentId: target.threadRef.environmentId, threadId: lineage.parentThreadId },
  };
}

let askedSideChat: { readonly parentKey: string; readonly paneId: number } | null = null;

/** Starts a side chat from a group's menu; its tab opens there once the server has the thread. */
export async function openSideChatInPane(
  parentRef: ScopedThreadRef,
  paneId: number,
  start: () => Promise<boolean>,
) {
  const mine = { parentKey: chatTabKey({ kind: "server", threadRef: parentRef }), paneId };
  askedSideChat = mine;
  const started = await start().catch(() => false);
  if (!started && askedSideChat === mine) askedSideChat = null;
}

export function openChatPaneTarget(
  layout: ChatPaneLayout,
  target: ThreadRouteTarget,
  mode: "preview" | "pinned" | "route",
) {
  const parent = sideChatParent(target);
  if (parent && askedSideChat?.parentKey === chatTabKey(parent) && !findChatPane(layout, target)) {
    const { paneId } = askedSideChat;
    askedSideChat = null;
    if (chatPanes(layout.root).some((pane) => pane.id === paneId))
      return openPaneTab(layout, target, { paneId, mode });
  }
  return parent && !findChatPane(layout, target)
    ? openSideChatTab(layout, parent, target, chatPaneGridSize(), mode)
    : openChatTab(layout, target, mode);
}

export function openThreadInChatPane(
  router: AnyRouter,
  requested: ThreadRouteTarget,
  mode: "preview" | "pinned",
) {
  const target = resolvedChatTarget(requested);
  updateChatPaneLayout(() => openChatPaneTarget(currentChatPaneLayout(), target, mode));
  return router.navigate(chatPaneRoute(target));
}

export function jumpToChatTab(router: AnyRouter, index: number) {
  const pane = focusedChatPane(currentChatPaneLayout());
  const tab = pane?.tabs[index];
  if (tab) void showPaneTab(router, tab);
}

export function openThreadToSide(requested: ThreadRouteTarget): boolean {
  if (!mainRouter || getClientSettings().layoutMode !== "vscode") return false;
  const layout = currentChatPaneLayout();
  const target = resolvedChatTarget(requested);
  if (findChatPane(layout, target) || sideChatParent(target)) {
    void openThreadInChatPane(mainRouter, target, "pinned");
    return true;
  }
  const next = splitChatPane(layout, layout.focusedPaneId, target, "right", chatPaneGridSize());
  if (next === layout) {
    reportSplitUnavailable();
    return false;
  }
  updateChatPaneLayout(() => next);
  void mainRouter.navigate(chatPaneRoute(target));
  return true;
}

export function chatPaneProject(tab: PaneTab | null) {
  if (!tab) return null;
  const drafts = useComposerDraftStore.getState();
  const owner =
    tab.kind === "draft"
      ? drafts.getDraftSession(tab.draftId)
      : (readThreadShell(tab.threadRef) ??
        (tab.kind === "tool" ? drafts.getDraftSessionByRef(tab.threadRef) : null));
  return owner ? scopeProjectRef(owner.environmentId, owner.projectId) : null;
}

function openDraft(
  router: AnyRouter,
  place: (layout: ChatPaneLayout, target: ThreadRouteTarget) => ChatPaneLayout,
  owner: PaneTab | null,
) {
  const project = chatPaneProject(owner);
  if (!project) return false;
  void createNewThreadHandler(router)(project, {
    openInPane: (draftId) => {
      const layout = currentChatPaneLayout();
      const target = { kind: "draft", draftId } as const;
      const next = place(layout, target);
      if (next === layout) {
        reportSplitUnavailable();
        return;
      }
      updateChatPaneLayout(() => next);
      // Draft persistence now includes the independent draft referenced by the new tab.
      useComposerDraftStore.setState({});
      return router.navigate(chatPaneRoute(target));
    },
  });
  return true;
}

export function openDraftToSide(router: AnyRouter, pane: ChatPane) {
  if (!canAddChatPane(currentChatPaneLayout(), pane.id, "right", chatPaneGridSize())) {
    reportSplitUnavailable();
    return false;
  }
  return openDraft(
    router,
    (layout, target) => splitChatPane(layout, pane.id, target, "right", chatPaneGridSize()),
    activeChatTab(pane),
  );
}

/** Starts a chat in `pane`, in the project of `owner`. */
export function openDraftInPane(router: AnyRouter, paneId: number, owner: ScopedThreadRef | null) {
  const started = openDraft(
    router,
    (layout, target) => openPaneTab(layout, target, { paneId }),
    owner && threadChatTarget(owner),
  );
  if (!started) openCommandPalette({ open: "new-thread-in" });
}

/** Splits a group; the new one is empty and takes the focus. */
export function splitEmptyPane(router: AnyRouter, paneId: number, direction: "right" | "down") {
  const layout = currentChatPaneLayout();
  const next = splitChatPane(layout, paneId, null, direction, chatPaneGridSize());
  if (next === layout) {
    reportSplitUnavailable();
    return;
  }
  updateChatPaneLayout(() => next);
  void followPaneFocus(router);
  requestPaneFocus();
}

export type ChatPaneDrop = {
  paneId: number;
  direction?: ChatPaneDirection;
  index?: number;
};

export function dropChatPaneTab(target: PaneTab, drop: ChatPaneDrop) {
  if (!mainRouter || getClientSettings().layoutMode !== "vscode") return;
  const layout = currentChatPaneLayout();
  const resolved = isChatTab(target) ? resolvedChatTarget(target) : target;
  // A tool closed while it was dragged has nothing to show.
  if (!isChatTab(resolved) && !findChatPane(layout, resolved)) return;
  const next = drop.direction
    ? splitChatPane(layout, drop.paneId, resolved, drop.direction, chatPaneGridSize())
    : moveChatTab(layout, resolved, drop.paneId, drop.index);
  if (next === layout && drop.direction) {
    const owner = findChatPane(layout, resolved);
    if (owner?.id !== drop.paneId || owner.tabs.length > 1) {
      reportSplitUnavailable();
      return;
    }
  }
  updateChatPaneLayout(() => next);
  void mainRouter.navigate(paneTabLocation(resolved));
  requestPaneFocus();
}

function isChatGone(target: ThreadRouteTarget) {
  const drafts = useComposerDraftStore.getState();
  return target.kind === "draft"
    ? drafts.getDraftSession(target.draftId) === null
    : readThreadShell(target.threadRef)?.deletedAt != null ||
        appAtomRegistry
          .get(environmentThreadShells.hiddenThreadKeysAtom)
          .has(threadKey(target.threadRef));
}

/** Goes to the tab `next` shows. False when a navigation blocker kept the closing chat open. */
async function navigateAfterClose(
  router: AnyRouter,
  next: ChatPaneLayout,
  closedKeys: ReadonlySet<string>,
  /** Leaves the URL on the closed chat when no other is open, rather than starting a new one. */
  stay: boolean,
) {
  const focused = focusedChatPane(next);
  const active = focused && activeChatTab(focused);
  if (active && !isChatTab(active)) {
    await router.navigate({ ...paneTabLocation(active), replace: true });
    return router.history.location.state.chatPaneFocus === chatTabKey(active);
  }
  if (stay && focused && !active) return true;
  const panes = chatPanes(next.root);
  for (const pane of focused ? [focused, ...panes.filter((pane) => pane !== focused)] : panes) {
    for (const tab of [
      activeChatTab(pane),
      ...pane.tabs.filter((tab) => chatTabKey(tab) !== pane.activeTabKey),
    ]) {
      if (!isChatTab(tab)) continue;
      const target = resolvedChatTarget(tab);
      if (isChatGone(target)) continue;
      await router.navigate(chatPaneRoute(target));
      const route = routeTargetOf(router);
      if (route && !closedKeys.has(chatTabKey(route))) return true;
    }
  }
  await router.navigate({ to: "/" });
  const route = routeTargetOf(router);
  return route === null || !closedKeys.has(chatTabKey(route));
}

/** Closes chats the user is not looking at any more, keeping their places. */
function closeHiddenChats(paneId: number, tabs: ReadonlyArray<PaneTab>) {
  for (const tab of tabs) {
    if (!isChatTab(tab)) continue;
    const { layout, closed } = closePaneTab(
      currentChatPaneLayout(),
      paneId,
      chatTabKey(resolvedChatTarget(tab)),
    );
    rememberClosedChat(closed);
    updateChatPaneLayout(() => keepLastChatPane(layout));
  }
}

/** Closes some tabs of a group after asking once; `keep` shows when the shown tab is one of them. */
export async function closeOtherPaneTabs(
  router: AnyRouter,
  paneId: number,
  tabs: ReadonlyArray<PaneTab>,
  keep: PaneTab,
) {
  if (!(await confirmToolTabsClose(tabs))) return;
  const pane = findChatPane(currentChatPaneLayout(), keep);
  if (pane?.id !== paneId) return;
  if (tabs.some((tab) => chatTabKey(tab) === pane.activeTabKey)) await showPaneTab(router, keep);
  closeHiddenChats(paneId, tabs);
  for (const tab of tabs) toolTabClosers.get(chatTabKey(tab))?.closeConfirmed();
}

/** Closes a group and its tabs, after asking once about what its tools would lose. */
export async function closeChatPane(router: AnyRouter, { id }: ChatPane) {
  const asked = chatPanes(currentChatPaneLayout().root).find((pane) => pane.id === id);
  if (!asked || !(await confirmToolTabsClose(asked.tabs))) return;
  const layout = currentChatPaneLayout();
  const now = chatPanes(layout.root).find((entry) => entry.id === id);
  if (!now) return;
  const askedKeys = new Set(asked.tabs.map(chatTabKey));
  const joined = now.tabs.filter((tab) => !askedKeys.has(chatTabKey(tab)));
  // A tab that joined while the question was open was not part of the answer.
  if (joined.length > 0) {
    const tabs = now.tabs.filter((tab) => askedKeys.has(chatTabKey(tab)));
    if (now.activeTabKey !== null && askedKeys.has(now.activeTabKey))
      await showPaneTab(router, joined[0]!);
    closeHiddenChats(id, tabs);
    for (const tab of tabs) toolTabClosers.get(chatTabKey(tab))?.closeConfirmed();
    return;
  }
  const pane = now;
  const tools = pane.tabs.filter((tab) => !isChatTab(tab));
  if (tools.length === 0) {
    const next = keepLastChatPane(removeChatPane(layout, pane.id));
    if (
      pane.id === layout.focusedPaneId &&
      !(await navigateAfterClose(router, next, new Set(pane.tabs.map(chatTabKey)), true))
    )
      return;
  }
  const last = pane.tabs.filter((tab) => chatTabKey(tab) !== pane.activeTabKey);
  const active = activeChatTab(pane);
  closeHiddenChats(pane.id, active ? [...last, active] : last);
  if (pane.tabs.length === 0) {
    updateChatPaneLayout((current) => keepLastChatPane(removeChatPane(current, pane.id)));
  }
  await followPaneFocus(router, { replace: true });
  if (tools.length === 0) requestPaneFocus();
  for (const tab of tools) toolTabClosers.get(chatTabKey(tab))?.closeConfirmed();
}

export function closeMissingChatTab(
  router: AnyRouter,
  target: ThreadRouteTarget,
  unfocused: boolean,
) {
  if (target.kind === "server") closeMissingToolTabs(router, target.threadRef);
  const layout = useChatPaneStore.getState().layout;
  const owner = findChatPane(layout, target);
  if (!owner) return false;
  if (unfocused) {
    if (owner.id !== layout.focusedPaneId) {
      updateChatPaneLayout(() =>
        keepLastChatPane(removeChatTab(layout, owner.id, chatTabKey(target))),
      );
    }
  } else {
    void closeChatTab(router, owner, target, false);
  }
  return true;
}

/** Closes the tools of a thread that is gone. */
export function closeMissingToolTabs(router: AnyRouter, threadRef: ScopedThreadRef) {
  const layout = currentChatPaneLayout();
  const next = keepLastChatPane(closeThreadToolTabs(layout, threadRef));
  if (next === layout) return;
  updateChatPaneLayout(() => next);
  if (next.focusedPaneId === layout.focusedPaneId) void followPaneFocus(router, { replace: true });
}

/** Closes a chat tab. One the user closed can be reopened; a missing thread's cannot. */
export async function closeChatTab(
  router: AnyRouter,
  pane: ChatPane,
  target: ThreadRouteTarget,
  byUser = true,
) {
  const key = chatTabKey(resolvedChatTarget(target));
  const layout = currentChatPaneLayout();
  const owner = findChatPane(layout, resolvedChatTarget(target));
  if (owner?.id !== pane.id) return;
  const next = keepLastChatPane(removeChatTab(layout, pane.id, key));
  if (
    key === owner.activeTabKey &&
    pane.id === layout.focusedPaneId &&
    !(await navigateAfterClose(router, next, new Set([key]), byUser))
  )
    return;
  const { layout: closed, closed: place } = closePaneTab(
    currentChatPaneLayout(),
    pane.id,
    chatTabKey(resolvedChatTarget(target)),
  );
  if (byUser) rememberClosedChat(place);
  updateChatPaneLayout(() => keepLastChatPane(closed));
  if (!byUser) return;
  await followPaneFocus(router, { replace: true });
  requestPaneFocus();
}

/** Closes any tab as the user does, from its button or the close shortcut. */
export function closePaneTabByUser(router: AnyRouter, pane: ChatPane, tab: PaneTab) {
  if (isChatTab(tab)) void closeChatTab(router, pane, tab);
  else toolTabClosers.get(chatTabKey(tab))?.close();
}
