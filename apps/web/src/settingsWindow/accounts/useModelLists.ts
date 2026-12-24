import {
  AuthProvidersManageScope,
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
import { resolveProviderInstanceCopyTargets } from "../../components/settings/providerInstanceCopy.logic";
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

const readConfig = (config: unknown): Record<string, unknown> =>
  config !== null && typeof config === "object" ? (config as Record<string, unknown>) : {};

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
  const mutateInstance = useAtomCommand(serverEnvironment.mutateProviderInstance, {
    reportFailure: false,
  });

  const liveProvider = (environmentId: EnvironmentId) =>
    providers
      .get(environmentId)
      ?.find((provider) => provider.instanceId === instanceId && provider.driver === driver);
  const { targets } = resolveProviderInstanceCopyTargets(
    environments,
    { environmentId: null, instanceId, driver },
    (environmentId) => liveProvider(environmentId) !== undefined,
  );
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
          : readCustomModelEntries(readConfig(target.instance.config).customModels),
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
  const editCustomModels = async (
    scope: ModelListScope,
    edit: (models: ReadonlyArray<CustomModelDefinition>) => ReadonlyArray<CustomModelDefinition>,
  ) => {
    const reached = new Set(reachedBy(scope).map((machine) => machine.environmentId));
    const failures = await Promise.all(
      targets
        .filter((target) => reached.has(target.environmentId))
        .map(async ({ environmentId, label, instance, locks }) => {
          if (locks?.configKeys.has("customModels")) return `${label}: ${locks.reason}`;
          if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) {
            return gt`${{ label }}: this connection can't change accounts there.`;
          }
          const config = readConfig(instance.config);
          const before = readCustomModelEntries(config.customModels);
          const after = edit(before);
          if (after === before) return null;
          return modelPreferencesFailure(
            label,
            await mutateInstance({
              environmentId,
              input: {
                patch: {},
                providerInstanceMutation: {
                  operation: "upsert",
                  instanceId,
                  instance: {
                    ...instance,
                    config: { ...config, customModels: after.map(toCustomModelSetting) },
                  },
                },
              },
            }),
          );
        }),
    );
    return report(failures);
  };

  return {
    machines,
    everywhere,
    own,
    listFor: (scope: ModelListScope) =>
      scope === null
        ? everywhere
        : (machines.find((machine) => machine.environmentId === scope)?.list ?? everywhere),
    save: (scope: ModelListScope, next: ModelList) => save(reachedBy(scope), next),
    useEverywhereList: (environmentId: EnvironmentId) =>
      save(
        machines.filter((machine) => machine.environmentId === environmentId),
        everywhere,
      ),
    addCustomModel: (scope: ModelListScope, model: CustomModelDefinition) =>
      editCustomModels(scope, (models) =>
        models.some((entry) => entry.slug === model.slug) ? models : [...models, model],
      ),
    removeCustomModel: (scope: ModelListScope, slug: string) =>
      editCustomModels(scope, (models) =>
        models.some((entry) => entry.slug === slug)
          ? models.filter((entry) => entry.slug !== slug)
          : models,
      ),
  };
}
