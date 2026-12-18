import { useGT } from "gt-react";
import { SearchIcon } from "lucide-react";
import { Atom } from "effect/reactivity";
import { createContext } from "react";

import { openCommandPalette } from "../commandPaletteBus";
import { cn } from "../lib/utils";
import { Button } from "./ui/button";
import { SidebarTrigger } from "./ui/sidebar";

export const EMPTY_CHAT_PANE_ATOM = Atom.make(null);

export const ChatPaneTitleBarSlot = createContext<HTMLElement | null>(null);

export const ChatPaneSlots = createContext<{
  rightPanel: HTMLDivElement | null;
  newTab: HTMLDivElement | null;
  row: HTMLDivElement | null;
  chatMinWidth: number;
} | null>(null);

export function ChatPaneTitleBar({
  controlsRef,
  shortcutsRef,
  settingsOpen,
}: {
  controlsRef: (node: HTMLDivElement | null) => void;
  shortcutsRef: (node: HTMLDivElement | null) => void;
  settingsOpen: boolean;
}) {
  const gt = useGT();

  return (
    <header
      data-chat-pane-title-bar=""
      className={cn(
        "drag-region z-20 grid h-[calc(var(--workspace-topbar-height)+var(--workspace-controls-top))] shrink-0 grid-cols-[minmax(max-content,1fr)_minmax(0,2fr)_minmax(max-content,1fr)] items-center bg-(--app-chrome-background) pt-(--workspace-controls-top)",
        settingsOpen && "[&>*]:hidden",
      )}
    >
      <div className="flex items-center pl-(--workspace-controls-left)">
        <SidebarTrigger variant="ghost" aria-label={gt`Toggle main sidebar`} />
        <div ref={shortcutsRef} className="flex [-webkit-app-region:no-drag]" />
      </div>
      <div className="mx-auto w-full min-w-0 max-w-96 px-2 [-webkit-app-region:no-drag]">
        <Button
          className="w-full"
          variant="outline"
          size="compact"
          aria-label={gt`Open command palette`}
          onClick={() => openCommandPalette()}
        >
          <SearchIcon />
          <span className="min-w-0 truncate">{gt`Command Palette`}</span>
        </Button>
      </div>
      <div ref={controlsRef} className="flex h-full justify-end pr-(--workspace-controls-right)" />
    </header>
  );
}
