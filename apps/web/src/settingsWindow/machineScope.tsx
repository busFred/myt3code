import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react";
import { type ReactNode, useState } from "react";

import { SettingsScopeProvider } from "~/components/settings/SettingsScopeContext";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";

import { SelectControl } from "./ui/controls";

const keepScope = () => undefined;

/**
 * Content about one machine at a time, with a pick between the connected ones. `children` gets
 * the picker to place; panels inside it read and save on that machine.
 */
export function OneMachine({ children }: { readonly children: (picker: ReactNode) => ReactNode }) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const primaryId = usePrimaryEnvironmentId();
  const [picked, setPicked] = useState<EnvironmentId | null>(null);
  const machines = environments.filter(({ serverConfig }) => serverConfig !== null);
  const machine =
    machines.find(({ environmentId }) => environmentId === picked) ??
    machines.find(({ environmentId }) => environmentId === primaryId) ??
    machines[0];
  const picker =
    machines.length > 1 && machine ? (
      <SelectControl
        label={gt`Machine`}
        value={machine.environmentId as string}
        options={machines.map(({ environmentId, label }) => ({ value: environmentId, label }))}
        onChange={(id) =>
          setPicked(
            machines.find(({ environmentId }) => environmentId === id)?.environmentId ?? null,
          )
        }
      />
    ) : null;
  return (
    <SettingsScopeProvider
      key={machine?.environmentId}
      search={machine ? { machine: machine.environmentId } : {}}
      onChange={keepScope}
    >
      {children(picker)}
    </SettingsScopeProvider>
  );
}
