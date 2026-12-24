import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { type RefObject, useEffect, useEffectEvent, useSyncExternalStore } from "react";

import type { ChatPaneDrop, PaneTab } from "../../chatPaneLayout.logic";
import { isElectron } from "../../env";
import { eventDocument } from "../../lib/ownerWindow";
import { paneViewsByUse } from "../../threadPopoutStore";
import { loadedVscodeLayout } from "../../vscodeLayout";
import { type SensorPoint, SidebarPointerSensor } from "../Sidebar.pointer";
import type { ThreadContextDropRef } from "./threadContextDrop.logic";

export const THREAD_CONTEXT_DROP_EVENT = "t3-thread-context-drop";

export function useThreadContextDrop(
  targetRef: RefObject<EventTarget | null>,
  environmentId: EnvironmentId,
  targetKey: string,
  onDrop: (refs: ReadonlyArray<ThreadContextDropRef>, isActive: () => boolean) => void,
) {
  const handleDrop = useEffectEvent(onDrop);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes the target element to thread-context drop events and marks old drops inactive
  useEffect(() => {
    const target = targetRef.current;
    if (!target) return;
    let active = true;
    const listener = (event: Event) =>
      handleDrop((event as CustomEvent<ReadonlyArray<ThreadContextDropRef>>).detail, () => active);
    target.addEventListener(THREAD_CONTEXT_DROP_EVENT, listener);
    return () => {
      active = false;
      target.removeEventListener(THREAD_CONTEXT_DROP_EVENT, listener);
    };
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A new environment or target ends the previous listener, so isActive reports false to drops still in flight for it.
    environmentId,
    targetKey,
    targetRef,
  ]);
}

const DROP_TARGET_ATTRIBUTE = "data-thread-context-drop";
const DROP_OVER_ATTRIBUTE = "data-thread-context-over";
export const NEW_WINDOW_SPOT_ATTRIBUTE = "data-new-window-spot";

export interface ThreadContextDragGhost {
  readonly x: number;
  readonly y: number;
  readonly title: string;
  readonly count: number;
  /** The window it is drawn in, which is the one under the pointer. */
  readonly view: Window;
  /** The spot that gives a dragged tab its own window; null when the tab cannot have one. */
  readonly newWindowSpot: "shown" | "over" | null;
}

let ghost: ThreadContextDragGhost | null = null;
const listeners = new Set<() => void>();

function setGhost(next: ThreadContextDragGhost | null) {
  if (ghost === next) return;
  ghost = next;
  // An embedded page takes the pointer as it enters, so the drag would never hear its release.
  document.documentElement.toggleAttribute("data-tab-drag", next !== null);
  for (const listener of listeners) listener();
}

export function useThreadContextDragGhost(): ThreadContextDragGhost | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => ghost,
    () => null,
  );
}

type Point = { readonly x: number; readonly y: number };
type DropMarker = { element: HTMLElement; attribute: string; value: string };
type DropTarget =
  | { marker: DropMarker; pane: ChatPaneDrop }
  | { marker: DropMarker; composer: HTMLElement };

let over: DropMarker | null = null;

function setDropMarker(next: DropMarker | null) {
  if (
    next?.element === over?.element &&
    next?.attribute === over?.attribute &&
    next?.value === over?.value
  )
    return;
  over?.element.removeAttribute(over.attribute);
  next?.element.setAttribute(next.attribute, next.value);
  over = next;
}

/** A place in one window, in that window's own coordinates. */
interface WindowPoint extends Point {
  readonly view: Window;
}

const isInside = ({ view, x, y }: WindowPoint) =>
  x >= 0 && y >= 0 && x <= view.innerWidth && y <= view.innerHeight;

/** Where a point of the screen is in `view`, whose page can be zoomed and have a native frame. */
function pointInWindow(view: Window, { screenX, screenY }: SensorPoint): WindowPoint {
  const zoom = window.desktopBridge?.getWindowZoomFactor?.() ?? 1;
  const side = Math.max(0, (view.outerWidth - view.innerWidth * zoom) / 2);
  const top = Math.max(0, view.outerHeight - view.innerHeight * zoom - side);
  return {
    view,
    x: (screenX - view.screenX - side) / zoom,
    y: (screenY - view.screenY - top) / zoom,
  };
}

/**
 * The window under the pointer. The pointer's events go to the window its drag began in, which is
 * also the one used last, so it is in front of any other. Null outside every window.
 */
function windowAt(
  source: Window,
  point: SensorPoint,
  isShown: (view: Window) => boolean,
): WindowPoint | null {
  const own = { view: source, x: point.x, y: point.y };
  if (isInside(own)) return own;
  if (loadedVscodeLayout()?.windowPositionsKnown() === false) return null;
  return (
    paneViewsByUse()
      .filter((view) => view !== source && isShown(view))
      .map((view) => pointInWindow(view, point))
      .find(isInside) ?? null
  );
}

const LANDING_MS = 250;
/** Where a new window holds the pointer that dropped its tab: over its title bar. */
const NEW_WINDOW_GRIP = { x: 60, y: 15 };
/** The size the desktop app gives a new window, to center one over the window it comes from. */
const NEW_WINDOW_SIZE = { width: 1080, height: 800 };
const NEW_WINDOW_STEP = 24;

