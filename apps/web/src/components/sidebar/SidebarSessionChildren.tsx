import { useAtomMount, useAtomValue } from "@effect/atom-react";
import {
  parseScopedThreadKey,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { arrayElementsEqual } from "@t3tools/client-runtime/state/entities";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  resolveSettledThreadTimestamp,
  resolveThreadActivityTimestamp,
} from "@t3tools/client-runtime/state/thread-sort";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Option from "effect/Option";
import { T, useGT, useMessages, Var } from "gt-react";
import { useNavigate } from "@tanstack/react-router";
import {
  BanIcon,
  BotIcon,
  CalendarClockIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleDotIcon,
  CircleIcon,
  GlobeIcon,
  ListTodoIcon,
  type LucideIcon,
  MessageSquareIcon,
  MessagesSquareIcon,
  PauseIcon,
  ServerIcon,
  TerminalIcon,
} from "lucide-react";
import { serverEnvironment } from "~/state/server";
import { environmentSummaries } from "~/state/presentation";
import { ScheduledRelativeLabel } from "../settings/ScheduledRelativeLabel";
import { use, useState, type MouseEvent, type ReactNode, type SyntheticEvent } from "react";

import { openContextMenuFromKeyboard } from "~/contextMenuSource";
import { type ThreadMenuPlace, useSideChatMenu } from "~/hooks/useThreadActionMenu";
import { cn } from "~/lib/utils";
import { rightPanelHostRef } from "~/rightPanelStore";
import { activePreviewSessionsAtom } from "~/previewStateStore";
import { findLatestTaskList } from "~/session-logic";
import { previewEnvironment } from "~/state/preview";
import { readEnvironmentScope, useEnvironmentScope } from "~/state/session";
import { environmentThreadDetails, environmentThreadShells, threadFamilies } from "~/state/threads";
import { useAtomCommand } from "~/state/use-atom-command";
import { textDirection } from "~/textDirection";
import { useUiStateStore } from "~/uiStateStore";
import { TASK_STEP_STATUS_LABEL } from "../chat/ThreadDetailsTasks";
import { startSidebarChatDrag } from "../chat/threadContextDrag";
import { SESSION_ROW_START, type SessionRowPlace } from "./sessionRowStart";
import { SECTION_SEPARATOR_CLASS_NAME, SidebarSectionLine } from "./SidebarSectionLine";
import { threadRelationshipStatusLabel } from "../chat/ThreadRelationshipIcon";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { ThreadHoverCard, ThreadHoverCardTrigger } from "../ThreadHoverCard";
import { openDiscoveredPort } from "../preview/openDiscoveredPort";
import { showPreviewTab } from "../preview/showPreviewPopup";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { resolveSidebarStatusDot, SidebarRowEnd } from "./SidebarStatusDot";
import { ThreadTitleInput } from "../ThreadTitleInput";
import { ThreadSectionsContext } from "./threadSectionsContext";
import {
  RelativeTimeLabel,
  resolveSidebarThreadStatus,
  type SidebarProviderEntry,
  SidebarRowTime,
} from "./SidebarThreadRow";
import {
  deriveSessionBrowserTabs,
  deriveSessionServers,
  deriveSidebarSessionChildren,
  groupSessionThreads,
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
  place: SessionRowPlace;
  sectionThreadCount: number;
  /** The section that lists the open thread, and that thread. */
  sectionReveal: string | null;
  sectionRevealKey: string | null;
};

export function SidebarSessionFamily({ sessionKey }: { sessionKey: string | null }) {
  useSidebarSessionFamily(sessionKey);
  return null;
}

export type SidebarSessionControlsProps = Omit<
  SidebarSessionChildrenProps,
  "browserTabs" | "servers" | "taskSteps" | "collapsedGroups" | "onToggleGroup"
