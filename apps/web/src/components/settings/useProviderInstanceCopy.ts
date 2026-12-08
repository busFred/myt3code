import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
} from "@t3tools/contracts";
import type { ProviderClientDefinition } from "@t3tools/provider-core/client";
import { useGT } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { modelPreferencesFailure as saveFailureLine } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  readEnvironmentProviders,
  readEnvironments,
  useEnvironmentIdsWithProvider,
  useEnvironments,
} from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";
import { providerInstanceFieldsDropped } from "./ProviderSettingsPanel.logic";
import { deriveProviderSettingsFields } from "./ProviderSettingsForm";
import {
  planProviderInstanceCopy,
  providerInstanceFieldLocked,
  resolveProviderInstanceCopyTargets,
  type ProviderInstanceCopyShape,
  type ProviderInstanceFieldId,
  type StoredSecret,
} from "./providerInstanceCopy.logic";

export function providerInstanceCopyShape(
  driverOption: ProviderClientDefinition | undefined,
  resolve: MessageResolver,
): ProviderInstanceCopyShape {
  const fields = driverOption ? deriveProviderSettingsFields(driverOption, undefined, resolve) : [];
  return {
    secretConfigLabels: new Map(
      fields.filter((field) => field.secret === true).map((field) => [field.key, field.label]),
    ),
    dedicatedVariableNames: new Set((driverOption?.environmentFields ?? []).map((f) => f.name)),
  };
}

/**
 * The one place a stored secret would move to another machine. Servers share no secret route
 * yet, so every stored secret is skipped and the toast says so.
 */
function copySensitiveVariable(_request: {
  readonly sourceEnvironmentId: EnvironmentId;
  readonly targetEnvironmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly secret: StoredSecret;
}): Promise<"copied" | "skipped"> {
  return Promise.resolve("skipped");
}

/** The other connected environments with this provider instance. */
export function useProviderInstanceCopyTargets(
  environmentId: EnvironmentId,
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind,
) {
  const { environments } = useEnvironments();
  const withProvider = useEnvironmentIdsWithProvider(instanceId, driver);
  return resolveProviderInstanceCopyTargets(
    environments,
    { environmentId, instanceId, driver },
    (id) => withProvider.has(id),
  ).targets;
}

/** Applies one field of this machine's instance to the same instance on every other machine. */
export function useCopyProviderInstanceField(input: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly shape: ProviderInstanceCopyShape;
}) {
  const gt = useGT();
  const mutateProviderInstance = useAtomCommand(serverEnvironment.mutateProviderInstance, {
    reportFailure: false,
  });
  return useStableCallback(
    async (field: ProviderInstanceFieldId, source: ProviderInstanceConfig) => {
      const { environmentId, instanceId, driver, shape } = input;
      const { targets, lacking } = resolveProviderInstanceCopyTargets(
        readEnvironments(),
        { environmentId, instanceId, driver },
        (id) =>
          readEnvironmentProviders(id)?.some(
            (provider) => provider.instanceId === instanceId && provider.driver === driver,
          ) === true,
      );
      const problems: string[] = [];
      const denied: string[] = [];
      const storedSecrets = new Map<string, StoredSecret>();
      const planned: (typeof targets)[number][] = [];
      const writes = targets.flatMap((target) => {
        if (providerInstanceFieldLocked(target.locks, source, target.instance, field, shape)) {
          problems.push(gt`${{ label: target.label }}: ${{ reason: target.locks?.reason ?? "" }}`);
          return [];
        }
        if (!readEnvironmentScope(target.environmentId, AuthSettingsWriteScope)) {
          denied.push(target.label);
          return [];
        }
        planned.push(target);
        const plan = planProviderInstanceCopy(source, target.instance, field, shape);
        for (const secret of plan.storedSecrets) {
          storedSecrets.set(`${secret.kind}:${secret.name}`, secret);
        }
        return plan.changed ? [{ target, instance: plan.instance }] : [];
      });
      const failures = await Promise.all(
        writes.map(async ({ target, instance }) => {
          const result = await mutateProviderInstance({
            environmentId: target.environmentId,
            input: {
              patch: {},
              providerInstanceMutation: { operation: "upsert", instanceId, instance },
            },
          });
          const failure = saveFailureLine(target.label, result);
          if (failure !== null) return [failure];
          return result._tag === "Success" &&
            providerInstanceFieldsDropped(instance, result.value.providerInstances?.[instanceId])
            ? [
                gt`Could not save on ${{ label: target.label }}: ${{
                  error: gt`This environment does not support this setting. Update T3 Code on it.`,
                }}`,
              ]
            : [];
        }),
      ).then((lines) => lines.flat());
      const notCopied = new Set<string>();
      for (const secret of storedSecrets.values()) {
        for (const target of planned) {
          const outcome = await copySensitiveVariable({
            sourceEnvironmentId: environmentId,
            targetEnvironmentId: target.environmentId,
            instanceId,
            secret,
          });
          if (outcome === "skipped") {
            notCopied.add(
              secret.kind === "config"
                ? (shape.secretConfigLabels.get(secret.name) ?? secret.name)
                : secret.name,
            );
          }
        }
      }
      const lines = [
        ...failures,
        ...problems,
        ...(denied.length > 0
          ? [
              gt`This connection lacks permission to change settings on ${{ environments: denied.join(", ") }}.`,
            ]
          : []),
        ...(lacking.length > 0
          ? [
              gt`Skipped ${{ environments: lacking.join(", ") }}: no ${{ instance: instanceId }} provider of the same type there.`,
            ]
          : []),
        ...(notCopied.size > 0
          ? [gt`${{ names: [...notCopied].join(", ") }} not copied: stored only on this machine.`]
          : []),
      ];
      if (lines.length === 0) return;
      toastManager.add({
        type: failures.length > 0 || denied.length > 0 ? "error" : "warning",
        title: gt`Not everything was copied`,
        description: lines.join("\n"),
      });
    },
  );
}
