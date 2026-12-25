import * as Option from "effect/Option";

import { isDesktopLocalConnectionTarget } from "./connection/desktopLocal";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { environmentPresentations } from "./state/presentation";
import { environmentShell } from "./state/shell";

export const isRunningThread = ({ status }: { readonly status: string }) =>
  status === "preparing" || status === "starting" || status === "running";

/**
 * Whether a server that ends with the desktop app works on a thread: one in WSL, or the app's own
 * when it uses no background service. One that cannot be asked counts as working.
 */
export function hostedServerMayWork(): boolean {
  return [...appAtomRegistry.get(environmentPresentations.presentationsAtom)].some(
    ([environmentId, { entry, connection, serverConfig }]) => {
      const isOwn =
        entry.target._tag === "PrimaryConnectionTarget" &&
        serverConfig?.environment.capabilities.serverSelfUpdate !== "boot-service";
      if (!isOwn && !isDesktopLocalConnectionTarget(entry.target)) return false;
      const shell = appAtomRegistry.get(environmentShell.stateValueAtom(environmentId));
      // Not the thread list, which leaves out threads the user hides.
      return (
        connection.phase !== "connected" ||
        Option.match(shell.snapshot, {
          onNone: () => true,
          onSome: ({ threads }) => threads.some(isRunningThread),
        })
      );
    },
  );
}
