import type { AnyRouter } from "@tanstack/react-router";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isShownUnderParent,
  resolveListedAncestorThreadRef,
} from "@t3tools/client-runtime/state/threads";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  activeChatTab,
  addChatPane,
  chatTabKey,
  findChatPane,
  focusedChatPane,
  MAX_CHAT_PANES,
  removeChatPane,
  removeChatTab,
  type ChatPane,
} from "./chatPaneLayout.logic";
import { updateChatPaneLayout, useChatPaneStore } from "./chatPaneStore";
import { useComposerDraftStore } from "./composerDraftStore";
import { createNewThreadHandler } from "./hooks/useHandleNewThread";
import { getClientSettings } from "./hooks/useSettings";
import { readDelegatedUnderParent, readThreadShell, readThreadShells } from "./state/entities";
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

export function openThreadToSide(target: ThreadRouteTarget): void {
  if (mainRouter && getClientSettings().layoutMode === "vscode") {
    addPaneAndNavigate(mainRouter, target);
  }
}

function addPaneAndNavigate(router: AnyRouter, target: ThreadRouteTarget) {
  const session = resolveChatPaneSession(
    target,
    target.kind === "server" ? readThreadShell(target.threadRef) : null,
  );
  const { layout } = useChatPaneStore.getState();
  if (!findChatPane(layout, target) && !findChatPane(layout, session)) {
    if (layout.panes.length >= MAX_CHAT_PANES) return;
    updateChatPaneLayout((current) => addChatPane(current, session, target));
  }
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
  if (useChatPaneStore.getState().layout.panes.length >= MAX_CHAT_PANES) return;
  const project = chatPaneProject(session);
  if (project) {
    void createNewThreadHandler(router)(project, {
      openInPane: (draftId) => addPaneAndNavigate(router, { kind: "draft", draftId }),
    });
  }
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
  const fallback = focusedChatPane(next);
  if (
    pane.id === layout.focusedPaneId &&
    fallback &&
    !(await navigateBeforeClosing(router, activeChatTab(fallback)))
  ) {
    return;
  }
  updateChatPaneLayout((current) => removeChatPane(current, pane.id));
}

export async function closeChatTab(router: AnyRouter, pane: ChatPane, target: ThreadRouteTarget) {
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
  updateChatPaneLayout((current) => removeChatTab(current, pane.id, key));
}
