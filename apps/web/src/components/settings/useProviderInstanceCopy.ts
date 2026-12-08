import {
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  type EnvironmentId,
  type ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
  resolveProviderInstanceEnabled,
} from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS } from "@t3tools/contracts/settings";
import type { ProviderClientDefinition } from "@t3tools/provider-core/client";
import { useGT, useMessages } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { modelPreferencesFailure as saveFailureLine } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  readEnvironment,
  readEnvironmentProviders,
  readEnvironments,
  useEnvironmentIdsWithProvider,
  useEnvironments,
} from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { toastManager } from "../ui/toast";
import { confirmSecretCopy } from "./secretCopyDialog";
import { secretCopySlot, type SecretCopyItem, type SecretCopyTarget } from "./secretCopy.logic";
import {
  readSecretCopyAvailable,
  sendSecretCopies,
  showSecretCopyResult,
  useSecretCopyCandidates,
} from "./settingsSecretCopy";
import { providerInstanceFieldsDropped } from "./ProviderSettingsPanel.logic";
import { deriveProviderSettingsFields } from "./ProviderSettingsForm";
import {
  createProviderInstanceMixed,
  planProviderInstanceCopy,
  providerInstanceChangedFields,
  providerInstanceFieldLocked,
  providerInstanceFieldStoresSecret,
  resolveProviderInstanceCopyTargets,
  type ProviderInstanceCopyShape,
  type ProviderInstanceFieldId,
  type StoredSecret,
} from "./providerInstanceCopy.logic";

function providerInstanceCopyShape(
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
 * How `instance`, shown from `environmentId`, reads across every connected machine that has it:
 * which fields disagree, and the action that sends a key stored here to the machines without it.
 * Called once per open editor, never from a list row.
 */
export function useProviderInstanceOnAllMachines({
  environmentId,
  instanceId,
  driver,
  driverOption,
  instance,
}: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly driverOption: ProviderClientDefinition | undefined;
  readonly instance: ProviderInstanceConfig;
}) {
  const resolve = useMessages();
  const shape = providerInstanceCopyShape(driverOption, resolve);
  const { environments } = useEnvironments();
  const withProvider = useEnvironmentIdsWithProvider(instanceId, driver);
  const { targets } = resolveProviderInstanceCopyTargets(
    environments,
    { environmentId: null, instanceId, driver },
    (id) => withProvider.has(id),
  );
  const copyField = useCopyProviderInstanceField({ environmentId, instanceId, driver, shape });
  const canSendKeys = useSecretCopyCandidates(environmentId) !== undefined;
  const mixed = createProviderInstanceMixed(instance, targets, shape);
  return {
    mixed,
    copySavedKey: (field: ProviderInstanceFieldId) =>
      canSendKeys && mixed(field) && providerInstanceFieldStoresSecret(instance, field, shape)
        ? () => void copyField(field, instance)
        : undefined,
  };
}

/**
 * Saves what an edit of `shown` changed on every connected machine that has the instance. Each
 * machine keeps its other fields; a locked field, a machine without permission or without the
 * instance is skipped, and one toast names them.
 */
