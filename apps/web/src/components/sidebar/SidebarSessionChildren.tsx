import { useAtomMount, useAtomValue } from "@effect/atom-react";
import {
  parseScopedThreadKey,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthPreviewOperateScope,
  EnvironmentId,
  type ScheduledTask,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Option from "effect/Option";
import { T, useGT, useMessages } from "gt-react";
import { useNavigate } from "@tanstack/react-router";
import {
  BotIcon,
  CalendarClockIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleDotIcon,
  CircleIcon,
  GlobeIcon,
  ListTreeIcon,
  MessageSquareIcon,
  ServerIcon,
} from "lucide-react";
import { serverEnvironment } from "~/state/server";
import { environmentSummaries } from "~/state/presentation";
import { ScheduledRelativeLabel } from "../settings/ScheduledRelativeLabel";
import { useState, type MouseEvent, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { rightPanelHostRef } from "~/rightPanelStore";
import { activePreviewSessionsAtom } from "~/previewStateStore";
import { findLatestTaskList } from "~/session-logic";
import { previewEnvironment } from "~/state/preview";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { environmentThreadDetails, environmentThreadShells, threadFamilies } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { TASK_STEP_STATUS_LABEL } from "../chat/ThreadDetailsTasks";
import { startSidebarChatDrag } from "../chat/threadContextDrag";
import { threadRelationshipStatusLabel } from "../chat/ThreadRelationshipIcon";
import { resolveThreadStatusPill } from "../Sidebar.logic";
import { openDiscoveredPort } from "../preview/openDiscoveredPort";
import { showPreviewTab } from "../preview/showPreviewPopup";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { SidebarProviderEntry } from "./SidebarThreadRow";
import {
  deriveSessionBrowserTabs,
  deriveSessionServers,
  deriveSidebarSessionChildren,
  reuseUnchangedLists,
  sameItems,
  sameSessionBrowserTab,
  sameSessionServer,
  sameSessionTaskStep,
  parseSessionScopeKey,
  sessionScopeKey,
  type SessionBrowserTab,
  type SessionServer,
  type SessionTaskStep,
} from "./sidebarSessionChildren.logic";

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
const sessionBrowserTabsAtom = Atom.make((get) =>
  reuseUnchangedLists(
    Option.getOrUndefined(get.self<ReadonlyMap<string, readonly SessionBrowserTab[]>>()),
    deriveSessionBrowserTabs(
      get(activePreviewSessionsAtom),
      get(sessionChildrenAtom).sessionByChild,
    ),
    sameSessionBrowserTab,
  ),
);
// Port discovery scans the machine while subscribed, so the sidebar follows one environment.
const sessionServersAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const result = get(previewEnvironment.discoveredServers({ environmentId, input: {} }));
    return reuseUnchangedLists(
      Option.getOrUndefined(get.self<ReadonlyMap<string, readonly SessionServer[]>>()),
      deriveSessionServers(
        environmentId,
        AsyncResult.getOrElse(result, () => null)?.servers ?? [],
        get(sessionChildrenAtom).sessionByChild,
      ),
      sameSessionServer,
    );
  }),
);
// Read only for a thread whose detail is already loaded; reading loads it.
const sessionTaskStepsAtom = Atom.family((threadKey: string) => {
  const ref = parseScopedThreadKey(threadKey);
  return Atom.make((get): readonly SessionTaskStep[] | null => {
    const projection = ref ? get(environmentThreadDetails.quietThreadAtom(ref)) : null;
    const steps =
      findLatestTaskList(projection?.projection ?? null)?.steps.map(({ id, text, status }) => ({
        id,
        text,
        status,
      })) ?? null;
    const previous = Option.getOrNull(get.self<readonly SessionTaskStep[] | null>());
    return previous && steps && sameItems(previous, steps, sameSessionTaskStep) ? previous : steps;
  });
});
const NO_ITEMS: readonly never[] = [];
const noItemsAtom = Atom.make(NO_ITEMS);
const noTaskStepsAtom = Atom.make(null);
// Each row reads its own lists, so a changed tab title or task re-renders only that row.
const sessionBrowserTabsForAtom = Atom.family((sessionKey: string) =>
  Atom.make((get) => get(sessionBrowserTabsAtom).get(sessionKey) ?? NO_ITEMS),
);
const sessionServersForAtom = Atom.family((scope: string) => {
  const [environmentId, sessionKey] = parseSessionScopeKey(scope);
  return Atom.make((get) =>
    environmentId && sessionKey
      ? (get(sessionServersAtom(EnvironmentId.make(environmentId))).get(sessionKey) ?? NO_ITEMS)
      : NO_ITEMS,
  );
});
/**
 * The sessions with browser tabs, servers or tasks, keyed by the environment whose servers are
 * followed and the session whose detail is loaded. It changes only as a session gains or loses
 * items, so the sidebar knows which rows get controls without following their contents.
 */
