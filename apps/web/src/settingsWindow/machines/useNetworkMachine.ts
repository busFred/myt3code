import { useAtom } from "@effect/atom-react";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { useEnvironments, usePrimaryEnvironment } from "~/state/environments";
import { useEnvironmentsWithScope } from "~/state/session";

// Kept while its account screen is open.
const machineAtom = Atom.make<EnvironmentId | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("network-machine"),
);

/** The machine the Network page is about, of those this app may administer; this one at first. */
export function useNetworkMachine() {
  const { environments } = useEnvironments();
  const primary = usePrimaryEnvironment();
  const administered = useEnvironmentsWithScope(environments, AuthAccessWriteScope);
  const [chosen, choose] = useAtom(machineAtom);
  const machines = environments.filter(
    ({ environmentId, connection }) =>
      environmentId === primary?.environmentId ||
      (connection.phase === "connected" && administered.has(environmentId)),
  );
  const machine =
    machines.find(({ environmentId }) => environmentId === chosen) ??
    machines.find(({ environmentId }) => environmentId === primary?.environmentId) ??
    machines[0];
  return { machines, machine, isHere: machine?.environmentId === primary?.environmentId, choose };
}
