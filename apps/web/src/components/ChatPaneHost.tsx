import { useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { BotIcon, EllipsisIcon, MessageSquareIcon, MessagesSquareIcon, XIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

import {
  canAddChatPane,
  chatPaneProject,
  chatPaneRoute,
  closeChatPane,
  closeChatTab,
  openDraftToSide,
  resolveChatPaneSession,
} from "../chatPaneActions";
import {
  activeChatTab,
  chatTabKey,
  findChatPane,
  focusedChatPane,
  reconcilePromotedChatPanes,
  resizeChatPanes,
  resolvePromotedChatTarget,
  syncChatPaneRoute,
  type ChatPane,
  type ChatPaneLayout,
} from "../chatPaneLayout.logic";
import { updateChatPaneLayout, useChatPaneStore } from "../chatPaneStore";
import {
  ComposerHandleContext,
  useComposerHandleContext,
  type ComposerHandleRef,
} from "../composerHandleContext";
import { useComposerDraftStore, type DraftId } from "../composerDraftStore";
import { isCommandPaletteOpen } from "../commandPaletteBus";
import { useRightPanelSheetLayout } from "../hooks/useRightPanelSheetLayout";
import { useResizeDrag } from "../hooks/useResizeDrag";
import { useDiscardUnusedSideChat } from "../hooks/useRightPanelSurfaceClose";
import { useStableCallback } from "../hooks/useStableCallback";
import { observeResize } from "../lib/observeResize";
import { cn } from "../lib/utils";
import { preserveFocusOnPanePointer } from "../lib/terminalFocus";
import { registerCommands } from "../shortcuts/dispatcher";
import { useQuietThreadShell } from "../state/entities";
import { environmentThreadShells } from "../state/threads";
import type { ThreadRouteTarget } from "../threadRoutes";
import { ChatPaneSlots, EMPTY_CHAT_PANE_ATOM } from "./ChatPaneTitleBar";
import { ThreadRouteView } from "./ThreadRouteView";
import { RightPanelResizeHandle } from "./preview/RightPanelResizeHandle";
import { Button } from "./ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "./ui/menu";
import { SidebarInset } from "./ui/sidebar";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";

function usePaneTabTitle(target: ThreadRouteTarget) {
  const gt = useGT();
  const ref = target.kind === "server" ? target.threadRef : null;
  const title = useAtomValue(
    ref ? environmentThreadShells.quietThreadShellAtom(ref) : EMPTY_CHAT_PANE_ATOM,
    (shell) => shell?.title,
  );
  return title ?? (target.kind === "draft" ? gt`New thread` : gt`Thread`);
}

function ChatPaneTab({ pane, tab }: { pane: ChatPane; tab: ThreadRouteTarget }) {
  const gt = useGT();
  const router = useRouter();
  const discardSideChat = useDiscardUnusedSideChat();
  const title = usePaneTabTitle(tab);
  const key = chatTabKey(tab);
  const selected = pane.activeTabKey === key;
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
    request: gt`Needs attention`,
    preparing: gt`Setting up`,
    working: gt({ context: "thread status" })`Working`,
    waiting: gt({ context: "thread status" })`Waiting`,
    failed: gt`Failed`,
    limited: gt`Rate limited`,
    ready: gt`Ready`,
  }[status];
  return (
    <div
      className={cn(
        "group/chat-tab flex min-w-0 max-w-56 shrink-0 items-center rounded-t-md pe-1 text-muted-foreground hover:bg-(--surface-raised)",
        selected && "bg-(--surface-raised) text-foreground",
      )}
    >
      <button
        type="button"
        role="tab"
        aria-selected={selected}
        tabIndex={selected ? 0 : -1}
        onClick={() => void router.navigate(chatPaneRoute(tab))}
        className="flex h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-t-md px-2 text-sm focus-visible:outline-2 focus-visible:outline-ring"
      >
        <Icon aria-hidden className="size-3.5 shrink-0" />
        {status !== "ready" ? (
          <span
            role="img"
            aria-label={label}
            className={cn(
              "size-2 shrink-0 rounded-full bg-muted-foreground",
              (status === "working" || status === "preparing") && "bg-info-foreground",
              (status === "approval" || status === "input" || status === "request") &&
                "bg-warning-foreground",
              status === "failed" && "bg-destructive",
            )}
          />
        ) : null}
        <span className="truncate">{title}</span>
      </button>
      {key !== chatTabKey(pane.session) ? (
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
            onClick={() => void closeChatTab(router, pane, tab, discardSideChat)}
          >
            <XIcon />
          </Button>
        </span>
      ) : null}
    </div>
  );
}

function OtherPaneItem({ pane }: { pane: ChatPane }) {
  const router = useRouter();
  const target = activeChatTab(pane);
  const title = usePaneTabTitle(target);
  return <MenuItem onClick={() => void router.navigate(chatPaneRoute(target))}>{title}</MenuItem>;
}

function PaneColumn({
  pane,
  layout,
  focused,
  singleColumn,
  background,
  rightPanel,
  row,
  canSplit,
  target,
  promotedDraftId,
  splitter,
}: {
  pane: ChatPane;
  layout: ChatPaneLayout;
  focused: boolean;
  singleColumn: boolean;
  background: boolean;
  rightPanel: HTMLDivElement | null;
  row: HTMLDivElement | null;
  canSplit: boolean;
  target: ThreadRouteTarget;
  promotedDraftId: DraftId | null;
  splitter: React.ReactNode;
}) {
  const gt = useGT();
  const router = useRouter();
  const [newTab, setNewTab] = useState<HTMLDivElement | null>(null);
  const paletteComposer = useComposerHandleContext();
  const localComposer = useRef<ComposerHandleRef["current"]>(null);
  const focus = (pointerTarget?: HTMLElement) => {
    if (focused || background) return;
    const destination = chatPaneRoute(target);
    if (router.history.location.href !== router.buildLocation(destination).publicHref) {
      if (pointerTarget) preserveFocusOnPanePointer(pointerTarget);
      void router.navigate(destination);
    }
  };
  const actions = (
    <Menu>
      <MenuTrigger
        render={<Button variant="ghost" size="icon-xs" aria-label={gt`Chat pane actions`} />}
      >
        <EllipsisIcon />
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuItem
          disabled={!canSplit || chatPaneProject(pane.session) === null}
          onClick={() => openDraftToSide(router, pane.session)}
        >
          {gt`Open to the side`}
        </MenuItem>
        {layout.panes.length > 1 ? (
          <>
            <MenuItem
              disabled={singleColumn && !layout.maximized}
              onClick={() => {
                if (!focused)
                  void router.navigate(chatPaneRoute(target)).then(() => {
                    updateChatPaneLayout((current) =>
                      current.focusedPaneId === pane.id ? { ...current, maximized: true } : current,
                    );
                  });
                else
                  updateChatPaneLayout((current) => ({
                    ...current,
                    maximized: !current.maximized,
                  }));
              }}
            >
              {layout.maximized ? gt`Restore chat panes` : gt`Maximize chat pane`}
            </MenuItem>
            <MenuItem
              onClick={() => void closeChatPane(router, pane)}
            >{gt`Close chat pane`}</MenuItem>
          </>
        ) : null}
        {singleColumn
          ? layout.panes
              .filter((other) => other.id !== pane.id)
              .map((other) => <OtherPaneItem key={other.id} pane={other} />)
          : null}
      </MenuPopup>
    </Menu>
  );
  return (
    <section
      data-chat-pane={pane.id}
      data-chat-pane-focused={focused}
      hidden={singleColumn && !focused}
      className={cn(
        "relative min-h-0 min-w-0 rounded-lg border border-border bg-background data-[chat-pane-focused=true]:border-t-primary",
        singleColumn && !focused ? "hidden" : "flex flex-col",
      )}
    >
      <div className="flex h-[2.1875rem] min-w-0 shrink-0 items-center gap-0.5 border-b border-border px-1.5">
        <div
          role="tablist"
          aria-label={gt`Session chats`}
          className="flex min-w-0 flex-1 gap-0.5 self-end overflow-x-auto [scrollbar-width:none]"
          onKeyDown={(event) => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            if (
              !(event.target instanceof HTMLElement) ||
              event.target.getAttribute("role") !== "tab"
            )
              return;
            const direction = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
            const index = pane.tabs.findIndex((tab) => chatTabKey(tab) === pane.activeTabKey);
            const next =
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? pane.tabs.length - 1
                  : direction
                    ? (index + direction + pane.tabs.length) % pane.tabs.length
                    : -1;
            const tab = pane.tabs[next];
            if (tab === undefined) return;
            event.preventDefault();
            event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
            void router.navigate(chatPaneRoute(tab));
          }}
        >
          {pane.tabs.map((tab) => (
            <ChatPaneTab key={chatTabKey(tab)} pane={pane} tab={tab} />
          ))}
        </div>
        <div ref={setNewTab} className="flex shrink-0 items-center" />
        <div className="shrink-0">{actions}</div>
      </div>
      <div
        className="flex min-h-0 flex-1 overflow-hidden rounded-b-lg"
        onPointerDownCapture={(event) => focus(event.currentTarget)}
        onFocusCapture={() => focus()}
      >
        <ComposerHandleContext value={focused ? (paletteComposer ?? localComposer) : localComposer}>
          <ChatPaneSlots
            value={{ rightPanel, row, newTab, columns: singleColumn ? 1 : layout.panes.length }}
          >
            <ThreadRouteView
              target={target}
              background={background}
              unfocused={!focused}
              pane
              {...(promotedDraftId === null ? {} : { promotedDraftId })}
            />
          </ChatPaneSlots>
        </ComposerHandleContext>
      </div>
      {splitter}
    </section>
  );
}