function isOverNewWindowSpot({ view, x, y }: WindowPoint): boolean {
  const spot = view.document.querySelector(`[${NEW_WINDOW_SPOT_ATTRIBUTE}]`);
  if (!spot) return false;
  const { left, right, top, bottom } = spot.getBoundingClientRect();
  return x >= left && x <= right && y >= top && y <= bottom;
}

/** Over the middle of `view`, a step further for each window that is already open. */
function newWindowPlace(view: Window) {
  const step = ((paneViewsByUse().length - 1) % 4) * NEW_WINDOW_STEP;
  return {
    x: view.screenX + (view.outerWidth - NEW_WINDOW_SIZE.width) / 2 + step,
    y: view.screenY + (view.outerHeight - NEW_WINDOW_SIZE.height) / 2 + step,
  };
}

/**
 * Where the window positions are unknown, the released pointer still enters the window under it,
 * and that window says where. Null when none hears it.
 */
function windowPointerLandsIn(source: Window): Promise<WindowPoint | null> {
  const views = paneViewsByUse().filter((view) => view !== source);
  if (views.length === 0) return Promise.resolve(null);
  return new Promise((resolve) => {
    const finish = (point: WindowPoint | null) => {
      window.clearTimeout(timer);
      for (const stop of stops) stop();
      resolve(point);
    };
    const timer = window.setTimeout(() => finish(null), LANDING_MS);
    const stops = views.map((view) => {
      const onPointer = (event: PointerEvent) =>
        finish({ view, x: event.clientX, y: event.clientY });
      view.document.addEventListener("pointerover", onPointer, true);
      view.document.addEventListener("pointermove", onPointer, true);
      return () => {
        view.document.removeEventListener("pointerover", onPointer, true);
        view.document.removeEventListener("pointermove", onPointer, true);
      };
    });
  });
}

function findDropTarget(
  point: WindowPoint,
  onPane: boolean,
  onComposer: boolean,
): DropTarget | null {
  // A live desktop page is drawn in its own layer over its group, so look under it.
  const element = point.view.document
    .elementsFromPoint(point.x, point.y)
    .find((entry) => entry.closest("[data-preview-viewport]") === null);
  const composer = onComposer ? element?.closest<HTMLElement>(`[${DROP_TARGET_ATTRIBUTE}]`) : null;
  const composerDrop = composer
    ? { composer, marker: { element: composer, attribute: DROP_OVER_ATTRIBUTE, value: "true" } }
    : null;
  const pane = onPane ? element?.closest<HTMLElement>("[data-chat-pane]") : null;
  if (!pane || pane.closest("[inert]")) return composerDrop;
  const paneId = Number(pane.dataset.chatPane);
  const tabBar = composer ? null : element?.closest("[data-chat-pane-tab-bar]");
  if (tabBar) {
    const tabs = Array.from(tabBar.querySelectorAll<HTMLElement>("[data-chat-pane-tab]"));
    const rtl = getComputedStyle(tabBar).direction === "rtl";
    const index = tabs.findIndex((tab) => {
      const { left, width } = tab.getBoundingClientRect();
      return rtl ? point.x > left + width / 2 : point.x < left + width / 2;
    });
    const tab = index === -1 ? tabs.at(-1) : tabs[index];
    if (tab) {
      return {
        pane: { paneId, index: index === -1 ? tabs.length : index },
        marker: {
          element: tab,
          attribute: "data-chat-pane-insert",
          value: index === -1 ? "after" : "before",
        },
      };
    }
    return {
      pane: { paneId },
      marker: { element: pane, attribute: "data-chat-pane-drop", value: "center" },
    };
  }
  const rect = pane.getBoundingClientRect();
  const x = (point.x - rect.left) / rect.width;
  const y = (point.y - rect.top) / rect.height;
  const distances = { left: x, right: 1 - x, up: y, down: 1 - y };
  const [edge] = (["left", "right", "up", "down"] as const)
    .filter((direction) => {
      const span = direction === "left" || direction === "right" ? rect.width : rect.height;
      const threshold = composer ? Math.max(0.1, 24 / span) : 0.25;
      return distances[direction] < threshold;
    })
    .sort((a, b) => distances[a] - distances[b]);
  if (edge === undefined && composerDrop) return composerDrop;
  return {
    pane: edge === undefined ? { paneId } : { paneId, direction: edge },
    marker: { element: pane, attribute: "data-chat-pane-drop", value: edge ?? "center" },
  };
}

function moveDrag(
  point: WindowPoint,
  label: { title: string; count: number },
  /** What a group would open, when it takes the drag. */
  tab: PaneTab | null,
  onComposer: boolean,
  newWindowSpot: ThreadContextDragGhost["newWindowSpot"] = null,
) {
  const target = newWindowSpot === "over" ? null : findDropTarget(point, tab !== null, onComposer);
  const refused =
    tab !== null &&
    target !== null &&
    "pane" in target &&
    loadedVscodeLayout()?.hasRoomForDrop(tab, target.pane) === false;
  setDropMarker(refused ? null : (target?.marker ?? null));
  setGhost({ x: point.x, y: point.y, view: point.view, newWindowSpot, ...label });
}

