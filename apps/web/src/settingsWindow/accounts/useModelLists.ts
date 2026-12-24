import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  type CustomModelDefinition,
  readCustomModelEntries,
  toCustomModelSetting,
} from "@t3tools/shared/model";
import { resolveModelPreferences } from "@t3tools/shared/serverSettings";
import { useGT } from "gt-react";
import { useState } from "react";

import { deriveProviderModelsForDisplay } from "../../components/settings/ProviderInstanceCard";
import { toastManager } from "../../components/ui/toast";
import {
  modelPreferencesFailure,
  prepareModelPreferencesPatch,
  useClientSettings,
} from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  useEnvironmentProvidersIgnoringCheckedAt,
  useEnvironments,
  usePrimaryEnvironmentId,
} from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  type ModelList,
  type ModelListMachine,
  modelListPatch,
  readModelList,
  resolveModelLists,
} from "./modelLists";
import { accountConfig, useAccountOnMachines } from "./useAccountOnMachines";

/** Null is "Everywhere": every machine without a list of its own. */
export type ModelListScope = EnvironmentId | null;

interface PendingList {
  readonly list: ModelList;
  readonly saves: number;
  /** The saved values when the last reply came in; a later change to them replaces `list`. */
  readonly savedAtReply: unknown;
}

const savedPreferences = (settings: ServerSettings) =>
  JSON.stringify([settings.favorites, settings.providerModelPreferences]);

/**
 * One account's picker on every connected machine. This is the only place that decides how a list
 * travels between machines; `modelLists.ts` only says what a list means.
 */
export function useModelLists(instanceId: ProviderInstanceId, driver: ProviderDriverKind) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const providers = useEnvironmentProvidersIgnoringCheckedAt();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const legacy = useClientSettings();
  // The machines answer one after the other, and until the last did they would look different.
  const [pending, setPending] = useState<ReadonlyMap<EnvironmentId, PendingList>>(new Map());
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const { targets, editConfig } = useAccountOnMachines(instanceId, driver);

  const liveProvider = (environmentId: EnvironmentId) =>
    providers
      .get(environmentId)
      ?.find((provider) => provider.instanceId === instanceId && provider.driver === driver);
  const settingsOf = (environmentId: EnvironmentId) =>
    environments.find((environment) => environment.environmentId === environmentId)?.serverConfig
      ?.settings;
  const machines = targets.flatMap((target): ModelListMachine[] => {
    const settings = settingsOf(target.environmentId);
    if (!settings) return [];
    const models = deriveProviderModelsForDisplay({
      liveModels: liveProvider(target.environmentId)?.models,
      customModels:
        driver === "antigravity"
          ? []
          : readCustomModelEntries(accountConfig(target.instance).customModels),
    });
    const waiting = pending.get(target.environmentId);
    const isWaiting =
      waiting !== undefined &&
      (waiting.saves > 0 || waiting.savedAtReply === savedPreferences(settings));
    return [
      {
        environmentId: target.environmentId,
        label: target.label,
        models,
        list: isWaiting
          ? waiting.list
          : readModelList(resolveModelPreferences(settings, legacy), instanceId, models),
      },
    ];
  });
  const { everywhere, own } = resolveModelLists(machines, primaryEnvironmentId);

  const reachedBy = (scope: ModelListScope) =>
    machines.filter((machine) =>
      scope === null ? !own.has(machine.environmentId) : machine.environmentId === scope,
    );

  const report = (failures: ReadonlyArray<string | null>) => {
    const lines = failures.filter((line) => line !== null);
    if (lines.length === 0) return true;
    toastManager.add({ type: "error", title: gt`Models not saved`, description: lines.join("\n") });
    return false;
  };

  const save = async (reached: ReadonlyArray<ModelListMachine>, next: ModelList) => {
    const failures = await Promise.all(
      reached.map(async ({ environmentId, label, models }) => {
        const settings = settingsOf(environmentId);
        if (!settings) return null;
        if (!readEnvironmentScope(environmentId, AuthSettingsWriteScope)) {
          return gt`${{ label }}: this connection can't change settings there.`;
        }
        const patch = modelListPatch(
          instanceId,
          models,
          resolveModelPreferences(settings, legacy),
          next,
        );
        if (patch === null && !pending.has(environmentId)) return null;
        setPending((current) =>
          new Map(current).set(environmentId, {
            list: next,
            saves: (current.get(environmentId)?.saves ?? 0) + 1,
            savedAtReply: undefined,
          }),
        );
        let failure: string | null;
        try {
          failure =
            patch === null
              ? null
              : modelPreferencesFailure(
                  label,
                  await updateSettings({
                    environmentId,
                    input: { patch: await prepareModelPreferencesPatch(settings, patch) },
                  }),
                );
        } catch {
          failure = gt`${{ label }}: could not read the models saved before. Try again.`;
        }
        settle(environmentId, failure !== null);
        return failure;
      }),
    );
    return report(failures);
  };
  const settle = useStableCallback((environmentId: EnvironmentId, failed: boolean) => {
    const settings = settingsOf(environmentId);
    setPending((current) => {
      const entry = current.get(environmentId);
      if (!entry) return current;
      const next = new Map(current);
      if (failed || !settings) next.delete(environmentId);
      else {
        next.set(environmentId, {
          ...entry,
          saves: entry.saves - 1,
          savedAtReply: savedPreferences(settings),
        });
      }
      return next;
    });
  });

  /** Custom models are part of the account on each machine, not of the picker's list. */
  const editCustomModels = (
    scope: ModelListScope,
    edit: (models: ReadonlyArray<CustomModelDefinition>) => ReadonlyArray<CustomModelDefinition>,
  ) =>
    editConfig(
      reachedBy(scope).map((machine) => machine.environmentId),
      "customModels",
      (saved) => {
        const before = readCustomModelEntries(saved);
        const after = edit(before);
        return after === before ? saved : after.map(toCustomModelSetting);
      },
    );

  return {
    machines,
    everywhere,
    own,
    listFor: (scope: ModelListScope) =>
      scope === null
        ? everywhere
        : (machines.find((machine) => machine.environmentId === scope)?.list ?? everywhere),
    save: (scope: ModelListScope, next: ModelList) => save(reachedBy(scope), next),
    matchEverywhere: (environmentId: EnvironmentId) =>
      save(
        machines.filter((machine) => machine.environmentId === environmentId),
        everywhere,
      ),
    addCustomModel: (scope: ModelListScope, model: CustomModelDefinition) =>
      editCustomModels(scope, (models) =>
        models.some((entry) => entry.slug === model.slug) ? models : [...models, model],
      ),
    saveCustomModel: (scope: ModelListScope, model: CustomModelDefinition) =>
      editCustomModels(scope, (models) =>
        models.some((entry) => entry.slug === model.slug)
          ? models.map((entry) => (entry.slug === model.slug ? model : entry))
          : models,
      ),
    removeCustomModel: (scope: ModelListScope, slug: string) =>
      editCustomModels(scope, (models) =>
        models.some((entry) => entry.slug === slug)
          ? models.filter((entry) => entry.slug !== slug)
          : models,
      ),
  };
}
