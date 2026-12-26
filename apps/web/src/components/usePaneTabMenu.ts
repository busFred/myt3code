import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import { useRouter } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import type { MouseEvent as ReactMouseEvent } from "react";

import { previewRuntimeTabId } from "../browser/previewRuntimeTabId";
import {
  canMoveToNewWindow,
  closeChatPane,
  closeOtherPaneTabs,
  closePaneTabByUser,
  keepChatPaneTab,
  moveTabToMainWindow,
  moveTabToNewWindow,
  openInPane,
  readTabToSide,
} from "../chatPaneActions";
import {
  type ChatPane,
  chatTabKey,
  MAIN_PANE_WINDOW,
  type PaneTab,
  paneWindowId,
  type ToolTab,
} from "../chatPaneLayout.logic";
import { contextMenuSourceOf } from "../contextMenuSource";
import { readLocalApi } from "../localApi";
import { isPreviewSupportedInRuntime, readThreadPreviewState } from "../previewStateStore";
import { useThreadActionMenu } from "../hooks/useThreadActionMenu";
import type { ThreadActionMenuId } from "./threadActionMenu.logic";
import { useEnvironmentSupportsServerBrowser } from "../state/entities";
import { useEnvironmentScope } from "../state/session";
import type { ThreadRouteTarget } from "../threadRoutes";
import { copyWorkspaceFilePath } from "./chat/useRightPanelActions";
import { previewBridge } from "./preview/previewBridge";
import { previewTabIdOf, tabMuteMenuItem } from "./RightPanelTabs";
import { useAddBrowserTab } from "./toolTab/useAddBrowserTab";
import { useToolSurface } from "./toolTab/toolTabLabel";
import { useToolThread } from "./toolTab/ToolTabView";

type TabMenuEntry = Omit<ContextMenuItem, "id" | "children"> & {
  readonly children?: ReadonlyArray<TabMenuEntry>;
  /** Not called for an entry that only opens its children. */
  readonly run: () => void;
};

/** Gives each entry its place as its id, and finds the entry of an id again. */
function menuOfEntries(entries: ReadonlyArray<TabMenuEntry>) {
  const byId = new Map<string, TabMenuEntry>();
  const itemsOf = (list: ReadonlyArray<TabMenuEntry>, prefix: string): ContextMenuItem[] =>
    list.map((entry, index) => {
      const id = `${prefix}${index}`;
      byId.set(id, entry);
      const { children, run: _run, ...item } = entry;
      return { ...item, id, ...(children ? { children: itemsOf(children, `${id}.`) } : {}) };
    });
  return { items: itemsOf(entries, ""), run: (id: string) => byId.get(id)?.run() };
}

const threadEntries = (
  items: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>>,
  run: (id: ThreadActionMenuId) => void,
): ReadonlyArray<TabMenuEntry> =>
  items.map(({ id, children, ...item }) => ({
    ...item,
    ...(children ? { children: threadEntries(children, run) } : {}),
    run: () => run(id),
  }));

/** Opens a tab's menu: what its kind offers, then the ways to close it and the tabs around it. */
export function usePaneTabMenu(pane: ChatPane, tab: PaneTab) {
  const gt = useGT();
  const router = useRouter();
  return async (event: ReactMouseEvent, own: ReadonlyArray<TabMenuEntry>) => {
    event.preventDefault();
    event.stopPropagation();
    const api = readLocalApi();
    if (!api) return;
    const key = chatTabKey(tab);
    const others = pane.tabs.filter((other) => chatTabKey(other) !== key);
    const after = pane.tabs.slice(pane.tabs.findIndex((other) => chatTabKey(other) === key) + 1);
    const entries: ReadonlyArray<TabMenuEntry> = [
      ...(pane.previewTabKey === key
        ? [{ label: gt`Keep open`, run: () => keepChatPaneTab(tab) }]
        : []),
      ...own.map((entry, index) =>
        index === 0 && pane.previewTabKey === key && tab.kind === "server"
          ? { ...entry, separatorBefore: true }
          : entry,
      ),
      // A thread's own menu moves its chat to a window and back.
      ...(tab.kind !== "server" && canMoveToNewWindow(tab)
        ? [{ label: gt`Move to new window`, run: () => moveTabToNewWindow(tab) }]
        : []),
      ...(tab.kind === "server" || paneWindowId(pane.id) === MAIN_PANE_WINDOW
        ? []
        : [{ label: gt`Move to main window`, run: () => moveTabToMainWindow(tab) }]),
      {
        label: gt`Close`,
        separatorBefore: tab.kind === "server",
        run: () => closePaneTabByUser(router, pane, tab),
      },
      {
        label: gt`Close others`,
        disabled: others.length === 0,
        run: () => void closeOtherPaneTabs(router, pane.id, others, tab),
      },
      {
        label: gt`Close to the right`,
        disabled: after.length === 0,
        run: () => void closeOtherPaneTabs(router, pane.id, after, tab),
      },
      { label: gt`Close all in this group`, run: () => void closeChatPane(router, pane) },
    ];
    const menu = menuOfEntries(entries);
    const chosen = await api.contextMenu.show(
      menu.items,
      { x: event.clientX, y: event.clientY },
      contextMenuSourceOf(event),
    );
    if (chosen !== null) menu.run(chosen);
  };
}

