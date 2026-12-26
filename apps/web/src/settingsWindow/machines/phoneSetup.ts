import type { AuthClientSession } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type * as DateTime from "effect/DateTime";

import { isPhoneSession, type MachineSource } from "./machineList";

/** How far a phone's setup is with one machine. */
export type PhoneStep = "done" | "next" | "later" | "off";

const signIns = (source: MachineSource): ReadonlyArray<AuthClientSession> =>
  source.access?.clientSessions ?? [];

/** How long a code works, which every server uses when none is asked for. */
const CODE_LIFETIME_MILLIS = 5 * 60_000;

/**
 * The phone's sign-in that used the code ending at `codeExpiresAt`: the only one from a phone
 * made after the code was. Both times are the machine's own clock.
 */
export const phoneSignInSince = (
  source: MachineSource,
  codeExpiresAt: DateTime.Utc,
): AuthClientSession | null =>
  signIns(source).find(
    (session) =>
      isPhoneSession(session) &&
      !session.current &&
      session.issuedAt.epochMilliseconds >= codeExpiresAt.epochMilliseconds - CODE_LIFETIME_MILLIS,
  ) ?? null;

/**
 * Each machine and what is next, in the order given. Machines the phone's key is on already are
 * done, which is what lets a setup go on later where it stopped.
 */
export function phoneSteps(input: {
  readonly sources: ReadonlyArray<MachineSource>;
  /** The phone's device key, once its first sign-in told it; null for one that has none. */
  readonly key: string | null;
  /** Machines done or skipped on this screen. */
  readonly passed: ReadonlySet<EnvironmentId>;
}): ReadonlyArray<{ readonly source: MachineSource; readonly step: PhoneStep }> {
  let next = true;
  return input.sources.map((source) => {
    const has =
      input.key !== null &&
      signIns(source).some((session) => session.proofKeyThumbprint === input.key);
    if (has || input.passed.has(source.environmentId)) return { source, step: "done" };
    if (!source.online || source.access === null) return { source, step: "off" };
    const step = next ? "next" : "later";
    next = false;
    return { source, step };
  });
}
