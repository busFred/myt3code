import * as Atom from "effect/reactivity/Atom";

import { appAtomRegistry } from "../rpc/atomRegistry";

export interface NewWorkspaceRequest {
  readonly id: number;
  /** Scoped thread keys the new workspace starts with. */
  readonly threads: ReadonlyArray<string>;
}

export const newWorkspaceRequestAtom = Atom.make<NewWorkspaceRequest | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-new-workspace-request"),
);

let nextRequestId = 0;

export function openNewWorkspaceDialog(threads: ReadonlyArray<string>): void {
  appAtomRegistry.set(newWorkspaceRequestAtom, { id: ++nextRequestId, threads });
}

export function closeNewWorkspaceDialog(request: NewWorkspaceRequest): void {
  if (appAtomRegistry.get(newWorkspaceRequestAtom) === request) {
    appAtomRegistry.set(newWorkspaceRequestAtom, null);
  }
}