export function moveThreadContextDrag(
  point: Point,
  label: { title: string; count: number },
  paneThread: ScopedThreadRef | null = null,
) {
  const tab = paneThread && ({ kind: "server", threadRef: paneThread } as const);
  moveDrag({ ...point, view: window }, label, tab, true);
}

export function endThreadContextDrag() {
  setDropMarker(null);
  setGhost(null);
}

export function dropThreadContext(
  point: Point,
  threads: ReadonlyArray<ThreadContextDropRef>,
  onPane = false,
): boolean {
  const threadRef = threads[0];
  if (!threadRef) return false;
  return dropThreads({ ...point, view: window }, threads, onPane && threads.length === 1);
}

function dropThreads(
  point: WindowPoint,
  threads: ReadonlyArray<ThreadContextDropRef>,
  onPane: boolean,
): boolean {
  const threadRef = threads[0];
  const target = findDropTarget(point, onPane, true);
  if (!threadRef || !target) return false;
  if ("composer" in target) {
    target.composer.dispatchEvent(new CustomEvent(THREAD_CONTEXT_DROP_EVENT, { detail: threads }));
  } else {
    loadedVscodeLayout()?.dropChatPaneTab({ kind: "server", threadRef }, target.pane);
  }
  return true;
}

function startTabDrag(event: PointerEvent, target: PaneTab, title: string, fromSidebar: boolean) {
  if (!event.isPrimary || event.button !== 0 || event.pointerType === "touch") return;
  const source = eventDocument(event).defaultView ?? window;
  const label = { title, count: 1 };
  let mainShown = true;
  let canHaveWindow = false;
  const isShown = (view: Window) => (view === window ? mainShown : !view.document.hidden);
  const canDropIn = (view: Window) =>
    view === window || loadedVscodeLayout()?.staysInMainWindow(target) !== true;
  const dropTab = (point: WindowPoint) => {
    const drop = findDropTarget(point, true, false);
    if (drop && "pane" in drop) loadedVscodeLayout()?.dropChatPaneTab(target, drop.pane);
  };
  const moveToNewWindow = (at: Point) =>
    loadedVscodeLayout()?.moveTabToNewWindow(
      target,
      loadedVscodeLayout()?.windowPositionsKnown() === false ? null : at,
    );
  const dropOutside = (point: SensorPoint) =>
    moveToNewWindow({
      x: point.screenX - NEW_WINDOW_GRIP.x,
      y: point.screenY - NEW_WINDOW_GRIP.y,
    });
  return new SidebarPointerSensor({
    event,
    active: target.kind === "draft" ? target.draftId : target.threadRef.threadId,
    options: {
      distance: 6,
      onAttach: () => {},
      onFinish: endThreadContextDrag,
      onMove: (point) => {
        const at = windowAt(source, point, isShown);
        const spot = canHaveWindow ? (at && isOverNewWindowSpot(at) ? "over" : "shown") : null;
        if (at && canDropIn(at.view)) moveDrag(at, label, target, fromSidebar, spot);
        else {
          setDropMarker(null);
          setGhost({ x: point.x, y: point.y, view: source, newWindowSpot: spot, ...label });
        }
        return true;
      },
      onDrop: (point) => {
        const at = windowAt(source, point, isShown);
        if (fromSidebar && target.kind === "server")
          return at !== null && dropThreads(at, [target.threadRef], true);
        if (at && canHaveWindow && isOverNewWindowSpot(at))
          moveToNewWindow(newWindowPlace(at.view));
        else if (at) dropTab(at);
        else if (!isElectron) return false;
        else if (loadedVscodeLayout()?.windowPositionsKnown() === false)
          void windowPointerLandsIn(source).then((landed) =>
            landed ? dropTab(landed) : dropOutside(point),
          );
        else dropOutside(point);
        return true;
      },
    },
    onStart: () => {
      // Asked once, as the main window cannot go away in the middle of a drag.
      if (source !== window) mainShown = window.desktopBridge?.isMainWindowShown?.() !== false;
      if (fromSidebar) return;
      loadedVscodeLayout()?.keepChatPaneTab(target);
      canHaveWindow =
        loadedVscodeLayout()?.canMoveToNewWindow(target) === true &&
        loadedVscodeLayout()?.staysInMainWindow(target) === false;
    },
    onMove: () => {},
    onPending: () => {},
    onAbort: () => {},
    onCancel: () => {},
    onEnd: () => {},
  });
}

export function startChatPaneTabDrag(event: PointerEvent, target: PaneTab, title: string) {
  startTabDrag(event, target, title, false);
}

export function startSidebarChatDrag(
  event: PointerEvent,
  threadRef: ScopedThreadRef,
  title: string,
) {
  startTabDrag(event, { kind: "server", threadRef }, title, true);
}

export function threadContextDropTargetProps() {
  return { [DROP_TARGET_ATTRIBUTE]: "true" } as const;
}
