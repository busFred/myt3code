import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  resolveThreadRequest,
  worksBesideQuestion,
} from "@t3tools/client-runtime/state/thread-status";
import * as DateTime from "effect/DateTime";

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
