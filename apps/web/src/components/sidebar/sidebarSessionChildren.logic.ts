import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { deriveThreadRelationshipGraph } from "@t3tools/client-runtime/state/thread-relationships";
import { isShownUnderParent } from "@t3tools/client-runtime/state/threads";
import {
  isListedThreadLineage,
  isLiveSubagentShell,
  type OrchestrationV2PlanStep,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts/orchestrationV2";
import type { DiscoveredLocalServer } from "@t3tools/contracts/preview";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";

import { previewNavStatus, type ThreadPreviewState } from "~/previewStateStore";

export type SessionBrowserTab = {
  /** The chat whose browser this is: the session or one of its side chats or subagents. */
  readonly ownerKey: string;
  readonly tabId: string;
  readonly title: string | null;
  readonly agent: boolean;
  readonly idle: boolean;
};

export type SessionServer = {
  /** The machine the server runs on, which is not the session's for a linked environment's chat. */
  readonly environmentId: EnvironmentId;
  readonly ownerThreadId: ThreadId;
  readonly server: DiscoveredLocalServer;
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

/**
 * A session's side chats and subagents, each split into the open ones and the rest. A subagent
 * nobody settled is over once it can neither need the user nor hold its parent.
 */
export function groupSessionThreads(threads: readonly EnvironmentThreadShell[]) {
  const sideChats = {
    open: [] as EnvironmentThreadShell[],
    settled: [] as EnvironmentThreadShell[],
  };
  const subagents = {
    open: [] as EnvironmentThreadShell[],
    settled: [] as EnvironmentThreadShell[],
  };
  for (const thread of threads) {
    const sideChat = thread.lineage.sideChat === true;
    const settled =
      thread.settledOverride === "settled" || (!sideChat && !isLiveSubagentShell(thread.source));
    (sideChat ? sideChats : subagents)[settled ? "settled" : "open"].push(thread);
  }
  return { sideChats, subagents };
}

function pageTitle(navStatus: { readonly url: string; readonly title: string }) {
  if (navStatus.title.trim().length > 0) return navStatus.title;
  try {
    return new URL(navStatus.url).host || null;
  } catch {
    return null;
  }
}

// Side chats and subagents list no row of their own, so their tabs belong to their session's row.
export function deriveSessionBrowserTabs(
  previewByThreadKey: Readonly<Record<string, ThreadPreviewState>>,
  sessionByChild: ReadonlyMap<string, string | null>,
) {
  const tabsBySession = new Map<string, SessionBrowserTab[]>();
  for (const [threadKey, state] of Object.entries(previewByThreadKey)) {
    const session = sessionByChild.get(threadKey) ?? threadKey;
    const tabs = tabsBySession.get(session) ?? [];
    for (const snapshot of Object.values(state.sessions)) {
      if (state.closingTabIds.has(snapshot.tabId)) continue;
      // An agent's background tab stays out of every list, as it does in the panel.
      if (snapshot.runtime === "server" && snapshot.reveal === false) continue;
      const overlay = state.desktopByTabId[snapshot.tabId] ?? null;
      const navStatus = previewNavStatus(snapshot, overlay);
      tabs.push({
        ownerKey: threadKey,
        tabId: snapshot.tabId,
        title: navStatus._tag === "Idle" ? null : pageTitle(navStatus),
        agent:
          snapshot.runtime === "server"
            ? snapshot.automationOwner !== undefined
            : overlay?.controller === "agent",
        idle: navStatus._tag === "Idle",
      });
    }
    if (tabs.length > 0) tabsBySession.set(session, tabs);
  }
  return tabsBySession;
}

// A server a subagent or side chat started belongs to the session row that lists that chat.
export function deriveSessionServers(
  environmentId: EnvironmentId,
  servers: readonly DiscoveredLocalServer[],
  sessionByChild: ReadonlyMap<string, string | null>,
) {
  const serversBySession = new Map<string, SessionServer[]>();
  for (const server of servers) {
    const ownerBySession = new Map<string, ThreadId>();
    for (const threadId of [server.terminal?.threadId, server.agent?.threadId]) {
      if (!threadId) continue;
      const key = scopedThreadKey(scopeThreadRef(environmentId, threadId));
      const session = sessionByChild.get(key) ?? key;
      if (!ownerBySession.has(session)) ownerBySession.set(session, threadId);
    }
    for (const [session, ownerThreadId] of ownerBySession) {
      const entry = { environmentId, ownerThreadId, server };
      const list = serversBySession.get(session);
      if (list) list.push(entry);
      else serversBySession.set(session, [entry]);
    }
  }
  return serversBySession;
}

export const sameSessionBrowserTab = (a: SessionBrowserTab, b: SessionBrowserTab) =>
  a.ownerKey === b.ownerKey &&
  a.tabId === b.tabId &&
  a.title === b.title &&
  a.agent === b.agent &&
  a.idle === b.idle;

export const sameSessionServer = (a: SessionServer, b: SessionServer) =>
  a.environmentId === b.environmentId &&
  a.ownerThreadId === b.ownerThreadId &&
  a.server.url === b.server.url &&
  a.server.pid === b.server.pid &&
  a.server.processName === b.server.processName &&
  a.server.terminal?.threadId === b.server.terminal?.threadId &&
  a.server.agent?.threadId === b.server.agent?.threadId;

/** A family key of two parts; neither environment ids nor thread keys hold a NUL. */
export const sessionScopeKey = (first: string | null, second: string | null) =>
  `${first ?? ""}\u0000${second ?? ""}`;

export const parseSessionScopeKey = (key: string) => {
  const [first = "", second = ""] = key.split("\u0000");
  return [first || null, second || null] as const;
};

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
