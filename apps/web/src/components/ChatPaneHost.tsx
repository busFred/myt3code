import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeProjectRef } from "@t3tools/client-runtime/environment";
import { threadKey } from "@t3tools/client-runtime/state/entities";
import { AuthPreviewOperateScope, type ScopedThreadRef } from "@t3tools/contracts";
import { useRouter, useRouterState } from "@tanstack/react-router";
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
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import {
  chatPaneOwner,
  chatPaneProject,
  closeChatPane,
  closeChatTab,
  closeMissingToolTabs,
  closePaneTabByUser,
  focusPane,
  followPaneFocus,
  doubleClickPaneTab,
  openChatPaneTarget,
  openDraftToSide,
  ownerChatKeys,
  paneTabThreadRef,
  readToolSurface,
  registerToolTabCloser,
  requestPaneFocus,
  showPaneTab,
  showThreadChat,
  splitEmptyPane,
} from "../chatPaneActions";
import {
  activeChatTab,
  canAddChatPane,
  chatPaneGeometry,
  chatPanes,
  chatTabKey,
  focusChatPane,
  focusedChatPane,
  isChatTab,
  lastFocusedChatTab,
  openChatTab,
  openPaneTab,
  reconcilePromotedChatPanes,
  resizeChatPanes,
  resolvePromotedChatTarget,
  showsSingleChatPane,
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
import { useResizeDrag } from "../hooks/useResizeDrag";
import { useRightPanelSurfaceClose } from "../hooks/useRightPanelSurfaceClose";
import { getClientSettings } from "../hooks/useSettings";
import { useStableCallback } from "../hooks/useStableCallback";
import { observeResize } from "../lib/observeResize";
import { cn } from "../lib/utils";
import { openContextMenuFromKeyboard } from "../contextMenuSource";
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
  isInsideKeybindingCapture,
  registerCommands,
  registerMenuAction,
} from "../shortcuts/dispatcher";
import { readProject, readThreadShell, useQuietThreadShell } from "../state/entities";
import { previewEnvironment } from "../state/preview";
import { primaryServerKeybindingsAtom } from "../state/server";
import { readEnvironmentScope } from "../state/session";
import { useEnvironmentShellStatus } from "../state/shell";
import { environmentThreadShells, useEnvironmentThread } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { useThreadPopout } from "../threadPopoutStore";
import {
  isThreadRouteSnapshotAuthoritative,
  resolveThreadRouteRenderState,
  type ThreadRouteTarget,
} from "../threadRoutes";
import { adoptSavedPanels, writeShownTabs } from "../toolTabBridge";
import { recallCheckoutIsRepo } from "./ChatView.logic";
import { ChatPaneSlots, ChatPaneTitleBarSlot, EMPTY_CHAT_PANE_ATOM } from "./ChatPaneTitleBar";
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
import { PoppedOutThreadState } from "./ThreadPopoutHost";
import { ToolLauncherBody, ToolLauncherMenu } from "./toolTab/ToolLauncher";
import {
  ToolTabIcon,
  useTerminalTabLabels,
  useToolSurface,
  useToolTabTitle,
} from "./toolTab/toolTabLabel";
import { ToolTabView, useToolThread } from "./toolTab/ToolTabView";
import { useUnsavedFileSurfaces } from "./toolTab/threadSurfaceState";
import { isRightPanelShortcutBlockedByContextMenu } from "../shortcuts/rightPanelShortcuts";
import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "./chat/composerFocusRedirect";
import { ThreadRouteView } from "./ThreadRouteView";
import { startChatPaneTabDrag } from "./chat/threadContextDrag";
import { useChatTabMenuEntries, usePaneTabMenu, useToolTabMenuEntries } from "./usePaneTabMenu";
import { Button } from "./ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "./ui/menu";
import { Popover, PopoverPopup } from "./ui/popover";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { SidebarInset } from "./ui/sidebar";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";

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
  return observeResize(strip, () => {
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
  const lineage = useAtomValue(
    ref ? environmentThreadShells.quietThreadShellAtom(ref) : EMPTY_CHAT_PANE_ATOM,
    (shell) => shell?.lineage,
  );
  const Icon = lineage?.sideChat
    ? MessageSquareIcon
    : lineage?.relationshipToParent === "subagent"
      ? BotIcon
      : MessagesSquareIcon;
  return <Icon aria-hidden className="size-3.5 shrink-0" />;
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
    if (tab) void showPaneTab(router, tab);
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
      if (isCommandPaletteOpen()) return false;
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
    window.addEventListener("keyup", release, true);
    window.addEventListener("blur", cancel);
    return () => {
      unregister();
      window.removeEventListener("keyup", release, true);
      window.removeEventListener("blur", cancel);
      cancel();
    };
  }, [enabled, finish, pane]);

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
              className="max-h-72 overflow-y-auto p-1"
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

