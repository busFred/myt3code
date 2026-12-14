import type { AnyRouter } from "@tanstack/react-router";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import {
  isShownUnderParent,
  resolveListedAncestorThreadRef,
} from "@t3tools/client-runtime/state/threads";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScopedThreadRef } from "@t3tools/contracts";
import {
  activeChatTab,
  addChatPane,
  chatTabKey,
  findChatPane,
  MAX_CHAT_PANES,
  reconcilePromotedChatPanes,
  removeChatPane,
  removeChatTab,
  resolvePromotedChatTarget,
  type ChatPane,
  type ChatPaneLayout,
} from "./chatPaneLayout.logic";
import { updateChatPaneLayout, useChatPaneStore } from "./chatPaneStore";
import { useComposerDraftStore } from "./composerDraftStore";
import { createNewThreadHandler } from "./hooks/useHandleNewThread";
import { getClientSettings } from "./hooks/useSettings";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { readDelegatedUnderParent, readThreadShell, readThreadShells } from "./state/entities";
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

export function resolveChatPaneSession(
  target: ThreadRouteTarget,
  shell: Pick<EnvironmentThreadShell, "lineage" | "delegatedFrom" | "archivedAt"> | null,
): ThreadRouteTarget {
  if (target.kind !== "server" || shell === null) return target;
  const ref = target.threadRef;
  if (!isShownUnderParent(ref, shell.lineage, readDelegatedUnderParent())) return target;
  const listed = resolveListedAncestorThreadRef(ref, [
    { ...shell, id: ref.threadId, environmentId: ref.environmentId },
    ...readThreadShells(),
  ]);
  const root =
    chatTabKey({ kind: "server", threadRef: listed }) === chatTabKey(target)
      ? scopeThreadRef(ref.environmentId, shell.lineage.rootThreadId)
      : listed;
  return { kind: "server", threadRef: root };
}

export function canAddChatPane(layout: ChatPaneLayout, width: number): boolean {
  const count = layout.panes.length + 1;
  return (
    count <= MAX_CHAT_PANES &&
    (count === 1 ||
      (width - 6 * (count - 1)) *
        Math.min(1 / count, ...layout.sizes.map((size) => size * (1 - 1 / count))) >=
        360)
  );
}

function chatPaneGridWidth() {
  // A hidden grid (maximized side pane, no chat route) measures 0; the window bounds it instead.
  return (
    document.querySelector<HTMLElement>("[data-chat-pane-grid]")?.clientWidth || window.innerWidth
  );
}

function resolveSidePane(target: ThreadRouteTarget) {
  const { getPromotedDraftRedirect } = useComposerDraftStore.getState();
  const layout = reconcilePromotedChatPanes(
    useChatPaneStore.getState().layout,
    getPromotedDraftRedirect,
  );
  const resolved = resolvePromotedChatTarget(target, getPromotedDraftRedirect);
  const session = resolveChatPaneSession(
    resolved,
    resolved.kind === "server" ? readThreadShell(resolved.threadRef) : null,
  );
  const existing = findChatPane(layout, resolved) ?? findChatPane(layout, session);
  return { layout, target: resolved, session, existing };
}

export function canOpenThreadToSide(target: ThreadRouteTarget): boolean {
  const { layout, existing } = resolveSidePane(target);
  return existing !== undefined || canAddChatPane(layout, chatPaneGridWidth());
}

export function openThreadToSide(target: ThreadRouteTarget): boolean {
  if (!mainRouter || getClientSettings().layoutMode !== "vscode") return false;
  return addPaneAndNavigate(mainRouter, target) !== undefined;
}

function addPaneAndNavigate(router: AnyRouter, requested: ThreadRouteTarget) {
  const { layout, target, session, existing } = resolveSidePane(requested);
  if (!existing && !canAddChatPane(layout, chatPaneGridWidth())) return;
  updateChatPaneLayout(() => (existing ? layout : addChatPane(layout, session, target)));
  return router.navigate(chatPaneRoute(target));
}

export function chatPaneProject(target: ThreadRouteTarget) {
  const owner =
    target.kind === "server"
      ? readThreadShell(target.threadRef)
      : useComposerDraftStore.getState().getDraftSession(target.draftId);
  return owner ? scopeProjectRef(owner.environmentId, owner.projectId) : null;
}

export function openDraftToSide(router: AnyRouter, session: ThreadRouteTarget) {
  if (!canAddChatPane(useChatPaneStore.getState().layout, chatPaneGridWidth())) return false;
  const project = chatPaneProject(session);
  if (!project) return false;
  void createNewThreadHandler(router)(project, {
    openInPane: (draftId) => addPaneAndNavigate(router, { kind: "draft", draftId }),
  });
  return true;
}

async function navigateBeforeClosing(router: AnyRouter, target: ThreadRouteTarget) {
  await router.navigate(chatPaneRoute(target));
  const route = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  return route !== null && chatTabKey(route) === chatTabKey(target);
}

export async function closeChatPane(router: AnyRouter, pane: ChatPane) {
  const { layout } = useChatPaneStore.getState();
  const next = removeChatPane(layout, pane.id);
  if (next === layout) return;
  if (pane.id === layout.focusedPaneId) {
    const index = next.panes.findIndex((candidate) => candidate.id === next.focusedPaneId);
    const fallbacks = [...next.panes.slice(index), ...next.panes.slice(0, index)].flatMap(
      (candidate) => [
        activeChatTab(candidate),
        ...candidate.tabs.filter((tab) => chatTabKey(tab) !== candidate.activeTabKey),
      ],
    );
    const drafts = useComposerDraftStore.getState();
    const hidden = appAtomRegistry.get(environmentThreadShells.hiddenThreadKeysAtom);
    let navigated = false;
    for (const fallback of fallbacks) {
      const target = resolvePromotedChatTarget(fallback, drafts.getPromotedDraftRedirect);
      if (
        target.kind === "draft"
          ? drafts.getDraftSession(target.draftId) === null
          : readThreadShell(target.threadRef)?.deletedAt != null ||
            hidden.has(threadKey(target.threadRef))
      )
        continue;
      await router.navigate(chatPaneRoute(target));
      const route = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
      if (route && !pane.tabs.some((tab) => chatTabKey(tab) === chatTabKey(route))) {
        navigated = true;
        break;
      }
    }
    if (!navigated) await router.navigate({ to: "/" });
  }
  updateChatPaneLayout((current) => removeChatPane(current, pane.id));
}

export async function closeChatTab(
  router: AnyRouter,
  pane: ChatPane,
  target: ThreadRouteTarget,
  discardSideChat: (ref: ScopedThreadRef) => Promise<boolean>,
) {
  const key = chatTabKey(target);
  if (key === chatTabKey(pane.session)) return;
  const { layout } = useChatPaneStore.getState();
  if (
    key === pane.activeTabKey &&
    pane.id === layout.focusedPaneId &&
    !(await navigateBeforeClosing(router, pane.session))
  ) {
    return;
  }
  const current = useChatPaneStore.getState().layout;
  const next = removeChatTab(current, pane.id, key);
  if (next === current) return;
  updateChatPaneLayout(() => next);
  if (target.kind === "server") void discardSideChat(target.threadRef);
}
