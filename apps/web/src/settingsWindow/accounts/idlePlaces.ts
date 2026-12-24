import type { EnvironmentId, IdleCompactionMode } from "@t3tools/contracts";

import type { SettingPlaces } from "../everywhere/scopes";

export interface IdleMachine {
  readonly id: EnvironmentId;
  readonly label: string;
  readonly mode: IdleCompactionMode;
}

/**
 * Where an account's "Shorten when idle" is the same and where it differs. Each machine saves only
 * its own, so everywhere is what most of them have, and this computer's when none leads.
 */
export function idlePlaces(
  machines: ReadonlyArray<IdleMachine>,
  hereId: EnvironmentId | null,
): SettingPlaces {
  const having = (mode: IdleCompactionMode) => machines.filter((machine) => machine.mode === mode);
  const everywhere = machines.toSorted(
    (left, right) =>
      having(right.mode).length - having(left.mode).length ||
      Number(right.id === hereId) - Number(left.id === hereId),
  )[0]?.mode;
  return {
    everywhere,
    projects: [],
    machines: machines.map(({ id, label, mode }) => ({
      id,
      label,
      settings: null,
      keepsEverywhere: false,
      here: id === hereId,
      value: mode === everywhere ? undefined : mode,
    })),
    differentFor: machines.filter(({ mode }) => mode !== everywhere).map(({ label }) => label),
  };
}
