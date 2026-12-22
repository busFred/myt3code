import { createContext, use, useState, useSyncExternalStore } from "react";

/**
 * What a reader opened inside a row. With several columns the row at a seam is mounted twice, so
 * its copies read this from one place; with one column each row keeps its own state.
 */
export function createTimelineRowStateStore() {
  const values = new Map<string, unknown>();
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get: (key: string) => values.get(key),
    set: (key: string, value: unknown) => {
      if (Object.is(values.get(key), value) && values.has(key)) return;
      values.set(key, value);
      // A row can record a value while it renders; the other copy hears of it after that.
      queueMicrotask(() => {
        for (const listener of listeners) listener();
      });
    },
  };
}
type TimelineRowStateStore = ReturnType<typeof createTimelineRowStateStore>;

export const TimelineRowStateCtx = createContext<TimelineRowStateStore | null>(null);
export const TimelineRowIdCtx = createContext("");

const subscribeToNothing = () => () => {};

/** `useState` for a row, shared between its copies. `name` tells apart the states in one row. */
export function useTimelineRowState<T>(name: string, initial: T): [T, (value: T) => void] {
  const store = use(TimelineRowStateCtx);
  const key = `${use(TimelineRowIdCtx)}\0${name}`;
  const [own, setOwn] = useState(initial);
  const shared = useSyncExternalStore(store?.subscribe ?? subscribeToNothing, () =>
    store?.get(key),
  );
  const set = (value: T) => {
    setOwn(value);
    store?.set(key, value);
  };
  return [shared === undefined ? own : (shared as T), set];
}
