import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { selectProjectGroupingSettings } from "@t3tools/client-runtime/state/project-grouping";
import { presentThreadShell, scopeProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, useMessages } from "gt-react";
import { AlarmClockIcon, ArchiveIcon, ChevronDownIcon, CheckIcon, EyeOffIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { ARCHIVE_ACTIONS, useArchivedThreadActions } from "../../hooks/useArchivedThreadActions";
import { useClientSettings } from "../../hooks/useSettings";
import { useArchivedThreadSnapshots } from "../../lib/archivedThreadsState";
import { cn } from "../../lib/utils";
import { buildSidebarProjectSnapshots } from "../../sidebarProjectGrouping";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { ProjectFavicon } from "../ProjectFavicon";
import { RelativeTime } from "../RelativeTime";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import {
  sessionShelfFolders,
  type SessionShelf,
  type useSessionShelfPreferences,
} from "./sessionShelves";
import { useProjects } from "../../state/entities";

export type SessionShelfPreferences = ReturnType<typeof useSessionShelfPreferences>;
type Preferences = SessionShelfPreferences;
type Folder = ReturnType<typeof sessionShelfFolders>[number];
type ArchiveScope = {
  environmentIds: readonly EnvironmentId[];
  scopedProjectKeys: ReadonlySet<string> | null;
  environmentLabels: ReadonlyMap<EnvironmentId, string>;
};
const icons = {
  hidden: EyeOffIcon,
  snoozed: AlarmClockIcon,
  settled: CheckIcon,
  archive: ArchiveIcon,
};

export function SessionShelfBar(props: {
  /** `hidden` is a workspace's own, so it needs a `label`. */
  shelf: SessionShelf | "hidden";
  label?: string;
  preferences: Preferences;
  count: number | null;
  expanded: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  const { shelf, preferences, expanded, count } = props;
  const Icon = icons[shelf];
  return (
    <div className="flex min-h-7 flex-col border-t border-sidebar-border">
      <button
        type="button"
        data-sidebar-row={`shelf:${shelf}`}
        data-testid={`sidebar-${shelf}-shelf-toggle`}
        aria-expanded={expanded}
        onClick={props.onToggle}
        onContextMenu={preferences.onContextMenu}
        className="flex h-[calc(1.75rem-1px)] shrink-0 cursor-pointer items-center gap-1.5 px-1.5 text-xs text-sidebar-foreground outline-none hover:bg-sidebar-row-hover focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <Icon aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-start">
          {props.label ?? (shelf === "hidden" ? null : preferences.labels[shelf])}
        </span>
        {count === null ? null : (
          <span className="text-2xs tabular-nums text-sidebar-muted-foreground">{count}</span>
        )}
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-2.5 shrink-0 text-sidebar-muted-foreground",
            !expanded && "-rotate-90",
          )}
        />
      </button>
      {expanded ? (
        <ul
          role="presentation"
          className="min-h-0 overflow-x-hidden overflow-y-auto overscroll-contain [overflow-anchor:none]"
        >
          {count === 0 ? (
            <li className="px-5 py-1 text-xs text-sidebar-muted-foreground">
              <T>No threads yet</T>
            </li>
          ) : (
            props.children
          )}
        </ul>
      ) : null}
    </div>
  );
}

function ShelfFolder(props: {
  shelf: SessionShelf;
  folder: Folder;
  preferences: Preferences;
  children: ReactNode;
}) {
  const { rowId, group, collapsed, count } = props.folder;
  return (
    <>
      <li>
        <button
          type="button"
          data-sidebar-row={rowId}
          data-sidebar-parent={`shelf:${props.shelf}`}
          aria-expanded={!collapsed}
          onClick={() => props.preferences.toggleFolder(rowId)}
          className="flex h-6 w-full cursor-pointer items-center gap-1 px-0.5 text-xs outline-none hover:bg-sidebar-row-hover focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <ChevronDownIcon
            aria-hidden
            className={cn(
              "size-3 shrink-0 text-sidebar-muted-foreground",
              collapsed && "-rotate-90",
            )}
          />
          <ProjectFavicon project={group} className="size-4 shrink-0" defer />
          <span className="min-w-0 flex-1 truncate text-start font-medium" dir="auto">
            {group.displayName}
          </span>
          <span className="pe-1 text-2xs tabular-nums text-sidebar-muted-foreground">{count}</span>
        </button>
      </li>
      {collapsed ? null : props.children}
    </>
  );
}

