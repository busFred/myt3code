import { ProviderInstanceIcon } from "~/components/chat/ProviderInstanceIcon";
import { providerClients } from "~/components/settings/providerDriverMeta";

import type { AccountRow } from "./accountRows";
import { accountConfig } from "./useAccountOnMachines";

export function accountName({ instance, driver }: Pick<AccountRow, "instance" | "driver">): string {
  return instance.displayName?.trim() || providerClients.get(driver)?.label || driver;
}

export function AccountIcon({
  account: { driver, instance, ...account },
}: {
  readonly account: AccountRow;
}) {
  const { source, agentId, registryIconUrl } = accountConfig(instance);
  const fromList = source !== "local";
  return (
    <ProviderInstanceIcon
      driverKind={driver}
      displayName={accountName({ ...account, driver, instance })}
      size="compact"
      iconClassName="size-4"
      acpRegistryAgentId={fromList && typeof agentId === "string" ? agentId : undefined}
      acpRegistryIconUrl={
        fromList && typeof registryIconUrl === "string" ? registryIconUrl : undefined
      }
    />
  );
}
