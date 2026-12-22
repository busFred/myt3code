import type { LegendListRef } from "@legendapp/list/react";
import { observeResize } from "~/lib/observeResize";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

/**
 * The columns before the timeline's own. The real list sits in the last column and owns scrolling;
 * these show the rows above its viewport, continuing upward from the seam where it starts. They
 * keep no scroll position of their own: one is derived from the list on every change.
 */

/** Kept below each column's rows, to finish a line that the top of the next column cuts. */
const SEAM_OVERLAP_PX = 40;
/** Room under a line's glyphs. */
const LINE_LEADING_PX = 3;
/** Rows kept mounted past each end of a column, like the list's own draw distance. */
const DRAW_DISTANCE_PX = 250;
const ESTIMATED_ROW_HEIGHT_PX = 90;
/** Frames to wait for the list to mount the rows it scrolled to. */
const MAX_SEAM_RETRIES = 60;
/** How long a clicked disclosure stays put while the rows it opens load and measure. */
const DISCLOSURE_HOLD_MS = 1000;

export interface TimelineColumnRange {
  readonly first: number;
  /** Below `first` while the column has no rows. */
  readonly last: number;
}

interface TimelineColumnPlacement extends TimelineColumnRange {
  /** How far the column's last mounted row ends below the column's bottom edge. */
  readonly overhang: number;
}

/** Column 0 is the one beside the list. */
export function placeTimelineColumns({
  rowCount,
  heightOf,
  seamRow,
  seamOffset,
  columnCount,
  columnHeight,
  topInset,
}: {
  readonly rowCount: number;
  readonly heightOf: (index: number) => number;
  /** The row at the top of the list's viewport, and how much of it is above that. */
  readonly seamRow: number;
  readonly seamOffset: number;
  readonly columnCount: number;
  readonly columnHeight: number;
  /** The part of a column's top that the title bar's fade makes unreadable. */
  readonly topInset: number;
}): TimelineColumnPlacement[] {
  const placements: TimelineColumnPlacement[] = [];
  // The thread starts in the list's own column, so nothing comes before it.
  if (rowCount === 0 || (seamRow === 0 && seamOffset <= 0))
    return Array.from({ length: columnCount }, () => ({ first: 0, last: -1, overhang: 0 }));
  let index = seamRow;
  let bottom = heightOf(seamRow) - seamOffset;
  while (index < rowCount - 1 && bottom < SEAM_OVERLAP_PX + DRAW_DISTANCE_PX) {
    index += 1;
    bottom += heightOf(index);
  }
  for (let column = 0; column < columnCount; column += 1) {
    const columnBottom = SEAM_OVERLAP_PX - column * (columnHeight - topInset - SEAM_OVERLAP_PX);
    while (index > 0 && bottom - heightOf(index) >= columnBottom + DRAW_DISTANCE_PX) {
      bottom -= heightOf(index);
      index -= 1;
    }
    let first = index;
    let top = bottom - heightOf(index);
    while (first > 0 && top > columnBottom - columnHeight - DRAW_DISTANCE_PX) {
      first -= 1;
      top -= heightOf(first);
    }
    const empty = bottom <= columnBottom - columnHeight - DRAW_DISTANCE_PX;
    placements.push({
      first,
      last: empty ? first - 1 : index,
      overhang: bottom - columnBottom,
    });
  }
  return placements;
}

const NO_RANGES: ReadonlyArray<TimelineColumnRange> = [];

const sameRanges = (a: ReadonlyArray<TimelineColumnRange>, b: ReadonlyArray<TimelineColumnRange>) =>
  a.length === b.length &&
  a.every((range, index) => range.first === b[index]?.first && range.last === b[index]?.last);

/** How far past `y` the text line it cuts through goes; 0 between lines and outside text. */
function cutLineRemainder(scrollNode: HTMLElement, x: number, y: number): number {
  const doc = scrollNode.ownerDocument;
  const position = doc.caretPositionFromPoint?.(x, y);
  const fallback = position ? null : doc.caretRangeFromPoint?.(x, y);
  const node = position?.offsetNode ?? fallback?.startContainer;
  if (!node || node.nodeType !== Node.TEXT_NODE || !scrollNode.contains(node)) return 0;
  const range = doc.createRange();
  range.setStart(node, position?.offset ?? fallback?.startOffset ?? 0);
  range.collapse(true);
  const line = range.getBoundingClientRect();
  return line.top < y - 1 && line.bottom > y + 1 ? line.bottom - y : 0;
}