/** What a chat tab offers besides closing: its thread's own menu, or a draft's one entry. */
export function useChatTabMenuEntries(tab: ThreadRouteTarget, onRename: () => void) {
  const gt = useGT();
  const { readMenuOf } = useThreadActionMenu({
    threadRef: null,
    projectCwd: null,
    canShareWithGuest: false,
  });
  return (): ReadonlyArray<TabMenuEntry> => {
    const menu =
      tab.kind === "server"
        ? readMenuOf(tab.threadRef, { onStartRename: onRename, ofOpenTab: true })
        : null;
    if (menu) return threadEntries(menu.items, (id) => void menu.run(id));
    const toSide = readTabToSide(tab);
    return [
      {
        label: gt`Open to the side`,
        disabled: toSide?.disabled ?? true,
        run: () => toSide?.run(),
      },
    ];
  };
}

/** What a tool tab offers besides closing, by its kind. */
export function useToolTabMenuEntries(pane: ChatPane, tab: ToolTab, onRename: () => void) {
  const gt = useGT();
  const m = useMessages();
  const { threadRef } = tab;
  const surface = useToolSurface(tab);
  const { workspaceRoot } = useToolThread(threadRef);
  const addBrowser = useAddBrowserTab(threadRef);
  const canOperatePreview = useEnvironmentScope(threadRef.environmentId, AuthPreviewOperateScope);
  const serverBrowser = useEnvironmentSupportsServerBrowser(threadRef.environmentId);
  return (): ReadonlyArray<TabMenuEntry> => {
    switch (surface?.kind) {
      case "device":
        return [{ label: gt`Rename`, run: onRename }];
      case "file": {
        if (surface.attachment !== undefined) return [];
        const { relativePath } = surface;
        return [
          {
            label: gt`Copy path`,
            run: () => copyWorkspaceFilePath(workspaceRoot ?? null, relativePath, m),
          },
        ];
      }
      case "preview": {
        const { sessions, desktopByTabId, serverEpoch } = readThreadPreviewState(threadRef);
        const tabId = previewTabIdOf(surface, sessions);
        const overlay = tabId === null ? null : (desktopByTabId[tabId] ?? null);
        const snapshot = tabId === null ? undefined : sessions[tabId];
        return [
          {
            label: gt`Duplicate`,
            disabled:
              snapshot === undefined ||
              !canOperatePreview ||
              !(isPreviewSupportedInRuntime() || serverBrowser),
            run: () => {
              if (snapshot) {
                openInPane(pane.id, threadRef, () => addBrowser({ duplicateFrom: snapshot }));
              }
            },
          },
          {
            ...tabMuteMenuItem({ overlay, canResolveRuntimeTabId: true }, m),
            run: () => {
              if (tabId === null || overlay === null) return;
              void previewBridge
                ?.setAudioMuted(
                  previewRuntimeTabId(threadRef, serverEpoch, tabId),
                  !overlay.audioMuted,
                )
                .catch(() => undefined);
            },
          },
        ];
      }
      default:
        return [];
    }
  };
}