> & {
  /** The environment whose servers the sidebar follows: the open session's. */
  serverEnvironmentId: EnvironmentId | null;
  /** Set on the open session's row, whose detail the chat already loaded. */
  tasksLoaded: boolean;
  /** Whether a session with threads in sections starts open. */
  startsOpen: boolean;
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
    props.sectionThreadCount +
    props.threads.length +
    props.tasks.length +
    browserTabs.length +
    servers.length +
    taskSteps.length;
  // Nested chats open only from the chevron; opening the session itself leaves them as they were.
  // Threads in sections are listed nowhere else, so a session that has some starts open.
  const [expandedChoice, setChatsExpanded] = useState<boolean | null>(null);
  const chatsExpanded = expandedChoice ?? (props.startsOpen && props.sectionThreadCount > 0);
  const [collapsedChildGroups, setCollapsedChildGroups] = useState<ReadonlySet<string>>(
    new Set(["side-chats", "subagents", "browser", "servers", "tasks", "automations"]),
  );
  const { sectionReveal, sectionRevealKey } = props;
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  if (revealedKey !== sectionRevealKey) {
    setRevealedKey(sectionRevealKey);
    if (sectionReveal !== null) {
      setChatsExpanded(true);
      setCollapsedChildGroups(
        (previous) =>
          new Set([...previous].filter((id) => id !== labelledSectionId(sectionReveal))),
      );
    }
  }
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
              "group/arrow absolute top-0 flex h-7 w-6 cursor-pointer items-center text-secondary-label outline-none hover:text-sidebar-foreground",
              SESSION_ROW_START[props.place].arrow,
            )}
          />
        }
        label={chatsLabel}
      >
        <ChevronRightIcon
          aria-hidden
          className={cn(
            // The hover and focus marks stay on the arrow: the click area reaches over the line.
            "size-3.5 shrink-0 rounded-sm transition-transform group-hover/arrow:bg-sidebar-row-hover group-focus-visible/arrow:ring-2 group-focus-visible/arrow:ring-inset group-focus-visible/arrow:ring-ring",
            chatsExpanded && "rotate-90",
          )}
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

const labelledSectionId = (name: string) => `section:${name}`;

const threadRowKey = (thread: EnvironmentThreadShell) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

const CHILD_ROW_CLASS =
  "relative flex w-full cursor-pointer items-start gap-2 rounded-md py-1.25 ps-7.5 pe-2.5 text-start text-sidebar-foreground outline-none select-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
const CHILD_TITLE_CLASS = "line-clamp-2 min-w-0 flex-1 break-words";

type SessionItemRowProps = {
  rowKey: string;
  groupKey: string;
  icon?: ReactNode;
  title: string;
  status: ReactNode;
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
      <span className={CHILD_TITLE_CLASS} dir={textDirection(props.title)}>
        {props.title}
      </span>
      {props.status ? (
        <span className="max-w-[40%] shrink-0 truncate text-xs leading-4.5 text-secondary-label">
          {props.status}
        </span>
      ) : null}
    </>
  );
  return (
    <>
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
    </>
  );
}

const stopPropagation = (event: SyntheticEvent) => event.stopPropagation();
// A nested session row takes its own drags and file drops; the row around it must not take them too.
const KEEPS_OWN_DRAGS = {
  onPointerDown: stopPropagation,
  onDragEnter: stopPropagation,
  onDragOver: stopPropagation,
  onDragLeave: stopPropagation,
  onDrop: stopPropagation,
};

function LabelledSections(props: {
  sessionKey: string;
  revealKey: string | null;
  sectionProps: (id: string) => {
    sessionKey: string;
    sectionKey: string;
    expanded: boolean;
    onToggle: () => void;
  };
}) {
  const { sectionsOf, renderThread } = use(ThreadSectionsContext);
  return sectionsOf(props.sessionKey).map((section) => (
    <SessionSection
      key={section.name}
      {...props.sectionProps(labelledSectionId(section.name))}
      icon={MessagesSquareIcon}
      label={section.name}
      items={section.open}
      settledItems={section.settled}
      drawsOwnLine
      revealKey={props.revealKey}
      itemKey={threadRowKey}
      renderItem={(thread, parentRowId) => (
        <ul role="presentation" {...KEEPS_OWN_DRAGS}>
          {renderThread(thread, parentRowId)}
        </ul>
      )}
    />
  ));
}

