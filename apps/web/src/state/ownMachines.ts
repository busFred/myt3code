import { type AuthSessionState, AuthStandardClientScopes } from "@t3tools/contracts/auth";
import { canonicalizeJson } from "@t3tools/contracts/canonicalDigest";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type EverywhereSettings,
  parseMachineEntryKey,
} from "@t3tools/contracts/everywhereSettings";
import { isRemovedMachine, withoutOwnWord } from "@t3tools/shared/everywhereMachines";
import { mergeEverywhere } from "@t3tools/shared/everywhereSettings";
import * as Option from "effect/Option";
import type * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  everywhereEntriesAtom,
  everywhereLoadedAtom,
} from "../settingsWindow/everywhere/copyAtoms";
import { mineStore } from "../settingsWindow/machines/machinesStore";
import { removingAtom } from "../settingsWindow/machines/removing";
import { environmentPresentations } from "./presentation";
import { localEnvironmentIdAtom } from "./primaryEnvironment";
import { serverEnvironment } from "./server";
import { environmentSession, sessionHasScope } from "./session";

type Get = <A>(atom: Atom.Atom<A>) => A;
const read: Get = (atom) => appAtomRegistry.get(atom);

export const isOwnerSession = (session: AsyncResult.AsyncResult<AuthSessionState, unknown>) =>
  AuthStandardClientScopes.every((scope) => sessionHasScope(session, scope));

/**
 * The rule. Until the user confirmed "These are my machines" on this device, only the machine the
 * app belongs to is theirs. A server decides itself which rights it gives this app, so having
 * every right there never makes it one of theirs.
 */
export const countsAsMine = (input: {
  readonly environmentId: EnvironmentId;
  /** The app's own machine: the computer it runs on, or the server its page came from. */
  readonly local: EnvironmentId | null;
  readonly isDesktopApp: boolean;
  /** Null until a list was confirmed. */
  readonly mine: ReadonlyArray<EnvironmentId> | null;
}): boolean =>
  input.mine?.includes(input.environmentId) === true ||
  // A desktop app always belongs to its computer, whatever that is linked with.
  (input.environmentId === input.local && (input.mine === null || input.isDesktopApp));

const isOnList = (environmentId: EnvironmentId, get: Get) =>
  countsAsMine({
    environmentId,
    local: get(localEnvironmentIdAtom),
    isDesktopApp: window.desktopBridge !== undefined,
    mine: get(mineStore.atom),
  });
const isThisComputer = (environmentId: EnvironmentId, get: Get) =>
  window.desktopBridge !== undefined && get(localEnvironmentIdAtom) === environmentId;

const ofMachines = (entries: EverywhereSettings): EverywhereSettings =>
  Object.fromEntries(Object.entries(entries).filter(([key]) => parseMachineEntryKey(key) !== null));

/**
 * What is known about removed machines: this app's copy, and what the user's connected machines
 * publish right now, so that a removal counts before anything goes to the removed one.
 */
export const machineMarksAtom = Atom.make((get): EverywhereSettings => {
  const own = ofMachines(get(everywhereEntriesAtom));
  let marks = own;
  for (const [environmentId, machine] of get(environmentPresentations.presentationsAtom)) {
    if (
      machine.connection.phase !== "connected" ||
      !isOnList(environmentId, get) ||
      isRemovedMachine(own, environmentId) ||
      !isOwnerSession(get(environmentSession.sessionStateAtom(environmentId)))
    ) {
      continue;
    }
    const published = get(serverEnvironment.configValueAtom(environmentId))?.settings.everywhere;
    if (published === undefined) continue;
    marks = mergeEverywhere(
      marks,
      withoutOwnWord(ofMachines(published), environmentId),
      Date.now(),
    );
  }
  const before = Option.getOrNull(get.self<EverywhereSettings>());
  return before !== null && canonicalizeJson(before) === canonicalizeJson(marks) ? before : marks;
}).pipe(Atom.withLabel("machines:marks"));

const LOOK_MS = 10_000;

export interface Look {
  readonly isDone: boolean;
  /** When it ends at the latest. Unset while no other machine is connected. */
  readonly ends: number | null;
}
const NOT_LOOKED: Look = { isDone: false, ends: null };

/**
 * A device that was off or asleep learns of a removal from any of the user's other machines, and
 * must not send to the removed one just because that one connected first. So a look around ends
 * once all have answered, or had their time since the first connected, and it starts again
 * whenever none was connected in between.
 */
export function lookAround(
  before: Look,
  others: ReadonlyArray<"answered" | "connected" | "onTheWay" | "no">,
  nowMillis: number,
): Look {
  if (!others.some((state) => state === "answered" || state === "connected")) return NOT_LOOKED;
  if (before.isDone) return before;
  const ends = before.ends ?? nowMillis + LOOK_MS;
  const isWaiting = others.some((state) => state === "connected" || state === "onTheWay");
  return { isDone: !isWaiting || nowMillis >= ends, ends };
}

const lookAtom = Atom.make((get): Look => {
  if (!get(everywhereLoadedAtom)) return NOT_LOOKED;
  const local = get(localEnvironmentIdAtom);
  const machines = get(environmentPresentations.presentationsAtom);
  const others = (get(mineStore.atom) ?? [])
    .filter((environmentId) => environmentId !== local)
    .map((environmentId) => {
      const machine = machines.get(environmentId);
      // Saved machines show up one after the other, so one not there yet may still come.
      if (machine === undefined) return "onTheWay";
      const { phase } = machine.connection;
      if (!machine.entry.enabled || phase === "error" || phase === "unsupported") return "no";
      if (phase !== "connected") return "onTheWay";
      const session = get(environmentSession.sessionStateAtom(environmentId));
      return machine.serverConfig === null || session._tag === "Initial" ? "connected" : "answered";
    });
  const before = Option.getOrElse(get.self<Look>(), () => NOT_LOOKED);
  const look = lookAround(before, others, Date.now());
  if (!look.isDone && look.ends !== null) {
    const timer = setTimeout(() => get.setSelf({ ...look, isDone: true }), look.ends - Date.now());
    get.addFinalizer(() => clearTimeout(timer));
  }
  return look;
}).pipe(Atom.keepAlive, Atom.withLabel("machines:look"));

/** Whether this app has heard from the user's other machines since it last lost them all. */
export const lookedAroundAtom = Atom.make((get) => get(lookAtom).isDone).pipe(
  Atom.withLabel("machines:looked-around"),
);

/** Whether the user removed it on any of their devices and did not take it back. */
export const isRemoved = (environmentId: EnvironmentId, get: Get = read): boolean =>
  !isThisComputer(environmentId, get) &&
  (get(removingAtom).has(environmentId) || isRemovedMachine(get(machineMarksAtom), environmentId));

/** True for a machine that is not the user's, or that they removed, connected or not. */
export const isLeftOut = (environmentId: EnvironmentId, get: Get = read): boolean =>
  !isOnList(environmentId, get) || isRemoved(environmentId, get);

/**
 * Whether a machine is the user's own, not one someone lets them use. Settings are read from and
 * sent to own machines only. Pass an atom's `get` to follow changes.
 */
export const isOwnMachine = (environmentId: EnvironmentId, get: Get = read): boolean =>
  !isLeftOut(environmentId, get) &&
  isOwnerSession(get(environmentSession.sessionStateAtom(environmentId))) &&
  (get(localEnvironmentIdAtom) === environmentId || get(lookedAroundAtom));
