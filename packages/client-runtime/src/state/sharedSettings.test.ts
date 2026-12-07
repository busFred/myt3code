import { ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";

import { filterModelPreferencesPatch, mergeModelOrder } from "./sharedSettings.ts";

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
