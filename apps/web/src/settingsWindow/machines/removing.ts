import type { EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { isListedMachine } from "~/state/ownMachines";
import { environmentPresentations } from "~/state/presentation";
import { serverEnvironment } from "~/state/server";

import { removalStore } from "./machinesStore";
import { readSharedRemovals } from "./sharedRemovals";

const connectedSettingsAtom = Atom.make((get) =>
  [...get(environmentPresentations.presentationsAtom)].flatMap(([environmentId, machine]) =>
    machine.connection.phase === "connected"
      ? [
          {
            environmentId,
            settings: get(serverEnvironment.configValueAtom(environmentId))?.settings
              .sharedDeviceSettings,
          },
        ]
      : [],
  ),
).pipe(Atom.withLabel("machines:connected-settings"));

/** Removals another of the user's devices is still finishing. */
export const sharedRemovalsAtom = Atom.make((get) =>
  readSharedRemovals(
    get(connectedSettingsAtom),
    (environmentId) => isListedMachine(environmentId, get),
    get(removalStore.atom),
    Date.now(),
  ),
).pipe(Atom.withLabel("machines:shared-removals"));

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

export const isBeingRemoved = (environmentId: EnvironmentId) =>
  appAtomRegistry.get(removingAtom).has(environmentId);