const TASK_STEP_ICON = {
  completed: <CheckIcon aria-hidden className="size-3.5 text-success" />,
  running: <CircleDotIcon aria-hidden className="size-3.5 text-primary" />,
  pending: <CircleIcon aria-hidden className="size-3.5 opacity-50" />,
} satisfies Record<SessionTaskStep["status"], ReactNode>;

const TASK_STEP_PLACE = <span className="absolute start-4 top-1.75 inline-flex" />;

/** A state at the end of a row: an icon, with its words in the hint and for screen readers. */
function RowState(props: { icon: LucideIcon; label: string }) {
  return (
    <SharedTooltipTrigger render={<span className="flex h-4.5 items-center" />} label={props.label}>
      <props.icon aria-hidden className="size-3.5" />
      <span className="sr-only">{props.label}</span>
    </SharedTooltipTrigger>
  );
}

/** A side chat or subagent: the same title, dot and time as a session's own row. */
function SessionThreadRow(props: {
  thread: EnvironmentThreadShell;
  groupKey: string;
  active: boolean;
  provider: SidebarProviderEntry | null;
  onNavigate: SidebarSessionChildrenProps["onNavigate"];
  onContextMenu:
    | ((ref: ScopedThreadRef, event: MouseEvent, place: ThreadMenuPlace) => void)
    | undefined;
}) {
  const { thread, provider } = props;
  const gt = useGT();
  const messages = useMessages();
  const ref = scopeThreadRef(thread.environmentId, thread.id);
  const key = scopedThreadKey(ref);
  const localLastVisitedAt = useUiStateStore((state) => state.threadLastVisitedAtById[key]);
  const { status, isUnread, topStatus } = resolveSidebarThreadStatus(
    thread,
    resolveThreadLastVisitedAt(thread.lastVisitedAt, localLastVisitedAt),
    null,
    gt,
  );
  const statusLabel =
    topStatus?.label ??
    threadRelationshipStatusLabel(
      thread.source.activityRunStatus ?? thread.source.status ?? "idle",
      messages,
    );
  const providerLabel =
    provider?.displayName ?? thread.runtime?.providerName ?? thread.providerInstanceId;
  const [renaming, setRenaming] = useState(false);
  const dot = resolveSidebarStatusDot(status, isUnread);
  if (renaming) {
    return (
      <div className={CHILD_ROW_CLASS} onPointerDown={stopPropagation}>
        <ThreadTitleInput threadRef={ref} title={thread.title} onDone={() => setRenaming(false)} />
        <SidebarRowEnd dot={dot} />
      </div>
    );
  }
  return (
    <ThreadHoverCardTrigger
      card={
        <ThreadHoverCard title={thread.title}>
          <div>{statusLabel}</div>
          <div>{providerLabel}</div>
        </ThreadHoverCard>
      }
      render={
        <button
          type="button"
          aria-label={[thread.title, statusLabel, providerLabel].join(", ")}
          aria-current={props.active ? "page" : undefined}
          data-sidebar-row={key}
          data-sidebar-parent={props.groupKey}
          onPointerDown={(event) => {
            event.stopPropagation();
            startSidebarChatDrag(event.nativeEvent, ref, thread.title);
          }}
          onClick={(event) => props.onNavigate(event, ref)}
          onDoubleClick={(event) => props.onNavigate(event, ref)}
          onAuxClick={(event) => props.onNavigate(event, ref)}
          onContextMenu={(event) =>
            props.onContextMenu?.(ref, event, { onStartRename: () => setRenaming(true) })
          }
          onKeyDown={props.onContextMenu ? openContextMenuFromKeyboard : undefined}
          className={cn(CHILD_ROW_CLASS, props.active && "bg-sidebar-row-selected")}
        />
      }
    >
      <span className={CHILD_TITLE_CLASS} dir={textDirection(thread.title)}>
        {thread.title}
      </span>
      <SidebarRowTime dot={dot}>
        <RelativeTimeLabel
          timestamp={
            thread.settledOverride === "settled"
              ? resolveSettledThreadTimestamp(thread)
              : resolveThreadActivityTimestamp(thread)
          }
        />
      </SidebarRowTime>
    </ThreadHoverCardTrigger>
  );
}