interface TimelineColumnsLayout {
  readonly rows: ReadonlyArray<MessagesTimelineRow>;
  readonly columnCount: number;
  readonly columnWidth: number;
  /** From one column's start edge to the next one's. */
  readonly columnStride: number;
}

/** Follows one mounted list, outside React: scrolling renders only when a column's rows change. */
export function createTimelineColumns(onScrollBack: () => void) {
  let list: LegendListRef | null = null;
  let scrollNode: HTMLElement | null = null;
  let root: HTMLElement | null = null;
  let layout: TimelineColumnsLayout = { rows: [], columnCount: 0, columnWidth: 0, columnStride: 0 };
  let ranges = NO_RANGES;
  let frame: number | null = null;
  let seamRetries = 0;
  let rendering = false;
  let hold: { readonly element: Element; readonly top: number; readonly until: number } | null =
    null;
  const heights = new Map<string, number>();
  const rowIds = new WeakMap<Element, string>();
  const listeners = new Set<() => void>();

  const heightOf = (index: number) => {
    const row = layout.rows[index];
    if (!row) return 0;
    return heights.get(row.id) ?? list?.getState().sizeAtIndex(index) ?? ESTIMATED_ROW_HEIGHT_PX;
  };

  /** Where the list's viewport starts, in rows. The DOM leads the list's cached positions. */
  const findSeam = (viewportTop: number) => {
    const state = list?.getState();
    const { rows } = layout;
    if (!state || state.data !== rows || rows.length === 0) return null;
    const rectOf = (index: number) => {
      const element: HTMLElement | null | undefined = state.elementAtIndex(index);
      const shown = element?.querySelector<HTMLElement>("[data-timeline-row-id]");
      return element && shown?.dataset.timelineRowId === rows[index]?.id
        ? element.getBoundingClientRect()
        : null;
    };
    let index = Math.max(0, Math.min(state.start, rows.length - 1));
    let rect = rectOf(index);
    while (rect && rect.top > viewportTop && index > 0) rect = rectOf((index -= 1));
    while (rect && rect.bottom <= viewportTop && index < rows.length - 1)
      rect = rectOf((index += 1));
    return rect ? { row: index, offset: viewportTop - rect.top } : null;
  };

  const sync = () => {
    if (!scrollNode || !root || layout.columnCount === 0 || layout.rows.length === 0) return;
    const viewportHeight = scrollNode.clientHeight;
    root.style.setProperty("--timeline-column-height", `${viewportHeight}px`);
    const topInset = root.querySelector<HTMLElement>("[data-top-inset]")?.offsetHeight ?? 0;
    const viewportTop = scrollNode.getBoundingClientRect().top + topInset;
    const seam = findSeam(viewportTop);
    // The list has not mounted the rows it scrolled to yet; its next layout calls back.
    if (!seam) {
      seamRetries += 1;
      if (seamRetries <= MAX_SEAM_RETRIES) schedule();
      return;
    }
    seamRetries = 0;
    const columns = [...root.querySelectorAll<HTMLElement>("[data-timeline-column]")];
    const placements = placeTimelineColumns({
      rowCount: layout.rows.length,
      heightOf,
      seamRow: seam.row,
      seamOffset: seam.offset,
      columnCount: layout.columnCount,
      columnHeight: columns[0]?.clientHeight ?? viewportHeight,
      topInset,
    });
    if (!sameRanges(placements, ranges)) {
      ranges = placements.map(({ first, last }) => ({ first, last }));
      rendering = true;
      for (const listener of listeners) listener();
      return;
    }
    for (const column of columns) {
      const placement = placements[Number(column.dataset.timelineColumn)];
      const stack = column.firstElementChild;
      if (placement && stack instanceof HTMLElement)
        stack.style.transform = `translateY(${placement.overhang}px)`;
    }
    for (const column of columns) {
      const box = column.getBoundingClientRect();
      const direction = getComputedStyle(column).direction === "rtl" ? -1 : 1;
      const nextCenter = box.left + box.width / 2 + direction * layout.columnStride;
      const repeated = cutLineRemainder(scrollNode, nextCenter, viewportTop);
      // The bottom is hidden, not moved, so the rows still scroll smoothly.
      const hidden =
        repeated === 0
          ? SEAM_OVERLAP_PX
          : Math.max(0, SEAM_OVERLAP_PX - repeated - LINE_LEADING_PX);
      column.style.clipPath = `inset(0 0 ${hidden}px 0)`;
    }
    if (!hold) return;
    if (performance.now() > hold.until || !hold.element.isConnected) {
      hold = null;
      return;
    }
    const moved = hold.element.getBoundingClientRect().top - hold.top;
    if (Math.abs(moved) < 1) return;
    if (moved < 0) onScrollBack();
    const before = scrollNode.scrollTop;
    scrollNode.scrollTop += moved;
    if (scrollNode.scrollTop !== before) schedule();
  };
  const schedule = () => {
    frame ??= requestAnimationFrame(() => {
      frame = null;
      sync();
    });
  };
  const onScroll = () => {
    sync();
    // The list lays out the rows this scroll reached after its own listener ran.
    schedule();
  };
  const releaseHold = () => {
    hold = null;
  };
  let syncQueued = false;
  // Rows that resize together place the columns once, still before paint.
  const queueSync = () => {
    if (syncQueued) return;
    syncQueued = true;
    queueMicrotask(() => {
      syncQueued = false;
      sync();
    });
  };

  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    ranges: () => ranges,
    /** Called as the list mounts; the cleanup runs as it goes away. */
    attachList: (nextList: LegendListRef, node: HTMLElement) => {
      list = nextList;
      scrollNode = node;
      const stopSizes = nextList.getState().listen("totalSize", schedule);
      const stopViewportSize = observeResize(node, queueSync);
      node.addEventListener("scroll", onScroll, { passive: true });
      node.addEventListener("pointerdown", releaseHold, { passive: true });
      node.addEventListener("wheel", releaseHold, { passive: true });
      node.addEventListener("touchmove", releaseHold, { passive: true });
      return () => {
        stopSizes();
        stopViewportSize();
        node.removeEventListener("scroll", onScroll);
        node.removeEventListener("pointerdown", releaseHold);
        node.removeEventListener("wheel", releaseHold);
        node.removeEventListener("touchmove", releaseHold);
        if (frame !== null) cancelAnimationFrame(frame);
        frame = null;
        if (list === nextList) list = scrollNode = null;
      };
    },
    /** A row's height in the list, for a stand-in; undefined until the list has shown it. */
    heightInList: (rowId: string) => list?.getState().sizes.get(rowId),
    attachRoot: (element: HTMLElement | null) => {
      root = element;
    },
    attachRow: (rowId: string) => (element: HTMLElement | null) => {
      if (!element) return;
      rowIds.set(element, rowId);
      return observeResize(element, ([entry]) => {
        const height = entry?.borderBoxSize[0]?.blockSize;
        // A detached row reports no size.
        if (height === undefined || !element.isConnected || heights.get(rowId) === height) return;
        heights.set(rowId, height);
        queueSync();
      });
    },
    /** After each commit, before paint: measures the rows it mounted and places the columns. */
    committed: (next: TimelineColumnsLayout) => {
      const previous = layout;
      layout = next;
      if (next.columnWidth !== previous.columnWidth) heights.clear();
      let moved =
        rendering ||
        next.columnCount !== previous.columnCount ||
        next.columnStride !== previous.columnStride ||
        // Rows came or went above a column, so its range now names other rows.
        ranges.some(
          ({ first, last }) =>
            next.rows[first]?.id !== previous.rows[first]?.id ||
            next.rows[last]?.id !== previous.rows[last]?.id,
        );
      rendering = false;
      for (const row of root?.querySelectorAll("[data-timeline-column-row]") ?? []) {
        const id = rowIds.get(row);
        if (id === undefined || heights.has(id)) continue;
        heights.set(id, row.getBoundingClientRect().height);
        moved = true;
      }
      // Text streaming into the last row must not force a layout on every chunk.
      if (moved) sync();
      else schedule();
    },
    /**
     * Rows hang from the seam below them, so opening one would push its header up. Keeps a
     * disclosure clicked in one of these columns under the pointer instead.
     */
    holdDisclosure: (target: EventTarget) => {
      const element =
        target instanceof Element ? target.closest("[aria-expanded]:not([aria-haspopup])") : null;
      hold = element && {
        element,
        top: element.getBoundingClientRect().top,
        until: performance.now() + DISCLOSURE_HOLD_MS,
      };
    },
    isHoldingDisclosure: () => hold !== null && performance.now() <= hold.until,
  };
}
export type TimelineColumnsController = ReturnType<typeof createTimelineColumns>;
