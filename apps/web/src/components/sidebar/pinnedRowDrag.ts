import type { SensorPoint } from "../Sidebar.pointer";

/** Marks a pinned session's list item with its key, so a drag finds the places between them. */
const ROW = "data-pinned-row";
const LIFTED = "data-pin-lifted";
/** The lifted copy, which lies under the pointer. */
export const PINNED_ROW_COPY = "data-pin-copy";

const COPY_INSET_PX = 8;
/** How near the list's upper or lower edge a drag scrolls it, and how fast at most. */
const SCROLL_EDGE_PX = 32;
const SCROLL_STEP_PX = 10;

/** The pinned row whose place a drag to `y` takes, and where the line shows. Null: no change. */
export function pinnedDropAt(
  rows: ReadonlyArray<{ readonly key: string; readonly top: number; readonly bottom: number }>,
  key: string,
  y: number,
): { readonly over: string; readonly line: number } | null {
  const own = rows.findIndex((row) => row.key === key);
  const first = rows[0];
  const last = rows.at(-1);
  if (own === -1 || !first || !last) return null;
  const reach = first.bottom - first.top;
  if (y < first.top - reach || y > last.bottom + reach) return null;
  const below = rows.findIndex((row) => y < (row.top + row.bottom) / 2);
  const gap = below === -1 ? rows.length : below;
  if (gap === own || gap === own + 1) return null;
  return {
    over: rows[gap > own ? gap - 1 : gap]!.key,
    line: gap === 0 ? first.top : rows[gap - 1]!.bottom,
  };
}

let lifted: {
  row: HTMLElement;
  copy: HTMLElement;
  line: HTMLElement;
  origin: DOMRect;
  /** Where in the row it was taken. */
  grip: number;
  stop: () => void;
} | null = null;
let asked: { over: string; allowed: boolean } | null = null;
let shownAgain = () => {};
let scrolling: { view: Window; frame: number } | null = null;

function stopScrolling() {
  if (scrolling) scrolling.view.cancelAnimationFrame(scrolling.frame);
  scrolling = null;
}

/** Scrolls while the drag rests near an edge, only as far as there are pinned rows to reach. */
function scrollAtEdge(viewport: Element, rows: readonly HTMLElement[], y: number) {
  stopScrolling();
  const view = viewport.ownerDocument.defaultView;
  if (!view) return;
  const { top, bottom } = viewport.getBoundingClientRect();
  const up = top + SCROLL_EDGE_PX - y;
  const down = y - (bottom - SCROLL_EDGE_PX);
  const depth = Math.max(up, down);
  const more =
    up >= down
      ? rows[0]!.getBoundingClientRect().top < top
      : rows.at(-1)!.getBoundingClientRect().bottom > bottom;
  if (depth <= 0 || !more) return;
  const step = Math.ceil((Math.min(depth, SCROLL_EDGE_PX) / SCROLL_EDGE_PX) * SCROLL_STEP_PX);
  // The scroll event shows the drag again, which asks for the next frame.
  const frame = view.requestAnimationFrame(() => viewport.scrollBy(0, up >= down ? -step : step));
  scrolling = { view, frame };
}

export function hidePinnedRowDrag() {
  stopScrolling();
  lifted?.stop();
  lifted?.copy.remove();
  lifted?.line.remove();
  lifted?.row.removeAttribute(LIFTED);
  lifted = null;
  asked = null;
}

function lift(row: HTMLElement, point: SensorPoint) {
  const source = row.querySelector("[data-sidebar-row]");
  if (!source) return;
  const doc = row.ownerDocument;
  const box = source.getBoundingClientRect();
  const copy = doc.createElement("div");
  copy.className =
    "fixed top-0 left-0 z-50 cursor-grabbing overflow-hidden rounded-md border border-sidebar-border bg-sidebar text-sidebar-foreground shadow-lg *:pointer-events-none";
  copy.style.width = `${box.width - COPY_INSET_PX}px`;
  copy.setAttribute(PINNED_ROW_COPY, "");
  copy.setAttribute("aria-hidden", "true");
  const content = source.cloneNode(true) as Element;
  for (const element of [content, ...content.querySelectorAll("*")])
    for (const name of element.getAttributeNames())
      if (name === "id" || name === "tabindex" || name.startsWith("data-sidebar"))
        element.removeAttribute(name);
  copy.append(content);
  const line = doc.createElement("div");
  // Over the copy, which would hide most of it. A border, as contrast themes drop backgrounds.
  line.className =
    "pointer-events-none fixed top-0 left-0 z-50 border-t-3 border-primary [&:not([data-shown])]:hidden";
  line.style.width = `${box.width}px`;
  (row.closest("[data-app-sidebar]") ?? doc.body).append(copy, line);
  row.setAttribute(LIFTED, "");
  const scrolled = () => shownAgain();
  doc.addEventListener("scroll", scrolled, { capture: true, passive: true });
  lifted = {
    row,
    copy,
    line,
    // An ancestor with a transform is where a fixed place counts from.
    origin: copy.getBoundingClientRect(),
    grip: Math.min(Math.max(point.y - box.top, 0), box.height),
    stop: () => doc.removeEventListener("scroll", scrolled, { capture: true }),
  };
}

/**
 * Shows a pinned row's drag inside its list: the row under the pointer and a line where it lands.
 * Returns the row whose place a release at `point` takes.
 */
export function showPinnedRowDrag(
  list: HTMLElement | null,
  key: string,
  point: SensorPoint,
  canTake: (over: string) => boolean,
): string | null {
  const rows = [...(list?.querySelectorAll<HTMLElement>(`[${ROW}]`) ?? [])];
  const own = rows.find((row) => row.getAttribute(ROW) === key);
  if (!own) {
    hidePinnedRowDrag();
    return null;
  }
  if (lifted?.row !== own) {
    hidePinnedRowDrag();
    lift(own, point);
  }
  if (!lifted) return null;
  shownAgain = () => void showPinnedRowDrag(list, key, point, canTake);
  const { copy, line, origin, grip } = lifted;
  const boxes = rows.map((row) => row.getBoundingClientRect());
  const left = own.getBoundingClientRect().left - origin.left;
  copy.style.transform = `translate(${left + COPY_INSET_PX}px, ${point.y - grip - origin.top}px)`;
  const viewport = own.closest('[data-slot="scroll-area-viewport"]');
  if (viewport) scrollAtEdge(viewport, rows, point.y);
  const shownPart = viewport?.getBoundingClientRect();
  const y = shownPart ? Math.min(Math.max(point.y, shownPart.top), shownPart.bottom) : point.y;
  const drop = pinnedDropAt(
    boxes.map(({ top, bottom }, index) => ({ key: rows[index]!.getAttribute(ROW)!, top, bottom })),
    key,
    y,
  );
  if (drop !== null && asked?.over !== drop.over)
    asked = { over: drop.over, allowed: canTake(drop.over) };
  const shown = drop !== null && asked?.allowed === true;
  line.toggleAttribute("data-shown", shown);
  if (!shown) return null;
  const at = drop.line - origin.top - 2;
  line.style.transform = `translate(${left}px, ${at}px)`;
  return drop.over;
}
