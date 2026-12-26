import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { THREAD_JUMP_KEYBINDING_COMMANDS } from "@t3tools/contracts/keybindings";
import {
  type AnyRouter,
  type NavigateOptions,
  RouterContextProvider,
  useRouter,
  useRouterState,
} from "@tanstack/react-router";
import { msg, useGT, useMessages } from "gt-react";
import {
  BotIcon,
  EllipsisIcon,
  MessageSquareIcon,
  MessagesSquareIcon,
  PanelBottomIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import {
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  Fragment,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import {
  chatPaneOwner,
  chatPaneProject,
  closeChatPane,
  closeChatTab,
  closeMissingChatTab,
  closeMissingToolTabs,
  closePaneTabByUser,
  doubleClickPaneTab,
  findChatWindow,
  focusPane,
  followPaneFocus,
  jumpToChatTab,
  openChatInWindow,
  openChatPaneTarget,
  openDraftToSide,
  ownerChatKeys,
  paneTabThreadRef,
  readToolSurface,
  registerToolTabCloser,
  requestPaneFocus,
  showPaneTab,
  showTabInOtherWindow,
  showThreadChat,
  splitEmptyPane,
  takesSavedLayout,
  windowThread,
} from "../chatPaneActions";
import {
  activeChatTab,
  allPaneTabs,
  canAddChatPane,
  chatPaneGeometry,
  chatPanes,
  chatTabKey,
  findChatPane,
  focusChatPane,
  focusedChatPane,
  isChatTab,
  keepLastChatPane,
  lastFocusedChatTab,
  MAIN_PANE_WINDOW,
  openChatTab,
  openPaneTab,
  paneWindowId,
  paneWindowOwnerTab,
  paneWindowSpace,
  reconcilePromotedChatPanes,
  resizeChatPanes,
  resolvePromotedChatTarget,
  showsSingleChatPane,
  windowPaneLayout,
  type ChatPane,
  type ChatPaneLayout,
  type PaneTab,
  type ToolTab,
} from "../chatPaneLayout.logic";
import { updateChatPaneLayout, useChatPaneStore } from "../chatPaneStore";
import {
  ComposerHandleContext,
  useComposerHandleContext,
  type ComposerHandleRef,
} from "../composerHandleContext";
import { useComposerDraftStore, type DraftId } from "../composerDraftStore";
import { isCommandPaletteOpen } from "../commandPaletteBus";
import {
  registerCommandPaletteWindow,
  useCommandPalettePlace,
  useCommandPaletteStore,
} from "../commandPaletteStore";
import { useResizeDrag } from "../hooks/useResizeDrag";
import { useRightPanelSurfaceClose } from "../hooks/useRightPanelSurfaceClose";
import { getClientSettings, useClientSettings } from "../hooks/useSettings";
import { useStableCallback } from "../hooks/useStableCallback";
import { APP_DISPLAY_NAME } from "../branding";
import { WorkspaceFrame } from "../workspaces/WorkspaceFrame";
import { WorkspaceWindowContext } from "../workspaces/windows";
import { showLinkedCitation } from "../lib/assistantCitationNavigation";
import { observeResize } from "../lib/observeResize";
import { scrollStripByWheel } from "../lib/stripWheel";
import { useOwnerWindow } from "../lib/ownerWindow";
import { cn } from "../lib/utils";
import { isMenuFromOpenKey, openContextMenuFromKeyboard } from "../contextMenuSource";
import { BrowserSurfacePlaceContext } from "../browser/browserSurfaceStore";
import { previewRuntimeTabId } from "../browser/previewRuntimeTabId";
import { shortcutLabelForCommand } from "../keybindings";
import { isTerminalCloseConfirmPending } from "../lib/terminalCloseConfirm";
import {
  focusActiveDrawerTerminal,
  getTerminalFocusOwner,
  preserveFocusOnPanePointer,
} from "../lib/terminalFocus";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { readThreadPreviewState, useThreadPreviewState } from "../previewStateStore";
import { selectThreadRightPanelState, useRightPanelStore } from "../rightPanelStore";
import {
  type CommandHandlers,
  dispatchMenuAction,
  isInsideKeybindingCapture,
  registerCommands,
  registerMenuAction,
} from "../shortcuts/dispatcher";
import { readProject, readThreadShell, useProject, useQuietThreadShell } from "../state/entities";
import { useProjectIconFallbacks } from "../state/projects";
import { useUiStateStore } from "../uiStateStore";
import { previewEnvironment } from "../state/preview";
import { primaryServerKeybindingsAtom } from "../state/server";
import { readEnvironmentScope } from "../state/session";
import { useEnvironmentShellStatus } from "../state/shell";
import { environmentThreadShells, useEnvironmentThread } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { revealPaneWindow } from "../threadPopoutStore";
import {
  isThreadRouteSnapshotAuthoritative,
  resolveThreadRouteRenderState,
  resolveThreadRouteTarget,
  setRouterThread,
  type ThreadRouteTarget,
} from "../threadRoutes";
import { ensurePierreIconSprite } from "../pierre-icons";
import { startPaneWindows } from "../paneWindows";
import type { AppRouter } from "../router";
import { adoptSavedPanels, writeShownTabs } from "../toolTabBridge";
import { recallCheckoutIsRepo } from "./ChatView.logic";
import {
  ChatPaneSlots,
  ChatPaneTitleBarSlot,
  EMPTY_CHAT_PANE_ATOM,
  ChatPaneTabsSlot,
  ChatPaneTitleBar,
  titleBarStripStyle,
} from "./ChatPaneTitleBar";
import { addBrowserSurface } from "./preview/addBrowserSurface";
import {
  floatPanelSurfaceOnClose,
  panelBrowserTabId,
  panelSurfaceMiniPlayerSource,
} from "./preview/agentOpenedPreviews";
import { subscribePreviewAction } from "./preview/previewActionBus";
import {
  DeviceTabNameInput,
  previewTabIdOf,
  TabAudioButton,
  tabAudioState,
} from "./RightPanelTabs";
import { ToolLauncherBody, ToolLauncherMenu } from "./toolTab/ToolLauncher";
import {
  ToolTabIcon,
  useTerminalTabLabels,
  useToolSurface,
  useToolTabTitle,
} from "./toolTab/toolTabLabel";
import { ToolTabView, useToolThread } from "./toolTab/ToolTabView";
import { useUnsavedFileSurfaces } from "./toolTab/threadSurfaceState";
import { installChatRouteCommands } from "../shortcuts/chatRouteCommands";
import { installWindowPaletteCommands } from "../shortcuts/commandPaletteCommands";
import { isRightPanelShortcutBlockedByContextMenu } from "../shortcuts/rightPanelShortcuts";
import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "./chat/composerFocusRedirect";
import { ThreadRouteView } from "./ThreadRouteView";
import { registerOpenFavoriteEditorCommand } from "./chat/OpenInPickerShortcut";
import { startChatPaneTabDrag } from "./chat/threadContextDrag";
import { ThreadTitleInput } from "./ThreadTitleInput";
import { useChatTabMenuEntries, usePaneTabMenu, useToolTabMenuEntries } from "./usePaneTabMenu";
import { Button } from "./ui/button";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemLabel,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "./ui/menu";
import { Popover, PopoverPopup } from "./ui/popover";
import { usePortalContainer } from "./ui/portal-container";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { SidebarInset } from "./ui/sidebar";
import { ProjectFavicon } from "./ProjectFavicon";
import { resolveThreadLastVisitedAt } from "./Sidebar.logic";
import { resolveSidebarStatusDot, SidebarDottedIcon } from "./sidebar/SidebarStatusDot";
import { needsYouSurfaceClassName } from "./sidebar/needsYouSurface";
import { useTabNeedsYou, WaitingTabMark } from "./WaitingTabs";

function usePaneTabTitle(target: PaneTab) {
  const gt = useGT();
  const toolTitle = useToolTabTitle(isChatTab(target) ? null : target);
  const ref = target.kind === "server" ? target.threadRef : null;
  const title = useAtomValue(
    ref ? environmentThreadShells.quietThreadShellAtom(ref) : EMPTY_CHAT_PANE_ATOM,
    (shell) => shell?.title,
  );
  if (!isChatTab(target)) return toolTitle;
  return title ?? (target.kind === "draft" ? gt`New thread` : gt`Thread`);
}

// Attached only while a tab is active. The strip often has no width yet when the pane mounts, so
// the active tab is scrolled back into view whenever the strip resizes too.
function scrollTabIntoView(node: HTMLDivElement | null) {
  const strip = node?.closest<HTMLElement>("[data-chat-pane-tabs]");
  if (!node || !strip) return;
  return observeResize([strip, node], () => {
    // Splitter drags resize the strip every frame; only scroll when the tab is actually cut off.
    const tab = node.getBoundingClientRect();
    const view = strip.getBoundingClientRect();
    if (tab.left < view.left || tab.right > view.right) {
      node.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  });
}

function PaneTabIcon({ tab }: { tab: PaneTab }) {
  return isChatTab(tab) ? <ChatTabIcon tab={tab} /> : <ToolTabIcon tab={tab} />;
}

function ChatTabIcon({ tab }: { tab: ThreadRouteTarget }) {
  const ref = tab.kind === "server" ? tab.threadRef : null;
  const shell = useQuietThreadShell(ref);
  const draft = useComposerDraftStore((store) =>
    tab.kind === "draft" ? store.getDraftSession(tab.draftId) : null,
  );
  const owner = shell ?? draft;
  const project = useProject(owner ? scopeProjectRef(owner.environmentId, owner.projectId) : null);
  const grouping = useClientSettings(selectProjectGroupingSettings);
  const fallbacks = useProjectIconFallbacks(project, grouping);
  if (shell?.lineage.sideChat) return <MessageSquareIcon aria-hidden className="size-3.5" />;
  if (shell?.lineage.relationshipToParent === "subagent")
    return <BotIcon aria-hidden className="size-3.5" />;
  if (project === null) return <MessagesSquareIcon aria-hidden className="size-3.5" />;
  return <ProjectFavicon project={project} fallbackProjects={fallbacks} className="size-3.5" />;
}

function RecentTabOption({
  tab,
  selected,
  onSelect,
}: {
  tab: PaneTab;
  selected: boolean;
  onSelect: () => void;
}) {
  const title = usePaneTabTitle(tab);
  return (
    <button
      type="button"
      role="option"
      aria-selected={selected}
      ref={selected ? (node) => node?.scrollIntoView({ block: "nearest" }) : undefined}
      onClick={onSelect}
      className="flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted aria-selected:bg-accent aria-selected:text-accent-foreground"
    >
      <PaneTabIcon tab={tab} />
      <span className="truncate">{title}</span>
    </button>
  );
}

function RecentTabAnnouncement({ tab }: { tab: PaneTab }) {
  const title = usePaneTabTitle(tab);
  return <>{title}</>;
}

function ChatPaneTabSwitcher({ pane, enabled }: { pane: ChatPane; enabled: boolean }) {
  const gt = useGT();
  const router = useRouter();
  const view = useOwnerWindow();
  const anchor = useRef<HTMLSpanElement>(null);
  const history = useRef<PaneTab[]>([]);
  const [picker, setPicker] = useState<{ tabs: PaneTab[]; index: number } | null>(null);
  // Keyup can arrive before React commits the first picker render.
  const pending = useRef<PaneTab | null>(null);
  const finish = useStableCallback((tab: PaneTab | null) => {
    if (pending.current) {
      pending.current = null;
      setPicker(null);
    }
    if (tab) void showPaneTab(router, tab, { windowId: paneWindowId(pane.id) });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks pane activations and owns the focused pane's keyboard scope until focus or tabs change
  useLayoutEffect(() => {
    const active = activeChatTab(pane);
    if (active === null) {
      history.current = [];
      return;
    }
    const remaining = new Map(pane.tabs.map((tab) => [chatTabKey(tab), tab]));
    const recent = [active];
    remaining.delete(chatTabKey(active));
    for (const tab of history.current) {
      const key = chatTabKey(tab);
      const current = remaining.get(key);
      if (current) recent.push(current);
      remaining.delete(key);
    }
    recent.push(...remaining.values());
    history.current = recent;
    if (!enabled || pane.tabs.length < 2) return;
    const cycle = (mru: boolean, direction: 1 | -1) => (event: KeyboardEvent) => {
      if (isCommandPaletteOpen(view)) return false;
      event.preventDefault();
      event.stopPropagation();
      const tabs = mru ? recent : pane.tabs;
      const current = mru ? (pending.current ?? active) : active;
      const index = (tabs.indexOf(current) + direction + tabs.length) % tabs.length;
      const tab = tabs[index]!;
      if (!mru || !event.ctrlKey) finish(tab);
      else {
        pending.current = tab;
        setPicker({ tabs: recent, index });
      }
    };
    const unregister = registerCommands(
      {
        "chatPane.nextRecentTab": cycle(true, 1),
        "chatPane.previousRecentTab": cycle(true, -1),
        "chatPane.nextTab": cycle(false, 1),
        "chatPane.previousTab": cycle(false, -1),
      },
      {
        view,
        capture: true,
        context: () => ({ vscodeLayout: true }),
        onKeyDown: (event) => {
          if (!pending.current || event.key !== "Escape") return false;
          event.preventDefault();
          event.stopPropagation();
          finish(null);
        },
      },
    );
    const release = (event: KeyboardEvent) => {
      if (event.key === "Control" && !event.ctrlKey && pending.current) finish(pending.current);
    };
    const cancel = () => finish(null);
    view.addEventListener("keyup", release, true);
    view.addEventListener("blur", cancel);
    return () => {
      unregister();
      view.removeEventListener("keyup", release, true);
      view.removeEventListener("blur", cancel);
      cancel();
    };
  }, [enabled, finish, pane, view]);

  return (
    <>
      <span ref={anchor} className="absolute start-1/2 top-9 size-px" />
      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {picker ? <RecentTabAnnouncement tab={picker.tabs[picker.index]!} /> : null}
      </span>
      {picker ? (
        <Popover
          open
          onOpenChange={(open) => {
            if (!open) finish(null);
          }}
        >
          <PopoverPopup
            anchor={anchor}
            width="md"
            padding="none"
            initialFocus={false}
            finalFocus={false}
          >
            <div
              role="listbox"
              aria-label={gt`Recent tabs`}
              className="max-h-[90dvh] overflow-y-auto p-1"
            >
              {picker.tabs.map((tab, index) => (
                <RecentTabOption
                  key={chatTabKey(tab)}
                  tab={tab}
                  selected={picker.index === index}
                  onSelect={() => finish(tab)}
                />
              ))}
            </div>
          </PopoverPopup>
        </Popover>
      ) : null}
    </>
  );
}

/** A chat tab's icon with its session's status. */
function ChatTabStatusIcon({ tab }: { tab: ThreadRouteTarget }) {
  const gt = useGT();
  const ref = tab.kind === "server" ? tab.threadRef : null;
  const status = useAtomValue(
    ref ? environmentThreadShells.threadShellAtom(ref) : EMPTY_CHAT_PANE_ATOM,
    (shell) => (shell ? resolveThreadListRowStatus(shell) : "ready"),
  );
  const localLastVisitedAt = useUiStateStore((state) =>
    ref ? state.threadLastVisitedAtById[scopedThreadKey(ref)] : undefined,
  );
  const isUnread = useAtomValue(
    ref ? environmentThreadShells.threadShellAtom(ref) : EMPTY_CHAT_PANE_ATOM,
    (shell) =>
      shell !== null &&
      hasUnseenCompletion({
        ...shell,
        lastVisitedAt: resolveThreadLastVisitedAt(shell.lastVisitedAt, localLastVisitedAt),
      }),
  );
  const dot = resolveSidebarStatusDot(status, isUnread);
  const label = {
    connecting: gt`Connecting`,
    reconnecting: gt`Reconnecting`,
    offline: gt`Offline`,
    approval: gt`Needs approval`,
    input: gt`Needs input`,
    action: gt`Needs you`,
    request: gt`Needs attention`,
    preparing: gt`Setting up`,
    working: gt({ context: "thread status" })`Working`,
    waiting: gt({ context: "thread status" })`Waiting`,
    failed: gt`Failed`,
    limited: gt`Rate limited`,
    ready: gt`Done`,
  }[status];
  return (
    <SharedTooltipTrigger
      render={<span className="relative inline-flex shrink-0" />}
      label={label}
      side="bottom"
      disabled={dot === null}
    >
      <SidebarDottedIcon dot={dot} className="size-3.5">
        <PaneTabIcon tab={tab} />
      </SidebarDottedIcon>
      {dot ? <span className="sr-only">{label}</span> : null}
    </SharedTooltipTrigger>
  );
}

function ChatPaneTab({ pane, tab }: { pane: ChatPane; tab: ThreadRouteTarget }) {
  const router = useRouter();
  const title = usePaneTabTitle(tab);
  const ref = tab.kind === "server" ? tab.threadRef : null;
  const [renaming, setRenaming] = useState(false);
  const menuEntries = useChatTabMenuEntries(tab, () => setRenaming(true));
  return (
    <PaneTabFrame
      pane={pane}
      tab={tab}
      title={title}
      onClose={() => void closeChatTab(router, pane, tab)}
      menuEntries={menuEntries}
      nameInput={
        renaming && ref ? (
          <ThreadTitleInput
            threadRef={ref}
            title={title}
            onDone={() => setRenaming(false)}
            className="mx-1 w-40"
          />
        ) : null
      }
    >
      <ChatTabStatusIcon tab={tab} />
      <PaneTabTitle pane={pane} tab={tab} title={title} />
    </PaneTabFrame>
  );
}

function PaneTabTitle({ pane, tab, title }: { pane: ChatPane; tab: PaneTab; title: string }) {
  return (
    <span className={cn("truncate", pane.previewTabKey === chatTabKey(tab) && "italic")}>
      {title}
    </span>
  );
}

// Chromium on Linux only suppresses primary-selection paste when the middle mouseup is cancelled.
function preventMiddleButtonDefault(event: MouseEvent) {
  if (event.button === 1) event.preventDefault();
}

/** A strip item: its button, the way a drag starts from it, and its close button. */
function PaneTabFrame({
  pane,
  tab,
  title,
  onClose,
  menuEntries,
  nameInput = null,
  mark = null,
  children,
}: {
  pane: ChatPane;
  tab: PaneTab;
  title: string;
  onClose: () => void;
  menuEntries: ReturnType<typeof useChatTabMenuEntries>;
  /** Takes the place of the button while the user renames the tab. */
  nameInput?: ReactNode;
  mark?: ReactNode;
  children: ReactNode;
}) {
  const gt = useGT();
  const router = useRouter();
  const openMenu = usePaneTabMenu(pane, tab);
  const selected = pane.activeTabKey === chatTabKey(tab);
  const needsYou = useTabNeedsYou(tab);
  const menuPressed = useRef(false);
  return (
    <div
      ref={selected ? scrollTabIntoView : undefined}
      data-chat-pane-tab=""
      data-needs-you={needsYou}
      onMouseDown={(event) => preventMiddleButtonDefault(event.nativeEvent)}
      onMouseUp={(event) => preventMiddleButtonDefault(event.nativeEvent)}
      onAuxClick={(event) => {
        if (event.button === 1) onClose();
      }}
      onPointerDownCapture={({ button, ctrlKey, pointerType }) => {
        menuPressed.current = button === 2 || ctrlKey || pointerType !== "mouse";
      }}
      onContextMenu={(event) => {
        // Windows sends the menu of a right-click on the title bar to the tab that has the focus.
        const isMeant = menuPressed.current || isMenuFromOpenKey(event.nativeEvent);
        menuPressed.current = false;
        if (!isMeant) return event.preventDefault();
        if (nameInput === null) void openMenu(event, menuEntries());
      }}
      className={cn(
        "relative before:pointer-events-none before:absolute before:inset-y-0 before:z-10 before:w-0.5 before:bg-primary data-[chat-pane-insert=before]:before:start-0 data-[chat-pane-insert=after]:before:end-0 [&:not([data-chat-pane-insert])]:before:hidden",
        "group/chat-tab flex min-w-0 max-w-56 shrink-0 items-center rounded-t-md pe-1 text-muted-foreground hover:bg-(--surface-raised)",
        selected &&
          "bg-(--surface-raised) text-foreground forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2",
        needsYou && needsYouSurfaceClassName(needsYou, selected, "tab"),
      )}
    >
      {nameInput ?? (
        <button
          type="button"
          role="tab"
          aria-selected={selected}
          tabIndex={selected ? 0 : -1}
          onClick={() => void showPaneTab(router, tab, { windowId: paneWindowId(pane.id) })}
          onDoubleClick={() => doubleClickPaneTab(pane, tab)}
          onKeyDown={openContextMenuFromKeyboard}
          onPointerDown={(event) => startChatPaneTabDrag(event.nativeEvent, tab, title)}
          className="flex h-7 min-w-0 cursor-pointer select-none items-center gap-1.5 rounded-t-md px-2 text-sm focus-visible:outline-2 focus-visible:outline-ring"
        >
          {children}
        </button>
      )}
      {mark}
      <span
        className={cn(
          "flex shrink-0",
          !selected &&
            "pointer-fine:opacity-0 group-hover/chat-tab:opacity-100 group-focus-within/chat-tab:opacity-100",
        )}
      >
        <Button
          size="icon-micro"
          variant="ghost-muted"
          aria-label={gt`Close ${{ title }}`}
          onKeyDown={openContextMenuFromKeyboard}
          onClick={onClose}
        >
          <XIcon />
        </Button>
      </span>
    </div>
  );
}

/** Where a tool tab belongs, when that is not the chat the user last used. */
function ToolTabOwner({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const { shell, project } = useToolThread(threadRef);
  const chat = shell?.title ?? gt`New thread`;
  return <>{project ? `${project.title} · ${chat}` : chat}</>;
}

function ToolPaneTab({
  pane,
  tab,
  lastChatThreadKey,
}: {
  pane: ChatPane;
  tab: ToolTab;
  lastChatThreadKey: string | null;
}) {
  const gt = useGT();
  const m = useMessages();
  const { threadRef } = tab;
  const title = usePaneTabTitle(tab);
  const surface = useToolSurface(tab);
  const { workspaceRoot } = useToolThread(threadRef);
  const { surfaceIds: unsaved } = useUnsavedFileSurfaces(threadRef.environmentId, workspaceRoot);
  const { closeSurface, closeConfirmed, terminalLabels } = useRightPanelSurfaceClose({
    threadRef,
    terminalLabelsById: useTerminalTabLabels(tab),
    inGroups: true,
  });
  const close = useStableCallback(() => {
    if (surface) closeSurface(surface);
  });
  const closeNow = useStableCallback(() => {
    if (surface) closeConfirmed([surface]);
  });
  const readTerminalLabels = useStableCallback(() => (surface ? terminalLabels([surface]) : []));
  const key = chatTabKey(tab);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lets shortcuts and other tabs' menus close this tab with its confirmations
  useLayoutEffect(
    () =>
      registerToolTabCloser(key, {
        close,
        closeConfirmed: closeNow,
        terminalLabels: readTerminalLabels,
      }),
    [close, closeNow, key, readTerminalLabels],
  );
  const [renaming, setRenaming] = useState(false);
  const menuEntries = useToolTabMenuEntries(pane, tab, () => setRenaming(true));
  const previews = useThreadPreviewState(threadRef);
  const pageId = surface ? previewTabIdOf(surface, previews.sessions) : null;
  return (
    <PaneTabFrame
      pane={pane}
      tab={tab}
      title={title}
      onClose={close}
      menuEntries={menuEntries}
      nameInput={
        renaming ? (
          <DeviceTabNameInput
            title={title}
            onFinish={(name) => {
              setRenaming(false);
              useRightPanelStore
                .getState()
                .renameDevice(
                  threadRef,
                  tab.surfaceId,
                  name,
                  m(msg({ context: "a simulator or emulator" })`Device`),
                );
            }}
          />
        ) : null
      }
      mark={
        pageId === null ? null : (
          <TabAudioButton
            title={title}
            audio={tabAudioState(previews.desktopByTabId[pageId] ?? null)}
            runtimeTabId={previewRuntimeTabId(threadRef, previews.serverEpoch, pageId)}
          />
        )
      }
    >
      <span className="relative inline-flex shrink-0">
        <ToolTabIcon tab={tab} />
        {unsaved.has(tab.surfaceId) ? (
          <span
            role="img"
            aria-label={gt`Unsaved changes`}
            className="absolute -end-0.5 -bottom-0.5 size-1.5 rounded-full bg-current"
          />
        ) : null}
      </span>
      <SharedTooltipTrigger
        render={<span className="flex min-w-0" />}
        side="bottom"
        label={
          <div className="flex flex-col gap-0.5">
            <span>{surface?.kind === "file" ? surface.relativePath : title}</span>
            {scopedThreadKey(threadRef) === lastChatThreadKey ? null : (
              <span className="text-muted-foreground">
                <ToolTabOwner threadRef={threadRef} />
              </span>
            )}
          </div>
        }
      >
        <PaneTabTitle pane={pane} tab={tab} title={title} />
      </SharedTooltipTrigger>
    </PaneTabFrame>
  );
}

/**
 * Closes a thread's tabs once it is archived or deleted, and its tools once it is hidden. The chat
 * on screen leaves its route first, so it closes itself.
 */
function TabOwnerWatch({
  threadRef,
  hasTools,
  windowId,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly hasTools: boolean;
  readonly windowId: number;
}) {
  const router = useRouter();
  const shell = useQuietThreadShell(threadRef);
  const status = useEnvironmentShellStatus(threadRef.environmentId);
  const hasDraft = useComposerDraftStore((store) => store.getDraftSessionByRef(threadRef) !== null);
  // An older settled chat was never listed. Its detail loads when its tab shows, not before.
  const [listed, setListed] = useState(shell !== null);
  if (shell !== null && !listed) setListed(true);
  const unlisted = shell === null && !hasDraft && (hasTools || listed);
  const detail = useEnvironmentThread(
    unlisted ? threadRef.environmentId : null,
    unlisted ? threadRef.threadId : null,
  );
  const hidden = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom).has(
    threadKey(threadRef),
  );
  const missing =
    resolveThreadRouteRenderState({
      bootstrapComplete: isThreadRouteSnapshotAuthoritative(status),
      serverThreadExists: shell !== null,
      serverThreadDeleted: shell?.deletedAt != null,
      unlistedThreadDetail: detail,
      draftThreadExists: hasDraft,
    }) === "missing";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops the tabs of a thread the server no longer has
  useEffect(() => {
    if (missing) closeMissingChatTab(router, { kind: "server", threadRef }, true, windowId);
    else if (hidden) closeMissingToolTabs(router, threadRef);
  }, [hidden, missing, router, threadRef, windowId]);
  return null;
}

function OtherPaneItem({ pane, tab }: { pane: ChatPane; tab: PaneTab | null }) {
  const gt = useGT();
  const router = useRouter();
  return (
    <MenuItem
      onClick={() => {
        void focusPane(router, pane.id);
        requestPaneFocus(paneWindowId(pane.id));
      }}
    >
      {tab ? <RecentTabAnnouncement tab={tab} /> : gt`Empty group`}
    </MenuItem>
  );
}

/** The tabs of the groups that have no room now, beside the shown group's own. */
function OtherPaneTabs({ panes, before }: { panes: readonly ChatPane[]; before: boolean }) {
  const gt = useGT();
  return panes.map((pane) => {
    if (pane.tabs.length === 0) return null;
    const line = <span aria-hidden className="mx-1 my-1.5 w-px shrink-0 bg-border" />;
    return (
      <Fragment key={pane.id}>
        {before ? null : line}
        <div
          role="group"
          aria-label={gt`Another group`}
          className="flex shrink-0 items-stretch gap-0.5"
        >
          {pane.tabs.map((tab) => (
            <OtherPaneTab key={chatTabKey(tab)} pane={pane} tab={tab} />
          ))}
        </div>
        {before ? line : null}
      </Fragment>
    );
  });
}

function OtherPaneTab({ pane, tab }: { pane: ChatPane; tab: PaneTab }) {
  const router = useRouter();
  const title = usePaneTabTitle(tab);
  const needsYou = useTabNeedsYou(tab);
  return (
    <button
      type="button"
      data-needs-you={needsYou}
      onClick={() => void showPaneTab(router, tab, { windowId: paneWindowId(pane.id) })}
      onPointerDown={(event) => startChatPaneTabDrag(event.nativeEvent, tab, title)}
      className={cn(
        "relative flex min-h-7 min-w-0 max-w-56 shrink-0 cursor-pointer select-none items-center gap-1.5 px-2 text-sm text-muted-foreground hover:bg-(--surface-raised) focus-visible:outline-2 focus-visible:outline-ring",
        needsYou && needsYouSurfaceClassName(needsYou, false, "tab"),
      )}
    >
      {isChatTab(tab) ? <ChatTabStatusIcon tab={tab} /> : <ToolTabIcon tab={tab} />}
      <span className="truncate">{title}</span>
    </button>
  );
}

/** The group's tabs as menu rows, for a strip that cannot show them all. */
function HiddenTabsMenu({ pane }: { pane: ChatPane }) {
  const gt = useGT();
  const router = useRouter();
  return (
    <>
      <MenuGroup>
        <MenuGroupLabel>{gt`Open tabs`}</MenuGroupLabel>
        <MenuRadioGroup value={pane.activeTabKey}>
          {pane.tabs.map((tab) => (
            <MenuRadioItem
              key={chatTabKey(tab)}
              value={chatTabKey(tab)}
              closeOnClick
              onClick={() => void showPaneTab(router, tab, { windowId: paneWindowId(pane.id) })}
            >
              <HiddenTabLabel tab={tab} />
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuGroup>
      <MenuSeparator />
    </>
  );
}

function HiddenTabLabel({ tab }: { tab: PaneTab }) {
  const title = usePaneTabTitle(tab);
  return (
    <span className="flex min-w-0 max-w-72 items-center gap-2">
      <PaneTabIcon tab={tab} />
      <MenuItemLabel>{title}</MenuItemLabel>
    </span>
  );
}

/** What a tool tab or an empty group draws in, as the right panel's own body did. */
function ToolArea({
  label,
  focusKey,
  children,
}: {
  label: string;
  focusKey: string;
  children: ReactNode;
}) {
  return (
    <div
      {...workspaceAreaProps("panel", 4, label)}
      data-workspace-focus-key={focusKey}
      data-preview-panel-mode="inline"
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background outline-none"
    >
      <div className="flex min-h-0 flex-1 flex-col" data-right-panel-surface-content>
        {children}
      </div>
    </div>
  );
}

function ToolPaneBody({
  tab,
  visible,
  focused,
}: {
  tab: ToolTab;
  visible: boolean;
  focused: boolean;
}) {
  const gt = useGT();
  const title = useToolTabTitle(tab);
  return (
    <ToolArea label={gt`Workspace panel: ${{ title }}`} focusKey={`panel:${chatTabKey(tab)}`}>
      <ToolTabView
        key={scopedThreadKey(tab.threadRef)}
        threadRef={tab.threadRef}
        surfaceId={tab.surfaceId}
        visible={visible}
        focused={focused}
      />
    </ToolArea>
  );
}

function PaneGroup({
  pane,
  panes,
  owner,
  lastChatThreadKey,
  maximized,
  focused,
  live,
  singleGroup,
  background,
  canSplit,
  target,
  promotedDraftId,
  menuOpen,
  onMenuOpenChange,
  style,
  titleBarStyle,
}: {
  pane: ChatPane;
  panes: readonly ChatPane[];
  owner: ScopedThreadRef | null;
  lastChatThreadKey: string | null;
  maximized: boolean;
  focused: boolean;
  /** Whether its chat takes the window's chat shortcuts, also while a tool of it has the focus. */
  live: boolean;
  singleGroup: boolean;
  background: boolean;
  canSplit: { readonly right: boolean; readonly down: boolean };
  target: ThreadRouteTarget | null;
  promotedDraftId: DraftId | null;
  menuOpen: boolean;
  onMenuOpenChange: (open: boolean) => void;
  style: CSSProperties;
  /** The place of its tabs in the title bar. Null for a group below another one. */
  titleBarStyle: CSSProperties | null;
}) {
  const gt = useGT();
  const router = useRouter();
  const active = activeChatTab(pane);
  const visible = !background && (!singleGroup || focused);
  const paletteComposer = useComposerHandleContext();
  const localComposer = useRef<ComposerHandleRef["current"]>(null);
  const focus = (pointerTarget?: HTMLElement) => {
    if (focused || background) return;
    if (pointerTarget && isChatTab(active)) preserveFocusOnPanePointer(pointerTarget);
    void focusPane(router, pane.id);
  };
  const newTabShortcut = shortcutLabelForCommand(
    useAtomValue(primaryServerKeybindingsAtom),
    "rightPanel.new",
    { context: { rightPanelOpen: true, terminalFocus: false } },
  );
  const tabStrip = useRef<HTMLDivElement>(null);
  const attachTabStrip = (strip: HTMLDivElement | null) => {
    tabStrip.current = strip;
    return strip ? scrollStripByWheel(strip) : undefined;
  };
  const place = panes.indexOf(pane);
  const withoutRoom = singleGroup && !maximized && focused;
  const [tabsHidden, setTabsHidden] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const actions = (
    <Menu
      open={actionsOpen}
      onOpenChange={(open) => {
        setActionsOpen(open);
        const strip = tabStrip.current;
        if (open && strip) setTabsHidden(strip.scrollWidth > strip.clientWidth + 1);
      }}
    >
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            render={<Button variant="ghost" size="icon-xs" aria-label={gt`Chat pane actions`} />}
          />
        }
        label={gt`Chat pane actions`}
        side="bottom"
        disabled={actionsOpen}
      >
        <EllipsisIcon />
      </SharedTooltipTrigger>
      <MenuPopup align="end">
        {tabsHidden ? <HiddenTabsMenu pane={pane} /> : null}
        <MenuItem
          disabled={!canSplit.right}
          onClick={() => splitEmptyPane(router, pane.id, "right")}
        >
          {gt`Split right`}
        </MenuItem>
        <MenuItem disabled={!canSplit.down} onClick={() => splitEmptyPane(router, pane.id, "down")}>
          {gt`Split down`}
        </MenuItem>
        <MenuItem
          disabled={!canSplit.right || chatPaneProject(active) === null}
          onClick={() => openDraftToSide(router, pane)}
        >
          {gt`Open to the side`}
        </MenuItem>
        {panes.length > 1 ? (
          <MenuItem
            disabled={singleGroup && !maximized}
            onClick={() => {
              if (!focused) void focusPane(router, pane.id);
              updateChatPaneLayout(
                (current) => ({ ...current, maximized: !focused || !current.maximized }),
                paneWindowId(pane.id),
              );
            }}
          >
            {maximized ? gt`Restore chat panes` : gt`Maximize chat pane`}
          </MenuItem>
        ) : null}
        <MenuItem onClick={() => void closeChatPane(router, pane)}>{gt`Close chat pane`}</MenuItem>
        {singleGroup
          ? panes
              .filter((other) => other.id !== pane.id)
              .map((other) => (
                <OtherPaneItem key={other.id} pane={other} tab={activeChatTab(other)} />
              ))
          : null}
      </MenuPopup>
    </Menu>
  );
  const titleBar = use(ChatPaneTabsSlot);
  const inTitleBar = titleBar !== null && titleBarStyle !== null;
  const tabBar = (
    <div
      data-chat-pane-tab-bar={pane.id}
      className={cn(
        "flex min-w-0 items-center gap-0.5 px-1.5",
        inTitleBar ? "absolute inset-y-0" : "h-[2.1875rem] shrink-0 border-b border-border",
      )}
      style={inTitleBar ? titleBarStyle : undefined}
      inert={background}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) focus();
      }}
    >
      <div
        ref={attachTabStrip}
        data-chat-pane-tabs=""
        data-drag-region-clipped-no-drag=""
        className="flex min-w-0 gap-0.5 self-end overflow-x-auto [scrollbar-width:none]"
      >
        <WaitingTabMark pane={pane} end={false} />
        {withoutRoom ? <OtherPaneTabs panes={panes.slice(0, place)} before /> : null}
        <div
          role="tablist"
          aria-label={gt`Open tabs`}
          className="flex shrink-0 gap-0.5"
          onKeyDown={(event) => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            if (
              !(event.target instanceof HTMLElement) ||
              event.target.getAttribute("role") !== "tab"
            )
              return;
            const direction = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
            const { tabs } = pane;
            const index = tabs.findIndex((tab) => chatTabKey(tab) === pane.activeTabKey);
            const next =
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? tabs.length - 1
                  : direction
                    ? (index + direction + tabs.length) % tabs.length
                    : -1;
            const tab = tabs[next];
            if (tab === undefined) return;
            event.preventDefault();
            event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
            void showPaneTab(router, tab, {
              moveKeyboard: false,
              windowId: paneWindowId(pane.id),
            });
          }}
        >
          {pane.tabs.map((tab) =>
            tab.kind === "tool" ? (
              <ToolPaneTab
                key={chatTabKey(tab)}
                pane={pane}
                tab={tab}
                lastChatThreadKey={lastChatThreadKey}
              />
            ) : (
              <ChatPaneTab key={chatTabKey(tab)} pane={pane} tab={tab} />
            ),
          )}
        </div>
        {withoutRoom ? <OtherPaneTabs panes={panes.slice(place + 1)} before={false} /> : null}
        <WaitingTabMark pane={pane} end />
      </div>
      <Menu open={menuOpen} onOpenChange={onMenuOpenChange}>
        <SharedTooltipTrigger
          render={
            <MenuTrigger
              render={
                <Button
                  size="icon-xs"
                  variant="ghost"
                  className="shrink-0 [-webkit-app-region:no-drag]"
                  aria-label={gt`Open in this group`}
                />
              }
            />
          }
          label={
            newTabShortcut
              ? gt`Open in this group (${{ shortcut: newTabShortcut }})`
              : gt`Open in this group`
          }
          side="bottom"
          disabled={menuOpen}
        >
          <PlusIcon />
        </SharedTooltipTrigger>
        {menuOpen ? (
          <ToolLauncherMenu
            paneId={pane.id}
            owner={owner}
            onClose={() => onMenuOpenChange(false)}
          />
        ) : null}
      </Menu>
      {/* However many tabs there are, some of the bar stays free to drag the window by. */}
      <span aria-hidden className={cn("flex-1 self-stretch", inTitleBar && "min-w-8")} />
      <div className="shrink-0 [-webkit-app-region:no-drag]">{actions}</div>
    </div>
  );
  return (
    <section
      data-chat-pane={pane.id}
      data-chat-pane-focused={focused}
      hidden={singleGroup && !focused}
      style={style}
      className={cn(
        "group/chat-pane absolute min-h-0 min-w-0 rounded-lg border border-border bg-background data-[chat-pane-focused=true]:border-t-primary",
        singleGroup && !focused ? "hidden" : "flex flex-col",
      )}
    >
      <ChatPaneTabSwitcher pane={pane} enabled={focused && !background} />
      {inTitleBar ? createPortal(tabBar, titleBar) : tabBar}
      <div
        className="flex min-h-0 flex-1 overflow-hidden rounded-b-lg"
        onPointerDownCapture={(event) => focus(event.currentTarget)}
        onFocusCapture={() => focus()}
      >
        {active?.kind === "tool" ? (
          <BrowserSurfacePlaceContext value={`${style.left ?? 0} ${style.top ?? 0}`}>
            <ToolPaneBody tab={active} visible={visible} focused={focused && !background} />
          </BrowserSurfacePlaceContext>
        ) : target ? (
          <ComposerHandleContext value={live ? (paletteComposer ?? localComposer) : localComposer}>
            <ChatPaneSlots value={{ focused }}>
              <ThreadRouteView
                target={target}
                background={background}
                unfocused={!live}
                pane
                {...(promotedDraftId === null ? {} : { promotedDraftId })}
              />
            </ChatPaneSlots>
          </ComposerHandleContext>
        ) : (
          <ToolArea label={gt`Empty group`} focusKey={`panel:group:${pane.id}`}>
            <ToolLauncherBody
              paneId={pane.id}
              owner={owner}
              open={focused && !background && !menuOpen}
            />
          </ToolArea>
        )}
      </div>
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 z-40 hidden rounded-lg border-2 border-primary/70 bg-primary/20 group-data-[chat-pane-drop]/chat-pane:block group-data-[chat-pane-drop=left]/chat-pane:right-1/2 group-data-[chat-pane-drop=right]/chat-pane:left-1/2 group-data-[chat-pane-drop=up]/chat-pane:bottom-1/2 group-data-[chat-pane-drop=down]/chat-pane:top-1/2"
      />
    </section>
  );
}

/** The title bar's drawer button while no chat that owns a drawer is on screen. */
function HiddenChatDrawerButton({ owner, windowId }: { owner: ScopedThreadRef; windowId: number }) {
  const gt = useGT();
  const router = useRouter();
  const view = useOwnerWindow();
  const slot = use(ChatPaneTitleBarSlot);
  const openDrawer = useStableCallback(() => {
    useTerminalUiStateStore.getState().setTerminalOpen(owner, true);
    void showThreadChat(router, owner, windowId);
    focusActiveDrawerTerminal(owner);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the drawer shortcut while no mounted chat does
  useEffect(
    () =>
      registerCommands(
        {
          "terminal.toggle": (event) => {
            event.preventDefault();
            if (!event.repeat) openDrawer();
          },
        },
        { view },
      ),
    [openDrawer, view],
  );
  return slot
    ? createPortal(
        <Button
          variant="ghost"
          size="icon-sm"
          className="self-center [-webkit-app-region:no-drag]"
          aria-label={gt`Toggle terminal drawer`}
          onClick={openDrawer}
        >
          <PanelBottomIcon />
        </Button>,
        slot,
      )
    : null;
}

type PaneDivider = ReturnType<typeof chatPaneGeometry>["dividers"][number];

function paneRectStyle({ x, y, width, height }: PaneDivider["rect"]): CSSProperties {
  return {
    left: `var(--chat-pane-drag-left, ${x}px)`,
    top: `var(--chat-pane-drag-top, ${y}px)`,
    width: `var(--chat-pane-drag-width, ${width}px)`,
    height: `var(--chat-pane-drag-height, ${height}px)`,
  };
}

function setPaneDragRect(element: HTMLElement | undefined, rect?: PaneDivider["rect"]) {
  if (!element) return;
  for (const [property, value] of Object.entries({
    left: rect?.x,
    top: rect?.y,
    width: rect?.width,
    height: rect?.height,
  })) {
    const name = `--chat-pane-drag-${property}`;
    if (value === undefined) element.style.removeProperty(name);
    else element.style.setProperty(name, `${value}px`);
  }
}

function PaneSplitter({
  divider,
  layout,
  size,
}: {
  divider: PaneDivider;
  layout: ChatPaneLayout;
  size: Parameters<typeof chatPaneGeometry>[1];
}) {
  const gt = useGT();
  const { split, index, rect, space, lengths, minima } = divider;
  const horizontal = split.direction === "horizontal";
  const current = lengths[index]!;
  const total = current + lengths[index + 1]!;
  const min = minima[index]!;
  const max = total - minima[index + 1]!;
  const sizesFor = (pixels: number) =>
    lengths.map(
      (length, i) => (i === index ? pixels : i === index + 1 ? total - pixels : length) / space,
    );
  const windowId = paneWindowId(chatPanes(split)[0]!.id);
  const resize = (pixels: number) =>
    updateChatPaneLayout((layout) => resizeChatPanes(layout, split, sizesFor(pixels)), windowId);
  const {
    cancel,
    refresh: _refresh,
    ...handlers
  } = useResizeDrag<HTMLDivElement>((event) => {
    const grid = event.currentTarget.parentElement;
    if (!grid || space <= 0 || min >= max) return null;
    const elements = new Map(
      Array.from(
        grid.querySelectorAll<HTMLElement>(
          ":scope > [data-chat-pane], :scope > [data-chat-pane-divider]",
        ),
        (element) =>
          [element.dataset.chatPane ?? element.dataset.chatPaneDivider, element] as const,
      ),
    );
    const strips = new Map(
      Array.from(
        grid.ownerDocument.querySelectorAll<HTMLElement>(
          "[data-chat-pane-title-bar] [data-chat-pane-tab-bar]",
        ),
        (strip) => [strip.dataset.chatPaneTabBar, strip] as const,
      ),
    );
    return {
      width: current,
      edge: horizontal ? "right" : "bottom",
      bounds: { min, max },
      resize: (pixels) => {
        const root = resizeChatPanes(layout, split, sizesFor(pixels)).root!;
        const { groups, dividers } = chatPaneGeometry(root, size);
        for (const { pane, rect } of groups) {
          setPaneDragRect(elements.get(String(pane.id)), rect);
          setPaneDragRect(strips.get(String(pane.id)), rect);
        }
        for (const { path, index, rect } of dividers) {
          setPaneDragRect(elements.get(`${path}:${index}`), rect);
        }
        return pixels;
      },
      cleanup: () => {
        for (const element of [...elements.values(), ...strips.values()]) setPaneDragRect(element);
      },
      finish: (pixels, moved) => {
        if (moved) resize(pixels);
      },
      cancelOnInterrupt: true,
    };
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the pointer and preview when the captured geometry changes
  useLayoutEffect(() => {
    if (layout.root && size.width > 0 && size.height > 0) return cancel;
    return undefined;
  }, [cancel, layout.root, size]);
  return (
    <div
      {...handlers}
      role="separator"
      data-chat-pane-splitter={horizontal ? "vertical" : "horizontal"}
      data-chat-pane-divider={`${divider.path}:${index}`}
      onDoubleClick={() => {
        cancel();
        updateChatPaneLayout(
          (current) =>
            resizeChatPanes(
              current,
              split,
              split.children.map(() => 1 / split.children.length),
            ),
          windowId,
        );
      }}
      aria-label={gt`Resize chat panes`}
      aria-orientation={horizontal ? "vertical" : "horizontal"}
      aria-valuenow={Math.round((current / space) * 100)}
      aria-valuemin={Math.round((min / space) * 100)}
      aria-valuemax={Math.round((max / space) * 100)}
      tabIndex={min < max ? 0 : -1}
      style={paneRectStyle(rect)}
      className={cn(
        "absolute z-30 touch-none select-none rounded-sm hover:bg-border focus-visible:bg-primary/60 active:bg-primary/60",
        horizontal ? "cursor-col-resize" : "cursor-row-resize",
      )}
      onKeyDown={(event) => {
        const previous = horizontal ? "ArrowLeft" : "ArrowUp";
        const next = horizontal ? "ArrowRight" : "ArrowDown";
        if (min >= max || (event.key !== previous && event.key !== next)) return;
        event.preventDefault();
        resize(Math.max(min, Math.min(max, current + (event.key === previous ? -16 : 16))));
      }}
    />
  );
}

interface SyncedRoute {
  readonly key: string;
  readonly target: ThreadRouteTarget;
}

const promotionIn =
  (redirects: Readonly<Record<string, ScopedThreadRef>>) =>
  (draftId: DraftId): ScopedThreadRef | null =>
    Object.hasOwn(redirects, draftId) ? (redirects[draftId] ?? null) : null;

/** The main window's groups, which follow the URL and keep it on their focused tab. */
export function ChatPaneHost({
  target,
  background,
}: {
  target: ThreadRouteTarget;
  background: boolean;
}) {
  const router = useRouter();
  const stored = useChatPaneStore((state) => state.layout);
  const resolvePromotion = promotionIn(
    useComposerDraftStore((state) => state.promotedDraftRedirects),
  );
  const routeTarget = resolvePromotedChatTarget(target, resolvePromotion);
  const routeKey = chatTabKey(routeTarget);
  const reconciled = reconcilePromotedChatPanes(stored, resolvePromotion);
  const openElsewhere = useChatPaneStore((state) =>
    state.windows.some(
      (entry) =>
        entry.workspaceId === undefined && findChatPane(entry.layout, routeTarget) !== undefined,
    ),
  );
  const layout = reconciled.root
    ? reconciled
    : openElsewhere
      ? keepLastChatPane(reconciled)
      : openChatTab(reconciled, routeTarget, "route");
  // Null while a navigation loads: until it commits, the location is ahead of `target`.
  const routeFocus = useRouterState({
    select: (state) => (state.isLoading ? null : (state.location.state.chatPaneFocus ?? "")),
  });
  const synced = useRef<SyncedRoute | null>(null);
  const leftForModal = useRef(false);
  const adopted = useRef(false);
  const syncRoute = useStableCallback((focus: string, resumes: boolean) => {
    const before = reconcilePromotedChatPanes(useChatPaneStore.getState().layout, resolvePromotion);
    const pane = focusedChatPane(before);
    const active = pane && activeChatTab(pane);
    const routeRef = paneTabThreadRef(routeTarget);
    const activeRef = active && paneTabThreadRef(active);
    if (
      resumes &&
      pane &&
      (active
        ? activeRef && routeRef && scopedThreadKey(activeRef) === scopedThreadKey(routeRef)
        : leftForModal.current)
    ) {
      updateChatPaneLayout(() => before);
    } else {
      const tool = allPaneTabs(useChatPaneStore.getState()).find(
        (tab) => tab.kind === "tool" && chatTabKey(tab) === focus,
      );
      const empty = chatPanes(before.root).find(
        (entry) => entry.tabs.length === 0 && focus === `group:${entry.id}`,
      );
      const { href } = router.history.location;
      // A tab is in one window, so a route to one of another window's tabs shows it there. The
      // URL then goes back to what this window shows.
      const elsewhere = !empty && showTabInOtherWindow(router, tool ?? routeTarget);
      if (elsewhere) showLinkedCitation(href);
      updateChatPaneLayout(() =>
        elsewhere
          ? keepLastChatPane(before)
          : empty
            ? focusChatPane(before, empty.id)
            : tool
              ? openPaneTab(before, tool, { paneId: null, mode: "route" })
              : openChatPaneTarget(before, routeTarget, "route"),
      );
      if (useChatPaneStore.getState().layout.focusedPaneId !== before.focusedPaneId)
        requestPaneFocus(MAIN_PANE_WINDOW);
    }
    leftForModal.current = false;
    if (!adopted.current) {
      adopted.current = true;
      adoptSavedPanels(routeRef);
    }
    void followPaneFocus(router, { replace: true });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records route changes while pane actions can stage a layout for the pending navigation
  useLayoutEffect(() => {
    if (background) {
      if (synced.current) leftForModal.current = true;
      synced.current = null;
      return;
    }
    if (routeFocus === null) return;
    const previous = synced.current;
    const key = `${routeKey} ${routeFocus}`;
    if (previous?.key === key) return;
    synced.current = { key, target };
    // Sending a draft renames its route in place, which is no request to leave its tool tab.
    const promoted = previous?.target.kind === "draft" && routeKey.startsWith("server:");
    const firstShown = takesSavedLayout();
    const resumes = previous
      ? promoted &&
        chatTabKey(resolvePromotedChatTarget(previous.target, readPromotion)) === routeKey
      : leftForModal.current || firstShown;
    syncRoute(routeFocus, resumes);
  }, [background, routeFocus, routeKey, syncRoute, synced, target]);
  return (
    <SidebarInset className="min-h-0 overflow-hidden overscroll-y-none" inert={background}>
      <PaneGrid
        windowId={MAIN_PANE_WINDOW}
        stored={stored}
        reconciled={reconciled}
        layout={layout}
        background={background}
        route={{ target, routeTarget }}
        ownerTab={routeTarget}
      />
    </SidebarInset>
  );
}

/** What a window beside the main one shows: a title bar over its own groups. */
export function PaneWindow({
  windowId,
  named,
}: {
  readonly windowId: number;
  readonly named: boolean;
}) {
  const appRouter = useRouter();
  const [router] = useState(() => createPaneWindowRouter(appRouter, windowId));
  const view = useOwnerWindow();
  const composerRef = useRef<ComposerHandleRef["current"]>(null);
  const popups = usePortalContainer();
  const m = useStableCallback(useMessages());
  const covered = useCommandPalettePlace(({ place }) => place?.view === view);
  const inert = useCommandPaletteStore((state) => state.open) && covered;
  const ownerTab = useChatPaneStore((state) => paneWindowOwnerTab(state, windowId));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- gives the native window the palette and new-thread keys, for the thread it is on
  useEffect(() => {
    const stops = [
      registerCommandPaletteWindow({ view, popups, router, composerRef }),
      installWindowPaletteCommands(view, () => ({ vscodeLayout: true })),
      installChatRouteCommands(router, m, view),
      registerOpenFavoriteEditorCommand(view),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }, [m, popups, router, view]);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [tabsSlot, setTabsSlot] = useState<HTMLElement | null>(null);
  const stored = useChatPaneStore((state) => windowPaneLayout(state, windowId));
  const workspaceId = useChatPaneStore((state) => paneWindowSpace(state, windowId));
  const isHome = useChatPaneStore(
    (state) => state.windows.find((entry) => entry.id === windowId)?.isHome === true,
  );
  const resolvePromotion = promotionIn(
    useComposerDraftStore((state) => state.promotedDraftRedirects),
  );
  const layout = reconcilePromotedChatPanes(stored, resolvePromotion);
  // Its last tab just left, and the native window is about to close.
  if (layout.root === null) return null;
  const pane = focusedChatPane(layout);
  const tab = pane && activeChatTab(pane);
  const grid = (
    <PaneGrid
      windowId={windowId}
      stored={stored}
      reconciled={layout}
      layout={layout}
      background={false}
      route={null}
      ownerTab={ownerTab}
    />
  );
  const announcement = tab ? <RecentTabAnnouncement tab={tab} /> : null;
  if (workspaceId !== null && isHome) {
    const threadRef = tab && paneTabThreadRef(tab);
    return (
      <RouterContextProvider router={router}>
        <WorkspaceWindowContext value={workspaceId}>
          <div className="contents" inert={inert}>
            <ComposerHandleContext value={composerRef}>
              <WorkspaceFrame
                workspaceId={workspaceId}
                named={named}
                target={
                  tab && isChatTab(tab) ? tab : threadRef ? { kind: "server", threadRef } : null
                }
              >
                <div className="sr-only">{announcement}</div>
                {grid}
              </WorkspaceFrame>
            </ComposerHandleContext>
          </div>
        </WorkspaceWindowContext>
      </RouterContextProvider>
    );
  }
  return (
    <RouterContextProvider router={router}>
      <WorkspaceWindowContext value={workspaceId}>
        <div className="contents" inert={inert}>
          {named ? tab ? <PaneWindowTitle tab={tab} /> : <title>{APP_DISPLAY_NAME}</title> : null}
          <div className="sr-only">{announcement}</div>
          <ChatPaneTitleBar controlsRef={setSlot} tabsRef={setTabsSlot} hasSidebar={false} />
          <ChatPaneTitleBarSlot value={slot}>
            <ChatPaneTabsSlot value={tabsSlot}>
              <ComposerHandleContext value={composerRef}>{grid}</ComposerHandleContext>
            </ChatPaneTabsSlot>
          </ChatPaneTitleBarSlot>
        </div>
      </WorkspaceWindowContext>
    </RouterContextProvider>
  );
}

/** React moves it to the head of the document it is drawn in, which names the native window. */
function PaneWindowTitle({ tab }: { readonly tab: PaneTab }) {
  return <title>{usePaneTabTitle(tab)}</title>;
}

/**
 * The router as another window's groups use it. The app has one router, and its location is what
 * the main window shows. Going to a chat from here shows it: in the window that has it, or else in
 * this one. Every other page is the main window's, which comes forward, as it does for its chats.
 */
function createPaneWindowRouter(router: AppRouter, windowId: number): AppRouter {
  const navigate = (options: NavigateOptions) => {
    const location = router.buildLocation(options);
    const target = resolveThreadRouteTarget(router.matchRoutes(location).at(-1)?.params ?? {});
    if (target === null || findChatWindow(target, windowId) === MAIN_PANE_WINDOW) {
      revealPaneWindow(MAIN_PANE_WINDOW);
      return router.navigate(options);
    }
    showLinkedCitation(location.href);
    return openChatInWindow(router, windowId, target);
  };
  const own: AppRouter = Object.create(router, { navigate: { value: navigate } });
  setRouterThread(own, () => windowThread(windowId));
  return own;
}

/** Keeps the native windows of this layout open while it is on. */
export function PaneWindows() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the layout's native windows, and closes them with the layout or the app shell
  useEffect(() => startPaneWindows(PaneWindow, ensurePierreIconSprite), []);
  return null;
}

/** One window's groups, the splitters between them, and the keys that act on them. */
function PaneGrid({
  windowId,
  stored,
  reconciled,
  layout,
  background,
  route,
  ownerTab,
}: {
  windowId: number;
  /** The layout as saved, and with the drafts that became threads since. */
  stored: ChatPaneLayout;
  reconciled: ChatPaneLayout;
  /** What shows, which has a group also when the saved layout has none. */
  layout: ChatPaneLayout;
  background: boolean;
  /** What the URL names. Null in another window than the main one. */
  route: { readonly target: ThreadRouteTarget; readonly routeTarget: ThreadRouteTarget } | null;
  /** The tab whose thread empty groups work for while the window has no chat. */
  ownerTab: PaneTab | null;
}) {
  const router = useRouter();
  const view = useOwnerWindow();
  const isMain = windowId === MAIN_PANE_WINDOW;
  const besideList = useChatPaneStore(
    (state) => isMain || state.windows.some(({ id, isHome }) => id === windowId && isHome),
  );
  const [grid, setGrid] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [menuPaneId, setMenuPaneId] = useState<number | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- replaces promoted draft tabs in persistent storage
  useLayoutEffect(() => {
    updateChatPaneLayout((current) => (current === stored ? reconciled : current), windowId);
  }, [reconciled, stored, windowId]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes the space available for the chat grid
  useLayoutEffect(() => {
    if (grid)
      return observeResize(grid, () => {
        setSize({ width: grid.clientWidth, height: grid.clientHeight });
        // A narrow grid shows one group, so tools leave or join the screen with no layout change.
        writeShownTabs();
      });
  }, [grid]);

  const root = layout.root!;
  const singleGroup = showsSingleChatPane(layout, size);
  const { groups, dividers } = chatPaneGeometry(root, size);
  const panes = groups.map(({ pane }) => pane);
  const focusedPane = focusedChatPane(layout);
  const focusedTab = focusedPane ? activeChatTab(focusedPane) : null;
  const lastChat = lastFocusedChatTab(layout);
  const lastChatRef = lastChat && paneTabThreadRef(lastChat);
  const owner = focusedPane ? chatPaneOwner(layout, focusedPane, ownerTab) : null;
  // A focused tool leaves its own chat in charge of the shortcuts, never another thread's.
  const liveKeys =
    focusedTab === null
      ? new Set(lastChat ? [chatTabKey(lastChat)] : [])
      : isChatTab(focusedTab)
        ? new Set([chatTabKey(focusedTab)])
        : ownerChatKeys(focusedTab.threadRef);
  const isLive = (pane: ChatPane) => pane.activeTabKey !== null && liveKeys.has(pane.activeTabKey);
  const tabOwners = new Map<string, { threadRef: ScopedThreadRef; hasTools: boolean }>();
  for (const tab of panes.flatMap((pane) => pane.tabs)) {
    if (tab.kind === "draft") continue;
    const key = scopedThreadKey(tab.threadRef);
    const hasTools = tab.kind === "tool" || tabOwners.get(key)?.hasTools === true;
    tabOwners.set(key, { threadRef: tab.threadRef, hasTools });
  }
  const focusOwnerTool = usePaneToolCommands(owner, focusedPane, windowId);
  const runCommand = useStableCallback((action: PaneCommand) => {
    if (background || isCommandPaletteOpen(view) || !focusedPane) return false;
    switch (action) {
      case "open":
        return openDraftToSide(router, focusedPane);
      case "closeTab":
        if (isLayerOpen(view)) return false;
        // The key that asked for a terminal's close must not answer the question.
        if (isTerminalCloseConfirmPending(view)) return true;
        if (focusedTab) closePaneTabByUser(router, focusedPane, focusedTab);
        else if (panes.length > 1) void closeChatPane(router, focusedPane);
        return true;
      case "close":
        void closeChatPane(router, focusedPane);
        return true;
      case "newTab":
        if (menuPaneId === null && isLayerOpen(view)) return false;
        setMenuPaneId(focusedPane.id);
        return true;
      case "toggleTool":
      case "toggleDiff":
      case "togglePreview":
        if (isLayerOpen(view)) return false;
        if (action === "toggleTool" && !focusOwnerTool("last")) setMenuPaneId(focusedPane.id);
        else if (action === "toggleDiff") return focusOwnerTool("diff");
        else if (action === "togglePreview") return focusOwnerTool("preview");
        return true;
      case "maximize":
        if (panes.length < 2 || (singleGroup && !layout.maximized)) return false;
        updateChatPaneLayout(
          (current) => ({ ...current, maximized: !current.maximized }),
          windowId,
        );
        return true;
      case "next":
      case "previous": {
        if (panes.length < 2) return false;
        const index = panes.indexOf(focusedPane) + (action === "next" ? 1 : -1);
        void focusPane(router, panes[(index + panes.length) % panes.length]!.id);
        requestPaneFocus(windowId);
        return true;
      }
    }
  });
  const [commandRef] = useState(() => (node: HTMLDivElement | null) => {
    if (node === null) return;
    const handle = (action: PaneCommand) => (event: KeyboardEvent) => {
      if (isInsideKeybindingCapture(event.target)) return false;
      if (event.repeat ? action !== "closeTab" : !runCommand(action)) return false;
      event.preventDefault();
      // A chat's own listener on the window would run the same key for its thread's panel.
      event.stopImmediatePropagation();
    };
    const stops = [
      registerCommands(
        {
          "chatPane.openToSide": handle("open"),
          "chatPane.focusNext": handle("next"),
          "chatPane.focusPrevious": handle("previous"),
          "chatPane.close": handle("close"),
          "chatPane.toggleMaximized": handle("maximize"),
        },
        { view, context: () => ({ vscodeLayout: true }) },
      ),
      // Capture, so the keys also leave a terminal or an editor that would take them.
      registerCommands(
        {
          "rightPanel.close": handle("closeTab"),
          // The drawer is no tab: its own terminal closes, not the chat above it.
          "terminal.close": (event) =>
            getTerminalFocusOwner(view.document) === "drawer" ? false : handle("closeTab")(event),
          "rightPanel.new": handle("newTab"),
          "rightPanel.toggle": handle("toggleTool"),
          "rightPanel.toggleMaximized": handle("maximize"),
          "diff.toggle": handle("toggleDiff"),
        },
        { view, capture: true, context: () => ({ vscodeLayout: true, rightPanelOpen: true }) },
      ),
      // In the main window the sidebar runs the tab numbers, and the app the closed views.
      ...(isMain ? [] : [registerPaneWindowCommands(view, windowId, router)]),
      // A focused desktop page forwards the same keys.
      ...(isMain
        ? [
            registerMenuAction("rightPanel.close", () => runCommand("closeTab")),
            registerMenuAction("rightPanel.new", () => runCommand("newTab")),
            registerMenuAction("rightPanel.toggle", () => runCommand("toggleTool")),
            registerMenuAction("rightPanel.toggleMaximized", () => runCommand("maximize")),
          ]
        : []),
      subscribePreviewAction((action) => {
        if (action === "toggle-panel") runCommand("togglePreview");
      }, view),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  });
  // A desktop page is drawn outside its group, so a press in it does not reach the group.
  const onPagePress = useEffectEvent((event: PointerEvent) => {
    if (background || !(event.target instanceof Element)) return;
    const page = event.target.closest<HTMLElement>("[data-preview-viewport]");
    if (!page) return;
    const pane = panes.find((entry) =>
      Array.from(
        document.querySelectorAll<HTMLElement>(
          `[data-chat-pane="${entry.id}"] [data-browser-surface-slot]`,
        ),
      ).some((slot) => slot.dataset.browserSurfaceSlot === page.dataset.previewViewport),
    );
    const tab = pane && activeChatTab(pane);
    if (!pane || pane === focusedPane || tab?.kind !== "tool") return;
    const surface = readToolSurface(tab);
    // An agent's clicks in the page look the same, and must not move the user's focus.
    if (
      surface?.kind === "preview" &&
      surface.resourceId !== null &&
      readThreadPreviewState(tab.threadRef).desktopByTabId[surface.resourceId]?.controller ===
        "agent"
    )
      return;
    void focusPane(router, pane.id);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hears the presses a desktop page replays in its own layer
  useEffect(() => {
    if (!isMain) return;
    document.addEventListener("pointerdown", onPagePress);
    return () => document.removeEventListener("pointerdown", onPagePress);
  }, [isMain]);
  const previousPanes = chatPanes(stored.root);
  return (
    <>
      <div
        data-chat-pane-workspace=""
        className={cn(
          "flex min-h-0 min-w-0 flex-1 overflow-hidden bg-(--app-chrome-background) p-1.5",
          besideList ? "ps-0" : "pt-0",
        )}
      >
        <div ref={setGrid} data-chat-pane-grid="" className="relative min-h-0 min-w-0 flex-1">
          {groups.map(({ pane, rect }) => {
            const focused = pane.id === focusedPane?.id;
            const live = isLive(pane);
            const previous = previousPanes.find((candidate) => candidate.id === pane.id);
            const previousTab = previous && activeChatTab(previous);
            const active = activeChatTab(pane);
            const tab = isChatTab(active) ? active : null;
            const promotedDraftId =
              tab?.kind === "server" &&
              previousTab?.kind === "draft" &&
              chatTabKey(resolvePromotedChatTarget(previousTab, readPromotion)) === chatTabKey(tab)
                ? previousTab.draftId
                : null;
            return (
              <PaneGroup
                key={pane.id}
                pane={pane}
                panes={panes}
                owner={chatPaneOwner(layout, pane, ownerTab)}
                lastChatThreadKey={lastChatRef && scopedThreadKey(lastChatRef)}
                maximized={layout.maximized}
                focused={focused}
                live={live}
                singleGroup={singleGroup}
                background={background}
                canSplit={{
                  right: canAddChatPane(layout, pane.id, "right", size),
                  down: canAddChatPane(layout, pane.id, "down", size),
                }}
                target={
                  live &&
                  route?.target.kind === "draft" &&
                  tab &&
                  chatTabKey(tab) === chatTabKey(route.routeTarget)
                    ? route.target
                    : tab
                }
                promotedDraftId={promotedDraftId}
                menuOpen={menuPaneId === pane.id}
                onMenuOpenChange={(open) => setMenuPaneId(open ? pane.id : null)}
                style={singleGroup ? { inset: 0 } : paneRectStyle(rect)}
                titleBarStyle={
                  singleGroup
                    ? focused
                      ? titleBarStripStyle({ x: 0, width: size.width }, size.width)
                      : null
                    : rect.y === 0
                      ? titleBarStripStyle(rect, size.width)
                      : null
                }
              />
            );
          })}
          {singleGroup
            ? null
            : dividers.map((divider) => (
                <PaneSplitter
                  key={`${divider.path}:${divider.index}`}
                  divider={divider}
                  layout={layout}
                  size={size}
                />
              ))}
        </div>
      </div>
      {[...tabOwners].map(([key, { threadRef, hasTools }]) => (
        <TabOwnerWatch key={key} threadRef={threadRef} hasTools={hasTools} windowId={windowId} />
      ))}
      {!background && owner && !panes.some(isLive) ? (
        <HiddenChatDrawerButton owner={owner} windowId={windowId} />
      ) : null}
      <div ref={commandRef} hidden />
    </>
  );
}

const readPromotion = (draftId: DraftId) =>
  useComposerDraftStore.getState().getPromotedDraftRedirect(draftId);

type PaneCommand =
  | "open"
  | "next"
  | "previous"
  | "close"
  | "closeTab"
  | "newTab"
  | "maximize"
  | "toggleTool"
  | "toggleDiff"
  | "togglePreview";

const isLayerOpen = (view: Window) =>
  isRightPanelShortcutBlockedByContextMenu("rightPanel.close") ||
  view.document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) !== null;

function registerPaneWindowCommands(view: Window, windowId: number, router: AnyRouter) {
  const commands: CommandHandlers = {
    "view.reopenClosed": (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) dispatchMenuAction("view.reopenClosed");
    },
  };
  for (const [index, command] of THREAD_JUMP_KEYBINDING_COMMANDS.entries()) {
    commands[command] = (event) => {
      event.preventDefault();
      event.stopPropagation();
      jumpToChatTab(router, index, windowId);
    };
  }
  return registerCommands(commands, { view, context: () => ({ vscodeLayout: true }) });
}

/**
 * Opens or focuses a tool of `owner`'s thread from the keyboard, or goes back from the one that
 * already has the focus. False when there is nothing to show.
 */
function usePaneToolCommands(
  owner: ScopedThreadRef | null,
  pane: ChatPane | undefined,
  windowId: number,
) {
  const router = useRouter();
  const openPreview = useAtomCommand(previewEnvironment.open, "browser open");
  return (kind: "last" | "diff" | "preview"): boolean => {
    if (!owner || !pane) return false;
    const store = useRightPanelStore.getState();
    const { surfaces, activeSurfaceId } = selectThreadRightPanelState(store.byThreadKey, owner);
    const active = activeChatTab(pane);
    const focused =
      active?.kind === "tool" ? surfaces.find((surface) => surface.id === active.surfaceId) : null;
    if (kind === "last") {
      if (focused) return showThreadChat(router, owner, windowId);
      const tools = surfaces.filter((surface) => surface.kind !== "thread");
      const last = tools.find((surface) => surface.id === activeSurfaceId) ?? tools[0];
      if (!last) return false;
      store.activateSurface(owner, last.id);
      return true;
    }
    if (kind === "diff") {
      if (focused?.kind === "diff") closePaneTabByUser(router, pane, active!);
      else if (canShowDiff(owner)) store.open(owner, "diff");
      else return false;
      return true;
    }
    if (focused?.kind === "preview") {
      // The page stays open: it floats if the user wants that, and the shortcut brings it back.
      const source = panelSurfaceMiniPlayerSource(focused);
      if (source) {
        floatPanelSurfaceOnClose(owner, source, {
          autoShowFloatingPreview: getClientSettings().browserAutoShowFloatingPreview,
          previewState: readThreadPreviewState(owner),
          deviceState: null,
        });
      }
      store.close(owner);
      return true;
    }
    if (!readEnvironmentScope(owner.environmentId, AuthPreviewOperateScope)) return false;
    const last = surfaces.find((surface) => surface.id === activeSurfaceId);
    const tabId = panelBrowserTabId(
      readThreadPreviewState(owner),
      last?.kind === "preview" ? last.resourceId : null,
    );
    if (tabId) store.openBrowser(owner, tabId);
    else void addBrowserSurface({ threadRef: owner, openPreview });
    return true;
  };
}

/** Whether a thread has changes to show: a repository, or a diff it has open already. */
function canShowDiff(threadRef: ScopedThreadRef) {
  const shell = readThreadShell(threadRef);
  const draft = useComposerDraftStore.getState().getDraftSessionByRef(threadRef);
  const projectId = shell?.projectId ?? draft?.projectId;
  const project =
    projectId === undefined
      ? null
      : readProject(scopeProjectRef(threadRef.environmentId, projectId));
  if (!project) return false;
  const cwd = (shell ?? draft)?.worktreePath ?? project.workspaceRoot;
  return (
    recallCheckoutIsRepo(threadRef.environmentId, cwd) !== false ||
    (project.trackedFolders?.length ?? 0) > 0 ||
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef).surfaces.some(
      (surface) => surface.kind === "diff",
    )
  );
}
