import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";

import {
  readLocalStorageValue,
  subscribeLocalStorageKey,
  writeLocalStorageValue,
} from "~/hooks/useLocalStorage";

import { linkPairKey, type LinkPair } from "./machineLinks";
import { type MachineRemoval, MachineRemovals } from "./machineRemoval";
import type { OwnListChanges } from "./ownMachineLists";

/** One stored value, followed across windows: the settings window and the app share it. */
export function stored<T, E>(name: string, initial: T, schema: Schema.Codec<T, E>) {
  const key = `t3code:${name}`;
  const read = () => readLocalStorageValue(key, initial, schema);
  return {
    read,
    update: (change: (current: T) => T) =>
      writeLocalStorageValue(key, change, initial, schema, { keepRejected: true }),
    atom: Atom.make<T>((get) => {
      get.addFinalizer(subscribeLocalStorageKey(key, () => get.setSelf(read())));
      return read();
    }).pipe(Atom.withLabel(name)),
  };
}

const NO_REMOVALS: ReadonlyArray<MachineRemoval> = [];

/** Removals this device started. See `MachineRemoval` for why they stay here. */
export const removalStore = stored("machine-removals", NO_REMOVALS, MachineRemovals);

export const changeRemoval = (id: string, change: (removal: MachineRemoval) => MachineRemoval) =>
  removalStore.update((removals) =>
    removals.map((removal) => (removal.id === id ? change(removal) : removal)),
  );

/**
 * The machines the user confirmed as theirs on this device. Null until they confirmed a list:
 * putting it off, or adding one machine, does not decide about the others.
 */
export const mineStore = stored(
  "my-machines",
  null as ReadonlyArray<EnvironmentId> | null,
  Schema.NullOr(Schema.Array(EnvironmentId)),
);

const EnvironmentIds = Schema.Array(EnvironmentId);

/** Changes to servers' own `ownMachines` that still have to be written there. */
export const ownListChangesStore = stored(
  "own-machine-lists-open",
  {} as OwnListChanges,
  Schema.Record(
    EnvironmentId,
    Schema.Struct({
      add: EnvironmentIds,
      drop: EnvironmentIds,
      removed: Schema.optionalKey(EnvironmentIds),
    }),
  ),
);

/** Machines the user was asked about, so a list put off or left unticked is not offered again. */
export const askedStore = stored(
  "my-machines-asked",
  [] as ReadonlyArray<EnvironmentId>,
  Schema.Array(EnvironmentId),
);

export const markAsked = (ids: ReadonlyArray<EnvironmentId>) =>
  askedStore.update((asked) => [...new Set([...asked, ...ids])]);

/** Which computer the user says a client belongs to, by client id. Changes what is shown only. */
export const saidStore = stored(
  "machine-clients",
  {} as Readonly<Record<string, EnvironmentId>>,
  Schema.Record(Schema.String, EnvironmentId),
);

/** Null takes the user's word back. */
export const sayComputer = (clientId: string, computer: EnvironmentId | null) =>
  saidStore.update((said) => {
    const { [clientId]: _previous, ...others } = said;
    return computer === null ? others : { ...others, [clientId]: computer };
  });

const LinkPairs = Schema.Array(Schema.Struct({ from: EnvironmentId, to: EnvironmentId }));

/** Links the user asked for that a machine was off for, or that failed. Tried again on connect. */
export const openLinksStore = stored(
  "machine-links-open",
  [] as ReadonlyArray<LinkPair>,
  LinkPairs,
);

export const setLinkOpen = (pair: LinkPair, open: boolean) =>
  openLinksStore.update((pairs) => {
    const others = pairs.filter((candidate) => linkPairKey(candidate) !== linkPairKey(pair));
    return open ? [...others, pair] : others;
  });
