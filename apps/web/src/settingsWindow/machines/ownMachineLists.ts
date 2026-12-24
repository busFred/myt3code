import type { EnvironmentId } from "@t3tools/contracts";

/**
 * A change to one server's `ownMachines`, the machines it exchanges settings with. Written once,
 * when the server can be reached: the last thing the user said on any device then counts, and
 * two devices with different lists do not keep overwriting each other.
 */
export interface OwnListChange {
  readonly add: ReadonlyArray<EnvironmentId>;
  readonly drop: ReadonlyArray<EnvironmentId>;
}
export type OwnListChanges = Readonly<Record<EnvironmentId, OwnListChange>>;

const without = (ids: ReadonlyArray<EnvironmentId>, left: Iterable<EnvironmentId>) => {
  const drop = new Set(left);
  return ids.filter((id) => !drop.has(id));
};

/** `current` with `change` made, or null when that changes nothing. Ids nobody named stay. */
export function changedOwnList(
  current: ReadonlyArray<EnvironmentId>,
  change: OwnListChange,
): ReadonlyArray<EnvironmentId> | null {
  const next = [...new Set([...without(current, change.drop), ...change.add])];
  return next.length === current.length && next.every((id) => current.includes(id)) ? null : next;
}

/** Adds `changes` to the ones still waiting; the later word on a machine wins. */
export function withOwnListChanges(waiting: OwnListChanges, changes: OwnListChanges) {
  const next: Record<EnvironmentId, OwnListChange> = { ...waiting };
  for (const [id, change] of Object.entries(changes) as Array<[EnvironmentId, OwnListChange]>) {
    const earlier = next[id];
    next[id] =
      earlier === undefined
        ? change
        : {
            add: [...new Set([...without(earlier.add, change.drop), ...change.add])],
            drop: [...new Set([...without(earlier.drop, change.add), ...change.drop])],
          };
  }
  return next;
}

/** What to write where once the user confirmed `mine`, having left `unticked` out. */
export function changesForConfirmed(input: {
  readonly mine: ReadonlyArray<EnvironmentId>;
  readonly unticked: ReadonlyArray<EnvironmentId>;
  readonly before: ReadonlyArray<EnvironmentId>;
}): OwnListChanges {
  const dropped = without(input.before, input.mine);
  return Object.fromEntries([
    ...input.mine.map((id) => [
      id,
      {
        add: without(input.mine, [id]),
        drop: without([...new Set([...input.unticked, ...dropped])], input.mine),
      },
    ]),
    ...dropped.map((id) => [
      id,
      { add: [], drop: without([...new Set([...input.mine, ...input.before])], [id]) },
    ]),
  ]);
}

/** What to write where once `removed` is being removed from `machines`. */
export function changesForRemoved(
  waiting: OwnListChanges,
  machines: ReadonlyArray<EnvironmentId>,
  removed: EnvironmentId,
): OwnListChanges {
  const { [removed]: _removed, ...others } = withOwnListChanges(
    waiting,
    Object.fromEntries(machines.map((id) => [id, { add: [], drop: [removed] }])),
  );
  return others;
}
