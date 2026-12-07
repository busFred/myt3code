import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import type { ProjectGroup } from "./projectGrouping.ts";
import {
  filterModelPreferencesPatch,
  isSettingsConfigPending,
  isSettingsScopeConfigPending,
  mergeModelOrder,
} from "./sharedSettings.ts";

const ready = { connection: { phase: "connected" as const }, serverConfig: {} };
const awaitingConfig = { connection: { phase: "connected" as const }, serverConfig: null };
const connecting = { connection: { phase: "connecting" as const }, serverConfig: null };
const offline = { connection: { phase: "offline" as const }, serverConfig: null };

describe("isSettingsConfigPending", () => {
  it("waits while an environment is connecting or its config is arriving, unless one is ready", () => {
    expect(isSettingsConfigPending([offline, connecting])).toBe(true);
    expect(isSettingsConfigPending([awaitingConfig])).toBe(true);
    expect(isSettingsConfigPending([connecting, ready])).toBe(false);
    expect(isSettingsConfigPending([offline])).toBe(false);
  });
});

describe("isSettingsScopeConfigPending", () => {
  const local = EnvironmentId.make("local");
  const remote = EnvironmentId.make("remote");
  const environments = [
    [local, connecting],
    [remote, ready],
  ] as const;
  const projectGroups = [
    { key: "app", members: [{ project: { environmentId: local } }] },
  ] as unknown as ProjectGroup[];

  it("a selected project waits for its own environments even when another is ready", () => {
    expect(
      isSettingsScopeConfigPending(environments, {
        selectedIds: null,
        selectedProjectKey: null,
        projectGroups,
      }),
    ).toBe(false);
    expect(
      isSettingsScopeConfigPending(environments, {
        selectedIds: null,
        selectedProjectKey: "app",
        projectGroups,
      }),
    ).toBe(true);
    expect(
      isSettingsScopeConfigPending(environments, {
        selectedIds: new Set([remote]),
        selectedProjectKey: "app",
        projectGroups,
      }),
    ).toBe(false);
  });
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