function ChatPaneTab({ pane, tab }: { pane: ChatPane; tab: ThreadRouteTarget }) {
  const gt = useGT();
  const router = useRouter();
  const title = usePaneTabTitle(tab);
  const ref = tab.kind === "server" ? tab.threadRef : null;
  const status = useAtomValue(
    ref ? environmentThreadShells.threadShellAtom(ref) : EMPTY_CHAT_PANE_ATOM,
    (shell) => (shell ? resolveThreadListRowStatus(shell) : "ready"),
  );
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
    ready: gt`Ready`,
  }[status];
  return (
    <PaneTabFrame
      pane={pane}
      tab={tab}
      title={title}
      onClose={() => void closeChatTab(router, pane, tab)}
      menuEntries={useChatTabMenuEntries(pane, tab)}
    >
      <SharedTooltipTrigger
        render={<span className="relative inline-flex shrink-0" />}
        label={label}
        side="bottom"
        disabled={status === "ready"}
      >
        <PaneTabIcon tab={tab} />
        {status !== "ready" ? (
          <span
            role="img"
            aria-label={label}
            className={cn(
              "absolute -end-0.5 -bottom-0.5 size-1.5 rounded-full bg-muted-foreground ring-1 ring-background",
              (status === "working" || status === "preparing") && "bg-info-foreground",
              (status === "approval" || status === "input" || status === "request") &&
                "bg-warning-foreground",
              status === "failed" && "bg-destructive",
            )}
          />
        ) : null}
      </SharedTooltipTrigger>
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
  return (
    <div
      ref={selected ? scrollTabIntoView : undefined}
      data-chat-pane-tab=""
      onMouseDown={(event) => preventMiddleButtonDefault(event.nativeEvent)}
      onMouseUp={(event) => preventMiddleButtonDefault(event.nativeEvent)}
      onAuxClick={(event) => {
        if (event.button === 1) onClose();
      }}
      onContextMenu={(event) => {
        if (nameInput === null) void openMenu(event, menuEntries());
      }}
      className={cn(
        "relative before:pointer-events-none before:absolute before:inset-y-0 before:z-10 before:w-0.5 before:bg-primary data-[chat-pane-insert=before]:before:start-0 data-[chat-pane-insert=after]:before:end-0 [&:not([data-chat-pane-insert])]:before:hidden",
        "group/chat-tab flex min-w-0 max-w-56 shrink-0 items-center rounded-t-md pe-1 text-muted-foreground hover:bg-(--surface-raised)",
        selected && "bg-(--surface-raised) text-foreground",
      )}
    >
      {nameInput ?? (
        <button
          type="button"
          role="tab"
          aria-selected={selected}
          tabIndex={selected ? 0 : -1}
          onClick={() => void showPaneTab(router, tab)}
          onDoubleClick={() => doubleClickPaneTab(pane, tab)}
          onKeyDown={openContextMenuFromKeyboard}
          onPointerDown={(event) => startChatPaneTabDrag(event.nativeEvent, tab, title)}
          className="flex h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-t-md px-2 text-sm focus-visible:outline-2 focus-visible:outline-ring"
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

/** Closes a thread's tools once it is archived, deleted or hidden, as its chat's tab closes itself. */
function ToolOwnerWatch({ threadRef }: { threadRef: ScopedThreadRef }) {
  const router = useRouter();
  const shell = useQuietThreadShell(threadRef);
  const status = useEnvironmentShellStatus(threadRef.environmentId);
  const hasDraft = useComposerDraftStore((store) => store.getDraftSessionByRef(threadRef) !== null);
  const unlisted = shell === null && !hasDraft;
  const detail = useEnvironmentThread(
    unlisted ? threadRef.environmentId : null,
    unlisted ? threadRef.threadId : null,
  );
  const hidden = useAtomValue(environmentThreadShells.hiddenThreadKeysAtom).has(
    threadKey(threadRef),
  );
  const gone =
    hidden ||
    resolveThreadRouteRenderState({
      bootstrapComplete: isThreadRouteSnapshotAuthoritative(status),
      serverThreadExists: shell !== null,
      serverThreadDeleted: shell?.deletedAt != null,
      unlistedThreadDetail: detail,
      draftThreadExists: hasDraft,
    }) === "missing";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops the tabs of a thread the server no longer has
  useEffect(() => {
    if (gone) closeMissingToolTabs(router, threadRef);
  }, [gone, router, threadRef]);
  return null;
}

function OtherPaneItem({ pane, tab }: { pane: ChatPane; tab: PaneTab | null }) {
  const gt = useGT();
  const router = useRouter();
  return (
    <MenuItem
      onClick={() => {
        void focusPane(router, pane.id);
        requestPaneFocus();
      }}
    >
      {tab ? <RecentTabAnnouncement tab={tab} /> : gt`Empty group`}
    </MenuItem>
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
  // The thread's own window draws its tools, and a page or terminal draws once.
  const poppedOut = useThreadPopout(tab.threadRef) !== undefined;
  return (
    <ToolArea label={gt`Workspace panel: ${{ title }}`} focusKey={`panel:${chatTabKey(tab)}`}>
      {poppedOut ? (
        <PoppedOutThreadState threadRef={tab.threadRef} />
      ) : (
        <ToolTabView
          key={scopedThreadKey(tab.threadRef)}
          threadRef={tab.threadRef}
          surfaceId={tab.surfaceId}
          visible={visible}
          focused={focused}
        />
      )}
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
  const actions = (
    <Menu>
      <MenuTrigger
        render={<Button variant="ghost" size="icon-xs" aria-label={gt`Chat pane actions`} />}
      >
        <EllipsisIcon />
      </MenuTrigger>
      <MenuPopup align="end">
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
              updateChatPaneLayout((current) => ({
                ...current,
                maximized: !focused || !current.maximized,
              }));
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
      <div
        data-chat-pane-tab-bar=""
        className="flex h-[2.1875rem] min-w-0 shrink-0 items-center gap-0.5 border-b border-border px-1.5"
        onPointerDown={(event) => {
          if (event.target === event.currentTarget) focus();
        }}
      >
        <div
          role="tablist"
          aria-label={gt`Open tabs`}
          data-chat-pane-tabs=""
          className="flex min-w-0 gap-0.5 self-end overflow-x-auto [scrollbar-width:none]"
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
            void showPaneTab(router, tab, false);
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
        <Menu open={menuOpen} onOpenChange={onMenuOpenChange}>
          <SharedTooltipTrigger
            render={
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    className="shrink-0"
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
        <div className="ms-auto shrink-0">{actions}</div>
      </div>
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
function HiddenChatDrawerButton({ owner }: { owner: ScopedThreadRef }) {
  const gt = useGT();
  const router = useRouter();
  const slot = use(ChatPaneTitleBarSlot);
  const openDrawer = useStableCallback(() => {
    useTerminalUiStateStore.getState().setTerminalOpen(owner, true);
    void showThreadChat(router, owner);
    focusActiveDrawerTerminal(owner);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the drawer shortcut while no mounted chat does
  useEffect(
    () =>
      registerCommands({
        "terminal.toggle": (event) => {
          event.preventDefault();
          if (!event.repeat) openDrawer();
        },
      }),
    [openDrawer],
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
  const resize = (pixels: number) =>
    updateChatPaneLayout((layout) => resizeChatPanes(layout, split, sizesFor(pixels)));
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
    return {
      width: current,
      edge: horizontal ? "right" : "bottom",
      bounds: { min, max },
      resize: (pixels) => {
        const root = resizeChatPanes(layout, split, sizesFor(pixels)).root!;
        const { groups, dividers } = chatPaneGeometry(root, size);
        for (const { pane, rect } of groups) setPaneDragRect(elements.get(String(pane.id)), rect);
        for (const { path, index, rect } of dividers) {
          setPaneDragRect(elements.get(`${path}:${index}`), rect);
        }
        return pixels;
      },
      cleanup: () => {
        for (const element of elements.values()) setPaneDragRect(element);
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
        updateChatPaneLayout((current) =>
          resizeChatPanes(
            current,
            split,
            split.children.map(() => 1 / split.children.length),
          ),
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

// The layout saved by the last run shows as it was; later mounts follow the URL they come from.
let restoresSavedLayout = true;

function takesSavedLayout() {
  const takes = restoresSavedLayout;
  restoresSavedLayout = false;
  return takes;
}

interface SyncedRoute {
  readonly key: string;
  readonly target: ThreadRouteTarget;
}

export function ChatPaneHost({
  target,
  background,
}: {
  target: ThreadRouteTarget;
  background: boolean;
}) {
  const router = useRouter();
  const [grid, setGrid] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [menuPaneId, setMenuPaneId] = useState<number | null>(null);
  const stored = useChatPaneStore((state) => state.layout);
  const redirects = useComposerDraftStore((state) => state.promotedDraftRedirects);
  const resolvePromotion = (draftId: DraftId) =>
    Object.hasOwn(redirects, draftId) ? (redirects[draftId] ?? null) : null;
  const routeTarget = resolvePromotedChatTarget(target, resolvePromotion);
  const routeKey = chatTabKey(routeTarget);
  const reconciled = reconcilePromotedChatPanes(stored, resolvePromotion);
  const layout = reconciled.root ? reconciled : openChatTab(reconciled, routeTarget, "route");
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
      const tabs = chatPanes(before.root).flatMap((entry) => entry.tabs);
      const tool = tabs.find((tab) => tab.kind === "tool" && chatTabKey(tab) === focus);
      const empty = chatPanes(before.root).find(
        (entry) => entry.tabs.length === 0 && focus === `group:${entry.id}`,
      );
      updateChatPaneLayout(() =>
        empty
          ? focusChatPane(before, empty.id)
          : tool
            ? openPaneTab(before, tool, { paneId: null, mode: "route" })
            : openChatPaneTarget(before, routeTarget, "route"),
      );
      if (useChatPaneStore.getState().layout.focusedPaneId !== before.focusedPaneId)
        requestPaneFocus();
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- replaces promoted draft tabs in persistent storage
  useLayoutEffect(() => {
    updateChatPaneLayout((current) => (current === stored ? reconciled : current));
  }, [reconciled, stored]);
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
  const owner = focusedPane ? chatPaneOwner(layout, focusedPane, routeTarget) : null;
  // A focused tool leaves its own chat in charge of the shortcuts, never another thread's.
  const liveKeys =
    focusedTab === null
      ? new Set(lastChat ? [chatTabKey(lastChat)] : [])
      : isChatTab(focusedTab)
        ? new Set([chatTabKey(focusedTab)])
        : ownerChatKeys(focusedTab.threadRef);
  const isLive = (pane: ChatPane) => pane.activeTabKey !== null && liveKeys.has(pane.activeTabKey);
  const toolOwners = new Map(
    panes.flatMap((pane) =>
      pane.tabs.flatMap((tab) =>
        tab.kind === "tool" ? [[scopedThreadKey(tab.threadRef), tab.threadRef] as const] : [],
      ),
    ),
  );
  const focusOwnerTool = usePaneToolCommands(owner, focusedPane);
  const runCommand = useStableCallback((action: PaneCommand) => {
    if (background || isCommandPaletteOpen() || !focusedPane) return false;
    switch (action) {
      case "open":
        return openDraftToSide(router, focusedPane);
      case "closeTab":
        if (isLayerOpen()) return false;
        // The key that asked for a terminal's close must not answer the question.
        if (isTerminalCloseConfirmPending(window)) return true;
        if (focusedTab) closePaneTabByUser(router, focusedPane, focusedTab);
        else if (panes.length > 1) void closeChatPane(router, focusedPane);
        return true;
      case "close":
        void closeChatPane(router, focusedPane);
        return true;
      case "newTab":
        if (menuPaneId === null && isLayerOpen()) return false;
        setMenuPaneId(focusedPane.id);
        return true;
      case "toggleTool":
      case "toggleDiff":
      case "togglePreview":
        if (isLayerOpen()) return false;
        if (action === "toggleTool" && !focusOwnerTool("last")) setMenuPaneId(focusedPane.id);
        else if (action === "toggleDiff") return focusOwnerTool("diff");
        else if (action === "togglePreview") return focusOwnerTool("preview");
        return true;
      case "maximize":
        if (panes.length < 2 || (singleGroup && !layout.maximized)) return false;
        updateChatPaneLayout((current) => ({ ...current, maximized: !current.maximized }));
        return true;
      case "next":
      case "previous": {
        if (panes.length < 2) return false;
        const index = panes.indexOf(focusedPane) + (action === "next" ? 1 : -1);
        void focusPane(router, panes[(index + panes.length) % panes.length]!.id);
        requestPaneFocus();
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
        { context: () => ({ vscodeLayout: true }) },
      ),
      // Capture, so the keys also leave a terminal or an editor that would take them.
      registerCommands(
        {
          "rightPanel.close": handle("closeTab"),
          // The drawer is no tab: its own terminal closes, not the chat above it.
          "terminal.close": (event) =>
            getTerminalFocusOwner() === "drawer" ? false : handle("closeTab")(event),
          "rightPanel.new": handle("newTab"),
          "rightPanel.toggle": handle("toggleTool"),
          "rightPanel.toggleMaximized": handle("maximize"),
          "diff.toggle": handle("toggleDiff"),
        },
        { capture: true, context: () => ({ vscodeLayout: true, rightPanelOpen: true }) },
      ),
      // A focused desktop page forwards the same keys.
      registerMenuAction("rightPanel.close", () => runCommand("closeTab")),
      registerMenuAction("rightPanel.new", () => runCommand("newTab")),
      registerMenuAction("rightPanel.toggle", () => runCommand("toggleTool")),
      registerMenuAction("rightPanel.toggleMaximized", () => runCommand("maximize")),
      subscribePreviewAction((action) => {
        if (action === "toggle-panel") runCommand("togglePreview");
      }),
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
    document.addEventListener("pointerdown", onPagePress);
    return () => document.removeEventListener("pointerdown", onPagePress);
  }, []);
  const previousPanes = chatPanes(stored.root);
  return (
    <SidebarInset className="min-h-0 overflow-hidden overscroll-y-none" inert={background}>
      <div
        data-chat-pane-workspace=""
        className="flex min-h-0 min-w-0 flex-1 overflow-hidden bg-(--app-chrome-background) p-1.5 ps-0"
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
              chatTabKey(resolvePromotedChatTarget(previousTab, resolvePromotion)) ===
                chatTabKey(tab)
                ? previousTab.draftId
                : null;
            return (
              <PaneGroup
                key={pane.id}
                pane={pane}
                panes={panes}
                owner={chatPaneOwner(layout, pane, routeTarget)}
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
                  live && target.kind === "draft" && tab && chatTabKey(tab) === routeKey
                    ? target
                    : tab
                }
                promotedDraftId={promotedDraftId}
                menuOpen={menuPaneId === pane.id}
                onMenuOpenChange={(open) => setMenuPaneId(open ? pane.id : null)}
                style={singleGroup ? { inset: 0 } : paneRectStyle(rect)}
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
      {[...toolOwners].map(([key, threadRef]) => (
        <ToolOwnerWatch key={key} threadRef={threadRef} />
      ))}
      {!background && owner && !panes.some(isLive) ? (
        <HiddenChatDrawerButton owner={owner} />
      ) : null}
      <div ref={commandRef} hidden />
    </SidebarInset>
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

const isLayerOpen = () =>
  isRightPanelShortcutBlockedByContextMenu("rightPanel.close") ||
  document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR) !== null;

/**
 * Opens or focuses a tool of `owner`'s thread from the keyboard, or goes back from the one that
 * already has the focus. False when there is nothing to show.
 */
function usePaneToolCommands(owner: ScopedThreadRef | null, pane: ChatPane | undefined) {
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
      if (focused) return showThreadChat(router, owner);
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
