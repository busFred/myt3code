import { AuthSettingsWriteScope, EnvironmentAuthorizationError } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  requiredScopesForServerSettingsPatch,
  DEFAULT_SERVER_SETTINGS,
  type ProjectScopedServerSettingKey,
  type ServerSettings,
  type UnifiedSettings,
} from "@t3tools/contracts/settings";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useMessages, msg } from "gt-react";
import { useEnvironmentsWithScope, readEnvironmentScope } from "../../state/session";
import { persistClientSettingsPatch, useMergedSettings } from "../../hooks/useSettings";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readEnvironment } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { addWorkSaver } from "../../workSavers";
import { toastManager } from "../ui/toast";
import { useOptionalSettingsScope, useSettingsScope } from "./SettingsScopeContext";
import {
  createScopedSettingsWriter,
  narrowSettingsScope,
  pendingScopedWritesAtom,
  planProjectOverridesClear,
  planScopedSettingsClear,
  planScopedSettingsPatch,
  scopedSettingsAreMixed,
  scopedSettingsSource,
  settlePendingScopedWrites,
  type ProjectOverrideEntry,
  type ScopedSettingsPatch,
  type ScopedSettingsTarget,
  type SettingField,
  planScopedSettingsCopy,
} from "./scopedSettings";
import { targetsLackingModel } from "./useScopedModelAvailability";

const readSettings = (environmentId: EnvironmentId) =>
  readEnvironment(environmentId)?.serverConfig?.settings ?? null;
const writeScopedSettings = createScopedSettingsWriter(readSettings);

/** The saves no server has answered yet; each ends with whether every machine took it. */
const unanswered = new Set<Promise<boolean>>();
addWorkSaver(async () => (await Promise.all(unanswered)).every(Boolean));

export function useScopedSettings<T = UnifiedSettings>(
  selector?: (settings: UnifiedSettings) => T,
): T {
  const { target, everywhere } = useSettingsScope();
  return useMergedSettings<T>(
    target?.settings ?? DEFAULT_SERVER_SETTINGS,
    everywhere === undefined
      ? selector
      : (settings) => {
          const shown = { ...settings, ...everywhere.clientValues };
          return selector ? selector(shown) : (shown as T);
        },
  );
}

export function useScopedSettingsMixed(keys: readonly (keyof ServerSettings)[]): boolean {
  const { targets } = useSettingsScope();
  return scopedSettingsAreMixed(targets, keys);
}

export function useScopedSettingSource(keys: readonly (keyof ServerSettings)[]) {
  const { targets } = useSettingsScope();
  return scopedSettingsSource(targets, keys);
}

function useRunScopedPlan() {
  const m = useMessages();
  const persistServer = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  return (
    environments: Parameters<typeof writeScopedSettings>[0],
    planner: Parameters<typeof writeScopedSettings>[1],
    onFailed?: () => void,
  ) => {
    const plan = planner(environments);
    if (plan.unavailableReason) {
      toastManager.add({
        type: "warning",
        title: m(msg("Setting not saved")),
        description: plan.unavailableReason,
      });
      onFailed?.();
      return;
    }
    const save = {};
    const settle = (environmentId: EnvironmentId, saved?: ServerSettings) =>
      appAtomRegistry.update(pendingScopedWritesAtom, (writes) =>
        settlePendingScopedWrites(
          writes,
          { save, environmentId },
          (id) => readSettings(id) ?? undefined,
          saved,
        ),
      );
    appAtomRegistry.update(pendingScopedWritesAtom, (writes) => [
      ...writes,
      ...plan.serverWrites.map((write) => ({ ...write, save, plan: planner })),
    ]);
    const saving = writeScopedSettings(
      environments,
      planner,
      async (request) => {
        appAtomRegistry.update(pendingScopedWritesAtom, (writes) =>
          writes.map((write) =>
            write.save === save && write.environmentId === request.environmentId
              ? { ...write, patch: request.input.patch, plan: undefined }
              : write,
          ),
        );
        const missing = requiredScopesForServerSettingsPatch(request.input.patch).find(
          (scope) => !readEnvironmentScope(request.environmentId, scope),
        );
        const result = missing
          ? AsyncResult.failure(
              Cause.fail(
                new EnvironmentAuthorizationError({
                  requiredScope: missing,
                  message: m(msg("This connection lacks permission to change these settings.")),
                }),
              ),
            )
          : await persistServer(request).catch((error: unknown) => {
              settle(request.environmentId);
              throw error;
            });
        settle(request.environmentId, result._tag === "Success" ? result.value : undefined);
        return result;
      },
      persistClientSettingsPatch,
    ).then(({ failedEnvironments, savedEnvironments, savedEnvironmentCount }) => {
      if (failedEnvironments.length === 0) return true;
      onFailed?.();
      toastManager.add({
        type: "error",
        title:
          savedEnvironmentCount > 0
            ? m(msg("Setting saved on some environments"))
            : m(msg("Setting not saved")),
        description: [
          ...failedEnvironments.map(({ label, message }) =>
            m(msg`Could not save on ${{ label }}: ${{ message }}`),
          ),
          ...(savedEnvironmentCount > 0
            ? [
                m(
                  msg`Saved on ${{ environments: savedEnvironments.map(({ label }) => label).join(", ") }}.`,
                ),
              ]
            : []),
        ].join("\n"),
      });
      return false;
    });
    const answered = saving.catch(() => false);
    unanswered.add(answered);
    void answered.then(() => unanswered.delete(answered));
  };
}

