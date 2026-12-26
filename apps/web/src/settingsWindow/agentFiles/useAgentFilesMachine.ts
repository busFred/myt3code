import { useAtom, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { agentFilesEnvironment } from "~/state/agentFiles";
import { useEnvironments, usePrimaryEnvironment } from "~/state/environments";

// Both pages show the same machine, and a sub-screen the one its page showed.
const machineAtom = Atom.make<EnvironmentId | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("agent-files-machine"),
);

export type AgentFilesMachineStatus = "ready" | "connecting" | "away" | "outdated";

/** The machine whose files the Skills and Instructions pages show; this one at first. */
export function useAgentFilesMachine() {
  const { environments } = useEnvironments();
  const primary = usePrimaryEnvironment();
  const [chosen, choose] = useAtom(machineAtom);
  const machine =
    environments.find(({ environmentId }) => environmentId === chosen) ??
    environments.find(({ environmentId }) => environmentId === primary?.environmentId) ??
    environments[0];
  const status: AgentFilesMachineStatus =
    machine?.connection.phase !== "connected"
      ? machine?.connection.phase === "connecting"
        ? "connecting"
        : "away"
      : machine.serverConfig === null
        ? "connecting"
        : machine.serverConfig.environment.capabilities.agentFiles === true
          ? "ready"
          : "outdated";
  return { machines: environments, machine, status, choose };
}

export function useCanWriteAgentFiles(environmentId: EnvironmentId) {
  return useAtomValue(agentFilesEnvironment.write.permissionAtom(environmentId));
}
