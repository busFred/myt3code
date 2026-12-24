import { useId, useLayoutEffect } from "react";
import { create } from "zustand";

import { useOwnerWindow } from "./lib/ownerWindow";
import { workingWindow } from "./threadPopoutStore";

/**
 * Which window has what a thread can show in one only, by key. Two terminal drawers would each size
 * the one shell and both answer it; two copies of a tool's app would both call its tools. The first
 * in each list has it.
 */
const usePlaces = create<
  Readonly<Record<string, ReadonlyArray<{ readonly id: string; readonly view: Window }>>>
>(() => ({}));

function changePlaces(
  key: string,
  change: (
    places: ReadonlyArray<{ readonly id: string; readonly view: Window }>,
  ) => ReadonlyArray<{ readonly id: string; readonly view: Window }>,
) {
  usePlaces.setState((state) => ({ [key]: change(state[key] ?? []) }));
}

/** Brings it to a window that lists it too. False when that one has it. */
export function bringHere(key: string, view: Window): boolean {
  const places = usePlaces.getState()[key] ?? [];
  const here = places.find((place) => place.view === view);
  if (!here || places[0] === here) return false;
  changePlaces(key, () => [here, ...places.filter((place) => place !== here)]);
  return true;
}

/**
 * The other window that has it; null while it is here. One that `followsUse` comes along when it
 * opens in the window in use; else it stays in the window that had it first.
 */
export function usePlaceElsewhere(
  key: string,
  open: boolean,
  { followsUse }: { readonly followsUse: boolean },
): Window | null {
  const id = useId();
  const view = useOwnerWindow();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lists this mounted copy among the windows that can have it
  useLayoutEffect(() => {
    if (!open) return;
    const place = { id, view };
    changePlaces(key, (places) =>
      followsUse && workingWindow() === view ? [place, ...places] : [...places, place],
    );
    return () => changePlaces(key, (places) => places.filter((entry) => entry !== place));
  }, [followsUse, id, key, open, view]);
  return usePlaces((state) => {
    const places = state[key] ?? [];
    return places.length === 0 || places[0]!.id === id ? null : places[0]!.view;
  });
}
