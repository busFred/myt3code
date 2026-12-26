import { buildProviderInstanceOverridePatch } from "@t3tools/client-runtime/provider-instance-settings";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import { everywhereProjectKey } from "@t3tools/shared/everywhereSettings";
import type * as Schema from "effect/Schema";
import { useGT } from "gt-react";

import { toastManager } from "~/components/ui/toast";
import { modelPreferencesFailure } from "~/hooks/useSettings";
import { useProjects } from "~/state/entities";
import { useEnvironments } from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { readEnvironmentScope } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import type { SettingPlaces } from "../everywhere/scopes";
import type { OpenAccount } from "./useAccount";

type Copy = Pick<ReturnType<typeof useProjects>[number], "environmentId" | "id">;

const switchIn = (settings: ServerSettings, { id }: Copy, instanceId: ProviderInstanceId) =>
  settings.projectSettingsOverrides[id]?.providerInstances?.[instanceId]?.enabled;

/**
 * The projects an account is on or off for. Older versions and the phone app read the same place,
 * so each connected machine that has the project keeps it, not the entries that apply everywhere.
 */
export function useAccountInProjects({ account, environmentId }: OpenAccount): {
  readonly places: SettingPlaces;
  readonly set: (projectKey: string, enabled: Schema.Json | undefined) => void;
} {
  const gt = useGT();
  const { instanceId, enabled } = account;
  const { environments } = useEnvironments();
  const projects = useProjects();
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const machines = new Map(
    environments.flatMap(({ environmentId: id, label, connection, serverConfig }) =>
      connection.phase === "connected" &&
      serverConfig?.environment.capabilities.projectProviderInstanceOverrides === true
        ? [[id, { label, settings: serverConfig.settings }] as const]
        : [],
    ),
  );
  const byKey = new Map<string, { label: string; copies: Copy[] }>();
  for (const project of projects) {
    if (project.archivedAt != null || !machines.has(project.environmentId)) continue;
    const key = everywhereProjectKey({ ...project, projectId: project.id });
    const known = byKey.get(key) ?? { label: project.title, copies: [] };
    known.copies.push(project);
    byKey.set(key, known);
  }
  const listed = [...byKey]
    // This account's machine decides which projects count; copies elsewhere follow.
    .filter(([, { copies }]) => copies.some((copy) => copy.environmentId === environmentId))
    .map(([key, { label, copies }]) => {
      const values = copies.map((copy) =>
        switchIn(machines.get(copy.environmentId)!.settings, copy, instanceId),
      );
      const here = copies.findIndex((copy) => copy.environmentId === environmentId);
      return {
        key,
        label,
        value: values[here] ?? values.find((value) => value !== undefined),
        fromFile: false,
      };
    })
    .sort((left, right) => left.label.localeCompare(right.label));

  const set = async (projectKey: string, value: Schema.Json | undefined) => {
    const copies = byKey.get(projectKey)?.copies ?? [];
    const ids = new Map<EnvironmentId, Copy["id"][]>();
    for (const copy of copies) {
      ids.set(copy.environmentId, [...(ids.get(copy.environmentId) ?? []), copy.id]);
    }
    const failures = await Promise.all(
      [...ids].map(async ([id, projectIds]) => {
        const { label, settings } = machines.get(id)!;
        if (!readEnvironmentScope(id, AuthSettingsWriteScope)) {
          return gt`${{ label }}: this connection can't change settings there.`;
        }
        const projectSettingsOverrides = buildProviderInstanceOverridePatch(
          settings,
          projectIds,
          instanceId,
          typeof value === "boolean" ? value : undefined,
        );
        return modelPreferencesFailure(
          label,
          await updateSettings({
            environmentId: id,
            input: { patch: { projectSettingsOverrides } },
          }),
        );
      }),
    );
    const lines = failures.filter((line) => line !== null);
    if (lines.length === 0) return;
    toastManager.add({
      type: "error",
      title: gt`Not saved on every machine`,
      description: lines.join("\n"),
    });
  };

  return {
    places: {
      everywhere: enabled,
      machines: [],
      projects: listed,
      differentFor: listed.filter(({ value }) => value !== undefined).map(({ label }) => label),
    },
    set: (projectKey, value) => void set(projectKey, value),
  };
}
