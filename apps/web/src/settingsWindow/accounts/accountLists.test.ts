import {
  DEFAULT_SERVER_SETTINGS,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EverywhereSettings } from "@t3tools/contracts/everywhereSettings";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  EVERYWHERE,
  mergeEverywhere,
  readServerSetting,
  setEverywhereEntry,
  settleEverywhere,
} from "@t3tools/shared/everywhereSettings";
import { applyServerSettingsPatch, resolveModelPreferences } from "@t3tools/shared/serverSettings";
import { expect, it } from "vite-plus/test";

import { modelListChanges, resolveAccountLists } from "./accountLists";
import {
  type ModelList,
  modelsInPicker,
  readModelList,
  starModel,
  takeModelOut,
} from "./modelLists";

const CLAUDE = ProviderInstanceId.make("claudeAgent");
const id = (name: string) => EnvironmentId.make(name);
const models = ["opus", "sonnet", "haiku"].map((slug) => ({
  slug,
  name: slug,
  isCustom: false,
  capabilities: null,
}));
const special = { ...models[0]!, slug: "special", name: "special" };

/** Machines and this app's copy; a machine that is off hears nothing until it is back. */
function world(names: ReadonlyArray<string>) {
  const saved = new Map<string, ServerSettings>(
    names.map((name) => [name, DEFAULT_SERVER_SETTINGS]),
  );
  const off = new Set<string>();
  let entries: EverywhereSettings = {};
  let now = Date.parse("2026-12-24T12:00:00.000Z");
  const settle = (name: string, patch: ServerSettingsPatch) => {
    const before = saved.get(name)!;
    const host = { machineId: name, projects: new Map(), now };
    saved.set(
      name,
      settleEverywhere(before, applyServerSettingsPatch(before, patch), patch.everywhere, host),
    );
    entries = mergeEverywhere(entries, saved.get(name)!.everywhere, now);
  };
  const lists = () =>
    resolveAccountLists(
      CLAUDE,
      names.map((name) => {
        const known = name === "extra" ? [special, ...models] : models;
        const machine = {
          environmentId: id(name),
          label: name,
          connected: !off.has(name),
          keepsEverywhere: true,
        };
        if (off.has(name) && name === "unseen") return { ...machine, models: [], list: null };
        return {
          ...machine,
          models: known,
          lastSeen: off.has(name) ? saved.get(name) : undefined,
          list: readModelList(resolveModelPreferences(saved.get(name)!), CLAUDE, known),
        };
      }),
      entries,
      id(names[0]!),
    );
  const sync = () => {
    for (const name of names) if (!off.has(name)) settle(name, { everywhere: entries });
  };
  return {
    off,
    lists,
    sync,
    phone: (name: string, patch: ServerSettingsPatch) => {
      now += 1000;
      settle(name, patch);
    },
    edit: (scope: string | null, change: (list: ModelList) => ModelList) => {
      now += 1000;
      const current = lists();
      const list =
        scope === null
          ? current.everywhere
          : current.machines.find(({ environmentId }) => environmentId === scope)!.list;
      const at = scope === null ? null : id(scope);
      for (const { setting, scope: where, value } of modelListChanges(
        CLAUDE,
        current,
        entries,
        at,
        change(list),
      )) {
        // As `setDifferences` in everywhereStore.ts does.
        const base = readServerSetting(saved.get(names[0]!)!, setting);
        if (where !== EVERYWHERE && entries[setting] === undefined) {
          entries = setEverywhereEntry(entries, setting, EVERYWHERE, base, { now, base });
        }
        entries = setEverywhereEntry(entries, setting, where, value, { now, base });
      }
      sync();
    },
    shown: (name: string) =>
      modelsInPicker(
        readModelList(resolveModelPreferences(saved.get(name)!), CLAUDE, models),
        models,
      )
        .map(({ slug }) => slug)
        .join(" "),
  };
}

const hide = (model: string): ServerSettingsPatch => ({
  setModelsHidden: [{ provider: CLAUDE, model, hidden: true }],
});

