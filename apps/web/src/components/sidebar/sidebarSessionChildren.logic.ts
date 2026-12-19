import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { deriveThreadRelationshipGraph } from "@t3tools/client-runtime/state/thread-relationships";
import { isShownUnderParent } from "@t3tools/client-runtime/state/threads";
import {
  isListedThreadLineage,
  type DiscoveredLocalServer,
  type EnvironmentId,
  type OrchestrationV2PlanStep,
  type OrchestrationV2ThreadShell,
  type ThreadId,
} from "@t3tools/contracts";

import { previewNavStatus, type ThreadPreviewState } from "~/previewStateStore";

export type SessionBrowserTab = {
  readonly tabId: string;
  readonly title: string | null;
  readonly agent: boolean;
  readonly idle: boolean;
};

export type SessionTaskStep = Pick<OrchestrationV2PlanStep, "id" | "text" | "status">;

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

function pageTitle(navStatus: { readonly url: string; readonly title: string }) {
  if (navStatus.title.trim().length > 0) return navStatus.title;
  try {
    return new URL(navStatus.url).host || null;
  } catch {
    return null;
  }
}

export function deriveSessionBrowserTabs(
  previewByThreadKey: Readonly<Record<string, ThreadPreviewState>>,
) {
  const tabsBySession = new Map<string, SessionBrowserTab[]>();
  for (const [threadKey, state] of Object.entries(previewByThreadKey)) {
    const tabs: SessionBrowserTab[] = [];
    for (const snapshot of Object.values(state.sessions)) {
      if (state.closingTabIds.has(snapshot.tabId)) continue;
      const overlay = state.desktopByTabId[snapshot.tabId] ?? null;
      const navStatus = previewNavStatus(snapshot, overlay);
      tabs.push({
        tabId: snapshot.tabId,
        title: navStatus._tag === "Idle" ? null : pageTitle(navStatus),
        agent:
          snapshot.runtime === "server"
            ? snapshot.automationOwner !== undefined
            : overlay?.controller === "agent",
        idle: navStatus._tag === "Idle",
      });
    }
    if (tabs.length > 0) tabsBySession.set(threadKey, tabs);
  }
  return tabsBySession;
}

// A server a subagent or side chat started belongs to the session row that lists that chat.
export function deriveSessionServers(
  environmentId: EnvironmentId,
  servers: readonly DiscoveredLocalServer[],
  sessionByChild: ReadonlyMap<string, string | null>,
) {
  const serversBySession = new Map<string, DiscoveredLocalServer[]>();
  for (const server of servers) {
    const sessions = new Set<string>();
    for (const threadId of [server.terminal?.threadId, server.agent?.threadId]) {
      if (!threadId) continue;
      const key = scopedThreadKey(scopeThreadRef(environmentId, threadId));
      sessions.add(sessionByChild.get(key) ?? key);
    }
    for (const session of sessions) {
      const list = serversBySession.get(session);
      if (list) list.push(server);
      else serversBySession.set(session, [server]);
    }
  }
  return serversBySession;
}

export const sameSessionBrowserTab = (a: SessionBrowserTab, b: SessionBrowserTab) =>
  a.tabId === b.tabId && a.title === b.title && a.agent === b.agent && a.idle === b.idle;

export const sameSessionServer = (a: DiscoveredLocalServer, b: DiscoveredLocalServer) =>
  a.url === b.url &&
  a.pid === b.pid &&
  a.processName === b.processName &&
  a.terminal?.threadId === b.terminal?.threadId &&
  a.agent?.threadId === b.agent?.threadId;

export const sameSessionTaskStep = (a: SessionTaskStep, b: SessionTaskStep) =>
  a.id === b.id && a.text === b.text && a.status === b.status;

export function sameItems<A>(
  left: readonly A[],
  right: readonly A[],
  same: (a: A, b: A) => boolean,
): boolean {
  return left.length === right.length && left.every((item, index) => same(item, right[index]!));
}

/** Keeps each unchanged list, and the whole map when nothing changed, so memoized rows skip. */
export function reuseUnchangedLists<A>(
  previous: ReadonlyMap<string, readonly A[]> | undefined,
  next: Map<string, readonly A[]>,
  same: (a: A, b: A) => boolean,
): ReadonlyMap<string, readonly A[]> {
  if (previous === undefined) return next;
  let changed = previous.size !== next.size;
  for (const [key, items] of next) {
    const prior = previous.get(key);
    if (prior && sameItems(prior, items, same)) next.set(key, prior);
    else changed = true;
  }
  return changed ? next : previous;
}
