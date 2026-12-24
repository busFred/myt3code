import {
  AuthAccessWriteScope,
  DEFAULT_SERVER_SETTINGS,
  type EverywhereSettings,
  requiredScopesForServerSettingsPatch,
} from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  isRemovedMachine,
  removalNotes,
  setRemovalNote,
  setRemovedMachine,
  withoutOwnWord,
} from "./everywhereMachines.ts";
import { mergeEverywhere, settleEverywhere } from "./everywhereSettings.ts";

const START = Date.parse("2026-12-24T12:00:00.000Z");
const removed = setRemovedMachine({}, "lost", true, START);

it("keeps that a machine was removed on a server until the user adds it again", () => {
  const server = settleEverywhere(DEFAULT_SERVER_SETTINGS, DEFAULT_SERVER_SETTINGS, removed, {
    machineId: "one",
    projects: new Map(),
    now: START,
  });
  expect(server.everywhere).toEqual(removed);
  expect({ ...server, everywhere: {} }).toEqual(DEFAULT_SERVER_SETTINGS);
  const back = setRemovedMachine(removed, "lost", false, START);
  expect(isRemovedMachine(mergeEverywhere(back, removed, START), "lost")).toBe(false);
  expect(isRemovedMachine(mergeEverywhere(removed, back, START), "lost")).toBe(false);
  expect(requiredScopesForServerSettingsPatch({ everywhere: removed })).toEqual([
    AuthAccessWriteScope,
  ]);
});

it("does not hear what a machine says about itself", () => {
  const word = setRemovalNote(
    setRemovedMachine(removed, "lost", false, START + 1),
    "other",
    { name: "other" },
    START,
  );
  const heard = mergeEverywhere(removed, withoutOwnWord(word, "lost"), START + 1);
  expect(isRemovedMachine(heard, "lost")).toBe(true);
  expect(removalNotes(heard).map(({ machineId }) => machineId)).toEqual(["other"]);
  expect(removalNotes(setRemovalNote(heard, "other", undefined, START + 2))).toEqual([]);
});

it("has room of its own, whatever settings fill theirs", () => {
  const settings: EverywhereSettings = Object.fromEntries(
    Array.from({ length: 4_000 }, (_, index) => [
      `client.wordWrap@machine:${index}`,
      { value: true, setAt: "2026-12-24T12:00:00.000Z" },
    ]),
  );
  const full = mergeEverywhere({}, settings, START);
  expect(isRemovedMachine(mergeEverywhere(full, removed, START), "lost")).toBe(true);
  const marks = Array.from({ length: 600 }, (_, index) => index).reduce<EverywhereSettings>(
    (all, index) => setRemovedMachine(all, `made-up-${index}`, true, START + 1 + index),
    {},
  );
  const flooded = mergeEverywhere(removed, marks, START + 1000);
  expect(isRemovedMachine(flooded, "lost")).toBe(true);
  expect(Object.keys(flooded).length).toBeLessThan(500);
});
