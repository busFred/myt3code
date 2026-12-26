import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderModel } from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { applyServerSettingsPatch, resolveModelPreferences } from "@t3tools/shared/serverSettings";
import { describe, expect, it } from "vite-plus/test";

import {
  type ModelList,
  type ModelListMachine,
  modelListPatch,
  modelsInPicker,
  modelsOnAnyMachine,
  modelsOutOfPicker,
  moveModel,
  putModelIn,
  putModelsBack,
  readModelList,
  resolveModelLists,
  starModel,
  takeAllModelsOut,
  takeModelOut,
} from "./modelLists";

const claude = ProviderInstanceId.make("claudeAgent");
const model = (slug: string, isCustom = false): ServerProviderModel => ({
  slug,
  name: slug,
  isCustom,
  capabilities: null,
});
const models = ["opus", "sonnet", "haiku"].map((slug) => model(slug));
const empty: ModelList = { hidden: [], order: [], starred: [] };
const shown = (list: ModelList, of = models) => modelsInPicker(list, of).map(({ slug }) => slug);

const machine = (
  id: string,
  list: ModelList = empty,
  of: ReadonlyArray<ServerProviderModel> = models,
): ModelListMachine => ({
  environmentId: EnvironmentId.make(id),
  label: id,
  models: of,
  list,
});

const save = (settings: ServerSettings, next: ModelList, of = models) => {
  const preferences = resolveModelPreferences(settings);
  const current = readModelList(preferences, claude, of);
  const patch = modelListPatch(claude, of, preferences, current, next);
  return patch === null ? settings : applyServerSettingsPatch(settings, patch);
};
const read = (settings: ServerSettings, of = models) =>
  readModelList(resolveModelPreferences(settings), claude, of);

describe("model list edits", () => {
  it("brings back the same picker after everything was taken out and added again", () => {
    const own = model("mine", true);
    const all = [...models, own];
    const before = moveModel(starModel(empty, "sonnet", true), "haiku", "opus", all);
    const out = takeAllModelsOut(before, all);
    expect(shown(out, all)).toEqual(["mine"]);
    expect(
      shown(
        putModelsBack(
          out,
          models.map(({ slug }) => slug),
        ),
        all,
      ),
    ).toEqual(shown(before, all));
  });

  it("survives a save on a server and leaves other accounts alone", () => {
    const other = ProviderInstanceId.make("claude_work");
    const before: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      favorites: [{ provider: other, model: "opus" }],
      providerModelPreferences: { [other]: { hiddenModels: ["haiku"], modelOrder: ["sonnet"] } },
    };
    const wanted = moveModel(
      takeModelOut(starModel(empty, "haiku", true), "opus"),
      "sonnet",
      "haiku",
      models,
    );
    const after = save(before, wanted);
    expect(shown(read(after))).toEqual(["haiku", "sonnet"]);
    expect(after.favorites).toContainEqual({ provider: other, model: "opus" });
    expect(after.providerModelPreferences?.[other]).toEqual({
      hiddenModels: ["haiku"],
      modelOrder: ["sonnet"],
    });
  });

  it("shows a new model at the end, and a put-back model too", () => {
    const ordered = moveModel(takeModelOut(empty, "opus"), "haiku", "sonnet", models);
    const grown = [model("next"), ...models];
    expect(shown(ordered, grown)).toEqual(["haiku", "sonnet", "next"]);
    const back = putModelIn(ordered, "opus", grown);
    expect(shown(back, grown)).toEqual(["haiku", "sonnet", "next", "opus"]);
    expect(modelsOutOfPicker(back, grown)).toEqual([]);
  });

  it("undoes a change whose save has not come back yet", () => {
    const before = resolveModelPreferences(DEFAULT_SERVER_SETTINGS);
    const starred = starModel(empty, "opus", true);
    const first = modelListPatch(claude, models, before, empty, starred);
    const second = modelListPatch(claude, models, before, starred, empty);
    const after = applyServerSettingsPatch(
      applyServerSettingsPatch(DEFAULT_SERVER_SETTINGS, first!),
      second!,
    );
    expect(after.favorites).toEqual([]);
  });

  it("removes a star an older phone app saved under the model's alias", () => {
    const aliased = [{ ...model("opus"), aliases: ["best"] }];
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      favorites: [{ provider: claude, model: "best" }],
    };
    expect(read(settings, aliased).starred).toEqual(["opus"]);
    const after = save(settings, starModel(read(settings, aliased), "opus", false), aliased);
    expect(after.favorites).toEqual([]);
  });
});

describe("resolveModelLists", () => {
  const different = takeModelOut(empty, "haiku");

  it("takes the list most machines share and marks the ones that differ", () => {
    const { everywhere, own } = resolveModelLists(
      [machine("one", different), machine("two"), machine("three")],
      EnvironmentId.make("one"),
    );
    expect([...own]).toEqual(["one"]);
    expect(shown(everywhere)).toEqual(["opus", "sonnet", "haiku"]);
  });

  it("does not count a model only one machine has as a difference", () => {
    const special = model("special");
    const machines = [
      machine("one"),
      machine("two", starModel(takeModelOut(empty, "special"), "opus", false), [
        special,
        ...models,
      ]),
    ];
    const { everywhere, own } = resolveModelLists(machines, EnvironmentId.make("one"));
    expect(own.size).toBe(0);
    expect(everywhere.hidden).toEqual(["special"]);
    expect(modelsOnAnyMachine(machines).map(({ slug }) => slug)).toContain("special");
  });
});
