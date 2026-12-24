import {
  type AuthSessionState,
  AuthStandardClientScopes,
  type EnvironmentId,
} from "@t3tools/contracts";
import type { AsyncResult, Atom } from "effect/reactivity";

import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentSession, sessionHasScope } from "./session";

export const isOwnerSession = (session: AsyncResult.AsyncResult<AuthSessionState, unknown>) =>
  AuthStandardClientScopes.every((scope) => sessionHasScope(session, scope));

/**
 * Whether a machine is the user's own, not one someone lets them use. Settings are read from and
 * sent to own machines only. Pass an atom's `get` to follow changes.
 */
export const isOwnMachine = (
  environmentId: EnvironmentId,
  get: <A>(atom: Atom.Atom<A>) => A = (atom) => appAtomRegistry.get(atom),
): boolean => isOwnerSession(get(environmentSession.sessionStateAtom(environmentId)));
