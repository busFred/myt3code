import type {
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderInstanceMutation,
} from "@t3tools/contracts/providerInstance";
import type { ServerConfig } from "@t3tools/contracts/server";

type MachineConfig = Pick<ServerConfig, "environment" | "settings">;

const takesOnlyTheName = ({ environment }: MachineConfig) =>
  environment.capabilities.providerInstanceRename === true;

/**
 * What names an account on its machine. Null for an older server: it replaces everything it has of
 * the account, also what someone changed meanwhile, and brings back an account that was removed.
 */
export const renameMutation = (
  config: MachineConfig,
  instanceId: ProviderInstanceId,
  driver: ProviderDriverKind | undefined,
  name: string,
): ProviderInstanceMutation | null =>
  takesOnlyTheName(config)
    ? {
        operation: "rename",
        instanceId,
        ...(driver === undefined ? {} : { driver }),
        displayName: name === "" ? null : name,
      }
    : null;

/** Whether the account has a name on this machine that can't be changed from here. */
export const keepsItsName = (config: MachineConfig, instanceId: ProviderInstanceId): boolean =>
  !takesOnlyTheName(config) &&
  config.settings.providerInstances[instanceId]?.displayName !== undefined;
