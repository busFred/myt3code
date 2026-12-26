import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ProviderDriverKind,
  ProviderInstanceConfig,
  ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import { useGT } from "gt-react";

import { resolveProviderInstanceCopyTargets } from "../../components/settings/providerInstanceCopy.logic";
import { toastManager } from "../../components/ui/toast";
import { modelPreferencesFailure } from "../../hooks/useSettings";
import { useEnvironmentIdsWithProvider, useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

export const accountConfig = (instance: ProviderInstanceConfig): Record<string, unknown> =>
  instance.config !== null && typeof instance.config === "object"
    ? (instance.config as Record<string, unknown>)
    : {};

function withConfigValue(config: Record<string, unknown>, key: string, value: unknown) {
  const { [key]: _replaced, ...others } = config;
  return value === undefined ? others : { ...others, [key]: value };
}

/** One account on every connected machine that has it. */
export function useAccountOnMachines(instanceId: ProviderInstanceId, driver: ProviderDriverKind) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const having = useEnvironmentIdsWithProvider(instanceId, driver);
  const mutateInstance = useAtomCommand(serverEnvironment.mutateProviderInstance, {
    reportFailure: false,
  });
  const { targets } = resolveProviderInstanceCopyTargets(
    environments,
    { environmentId: null, instanceId, driver },
    (environmentId) => having.has(environmentId),
  );

  /** Changes one config value where it differs; the rest of each machine's account stays. */
  const editConfig = async (
    environmentIds: ReadonlyArray<EnvironmentId>,
    key: string,
    edit: (value: unknown) => unknown,
  ): Promise<boolean> => {
    const failures = await Promise.all(
      targets
        .filter((target) => environmentIds.includes(target.environmentId))
        .map(async ({ environmentId, label, instance, locks }) => {
          const config = accountConfig(instance);
          const value = edit(config[key]);
          if (value === config[key]) return null;
          if (locks?.configKeys.has(key)) return `${label}: ${locks.reason}`;
          if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) {
            return gt`${{ label }}: this connection can't change accounts there.`;
          }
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
                    config: withConfigValue(config, key, value),
                  },
                },
              },
            }),
          );
        }),
    );
    const lines = failures.filter((line) => line !== null);
    if (lines.length > 0) {
      toastManager.add({
        type: "error",
        title: gt`Not saved on every machine`,
        description: lines.join("\n"),
      });
    }
    return lines.length === 0;
  };

  return { targets, editConfig };
}
