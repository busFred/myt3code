import * as Schema from "effect/Schema";
import { useLayoutEffect, useState } from "react";

import { readLocalStorageValue, writeLocalStorageValue } from "../hooks/useLocalStorage";
import { observeResize } from "../lib/observeResize";

const FITTED_KEY = "t3code:limits-window-fitted-height";
const FittedHeight = Schema.NullOr(Schema.Finite);
/** What a window reads back can be this far off at a display scale like 125 %. */
const ROUNDING = 2;
/** Lines come in one machine after the other; the window gets lower only once they are there. */
const SHRINK_AFTER_MS = 1_000;

/**
 * Keeps the desktop window as tall as its page until the user picks a height: then its height is
 * no longer the one it was given last. Returns a ref for the part that scrolls and one for its
 * content.
 */
export function useFittedHeight(ready: boolean) {
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const [content, setContent] = useState<HTMLElement | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sizes the native window by the measured page
  useLayoutEffect(() => {
    const fit = window.desktopBridge?.fitLimitsWindow;
    if (!ready || !fit || !scroller || !content) return;
    let timer: number | undefined;
    let width = window.innerWidth;
    const settle = () =>
      window.setTimeout(() => {
        writeLocalStorageValue(FITTED_KEY, window.innerHeight, null, FittedHeight);
      }, 200);
    const measure = (mayShrink: boolean) => {
      window.clearTimeout(timer);
      // A new width wraps the lines another way, and the user is still dragging the edge.
      if (window.innerWidth !== width) {
        width = window.innerWidth;
        return;
      }
      const last = readLocalStorageValue(FITTED_KEY, null, FittedHeight);
      if (last !== null && Math.abs(window.innerHeight - last) > ROUNDING) return;
      const wanted = window.innerHeight - scroller.clientHeight + content.offsetHeight;
      const missing = wanted - window.innerHeight;
      if (Math.abs(missing) <= ROUNDING) return void settle();
      if (missing < 0 && !mayShrink) {
        timer = window.setTimeout(() => measure(true), SHRINK_AFTER_MS);
        return;
      }
      void fit(wanted).then(settle);
    };
    const stop = observeResize(content, () => measure(false));
    return () => {
      window.clearTimeout(timer);
      stop();
    };
  }, [ready, scroller, content]);
  return [setScroller, setContent] as const;
}
