import { expect, it } from "vite-plus/test";

import { getClientSettings, persistClientSettingsPatch } from "~/hooks/useSettings";
import { appAtomRegistry } from "~/rpc/atomRegistry";

import { everywhereEntriesAtom, startEverywhereSettings } from "./everywhereStore";

it("puts the old value of an app setting back when the new one can't be kept", async () => {
  await startEverywhereSettings(Promise.resolve());
  // One the app itself sets no limit for.
  const write = (section: string) => persistClientSettingsPatch({ threadDetailsOrder: [section] });
  const shown = () => [
    getClientSettings().threadDetailsOrder,
    appAtomRegistry.get(everywhereEntriesAtom)["client.threadDetailsOrder"]?.value,
  ];

  await write("usage");
  expect(shown()).toEqual([["usage"], ["usage"]]);
  await write("x".repeat(70_000));
  // Saves run one after the other.
  await persistClientSettingsPatch({});
  expect(shown()).toEqual([["usage"], ["usage"]]);
  await write("files");
  expect(shown()).toEqual([["files"], ["files"]]);
});
