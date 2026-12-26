import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { filterVisibleThreadListThreads } from "@t3tools/client-runtime/state/thread-list";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { resolveThreadListStatus } from "@t3tools/client-runtime/state/thread-status";
import { threadSectionOf } from "@t3tools/contracts/threadTags";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";

import { bySessionActivity } from "./sessionShelves";
import { resolveSidebarStatusDot } from "./SidebarStatusDot";

export interface ThreadSection {
  readonly name: string;
  /** Threads at work or asleep, the asleep ones last. */
  readonly open: readonly EnvironmentThreadShell[];
  readonly settled: readonly EnvironmentThreadShell[];
  readonly needsUser: boolean;
}

export interface ThreadSectionPlacement {
  /** The threads the list places itself. */
  readonly threads: readonly EnvironmentThreadShell[];
  readonly sectionsByOwner: ReadonlyMap<string, readonly ThreadSection[]>;
  /** The owner and the section name each listed thread stands under, by thread key. */
  readonly homeByThread: ReadonlyMap<string, { readonly owner: string; readonly section: string }>;
}

export const NO_SECTIONS: ReadonlyMap<string, never> = new Map<string, never>();

const keyOf = (thread: EnvironmentThreadShell) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

const older = (a: EnvironmentThreadShell | undefined, b: EnvironmentThreadShell) =>
  a !== undefined &&
  (a.createdAt < b.createdAt || (a.createdAt === b.createdAt && keyOf(a) < keyOf(b)))
    ? a
    : b;

/**
 * Takes the threads that stand in a section out of the list and puts them under the session that
 * owns the section's key: the oldest owner on the thread's own machine, or else the oldest one.
 * An owner counts while the list shows it among the open sessions. Without one, its threads stay
 * in the list, or wait unlisted while a machine that may hold the owner still loads.
 */
export function placeThreadsInSections(input: {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly allMachinesLoaded: boolean;
  /** Changes when a snooze ends; the clock itself is read here. */
  readonly clockKey: number;
}): ThreadSectionPlacement {
  const { threads, scopedProjectKeys } = input;
  if (!threads.some((thread) => threadSectionOf(thread.source.tags) !== null)) {
    return { threads, sectionsByOwner: NO_SECTIONS, homeByThread: NO_SECTIONS };
  }
  const now = new Date().toISOString();
  const owners = new Map<
    string,
    { oldest: EnvironmentThreadShell; byMachine: Map<EnvironmentId, EnvironmentThreadShell> }
  >();
  const members: { thread: EnvironmentThreadShell; key: string; name: string }[] = [];
  for (const thread of filterVisibleThreadListThreads(threads, {
    delegatedUnderParent: input.delegatedUnderParent,
  })) {
    const section = threadSectionOf(thread.source.tags);
    if (section === null) continue;
    if (section.name !== undefined) {
      members.push({ thread, key: section.key, name: section.name });
      continue;
    }
    if (
      thread.settledOverride === "settled" ||
      effectiveSnoozed(thread, { now }) ||
      scopedProjectKeys?.has(`${thread.environmentId}:${thread.projectId}`) === false
    )
      continue;
    const known = owners.get(section.key);
    const byMachine = known?.byMachine ?? new Map<EnvironmentId, EnvironmentThreadShell>();
    byMachine.set(thread.environmentId, older(byMachine.get(thread.environmentId), thread));
    owners.set(section.key, { oldest: older(known?.oldest, thread), byMachine });
  }

  const taken = new Set<string>();
  const homeByThread = new Map<string, { owner: string; section: string }>();
  const placed = new Map<string, Map<string, EnvironmentThreadShell[]>>();
  for (const { thread, key, name } of members) {
    const candidates = owners.get(key);
    if (candidates === undefined) {
      if (!input.allMachinesLoaded) taken.add(keyOf(thread));
      continue;
    }
    const owner = keyOf(candidates.byMachine.get(thread.environmentId) ?? candidates.oldest);
    taken.add(keyOf(thread));
    homeByThread.set(keyOf(thread), { owner, section: name });
    const sections = placed.get(owner) ?? new Map<string, EnvironmentThreadShell[]>();
    placed.set(owner, sections);
    const listed = sections.get(name);
    if (listed) listed.push(thread);
    else sections.set(name, [thread]);
  }

  return {
    threads: taken.size === 0 ? threads : threads.filter((thread) => !taken.has(keyOf(thread))),
    homeByThread,
    sectionsByOwner: new Map(
      [...placed].map(([owner, sections]) => [
        owner,
        [...sections]
          .toSorted(([a], [b]) => a.localeCompare(b))
          .map(([name, listed]): ThreadSection => {
            const sorted = bySessionActivity(listed);
            const open = sorted.filter((thread) => thread.settledOverride !== "settled");
            const asleep = new Set(open.filter((thread) => effectiveSnoozed(thread, { now })));
            return {
              name,
              open: [...open.filter((thread) => !asleep.has(thread)), ...asleep],
              settled: sorted.filter((thread) => thread.settledOverride === "settled"),
              needsUser: open.some(
                (thread) =>
                  resolveSidebarStatusDot(resolveThreadListStatus(thread), false) === "attention",
              ),
            };
          }),
      ]),
    ),
  };
}
