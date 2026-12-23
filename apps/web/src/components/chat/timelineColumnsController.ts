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
/** A column takes its next rows only once fewer pixels than this are left past its ends. */
const REDRAW_DISTANCE_PX = 60;
const ESTIMATED_ROW_HEIGHT_PX = 90;
/** How much more of a page another column must show before the page moves there and reloads. */
const PAGE_MOVE_RATIO = 1.5;
/** The list's own column; the ones before it count up from 0. */
export const LIST_COLUMN = -1;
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

/**
 * The column a row at `top` to `bottom` runs in, measured from the top of the list's viewport: the
 * one that shows most of it, or `current` until another shows clearly more.
 */
export function columnShowingMost(
  { top, bottom }: { readonly top: number; readonly bottom: number },
  {
    listHeight,
    columnHeight,
    columnCount,
  }: { readonly listHeight: number; readonly columnHeight: number; readonly columnCount: number },
  current = LIST_COLUMN,
): number {
  const shownIn = (column: number) => {
    const start = column === LIST_COLUMN ? 0 : -(column + 1) * columnHeight;
    const end = column === LIST_COLUMN ? listHeight : -column * columnHeight;
    return Math.min(bottom, end) - Math.max(top, start);
  };
  if (top >= 0) return LIST_COLUMN;
  let best = Math.min(columnCount - 1, Math.max(LIST_COLUMN, Math.floor(-bottom / columnHeight)));
  for (let column = best + 1; column < columnCount; column += 1)
    if (shownIn(column) > shownIn(best)) best = column;
  const shown = current < columnCount ? shownIn(current) : 0;
  return shown > 0 && shown * PAGE_MOVE_RATIO >= shownIn(best) ? current : best;
}

/** Column 0 is the one beside the list. */
function placeTimelineColumns({
  rowCount,
  heightOf,
  seamRow,
  seamOffset,
  columnCount,
  columnHeight,
  topInset,
  previous = [],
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
  /** The rows each column has now, kept while they still fill it. */
  readonly previous?: ReadonlyArray<TimelineColumnRange>;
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
    const columnTop = columnBottom - columnHeight;
    const empty = bottom <= columnTop - DRAW_DISTANCE_PX;
    const kept = previous[column];
    if (!empty && kept && kept.first <= kept.last && kept.last < rowCount) {
      let keptBottom = bottom;
      for (let row = index; row < kept.last; row += 1) keptBottom += heightOf(row + 1);
      for (let row = index; row > kept.last; row -= 1) keptBottom -= heightOf(row);
      let keptTop = keptBottom;
      for (let row = kept.last; row >= kept.first; row -= 1) keptTop -= heightOf(row);
      if (
        (kept.first === 0 || keptTop <= columnTop - REDRAW_DISTANCE_PX) &&
        (kept.last === rowCount - 1 || keptBottom >= columnBottom + REDRAW_DISTANCE_PX) &&
        keptTop + heightOf(kept.first) >= columnTop - 2 * DRAW_DISTANCE_PX &&
        keptBottom - heightOf(kept.last) <= columnBottom + 2 * DRAW_DISTANCE_PX
      ) {
        placements.push({
          first: kept.first,
          last: kept.last,
          overhang: keptBottom - columnBottom,
        });
        continue;
      }
    }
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
  let pageColumns: ReadonlyMap<string, number> = new Map();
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

  /** Which one column runs each interactive page that several may have mounted. */
  const placePages = (
    seam: { readonly row: number; readonly offset: number },
    placements: ReadonlyArray<TimelineColumnRange>,
    windows: Parameters<typeof columnShowingMost>[1],
  ) => {
    const { rows } = layout;
    const next = new Map<string, number>();
    const place = (index: number, top: number) => {
      const row = rows[index];
      if (row?.kind !== "html-render") return;
      const rect = { top, bottom: top + heightOf(index) };
      next.set(row.id, columnShowingMost(rect, windows, pageColumns.get(row.id)));
    };
    const shown = placements.filter(({ first, last }) => first <= last);
    const first = Math.min(seam.row, ...shown.map((range) => range.first));
    let top = -seam.offset;
    for (let index = seam.row; ; index -= 1) {
      place(index, top);
      if (index <= first) break;
      top -= heightOf(index - 1);
    }
    const moved =
      next.size !== pageColumns.size ||
      [...next].some(([rowId, column]) => pageColumns.get(rowId) !== column);
    if (moved) pageColumns = next;
    return moved;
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
    const columnHeight = columns[0]?.clientHeight ?? viewportHeight;
    const placements = placeTimelineColumns({
      rowCount: layout.rows.length,
      heightOf,
      seamRow: seam.row,
      seamOffset: seam.offset,
      columnCount: layout.columnCount,
      columnHeight,
      topInset,
      previous: ranges,
    });
    const pagesMoved = placePages(seam, placements, {
      listHeight: viewportHeight - topInset,
      columnHeight: Math.max(1, columnHeight - topInset - SEAM_OVERLAP_PX),
      columnCount: layout.columnCount,
    });
    if (!sameRanges(placements, ranges)) {
      ranges = placements.map(({ first, last }) => ({ first, last }));
      rendering = true;
      for (const listener of listeners) listener();
      return;
    }
    if (pagesMoved) for (const listener of listeners) listener();
    const direction = getComputedStyle(root).direction === "rtl" ? -1 : 1;
    const nextCenters = columns.map((column) => {
      const box = column.getBoundingClientRect();
      return box.left + box.width / 2 + direction * layout.columnStride;
    });
    for (const column of columns) {
      const placement = placements[Number(column.dataset.timelineColumn)];
      const stack = column.firstElementChild;
      if (placement && stack instanceof HTMLElement)
        stack.style.transform = `translateY(${placement.overhang}px)`;
    }
    for (const [index, column] of columns.entries()) {
      const repeated = cutLineRemainder(scrollNode, nextCenters[index]!, viewportTop);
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
    runsPage: (rowId: string, column: number) => (pageColumns.get(rowId) ?? LIST_COLUMN) === column,
    /** Called as the list mounts; the cleanup runs as it goes away. */
    attachList: (nextList: LegendListRef, node: HTMLElement) => {
      list = nextList;
      scrollNode = node;
      const stopSizes = nextList.getState().listen("totalSize", schedule);
      const stopViewportSize = observeResize(node, queueSync);
      // Runs later in the same frame, once the list has laid out the rows this scroll reached.
      node.addEventListener("scroll", schedule, { passive: true });
      node.addEventListener("pointerdown", releaseHold, { passive: true });
      node.addEventListener("wheel", releaseHold, { passive: true });
      node.addEventListener("touchmove", releaseHold, { passive: true });
      return () => {
        stopSizes();
        stopViewportSize();
        node.removeEventListener("scroll", schedule);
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
