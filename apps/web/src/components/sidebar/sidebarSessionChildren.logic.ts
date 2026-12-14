import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { deriveThreadRelationshipGraph } from "@t3tools/client-runtime/state/thread-relationships";
import { isShownUnderParent } from "@t3tools/client-runtime/state/threads";
import {
  isListedThreadLineage,
  type EnvironmentId,
  type OrchestrationV2ThreadShell,
  type ThreadId,
} from "@t3tools/contracts";

export function deriveSidebarSessionChildren(
  threads: readonly EnvironmentThreadShell[],
  delegatedUnderParent: ReadonlySet<string>,
) {
  const listed = new Set<string>();
  const parentByChild = new Map<string, string>();
  const lineageByEnvironment = new Map<EnvironmentId, OrchestrationV2ThreadShell[]>();
  const children = new Map<string, EnvironmentThreadShell>();
  const sessionByChild = new Map<string, string | null>();
  const childrenBySession = new Map<string, EnvironmentThreadShell[]>();

  for (const thread of threads) {
    if (thread.archivedAt !== null || thread.deletedAt !== null) continue;
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    const key = scopedThreadKey(ref);
    if (!isShownUnderParent(ref, thread.lineage, delegatedUnderParent)) {
      listed.add(key);
      continue;
    }
    children.set(key, thread);
    if (thread.delegatedFrom) parentByChild.set(key, scopedThreadKey(thread.delegatedFrom));
    if (!isListedThreadLineage(thread.lineage)) {
      const shells = lineageByEnvironment.get(thread.environmentId);
      if (shells) shells.push(thread.source);
      else lineageByEnvironment.set(thread.environmentId, [thread.source]);
    }
  }

  for (const [environmentId, shells] of lineageByEnvironment) {
    const graph = deriveThreadRelationshipGraph({ threads: shells, projection: null });
    const keyOf = (id: ThreadId) => scopedThreadKey(scopeThreadRef(environmentId, id));
    for (const edge of graph.edges) {
      const parent = keyOf(edge.sourceThreadId);
      if (listed.has(parent) || children.has(parent)) {
        parentByChild.set(keyOf(edge.targetThreadId), parent);
      }
    }
    for (const shell of shells) {
      const key = keyOf(shell.id);
      const parentKey = parentByChild.get(key);
      if (
        (parentKey === undefined || (!listed.has(parentKey) && !children.has(parentKey))) &&
        shell.lineage.rootThreadId !== shell.id
      ) {
        parentByChild.set(key, keyOf(shell.lineage.rootThreadId));
      }
    }
  }

  for (const [key, child] of children) {
    const path = new Set<string>();
    let current: string | undefined = key;
    let session: string | null = null;
    while (current !== undefined && !path.has(current)) {
      if (listed.has(current)) {
        session = current;
        break;
      }
      const known = sessionByChild.get(current);
      if (known !== undefined) {
        session = known;
        break;
      }
      path.add(current);
      current = parentByChild.get(current);
    }
    for (const member of path) sessionByChild.set(member, session);
    if (session === null) continue;
    const siblings = childrenBySession.get(session);
    if (siblings) siblings.push(child);
    else childrenBySession.set(session, [child]);
  }

  for (const siblings of childrenBySession.values()) {
    siblings.sort(
      (a, b) =>
        b.createdAt.localeCompare(a.createdAt) ||
        a.id.localeCompare(b.id) ||
        a.environmentId.localeCompare(b.environmentId),
    );
  }
  return { childrenBySession, sessionByChild };
}
