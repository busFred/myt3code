import type { AnyRouter, NavigateOptions } from "@tanstack/react-router";

import { isElectron } from "~/env";

import { isSettingsWindowPath, SETTINGS_WINDOW_PATH } from "./link";
import { openInMainWindow } from "./mainWindow";

const SETTINGS_TAB_NAME = "t3code-settings";
const SETTINGS_GO_EVENT = "t3code:settings-go";

function loadedAtSettings(): boolean {
  if (typeof window === "undefined") return false;
  const path = isElectron ? window.location.hash.slice(1) : window.location.pathname;
  return isSettingsWindowPath(path.split(/[?#]/)[0] ?? "");
}

const loadedAsSettingsWindow = loadedAtSettings();

/** Whether this page was loaded as the settings window, and so runs only what settings need. */
export const isSettingsWindowPage = (): boolean => loadedAsSettingsWindow;

/** Whether settings show in a window or tab of their own here, not in the app's. */
export const settingsHaveOwnWindow = (): boolean =>
  loadedAsSettingsWindow && (isElectron || window.name === SETTINGS_TAB_NAME);

const isOldSettingsPath = (pathname: string) => /^\/settings(\/|$)/.test(pathname);
/** The archive left settings and shows in the main window. */
const isArchivePath = (pathname: string) => /^\/settings\/archived\/?$/.test(pathname);

/** The settings window's address for a place, including one of the settings pages it replaced. */
export function settingsWindowHref(href: string): string {
  return isSettingsWindowPath(href.split(/[?#]/)[0] ?? "")
    ? href
    : `${SETTINGS_WINDOW_PATH}/link?from=${encodeURIComponent(href)}`;
}

/**
 * Shows a place in the settings window: a window of its own in the desktop app, a tab of its own
 * in a browser, and the open one when there is one. False when this page has to show it itself:
 * inside another page, in an installed phone app, or when the browser blocks the tab.
 */
export function openSettingsWindow(href: string): boolean {
  const path = settingsWindowHref(href);
  if (window.desktopBridge) {
    if (!window.desktopBridge.openSettingsWindow) return false;
    void window.desktopBridge.openSettingsWindow(path);
    return true;
  }
  if (window.parent !== window) return false;
  if (
    window.matchMedia("(display-mode: standalone)").matches &&
    window.matchMedia("(pointer: coarse)").matches
  ) {
    return false;
  }
  // An empty address finds the open tab by its name without loading it again.
  const tab = window.open("", SETTINGS_TAB_NAME);
  if (tab === null) return false;
  try {
    if (isSettingsWindowPath(tab.location.pathname)) {
      tab.dispatchEvent(new CustomEvent(SETTINGS_GO_EVENT, { detail: path }));
      tab.focus();
      return true;
    }
  } catch {
    // The tab went to another site; it comes back to settings below.
  }
  tab.location.href = new URL(path, window.location.origin).href;
  tab.focus();
  return true;
}

/** Hears where other windows want this settings window to go. */
export function onSettingsGo(go: (href: string) => void): () => void {
  const listener = (event: Event) => {
    const { detail } = event as CustomEvent<unknown>;
    if (typeof detail === "string") go(detail);
  };
  window.addEventListener(SETTINGS_GO_EVENT, listener);
  const stop = window.desktopBridge?.onSettingsWindowNavigate?.(go);
  return () => {
    window.removeEventListener(SETTINGS_GO_EVENT, listener);
    stop?.();
  };
}

/**
 * Keeps settings and the app in their own windows, whatever link or shortcut leads to the other
 * one: the app's links name settings by the paths of its former pages, and those keep working.
 */
export function installSettingsNavigation(router: AnyRouter): void {
  const navigate = router.navigate;
  router.navigate = ((options: NavigateOptions) => {
    // `buildLocation` leaves out `href`, which redirects and stored places use.
    const target =
      options.href === undefined
        ? router.buildLocation(options as never)
        : { href: options.href, pathname: options.href.split(/[?#]/)[0] ?? "" };
    // This address only redirects to settings, and the app would stay on it.
    const project = /^\/projects\/([^/]+)\/?$/.exec(target.pathname)?.[1];
    if (project !== undefined)
      return router.navigate({
        to: "/settings/projects",
        search: { project: decodeURIComponent(project), machine: undefined },
        replace: options.replace,
      } as never);
    const inSettings = isSettingsWindowPath(router.state.location.pathname);
    if (isArchivePath(target.pathname)) {
      if (!inSettings || !settingsHaveOwnWindow()) return navigate({ href: "/archive" } as never);
      return openInMainWindow("/archive");
    }
    if (isOldSettingsPath(target.pathname) || isSettingsWindowPath(target.pathname)) {
      // A page loaded at an old address is on its way there itself.
      const arriving = isOldSettingsPath(router.latestLocation.pathname);
      if (!inSettings && !arriving && openSettingsWindow(target.href)) return Promise.resolve();
      return isSettingsWindowPath(target.pathname)
        ? navigate(options as never)
        : navigate({ href: settingsWindowHref(target.href), replace: options.replace } as never);
    }
    if (inSettings && settingsHaveOwnWindow()) return openInMainWindow(target.href);
    return navigate(options as never);
  }) as typeof router.navigate;
}