const archivePageSize = 30;

function ArchiveFolder(props: {
  folder: Folder;
  preferences: Preferences;
  environmentLabels: ArchiveScope["environmentLabels"];
  actions: ReturnType<typeof useArchivedThreadActions>;
}) {
  const { folder, actions, environmentLabels } = props;
  const m = useMessages();
  const [limit, setLimit] = useState(archivePageSize);
  return (
    <ShelfFolder preferences={props.preferences} folder={folder} shelf="archive">
      {folder.threads.slice(0, limit).map((thread) => {
        const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
        const label =
          environmentLabels.size > 1 ? environmentLabels.get(thread.environmentId) : null;
        return (
          <li
            key={key}
            onContextMenu={(event) => {
              event.preventDefault();
              void actions.handleContextMenu(
                thread,
                { x: event.clientX, y: event.clientY },
                contextMenuSourceOf(event),
              );
            }}
            className="group/archive flex items-center gap-1 ps-5 pe-1 hover:bg-sidebar-row-hover focus-within:bg-sidebar-row-hover"
          >
            <button
              type="button"
              data-sidebar-row={key}
              data-sidebar-parent={folder.rowId}
              aria-haspopup="menu"
              disabled={actions.pendingKeys.has(key)}
              onClick={(event) => {
                const rect = event.currentTarget.getBoundingClientRect();
                void actions.handleContextMenu(
                  thread,
                  { x: rect.left, y: rect.bottom },
                  contextMenuSourceOf(event),
                );
              }}
              className="flex min-w-0 flex-1 cursor-pointer select-none flex-col py-1 text-start text-xs outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <span className="line-clamp-2 w-full font-medium wrap-anywhere" dir="auto">
                {thread.title}
              </span>
              <span className="w-full truncate text-2xs text-sidebar-muted-foreground">
                {label ? `${label} · ` : null}
                <RelativeTime timestamp={thread.archivedAt ?? thread.createdAt} />
              </span>
            </button>
            <span className="flex opacity-0 group-hover/archive:opacity-100 group-focus-within/archive:opacity-100 pointer-coarse:opacity-100">
              {ARCHIVE_ACTIONS.map(({ action, label, threadLabel, Icon }) => (
                <SharedTooltipTrigger
                  key={action}
                  label={m(label)}
                  render={
                    <Button
                      data-sidebar-action-for={key}
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={m(threadLabel({ title: thread.title }))}
                      disabled={actions.pendingKeys.has(key)}
                      onClick={() => void actions.handleThreadAction(action, thread)}
                    />
                  }
                >
                  <Icon aria-hidden />
                </SharedTooltipTrigger>
              ))}
            </span>
          </li>
        );
      })}
      {folder.threads.length > limit ? (
        <li>
          <button
            type="button"
            className="h-6 w-full cursor-pointer text-xs text-sidebar-muted-foreground hover:bg-sidebar-row-hover"
            data-sidebar-row={`${folder.rowId}:more`}
            data-sidebar-parent={folder.rowId}
            onClick={() => setLimit((value) => value + archivePageSize)}
          >
            <T>Show more</T>
          </button>
        </li>
      ) : null}
    </ShelfFolder>
  );
}

