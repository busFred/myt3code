import { useAtomValue } from "@effect/atom-react";
import { useRouter } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { BotIcon, EllipsisIcon, MessageSquareIcon, MessagesSquareIcon, XIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";

import {
  chatPaneProject,
  chatPaneRoute,
  closeChatPane,
  closeChatTab,
  openDraftToSide,
  openChatPaneTarget,
  keepChatPaneTab,
} from "../chatPaneActions";
import {
  activeChatTab,
  canAddChatPane,
  chatPaneGeometry,
  chatPaneMinimum,
  chatPanes,
  chatTabKey,
  focusedChatPane,
  isChatTab,
  reconcilePromotedChatPanes,
  resizeChatPanes,
  resolvePromotedChatTarget,
  openChatTab,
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
import { useResizeDrag } from "../hooks/useResizeDrag";
import { useStableCallback } from "../hooks/useStableCallback";
import { observeResize } from "../lib/observeResize";
import { cn } from "../lib/utils";
import { preserveFocusOnPanePointer } from "../lib/terminalFocus";
import { isInsideKeybindingCapture, registerCommands } from "../shortcuts/dispatcher";
import { environmentThreadShells } from "../state/threads";
import type { ThreadRouteTarget } from "../threadRoutes";
import { ChatPaneSlots, EMPTY_CHAT_PANE_ATOM } from "./ChatPaneTitleBar";
import { isRightPanelShortcutBlockedByContextMenu } from "../shortcuts/rightPanelShortcuts";
import { TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR } from "./chat/composerFocusRedirect";
import { ThreadRouteView } from "./ThreadRouteView";
import { startChatPaneTabDrag } from "./chat/threadContextDrag";
import { Button } from "./ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "./ui/menu";
import { Popover, PopoverPopup } from "./ui/popover";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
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

function PaneTabIcon({ tab }: { tab: ThreadRouteTarget }) {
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
  tab: ThreadRouteTarget;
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

function RecentTabAnnouncement({ tab }: { tab: ThreadRouteTarget }) {
  const title = usePaneTabTitle(tab);
  return <>{title}</>;
}

function ChatPaneTabSwitcher({ pane, enabled }: { pane: ChatPane; enabled: boolean }) {
  const gt = useGT();
  const router = useRouter();
  const anchor = useRef<HTMLSpanElement>(null);
  const history = useRef<ThreadRouteTarget[]>([]);
  const [picker, setPicker] = useState<{ tabs: ThreadRouteTarget[]; index: number } | null>(null);
  // Keyup can arrive before React commits the first picker render.
  const pending = useRef<ThreadRouteTarget | null>(null);
  const finish = useStableCallback((tab: ThreadRouteTarget | null) => {
    if (pending.current) {
      pending.current = null;
      setPicker(null);
    }
    if (tab) void router.navigate(chatPaneRoute(tab));
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks pane activations and owns the focused pane's keyboard scope until focus or tabs change
  useLayoutEffect(() => {
    const chats = pane.tabs.filter(isChatTab);
    const active = activeChatTab(pane);
    if (!isChatTab(active)) return;
    const remaining = new Map(chats.map((tab) => [chatTabKey(tab), tab]));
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
    if (!enabled || chats.length < 2) return;
    const cycle = (mru: boolean, direction: 1 | -1) => (event: KeyboardEvent) => {
      if (isCommandPaletteOpen()) return false;
      event.preventDefault();
      event.stopPropagation();
      const tabs = mru ? recent : chats;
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
              aria-label={gt`Recent chat tabs`}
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
  const key = chatTabKey(tab);
  const selected = pane.activeTabKey === key;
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
    <div
      ref={selected ? scrollTabIntoView : undefined}
      data-chat-pane-tab=""
      className={cn(
        "relative before:pointer-events-none before:absolute before:inset-y-0 before:z-10 before:w-0.5 before:bg-primary data-[chat-pane-insert=before]:before:start-0 data-[chat-pane-insert=after]:before:end-0 [&:not([data-chat-pane-insert])]:before:hidden",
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
        onDoubleClick={() => keepChatPaneTab(tab)}
        onPointerDown={(event) => startChatPaneTabDrag(event.nativeEvent, tab, title)}
        className="flex h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-t-md px-2 text-sm focus-visible:outline-2 focus-visible:outline-ring"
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
        <span className={cn("truncate", pane.previewTabKey === key && "italic")}>{title}</span>
      </button>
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
          onClick={() => void closeChatTab(router, pane, tab)}
        >
          <XIcon />
        </Button>
      </span>
    </div>
  );
}

function OtherPaneItem({ target }: { target: ThreadRouteTarget }) {
  const router = useRouter();
  const title = usePaneTabTitle(target);
  return <MenuItem onClick={() => void router.navigate(chatPaneRoute(target))}>{title}</MenuItem>;
}

function PaneGroup({
  pane,
  panes,
  maximized,
  focused,
  singleGroup,
  background,
  rightPanel,
  row,
  chatMinWidth,
  canSplit,
  target,
  promotedDraftId,
  style,
}: {
  pane: ChatPane;
  panes: readonly ChatPane[];
  maximized: boolean;
  focused: boolean;
  singleGroup: boolean;
  background: boolean;
  rightPanel: HTMLDivElement | null;
  row: HTMLDivElement | null;
  chatMinWidth: number;
  canSplit: boolean;
  target: ThreadRouteTarget | null;
  promotedDraftId: DraftId | null;
  style: CSSProperties;
}) {
  const gt = useGT();
  const router = useRouter();
  const [newTab, setNewTab] = useState<HTMLDivElement | null>(null);
  const paletteComposer = useComposerHandleContext();
  const localComposer = useRef<ComposerHandleRef["current"]>(null);
  const focus = (pointerTarget?: HTMLElement) => {
    if (focused || background || !target) return;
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
          disabled={!canSplit || chatPaneProject(activeChatTab(pane)) === null}
          onClick={() => openDraftToSide(router, pane)}
        >
          {gt`Open to the side`}
        </MenuItem>
        {panes.length > 1 ? (
          <>
            <MenuItem
              disabled={singleGroup && !maximized}
              onClick={() => {
                if (!focused) {
                  if (!target) return;
                  void router.navigate(chatPaneRoute(target)).then(() => {
                    updateChatPaneLayout((current) =>
                      current.focusedPaneId === pane.id ? { ...current, maximized: true } : current,
                    );
                  });
                } else
                  updateChatPaneLayout((current) => ({
                    ...current,
                    maximized: !current.maximized,
                  }));
              }}
            >
              {maximized ? gt`Restore chat panes` : gt`Maximize chat pane`}
            </MenuItem>
          </>
        ) : null}
        <MenuItem onClick={() => void closeChatPane(router, pane)}>{gt`Close chat pane`}</MenuItem>
        {singleGroup
          ? panes
              .filter((other) => other.id !== pane.id)
              .map((other) => {
                const tab = activeChatTab(other);
                return isChatTab(tab) ? <OtherPaneItem key={other.id} target={tab} /> : null;
              })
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
      >
        <div
          role="tablist"
          aria-label={gt`Open chats`}
          data-chat-pane-tabs=""
          className="flex min-w-0 flex-1 gap-0.5 self-end overflow-x-auto [scrollbar-width:none]"
          onKeyDown={(event) => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            if (
              !(event.target instanceof HTMLElement) ||
              event.target.getAttribute("role") !== "tab"
            )
              return;
            const direction = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
            const chats = pane.tabs.filter(isChatTab);
            const index = chats.findIndex((tab) => chatTabKey(tab) === pane.activeTabKey);
            const next =
              event.key === "Home"
                ? 0
                : event.key === "End"
                  ? chats.length - 1
                  : direction
                    ? (index + direction + chats.length) % chats.length
                    : -1;
            const tab = chats[next];
            if (tab === undefined) return;
            event.preventDefault();
            event.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
            void router.navigate(chatPaneRoute(tab));
          }}
        >
          {pane.tabs.filter(isChatTab).map((tab) => (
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
          <ChatPaneSlots value={{ rightPanel, row, newTab, chatMinWidth }}>
            {target ? (
              <ThreadRouteView
                target={target}
                background={background}
                unfocused={!focused}
                pane
                {...(promotedDraftId === null ? {} : { promotedDraftId })}
              />
            ) : null}
          </ChatPaneSlots>
        </ComposerHandleContext>
      </div>
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 z-30 hidden rounded-lg border-2 border-primary/70 bg-primary/20 group-data-[chat-pane-drop]/chat-pane:block group-data-[chat-pane-drop=left]/chat-pane:right-1/2 group-data-[chat-pane-drop=right]/chat-pane:left-1/2 group-data-[chat-pane-drop=up]/chat-pane:bottom-1/2 group-data-[chat-pane-drop=down]/chat-pane:top-1/2"
      />
    </section>
  );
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
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [rightPanel, setRightPanel] = useState<HTMLDivElement | null>(null);
  const stored = useChatPaneStore((state) => state.layout);
  const redirects = useComposerDraftStore((state) => state.promotedDraftRedirects);
  const resolvePromotion = (draftId: DraftId) =>
    Object.hasOwn(redirects, draftId) ? (redirects[draftId] ?? null) : null;
  const routeTarget = resolvePromotedChatTarget(target, resolvePromotion);
  const routeKey = chatTabKey(routeTarget);
  const reconciled = reconcilePromotedChatPanes(stored, resolvePromotion);
  const layout = reconciled.root ? reconciled : openChatTab(reconciled, routeTarget, "route");
  const syncedRoute = useRef<string | null>(null);
  const syncRoute = useStableCallback(() => {
    updateChatPaneLayout((current) =>
      openChatPaneTarget(
        reconcilePromotedChatPanes(current, resolvePromotion),
        routeTarget,
        "route",
      ),
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records route changes while pane actions can stage a layout for the pending navigation
  useLayoutEffect(() => {
    if (background) {
      syncedRoute.current = null;
    } else if (syncedRoute.current !== routeKey) {
      syncedRoute.current = routeKey;
      syncRoute();
    }
  }, [background, routeKey, syncRoute]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- replaces promoted draft tabs in persistent storage
  useLayoutEffect(() => {
    updateChatPaneLayout((current) => (current === stored ? reconciled : current));
  }, [reconciled, stored]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes the space available for the chat grid
  useLayoutEffect(() => {
    if (grid)
      return observeResize(grid, () =>
        setSize({ width: grid.clientWidth, height: grid.clientHeight }),
      );
  }, [grid]);

  const root = layout.root!;
  const minimum = chatPaneMinimum(root);
  const singleGroup =
    layout.maximized || size.width < minimum.width || size.height < minimum.height;
  const { groups, dividers } = chatPaneGeometry(root, size);
  const panes = groups.map(({ pane }) => pane);
  const focusedPane = focusedChatPane(layout);
  const runCommand = useStableCallback(
    (action: "open" | "next" | "previous" | "close" | "closeTab" | "maximize") => {
      if (background || isCommandPaletteOpen() || !focusedPane) return false;
      if (action === "open") {
        return openDraftToSide(router, focusedPane);
      } else if (action === "closeTab") {
        if (
          isRightPanelShortcutBlockedByContextMenu("rightPanel.close") ||
          document.querySelector(TYPE_TO_FOCUS_FLOATING_LAYER_SELECTOR)
        )
          return false;
        const tab = activeChatTab(focusedPane);
        if (!isChatTab(tab)) return false;
        void closeChatTab(router, focusedPane, tab);
      } else if (action === "close") {
        void closeChatPane(router, focusedPane);
      } else if (panes.length < 2) {
        return false;
      } else if (action === "maximize") {
        if (singleGroup && !layout.maximized) return false;
        updateChatPaneLayout((current) => ({ ...current, maximized: !current.maximized }));
      } else {
        const index = panes.indexOf(focusedPane);
        const next = (index + (action === "next" ? 1 : -1) + panes.length) % panes.length;
        const tab = activeChatTab(panes[next]!);
        if (!isChatTab(tab)) return false;
        void router.navigate(chatPaneRoute(tab));
      }
      return true;
    },
  );
  const [commandRef] = useState(() => (node: HTMLDivElement | null) => {
    if (node === null) return;
    const handle = (action: Parameters<typeof runCommand>[0]) => (event: KeyboardEvent) => {
      if (event.repeat || isInsideKeybindingCapture(event.target) || !runCommand(action))
        return false;
      event.preventDefault();
      event.stopPropagation();
    };
    return registerCommands(
      {
        "chatPane.openToSide": handle("open"),
        "chatPane.focusNext": handle("next"),
        "chatPane.focusPrevious": handle("previous"),
        "chatPane.close": handle("close"),
        // A terminal or right panel gets first refusal during capture, even in a split.
        "rightPanel.close": handle("closeTab"),
        "chatPane.toggleMaximized": handle("maximize"),
      },
      { context: () => ({ vscodeLayout: true }) },
    );
  });
  const previousPanes = chatPanes(stored.root);
  return (
    <SidebarInset className="min-h-0 overflow-hidden overscroll-y-none" inert={background}>
      <div
        ref={setRow}
        data-chat-pane-workspace=""
        className="flex min-h-0 min-w-0 flex-1 overflow-hidden bg-(--app-chrome-background) p-1.5 ps-0 [&:has(>[data-chat-pane-right]>[data-preview-panel-maximized=true])>[data-chat-pane-grid]]:hidden"
      >
        <div ref={setGrid} data-chat-pane-grid="" className="relative min-h-0 min-w-0 flex-1">
          {groups.map(({ pane, rect }) => {
            const focused = pane.id === focusedPane?.id;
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
                maximized={layout.maximized}
                focused={focused}
                singleGroup={singleGroup}
                background={background}
                rightPanel={focused ? rightPanel : null}
                row={focused ? row : null}
                chatMinWidth={layout.maximized ? chatPaneMinimum(pane).width : minimum.width}
                canSplit={canAddChatPane(layout, pane.id, "right", size)}
                target={
                  focused && target.kind === "draft" && tab && chatTabKey(tab) === routeKey
                    ? target
                    : tab
                }
                promotedDraftId={promotedDraftId}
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
        <div ref={setRightPanel} className="contents" data-chat-pane-right="" />
      </div>
      <div ref={commandRef} hidden />
    </SidebarInset>
  );
}