export function useSaveProviderInstanceOnAllMachines() {
  const gt = useGT();
  const resolve = useMessages();
  const mutateProviderInstance = useAtomCommand(serverEnvironment.mutateProviderInstance, {
    reportFailure: false,
  });
  return useStableCallback(
    async (input: {
      readonly instanceId: ProviderInstanceId;
      readonly driver: ProviderDriverKind;
      readonly driverOption: ProviderClientDefinition | undefined;
      readonly shown: ProviderInstanceConfig;
      readonly next: ProviderInstanceConfig;
      /** The field the user set, written even where it matches `shown`: other machines may not. */
      readonly field: ProviderInstanceFieldId | undefined;
    }): Promise<boolean> => {
      const { instanceId, driver, shown, next } = input;
      const shape = providerInstanceCopyShape(input.driverOption, resolve);
      const changed = providerInstanceChangedFields(shown, next, shape);
      const { edited } = changed;
      const fields =
        input.field === undefined || changed.fields.includes(input.field)
          ? changed.fields
          : [...changed.fields, input.field];
      if (fields.length === 0) return true;
      const { targets, lacking } = resolveProviderInstanceCopyTargets(
        readEnvironments(),
        { environmentId: null, instanceId, driver },
        (id) =>
          readEnvironmentProviders(id)?.some(
            (provider) => provider.instanceId === instanceId && provider.driver === driver,
          ) === true,
      );
      const problems: string[] = [];
      const denied: string[] = [];
      const writes = targets.flatMap((target) => {
        if (!readEnvironmentScope(target.environmentId, AuthProvidersManageScope)) {
          denied.push(target.label);
          return [];
        }
        let instance = target.instance;
        let changed = false;
        for (const field of fields) {
          if (providerInstanceFieldLocked(target.locks, next, target.instance, field, shape)) {
            problems.push(
              gt`${{ label: target.label }}: ${{ reason: target.locks?.reason ?? "" }}`,
            );
            continue;
          }
          const copy = planProviderInstanceCopy(next, instance, field, shape, edited);
          instance = copy.instance;
          changed = changed || copy.changed;
        }
        if (!changed) return [];
        const settings = readEnvironment(target.environmentId)?.serverConfig?.settings;
        // A text generation model on a provider that turns off would stop working.
        const clearsTextGeneration =
          resolveProviderInstanceEnabled(target.instance) &&
          !resolveProviderInstanceEnabled(instance) &&
          settings?.textGenerationModelSelection?.instanceId === instanceId &&
          readEnvironmentScope(target.environmentId, AuthSettingsWriteScope);
        return [{ target, instance, clearsTextGeneration }];
      });
      const saves = await Promise.all(
        writes.map(async ({ target, instance, clearsTextGeneration }) => {
          const result = await mutateProviderInstance({
            environmentId: target.environmentId,
            input: {
              patch: clearsTextGeneration
                ? {
                    textGenerationModelSelection:
                      DEFAULT_UNIFIED_SETTINGS.textGenerationModelSelection,
                  }
                : {},
              providerInstanceMutation: { operation: "upsert", instanceId, instance },
            },
          });
          const failure = saveFailureLine(target.label, result);
          if (failure !== null) return failure;
          return result._tag === "Success" &&
            providerInstanceFieldsDropped(instance, result.value.providerInstances?.[instanceId])
            ? gt`Could not save on ${{ label: target.label }}: ${{
                error: gt`This environment does not support this setting. Update T3 Code on it.`,
              }}`
            : null;
        }),
      );
      const failures = saves.filter((line) => line !== null);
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
      ];
      if (lines.length > 0) {
        toastManager.add({
          type: failures.length > 0 || denied.length > 0 ? "error" : "warning",
          title: gt`Not saved on every machine`,
          description: lines.join("\n"),
        });
      }
      // Nothing to write is a save only when nothing stood in the way.
      return writes.length > 0 ? failures.length === 0 : lines.length === 0;
    },
  );
}

