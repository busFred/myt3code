import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { SearchIcon } from "lucide-react";
import * as Atom from "effect/reactivity/Atom";
import { createContext } from "react";

import { openCommandPalette } from "../commandPaletteBus";
import { shortcutLabelForCommand } from "../keybindings";
import { cn } from "../lib/utils";
import { primaryServerKeybindingsAtom } from "../state/server";
import { Button } from "./ui/button";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { SidebarTrigger } from "./ui/sidebar";

export const EMPTY_CHAT_PANE_ATOM = Atom.make(null);

export const ChatPaneTitleBarSlot = createContext<HTMLElement | null>(null);

/** Set for a chat shown in a group. The live chat takes shortcuts; only a focused one takes focus. */
export const ChatPaneSlots = createContext<{ focused: boolean } | null>(null);

export function ChatPaneTitleBar({
  controlsRef,
  shortcutsRef,
  settingsOpen,
  title,
}: {
  controlsRef: (node: HTMLDivElement | null) => void;
  shortcutsRef: (node: HTMLDivElement | null) => void;
  settingsOpen: boolean;
  /** Names the window in the middle. */
  title: string;
}) {
  const gt = useGT();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcutLabel = shortcutLabelForCommand(keybindings, "commandPalette.toggle");
  const sidebarShortcut = shortcutLabelForCommand(keybindings, "sidebar.toggle");

  return (
    <header
      data-chat-pane-title-bar=""
      className={cn(
        "drag-region relative z-20 flex h-[calc(var(--workspace-topbar-height)+var(--workspace-controls-top))] shrink-0 items-center justify-between bg-(--app-chrome-background) pt-(--workspace-controls-top)",
        settingsOpen && "[&>*]:hidden",
      )}
    >
      <span className="pointer-events-none absolute inset-x-[max(var(--workspace-controls-left)+9rem,var(--workspace-controls-right)+5.5rem)] truncate text-center text-sm font-medium select-none">
        {title}
      </span>
      <div className="flex items-center pl-(--workspace-controls-left)">
        <SharedTooltipTrigger
          render={<SidebarTrigger variant="ghost" aria-label={gt`Toggle main sidebar`} />}
          label={
            sidebarShortcut
              ? gt`Toggle main sidebar (${{ shortcut: sidebarShortcut }})`
              : gt`Toggle main sidebar`
          }
          side="bottom"
        />
        <div ref={shortcutsRef} className="flex [-webkit-app-region:no-drag]" />
      </div>
      <div className="flex h-full items-center gap-1 pr-(--workspace-controls-right)">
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
        <div ref={controlsRef} className="flex h-full" />
      </div>
    </header>
  );
}
