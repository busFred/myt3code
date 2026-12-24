import { describe, expect, it } from "vite-plus/test";

import { countsAsMine } from "~/state/ownMachines";

import { env } from "./fixtures.testkit";
import type { MachineRemoval } from "./machineRemoval";
import { readSharedRemovals, SHARED_REMOVALS_KEY, sharedRemovalsToPublish } from "./sharedRemovals";

const now = Date.parse("2026-12-24T12:00:00.000Z");
const waiting = [{ environmentId: env("b"), label: "b" }];
const publish = (setAt: string, value: unknown) =>
  ({
    environmentId: env("a"),
    settings: { [SHARED_REMOVALS_KEY]: { value, setAt } },
  }) as Parameters<typeof readSharedRemovals>[0][number];
const all = () => true;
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

describe("shared removals", () => {
  it("are heard only from the user's own machines", () => {
    const forged = { id: "x", name: "good", environmentId: env("good"), waiting };
    const said = publish("2026-12-24T11:59:00.000Z", [forged]);
    const from = (mine: ReadonlyArray<string> | null) =>
      readSharedRemovals(
        [said],
        (environmentId) =>
          countsAsMine({
            environmentId,
            local: env("local"),
            isDesktopApp: true,
            mine: mine?.map(env) ?? null,
          }),
        [],
        now,
      ).map(({ id }) => id);
    expect(from(null)).toEqual([]);
    expect(from(["b"])).toEqual([]);
    expect(from(["a"])).toEqual(["x"]);
  });

  it("cannot touch this device's own removals, whatever a machine writes", () => {
    const forged = { id: "own", name: "x", environmentId: env("good"), waiting };
    const erased = publish("2026-12-24T12:00:00.000Z", null);
    expect(
      readSharedRemovals([publish("2026-12-24T11:59:00.000Z", [forged])], all, [own], now),
    ).toEqual([]);
    expect(readSharedRemovals([erased], all, [own], now)).toEqual([]);
    // What is announced again comes from this device, so erasing the note does not end it.
    expect(sharedRemovalsToPublish([own], []).map(({ id }) => id)).toEqual(["own"]);
  });

  it("ignores what it cannot read and carries neither keys nor sessions", () => {
    expect(
      readSharedRemovals([publish("2026-12-24T11:00:00.000Z", [{ id: 1 }])], all, [], now),
    ).toEqual([]);
    expect(sharedRemovalsToPublish([own], [])).toEqual([
      { id: "own", name: "lost", environmentId: env("lost"), waiting },
    ]);
  });
});