function PaneSplitter({
  index,
  sizes,
  grid,
}: {
  index: number;
  sizes: number[];
  grid: HTMLDivElement | null;
}) {
  const gt = useGT();
  const current = sizes[index]!;
  const total = current + sizes[index + 1]!;
  const resize = (left: number) =>
    updateChatPaneLayout((layout) => {
      if (layout.sizes !== sizes) return layout;
      const resized = resizeChatPanes(sizes, index, left);
      return resized === sizes ? layout : { ...layout, sizes: resized };
    });
  const {
    cancel: _cancel,
    refresh: _refresh,
    ...handlers
  } = useResizeDrag<HTMLElement>(() => {
    if (!grid) return null;
    const width =
      grid.clientWidth - Number.parseFloat(getComputedStyle(grid).columnGap) * (sizes.length - 1);
    if (width <= 0) return null;
    const minimum = Math.min(0.1, total / 2);
    return {
      width: current * width,
      edge: "right",
      bounds: { min: minimum * width, max: (total - minimum) * width },
      resize: (pixels) => {
        grid.style.setProperty(
          "--chat-pane-columns-drag",
          paneColumns(resizeChatPanes(sizes, index, pixels / width)),
        );
        return pixels;
      },
      cleanup: () => {
        grid.style.removeProperty("--chat-pane-columns-drag");
      },
      finish: (pixels, moved) => {
        if (moved) resize(pixels / width);
      },
      cancelOnInterrupt: true,
    };
  });
  return (
    <RightPanelResizeHandle
      className="left-[calc(100%+1px)] w-1.5 [&>span]:left-1/2"
      label={gt`Resize chat panes`}
      handlers={handlers}
      tabIndex={0}
      aria-valuenow={Math.round(current * 100)}
      aria-valuemin={Math.round(Math.min(0.1, total / 2) * 100)}
      aria-valuemax={Math.round((total - Math.min(0.1, total / 2)) * 100)}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        resize(current + (event.key === "ArrowLeft" ? -0.025 : 0.025));
      }}
    />
  );
}

