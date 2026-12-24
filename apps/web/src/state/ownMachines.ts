import {
  type AuthSessionState,
  AuthStandardClientScopes,
  type EnvironmentId,
} from "@t3tools/contracts";
import type { AsyncResult, Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { mineStore, removalStore } from "../settingsWindow/machines/machinesStore";
import { removingAtom } from "../settingsWindow/machines/removing";
import { localEnvironmentIdAtom } from "./primaryEnvironment";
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

/** True for a machine that is not the user's, or that is being removed, connected or not. */
export const isLeftOut = (environmentId: EnvironmentId, get: Get = read): boolean =>
  !isOnList(environmentId, get) ||
  (!isThisComputer(environmentId, get) && get(removingAtom).has(environmentId));

/** `isOwnMachine` without what other devices say about removals, which is read by this rule. */
export const isListedMachine = (environmentId: EnvironmentId, get: Get = read): boolean =>
  isOnList(environmentId, get) &&
  (isThisComputer(environmentId, get) ||
    !get(removalStore.atom).some((removal) => removal.environmentId === environmentId)) &&
  isOwnerSession(get(environmentSession.sessionStateAtom(environmentId)));

/**
 * Whether a machine is the user's own, not one someone lets them use. Settings are read from and
 * sent to own machines only. Pass an atom's `get` to follow changes.
 */
export const isOwnMachine = (environmentId: EnvironmentId, get: Get = read): boolean =>
  !isLeftOut(environmentId, get) &&
  isOwnerSession(get(environmentSession.sessionStateAtom(environmentId)));
