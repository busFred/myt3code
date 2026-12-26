import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { SettingsScopeProvider } from "~/components/settings/SettingsScopeContext";
import { ToolsSettingsPanel } from "~/components/settings/ToolsSettingsPanel";
import { useSettingsProjectGroups } from "~/components/settings/useSettingsProjectGroups";
import { useEnvironments } from "~/state/environments";

import { Panel } from "../PanelRows";
import { SelectControl } from "../ui/controls";
import { SubScreen } from "../ui/SubScreen";

const keepScope = () => undefined;

/** The tools agents get in one project: its own, and those of the machine it is on. */
export function ToolsScreen({ projectKey }: { readonly projectKey: string }) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const group = useSettingsProjectGroups().find((entry) => entry.projectKey === projectKey);
  const [picked, setPicked] = useState<EnvironmentId | null>(null);
  const machines = environments.filter(
    ({ environmentId, connection }) =>
      connection.phase === "connected" &&
      group?.memberProjects.some((copy) => copy.environmentId === environmentId),
  );
  const machine = machines.find(({ environmentId }) => environmentId === picked) ?? machines[0];
  return (
    <SubScreen
      title={gt`Tools`}
      parentTitle={group?.displayName}
      help={
        machine === undefined ? (
          <T>No machine with this project is connected.</T>
        ) : (
          <T>To add one for this project only, ask an agent.</T>
        )
      }
      action={
        machines.length > 1 && machine ? (
          <SelectControl
            label={gt`Machine`}
            value={machine.environmentId}
            options={machines.map(({ environmentId, label }) => ({ value: environmentId, label }))}
            onChange={setPicked}
          />
        ) : null
      }
    >
      {machine === undefined ? null : (
        <SettingsScopeProvider
          key={machine.environmentId}
          search={{ project: projectKey, machine: machine.environmentId }}
          onChange={keepScope}
        >
          <Panel>
            <ToolsSettingsPanel />
          </Panel>
        </SettingsScopeProvider>
      )}
    </SubScreen>
  );
}
