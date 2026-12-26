import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { Dispatch, SetStateAction } from "react";
import { create } from "zustand";

import type { TerminalLaunchContext } from "../chat/useChatTerminalActions";

interface ThreadSurfaceStateStore {
  /** Tabs of files with unsaved edits. Keyed by checkout, as the files are, not by thread. */
  readonly unsavedFileIdsByCheckout: Readonly<Record<string, ReadonlySet<string>>>;
  /** Where the thread's last project script ran, which its terminals open in from then on. */
  readonly launchContextByThreadKey: Readonly<Record<string, TerminalLaunchContext>>;
}

const useThreadSurfaceStateStore = create<ThreadSurfaceStateStore>()(() => ({
  unsavedFileIdsByCheckout: {},
  launchContextByThreadKey: {},
}));

const NO_FILE_IDS: ReadonlySet<string> = new Set();

const checkoutKeyOf = (environmentId: EnvironmentId, workspaceRoot: string) =>
  `${environmentId}\u0000${workspaceRoot}`;

/** Clears the marker of a file whose edits were given up, which no open editor may be left to do. */
export function clearFileUnsaved(
  environmentId: EnvironmentId,
  workspaceRoot: string,
  relativePath: string,
): void {
  setFileUnsaved(checkoutKeyOf(environmentId, workspaceRoot), relativePath, false);
}

function setFileUnsaved(checkoutKey: string, relativePath: string, unsaved: boolean): void {
  useThreadSurfaceStateStore.setState((state) => {
    const { [checkoutKey]: current = NO_FILE_IDS, ...others } = state.unsavedFileIdsByCheckout;
    const surfaceId = `file:${relativePath}`;
    if (current.has(surfaceId) === unsaved) return state;
    const next = new Set(current);
    if (unsaved) next.add(surfaceId);
    else next.delete(surfaceId);
    return {
      unsavedFileIdsByCheckout: next.size === 0 ? others : { ...others, [checkoutKey]: next },
    };
  });
}

/**
 * The checkout's file tabs with unsaved edits, and the setter for the file surfaces. The setter
 * stays with its checkout: a save that settles after a thread switch clears its own marker.
 */
export function useUnsavedFileSurfaces(
  environmentId: EnvironmentId,
  workspaceRoot: string | undefined,
) {
  const checkoutKey =
    workspaceRoot === undefined ? null : checkoutKeyOf(environmentId, workspaceRoot);
  const surfaceIds = useThreadSurfaceStateStore((state) =>
    checkoutKey === null
      ? NO_FILE_IDS
      : (state.unsavedFileIdsByCheckout[checkoutKey] ?? NO_FILE_IDS),
  );
  const onPendingChange = (relativePath: string, unsaved: boolean) => {
    if (checkoutKey !== null) setFileUnsaved(checkoutKey, relativePath, unsaved);
  };
  return { surfaceIds, onPendingChange };
}

function updateLaunchContext(
  threadKey: string,
  action: SetStateAction<TerminalLaunchContext | null>,
): void {
  useThreadSurfaceStateStore.setState((state) => {
    const { [threadKey]: current = null, ...others } = state.launchContextByThreadKey;
    const next = typeof action === "function" ? action(current) : action;
    return {
      launchContextByThreadKey: next === null ? others : { ...others, [threadKey]: next },
    };
  });
}

/** Where the thread's terminals open, set as a component's own state would be. */
export function useTerminalLaunchContext(
  threadRef: ScopedThreadRef,
): readonly [TerminalLaunchContext | null, Dispatch<SetStateAction<TerminalLaunchContext | null>>] {
  const threadKey = scopedThreadKey(threadRef);
  const launchContext = useThreadSurfaceStateStore(
    (state) => state.launchContextByThreadKey[threadKey] ?? null,
  );
  const setLaunchContext = (action: SetStateAction<TerminalLaunchContext | null>) =>
    updateLaunchContext(threadKey, action);
  return [launchContext, setLaunchContext];
}
