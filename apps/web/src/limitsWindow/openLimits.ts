import { isElectron } from "~/env";

export const LIMITS_WINDOW_PATH = "/limits-window";
const LIMITS_TAB_NAME = "t3code-limits";

export const isLimitsWindowPath = (pathname: string): boolean =>
  /^\/limits-window\/?$/.test(pathname);

const loadedAsLimitsWindow =
  typeof window !== "undefined" &&
  isLimitsWindowPath(
    (isElectron ? window.location.hash.slice(1) : window.location.pathname).split(/[?#]/)[0] ?? "",
  );

/** Whether this page was loaded as the limits window, and so runs only what limits need. */
export const isLimitsWindowPage = (): boolean => loadedAsLimitsWindow;

/**
 * Shows every account's limits in a window of their own: one of the desktop app's, or a browser
 * tab, and the open one when there is one. `showUsage` runs where no window can open.
 */
export function openLimitsWindow(showUsage: () => void): void {
  if (window.desktopBridge) {
    if (window.desktopBridge.openLimitsWindow) void window.desktopBridge.openLimitsWindow();
    else showUsage();
    return;
  }
  const installedPhoneApp =
    window.matchMedia("(display-mode: standalone)").matches &&
    window.matchMedia("(pointer: coarse)").matches;
  const tab =
    installedPhoneApp || window.parent !== window
      ? null
      : window.open(LIMITS_WINDOW_PATH, LIMITS_TAB_NAME);
  if (tab === null) showUsage();
  else tab.focus();
}
