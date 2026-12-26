import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isManagedDriverAllowed } from "@t3tools/contracts/managedPolicy";
import {
  ProviderDriverKind,
  type ProviderInstanceConfig,
} from "@t3tools/contracts/providerInstance";
import { T, useGT } from "gt-react";

import { providerClients } from "~/components/settings/providerDriverMeta";
import { useManagedPolicy } from "~/state/managedPolicy";

import { useSettingsWindowLocation } from "../location";
import { ButtonControl } from "../ui/controls";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";
import { screenItem } from "./accountRef";
import { useAccountsOnMachine } from "./useAccount";
import { useNewAccount } from "./useNewAccount";

const PUBLIC_LIST = ProviderDriverKind.make("acpRegistry");

export function AddAccountScreen({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const { openScreen } = useSettingsWindowLocation();
  const { accounts } = useAccountsOnMachine(environmentId);
  const { canAdd, machineLabel } = useNewAccount(environmentId);
  const policy = useManagedPolicy(environmentId);
  const used = new Set(accounts.filter(({ enabled }) => enabled).map(({ driver }) => driver));
  const agents = providerClients.definitions.filter(
    ({ driverKind }) => driverKind !== PUBLIC_LIST && isManagedDriverAllowed(policy, driverKind),
  );
  const rows = (listed: typeof agents, help?: string) =>
    listed.map(({ driverKind, label, badgeLabel }) => (
      <Row
        key={driverKind}
        name={label}
        help={help ?? badgeLabel}
        control={
          <ButtonControl
            aria-label={gt`Add ${{ agent: label }}`}
            disabled={!canAdd}
            onClick={() => openScreen("new-account", screenItem(environmentId, driverKind))}
          >
            <T>Add</T>
          </ButtonControl>
        }
      />
    ));
  const inUse = agents.filter(({ driverKind }) => used.has(driverKind));
  const others = agents.filter(({ driverKind }) => !used.has(driverKind));
  return (
    <SubScreen
      title={gt`Add an account or agent`}
      help={
        canAdd
          ? gt`On ${{ machine: machineLabel }}`
          : gt`This connection can't add accounts on ${{ machine: machineLabel }}.`
      }
    >
      {inUse.length > 0 ? (
        <Section title={gt`Another account of an agent you use`}>
          {rows(inUse, gt`With its own sign-in, limits and models.`)}
        </Section>
      ) : null}
      {others.length > 0 ? <Section title={gt`Other agents`}>{rows(others)}</Section> : null}
      {isManagedDriverAllowed(policy, PUBLIC_LIST) ? (
        <Section title={gt`Something else`}>
          <Row
            name={gt`From the public agent list`}
            help={gt`Many more agents that work with T3 Code.`}
            control={
              <ButtonControl
                aria-label={gt`Search the public agent list`}
                disabled={!canAdd}
                onClick={() => openScreen("agent-list", screenItem(environmentId))}
              >
                <T>Search</T>
              </ButtonControl>
            }
          />
          <Row
            name={gt`My own command`}
            help={gt`Starts a program on this machine.`}
            control={
              <ButtonControl
                aria-label={gt`Set up my own command`}
                disabled={!canAdd}
                onClick={() => openScreen("own-command", screenItem(environmentId))}
              >
                <T>Set up</T>
              </ButtonControl>
            }
          />
        </Section>
      ) : null}
    </SubScreen>
  );
}

/** The config that starts `agentId` from the public agent list. */
export const listedAgentConfig = (
  agentId: string,
  iconUrl?: string | undefined,
): NonNullable<ProviderInstanceConfig["config"]> => ({
  agentId,
  distribution: "auto",
  ...(iconUrl ? { registryIconUrl: iconUrl } : {}),
});