export function useUpdateScopedSettings() {
  const m = useMessages();
  const { scope, environments, deviceOnly, targets, target, everywhere } = useSettingsScope();
  const run = useRunScopedPlan();
  /**
   * `onFailed` runs when any target rejects or drops the patch, so a draft can fall back. `source`
   * is the target the values come from, when that is not the one shown.
   */
  return (
    requested: ScopedSettingsPatch,
    options?: { readonly onFailed?: () => void; readonly source?: ScopedSettingsTarget },
  ) => {
    const patch = everywhere === undefined ? requested : everywhere.save(requested);
    if (everywhere !== undefined && Object.keys(patch).length === 0) return;
    const source = options?.source ?? target;
    // A value for everywhere may name an account some machine lacks; it falls back there.
    const lacking =
      everywhere === undefined && source && targets.length > 1
        ? targetsLackingModel(targets, source, patch)
        : [];
    if (lacking.length > 0) {
      toastManager.add({
        type: "warning",
        title: m(
          msg`Model unavailable on ${{ environments: [...new Set(lacking.map(({ label }) => label))].join(", ") }}. Kept the existing selection there.`,
        ),
      });
      if (lacking.length === targets.length) {
        options?.onFailed?.();
        return;
      }
    }
    const receivingScope =
      lacking.length === 0
        ? scope
        : narrowSettingsScope(
            scope,
            targets.filter((candidate) => !lacking.includes(candidate)),
          );
    run(
      environments,
      (current) => planScopedSettingsPatch(receivingScope, current, patch, { deviceOnly }, m),
      options?.onFailed,
    );
  };
}

/** Returns the save that gives every target `source`'s value, or null when none would. */
export function useCopyScopedSettings() {
  const context = useOptionalSettingsScope();
  const run = useRunScopedPlan();
  return (
    keys: readonly (keyof ServerSettings)[],
    source: ServerSettings,
    field?: SettingField,
  ) => {
    if (context === null) return null;
    const { scope, environments, deviceOnly } = context;
    const patch = planScopedSettingsCopy(scope, environments, keys, source, field);
    if (patch === null) return null;
    return () =>
      run(environments, (current) =>
        planScopedSettingsPatch(scope, current, patch, { deviceOnly }),
      );
  };
}

export function useClearScopedSettings() {
  const m = useMessages();
  const context = useOptionalSettingsScope();
  const run = useRunScopedPlan();
  return (keys: readonly ProjectScopedServerSettingKey[], field?: SettingField) => {
    if (context === null) return;
    run(context.environments, (current) =>
      planScopedSettingsClear(context.scope, current, keys, field, m),
    );
  };
}

export function useClearProjectOverrides() {
  const m = useMessages();
  const context = useOptionalSettingsScope();
  const run = useRunScopedPlan();
  return (
    entries: readonly ProjectOverrideEntry[],
    keys: readonly ProjectScopedServerSettingKey[],
    field?: SettingField,
  ) => {
    if (context === null) return;
    run(context.environments, (current) =>
      planProjectOverridesClear(current, entries, keys, field, m),
    );
  };
}

export function useScopedSettingsWriteAllowed() {
  const { connectedEnvironments } = useSettingsScope();
  const writable = useEnvironmentsWithScope(connectedEnvironments, AuthSettingsWriteScope);
  return (
    connectedEnvironments.length > 0 &&
    connectedEnvironments.every((target) => writable.has(target.environmentId))
  );
}
