import type { AnyRouter } from "@tanstack/react-router";
import { msg, mSource, select, type M } from "gt-react";

import { isCommandPaletteOpen } from "../commandPaletteBus";
import {
  dispatchCommandPalette,
  isCommandPaletteMounted,
  useCommandPaletteStore,
} from "../commandPaletteStore";
import { overlayModeForCommand } from "../components/CommandPalette.logic";
import { APPEARANCE_OPTIONS, notifyThemeSaveFailure } from "../components/CommandPaletteThemeItems";
import { toggleThemeEditorForTheme } from "../components/settings/themeEditorStore";
import { toastManager } from "../components/ui/toast";
import { getThemeSnapshot, setAppearanceMode } from "../hooks/useTheme";
import { eventDocument } from "../lib/ownerWindow";
import { openLimitsWindow } from "../limitsWindow/openLimits";
import { isRightPanelOpen, selectActiveRightPanel, useRightPanelStore } from "../rightPanelStore";
import { readPagePanelRef } from "../state/pagePanel";
import { type CommandHandler, type CommandScopeOptions, registerCommands } from "./dispatcher";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { resolveThreadRouteTarget } from "../threadRoutes";

function consume(event: KeyboardEvent): void {
  event.preventDefault();
  event.stopPropagation();
}

function isImeComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

function isCommandPaletteShortcutEvent(event: KeyboardEvent): boolean {
  return isCommandPaletteMounted() && !isImeComposing(event);
}

const toggleOverlay =
  (command: Parameters<typeof overlayModeForCommand>[0]): CommandHandler =>
  (event) => {
    const mode = overlayModeForCommand(command);
    if (mode === null) return false;
    consume(event);
    if (event.repeat) return;
    dispatchCommandPalette(
      { _tag: "ToggleMode", mode },
      eventDocument(event).defaultView ?? window,
    );
  };

const overlayCommands = {
  "commandPalette.toggle": toggleOverlay("commandPalette.toggle"),
  "filePicker.toggle": toggleOverlay("filePicker.toggle"),
  "projectSearch.toggle": toggleOverlay("projectSearch.toggle"),
} as const;

// A child search (files, contents) goes back to the palette on Escape before
// its own widgets or the dialog can treat the key as a close.
const registerPaletteEscape = (view?: Window) =>
  registerCommands(
    {},
    {
      ...(view ? { view } : {}),
      capture: true,
      when: isCommandPaletteShortcutEvent,
      onKeyDown: (event) => {
        if (event.key !== "Escape") return false;
        const { open, mode } = useCommandPaletteStore.getState();
        if (!open || mode === "command" || !isCommandPaletteOpen(view)) return false;
        consume(event);
        if (event.repeat) return;
        dispatchCommandPalette({ _tag: "BackToCommand" });
      },
    },
  );

/** The palette's keys in another window, which open it there. */
export function installWindowPaletteCommands(
  view: Window,
  context: NonNullable<CommandScopeOptions["context"]>,
): () => void {
  const stops = [
    registerPaletteEscape(view),
    registerCommands(overlayCommands, { view, when: isCommandPaletteShortcutEvent, context }),
  ];
  return () => {
    for (const stop of stops) stop();
  };
}

/**
 * Palette, theme and usage shortcuts. They read the route, panels and theme
 * when the key is pressed, and are live only while the palette is mounted.
 */
export function installCommandPaletteCommands(
  router: AnyRouter,
  options: Pick<CommandScopeOptions, "keybindings"> & { messages?: M } = {},
): () => void {
  const m = options.messages ?? mSource;
  const readRouteTarget = () => resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});

  const disposeEscape = registerPaletteEscape();

  const disposeCommands = registerCommands(
    {
      "appearance.cycle": (event) => {
        consume(event);
        if (event.repeat) return;
        const { appearanceMode } = getThemeSnapshot();
        const index = APPEARANCE_OPTIONS.findIndex((option) => option.mode === appearanceMode);
        const nextMode = APPEARANCE_OPTIONS[(index + 1) % APPEARANCE_OPTIONS.length]!.mode;
        if (!setAppearanceMode(nextMode)) {
          notifyThemeSaveFailure(m);
          return;
        }
        toastManager.add({
          id: "appearance-cycle",
          title: m(
            msg`${select(
              { mode: nextMode },
              {
                system: "Appearance: System",
                light: "Appearance: Light",
                other: "Appearance: Dark",
              },
            )}`,
          ),
          timeout: 1500,
        });
      },
      "theme.select": (event) => {
        consume(event);
        if (event.repeat) return;
        dispatchCommandPalette({ _tag: "OpenChangeTheme" });
      },
      "themeEditor.toggle": (event) => {
        consume(event);
        if (event.repeat) return;
        const { theme, themeHalves, resolvedTheme } = getThemeSnapshot();
        toggleThemeEditorForTheme({ theme, themeHalves, initialAppearance: resolvedTheme });
      },
      "usage.open": (event) => {
        consume(event);
        if (event.repeat) return;
        dispatchCommandPalette({ _tag: "SetOpen", open: false });
        void router.navigate({ to: "/usage" });
      },
      "usage.openLimitsWindow": (event) => {
        consume(event);
        if (event.repeat) return;
        openLimitsWindow(() => void router.navigate({ to: "/usage" }));
      },
      ...overlayCommands,
    },
    {
      ...options,
      when: isCommandPaletteShortcutEvent,
      context: () => {
        const target = readRouteTarget();
        const threadRef = target?.kind === "server" ? target.threadRef : null;
        return {
          terminalOpen: threadRef
            ? selectThreadTerminalUiState(
                useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
                threadRef,
              ).terminalOpen
            : false,
          rightPanelOpen: isRightPanelOpen(
            threadRef ?? readPagePanelRef(router.state.location.pathname),
          ),
          previewOpen: threadRef
            ? selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, threadRef) ===
              "preview"
            : false,
          usagePageOpen: router.state.location.pathname === "/usage",
          draftThreadRoute: target?.kind === "draft",
        };
      },
    },
  );

  return () => {
    disposeEscape();
    disposeCommands();
  };
}
