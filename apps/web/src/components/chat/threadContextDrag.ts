import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { type RefObject, useEffect, useEffectEvent, useSyncExternalStore } from "react";

import type { ChatPaneDrop } from "../../chatPaneActions";
import type { PaneTab } from "../../chatPaneLayout.logic";
import { loadedVscodeLayout } from "../../vscodeLayout";
import { SidebarPointerSensor } from "../Sidebar.pointer";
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

export interface ThreadContextDragGhost {
  readonly x: number;
  readonly y: number;
  readonly title: string;
  readonly count: number;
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

type Point = { x: number; y: number };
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

function findDropTarget(point: Point, onPane: boolean, onComposer: boolean): DropTarget | null {
  // A live desktop page is drawn in its own layer over its group, so look under it.
  const element = document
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
  point: Point,
  label: { title: string; count: number },
  onPane: boolean,
  onComposer: boolean,
) {
  setDropMarker(findDropTarget(point, onPane, onComposer)?.marker ?? null);
  setGhost({ x: point.x, y: point.y, ...label });
}

export function moveThreadContextDrag(
  point: Point,
  label: { title: string; count: number },
  onPane = false,
) {
  moveDrag(point, label, onPane, true);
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
  const target = findDropTarget(point, onPane && threads.length === 1, true);
  if (!target) return false;
  if ("composer" in target) {
    target.composer.dispatchEvent(new CustomEvent(THREAD_CONTEXT_DROP_EVENT, { detail: threads }));
  } else {
    loadedVscodeLayout()?.dropChatPaneTab({ kind: "server", threadRef }, target.pane);
  }
  return true;
}

function startTabDrag(event: PointerEvent, target: PaneTab, title: string, fromSidebar: boolean) {
  if (!event.isPrimary || event.button !== 0 || event.pointerType === "touch") return;
  return new SidebarPointerSensor({
    event,
    active: target.kind === "draft" ? target.draftId : target.threadRef.threadId,
    options: {
      distance: 6,
      onAttach: () => {},
      onFinish: endThreadContextDrag,
      onDrop: (point) => {
        if (fromSidebar && target.kind === "server") {
          return dropThreadContext(point, [target.threadRef], true);
        }
        if (
          point.x < 0 ||
          point.y < 0 ||
          point.x > window.innerWidth ||
          point.y > window.innerHeight
        )
          return loadedVscodeLayout()?.moveTabToNewWindow(target) ?? false;
        const drop = findDropTarget(point, true, false);
        if (!drop || !("pane" in drop)) return false;
        loadedVscodeLayout()?.dropChatPaneTab(target, drop.pane);
        return true;
      },
    },
    onStart: () => {
      if (!fromSidebar) loadedVscodeLayout()?.keepChatPaneTab(target);
    },
    onMove: (point) => moveDrag(point, { title, count: 1 }, true, fromSidebar),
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
