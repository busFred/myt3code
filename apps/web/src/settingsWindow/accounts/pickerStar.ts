import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { resolveModelPreferences } from "@t3tools/shared/serverSettings";

import { getClientSettings, prepareModelPreferencesPatch } from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import {
  readEnvironmentProviders,
  readEnvironments,
  readPrimaryEnvironmentId,
} from "../../state/environments";
import { isOwnMachine } from "../../state/ownMachines";
import { providersByEnvironmentIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import {
  everywhereEntriesAtom,
  everywhereMachinesAtom,
  setDifferences,
} from "../everywhere/everywhereStore";
import { modelListChanges, resolveAccountLists } from "./accountLists";
import { accountMachines } from "./accountMachines";
import { modelListPatch, starModel } from "./modelLists";

/**
 * Stars or unstars a model from a chat on this machine: everywhere, or only here when the machine
 * has its own list. False when the machine keeps no values for everywhere.
 */
export function toggleStarFromPicker(
  environmentId: EnvironmentId,
  instanceId: ProviderInstanceId,
  model: string,
): boolean {
  const driver = readEnvironmentProviders(environmentId)?.find(
    (provider) => provider.instanceId === instanceId,
  )?.driver;
  if (driver === undefined) return false;
  // A star here must not reach a machine someone else lets the user use.
  const environments = readEnvironments().filter(
    (environment) =>
      environment.connection.phase !== "connected" || isOwnMachine(environment.environmentId),
  );
  const legacy = getClientSettings();
  const entries = appAtomRegistry.get(everywhereEntriesAtom);
  const lists = resolveAccountLists(
    instanceId,
    accountMachines(instanceId, driver, {
      environments,
      providers: appAtomRegistry.get(providersByEnvironmentIgnoringCheckedAtAtom),
      everywhereMachines: appAtomRegistry.get(everywhereMachinesAtom),
      legacy,
    }),
    entries,
    readPrimaryEnvironmentId(),
  );
  const here = lists.machines.find((machine) => machine.environmentId === environmentId);
  if (!here?.keepsEverywhere) return false;
  const scope = lists.own.has(environmentId) ? environmentId : null;
  // The star follows what this chat shows, also where the others differ.
  const starred = !here.list.starred.includes(model);
  const next = starModel(scope === null ? lists.everywhere : here.list, model, starred);
  const changes = modelListChanges(instanceId, lists, entries, scope, next);
  if (changes.length > 0) setDifferences(changes);
  if (scope !== null) return true;

  for (const machine of lists.machines) {
    if (machine.keepsEverywhere || lists.own.has(machine.environmentId)) continue;
    const settings = environments.find((other) => other.environmentId === machine.environmentId)
      ?.serverConfig?.settings;
    if (
      settings === undefined ||
      !readEnvironmentScope(machine.environmentId, AuthSettingsWriteScope)
    ) {
      continue;
    }
    const patch = modelListPatch(
      instanceId,
      machine.models,
      resolveModelPreferences(settings, legacy),
      machine.list,
      next,
    );
    if (patch === null) continue;
    void prepareModelPreferencesPatch(settings, patch).then((prepared) =>
      runAtomCommand(
        appAtomRegistry,
        serverEnvironment.updateSettings,
        { environmentId: machine.environmentId, input: { patch: prepared } },
        { reportFailure: true },
      ),
    );
  }
  return true;
}
