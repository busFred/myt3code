import {
  EnvironmentId,
  isSharedDeviceSettingTimeAllowed,
  type SharedDeviceSettings,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { type MachineRemoval, removalWaitsFor } from "./machineRemoval";

/** Where open removals are announced, in the settings every machine keeps for all clients. */
export const SHARED_REMOVALS_KEY = "openMachineRemovals";
const MAX_SHARED = 12;

/**
 * An open removal as the user's other devices see it. Any machine can write or erase one, so it
 * only ever shows a line and keeps the machine from being linked again: finishing it takes the
 * user's click, and an entry that went away proves nothing.
 */
const SharedRemoval = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  environmentId: Schema.NullOr(EnvironmentId),
  waiting: Schema.Array(Schema.Struct({ environmentId: EnvironmentId, label: Schema.String })),
});
export type SharedRemoval = typeof SharedRemoval.Type;
const SharedRemovals = Schema.Array(SharedRemoval);
const decode = Schema.decodeUnknownOption(SharedRemovals);

/**
 * The newest announcement among what the user's own machines hold, without the ones in `own`.
 * Any other connected server is not heard: it could keep a machine from being added or linked.
 */
export function readSharedRemovals(
  publications: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly settings: SharedDeviceSettings | undefined;
  }>,
  isMine: (environmentId: EnvironmentId) => boolean,
  own: ReadonlyArray<MachineRemoval>,
  nowMillis: number,
): ReadonlyArray<SharedRemoval> {
  const entries = publications.flatMap(({ environmentId, settings }) => {
    const entry = isMine(environmentId) ? settings?.[SHARED_REMOVALS_KEY] : undefined;
    return entry !== undefined && isSharedDeviceSettingTimeAllowed(entry.setAt, nowMillis)
      ? [entry]
      : [];
  });
  const [first, ...rest] = entries;
  if (first === undefined) return [];
  const newest = rest.reduce(
    (latest, entry) => (entry.setAt > latest.setAt ? entry : latest),
    first,
  );
  const ownIds = new Set(own.map((removal) => removal.id));
  return Option.getOrElse(decode(newest.value), () => []).filter(
    (removal) => !ownIds.has(removal.id) && removal.waiting.length > 0,
  );
}

/** What to announce: this device's open removals beside the others', without `finished`. */
export function sharedRemovalsToPublish(
  own: ReadonlyArray<MachineRemoval>,
  others: ReadonlyArray<SharedRemoval>,
  finished: ReadonlySet<string> = new Set(),
): ReadonlyArray<SharedRemoval> {
  return [
    ...own.map((removal): SharedRemoval => ({
      id: removal.id,
      name: removal.name,
      environmentId: removal.environmentId,
      waiting: removalWaitsFor(removal).map(({ environmentId, label }) => ({
        environmentId,
        label,
      })),
    })),
    ...others,
  ]
    .filter((removal) => !finished.has(removal.id) && removal.waiting.length > 0)
    .slice(0, MAX_SHARED);
}
