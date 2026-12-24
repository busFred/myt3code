import {
  MIN_LIMITS_WINDOW_SIZE,
  type DesktopWindowBounds,
} from "../settings/DesktopAppSettings.ts";

export const LIMITS_WINDOW_PATH = "/limits-window";
export const LIMITS_WINDOW_SIZE = { width: 560, height: 320 } as const;

/** The window as tall as its page, up to the screen, and moved up when it would leave it. */
export function fittedLimitsBounds(
  bounds: DesktopWindowBounds,
  pageHeight: number,
  screen: DesktopWindowBounds,
): DesktopWindowBounds {
  const height = Math.min(
    Math.max(Math.ceil(pageHeight), MIN_LIMITS_WINDOW_SIZE.height),
    screen.height,
  );
  return {
    ...bounds,
    y: Math.max(screen.y, Math.min(bounds.y, screen.y + screen.height - height)),
    height,
  };
}
