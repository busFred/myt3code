import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import {
  filterModelPreferencesPatch,
  filterSharedServerPatch,
  mergeModelOrder,
} from "./sharedSettings.ts";

describe("filterSharedServerPatch", () => {
  it.each(["missing", "disabled", "different-driver", "enabled"] as const)(
    "shares a custom model only when its target provider is enabled (%s)",
    (availability) => {
      const instanceId = ProviderInstanceId.make("codex_personal");
      const selection = {
        instanceId,
        model: "gpt-5.6-luna",
        options: [{ id: "reasoningEffort", value: "low" }],
      };
      const instance = {
        driver: ProviderDriverKind.make(
          availability === "different-driver" ? "claudeAgent" : "codex",
        ),
        enabled: availability !== "disabled",
        config: {},
      };
      const settings = {
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: availability === "missing" ? {} : { [instanceId]: instance },
      };
      const patch = { sidebarAutoSettleAfterDays: 7, textGenerationModelSelection: selection };
      const sourceSettings = {
        ...settings,
        providerInstances: {
          [instanceId]: { ...instance, driver: ProviderDriverKind.make("codex"), enabled: true },
        },
      };
      expect(filterSharedServerPatch(patch, settings, sourceSettings)).toEqual(
        availability === "enabled" ? patch : { sidebarAutoSettleAfterDays: 7 },
      );
    },
  );
});

describe("filterModelPreferencesPatch", () => {
  it("keeps only the changes for provider instances the other environment has", () => {
    const codex = ProviderInstanceId.make("codex");
    const work = ProviderInstanceId.make("codex_work");
    const patch = {
      setModelFavorites: [
        { provider: codex, model: "gpt-5.6", favorite: true },
        { provider: work, model: "gpt-5.6", favorite: true },
      ],
      setModelsHidden: [{ provider: work, model: "gpt-5.6-luna", hidden: true }],
      setProviderModelOrder: { provider: work, modelOrder: ["gpt-5.6"] },
      sidebarAutoSettleAfterDays: 7,
    };
    expect(filterModelPreferencesPatch(patch, (instanceId) => instanceId === codex)).toEqual({
      setModelFavorites: [{ provider: codex, model: "gpt-5.6", favorite: true }],
    });
    expect(filterModelPreferencesPatch(patch, () => false)).toEqual({});
  });
});

describe("mergeModelOrder", () => {
  it("keeps models only this environment has next to the model they followed", () => {
    expect(mergeModelOrder(["local-first", "a", "local", "b", "c"], ["c", "a", "b"])).toEqual([
      "local-first",
      "c",
      "a",
      "local",
      "b",
    ]);
  });
});