export const sessionItemKeysAtom = Atom.family((scope: string) => {
  const [environmentId, taskSessionKey] = parseSessionScopeKey(scope);
  return Atom.make((get): ReadonlySet<string> => {
    const keys = new Set(get(sessionBrowserTabsAtom).keys());
    if (environmentId) {
      for (const key of get(sessionServersAtom(EnvironmentId.make(environmentId))).keys()) {
        keys.add(key);
      }
    }
    if (taskSessionKey && get(sessionTaskStepsAtom(taskSessionKey))?.length) {
      keys.add(taskSessionKey);
    }
    const previous = Option.getOrUndefined(get.self<ReadonlySet<string>>());
    return previous && previous.size === keys.size && [...keys].every((key) => previous.has(key))
      ? previous
      : keys;
  });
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
  browserTabs: readonly SessionBrowserTab[];
  servers: readonly SessionServer[];
  taskSteps: readonly SessionTaskStep[];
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

export type SidebarSessionControlsProps = Omit<
  SidebarSessionChildrenProps,
  "browserTabs" | "servers" | "taskSteps" | "collapsedGroups" | "onToggleGroup"
> & {
  inProjectFolder: boolean;
  /** The environment whose servers the sidebar follows: the open session's. */
  serverEnvironmentId: EnvironmentId | null;
  /** Set on the open session's row, whose detail the chat already loaded. */
  tasksLoaded: boolean;
};

export function SidebarSessionControls(props: SidebarSessionControlsProps) {
  const gt = useGT();
  const browserTabs = useAtomValue(sessionBrowserTabsForAtom(props.sessionKey));
  const servers = useAtomValue(
    props.serverEnvironmentId
      ? sessionServersForAtom(sessionScopeKey(props.serverEnvironmentId, props.sessionKey))
      : noItemsAtom,
  );
  const taskSteps =
    useAtomValue(props.tasksLoaded ? sessionTaskStepsAtom(props.sessionKey) : noTaskStepsAtom) ??
    NO_ITEMS;
  const nestedCount =
    props.threads.length +
    props.tasks.length +
    browserTabs.length +
    servers.length +
    taskSteps.length;
  // Nested chats open only from the chevron; opening the session itself leaves them as they were.
  const [chatsExpanded, setChatsExpanded] = useState(false);
  const [collapsedChildGroups, setCollapsedChildGroups] = useState<ReadonlySet<string>>(
    new Set(["side-chats", "subagents", "browser", "servers", "tasks", "automations"]),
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
          browserTabs={browserTabs}
          servers={servers}
          taskSteps={taskSteps}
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

const CHILD_ROW_CLASS =
  "flex h-5.5 w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-start hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";

type SessionItemRowProps = {
  rowKey: string;
  groupKey: string;
  icon: ReactNode;
  title: string;
  status: ReactNode;
  statusClassName?: string | undefined;
  /** Why the row cannot act; it stays focusable so its tooltip can say so. */
  disabledReason?: string | undefined;
  onClick?: (event: MouseEvent) => void;
};

// Each server's machine grants preview access separately, so each row reads its own.
function SessionServerRow(props: SessionItemRowProps & { environmentId: EnvironmentId }) {
  const gt = useGT();
  const { environmentId, ...row } = props;
  const canOpen = useAtomValue(previewEnvironment.open.permissionAtom(environmentId));
  return (
    <SessionItemRow
      {...row}
      disabledReason={
        canOpen
          ? undefined
          : gt`Pair this client again with preview access to control browser previews.`
      }
    />
  );
}

function SessionItemRow(props: SessionItemRowProps) {
  const content = (
    <>
      {props.icon}
      <span className="min-w-0 flex-1 truncate">{props.title}</span>
      <span className={cn("max-w-[40%] truncate", props.statusClassName)}>{props.status}</span>
    </>
  );
  return (
    <li>
      {props.onClick ? (
        <SharedTooltipTrigger
          render={
            <button
              type="button"
              data-sidebar-row={props.rowKey}
              data-sidebar-parent={props.groupKey}
              aria-disabled={props.disabledReason ? true : undefined}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={props.disabledReason ? undefined : props.onClick}
              className={cn(
                CHILD_ROW_CLASS,
                "aria-disabled:cursor-default aria-disabled:opacity-60",
              )}
            />
          }
          label={props.disabledReason}
          disabled={!props.disabledReason}
        >
          {content}
        </SharedTooltipTrigger>
      ) : (
        <div
          data-sidebar-row={props.rowKey}
          data-sidebar-parent={props.groupKey}
          tabIndex={0}
          className={cn(CHILD_ROW_CLASS, "cursor-default")}
        >
          {content}
        </div>
      )}
    </li>
  );
}

const TASK_STEP_ICON = {
  completed: <CheckIcon aria-hidden className="size-3.5 shrink-0 text-success" />,
  running: <CircleDotIcon aria-hidden className="size-3.5 shrink-0 text-primary" />,
  pending: <CircleIcon aria-hidden className="size-3.5 shrink-0 opacity-50" />,
} satisfies Record<SessionTaskStep["status"], ReactNode>;

function SidebarSessionChildren(props: SidebarSessionChildrenProps) {
  const [limits, setLimits] = useState<Readonly<Record<string, number>>>({});
  const messages = useMessages();
  useSidebarSessionFamily(props.familyMounted ? null : props.sessionKey);
  const gt = useGT();
  const navigate = useNavigate();
  const session = parseScopedThreadKey(props.sessionKey);
  const canOperatePreview = useEnvironmentScope(
    session?.environmentId ?? null,
    AuthPreviewOperateScope,
  );
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });

  const ownerTitles = new Map(
    props.threads.map((thread) => [
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      thread.title,
    ]),
  );
  const ownerTitle = (ownerKey: string) =>
    ownerKey === props.sessionKey ? null : (ownerTitles.get(ownerKey) ?? null);
  // Shows the chat first, so a browser or server opens where the user can see it.
  const show = (event: MouseEvent, ref: ScopedThreadRef) => {
    if (props.activeChildKey !== scopedThreadKey(ref)) props.onNavigate(event, ref);
  };
  const canOperatePreviewIn = (environmentId: EnvironmentId) =>
    environmentId === session?.environmentId
      ? canOperatePreview
      : readEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const openBrowserTab = (event: MouseEvent, tab: SessionBrowserTab) => {
    const owner = parseScopedThreadKey(tab.ownerKey);
    if (!owner) return;
    // A side chat's tab floats over the chat whose panel hosts it, or else over its own chat.
    const host = tab.ownerKey === props.sessionKey ? owner : rightPanelHostRef(owner);
    const shown = showPreviewTab(host, owner, tab.tabId, {
      canFloat: canOperatePreviewIn(owner.environmentId) && !tab.idle,
    });
    show(event, shown);
  };
  const openServer = async (event: MouseEvent, entry: SessionServer) => {
    if (!session) return;
    // localhost means the server's own machine, so another environment's server opens there.
    const ref =
      entry.environmentId === session.environmentId
        ? session
        : scopeThreadRef(entry.environmentId, entry.ownerThreadId);
    show(event, ref);
    const result = await openDiscoveredPort({ threadRef: ref, port: entry.server, openPreview });
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Unable to open preview`,
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
            gt`An error occurred.`,
        }),
      );
    }
  };

  const threadRow = (thread: EnvironmentThreadShell, groupKey: string) => {
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    const key = scopedThreadKey(ref);
    const active = props.activeChildKey === key;
    const Icon = thread.lineage.workflowStep
      ? ListTreeIcon
      : thread.lineage.sideChat
        ? MessageSquareIcon
        : BotIcon;
    const provider =
      props.providerEntries.get(thread.environmentId)?.get(thread.providerInstanceId)
        ?.displayName ??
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
            CHILD_ROW_CLASS,
            active && "bg-sidebar-row-selected text-sidebar-foreground",
          )}
        >
          <SharedTooltipTrigger render={<span className="shrink-0" />} label={provider}>
            <Icon aria-hidden className="size-3.5" />
            <span className="sr-only">{provider}</span>
          </SharedTooltipTrigger>
          <span className="min-w-0 flex-1 truncate">{thread.title}</span>
          <span className={cn("max-w-[33%] truncate", pill?.colorClass)}>{status}</span>
        </button>
      </li>
    );
  };

  const sideChats = props.threads.filter((thread) => thread.lineage.sideChat);
  const subagents = props.threads.filter((thread) => !thread.lineage.sideChat);
  const doneSteps = props.taskSteps.filter((step) => step.status === "completed").length;
  const groups: {
    id: string;
    label: string;
    count: number;
    badge?: string | undefined;
    badgeClassName?: string | undefined;
    rows: (groupKey: string, limit: number) => ReactNode;
  }[] = [
    {
      id: "side-chats",
      label: gt`Side chats`,
      count: sideChats.length,
      rows: (groupKey, limit) =>
        sideChats.slice(0, limit).map((thread) => threadRow(thread, groupKey)),
    },
    {
      id: "subagents",
      label: gt`Subagents`,
      count: subagents.length,
      rows: (groupKey, limit) =>
        subagents.slice(0, limit).map((thread) => threadRow(thread, groupKey)),
    },
    {
      id: "browser",
      label: gt`Browser`,
      count: props.browserTabs.length,
      rows: (groupKey, limit) =>
        session &&
        props.browserTabs
          .slice(0, limit)
          .map((tab) => (
            <SessionItemRow
              key={`${tab.ownerKey}:${tab.tabId}`}
              rowKey={`${groupKey}:${tab.ownerKey}:${tab.tabId}`}
              groupKey={groupKey}
              icon={<GlobeIcon aria-hidden className="size-3.5 shrink-0" />}
              title={tab.title ?? gt`Browser`}
              status={[
                tab.agent ? gt({ context: "an agent controls this browser tab" })`Agent` : null,
                ownerTitle(tab.ownerKey),
              ]
                .filter(Boolean)
                .join(" · ")}
              onClick={(event) => openBrowserTab(event, tab)}
            />
          )),
    },
    {
      id: "servers",
      label: gt({ context: "thread details section: running dev servers" })`Servers`,
      count: props.servers.length,
      rows: (groupKey, limit) =>
        session &&
        props.servers.slice(0, limit).map((entry) => {
          const { server } = entry;
          const name = server.processName ?? gt({ context: "a running dev server" })`Server`;
          const ownerKey = scopedThreadKey(
            scopeThreadRef(entry.environmentId, entry.ownerThreadId),
          );
          return (
            <SessionServerRow
              key={`${entry.environmentId}:${server.pid}:${server.port}`}
              environmentId={entry.environmentId}
              rowKey={`${groupKey}:${entry.environmentId}:${server.pid}:${server.port}`}
              groupKey={groupKey}
              icon={<ServerIcon aria-hidden className="size-3.5 shrink-0" />}
              title={gt({
                context: "a dev server's name and address",
              })`${{ name }} · localhost:${{ port: server.port }}`}
              status={[
                server.terminal === null
                  ? gt({ context: "who started a dev server" })`Agent`
                  : gt({ context: "who started a dev server" })`Terminal`,
                ownerTitle(ownerKey),
              ]
                .filter(Boolean)
                .join(" · ")}
              onClick={(event) => void openServer(event, entry)}
            />
          );
        }),
    },
    {
      id: "tasks",
      label: gt`Tasks`,
      count: props.taskSteps.length,
      badge: `${doneSteps}/${props.taskSteps.length}`,
      badgeClassName: doneSteps === props.taskSteps.length ? "text-success-foreground" : undefined,
      rows: (groupKey, limit) =>
        props.taskSteps
          .slice(0, limit)
          .map((step) => (
            <SessionItemRow
              key={step.id}
              rowKey={`${groupKey}:${step.id}`}
              groupKey={groupKey}
              icon={TASK_STEP_ICON[step.status]}
              title={step.text}
              status={messages(TASK_STEP_STATUS_LABEL[step.status])}
              statusClassName={step.status === "running" ? "text-primary" : undefined}
            />
          )),
    },
    {
      id: "automations",
      label: gt`Automations`,
      count: props.tasks.length,
      rows: (groupKey, limit) =>
        props.tasks.slice(0, limit).map((task) => (
          <SessionItemRow
            key={task.id}
            rowKey={`${groupKey}:task:${task.id}`}
            groupKey={groupKey}
            icon={<CalendarClockIcon aria-hidden className="size-3.5 shrink-0" />}
            title={task.title}
            status={
              task.blockedByPolicy ??
              (task.enabled ? (
                task.nextRunAt ? (
                  <ScheduledRelativeLabel value={task.nextRunAt} />
                ) : null
              ) : (
                <T context="automation state">paused</T>
              ))
            }
            onClick={() =>
              session &&
              void navigate({
                to: "/settings/scheduled-tasks",
                search: { environmentId: session.environmentId, taskId: task.id },
              })
            }
          />
        )),
    },
  ];
  return (
    <div className="ms-4.5 min-w-0 border-s border-sidebar-border ps-1 text-xs text-sidebar-muted-foreground">
      <ul>
        {groups.map((group) => {
          if (!group.count) return null;
          const limit = limits[group.id] ?? PAGE_SIZE;
          const more = Math.min(PAGE_SIZE, group.count - limit);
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
                <span
                  className={cn(
                    "text-2xs tabular-nums text-sidebar-muted-foreground/70",
                    group.badgeClassName,
                  )}
                >
                  {group.badge ?? group.count}
                </span>
              </button>
              {expanded ? (
                <ul className="ms-2.5 border-s border-sidebar-border ps-1">
                  {group.rows(groupKey, limit)}
                  {more > 0 ? (
                    <li>
                      <button
                        type="button"
                        data-sidebar-row={`${groupKey}:more`}
                        data-sidebar-parent={groupKey}
                        onPointerDown={(event) => event.stopPropagation()}
                        className={CHILD_ROW_CLASS}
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
