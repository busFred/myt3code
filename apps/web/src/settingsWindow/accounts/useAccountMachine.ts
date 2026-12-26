import { useAtom } from "@effect/atom-react";
import { supportsSharedSettingsSync } from "@t3tools/client-runtime/state/shared-settings";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";

// Kept outside the page, which unmounts while one of its screens is open.
const pickedMachineAtom = Atom.make<EnvironmentId | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("settings-window-accounts-machine"),
);

/** The machine whose accounts the page lists, and the ones to choose from. */
export function useAccountMachine() {
  const [picked, pick] = useAtom(pickedMachineAtom);
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const machines = environments.filter(supportsSharedSettingsSync);
  const machine =
    machines.find(({ environmentId }) => environmentId === picked) ??
    machines.find(({ environmentId }) => environmentId === primaryEnvironmentId) ??
    machines[0] ??
    null;
  return { machines, machine, pick };
}
