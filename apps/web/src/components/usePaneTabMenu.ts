import { AuthPreviewOperateScope, type ContextMenuItem } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useGT, useMessages } from "gt-react";
import type { MouseEvent as ReactMouseEvent } from "react";

import { previewRuntimeTabId } from "../browser/previewRuntimeTabId";
import {
  canMoveToNewWindow,
  chatPaneGridSize,
  closeChatPane,
  closeOtherPaneTabs,
  closePaneTabByUser,
  dropChatPaneTab,
  keepChatPaneTab,
  moveTabToMainWindow,
  moveTabToNewWindow,
  openInPane,
} from "../chatPaneActions";
import {
  canAddChatPane,
  type ChatPane,
  chatTabKey,
  MAIN_PANE_WINDOW,
  type PaneTab,
  paneWindowId,
  type ToolTab,
  windowPaneLayout,
} from "../chatPaneLayout.logic";
import { useChatPaneStore } from "../chatPaneStore";
import { contextMenuSourceOf } from "../contextMenuSource";
import { readLocalApi } from "../localApi";
import { isPreviewSupportedInRuntime, readThreadPreviewState } from "../previewStateStore";
import { useSideChatMenu } from "../hooks/useThreadActionMenu";
import { readThreadShell, useEnvironmentSupportsServerBrowser } from "../state/entities";
import { useEnvironmentScope } from "../state/session";
import { copyWorkspaceFilePath } from "./chat/useRightPanelActions";
import { previewBridge } from "./preview/previewBridge";
import { previewTabIdOf, tabMuteMenuItem } from "./RightPanelTabs";
import { useAddBrowserTab } from "./toolTab/useAddBrowserTab";
import { useToolSurface } from "./toolTab/toolTabLabel";
import { useToolThread } from "./toolTab/ToolTabView";

interface TabMenuEntry {
  readonly label: string;
  readonly destructive?: boolean | undefined;
  readonly disabled?: boolean;
  readonly run: () => void;
}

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
      ...own,
      ...(canMoveToNewWindow(tab)
        ? [{ label: gt`Move to new window`, run: () => moveTabToNewWindow(tab) }]
        : []),
      ...(paneWindowId(pane.id) === MAIN_PANE_WINDOW
        ? []
        : [{ label: gt`Move to main window`, run: () => moveTabToMainWindow(tab) }]),
      { label: gt`Close`, run: () => closePaneTabByUser(router, pane, tab) },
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
    const items = entries.map(
      ({ label, disabled = false, destructive }, index): ContextMenuItem => ({
        id: String(index),
        label,
        disabled,
        ...(destructive ? { destructive } : {}),
      }),
    );
    const chosen = await api.contextMenu.show(
      items,
      { x: event.clientX, y: event.clientY },
      contextMenuSourceOf(event),
    );
    if (chosen !== null) entries[Number(chosen)]?.run();
  };
}

/** What a chat tab offers besides closing. */
export function useChatTabMenuEntries(pane: ChatPane, tab: PaneTab) {
  const gt = useGT();
  const windowId = paneWindowId(pane.id);
  const { readSideChatMenu } = useSideChatMenu();
  const readSideChatEntries = (): ReadonlyArray<TabMenuEntry> => {
    if (tab.kind !== "server") return [];
    if (readThreadShell(tab.threadRef)?.lineage.sideChat !== true) return [];
    const menu = readSideChatMenu(tab.threadRef);
    return (menu?.items ?? []).map(({ id, label, disabled, destructive }) => ({
      label,
      destructive,
      ...(disabled ? { disabled } : {}),
      run: () => void menu?.run(id),
    }));
  };
  return (): ReadonlyArray<TabMenuEntry> => [
    ...readSideChatEntries(),
    {
      label: gt`Open to the side`,
      disabled:
        pane.tabs.length < 2 ||
        !canAddChatPane(
          windowPaneLayout(useChatPaneStore.getState(), windowId),
          pane.id,
          "right",
          chatPaneGridSize(windowId),
        ),
      run: () => dropChatPaneTab(tab, { paneId: pane.id, direction: "right" }),
    },
  ];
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
