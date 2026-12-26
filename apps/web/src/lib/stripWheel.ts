/**
 * Lets a plain mouse wheel scroll a row of tabs sideways. Horizontal input scrolls natively, since
 * consuming it keeps Chromium from starting the gesture scroll that swipe navigation tracks.
 */
export function scrollStripByWheel(strip: HTMLElement, onScroll?: () => void): () => void {
  const onWheel = (event: WheelEvent) => {
    if (event.ctrlKey || event.shiftKey || Math.abs(event.deltaX) >= Math.abs(event.deltaY)) return;
    let delta = event.deltaY;
    if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) delta *= 16;
    if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) delta *= strip.clientWidth;
    const isRtl = strip.ownerDocument.defaultView?.getComputedStyle(strip).direction === "rtl";
    const before = strip.scrollLeft;
    strip.scrollLeft += isRtl ? -delta : delta;
    if (strip.scrollLeft === before) return;
    event.preventDefault();
    onScroll?.();
  };
  strip.addEventListener("wheel", onWheel, { passive: false });
  return () => strip.removeEventListener("wheel", onWheel);
}