/** Rows a page at a time, so a long list mounts only what the user asked to see. */
function SessionSectionRows<A>(props: {
  parentKey: string;
  items: readonly A[];
  /** Its rows are session rows, which bring their line and separator along. */
  drawsOwnLine?: boolean | undefined;
  /** An item the list mounts wherever it stands. */
  revealKey?: string | null | undefined;
  itemKey: (item: A) => string;
  renderItem: (item: A, parentKey: string) => ReactNode;
}) {
  const gt = useGT();
  const { parentKey, items, revealKey = null } = props;
  const [pagedLimit, setLimit] = useState(PAGE_SIZE);
  const revealIndex =
    revealKey === null ? -1 : items.findIndex((item) => props.itemKey(item) === revealKey);
  const limit = Math.max(pagedLimit, revealIndex + 1);
  const more = Math.min(PAGE_SIZE, items.length - limit);
  return (
    <>
      {items.slice(0, limit).map((item) => (
        <li
          key={props.itemKey(item)}
          className={props.drawsOwnLine ? "-ms-px" : SECTION_ITEM_CLASS}
        >
          {props.drawsOwnLine ? null : <SidebarSectionLine />}
          {props.renderItem(item, parentKey)}
        </li>
      ))}
      {more > 0 ? (
        <li className={SECTION_ITEM_CLASS}>
          <SidebarSectionLine />
          <button
            type="button"
            data-sidebar-row={`${parentKey}:more`}
            data-sidebar-parent={parentKey}
            onPointerDown={(event) => event.stopPropagation()}
            className={cn(CHILD_ROW_CLASS, "text-sidebar-muted-foreground")}
            onClick={() => setLimit(limit + PAGE_SIZE)}
          >{gt`Show ${{ count: more }} more`}</button>
        </li>
      ) : null}
    </>
  );
}

// Over the line beside it, so that a level is as far in as in the list itself.
const SECTION_ITEM_CLASS = cn("-ms-px", SECTION_SEPARATOR_CLASS_NAME);

/** One heading under a session with its rows, and the settled ones folded into a last line. */
function SessionSection<A>(props: {
  sessionKey: string;
  sectionKey: string;
  icon: LucideIcon;
  label: string;
  items: readonly A[];
  settledItems?: readonly A[];
  badge?: string | undefined;
  badgeClassName?: string | undefined;
  expanded: boolean;
  onToggle: () => void;
  /** Its rows are session rows, which bring their line and separator along. */
  drawsOwnLine?: boolean | undefined;
  revealKey?: string | null | undefined;
  itemKey: (item: A) => string;
  renderItem: (item: A, parentKey: string) => ReactNode;
}) {
  const { icon: Icon, sectionKey, items, settledItems = NO_ITEMS, expanded } = props;
  const { revealKey = null } = props;
  const [settledOpen, setSettledOpen] = useState(false);
  const [revealedKey, setRevealedKey] = useState<string | null>(null);
  if (revealedKey !== revealKey) {
    setRevealedKey(revealKey);
    if (revealKey !== null && settledItems.some((item) => props.itemKey(item) === revealKey))
      setSettledOpen(true);
  }
  if (items.length + settledItems.length === 0) return null;
  const settledKey = `${sectionKey}:settled`;
  const count = props.badge ?? (items.length > 0 ? items.length : null);
  return (
    <li>
      <button
        type="button"
        data-sidebar-row={sectionKey}
        data-sidebar-parent={props.sessionKey}
        aria-expanded={expanded}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={props.onToggle}
        className="flex w-full cursor-pointer items-center gap-1.5 rounded-md ps-1 pe-1.5 py-1 text-start text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <ChevronRightIcon
          aria-hidden
          className={cn("size-3.5 shrink-0", expanded && "rotate-90")}
        />
        <Icon aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">{props.label}</span>
        {count === null ? null : (
          <span className={cn("text-xs tabular-nums", props.badgeClassName)}>{count}</span>
        )}
      </button>
      {expanded ? (
        <ul>
          <SessionSectionRows
            parentKey={sectionKey}
            items={items}
            drawsOwnLine={props.drawsOwnLine}
            revealKey={revealKey}
            itemKey={props.itemKey}
            renderItem={props.renderItem}
          />
          {settledItems.length > 0 ? (
            <li className={SECTION_ITEM_CLASS}>
              <SidebarSectionLine />
              <button
                type="button"
                data-sidebar-row={settledKey}
                data-sidebar-parent={sectionKey}
                aria-expanded={settledOpen}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() => setSettledOpen(!settledOpen)}
                className={cn(CHILD_ROW_CLASS, "text-sidebar-muted-foreground")}
              >
                <ChevronRightIcon
                  aria-hidden
                  className={cn("absolute start-4 top-1.75 size-3.5", settledOpen && "rotate-90")}
                />
                <T>
                  Settled <Var>{settledItems.length}</Var>
                </T>
              </button>
            </li>
          ) : null}
          {settledOpen ? (
            <SessionSectionRows
              parentKey={settledKey}
              items={settledItems}
              drawsOwnLine={props.drawsOwnLine}
              revealKey={revealKey}
              itemKey={props.itemKey}
              renderItem={props.renderItem}
            />
          ) : null}
        </ul>
      ) : null}
    </li>
  );
}

