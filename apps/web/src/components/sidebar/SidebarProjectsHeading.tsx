import { T, useGT } from "gt-react";
import { FolderPlusIcon } from "lucide-react";
import type { KeyboardEvent, ReactNode } from "react";

import { cn } from "~/lib/utils";
import { NewWorkspaceButton, WorkspacesDot } from "../../workspaces/WorkspaceList";
import type { Workspace } from "../../workspaces/types";
import { NewTaskButton } from "./SidebarTaskList";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";

export type SidebarListTab = "projects" | "workspaces" | "tasks";

export const sidebarListTabId = (listId: string, tab: SidebarListTab) => `${listId}-${tab}-tab`;
/** The project folders stand in the list itself; every other tab has a panel. */
export const sidebarListPanelId = (listId: string, tab: SidebarListTab) =>
  tab === "projects" ? listId : `${listId}-${tab}`;

/**
 * Above the project folders in the VS Code-like layout, with tabs for what can stand in their
 * place. The filter narrows the whole list.
 */
export function SidebarProjectsHeading(props: {
  projectScope: ReactNode;
  /** A filter hides sessions above the tabs too, so its button stays in both while it is on. */
  filtered: boolean;
  onAddProject: () => void;
  /** The list the project folders stand in. */
  listId: string;
  /** Null where there is nothing to choose. */
  tabs: {
    offered: ReadonlyArray<SidebarListTab>;
    open: SidebarListTab;
    onOpen: (tab: SidebarListTab) => void;
  } | null;
  /** The workspace this window belongs to. */
  workspace: Workspace | null;
  className?: string | undefined;
}) {
  const gt = useGT();
  const { tabs, listId } = props;
  const moveByKey = (event: KeyboardEvent<HTMLElement>) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key) || !tabs) return;
    event.preventDefault();
    const { offered } = tabs;
    const step = event.key === "ArrowLeft" ? -1 : 1;
    const next =
      event.key === "Home"
        ? offered[0]!
        : event.key === "End"
          ? offered.at(-1)!
          : offered[(offered.indexOf(tabs.open) + step + offered.length) % offered.length]!;
    tabs.onOpen(next);
    event.currentTarget
      .querySelector<HTMLElement>(`[id="${CSS.escape(sidebarListTabId(listId, next))}"]`)
      ?.focus();
  };
  const tab = (name: SidebarListTab, content: ReactNode) => {
    const selected = tabs?.open === name;
    return (
      <button
        type="button"
        role="tab"
        id={sidebarListTabId(listId, name)}
        aria-selected={selected}
        aria-controls={
          name === "projects" || selected ? sidebarListPanelId(listId, name) : undefined
        }
        tabIndex={selected ? 0 : -1}
        onClick={() => tabs?.onOpen(name)}
        className={cn(
          "flex h-full cursor-pointer items-center gap-1.25 border-b-2 px-0.5 text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          // In a narrow list only the longer word is cut off.
          name === "workspaces" ? "min-w-0" : "shrink-0",
          selected
            ? "border-primary font-semibold text-sidebar-foreground"
            : "border-transparent font-medium text-sidebar-muted-foreground hover:text-sidebar-foreground",
        )}
      >
        {content}
      </button>
    );
  };
  return (
    <li
      className={cn(
        "isolate flex h-8 shrink-0 list-none items-center gap-1 ps-1.5",
        props.className,
      )}
    >
      {tabs ? (
        <div
          role="tablist"
          aria-label={gt`What the list shows`}
          className="flex h-full min-w-0 flex-1 gap-3"
          onKeyDown={moveByKey}
        >
          {tab(
            "projects",
            <span className="truncate">
              <T context="heading of the project folders">Projects</T>
            </span>,
          )}
          {tabs.offered.includes("workspaces")
            ? tab(
                "workspaces",
                <>
                  <span className="truncate">
                    <T>Workspaces</T>
                  </span>
                  {tabs.open === "workspaces" ? null : <WorkspacesDot />}
                </>,
              )
            : null}
          {tab(
            "tasks",
            <span className="truncate">
              <T context="tab with the scheduled tasks">Tasks</T>
            </span>,
          )}
        </div>
      ) : (
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold text-sidebar-foreground">
          <T context="heading of the project folders">Projects</T>
        </h2>
      )}
      <div className="flex shrink-0 items-center">
        {tabs === null || tabs.open === "projects" || (tabs.open === "workspaces" && props.filtered)
          ? props.projectScope
          : null}
        {tabs?.open === "workspaces" ? (
          <NewWorkspaceButton />
        ) : tabs?.open === "tasks" ? (
          <NewTaskButton workspace={props.workspace} />
        ) : (
          <SidebarHeaderIconButton label={gt`Add project`} onClick={props.onAddProject}>
            <FolderPlusIcon />
          </SidebarHeaderIconButton>
        )}
      </div>
    </li>
  );
}
