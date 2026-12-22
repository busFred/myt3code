import { useId, useLayoutEffect } from "react";
import { create } from "zustand";

interface WorkspaceVisit {
  readonly threadKey: string | null;
  readonly visit: number;
  /** The revision this visit's reads start under. */
  readonly revision: string;
  /** Whether this visit's reads cover the mutation id the history will load with. */
  readonly awaitsBaseline: boolean;
  /** The mutation id the history loaded with; `undefined` until it loads. */
  readonly baseline: string | null | undefined;
}

interface WorkspaceVisitInput {
  readonly threadKey: string | null;
  /** A settled server thread whose history is not synchronized yet. */
  readonly unloaded: boolean;
  readonly mutationId: string | null;
}

export interface WorkspaceRevision {
  /** What workspace queries are read under; changes only when the workspace may have. */
  readonly revision: string | null;
  /** The history is not synchronized: the mutation id is unknown, not absent. */
  readonly pending: boolean;
}

export function advanceWorkspaceVisit(
  visit: WorkspaceVisit | null,
  input: WorkspaceVisitInput,
  instanceId: string,
): WorkspaceVisit {
  if (visit === null || visit.threadKey !== input.threadKey) {
    const next = (visit?.visit ?? 0) + 1;
    return {
      threadKey: input.threadKey,
      visit: next,
      revision: `visit:${instanceId}:${next}:${input.threadKey ?? ""}`,
      awaitsBaseline: input.unloaded,
      baseline: undefined,
    };
  }
  return visit.awaitsBaseline && visit.baseline === undefined && !input.unloaded
    ? { ...visit, baseline: input.mutationId }
    : visit;
}

export function workspaceRevisionOf(
  visit: WorkspaceVisit,
  mutationId: string | null,
): WorkspaceRevision {
  if (!visit.awaitsBaseline) return { revision: mutationId, pending: false };
  if (visit.baseline === undefined) return { revision: visit.revision, pending: true };
  return { revision: mutationId === visit.baseline ? visit.revision : mutationId, pending: false };
}

interface SharedVisit {
  /** Names the visit in its revision; rises when the thread's last reader leaves. */
  readonly epoch: number;
  readonly visit: WorkspaceVisit | null;
}

const NEVER_VISITED: SharedVisit = { epoch: 0, visit: null };
const useSharedVisitStore = create<{ readonly byKey: Readonly<Record<string, SharedVisit>> }>()(
  () => ({ byKey: {} }),
);
const readersByKey = new Map<string, number>();

function joinVisit(key: string): () => void {
  readersByKey.set(key, (readersByKey.get(key) ?? 0) + 1);
  return () => {
    readersByKey.set(key, (readersByKey.get(key) ?? 1) - 1);
    // Deferred, so a reader that takes over in the same commit continues the visit.
    queueMicrotask(() => {
      if (readersByKey.get(key) !== 0) return;
      readersByKey.delete(key);
      useSharedVisitStore.setState(({ byKey }) => ({
        byKey: { ...byKey, [key]: { epoch: (byKey[key]?.epoch ?? 0) + 1, visit: null } },
      }));
    });
  };
}

/**
 * What a thread's workspace is read under. Its reads began before its history loaded and cover
 * the mutation id that comes with it, so a visit keeps its own revision until a newer id. The
 * thread's chat and tool tabs share one visit, so none refetches what another just read.
 */
export function useWorkspaceRevision(input: WorkspaceVisitInput): WorkspaceRevision {
  const ownKey = useId();
  const key = input.threadKey ?? ownKey;
  const shared = useSharedVisitStore((state) => state.byKey[key] ?? NEVER_VISITED);
  const current = advanceWorkspaceVisit(shared.visit, input, String(shared.epoch));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- counts this mounted reader, since the visit ends with its last one
  useLayoutEffect(() => joinVisit(key), [key]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the visit's progress to the thread's other readers
  useLayoutEffect(() => {
    if (current === shared.visit) return;
    useSharedVisitStore.setState((state) =>
      (state.byKey[key] ?? NEVER_VISITED) === shared
        ? { byKey: { ...state.byKey, [key]: { epoch: shared.epoch, visit: current } } }
        : state,
    );
  }, [current, key, shared]);
  return workspaceRevisionOf(current, input.mutationId);
}