function SidebarSessionChildren(props: SidebarSessionChildrenProps) {
  const messages = useMessages();
  const { openSideChatMenu } = useSideChatMenu();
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

  const threadRow = (thread: EnvironmentThreadShell, groupKey: string) => (
    <SessionThreadRow
      thread={thread}
      groupKey={groupKey}
      active={props.activeChildKey === threadRowKey(thread)}
      provider={
        props.providerEntries.get(thread.environmentId)?.get(thread.providerInstanceId) ?? null
      }
      onNavigate={props.onNavigate}
      onContextMenu={thread.lineage.sideChat ? openSideChatMenu : undefined}
    />
  );
  const sectionProps = (id: string) => ({
    sessionKey: props.sessionKey,
    sectionKey: `${props.sessionKey}:group:${id}`,
    expanded: !props.collapsedGroups.has(id),
    onToggle: () => props.onToggleGroup(id),
  });
  const { sideChats, subagents } = groupSessionThreads(props.threads);
  const doneSteps = props.taskSteps.filter((step) => step.status === "completed").length;
  return (
    <div
      className={cn(
        "mb-1 min-w-0 border-s border-sidebar-border text-sm leading-4.5 text-sidebar-foreground",
        // Under the middle of the session's own arrow.
        SESSION_ROW_START[props.place].items,
      )}
    >
      <ul>
        {props.sectionThreadCount > 0 ? (
          <LabelledSections
            sessionKey={props.sessionKey}
            revealKey={props.sectionRevealKey}
            sectionProps={sectionProps}
          />
        ) : null}
        <SessionSection
          {...sectionProps("side-chats")}
          icon={MessageSquareIcon}
          label={gt`Side chats`}
          items={sideChats.open}
          settledItems={sideChats.settled}
          itemKey={threadRowKey}
          renderItem={threadRow}
        />
        <SessionSection
          {...sectionProps("subagents")}
          icon={BotIcon}
          label={gt`Subagents`}
          items={subagents.open}
          settledItems={subagents.settled}
          itemKey={threadRowKey}
          renderItem={threadRow}
        />
        <SessionSection
          {...sectionProps("browser")}
          icon={GlobeIcon}
          label={gt`Browser`}
          items={props.browserTabs}
          itemKey={(tab) => `${tab.ownerKey}:${tab.tabId}`}
          renderItem={(tab, groupKey) => (
            <SessionItemRow
              rowKey={`${groupKey}:${tab.ownerKey}:${tab.tabId}`}
              groupKey={groupKey}
              title={tab.title ?? gt`Browser`}
              status={
                tab.agent || ownerTitle(tab.ownerKey) !== null ? (
                  <RowState
                    icon={tab.agent ? BotIcon : MessageSquareIcon}
                    label={[
                      tab.agent
                        ? gt({ context: "an agent controls this browser tab" })`Agent`
                        : null,
                      ownerTitle(tab.ownerKey),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  />
                ) : null
              }
              onClick={(event) => openBrowserTab(event, tab)}
            />
          )}
        />
        <SessionSection
          {...sectionProps("servers")}
          icon={ServerIcon}
          label={gt({ context: "thread details section: running dev servers" })`Servers`}
          items={props.servers}
          itemKey={({ environmentId, server }) => `${environmentId}:${server.pid}:${server.port}`}
          renderItem={(entry, groupKey) => {
            const { server } = entry;
            const name = server.processName ?? gt({ context: "a running dev server" })`Server`;
            const ownerKey = scopedThreadKey(
              scopeThreadRef(entry.environmentId, entry.ownerThreadId),
            );
            return (
              <SessionServerRow
                environmentId={entry.environmentId}
                rowKey={`${groupKey}:${entry.environmentId}:${server.pid}:${server.port}`}
                groupKey={groupKey}
                title={gt({
                  context: "a dev server's name and address",
                })`${{ name }} · localhost:${{ port: server.port }}`}
                status={
                  <RowState
                    icon={server.terminal === null ? BotIcon : TerminalIcon}
                    label={[
                      server.terminal === null
                        ? gt({ context: "who started a dev server" })`Agent`
                        : gt({ context: "who started a dev server" })`Terminal`,
                      ownerTitle(ownerKey),
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  />
                }
                onClick={(event) => void openServer(event, entry)}
              />
            );
          }}
        />
        <SessionSection
          {...sectionProps("tasks")}
          icon={ListTodoIcon}
          label={gt`Tasks`}
          items={props.taskSteps}
          badge={`${doneSteps}/${props.taskSteps.length}`}
          badgeClassName={
            doneSteps === props.taskSteps.length ? "text-success-foreground" : undefined
          }
          itemKey={(step) => step.id}
          renderItem={(step, groupKey) => (
            <SessionItemRow
              rowKey={`${groupKey}:${step.id}`}
              groupKey={groupKey}
              icon={
                <SharedTooltipTrigger
                  render={TASK_STEP_PLACE}
                  label={messages(TASK_STEP_STATUS_LABEL[step.status])}
                >
                  {TASK_STEP_ICON[step.status]}
                  <span className="sr-only">{messages(TASK_STEP_STATUS_LABEL[step.status])}</span>
                </SharedTooltipTrigger>
              }
              title={step.text}
              status={null}
            />
          )}
        />
        <SessionSection
          {...sectionProps("automations")}
          icon={CalendarClockIcon}
          label={gt`Automations`}
          items={props.tasks}
          itemKey={(task) => task.id}
          renderItem={(task, groupKey) => (
            <SessionItemRow
              rowKey={`${groupKey}:task:${task.id}`}
              groupKey={groupKey}
              title={task.title}
              status={
                task.blockedByPolicy !== undefined ? (
                  <RowState icon={BanIcon} label={task.blockedByPolicy} />
                ) : !task.enabled ? (
                  <RowState
                    icon={PauseIcon}
                    label={
                      task.pausedWhileSettled === true
                        ? gt({ context: "automation state" })`paused while the thread is settled`
                        : gt({ context: "automation state" })`paused`
                    }
                  />
                ) : task.nextRunAt ? (
                  <ScheduledRelativeLabel value={task.nextRunAt} />
                ) : null
              }
              onClick={() =>
                session &&
                void navigate({
                  to: "/settings/scheduled-tasks",
                  search: { environmentId: session.environmentId, taskId: task.id },
                })
              }
            />
          )}
        />
      </ul>
    </div>
  );
}
