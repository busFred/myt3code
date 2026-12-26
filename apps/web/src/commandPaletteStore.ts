import { useEffect, useLayoutEffect } from "react";
import { create } from "zustand";

import {
  type CommandPaletteUiAction,
  type CommandPaletteUiState,
  reduceCommandPaletteUiState,
} from "./components/CommandPalette.logic";
import { getWorkspaceFocusRequestVersion } from "./lib/workspaceFocus";
import type { ComposerHandleRef } from "./composerHandleContext";
import type { AppRouter } from "./router";
import { workingWindow } from "./threadPopoutStore";
import { readRouterThread, type ThreadRouteTarget } from "./threadRoutes";

const INITIAL_STATE: CommandPaletteUiState = {
  open: false,
  mode: "command",
  openIntent: null,
  session: 0,
};

export const useCommandPaletteStore = create<CommandPaletteUiState>(() => INITIAL_STATE);

/** Another window that can show the palette: where it mounts, and the router its window uses. */
export interface CommandPaletteWindow {
  readonly view: Window;
  readonly popups: HTMLElement | undefined;
  readonly router: AppRouter;
  /** The composer of the window's chat in use. */
  readonly composerRef: ComposerHandleRef;
}

const paletteWindows = new Map<Window, CommandPaletteWindow>();

/** The window that shows the palette, or showed it last, and what it was on. Null for this one. */
export const useCommandPalettePlace = create<{
  readonly place: (CommandPaletteWindow & { readonly thread: ThreadRouteTarget | null }) | null;
}>(() => ({ place: null }));

/** Lets the palette open in another window while that window is open. */
export function registerCommandPaletteWindow(entry: CommandPaletteWindow): () => void {
  paletteWindows.set(entry.view, entry);
  return () => {
    paletteWindows.delete(entry.view);
    if (useCommandPalettePlace.getState().place?.view !== entry.view) return;
    if (useCommandPaletteStore.getState().open)
      dispatchCommandPalette({ _tag: "SetOpen", open: false });
    useCommandPalettePlace.setState({ place: null });
  };
}

/** The router of a window beside the main one that has groups of tabs. */
export const windowRouter = (view: Window): AppRouter | undefined =>
  paletteWindows.get(view)?.router;

const paletteView = () => useCommandPalettePlace.getState().place?.view ?? window;

let returnFocus: { element: HTMLElement | null; href: string; focusRequest: number } | null = null;

/** Without a `view` the palette opens in the window in use. */
export function dispatchCommandPalette(
  action: CommandPaletteUiAction,
  view = workingWindow(),
): void {
  let state = useCommandPaletteStore.getState();
  // Asked for in one window while another shows it, it moves rather than closes.
  const target = paletteWindows.get(view);
  if (state.open && (target?.view ?? window) !== paletteView() && opensPalette(action))
    state = { ...state, open: false };
  const next = reduceCommandPaletteUiState(state, action);
  if (!state.open && next.open) {
    const doc = target ? view.document : document;
    useCommandPalettePlace.setState({
      place: target ? { ...target, thread: readRouterThread(target.router) } : null,
    });
    // The workspace turns inert before the popup mounts, which blurs the opener.
    returnFocus = {
      element: doc.activeElement instanceof HTMLElement ? doc.activeElement : null,
      href: window.location.href,
      focusRequest: getWorkspaceFocusRequestVersion(),
    };
  }
  useCommandPaletteStore.setState(next, true);
}

const opensPalette = (action: CommandPaletteUiAction) =>
  action._tag !== "BackToCommand" &&
  action._tag !== "OpenChildSearch" &&
  (action._tag !== "SetOpen" || action.open);

/**
 * Where the closing palette should return focus: `false` when a command navigated or asked
 * for workspace focus (the destination owns it), else the opener, or `true` for the default.
 */
export function getCommandPaletteReturnFocus(): HTMLElement | boolean {
  if (
    !returnFocus ||
    window.location.href !== returnFocus.href ||
    getWorkspaceFocusRequestVersion() !== returnFocus.focusRequest
  )
    return false;
  const { element } = returnFocus;
  return element?.isConnected && !element.matches(":disabled") ? element : true;
}

/** The element the palette opened from, while focus is still inside the palette. */
export function getCommandPaletteOpener(): HTMLElement | null {
  const active = document.activeElement;
  if (!returnFocus || !active?.closest("[data-command-palette]")) return null;
  return returnFocus.element;
}

let mountedPopups = 0;

/** True while the palette popup is on `view`'s screen, including its closing animation. */
export function isCommandPalettePopupMounted(view: Window): boolean {
  return mountedPopups > 0 && view === paletteView();
}

/** Called from inside the popup, so it counts exactly while the popup element is in the DOM. */
export function useCommandPalettePopupMount(): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Every keydown listener asks whether the popup is on screen; a counter kept at commit time spares them a document query per keystroke.
  useLayoutEffect(() => {
    mountedPopups += 1;
    return () => {
      mountedPopups -= 1;
    };
  }, []);
}

// The palette is only mounted on app-shell routes (not /pair, sign-in or
// landings), so its shortcuts must stay inert elsewhere.
let mountedPalettes = 0;

export function isCommandPaletteMounted(): boolean {
  return mountedPalettes > 0;
}

/**
 * Marks the palette as mounted while the calling component is. An unmounted
 * palette cannot stay open, so the last unmount resets the store.
 */
export function useCommandPaletteMount(): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The palette's mount gates its global shortcuts, and leaving the route while it is open calls no close handler, so only unmount can reset the store.
  useEffect(() => {
    mountedPalettes += 1;
    return () => {
      mountedPalettes -= 1;
      if (mountedPalettes === 0) {
        useCommandPaletteStore.setState(
          (state) => ({ ...INITIAL_STATE, session: state.session + 1 }),
          true,
        );
      }
    };
  }, []);
}
