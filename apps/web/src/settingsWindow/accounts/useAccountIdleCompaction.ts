import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { resolveIdleCompaction } from "@t3tools/contracts/settings";
import { accountSettingKey, readAccountSetting } from "@t3tools/shared/everywhereAccounts";
import type { EverywhereScope } from "@t3tools/shared/everywhereSettings";
import type * as Schema from "effect/Schema";

import type { SettingPlaces } from "../everywhere/scopes";
import { type EverywhereSetting, useEverywhereSetting } from "../everywhere/useSettingPlaces";
import type { OpenAccount } from "./useAccount";
import { useAccountOnMachines } from "./useAccountOnMachines";

/** An account's "Shorten when idle": everywhere, and the machines that differ. */
export function useAccountIdleCompaction({
  account: { instanceId, driver },
  environmentId,
  settings,
}: OpenAccount): EverywhereSetting {
  const name = "accountIdleCompaction";
  const { places: all, set, standard } = useEverywhereSetting(accountSettingKey(name, instanceId));
  const { editConfig } = useAccountOnMachines(instanceId, driver);
  const write = (ids: ReadonlyArray<string>, mode: Schema.Json | undefined) =>
    void editConfig(ids as ReadonlyArray<EnvironmentId>, "idleCompaction", () => mode);

  // Someone else's machine has no part in what this user sets everywhere.
  if (!all.machines.some(({ id }) => id === environmentId)) {
    return {
      places: {
        everywhere: resolveIdleCompaction(settings, instanceId),
        machines: [],
        projects: [],
        differentFor: [],
      },
      set: (_scope, mode) => write([environmentId], mode),
      standard,
    };
  }

  // One that is off may have the account; one that is on and lacks it has nothing to choose.
  const machines = all.machines.filter(
    (machine) =>
      machine.settings === null ||
      readAccountSetting(machine.settings, { name, accountId: instanceId }) !== undefined,
  );
  const places: SettingPlaces = {
    ...all,
    machines,
    differentFor: machines.filter(({ value }) => value !== undefined).map(({ label }) => label),
  };
  return {
    places,
    standard,
    set: (scope: EverywhereScope, mode: Schema.Json | undefined) => {
      set(scope, mode);
      // An older version is written to directly.
      const older = machines.filter((machine) => !machine.keepsEverywhere);
      const reached = older.filter(({ id, value }) =>
        scope.kind === "machine" ? id === scope.id : value === undefined,
      );
      if (reached.length > 0)
        write(
          reached.map(({ id }) => id),
          mode ?? places.everywhere,
        );
    },
  };
}
