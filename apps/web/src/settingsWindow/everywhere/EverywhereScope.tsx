import { useAtomValue } from "@effect/atom-react";
import type { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts";
import type { ClientSettings } from "@t3tools/contracts/settings";
import {
  changedServerSettings,
  valueOnMachine,
  withServerSettings,
} from "@t3tools/shared/everywhereSettings";
import {
  CLIENT_SETTING_TRAVEL,
  SERVER_SETTING_TRAVEL,
  settingsThatTravel,
  type Travel,
} from "@t3tools/shared/everywhereSettingLists";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import type * as Schema from "effect/Schema";
import type { ReactNode } from "react";

import type { ScopedSettingsPatch } from "~/components/settings/scopedSettings";
import {
  type EverywhereAccess,
  SettingsScopeOverride,
  useSettingsScope,
} from "~/components/settings/SettingsScopeContext";

import { everywhereEntriesAtom, everywhereMachinesAtom, setEverywhere } from "./everywhereStore";
import { commonValue } from "./scopes";

const serverTravel: Readonly<Record<string, Travel | undefined>> = SERVER_SETTING_TRAVEL;
const clientTravel: Readonly<Record<string, Travel | undefined>> = CLIENT_SETTING_TRAVEL;
const TRAVELLING_CLIENT_KEYS = settingsThatTravel(CLIENT_SETTING_TRAVEL);

/**
 * What is left of a patch once the settings that travel are saved for everywhere. A saved group
 * goes too when only its travelling parts changed: sent along, it would undo a machine's own value.
 */
function restOf(patch: ScopedSettingsPatch, saved: ReadonlySet<string>): ScopedSettingsPatch {
  return Object.fromEntries(
    Object.entries(patch).filter(([key]) => {
      if (serverTravel[key] !== undefined) {
        if (key === "backgroundActivity") return !saved.has("backgroundActivityProfile");
        if (key === "storageCleanup") return ![...saved].some((name) => name.startsWith(`${key}.`));
        return serverTravel[key] === "here";
      }
      return clientTravel[key] === undefined || clientTravel[key] === "here";
    }),
  );
}

/**
 * Makes every row below it, also those of reused panels, show and save the values that apply
 * everywhere. A scope for one machine inside it saves on that machine only.
 */
export function EverywhereScope({ children }: { readonly children: ReactNode }) {
  const scope = useSettingsScope();
  const entries = useAtomValue(everywhereEntriesAtom);
  const machines = useAtomValue(everywhereMachinesAtom);
  const hereId = machines.find(({ here }) => here)?.id ?? null;
  const only = machines.length === 1 ? machines[0] : undefined;
  const valueOf = (setting: string): Schema.Json | undefined =>
    // With one machine, what it holds is what applies everywhere.
    only !== undefined
      ? valueOnMachine(entries, setting, only.id)
      : (entries[setting]?.value ?? undefined);
  const shown = (settings: ServerSettings) =>
    withServerSettings(settings, (setting) => {
      const value = valueOf(setting);
      return value === undefined && only === undefined
        ? commonValue(setting, machines, hereId)
        : value;
    });
  // A machine someone else lets the user work on keeps its settings.
  const own = new Set<string>(machines.map(({ id }) => id));
  const isOwn = ({ environmentId }: { readonly environmentId: string }) => own.has(environmentId);
  const targets = scope.targets
    .filter(isOwn)
    .map((target) => ({ ...target, settings: shown(target.settings) }));
  const target =
    targets.find(({ environmentId }) => environmentId === scope.target?.environmentId) ??
    targets[0] ??
    null;

  const clientValues: Record<string, unknown> = {};
  for (const key of TRAVELLING_CLIENT_KEYS) {
    const value = valueOf(`client.${key}`);
    if (value !== undefined) clientValues[key] = value;
  }
  const save: EverywhereAccess["save"] = (patch) => {
    const saved = new Set<string>();
    if (target !== null) {
      const serverPatch = Object.fromEntries(
        Object.entries(patch).filter(([key]) => serverTravel[key] !== undefined),
      ) as ServerSettingsPatch;
      const after = applyServerSettingsPatch(target.settings, serverPatch);
      for (const { setting, value } of changedServerSettings(target.settings, after)) {
        saved.add(setting);
        setEverywhere(setting, value);
      }
    }
    for (const [key, value] of Object.entries(patch)) {
      if (serverTravel[key] !== undefined || (clientTravel[key] ?? "here") === "here") continue;
      setEverywhere(`client.${key}`, value as Schema.Json);
    }
    return restOf(patch, saved);
  };
  return (
    <SettingsScopeOverride
      value={{
        ...scope,
        environments: scope.environments.filter(isOwn),
        connectedEnvironments: scope.connectedEnvironments.filter(isOwn),
        targets,
        target,
        everywhere: { clientValues: clientValues as Partial<ClientSettings>, save },
      }}
    >
      {children}
    </SettingsScopeOverride>
  );
}