it("brings a machine that was off up to date, and keeps the one with its own list", () => {
  const { off, lists, sync, edit, shown } = world(["here", "own", "away"]);
  edit("own", (list) => takeModelOut(list, "sonnet"));
  expect([...lists().own]).toEqual(["own"]);
  off.add("away");
  edit(null, (list) => starModel(takeModelOut(list, "haiku"), "sonnet", true));
  expect(shown("here")).toBe("sonnet opus");
  expect(shown("own")).toBe("opus haiku");
  off.clear();
  sync();
  expect(shown("away")).toBe("sonnet opus");

  edit("own", () => lists().everywhere);
  expect(shown("own")).toBe("sonnet opus");
  expect(lists().own.size).toBe(0);
});

it("holds a whole list as its own when the phone app changed one part of it", () => {
  const { lists, phone, edit, shown } = world(["here", "phoned"]);
  edit(null, (list) => takeModelOut(list, "haiku"));
  phone("phoned", hide("sonnet"));
  expect([...lists().own]).toEqual(["phoned"]);
  edit(null, (list) => starModel(list, "sonnet", true));
  expect(shown("here")).toBe("sonnet opus");
  expect(shown("phoned")).toBe("opus");
  expect(lists().machines.find(({ label }) => label === "phoned")?.list.starred).toEqual([]);
});

it("lets a machine follow whose saved list only differs in a model the others lack", () => {
  const { lists, phone, edit, shown } = world(["here", "extra"]);
  phone("extra", hide("special"));
  expect(lists().own.size).toBe(0);
  edit(null, (list) => takeModelOut(list, "haiku"));
  expect(shown("extra")).toBe("opus sonnet");
  expect(lists().own.size).toBe(0);
  expect(lists().everywhere.hidden).toContain("special");
});

it("shows a machine that is off with its last list, and leaves that list its own", () => {
  const { off, lists, sync, phone, edit, shown } = world(["here", "away", "same", "unseen"]);
  const seen = (name: string) => lists().machines.find(({ label }) => label === name)!;
  phone("away", hide("sonnet"));
  for (const name of ["away", "same", "unseen"]) off.add(name);
  // One connected machine against two that agree with it or are unknown.
  expect([...lists().own]).toEqual(["away"]);
  edit(null, (list) => takeModelOut(list, "haiku"));
  expect([...lists().own]).toEqual(["away"]);
  expect(seen("away").list.hidden).toEqual(["sonnet"]);
  expect(seen("same").list.hidden).toEqual(["haiku"]);
  expect(seen("unseen").list.hidden).toEqual(["haiku"]);
  expect(seen("unseen").models).toHaveLength(3);
  off.clear();
  sync();
  expect(shown("away")).toBe("opus haiku");
  expect(shown("same")).toBe("opus sonnet");
  expect([...lists().own]).toEqual(["away"]);
});

it("lets machines that are off outvote nobody", () => {
  const { off, lists, phone } = world(["here", "away", "far"]);
  phone("away", hide("sonnet"));
  phone("far", hide("sonnet"));
  expect(lists().everywhere.hidden).toEqual(["sonnet"]);
  off.add("away").add("far");
  expect(lists().everywhere.hidden).toEqual([]);
  expect([...lists().own]).toEqual(["away", "far"]);
});

it("changes a machine while it is off, also back to the list of everywhere", () => {
  const { off, lists, sync, phone, edit, shown } = world(["here", "away", "far"]);
  phone("far", hide("sonnet"));
  off.add("away").add("far");
  edit("away", (list) => takeModelOut(list, "opus"));
  edit("far", () => lists().everywhere);
  expect([...lists().own]).toEqual(["away"]);
  off.clear();
  sync();
  expect(shown("here")).toBe("opus sonnet haiku");
  expect(shown("away")).toBe("sonnet haiku");
  expect(shown("far")).toBe("opus sonnet haiku");
});