function useArchiveFolders(
  { environmentIds, scopedProjectKeys, environmentLabels }: ArchiveScope,
  expanded: boolean | null,
  collapsed: Preferences["collapsed"],
) {
  const resolve = useMessages();
  const settings = useClientSettings(selectProjectGroupingSettings);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const listedProjects = useProjects();
  // A count needs the entire archive. Subscribe on first open and keep the count up to date after that.
  const { snapshots, isLoading, error, refresh } = useArchivedThreadSnapshots(
    expanded === null ? [] : environmentIds,
  );
  const pages = snapshots.map(({ environmentId, snapshot }) => ({
    environmentId,
    threads:
      scopedProjectKeys === null
        ? snapshot.threads
        : snapshot.threads.filter((thread) =>
            scopedProjectKeys?.has(`${environmentId}:${thread.projectId}`),
          ),
  }));
  const count = pages.reduce((total, page) => total + page.threads.length, 0);
  const folders = expanded
    ? sessionShelfFolders(
        "archive",
        buildSidebarProjectSnapshots(
          {
            projects: snapshots.flatMap(({ environmentId, snapshot }) =>
              snapshot.projects.map((project) => scopeProject(environmentId, project)),
            ),
            knownProjects: listedProjects,
            settings,
            primaryEnvironmentId,
            groupScratchProjects: true,
            resolveEnvironmentLabel: (id) => environmentLabels.get(id) ?? null,
          },
          resolve,
        ),
        pages.flatMap(({ environmentId, threads }) =>
          threads.map((thread) => presentThreadShell(environmentId, thread)),
        ),
        collapsed,
      )
    : [];
  return { folders, count, isLoading, error, refresh };
}

function ArchiveShelf({ preferences, scope }: { preferences: Preferences; scope: ArchiveScope }) {
  const gt = useGT();
  const [expanded, setExpanded] = useState<boolean | null>(null);
  const { folders, count, isLoading, error, refresh } = useArchiveFolders(
    scope,
    expanded,
    preferences.collapsed,
  );
  const actions = useArchivedThreadActions(refresh);
  return (
    <SessionShelfBar
      shelf="archive"
      expanded={!!expanded}
      preferences={preferences}
      count={expanded === null || isLoading || error ? null : count}
      onToggle={() => setExpanded((open) => !open)}
    >
      {folders.map((folder) => (
        <ArchiveFolder
          key={folder.rowId}
          folder={folder}
          preferences={preferences}
          environmentLabels={scope.environmentLabels}
          actions={actions}
        />
      ))}
      {error ? (
        <li>
          <Button size="sm" variant="ghost-muted" onClick={refresh}>
            {gt`Could not load archived threads`} · {gt`Retry`}
          </Button>
        </li>
      ) : isLoading ? (
        <li className="px-5 py-1 text-xs text-sidebar-muted-foreground">{gt`Loading archived threads`}</li>
      ) : null}
    </SessionShelfBar>
  );
}

type ParkedShelf = {
  folders: readonly Folder[];
  expanded: boolean;
  count: number;
  onToggle: () => void;
};

export function SidebarSessionShelves(props: {
  slot: HTMLElement | null;
  preferences: Preferences;
  snoozed: ParkedShelf;
  settled: ParkedShelf;
  archive: ArchiveScope;
  renderFolder: (folder: Folder, section: "settled" | "snoozed") => ReactNode;
  moreSettled: ReactNode;
  /** A shelf above the others, in a workspace. */
  first?: ReactNode;
}) {
  const { preferences } = props;
  if (!props.slot) return null;
  return createPortal(
    <>
      {props.first}
      {(["snoozed", "settled"] as const).map((shelf) => {
        if (preferences.hidden.includes(shelf)) return null;
        const section = props[shelf];
        return (
          <SessionShelfBar
            key={shelf}
            shelf={shelf}
            preferences={preferences}
            count={section.count}
            expanded={section.expanded}
            onToggle={section.onToggle}
          >
            {section.folders.map((folder) => (
              <ShelfFolder
                key={folder.rowId}
                preferences={preferences}
                folder={folder}
                shelf={shelf}
              >
                {props.renderFolder(folder, shelf)}
              </ShelfFolder>
            ))}
            {shelf === "settled" ? props.moreSettled : null}
          </SessionShelfBar>
        );
      })}
      {preferences.hidden.includes("archive") ? null : (
        <ArchiveShelf scope={props.archive} preferences={preferences} />
      )}
    </>,
    props.slot,
  );
}
