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

/** Whether the user's word leaves a machine in: it is on the list they confirmed, if they did. */
export const inConfirmedList = (
  environmentId: EnvironmentId,
  mine: ReadonlyArray<EnvironmentId> | null,
): boolean => mine === null || mine.includes(environmentId);

/** The computer this desktop app runs on keeps the app's settings, whatever it is linked with. */
const isThisComputer = (environmentId: EnvironmentId, get: Get): boolean =>
  window.desktopBridge !== undefined && get(localEnvironmentIdAtom) === environmentId;

/** True once the user confirmed a list without this machine, or removed it, connected or not. */
export const isLeftOut = (environmentId: EnvironmentId, get: Get = read): boolean =>
  !isThisComputer(environmentId, get) &&
  (!inConfirmedList(environmentId, get(mineStore.atom)) || get(removingAtom).has(environmentId));

/** `isOwnMachine` without what other devices say about removals, which is read by this rule. */
export const isListedMachine = (environmentId: EnvironmentId, get: Get = read): boolean =>
  (isThisComputer(environmentId, get) ||
    (inConfirmedList(environmentId, get(mineStore.atom)) &&
      !get(removalStore.atom).some((removal) => removal.environmentId === environmentId))) &&
  isOwnerSession(get(environmentSession.sessionStateAtom(environmentId)));

/**
 * Whether a machine is the user's own, not one someone lets them use. Settings are read from and
 * sent to own machines only. Pass an atom's `get` to follow changes.
 */
export const isOwnMachine = (environmentId: EnvironmentId, get: Get = read): boolean =>
  !isLeftOut(environmentId, get) &&
  isOwnerSession(get(environmentSession.sessionStateAtom(environmentId)));
