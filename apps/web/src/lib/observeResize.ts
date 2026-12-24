import { flushSync } from "react-dom";

type ResizeCallback = (entries: readonly ResizeObserverEntry[]) => void;

interface Subscription {
  readonly callback: ResizeCallback;
  active: boolean;
}

interface WindowObserver {
  readonly observer: ResizeObserver;
  targets: number;
}

interface Target {
  readonly view: Window & typeof globalThis;
  readonly subscriptions: Set<Subscription>;
  waiting: Set<Subscription> | null;
  last: ResizeObserverEntry | null;
}

// One for each window: an observer hears of a size only when the window that made it draws a frame,
// and the main window draws none while the user works in another one.
const observers = new Map<Window, WindowObserver>();
const targets = new Map<Element, Target>();

function deliver(entries: readonly ResizeObserverEntry[]) {
  const batches = new Map<Subscription, ResizeObserverEntry[]>();
  for (const entry of entries) {
    const target = targets.get(entry.target);
    if (!target) continue;
    let recipients = target.subscriptions;
    if (target.waiting) {
      // Re-observing for a new subscriber redelivers an unchanged size to everyone else too.
      const previous = target.last?.contentRect;
      if (
        previous?.width === entry.contentRect.width &&
        previous.height === entry.contentRect.height
      ) {
        recipients = target.waiting;
      }
      target.waiting = null;
    }
    target.last = entry;
    for (const subscription of recipients) {
      const batch = batches.get(subscription);
      if (batch) batch.push(entry);
      else batches.set(subscription, [entry]);
    }
  }
  if (batches.size === 0) return;
  flushSync(() => {
    for (const [subscription, batch] of batches) {
      if (!subscription.active) continue;
      try {
        subscription.callback(batch);
      } catch (error) {
        queueMicrotask(() => {
          throw error;
        });
      }
    }
  });
}

function observe(element: Element, view: Target["view"]) {
  let shared = observers.get(view);
  if (!shared) {
    shared = { observer: new view.ResizeObserver(deliver), targets: 0 };
    observers.set(view, shared);
  }
  shared.targets++;
  shared.observer.observe(element);
}

function unobserve(element: Element, view: Target["view"]) {
  const shared = observers.get(view);
  if (!shared) return;
  shared.targets--;
  if (shared.targets > 0) {
    shared.observer.unobserve(element);
    return;
  }
  shared.observer.disconnect();
  observers.delete(view);
}

/** Flushes callbacks together before paint; ordinary React updates would leave a stale frame. */
export function observeResize(
  elements: Element | readonly Element[],
  callback: ResizeCallback,
): () => void {
  if (typeof ResizeObserver === "undefined") return () => {};
  const subscription: Subscription = { callback, active: true };
  const observed: readonly Element[] = Array.isArray(elements) ? elements : [elements as Element];
  for (const element of observed) {
    const target = targets.get(element);
    if (!target) {
      const view = element.ownerDocument.defaultView ?? window;
      targets.set(element, {
        view,
        subscriptions: new Set([subscription]),
        waiting: null,
        last: null,
      });
      observe(element, view);
      continue;
    }
    target.subscriptions.add(subscription);
    if (!target.last) continue;
    (target.waiting ??= new Set()).add(subscription);
    unobserve(element, target.view);
    observe(element, target.view);
  }
  return () => {
    if (!subscription.active) return;
    subscription.active = false;
    for (const element of observed) {
      const target = targets.get(element);
      if (!target?.subscriptions.delete(subscription)) continue;
      target.waiting?.delete(subscription);
      if (target.subscriptions.size > 0) continue;
      targets.delete(element);
      unobserve(element, target.view);
    }
  };
}
