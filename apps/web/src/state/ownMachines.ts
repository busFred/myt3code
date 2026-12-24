import {
  type AuthSessionState,
  AuthStandardClientScopes,
  canonicalizeJson,
  type EnvironmentId,
  type EverywhereSettings,
  parseMachineEntryKey,
} from "@t3tools/contracts";
import { isRemovedMachine, withoutOwnWord } from "@t3tools/shared/everywhereMachines";
import { mergeEverywhere } from "@t3tools/shared/everywhereSettings";
import * as Option from "effect/Option";
import { type AsyncResult, Atom } from "effect/reactivity";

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

const FIRST_LOOK_MS = 10_000;
let firstLookEnds: number | undefined;

/**
 * True once the confirmed machines that were on their way when the app started have answered, or
 * had their time. A device that was off learns of a removal from any of them, and must not send
 * to the removed one just because that one connected first.
 */
const lookedAroundAtom = Atom.make((get): boolean => {
  if (Option.getOrElse(get.self<boolean>(), () => false)) return true;
  if (!get(everywhereLoadedAtom)) return false;
  const mine = get(mineStore.atom) ?? [];
  const machines = get(environmentPresentations.presentationsAtom);
  firstLookEnds ??= Date.now() + FIRST_LOOK_MS;
  const left = firstLookEnds - Date.now();
  const onTheWay = mine.some((environmentId) => {
    const machine = machines.get(environmentId);
    // Switched off in this app: it will not connect.
    if (machine?.entry.enabled === false) return false;
    const phase = machine?.connection.phase;
    return (
      // Saved machines show up one after the other, so one not there yet may still come.
      phase === undefined ||
      phase === "available" ||
      phase === "connecting" ||
      (phase === "connected" && machine?.serverConfig === null)
    );
  });
  if (!onTheWay || left <= 0) return true;
  const timer = setTimeout(() => get.setSelf(true), left);
  get.addFinalizer(() => clearTimeout(timer));
  return false;
}).pipe(Atom.keepAlive, Atom.withLabel("machines:looked-around"));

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
