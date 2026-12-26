import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  deriveAvailableInstanceId,
  deriveInstanceId,
} from "@t3tools/client-runtime/provider-instance-ids";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import {
  defaultInstanceIdForDriver,
  type ProviderDriverKind,
  type ProviderInstanceConfig,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { providerClients } from "~/components/settings/providerDriverMeta";
import { toastManager } from "~/components/ui/toast";
import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
} from "~/hooks/useSettings";
import { useEnvironment } from "~/state/environments";
import { useEnvironmentScope } from "~/state/session";

import { useSettingsWindowLocation } from "../location";
import { accountScreen } from "./accountRef";

/** Adds an account to one machine, then opens its screen, where signing in goes on. */
export function useNewAccount(environmentId: EnvironmentId) {
  const gt = useGT();
  const m = useMessages();
  const { page, go } = useSettingsWindowLocation();
  const settings = useEnvironmentSettings(environmentId);
  const persist = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const machine = useEnvironment(environmentId);
  const canAdd = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const [saving, setSaving] = useState(false);

  const open = (instanceId: ProviderInstanceId) =>
    go({ page, screens: [accountScreen(environmentId, instanceId)] });

  const add = async (
    driver: ProviderDriverKind,
    account: Omit<ProviderInstanceConfig, "driver" | "enabled">,
  ) => {
    if (!canAdd || saving) return;
    // Codex and Claude run under these ids before anything about them is saved.
    const taken = new Set(["codex", "claudeAgent", ...Object.keys(settings.providerInstances)]);
    const name = account.displayName?.trim() ?? "";
    const instanceId = ProviderInstanceId.make(
      deriveAvailableInstanceId(
        // An agent's first account under its own name takes the agent's standard slot.
        (label) =>
          label === providerClients.get(driver)?.label
            ? defaultInstanceIdForDriver(driver)
            : deriveInstanceId(driver, label) || `${driver}_account`,
        name,
        taken,
      ),
    );
    setSaving(true);
    const result = await persist({
      operation: "create",
      instanceId,
      instance: { ...account, driver, enabled: true },
    });
    setSaving(false);
    if (result._tag === "Success") {
      open(instanceId);
      return;
    }
    const error = squashAtomCommandFailure(result);
    toastManager.add({
      type: "error",
      title: gt`Account not added`,
      description:
        error instanceof Error ? (thrownErrorMessage(error, m) ?? error.message) : gt`Try again.`,
    });
  };

  return { settings, canAdd, saving, add, open, machineLabel: machine?.label ?? environmentId };
}
