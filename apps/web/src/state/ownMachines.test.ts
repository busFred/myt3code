import { EnvironmentId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import { countsAsMine } from "./ownMachines";

const [local, other] = [EnvironmentId.make("local"), EnvironmentId.make("other")];

it("counts only the app's own machine as the user's until they confirmed a list", () => {
  const mine = (list: ReadonlyArray<EnvironmentId> | null, isDesktopApp = false) =>
    [local, other].filter((environmentId) =>
      countsAsMine({ environmentId, local, isDesktopApp, mine: list }),
    );
  expect(mine(null)).toEqual([local]);
  expect(mine([local, other])).toEqual([local, other]);
  expect(mine([other])).toEqual([other]);
  expect(mine([other], true)).toEqual([local, other]);
});
