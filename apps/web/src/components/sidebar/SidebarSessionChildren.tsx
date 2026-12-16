import { useAtomMount } from "@effect/atom-react";
import {
  parseScopedThreadKey,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { ScheduledTask, ScopedThreadRef } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Option from "effect/Option";
import { T, useGT, useMessages } from "gt-react";
import { useNavigate } from "@tanstack/react-router";
import {
  BotIcon,
  CalendarClockIcon,
  ChevronRightIcon,
  ListTreeIcon,
  MessageSquareIcon,
} from "lucide-react";
import { serverEnvironment } from "~/state/server";
import { environmentSummaries } from "~/state/presentation";
import { ScheduledRelativeLabel } from "../settings/ScheduledRelativeLabel";
import { useState, type MouseEvent } from "react";

import { cn } from "~/lib/utils";
import { environmentThreadShells, threadFamilies } from "~/state/threads";
import { startSidebarChatDrag } from "../chat/threadContextDrag";
import { threadRelationshipStatusLabel } from "../chat/ThreadRelationshipIcon";
import { resolveThreadStatusPill } from "../Sidebar.logic";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import type { SidebarProviderEntry } from "./SidebarThreadRow";
import { deriveSidebarSessionChildren } from "./sidebarSessionChildren.logic";

export const sessionChildrenAtom = Atom.make((get) => {
  const next = deriveSidebarSessionChildren(
    get(environmentThreadShells.quietThreadShellsAtom),
    get(environmentThreadShells.delegatedUnderParentAtom),
  );
  const previous = Option.getOrUndefined(get.self<typeof next>());
  for (const [key, children] of next.childrenBySession) {
    const prior = previous?.childrenBySession.get(key);
    if (prior && arrayElementsEqual(prior, children)) next.childrenBySession.set(key, prior);
  }
  return next;
});
export const sessionTasksAtom = Atom.make((get) => {
  const previous = Option.getOrUndefined(get.self<ReadonlyMap<string, readonly ScheduledTask[]>>());
  const tasksBySession = new Map<string, ScheduledTask[]>();
  for (const environmentId of get(environmentSummaries.connectedEnvironmentIdsAtom)) {
    const result = get(serverEnvironment.scheduledTasksLive({ environmentId, input: {} }));
    const data = AsyncResult.getOrElse(result, () => null);
    for (const task of data?.tasks ?? []) {
      if (task.threadId === null) continue;
      const key = scopedThreadKey(scopeThreadRef(environmentId, task.threadId));
      const tasks = tasksBySession.get(key);
      if (tasks) tasks.push(task);
      else tasksBySession.set(key, [task]);
    }
  }
  const stableTasks = new Map<string, readonly ScheduledTask[]>();
  for (const [key, tasks] of tasksBySession) {
    const prior = previous?.get(key);
    stableTasks.set(key, prior && arrayElementsEqual(prior, tasks) ? prior : tasks);
  }
  return stableTasks;
});
const disabledSessionChildrenAtom = Atom.make(null);

function useSidebarSessionFamily(sessionKey: string | null) {
  const ref = sessionKey === null ? null : parseScopedThreadKey(sessionKey);
  useAtomMount(
    ref === null
      ? disabledSessionChildrenAtom
      : threadFamilies.mountAtom(ref.environmentId, ref.threadId, "sidebar-session"),
  );
}

export type SidebarSessionChildrenProps = {
  sessionKey: string;
  threads: readonly EnvironmentThreadShell[];
  tasks: readonly ScheduledTask[];
  activeChildKey: string | null;
  // The open session's family is already mounted; any other session mounts it while expanded.
  familyMounted: boolean;
  providerEntries: ReadonlyMap<string, ReadonlyMap<string, SidebarProviderEntry>>;
  onNavigate: (event: MouseEvent, ref: ScopedThreadRef) => void;
  collapsedGroups: ReadonlySet<string>;
  onToggleGroup: (group: string) => void;
};

export function SidebarSessionFamily({ sessionKey }: { sessionKey: string | null }) {
  useSidebarSessionFamily(sessionKey);
  return null;
}

export function SidebarSessionControls(
  props: Omit<SidebarSessionChildrenProps, "collapsedGroups" | "onToggleGroup"> & {
    inProjectFolder: boolean;
  },
) {
  const gt = useGT();
  const nestedCount = props.threads.length + props.tasks.length;
  // Nested chats open only from the chevron; opening the session itself leaves them as they were.
  const [chatsExpanded, setChatsExpanded] = useState(false);
  const [collapsedChildGroups, setCollapsedChildGroups] = useState<ReadonlySet<string>>(
    new Set(["side-chats", "subagents", "automations"]),
  );
  const chatsLabel = chatsExpanded
    ? gt`Hide items (${{ count: nestedCount }})`
    : gt`Show items (${{ count: nestedCount }})`;
  return (
    <>
      <SharedTooltipTrigger
        render={
          <button
            type="button"
            aria-expanded={chatsExpanded}
            aria-label={chatsLabel}
            data-sidebar-action-for={props.sessionKey}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              setChatsExpanded(!chatsExpanded);
            }}
            className={cn(
              "absolute top-0.5 flex size-4 cursor-pointer items-center justify-center rounded-sm text-secondary-label outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              props.inProjectFolder ? "start-2.5" : "start-0.5",
            )}
          />
        }
        label={chatsLabel}
      >
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3.5 transition-transform", chatsExpanded && "rotate-90")}
        />
      </SharedTooltipTrigger>
      {chatsExpanded ? (
        <SidebarSessionChildren
          {...props}
          collapsedGroups={collapsedChildGroups}
          onToggleGroup={(group) =>
            setCollapsedChildGroups((previous) => {
              const next = new Set(previous);
              if (next.has(group)) next.delete(group);
              else next.add(group);
              return next;
            })
          }
        />
      ) : null}
    </>
  );
}

