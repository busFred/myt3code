import type { EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { environmentPresentations } from "~/state/presentation";
import { localEnvironmentIdAtom } from "~/state/primaryEnvironment";

import { everywhereMachinesAtom } from "../everywhere/everywhereStore";
import { askedStore, mineStore } from "./machinesStore";

export interface NamedMachine {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

/** Every machine but the app's own, which counts as the user's without asking. */
export const otherMachinesAtom = Atom.make((get): ReadonlyArray<NamedMachine> => {
  const local = get(localEnvironmentIdAtom);
  return [...get(environmentPresentations.presentationsAtom)]
    .flatMap(([environmentId, { entry }]) =>
      environmentId === local ? [] : [{ environmentId, label: entry.target.label }],
    )
    .toSorted((left, right) => left.label.localeCompare(right.label, undefined, { numeric: true }));
}).pipe(Atom.withLabel("machines:others"));

/** Those the user was not asked about yet. */
export const notAskedAtom = Atom.make((get) => {
  const asked = get(askedStore.atom);
  const mine = get(mineStore.atom);
  return get(otherMachinesAtom).filter(
    ({ environmentId }) => !asked.includes(environmentId) && mine?.includes(environmentId) !== true,
  );
}).pipe(Atom.withLabel("machines:not-asked"));

/**
 * What every page asks: `first` until the user confirmed a list, also after "Not now", as nothing
 * is shared until then. Afterwards the machines that are new.
 */
export const mineQuestionAtom = Atom.make((get): "first" | ReadonlyArray<NamedMachine> | null => {
  if (get(mineStore.atom) === null) return get(otherMachinesAtom).length === 0 ? null : "first";
  const open = get(notAskedAtom);
  return open.length === 0 ? null : open;
}).pipe(Atom.withLabel("machines:question"));

/** Other machines are known, but none shares this one's settings. */
export const settingsStayHereAtom = Atom.make(
  (get) => get(otherMachinesAtom).length > 0 && get(everywhereMachinesAtom).length < 2,
).pipe(Atom.withLabel("machines:settings-stay-here"));
