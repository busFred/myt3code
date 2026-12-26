import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  resolveThreadRequest,
  worksBesideQuestion,
} from "@t3tools/client-runtime/state/thread-status";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { threadSectionOf } from "@t3tools/contracts/threadTags";
import * as DateTime from "effect/DateTime";

import { NO_SECTIONS, placeThreadsInSections } from "./threadSections.logic";

/** "beside" is a question the agent works on without waiting for. */
export type NeedsYouKind = NonNullable<ReturnType<typeof resolveThreadRequest>> | "beside";

export interface NeedsYouEntry {
  readonly key: string;
  readonly thread: EnvironmentThreadShell;
  readonly kind: NeedsYouKind;
  /** When the wait began. Null where the server does not say, as for a guest's message. */
  readonly since: string | null;
}

const keyOf = (thread: EnvironmentThreadShell) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

const askedAt = (thread: EnvironmentThreadShell) => {
  const request = thread.source.pendingRuntimeRequest;
  return request ? DateTime.formatIso(request.createdAt) : (thread.pendingUserInputAt ?? null);
};

const earliest = (times: readonly (string | null)[]) =>
  times.reduce(
    (first, time) => (time !== null && (first === null || time < first) ? time : first),
    null,
  );

const longestWaitFirst = (
  a: Pick<NeedsYouEntry, "kind" | "since" | "key">,
  b: Pick<NeedsYouEntry, "kind" | "since" | "key">,
) =>
  Number(a.kind === "beside") - Number(b.kind === "beside") ||
  Number(a.since === null) - Number(b.since === null) ||
  (a.since ?? "").localeCompare(b.since ?? "") ||
  a.key.localeCompare(b.key);

/** The open sessions that wait for the user: the ones that stand still first, longest wait on top. */
export function listNeedsYou(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  /** The threads awake in the session's sections, by its key. They may ask for it. */
  readonly sectionThreadsOf: (key: string) => readonly EnvironmentThreadShell[];
  /** The session's subagents and side chats, whose requests its own status already counts. */
  readonly childrenOf: (key: string) => readonly EnvironmentThreadShell[];
}): NeedsYouEntry[] {
  return input.threads
    .flatMap((thread): NeedsYouEntry[] => {
      const key = keyOf(thread);
      const asks = [thread, ...input.sectionThreadsOf(key)].flatMap((asking) => {
        const request = resolveThreadRequest(asking);
        if (request === null) return [];
        const askingKey = keyOf(asking);
        return [
          {
            key: askingKey,
            kind: request === "input" && worksBesideQuestion(asking) ? "beside" : request,
            since: askedAt(asking) ?? earliest(input.childrenOf(askingKey).map(askedAt)),
          } as const,
        ];
      });
      const first = asks.toSorted(longestWaitFirst)[0];
      return first === undefined ? [] : [{ key, thread, kind: first.kind, since: first.since }];
    })
    .toSorted(longestWaitFirst);
}

const NOBODY_WAITS: ReadonlyMap<string, NeedsYouKind> = new Map();

/**
 * Which chats need the user, for their tabs: by the rule of the list, but each chat on its own. A
 * thread in a session's section shows it on its own tab too, not only on the session's.
 */
export function chatsNeedingYou(
  threads: readonly EnvironmentThreadShell[],
  now: string,
): ReadonlyMap<string, NeedsYouKind> {
  const asking = threads.filter(
    (thread) =>
      resolveThreadRequest(thread) !== null &&
      thread.settledOverride !== "settled" &&
      !effectiveSnoozed(thread, { now }),
  );
  if (asking.length === 0) return NOBODY_WAITS;
  const { sectionsByOwner } = asking.some(({ source }) => threadSectionOf(source.tags) !== null)
    ? placeThreadsInSections({
        threads,
        delegatedUnderParent: new Set(),
        scopedProjectKeys: null,
        allMachinesLoaded: true,
        clockKey: 0,
      })
    : { sectionsByOwner: NO_SECTIONS };
  const isAsking = new Set(asking);
  const sectionThreadsOf = (key: string) =>
    sectionsByOwner.get(key)?.flatMap(({ open }) => open.filter((each) => isAsking.has(each))) ??
    [];
  const owners = threads.filter((thread) => sectionsByOwner.has(keyOf(thread)));
  return new Map(
    listNeedsYou({
      threads: [...new Set([...asking, ...owners])],
      sectionThreadsOf,
      childrenOf: () => [],
    }).map(({ key, kind }) => [key, kind]),
  );
}
