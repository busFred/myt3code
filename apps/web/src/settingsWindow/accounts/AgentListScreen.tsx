import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { resolveOfficialAcpRegistryIconUrl } from "~/components/settings/AcpRegistryIcon";
import {
  AcpRegistrySearchStep,
  useAcpRegistrySearch,
} from "~/components/settings/AcpRegistrySearchStep";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";

import { useSettingsWindowLocation } from "../location";
import { Row } from "../ui/Row";
import { SubScreen } from "../ui/SubScreen";
import { screenItem } from "./accountRef";
import { listedAgentConfig } from "./AddAccountScreen";
import { useNewAccount } from "./useNewAccount";

const LISTED_AGENT = ProviderDriverKind.make("acpRegistry");

export function AgentListScreen({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const { openScreen } = useSettingsWindowLocation();
  const registry = useAcpRegistrySearch(environmentId, true);
  const { settings, canAdd, saving, add } = useNewAccount(environmentId);
  // For an agent this T3 Code cannot find in the list yet.
  const [agentId, setAgentId] = useState<string | null>(null);
  return (
    <SubScreen title={gt`Public agent list`} parentTitle={gt`Add an account or agent`}>
      {agentId === null ? (
        <div className="mt-3">
          <AcpRegistrySearchStep
            environmentId={environmentId}
            registry={registry}
            providerInstances={settings.providerInstances}
            onManualConfiguration={() => setAgentId("")}
            onLocalConfiguration={() => openScreen("own-command", screenItem(environmentId))}
            onPrepared={(agent) =>
              void add(LISTED_AGENT, {
                displayName: agent.name,
                config: listedAgentConfig(
                  agent.id,
                  resolveOfficialAcpRegistryIconUrl(agent.icon) ?? undefined,
                ),
              })
            }
          />
        </div>
      ) : (
        <form
          className="mt-3"
          onSubmit={(event) => {
            event.preventDefault();
            const id = agentId.trim();
            if (id !== "")
              void add(LISTED_AGENT, { displayName: id, config: listedAgentConfig(id) });
          }}
        >
          <Row
            name={gt`Name in the list`}
            help={gt`Its short id, for example devin.`}
            control={
              <Input
                size="sm"
                autoFocus
                spellCheck={false}
                aria-label={gt`Name in the list`}
                value={agentId}
                onChange={(event) => setAgentId(event.currentTarget.value)}
              />
            }
          />
          <div className="mt-3 flex gap-2">
            <Button type="submit" size="sm" disabled={!canAdd || saving || agentId.trim() === ""}>
              <T>Add</T>
            </Button>
            <Button size="sm" variant="outline" onClick={() => setAgentId(null)}>
              <T>Cancel</T>
            </Button>
          </div>
        </form>
      )}
    </SubScreen>
  );
}
