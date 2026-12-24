import { useId, useLayoutEffect } from "react";
import { create } from "zustand";

import { useOwnerWindow } from "./lib/ownerWindow";
import { workingWindow } from "./threadPopoutStore";

/**
 * Which window has a thread's terminal drawer. Two would each size the one shell to themselves and
 * both answer what it asks its terminal. The first in each list has it.
 */
const useTerminalDrawerPlaces = create<
  Readonly<Record<string, ReadonlyArray<{ readonly id: string; readonly view: Window }>>>
>(() => ({}));

function changePlaces(
  threadKey: string,
  change: (
    places: ReadonlyArray<{ readonly id: string; readonly view: Window }>,
  ) => ReadonlyArray<{ readonly id: string; readonly view: Window }>,
) {
  useTerminalDrawerPlaces.setState((state) => ({ [threadKey]: change(state[threadKey] ?? []) }));
}

/** Brings the thread's open drawer to a window that shows its chat. False when it has it. */
export function bringTerminalDrawerHere(threadKey: string, view: Window): boolean {
  const places = useTerminalDrawerPlaces.getState()[threadKey] ?? [];
  const here = places.find((place) => place.view === view);
  if (!here || places[0] === here) return false;
  changePlaces(threadKey, () => [here, ...places.filter((place) => place !== here)]);
  return true;
}

/** The other window that has this chat's open drawer; null while it is here. */
export function useTerminalDrawerElsewhere(threadKey: string, open: boolean): Window | null {
  const id = useId();
  const view = useOwnerWindow();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lists this mounted drawer among the windows that can have it
  useLayoutEffect(() => {
    if (!open) return;
    const place = { id, view };
    changePlaces(threadKey, (places) =>
      workingWindow() === view ? [place, ...places] : [...places, place],
    );
    return () => changePlaces(threadKey, (places) => places.filter((entry) => entry !== place));
  }, [id, open, threadKey, view]);
  return useTerminalDrawerPlaces((state) => {
    const places = state[threadKey] ?? [];
    return places.length === 0 || places[0]!.id === id ? null : places[0]!.view;
  });
}
