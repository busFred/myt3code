import {
  defaultInstanceIdForDriver,
  type ProviderDriverKind,
  type ProviderInstanceConfig,
  type ProviderInstanceId,
} from "@t3tools/contracts/providerInstance";
import { resolveProviderInstanceEnabled, type ServerSettings } from "@t3tools/contracts/settings";
import type { ServerProvider } from "@t3tools/contracts/server";

export interface AccountRow {
  readonly instanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly instance: ProviderInstanceConfig;
  readonly enabled: boolean;
  /** The agent's first account, which can be reset or turned off but not removed. */
  readonly isDefault: boolean;
}

interface AgentKind {
  readonly driverKind: ProviderDriverKind;
  readonly hasDefaultInstance?: boolean;
}

/** Agents that are listed on every machine, also before anything about them was saved. */
const ALWAYS_LISTED = new Set(["codex", "claudeAgent"]);

/** The accounts of one machine, each agent's first account before its others. */
export function accountsOnMachine(
  agents: ReadonlyArray<AgentKind>,
  settings: Pick<ServerSettings, "providerInstances">,
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "driver">>,
): ReadonlyArray<AccountRow> {
  const saved = Object.entries(settings.providerInstances) as Array<
    [ProviderInstanceId, ProviderInstanceConfig]
  >;
  const row = (
    instanceId: ProviderInstanceId,
    instance: ProviderInstanceConfig,
    isDefault: boolean,
  ): AccountRow => ({
    instanceId,
    driver: instance.driver,
    instance,
    enabled: resolveProviderInstanceEnabled(instance),
    isDefault,
  });
  const known = new Set(agents.map((agent) => agent.driverKind));
  return [
    ...agents.flatMap(({ driverKind: driver, hasDefaultInstance = true }) => {
      const defaultId = defaultInstanceIdForDriver(driver);
      // An account of another agent can own this id; it is listed under its own agent.
      const savedDefault = settings.providerInstances[defaultId];
      const reported = providers.some(
        (provider) => provider.instanceId === defaultId && provider.driver === driver,
      );
      const listsDefault =
        savedDefault !== undefined
          ? savedDefault.driver === driver
          : hasDefaultInstance &&
            (driver !== "cursor" || reported) &&
            (ALWAYS_LISTED.has(driver) || resolveProviderInstanceEnabled({ driver }));
      return [
        ...(listsDefault ? [row(defaultId, savedDefault ?? { driver }, true)] : []),
        ...saved
          .filter(([id, instance]) => id !== defaultId && instance.driver === driver)
          .map(([id, instance]) => row(id, instance, false)),
      ];
    }),
    // A driver this build does not know keeps its accounts, so they stay visible and removable.
    ...saved
      .filter(([, instance]) => !known.has(instance.driver))
      .map(([id, instance]) => row(id, instance, false)),
  ];
}
