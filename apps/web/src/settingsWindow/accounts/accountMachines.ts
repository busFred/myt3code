import { providerModelsForDisplay } from "@t3tools/client-runtime/provider-models";
import { supportsSharedSettingsSync } from "@t3tools/client-runtime/state/shared-settings";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { ServerSettings } from "@t3tools/contracts/settings";
import type { ClientSettings } from "@t3tools/contracts/settings";
import { isAccountAlwaysThere } from "@t3tools/shared/everywhereAccounts";
import { readCustomModelEntries } from "@t3tools/shared/model";
import { resolveModelPreferences } from "@t3tools/shared/serverSettings";

import type { EnvironmentPresentation } from "../../state/environments";
import type { EverywhereMachine } from "../everywhere/scopes";
import type { SavedAccountMachine } from "./accountLists";
import { type ModelList, readModelList } from "./modelLists";
import { accountConfig } from "./useAccountOnMachines";

export interface AccountMachineSources {
  readonly environments: ReadonlyArray<
    Pick<EnvironmentPresentation, "environmentId" | "label" | "connection" | "serverConfig">
  >;
  readonly providers: ReadonlyMap<EnvironmentId, ReadonlyArray<ServerProvider>>;
  readonly everywhereMachines: ReadonlyArray<EverywhereMachine>;
  readonly legacy: ClientSettings;
}

/**
 * The machines that have an account, with the list each has saved. One that is off comes with what
 * this app last saw there, and is left out when its version could not take a change later.
 */
export function accountMachines(
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
  { environments, providers, everywhereMachines, legacy }: AccountMachineSources,
  waitingList?: (environmentId: EnvironmentId, settings: ServerSettings) => ModelList | undefined,
): ReadonlyArray<SavedAccountMachine> {
  return environments.flatMap((environment): SavedAccountMachine[] => {
    const { environmentId, label } = environment;
    const connected = supportsSharedSettingsSync(environment);
    const keepsEverywhere = everywhereMachines.some(
      (machine) => machine.id === environmentId && machine.keepsEverywhere,
    );
    if (!connected && !keepsEverywhere) return [];
    const machine = { environmentId, label, connected, keepsEverywhere };
    const settings = environment.serverConfig?.settings;
    if (settings === undefined) {
      return isAccountAlwaysThere(instanceId) ? [{ ...machine, models: [], list: null }] : [];
    }
    const live = providers
      .get(environmentId)
      ?.find((provider) => provider.instanceId === instanceId && provider.driver === driver);
    const instance = settings.providerInstances[instanceId];
    if (instance === undefined ? live === undefined : instance.driver !== driver) return [];
    const models = providerModelsForDisplay(
      live?.models,
      driver === "antigravity"
        ? []
        : readCustomModelEntries(accountConfig(instance ?? { driver }).customModels),
    );
    return [
      {
        ...machine,
        models,
        lastSeen: connected ? undefined : settings,
        list:
          waitingList?.(environmentId, settings) ??
          readModelList(resolveModelPreferences(settings, legacy), instanceId, models),
      },
    ];
  });
}
