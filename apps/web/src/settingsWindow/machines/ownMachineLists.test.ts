import { expect, it } from "vite-plus/test";

import { env } from "./fixtures.testkit";
import {
  changedOwnList,
  changesForConfirmed,
  followedList,
  type OwnListChanges,
  withOwnListChanges,
  withoutMachines,
} from "./ownMachineLists";

const [a, b, c, shared, elsewhere] = ["a", "b", "c", "shared", "elsewhere"].map(env) as [
  ReturnType<typeof env>,
  ReturnType<typeof env>,
  ReturnType<typeof env>,
  ReturnType<typeof env>,
  ReturnType<typeof env>,
];
const after = (changes: OwnListChanges, id: typeof a, current: ReadonlyArray<typeof a>) => {
  const change = changes[id];
  return change === undefined ? current : (changedOwnList(current, change) ?? current);
};

it("writes the ticked machines to each other, and nothing to one left unticked", () => {
  const changes = changesForConfirmed({ mine: [a, b], unticked: [shared], before: [] });
  expect(after(changes, a, [])).toEqual([b]);
  // `elsewhere` was confirmed on another device, which this one knows nothing of.
  expect(after(changes, b, [shared, elsewhere])).toEqual([elsewhere, a]);
  expect(changes[shared]).toBeUndefined();
  expect(changedOwnList([b], changes[a]!)).toBeNull();
});

it("parts a machine that is no longer ticked from the others, both ways", () => {
  const changes = changesForConfirmed({ mine: [a, b], unticked: [c], before: [a, b, c] });
  expect(after(changes, a, [b, c])).toEqual([b]);
  expect(after(changes, c, [a, b])).toEqual([]);
});

it("leaves a machine alone that this device forgot, and so did not offer", () => {
  const changes = changesForConfirmed({ mine: [a, b], unticked: [], before: [a, b, c] });
  expect(after(changes, a, [b, c])).toEqual([b, c]);
  expect(changes[c]).toBeUndefined();
});

it("never brings a removed machine back through a change that still waited", () => {
  const waiting = changesForConfirmed({ mine: [a, b, c], unticked: [], before: [] });
  const changes = withoutMachines(waiting, (id) => id === c);
  expect(changes[a]).toEqual({ add: [b], drop: [], removed: [c] });
  expect(changes[c]).toBeUndefined();
  expect(withoutMachines(changes, (id) => id === shared)).toBe(changes);
  // Added again later: that is the last word.
  const again = withOwnListChanges(
    changes,
    changesForConfirmed({ mine: [a, b, c], unticked: [], before: [a, b] }),
  );
  expect(again[a]).toEqual({ add: [b, c], drop: [], removed: [] });
});

it("follows the list confirmed on another device, without what this one forgot", () => {
  const follow = (mine: ReadonlyArray<typeof a> | null, held: ReadonlyArray<typeof a>) =>
    followedList({ mine, local: a, held, saved: new Set([a, b, c]) });
  expect(follow(null, [b, c])).toEqual([a, b, c]);
  expect(follow([a], [b, c])).toEqual([a, b, c]);
  // Unticked on another device.
  expect(follow([a, b, c], [b])).toEqual([a, b]);
  expect(follow([a, b], [b, elsewhere])).toBeNull();
  // Saved machines are read one after the other: one that is not there yet is no reason to drop it.
  expect(follow([a, elsewhere], [b, elsewhere])).toEqual([a, elsewhere, b]);
  // Never confirmed anywhere, or nothing this app knows yet.
  expect(follow([a, b], [])).toBeNull();
  expect(follow(null, [elsewhere])).toBeNull();
});
