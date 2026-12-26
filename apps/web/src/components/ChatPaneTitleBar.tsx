import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { SearchIcon } from "lucide-react";
import * as Atom from "effect/reactivity/Atom";
import { createContext, useLayoutEffect, useRef } from "react";
import { openCommandPalette } from "../commandPaletteBus";
import { shortcutLabelForCommand } from "../keybindings";
import { cn } from "../lib/utils";
import { primaryServerKeybindingsAtom } from "../state/server";
import { Button } from "./ui/button";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { SidebarTrigger } from "./ui/sidebar";
import { observeResize } from "../lib/observeResize";

export const EMPTY_CHAT_PANE_ATOM = Atom.make(null);

/** Where a chat puts its panel buttons, at the right end of the title bar. */
export const ChatPaneTitleBarSlot = createContext<HTMLElement | null>(null);

/** Where the groups at the top edge of a window put their tabs. */
export const ChatPaneTabsSlot = createContext<HTMLElement | null>(null);

/** Set for a chat shown in a group. The live chat takes shortcuts; only a focused one takes focus. */
export const ChatPaneSlots = createContext<{ focused: boolean } | null>(null);

/**
 * The place of a group's tabs in the title bar: over the group. The groups end at the window's
 * right edge, so it counts from there and the session list never moves a tab. The first strip
 * begins at the window's left, and none covers the buttons at the ends.
 */
export function titleBarStripStyle(
  { x, width }: { readonly x: number; readonly width: number },
  gridWidth: number,
) {
  const start = `var(--chat-pane-drag-left, ${x}px)`;
  return {
    left:
      x === 0
        ? "var(--title-bar-left, 0px)"
        : `max(var(--title-bar-left, 0px), calc(100% - ${gridWidth}px + ${start}))`,
    right: `max(var(--title-bar-right, 0px), calc(${gridWidth}px - ${start} - var(--chat-pane-drag-width, ${width}px)))`,
  };
}

/** The top row of a window: its buttons at both ends, and the tabs between them. */
export function ChatPaneTitleBar({
  controlsRef,
  tabsRef,
  settingsOpen = false,
  hasSidebar = true,
  name,
}: {
  controlsRef: (node: HTMLDivElement | null) => void;
  tabsRef: (node: HTMLDivElement | null) => void;
  settingsOpen?: boolean;
  /** A window without the session list has neither its button nor the search. */
  hasSidebar?: boolean;
  /** Stands before the tabs, where one could not tell the window otherwise. */
  name?: string | undefined;
}) {
  const gt = useGT();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcutLabel = shortcutLabelForCommand(keybindings, "commandPalette.toggle");
  const sidebarShortcut = shortcutLabelForCommand(keybindings, "sidebar.toggle");
  const bar = useRef<HTMLElement>(null);
  const left = useRef<HTMLDivElement>(null);
  const right = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the strips how much room the buttons take, before paint
  useLayoutEffect(() => {
    const ends = [left.current, right.current];
    const [start, end] = ends;
    if (!bar.current || !start || !end) return;
    const { style } = bar.current;
    const measure = () => {
      style.setProperty("--title-bar-left", `${start.offsetWidth}px`);
      style.setProperty("--title-bar-right", `${end.offsetWidth}px`);
    };
    measure();
    return observeResize([start, end], measure);
  }, []);

  return (
    <header
      ref={bar}
      data-chat-pane-title-bar=""
      className={cn(
        "drag-region relative z-20 h-[calc(var(--workspace-topbar-height)+var(--workspace-controls-top))] shrink-0 border-b border-border bg-(--app-chrome-background) select-none",
        settingsOpen && "[&>*]:hidden",
      )}
    >
      <div ref={tabsRef} className="absolute inset-x-0 top-(--workspace-controls-top) bottom-0" />
      {/* The room for the system's buttons is a box, as a padding that changes tells no observer.
          Those buttons keep their side in every language, and so does what stands beside them. */}
      <div
        ref={left}
        dir="ltr"
        className="absolute top-(--workspace-controls-top) bottom-0 left-0 flex items-center"
      >
        {hasSidebar ? (
          <>
            <span className="w-(--workspace-controls-left) shrink-0" />
            <SharedTooltipTrigger
              render={
                <SidebarTrigger
                  variant="ghost"
                  className="me-1.5"
                  aria-label={gt`Toggle main sidebar`}
                />
              }
              label={
                sidebarShortcut
                  ? gt`Toggle main sidebar (${{ shortcut: sidebarShortcut }})`
                  : gt`Toggle main sidebar`
              }
              side="bottom"
            />
          </>
        ) : (
          <span className="shrink-0 [[data-popout-window-buttons]_&]:w-[var(--desktop-window-controls-inset,90px)]" />
        )}
        {name === undefined ? null : (
          <span className="max-w-40 truncate ps-1 pe-3 text-sm font-semibold" dir="auto">
            {name}
          </span>
        )}
      </div>
      <div
        ref={right}
        dir="ltr"
        className="absolute top-(--workspace-controls-top) right-0 bottom-0 flex items-center gap-1"
      >
        {hasSidebar ? (
          <SharedTooltipTrigger
            render={
              <Button
                className="[-webkit-app-region:no-drag]"
                variant="ghost"
                size="icon-sm"
                aria-label={gt`Open command palette`}
                onClick={() => openCommandPalette()}
              />
            }
            label={
              <>
                {gt`Command Palette`}
                {shortcutLabel ? ` · ${shortcutLabel}` : null}
              </>
            }
            side="bottom"
          >
            <SearchIcon className="size-4" />
          </SharedTooltipTrigger>
        ) : null}
        <div ref={controlsRef} className="flex h-full" />
        <span
          className={cn(
            "shrink-0",
            hasSidebar
              ? "w-(--workspace-controls-right)"
              : "w-3 wco:w-(--workspace-native-controls-inset)",
          )}
        />
      </div>
    </header>
  );
}
