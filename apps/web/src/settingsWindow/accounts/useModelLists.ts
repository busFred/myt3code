import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProviderModel,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  type CustomModelDefinition,
  readCustomModelEntries,
  toCustomModelSetting,
} from "@t3tools/shared/model";
import { resolveModelPreferences } from "@t3tools/shared/serverSettings";
import { useAtomValue } from "@effect/atom-react";
import { useGT } from "gt-react";
import { useRef, useState } from "react";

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
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  everywhereEntriesAtom,
  everywhereMachinesAtom,
  setDifferences,
} from "../everywhere/everywhereStore";
import { type AccountMachine, modelListChanges, resolveAccountLists } from "./accountLists";
import { type ModelList, modelListPatch, modelsOnAnyMachine, readModelList } from "./modelLists";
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
 * One account's picker on every connected machine. Saved with the values for everywhere, which
 * also reach a machine that is off now; one with an older version is written to directly.
 */
export function useModelLists(instanceId: ProviderInstanceId, driver: ProviderDriverKind) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const providers = useEnvironmentProvidersIgnoringCheckedAt();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const legacy = useClientSettings();
  const everywhereMachines = useAtomValue(everywhereMachinesAtom);
  // Only for older versions: they answer one after the other, and look different until the last did.
  const [pending, setPending] = useState<ReadonlyMap<EnvironmentId, PendingList>>(new Map());
  // A second click before the next render has to build on the first one.
  const latestPending = useRef(pending);
  const updatePending = (
    update: (
      lists: ReadonlyMap<EnvironmentId, PendingList>,
    ) => ReadonlyMap<EnvironmentId, PendingList>,
  ) => {
    latestPending.current = update(latestPending.current);
    setPending(latestPending.current);
  };
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const { targets, editConfig } = useAccountOnMachines(instanceId, driver);

  const liveProvider = (environmentId: EnvironmentId) =>
    providers
      .get(environmentId)
      ?.find((provider) => provider.instanceId === instanceId && provider.driver === driver);
  const settingsOf = (environmentId: EnvironmentId) =>
    environments.find((environment) => environment.environmentId === environmentId)?.serverConfig
      ?.settings;
  const machinesWith = (
    waitingLists: ReadonlyMap<EnvironmentId, PendingList>,
  ): ReadonlyArray<AccountMachine> =>
    targets.flatMap((target): AccountMachine[] => {
      const settings = settingsOf(target.environmentId);
      if (!settings) return [];
      const models = deriveProviderModelsForDisplay({
        liveModels: liveProvider(target.environmentId)?.models,
        customModels:
          driver === "antigravity"
            ? []
            : readCustomModelEntries(accountConfig(target.instance).customModels),
      });
      const waiting = waitingLists.get(target.environmentId);
      const isWaiting =
        waiting !== undefined &&
        (waiting.saves > 0 || waiting.savedAtReply === savedPreferences(settings));
      return [
        {
          environmentId: target.environmentId,
          label: target.label,
          keepsEverywhere: everywhereMachines.some(
            ({ id, keepsEverywhere }) => id === target.environmentId && keepsEverywhere,
          ),
          models,
          list: isWaiting
            ? waiting.list
            : readModelList(resolveModelPreferences(settings, legacy), instanceId, models),
        },
      ];
    });
  const { machines, everywhere, own } = resolveAccountLists(
    instanceId,
    machinesWith(pending),
    useAtomValue(everywhereEntriesAtom),
    primaryEnvironmentId,
  );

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

  const save = async (
    scope: ModelListScope,
    edit: (
      list: ModelList,
      models: ReadonlyArray<ServerProviderModel>,
      everywhere: ModelList,
    ) => ModelList,
  ) => {
    const entries = appAtomRegistry.get(everywhereEntriesAtom);
    const lists = resolveAccountLists(
      instanceId,
      machinesWith(latestPending.current),
      entries,
      primaryEnvironmentId,
    );
    const reached = lists.machines.filter(({ environmentId }) =>
      scope === null ? !lists.own.has(environmentId) : environmentId === scope,
    );
    const only = scope === null ? undefined : reached[0];
    const next = edit(
      only?.list ?? lists.everywhere,
      only?.models ?? modelsOnAnyMachine(lists.machines),
      lists.everywhere,
    );
    const changes = modelListChanges(instanceId, lists, entries, scope, next);
    if (changes.length > 0) setDifferences(changes);
    const failures = await Promise.all(
      reached.map(async ({ environmentId, label, models, list, keepsEverywhere }) => {
        if (keepsEverywhere) return null;
        const settings = settingsOf(environmentId);
        if (!settings) return null;
        const preferences = resolveModelPreferences(settings, legacy);
        const patch = modelListPatch(instanceId, models, preferences, list, next);
        if (patch === null) return null;
        if (!readEnvironmentScope(environmentId, AuthSettingsWriteScope)) {
          return gt`${{ label }}: this connection can't change settings there.`;
        }
        updatePending((current) =>
          new Map(current).set(environmentId, {
            list: next,
            saves: (current.get(environmentId)?.saves ?? 0) + 1,
            savedAtReply: undefined,
          }),
        );
        let failure: string | null;
        try {
          failure = modelPreferencesFailure(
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
    updatePending((current) => {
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
    save,
    matchEverywhere: (environmentId: EnvironmentId) =>
      save(environmentId, (_list, _models, shared) => shared),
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
