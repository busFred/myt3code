import {
  type EverywhereSettings,
  fitEverywhereSettings,
} from "@t3tools/contracts/everywhereSettings";
import {
  DEFAULT_SERVER_SETTINGS,
  resolveIdleCompaction,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts/settings";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { accountSettingKey, type AccountSettingName } from "./everywhereAccounts.ts";
import {
  EVERYWHERE,
  type EverywhereScope,
  isPowerEntry,
  readServerSetting,
  setEverywhereEntry,
  settleEverywhere,
} from "./everywhereSettings.ts";
import { applyServerSettingsPatch } from "./serverSettings.ts";

const START = Date.parse("2026-12-24T12:00:00.000Z");
const CLAUDE = ProviderInstanceId.make("claudeAgent");
const WORK = ProviderInstanceId.make("claudeAgent_work");
const driver = ProviderDriverKind.make("claudeAgent");
const hiddenKey = accountSettingKey("accountHiddenModels", CLAUDE);

function machine(id: string) {
  let settings: ServerSettings = DEFAULT_SERVER_SETTINGS;
  const settle = (after: ServerSettings, incoming: EverywhereSettings | undefined, now: number) => {
    settings = settleEverywhere(settings, after, incoming, {
      machineId: id,
      projects: new Map(),
      now,
    });
  };
  return {
    get settings() {
      return settings;
    },
    /** As the phone app and older versions write. */
    patch: (patch: ServerSettingsPatch, now = START) =>
      settle(applyServerSettingsPatch(settings, patch), patch.everywhere, now),
    hear: (everywhere: EverywhereSettings, now = START) => settle(settings, everywhere, now),
    instances: (providerInstances: ServerSettings["providerInstances"], now = START) =>
      settle({ ...settings, providerInstances }, undefined, now),
  };
}

const set = (
  name: AccountSettingName,
  value: Schema.Json | undefined,
  now: number,
  entries: EverywhereSettings = {},
  scope: EverywhereScope = EVERYWHERE,
  account = CLAUDE,
) =>
  setEverywhereEntry(entries, accountSettingKey(name, account), scope, value, {
    now,
    base: name === "accountIdleCompaction" ? "onReturn" : [],
  });

const hide = (model: string) => ({
  setModelsHidden: [{ provider: CLAUDE, model, hidden: true }],
});
const star = (model: string) => ({
  setModelFavorites: [{ provider: CLAUDE, model, favorite: true }],
});
const hidden = ({ settings }: { settings: ServerSettings }) =>
  settings.providerModelPreferences?.[CLAUDE]?.hiddenModels ?? [];
const starred = ({ settings }: { settings: ServerSettings }) =>
  (settings.favorites ?? []).filter(({ provider }) => provider === CLAUDE).map((f) => f.model);

describe("an account's model list and idle choice everywhere", () => {
  it("reaches a machine that was off, in the fields the phone app reads", () => {
    const off = machine("off");
    off.patch({ setModelFavorites: [{ provider: WORK, model: "opus", favorite: true }] });
    let entries = set("accountHiddenModels", ["haiku"], START);
    entries = set("accountStarredModels", ["opus"], START, entries);
    entries = set("accountModelOrder", ["sonnet", "opus"], START, entries);
    entries = set("accountIdleCompaction", "off", START, entries);
    off.hear(entries);
    expect(off.settings.providerModelPreferences?.[CLAUDE]).toEqual({
      hiddenModels: ["haiku"],
      modelOrder: ["sonnet", "opus"],
    });
    expect(starred(off)).toEqual(["opus"]);
    expect(off.settings.favorites).toContainEqual({ provider: WORK, model: "opus" });
    expect(resolveIdleCompaction(off.settings, CLAUDE)).toBe("off");
    expect(Object.keys(off.settings.everywhere)).toHaveLength(4);
  });

  it("keeps the list a machine made for itself before it first heard of one", () => {
    const own = machine("own");
    own.patch(hide("sonnet"));
    own.hear(set("accountHiddenModels", ["haiku"], START));
    expect(hidden(own)).toEqual(["sonnet"]);
    own.hear(set("accountHiddenModels", undefined, START + 1, {}, { kind: "machine", id: "own" }));
    expect(hidden(own)).toEqual(["haiku"]);
  });

  it("keeps both changes when two computers change different parts, else the newer one", () => {
    const first = {
      ...set("accountHiddenModels", ["haiku"], START),
      ...set("accountIdleCompaction", "off", START + 1),
    };
    const second = {
      ...set("accountStarredModels", ["opus"], START),
      ...set("accountIdleCompaction", "beforeCacheExpires", START + 2),
    };
    for (const order of [
      [first, second],
      [second, first],
    ]) {
      const target = machine("one");
      for (const entries of order) target.hear(entries);
      expect(hidden(target)).toEqual(["haiku"]);
      expect(starred(target)).toEqual(["opus"]);
      expect(resolveIdleCompaction(target.settings, CLAUDE)).toBe("beforeCacheExpires");
    }
  });

  it("makes a change from the phone app that machine's own, until it is the same again", () => {
    const target = machine("one");
    target.hear(set("accountHiddenModels", ["haiku"], START));
    target.hear(set("accountStarredModels", [], START));
    target.patch(hide("sonnet"), START + 1000);
    const later = set("accountHiddenModels", ["opus"], START + 2000);
    target.hear({ ...later, ...set("accountStarredModels", ["opus"], START + 2000) }, START + 2000);
    expect(hidden(target)).toEqual(["haiku", "sonnet"]);
    // Only the part it changed is its own.
    expect(starred(target)).toEqual(["opus"]);

    target.patch(
      {
        setModelsHidden: [
          { provider: CLAUDE, model: "haiku", hidden: false },
          { provider: CLAUDE, model: "sonnet", hidden: false },
          { provider: CLAUDE, model: "opus", hidden: true },
        ],
      },
      START + 3000,
    );
    target.hear(set("accountHiddenModels", ["fable"], START + 4000), START + 4000);
    expect(hidden(target)).toEqual(["fable"]);
  });

  it("waits for an account the machine does not have, and leaves it alone until then", () => {
    const target = machine("one");
    const entries = {
      ...set("accountHiddenModels", ["haiku"], START, {}, EVERYWHERE, WORK),
      ...set("accountIdleCompaction", "off", START, {}, EVERYWHERE, WORK),
    };
    // Its key must survive saving; account ids have an underscore.
    expect(fitEverywhereSettings(entries)).toBe(entries);
    target.hear(entries);
    expect(target.settings.providerInstances).toEqual({});
    expect(target.settings.providerModelPreferences).toBeNull();

    target.instances({ [WORK]: { driver, config: { homePath: "~/.claude_work" } } }, START + 1000);
    expect(target.settings.providerInstances[WORK]?.config).toEqual({
      homePath: "~/.claude_work",
      idleCompaction: "off",
    });
    expect(target.settings.providerModelPreferences?.[WORK]?.hiddenModels).toEqual(["haiku"]);
    expect(Object.keys(target.settings.everywhere).some((key) => key.includes("@"))).toBe(false);
  });

  it("does not take a reset or removed account for a choice", () => {
    const target = machine("one");
    target.hear(set("accountIdleCompaction", "off", START));
    target.instances({}, START + 1000);
    expect(target.settings.everywhere).not.toHaveProperty([
      `${accountSettingKey("accountIdleCompaction", CLAUDE)}@machine:one`,
    ]);
    expect(resolveIdleCompaction(target.settings, CLAUDE)).toBe("off");
  });

  it("ignores values that are not a model list or a mode, and gives no power", () => {
    const target = machine("one");
    target.patch({ ...hide("haiku"), ...star("opus") });
    target.hear({
      ...set("accountHiddenModels", { haiku: true }, START),
      ...set("accountStarredModels", [1], START),
      ...set("accountIdleCompaction", "sometimes", START),
    });
    expect(hidden(target)).toEqual(["haiku"]);
    expect(starred(target)).toEqual(["opus"]);
    expect(target.settings.providerInstances).toEqual({});
    expect(isPowerEntry(`${hiddenKey}@machine:one`)).toBe(false);
    expect(isPowerEntry("accountPrograms.claudeAgent")).toBe(true);
    expect(readServerSetting(target.settings, "accountPrograms.claudeAgent")).toBeUndefined();
  });
});
