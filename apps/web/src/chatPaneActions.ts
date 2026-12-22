import type { AnyRouter } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { msg } from "gt-react";
import {
  activeChatTab,
  canAddChatPane,
  chatPanes,
  chatTabKey,
  findChatPane,
  focusedChatPane,
  isChatTab,
  moveChatTab,
  openChatTab,
  openSideChatTab,
  pinChatTab,
  reconcilePromotedChatPanes,
  removeChatPane,
  removeChatTab,
  resolvePromotedChatTarget,
  splitChatPane,
  type ChatPane,
  type ChatPaneDirection,
  type ChatPaneLayout,
  type PaneTab,
} from "./chatPaneLayout.logic";
import { updateChatPaneLayout, useChatPaneStore } from "./chatPaneStore";
import { toastManager } from "./components/ui/toast";
import { useComposerDraftStore } from "./composerDraftStore";
import { createNewThreadHandler } from "./hooks/useHandleNewThread";
import { getClientSettings } from "./hooks/useSettings";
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

let mainRouter: AnyRouter | undefined;

export function installChatPaneNavigation(router: AnyRouter) {
  mainRouter = router;
}

export function chatPaneRoute(target: ThreadRouteTarget) {
  return target.kind === "draft"
    ? { to: "/draft/$draftId" as const, params: buildDraftThreadRouteParams(target.draftId) }
    : {
        to: "/$environmentId/$threadId" as const,
        params: buildThreadRouteParams(target.threadRef),
      };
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

function chatPaneGridSize() {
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

export function keepChatPaneTab(target: ThreadRouteTarget) {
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

export function openChatPaneTarget(
  layout: ChatPaneLayout,
  target: ThreadRouteTarget,
  mode: "preview" | "pinned" | "route",
) {
  const parent = sideChatParent(target);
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
  if (isChatTab(tab)) void router.navigate(chatPaneRoute(tab));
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

export function openDraftToSide(router: AnyRouter, pane: ChatPane) {
  if (!canAddChatPane(currentChatPaneLayout(), pane.id, "right", chatPaneGridSize())) {
    reportSplitUnavailable();
    return false;
  }
  const project = chatPaneProject(activeChatTab(pane));
  if (!project) return false;
  void createNewThreadHandler(router)(project, {
    openInPane: (draftId) => {
      const layout = currentChatPaneLayout();
      const target = { kind: "draft", draftId } as const;
      const next = splitChatPane(layout, pane.id, target, "right", chatPaneGridSize());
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

export type ChatPaneDrop = {
  paneId: number;
  direction?: ChatPaneDirection;
  index?: number;
};

export function dropChatPaneTab(target: ThreadRouteTarget, drop: ChatPaneDrop) {
  if (!mainRouter || getClientSettings().layoutMode !== "vscode") return;
  const layout = currentChatPaneLayout();
  const resolved = resolvedChatTarget(target);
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
  void mainRouter.navigate(chatPaneRoute(resolved));
}

async function navigateAfterClose(
  router: AnyRouter,
  next: ChatPaneLayout,
  closedKeys: ReadonlySet<string>,
) {
  const focused = focusedChatPane(next);
  const panes = chatPanes(next.root);
  const drafts = useComposerDraftStore.getState();
  const hidden = appAtomRegistry.get(environmentThreadShells.hiddenThreadKeysAtom);
  for (const pane of focused ? [focused, ...panes.filter((pane) => pane !== focused)] : panes) {
    for (const tab of [
      activeChatTab(pane),
      ...pane.tabs.filter((tab) => chatTabKey(tab) !== pane.activeTabKey),
    ]) {
      if (!isChatTab(tab)) continue;
      const target = resolvePromotedChatTarget(tab, drafts.getPromotedDraftRedirect);
      if (
        target.kind === "draft"
          ? drafts.getDraftSession(target.draftId) === null
          : readThreadShell(target.threadRef)?.deletedAt != null ||
            hidden.has(threadKey(target.threadRef))
      )
        continue;
      await router.navigate(chatPaneRoute(target));
      const route = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
      if (route && !closedKeys.has(chatTabKey(route))) return true;
    }
  }
  await router.navigate({ to: "/" });
  const route = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  return route === null || !closedKeys.has(chatTabKey(route));
}

export async function closeChatPane(router: AnyRouter, pane: ChatPane) {
  const layout = currentChatPaneLayout();
  const next = removeChatPane(layout, pane.id);
  if (next === layout) return;
  if (
    pane.id === layout.focusedPaneId &&
    !(await navigateAfterClose(router, next, new Set(pane.tabs.map(chatTabKey))))
  )
    return;
  updateChatPaneLayout((current) => removeChatPane(current, pane.id));
}

export function closeMissingChatTab(
  router: AnyRouter,
  target: ThreadRouteTarget,
  unfocused: boolean,
) {
  const layout = useChatPaneStore.getState().layout;
  const owner = findChatPane(layout, target);
  if (!owner) return false;
  if (unfocused) {
    if (owner.id !== layout.focusedPaneId) {
      updateChatPaneLayout(() => removeChatTab(layout, owner.id, chatTabKey(target)));
    }
  } else {
    void closeChatTab(router, owner, target);
  }
  return true;
}

export async function closeChatTab(router: AnyRouter, pane: ChatPane, target: ThreadRouteTarget) {
  const resolved = resolvedChatTarget(target);
  const key = chatTabKey(resolved);
  const layout = currentChatPaneLayout();
  const owner = findChatPane(layout, resolved);
  if (owner?.id !== pane.id) return;
  const next = removeChatTab(layout, pane.id, key);
  if (
    key === owner.activeTabKey &&
    pane.id === layout.focusedPaneId &&
    !(await navigateAfterClose(router, next, new Set([key])))
  )
    return;
  updateChatPaneLayout(() =>
    removeChatTab(currentChatPaneLayout(), pane.id, chatTabKey(resolvedChatTarget(target))),
  );
}
