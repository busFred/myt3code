import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { isRemoved, machineMarksAtom } from "~/state/ownMachines";
import { environmentPresentations } from "~/state/presentation";

import { removalStore } from "./machinesStore";
import { readSharedRemovals, wasTakenBack } from "./sharedRemovals";

/** Removals another of the user's devices is still finishing. */
export const sharedRemovalsAtom = Atom.make((get) =>
  readSharedRemovals(get(machineMarksAtom), get(removalStore.atom), Date.now()),
).pipe(Atom.withLabel("machines:shared-removals"));

/**
 * This device's own removals of machines that were added again elsewhere, by what others say. Only
 * the user's answer here ends one; until then the machine counts as removed on this device.
 */
export const takenBackAtom = Atom.make((get): ReadonlySet<string> => {
  const marks = get(machineMarksAtom);
  return new Set(
    get(removalStore.atom).flatMap((removal) => (wasTakenBack(marks, removal) ? [removal.id] : [])),
  );
}).pipe(Atom.withLabel("machines:taken-back"));

/**
 * Computers being removed, by this device or another. Nothing links or signs in to them by
 * itself until every machine is done.
 */
export const removingAtom = Atom.make(
  (get): ReadonlySet<EnvironmentId> =>
    new Set(
      [...get(removalStore.atom), ...get(sharedRemovalsAtom)].flatMap(({ environmentId }) =>
        environmentId === null ? [] : [environmentId],
      ),
    ),
).pipe(Atom.withLabel("machines:removing"));

/** Saved machines the user removed on any of their devices and did not take back. */
export const removedMachinesAtom = Atom.make(
  (get): ReadonlySet<EnvironmentId> =>
    new Set(
      [...get(environmentPresentations.presentationsAtom).keys()].filter((id) =>
        isRemoved(id, get),
      ),
    ),
).pipe(Atom.withLabel("machines:removed"));

export const isBeingRemoved = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(removingAtom).has(environmentId);
