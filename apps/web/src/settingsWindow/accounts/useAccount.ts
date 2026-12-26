import { isProviderUpdateActive } from "@t3tools/client-runtime/provider-update";
import {
  managedInstanceLocks,
  providerInstanceFieldsDropped,
} from "@t3tools/client-runtime/provider-instance-settings";
import { errorDisplayMessage, thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthProvidersManageScope, AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ProviderInstanceConfig,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import { resolveProviderInstanceEnabled } from "@t3tools/contracts/settings";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import { useAtomValue } from "@effect/atom-react";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { providerClients } from "../../components/settings/providerDriverMeta";
import { toastManager } from "../../components/ui/toast";
import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
} from "../../hooks/useSettings";
import { ensureLocalApi } from "../../localApi";
import { resolveAppModelSelectionState } from "../../modelSelection";
import { useEnvironment } from "../../state/environments";
import { useManagedPolicy } from "../../state/managedPolicy";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { type AccountRow, accountsOnMachine } from "./accountRows";
import { accountConfig } from "./useAccountOnMachines";

/** The accounts one machine has, as the page lists them. */
export function useAccountsOnMachine(environmentId: EnvironmentId) {
  const settings = useEnvironmentSettings(environmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  return {
    settings,
    providers,
    accounts: accountsOnMachine(providerClients.definitions, settings, providers),
  };
}

/** One account on one machine, and what can be done with it. */
export function useAccount(environmentId: EnvironmentId, instanceId: ProviderInstanceId) {
  const gt = useGT();
  const m = useMessages();
  const { settings, providers, accounts } = useAccountsOnMachine(environmentId);
  const account = accounts.find((row) => row.instanceId === instanceId);
  const provider = providers.find((candidate) => candidate.instanceId === instanceId);
  const machine = useEnvironment(environmentId);
  const readOnly = !useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const policy = useManagedPolicy(environmentId);
  const persist = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const options = { reportFailure: false };
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, options);
  const updateProvider = useAtomCommand(serverEnvironment.updateProvider, options);
  const uninstallAgent = useAtomCommand(
    serverEnvironment.uninstallAcpRegistryManagedBinary,
    options,
  );
  const [checking, setChecking] = useState(false);
  const [startingUpdate, setStartingUpdate] = useState(false);

  const report = (title: string, result: AtomCommandResult<unknown, unknown>) => {
    if (result._tag !== "Failure") return true;
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, m) ?? errorDisplayMessage(error, m) ?? error.message)
            : gt`Try again.`,
      });
    }
    return false;
  };

  const save = async (next: ProviderInstanceConfig): Promise<boolean> => {
    const turnsOff =
      account !== undefined && account.enabled && !resolveProviderInstanceEnabled(next);
    // A model for titles on an account that turns off would stop working.
    const losesTextModel =
      turnsOff &&
      resolveAppModelSelectionState(settings, providers).instanceId === instanceId &&
      readEnvironmentScope(environmentId, AuthSettingsWriteScope);
    const result = await persist(
      { operation: "upsert", instanceId, instance: next },
      losesTextModel
        ? { textGenerationModelSelection: DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection }
        : {},
    );
    if (!report(gt`Account not saved`, result)) return false;
    if (
      result._tag === "Success" &&
      providerInstanceFieldsDropped(next, result.value.providerInstances?.[instanceId])
    ) {
      toastManager.add({
        type: "error",
        title: gt`Account not saved`,
        description: gt`T3 Code on this machine is too old for this setting. Update it there.`,
      });
      return false;
    }
    return true;
  };

  /** Resolves true once the account is gone, or back to its standard settings. */
  const remove = async (question: string): Promise<boolean> => {
    if (!account) return false;
    if (!(await ensureLocalApi().dialogs.confirm(question, { variant: "destructive" }))) {
      return false;
    }
    if (!report(gt`Account not removed`, await persist({ operation: "remove", instanceId }))) {
      return false;
    }
    const { source, agentId } = accountConfig(account.instance);
    if (account.driver === "acpRegistry" && source !== "local" && typeof agentId === "string") {
      // The server keeps the program while another account still uses it.
      report(
        gt`The account is gone, but its downloaded program is still there`,
        await uninstallAgent({ environmentId, input: { agentId } }),
      );
    }
    return true;
  };

  const check = async () => {
    setChecking(true);
    const result = await refreshProviders({
      environmentId,
      input: { instanceId, refreshModels: true, reloadSecrets: true },
    });
    setChecking(false);
    report(gt`Could not check this account`, result);
  };

  const update = async (targetVersion?: string) => {
    if (!provider || startingUpdate) return;
    setStartingUpdate(true);
    const result = await updateProvider({
      environmentId,
      input: {
        provider: provider.driver,
        instanceId,
        ...(targetVersion ? { targetVersion } : {}),
      },
    });
    setStartingUpdate(false);
    report(gt`Could not update the program`, result);
  };

  return {
    account,
    provider,
    settings,
    machineLabel: machine?.label ?? environmentId,
    readOnly,
    locks: account && managedInstanceLocks(policy, account.driver, m),
    checking,
    updating: startingUpdate || (provider !== undefined && isProviderUpdateActive(provider)),
    save,
    remove,
    check,
    update,
  };
}

/** An account that is there, as the sections of its screen take it. */
export type OpenAccount = Omit<ReturnType<typeof useAccount>, "account"> & {
  readonly account: AccountRow;
  readonly environmentId: EnvironmentId;
};