function paneColumns(sizes: number[]) {
  return sizes.map((size) => `minmax(0,${size}fr)`).join(" ");
}

export function ChatPaneHost({
  target,
  background,
}: {
  target: ThreadRouteTarget;
  background: boolean;
}) {
  const router = useRouter();
  const [row, setRow] = useState<HTMLDivElement | null>(null);
  const [grid, setGrid] = useState<HTMLDivElement | null>(null);
  const [gridWidth, setGridWidth] = useState(0);
  const [rightPanel, setRightPanel] = useState<HTMLDivElement | null>(null);
  const narrow = useRightPanelSheetLayout();
  const stored = useChatPaneStore((state) => state.layout);
  const redirects = useComposerDraftStore((state) => state.promotedDraftRedirects);
  const resolvePromotion = (draftId: DraftId) =>
    Object.hasOwn(redirects, draftId) ? (redirects[draftId] ?? null) : null;
  const routeTarget = resolvePromotedChatTarget(target, resolvePromotion);
  const ref = routeTarget.kind === "server" ? routeTarget.threadRef : null;
  const shell = useQuietThreadShell(ref);
  const reconciled = reconcilePromotedChatPanes(stored, resolvePromotion);
  const session = ref && shell === null ? null : resolveChatPaneSession(routeTarget, shell);
  const layout = syncChatPaneRoute(reconciled, routeTarget, session);
  const persistedLayout =
    !background && (session !== null || findChatPane(reconciled, routeTarget))
      ? layout
      : reconciled;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records the committed router target in the persisted pane store
  useLayoutEffect(() => {
    updateChatPaneLayout((current) => (current === stored ? persistedLayout : current));
  }, [persistedLayout, stored]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes the space available for split panes
  useLayoutEffect(() => {
    if (grid) return observeResize(grid, () => setGridWidth(grid.clientWidth));
  }, [grid]);
  const focusedPane = focusedChatPane(layout);
  const singleColumn = narrow || layout.maximized;
  const canSplit = canAddChatPane(layout, gridWidth);
  const runCommand = useStableCallback(
    (action: "open" | "next" | "previous" | "close" | "maximize") => {
      if (background || isCommandPaletteOpen() || !focusedPane) return false;
      if (action === "open") {
        return openDraftToSide(router, focusedPane.session);
      } else if (layout.panes.length < 2) {
        return false;
      } else if (action === "close") {
        void closeChatPane(router, focusedPane);
      } else if (action === "maximize") {
        if (narrow) return false;
        updateChatPaneLayout((current) => ({ ...current, maximized: !current.maximized }));
      } else {
        const index = layout.panes.indexOf(focusedPane);
        const next =
          (index + (action === "next" ? 1 : -1) + layout.panes.length) % layout.panes.length;
        void router.navigate(chatPaneRoute(activeChatTab(layout.panes[next]!)));
      }
      return true;
    },
  );
  const [commandRef] = useState(() => (node: HTMLDivElement | null) => {
    if (node === null) return;
    const handle = (action: Parameters<typeof runCommand>[0]) => (event: KeyboardEvent) => {
      if (event.repeat || !runCommand(action)) return false;
      event.preventDefault();
      event.stopPropagation();
    };
    return registerCommands(
      {
        "chatPane.openToSide": handle("open"),
        "chatPane.focusNext": handle("next"),
        "chatPane.focusPrevious": handle("previous"),
        "chatPane.close": handle("close"),
        "chatPane.toggleMaximized": handle("maximize"),
      },
      { context: () => ({ vscodeLayout: true }) },
    );
  });
  return (
    <SidebarInset className="min-h-0 overflow-hidden overscroll-y-none" inert={background}>
      <div
        ref={setRow}
        className="flex min-h-0 min-w-0 flex-1 overflow-hidden bg-(--app-chrome-background) p-1.5 ps-0 [&:has(>[data-chat-pane-right]>[data-preview-panel-maximized=true])>[data-chat-pane-grid]]:hidden"
      >
        <div
          ref={setGrid}
          data-chat-pane-grid=""
          className="grid min-h-0 min-w-0 flex-1 gap-1.5"
          style={{
            gridTemplateColumns: singleColumn
              ? "minmax(0,1fr)"
              : `var(--chat-pane-columns-drag, ${paneColumns(layout.sizes)})`,
          }}
        >
          {layout.panes.map((pane, index) => {
            const focused = pane === focusedPane;
            if (narrow && !focused) return null;
            const previous = stored.panes.find((candidate) => candidate.id === pane.id);
            const previousTab = previous && activeChatTab(previous);
            const tab = activeChatTab(pane);
            const promotedDraftId =
              tab.kind === "server" &&
              previousTab?.kind === "draft" &&
              chatTabKey(resolvePromotedChatTarget(previousTab, resolvePromotion)) ===
                chatTabKey(tab)
                ? previousTab.draftId
                : null;
            return (
              <PaneColumn
                key={pane.id}
                pane={pane}
                layout={layout}
                focused={focused}
                singleColumn={singleColumn}
                background={background}
                rightPanel={focused ? rightPanel : null}
                row={focused ? row : null}
                canSplit={canSplit}
                target={focused && target.kind === "draft" ? target : tab}
                promotedDraftId={promotedDraftId}
                splitter={
                  !singleColumn && index < layout.panes.length - 1 ? (
                    <PaneSplitter index={index} sizes={layout.sizes} grid={grid} />
                  ) : null
                }
              />
            );
          })}
        </div>
        <div ref={setRightPanel} className="contents" data-chat-pane-right="" />
      </div>
      <div ref={commandRef} hidden />
    </SidebarInset>
  );
}
