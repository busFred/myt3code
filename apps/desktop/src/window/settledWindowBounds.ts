import type { DesktopWindowBounds } from "../settings/DesktopAppSettings.ts";

/**
 * The bounds to save for a window. At a display scale like 125 % a window reads back up to 2 px
 * off what it was given, so saving that would change the window a little on every restart.
 */
export function settledWindowBounds(
  actual: DesktopWindowBounds,
  requested: Partial<DesktopWindowBounds>,
): DesktopWindowBounds {
  const settle = (key: keyof DesktopWindowBounds) => {
    const given = requested[key];
    return given !== undefined && Math.abs(actual[key] - given) <= 2 ? given : actual[key];
  };
  return {
    x: settle("x"),
    y: settle("y"),
    width: settle("width"),
    height: settle("height"),
  };
}