/** Applies one field of this machine's instance to the same instance on every other machine. */
function useCopyProviderInstanceField(input: {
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
      // Sending a saved key is its own, dangerous act: decided before any write below.
      const sendKeys = readSecretCopyAvailable(environmentId);
      const keyLabel = (secret: StoredSecret) =>
        secret.kind === "config"
          ? (shape.secretConfigLabels.get(secret.name) ?? secret.name)
          : secret.name;
      // Read from the live store each time, so edits made on a target while the dialog was open
      // are what the copy is applied to.
      const plan = () => {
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
            problems.push(
              gt`${{ label: target.label }}: ${{ reason: target.locks?.reason ?? "" }}`,
            );
            return [];
          }
          // An instance write with no settings patch needs the providers scope.
          if (!readEnvironmentScope(target.environmentId, AuthProvidersManageScope)) {
            denied.push(target.label);
            return [];
          }
          planned.push(target);
          const copy = planProviderInstanceCopy(source, target.instance, field, shape);
          for (const secret of copy.storedSecrets) {
            storedSecrets.set(`${secret.kind}:${secret.name}`, secret);
          }
          // A key lands only in an entry the target already saved, so a default one gets its entry first.
          const needsEntry = sendKeys && copy.storedSecrets.length > 0 && !target.saved;
          return copy.changed || needsEntry ? [{ target, instance: copy.instance }] : [];
        });
        return { lacking, problems, denied, planned, writes, keys: [...storedSecrets.values()] };
      };
      let current = plan();
      if (sendKeys && current.keys.length > 0 && current.planned.length > 0) {
        const confirmedTargets = new Set(current.planned.map((target) => target.environmentId));
        const confirmedKeys = new Set(
          current.keys.map((secret) => `${secret.kind}:${secret.name}`),
        );
        const confirmed = await confirmSecretCopy({
          targets: current.planned.map(({ environmentId: id, label }) => ({ id, label })),
          items: current.keys.map(keyLabel),
          replace: false,
        });
        if (!confirmed) return;
        // Only what the user confirmed: a machine or key that appeared while the dialog was open
        // gets nothing.
        const next = plan();
        current = {
          ...next,
          planned: next.planned.filter((target) => confirmedTargets.has(target.environmentId)),
          writes: next.writes.filter(({ target }) => confirmedTargets.has(target.environmentId)),
          keys: next.keys.filter((secret) => confirmedKeys.has(`${secret.kind}:${secret.name}`)),
        };
      }
      const { lacking, problems, denied, planned, writes, keys } = current;
      const saves = await Promise.all(
        writes.map(async ({ target, instance }) => {
          const result = await mutateProviderInstance({
            environmentId: target.environmentId,
            input: {
              patch: {},
              providerInstanceMutation: { operation: "upsert", instanceId, instance },
            },
          });
          const failure = saveFailureLine(target.label, result);
          if (failure !== null) return { target, lines: [failure] };
          return {
            target,
            lines:
              result._tag === "Success" &&
              providerInstanceFieldsDropped(instance, result.value.providerInstances?.[instanceId])
                ? [
                    gt`Could not save on ${{ label: target.label }}: ${{
                      error: gt`This environment does not support this setting. Update T3 Code on it.`,
                    }}`,
                  ]
                : [],
          };
        }),
      );
      const failures = saves.flatMap(({ lines }) => lines);
      const saveFailed = new Set(
        saves.filter(({ lines }) => lines.length > 0).map(({ target }) => target.environmentId),
      );
      const notCopied = new Set<string>();
      let outcomes: Awaited<ReturnType<typeof sendSecretCopies>> = [];
      if (sendKeys) {
        const pairs = planned
          .filter((target) => !saveFailed.has(target.environmentId))
          .flatMap((target) =>
            keys.flatMap((secret) => {
              const slot = secretCopySlot(
                secret.kind === "config"
                  ? {
                      kind: "providerConfig",
                      providerInstanceId: instanceId,
                      driver,
                      field: secret.name,
                    }
                  : {
                      kind: "providerEnvironment",
                      providerInstanceId: instanceId,
                      driver,
                      name: secret.name,
                    },
              );
              const item: SecretCopyItem | undefined =
                slot === undefined ? undefined : { slot, label: keyLabel(secret) };
              const to: SecretCopyTarget = {
                environmentId: target.environmentId,
                label: target.label,
              };
              return item === undefined ? [] : [{ target: to, item }];
            }),
          );
        outcomes = await sendSecretCopies(environmentId, pairs, false);
      } else {
        for (const secret of keys) {
          if (planned.length > 0) notCopied.add(keyLabel(secret));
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
      if (sendKeys) {
        showSecretCopyResult(environmentId, outcomes, {
          lines,
          type: failures.length > 0 || denied.length > 0 ? "error" : "warning",
        });
        return;
      }
      if (lines.length === 0) return;
      toastManager.add({
        type: failures.length > 0 || denied.length > 0 ? "error" : "warning",
        title: gt`Not everything was copied`,
        description: lines.join("\n"),
      });
    },
  );
}
