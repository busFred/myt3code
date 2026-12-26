import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { EverywhereSettings } from "@t3tools/contracts/everywhereSettings";
import { requiredScopesForServerSettingsPatch } from "@t3tools/contracts/settings";
import { setRemovalNote, setRemovedMachine } from "@t3tools/shared/everywhereMachines";
import { describe, expect, it } from "vite-plus/test";

import { env } from "./fixtures.testkit";
import { type MachineRemoval, removalGoesOn } from "./machineRemoval";
import { hasNote, noteRemoval, readSharedRemovals, wasTakenBack } from "./sharedRemovals";

const now = Date.parse("2026-12-24T12:00:00.000Z");
const day = 24 * 60 * 60_000;
const own: MachineRemoval = {
  id: "own",
  name: "lost",
  environmentId: env("lost"),
  keys: ["k"],
  linkNames: [],
  askConnect: false,
  startedAt: "2026-12-24T11:00:00.000Z",
  machines: [{ environmentId: env("b"), label: "b", state: "waiting", sessionIds: ["s"] }],
};
const finished: MachineRemoval = {
  ...own,
  machines: own.machines.map((machine) => ({ ...machine, state: "clean" as const })),
};

describe("the note about an open removal", () => {
  it("shows on other devices, with neither keys nor sessions, until it is finished", () => {
    const noted = noteRemoval({}, own, now);
    expect(readSharedRemovals(noted, [own], now)).toEqual([]);
    expect(readSharedRemovals(noted, [], now)).toEqual([
      {
        id: "lost",
        name: "lost",
        environmentId: env("lost"),
        waiting: [{ environmentId: env("b"), label: "b" }],
      },
    ]);
    expect(JSON.stringify(noted)).not.toMatch(/"k"|"s"/);
    // Another device removed the same machine under an id of its own: there is one note for both.
    const done = noteRemoval(noted, { ...finished, id: "another" }, now + 1);
    expect(readSharedRemovals(done, [], now + 1)).toEqual([]);
  });

  it("is not written again once it was stopped, and counts for 30 days", () => {
    const noted = noteRemoval({}, own, now);
    expect(hasNote(noted, own)).toBe(true);
    expect(hasNote(setRemovalNote(noted, "lost", undefined, now + 1), own)).toBe(false);
    expect(readSharedRemovals(noted, [], now + 29 * day)).toHaveLength(1);
    expect(readSharedRemovals(noted, [], now + 31 * day)).toEqual([]);
  });

  it("ignores what it cannot read", () => {
    expect(readSharedRemovals(setRemovalNote({}, "x", { name: 1 }, now), [], now)).toEqual([]);
  });

  it("needs the right to manage access", () => {
    const everywhere: EverywhereSettings = noteRemoval({}, own, now);
    expect(requiredScopesForServerSettingsPatch({ everywhere })).toContain(AuthAccessWriteScope);
  });
});

it("signs the machine out where that still waits, though something says that it is back", () => {
  const removed = setRemovedMachine({}, "lost", true, Date.parse(own.startedAt));
  expect(wasTakenBack(removed, own)).toBe(false);
  const back = setRemovedMachine(removed, "lost", false, now);
  expect(wasTakenBack(back, own)).toBe(true);
  const [b] = own.machines;
  const removal = {
    ...own,
    machines: [b!, { ...b!, environmentId: env("c"), state: "recheck" as const }],
  };
  const goesOn = (entries: EverywhereSettings) =>
    removalGoesOn(removal, wasTakenBack(entries, removal)).map(
      ({ environmentId }) => environmentId,
    );
  expect(goesOn(removed)).toEqual(["b", "c"]);
  expect(goesOn(back)).toEqual(["b"]);
  expect(
    wasTakenBack(setRemovedMachine({}, "lost", false, Date.parse(own.startedAt) - 1), own),
  ).toBe(false);
});
