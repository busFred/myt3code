import { listenInAppWindows } from "~/lib/appWindows";
import { eventDocument, isElementOfAnyWindow } from "~/lib/ownerWindow";

const REST_MS = 700;
/** The pointer rests while it stays this near. */
const REST_PX = 6;
const WINDOW_MARGIN_PX = 24;
/** Below this the larger one would show nothing more. */
const MIN_GAIN = 1.1;

interface PreviewSource {
  readonly src: string;
  readonly width: number;
  readonly height: number;
  readonly release?: () => void;
}

/** For what is no picture file, such as a drawn diagram. */
const drawnSources = new WeakMap<Element, () => PreviewSource | null>();

/**
 * Marks something that shows larger while the pointer rests on it. The value can name a sharper
 * source than the picture inside it.
 */
export const hoverPreviewProps = (src?: string | null) =>
  ({ "data-hover-preview": src ?? "" }) as const;

export function setHoverPreviewSource(element: Element, read: () => PreviewSource | null) {
  drawnSources.set(element, read);
}

interface Hover {
  readonly trigger: HTMLElement;
  readonly view: Window;
  x: number;
  y: number;
  timer: number;
  preview: HTMLElement | null;
  release: (() => void) | undefined;
}

let hover: Hover | null = null;

function close() {
  if (!hover) return;
  hover.view.clearTimeout(hover.timer);
  hover.preview?.remove();
  hover.release?.();
  hover = null;
}

async function readPicture(trigger: HTMLElement): Promise<PreviewSource | null> {
  const image = trigger.matches("img")
    ? (trigger as HTMLImageElement)
    : trigger.querySelector<HTMLImageElement>("img");
  for (const src of [trigger.dataset.hoverPreview, image?.currentSrc]) {
    if (!src) continue;
    const loaded = new Image();
    loaded.src = src;
    try {
      await loaded.decode();
    } catch {
      // A browser can't show every format; the picture in the chat is then a decoded copy.
      continue;
    }
    if (loaded.naturalWidth > 0)
      return { src, width: loaded.naturalWidth, height: loaded.naturalHeight };
  }
  return null;
}

/** What of the trigger is on screen: a column, a scrolled box or its own frame can cut it. */
function shownBox(element: Element) {
  let { left, top, right, bottom } = element.getBoundingClientRect();
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    if (getComputedStyle(parent).overflow === "visible") continue;
    const box = parent.getBoundingClientRect();
    left = Math.max(left, box.left);
    top = Math.max(top, box.top);
    right = Math.min(right, box.right);
    bottom = Math.min(bottom, box.bottom);
  }
  return { left, top, width: right - left, height: bottom - top };
}

async function open(at: Hover) {
  const drawn = drawnSources.get(at.trigger);
  const source = drawn ? drawn() : await readPicture(at.trigger);
  if (!source) return;
  if (hover !== at || !at.trigger.isConnected || source.width === 0 || source.height === 0) {
    source.release?.();
    return;
  }
  const { view } = at;
  const scale = Math.min(
    1,
    (view.innerWidth - 2 * WINDOW_MARGIN_PX) / source.width,
    (view.innerHeight - 2 * WINDOW_MARGIN_PX) / source.height,
  );
  const [width, height] = [source.width * scale, source.height * scale];
  const picture = at.trigger.querySelector("img,svg") ?? at.trigger;
  const shown = shownBox(picture);
  if (width < shown.width * MIN_GAIN && height < shown.height * MIN_GAIN) {
    source.release?.();
    return;
  }
  const place = (middle: number, size: number, room: number) =>
    Math.min(Math.max(middle - size / 2, WINDOW_MARGIN_PX), room - WINDOW_MARGIN_PX - size);
  const preview = view.document.createElement("div");
  preview.setAttribute("aria-hidden", "true");
  preview.dataset.hoverPreviewOpen = "";
  preview.className =
    "fixed z-[150] cursor-zoom-in overflow-hidden rounded-lg bg-background shadow-2xl ring-1 ring-border [-webkit-app-region:no-drag]";
  preview.style.left = `${place(shown.left + shown.width / 2, width, view.innerWidth)}px`;
  preview.style.top = `${place(shown.top + shown.height / 2, height, view.innerHeight)}px`;
  preview.style.width = `${width}px`;
  preview.style.height = `${height}px`;
  const image = view.document.createElement("img");
  image.src = source.src;
  image.alt = "";
  image.className = "block size-full";
  preview.append(image);
  view.document.body.append(preview);
  at.preview = preview;
  at.release = source.release;
}

function onPointerMove(event: Event) {
  const { pointerType, buttons, clientX, clientY, target } = event as PointerEvent;
  if (pointerType === "touch" || !isElementOfAnyWindow(target)) return;
  if (hover?.preview?.contains(target)) return;
  const trigger = target.closest<HTMLElement>("[data-hover-preview]");
  if (hover && hover.trigger === trigger) {
    if (hover.preview || Math.hypot(clientX - hover.x, clientY - hover.y) <= REST_PX) return;
  }
  close();
  if (!trigger || buttons !== 0) return;
  const view = eventDocument(event).defaultView ?? window;
  const next: Hover = {
    trigger,
    view,
    x: clientX,
    y: clientY,
    timer: view.setTimeout(() => void open(next), REST_MS),
    preview: null,
    release: undefined,
  };
  hover = next;
}

if (typeof window !== "undefined") {
  const options = { capture: true, passive: true };
  listenInAppWindows("pointermove", onPointerMove, options);
  for (const type of ["wheel", "scroll", "resize", "contextmenu", "dragstart"])
    listenInAppWindows(type, close, options);
  // Not a field that loses the focus, which a press on the preview does as well.
  listenInAppWindows(
    "blur",
    (event) => {
      if (event.target === event.currentTarget) close();
    },
    options,
  );
  // Leaving the window sends no move.
  listenInAppWindows(
    "pointerout",
    (event) => {
      if ((event as PointerEvent).relatedTarget === null) close();
    },
    options,
  );
  listenInAppWindows(
    "pointerdown",
    (event) => {
      if (!hover?.preview?.contains(event.target as Node)) close();
    },
    options,
  );
  listenInAppWindows(
    "click",
    (event) => {
      const at = hover;
      if (!at?.preview?.contains(event.target as Node)) return;
      event.stopPropagation();
      close();
      at.trigger.click();
    },
    { capture: true },
  );
  listenInAppWindows(
    "keydown",
    (event) => {
      if ((event as KeyboardEvent).key !== "Escape" || !hover?.preview) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    },
    { capture: true },
  );
}
