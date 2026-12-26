import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { linkState, type MachineSource } from "./machineList";

/** Waits after each try that did not work; the last one repeats. */
const RETRY_AFTER_MILLIS = [5, 30, 120, 720].map((minutes) => minutes * 60_000);

export interface SignInTries {
  readonly count: number;
  readonly lastAt: number;
}

/**
 * The machine to ask for a new sign-in on `environmentId`, or null to leave it. Only a sign-in
 * that ran out is made again: one that was signed out was ended by someone, and stays ended.
 */
export function signInAgainThrough(input: {
  readonly environmentId: EnvironmentId;
  readonly expired: boolean;
  /** The machines the user confirmed as theirs. */
  readonly mine: ReadonlySet<EnvironmentId>;
  readonly removing: ReadonlySet<EnvironmentId>;
  readonly sources: ReadonlyArray<MachineSource>;
  readonly tries: SignInTries | undefined;
  readonly nowMillis: number;
}): EnvironmentId | null {
  const { environmentId, mine, removing, tries } = input;
  if (!input.expired || !mine.has(environmentId) || removing.has(environmentId)) return null;
  if (tries !== undefined && tries.count > 0) {
    const wait = RETRY_AFTER_MILLIS[Math.min(tries.count, RETRY_AFTER_MILLIS.length) - 1]!;
    if (input.nowMillis - tries.lastAt < wait) return null;
  }
  return (
    input.sources.find(
      (source) =>
        source.online &&
        mine.has(source.environmentId) &&
        !removing.has(source.environmentId) &&
        source.environmentId !== environmentId &&
        linkState(source, environmentId) === "full",
    )?.environmentId ?? null
  );
}
