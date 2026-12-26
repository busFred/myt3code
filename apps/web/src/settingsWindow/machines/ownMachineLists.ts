import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

/**
 * A change to one server's `ownMachines`, the machines it exchanges settings with. Written once,
 * when the server can be reached: the last thing the user said on any device then counts, and
 * two devices with different lists do not keep overwriting each other.
 */
export interface OwnListChange {
  readonly add: ReadonlyArray<EnvironmentId>;
  readonly drop: ReadonlyArray<EnvironmentId>;
  /** Dropped because they were removed, which counts only until the user takes one back. */
  readonly removed?: ReadonlyArray<EnvironmentId>;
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
            removed: [
              ...new Set([
                ...without(earlier.removed ?? [], change.add),
                ...(change.removed ?? []),
              ]),
            ],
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
  // One not offered, as when it was forgotten on this device only, was not decided about.
  const dropped = input.before.filter((id) => input.unticked.includes(id));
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

/** `changes` without the machines `isGone` names, on either side; the same object when none is. */
export function withoutMachines(
  changes: OwnListChanges,
  isGone: (environmentId: EnvironmentId) => boolean,
): OwnListChanges {
  const entries = Object.entries(changes) as Array<[EnvironmentId, OwnListChange]>;
  if (!entries.some(([id, { add }]) => isGone(id) || add.some(isGone))) return changes;
  return Object.fromEntries(
    entries.flatMap(([id, change]) => {
      if (isGone(id)) return [];
      const gone = change.add.filter(isGone);
      return [
        [
          id,
          {
            add: without(change.add, gone),
            drop: change.drop,
            removed: [...new Set([...(change.removed ?? []), ...gone])],
          },
        ],
      ];
    }),
  );
}

/**
 * This device's list after the one its own computer holds, which every confirmation on any device is
 * written to. Null when nothing changes. Only saved machines come in, as others were forgotten here
 * or are still being read; an empty list says nothing.
 */
export function followedList(input: {
  readonly mine: ReadonlyArray<EnvironmentId> | null;
  readonly local: EnvironmentId;
  readonly held: ReadonlyArray<EnvironmentId>;
  readonly saved: ReadonlySet<EnvironmentId>;
}): ReadonlyArray<EnvironmentId> | null {
  const { mine, local, held, saved } = input;
  const come = held.filter((id) => saved.has(id));
  if (held.length === 0 || (mine === null && come.length === 0)) return null;
  const next = [
    ...new Set([local, ...(mine ?? []).filter((id) => id === local || held.includes(id)), ...come]),
  ];
  return mine !== null && next.length === mine.length && next.every((id) => mine.includes(id))
    ? null
    : next;
}