const PAGE_SIZE = 50;

function SidebarSessionChildren(props: SidebarSessionChildrenProps) {
  const [limits, setLimits] = useState<Readonly<Record<string, number>>>({});
  const messages = useMessages();
  useSidebarSessionFamily(props.familyMounted ? null : props.sessionKey);
  const gt = useGT();
  const navigate = useNavigate();
  const session = parseScopedThreadKey(props.sessionKey);
  const groups = [
    {
      id: "side-chats",
      label: gt`Side chats`,
      threads: props.threads.filter((thread) => thread.lineage.sideChat),
      tasks: [],
    },
    {
      id: "subagents",
      label: gt`Subagents`,
      threads: props.threads.filter((thread) => !thread.lineage.sideChat),
      tasks: [],
    },
    { id: "automations", label: gt`Automations`, threads: [], tasks: props.tasks },
  ];
  return (
    <div className="ms-4.5 min-w-0 border-s border-sidebar-border ps-1 text-xs text-sidebar-muted-foreground">
      <ul>
        {groups.map((group) => {
          const count = group.threads.length + group.tasks.length;
          if (!count) return null;
          const limit = limits[group.id] ?? PAGE_SIZE;
          const more = Math.min(PAGE_SIZE, count - limit);
          const groupKey = `${props.sessionKey}:group:${group.id}`;
          const expanded = !props.collapsedGroups.has(group.id);
          return (
            <li key={group.id}>
              <button
                type="button"
                data-sidebar-row={groupKey}
                data-sidebar-parent={props.sessionKey}
                aria-expanded={expanded}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() => props.onToggleGroup(group.id)}
                className="flex h-5 w-full cursor-pointer items-center gap-1 rounded-md px-1 text-start hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <ChevronRightIcon aria-hidden className={cn("size-3", expanded && "rotate-90")} />
                <span>{group.label}</span>
                <span className="text-2xs tabular-nums text-sidebar-muted-foreground/70">
                  {count}
                </span>
              </button>
              {expanded ? (
                <ul className="ms-2.5 border-s border-sidebar-border ps-1">
                  {group.threads.slice(0, limit).map((thread) => {
                    const ref = scopeThreadRef(thread.environmentId, thread.id);
                    const key = scopedThreadKey(ref);
                    const active = props.activeChildKey === key;
                    const Icon = thread.lineage.workflowStep
                      ? ListTreeIcon
                      : thread.lineage.sideChat
                        ? MessageSquareIcon
                        : BotIcon;
                    const provider =
                      props.providerEntries
                        .get(thread.environmentId)
                        ?.get(thread.providerInstanceId)?.displayName ??
                      thread.runtime?.providerName ??
                      thread.providerInstanceId;
                    const pill = resolveThreadStatusPill({ thread });
                    const status = pill
                      ? messages(pill.label)
                      : threadRelationshipStatusLabel(
                          thread.source.activityRunStatus ?? thread.source.status ?? "idle",
                          messages,
                        );
                    return (
                      <li key={key}>
                        <button
                          type="button"
                          aria-current={active ? "page" : undefined}
                          data-sidebar-row={key}
                          data-sidebar-parent={groupKey}
                          onPointerDown={(event) => {
                            event.stopPropagation();
                            startSidebarChatDrag(event.nativeEvent, ref, thread.title);
                          }}
                          onClick={(event) => props.onNavigate(event, ref)}
                          onDoubleClick={(event) => props.onNavigate(event, ref)}
                          onAuxClick={(event) => props.onNavigate(event, ref)}
                          className={cn(
                            "flex h-5.5 w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-start hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                            active && "bg-sidebar-row-selected text-sidebar-foreground",
                          )}
                        >
                          <SharedTooltipTrigger
                            render={<span className="shrink-0" />}
                            label={provider}
                          >
                            <Icon aria-hidden className="size-3.5" />
                            <span className="sr-only">{provider}</span>
                          </SharedTooltipTrigger>
                          <span className="min-w-0 flex-1 truncate">{thread.title}</span>
                          <span className={cn("max-w-[33%] truncate", pill?.colorClass)}>
                            {status}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                  {group.tasks.slice(0, limit).map((task) => (
                    <li key={task.id}>
                      <button
                        type="button"
                        data-sidebar-row={`${groupKey}:task:${task.id}`}
                        data-sidebar-parent={groupKey}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={() =>
                          session &&
                          void navigate({
                            to: "/settings/scheduled-tasks",
                            search: { environmentId: session.environmentId, taskId: task.id },
                          })
                        }
                        className="flex h-5.5 w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-start hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      >
                        <CalendarClockIcon aria-hidden className="size-3.5 shrink-0" />
                        <span className="min-w-0 flex-1 truncate">{task.title}</span>
                        <span className="max-w-[40%] truncate">
                          {task.blockedByPolicy ??
                            (task.enabled ? (
                              task.nextRunAt ? (
                                <ScheduledRelativeLabel value={task.nextRunAt} />
                              ) : null
                            ) : (
                              <T context="automation state">paused</T>
                            ))}
                        </span>
                      </button>
                    </li>
                  ))}
                  {more > 0 ? (
                    <li>
                      <button
                        type="button"
                        data-sidebar-row={`${groupKey}:more`}
                        data-sidebar-parent={groupKey}
                        onPointerDown={(event) => event.stopPropagation()}
                        className="flex h-5.5 w-full cursor-pointer items-center rounded-md px-2 text-start hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                        onClick={() =>
                          setLimits((previous) => ({ ...previous, [group.id]: limit + PAGE_SIZE }))
                        }
                      >{gt`Show ${{ count: more }} more`}</button>
                    </li>
                  ) : null}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
