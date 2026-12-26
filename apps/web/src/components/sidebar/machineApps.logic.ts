import { machineAppState } from "@t3tools/client-runtime/state/machineAppUpdate";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import type { UpdateEverythingMachine } from "./updateEverything.logic";

/** A desktop app on another machine that its server brings to `version`, the server's own. */
export interface MachineAppUpdate {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly version: string;
}

export interface MachineAppByHand {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  /** Reads on after "its app". */
  readonly reason: string;
}

/** Each app ends on its server's version: the one the server moves to in this run, or runs now. */
export function planMachineApps(
  machines: ReadonlyArray<UpdateEverythingMachine>,
  servers: ReadonlyArray<{ readonly environmentId: EnvironmentId; readonly targetVersion: string }>,
): {
  readonly updates: ReadonlyArray<MachineAppUpdate>;
  readonly byHand: ReadonlyArray<MachineAppByHand>;
} {
  const updates: MachineAppUpdate[] = [];
  const byHand: MachineAppByHand[] = [];
  for (const machine of machines) {
    const { environmentId, label, serverConfig, desktopApp } = machine;
    // This app updates itself; the others need a server that is there and lets this user ask.
    if (
      machine.hostedByThisApp ||
      !machine.connected ||
      !machine.canMaintain ||
      machine.updateState.status === "running" ||
      serverConfig === null ||
      desktopApp === undefined ||
      desktopApp === null
    ) {
      continue;
    }
    const version =
      servers.find((server) => server.environmentId === environmentId)?.targetVersion ??
      serverConfig.environment.serverVersion;
    const state = machineAppState(desktopApp, version);
    if (state === "behind") updates.push({ environmentId, label, version });
    else if (state === "by-hand") {
      byHand.push({ environmentId, label, reason: desktopApp.byHand ?? "" });
    }
  }
  return { updates, byHand };
}
