import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isListedThreadLineage } from "@t3tools/contracts/orchestrationV2";
import { type M, msg, T, useGT, useMessages } from "gt-react";
import { LayoutGridIcon, PlusIcon } from "lucide-react";
import { type MouseEvent, useState } from "react";

import { resolveThreadLastVisitedAt } from "../components/Sidebar.logic";
import {
  mostUrgentSidebarDot,
  resolveSidebarStatusDot,
  SidebarDot,
  type SidebarStatusDot,
  SidebarDottedIcon,
} from "../components/sidebar/SidebarStatusDot";
import { SidebarHeaderIconButton } from "../components/sidebar/SidebarThreadHeader";
import { toastManager } from "../components/ui/toast";
import { contextMenuSourceOf } from "../contextMenuSource";
import { readLocalApi } from "../localApi";
import { useProjects, useQuietThreadShells } from "../state/entities";
import { useUiStateStore } from "../uiStateStore";
import { deleteWorkspace, useWorkspaces } from "./data";
import { workspaceThreads } from "./members";
import type { Workspace } from "./types";
import { openWorkspaceWindow } from "./windows";
import { WorkspaceDialog } from "./WorkspaceDialog";

const DOT_LABEL = {
  waiting: msg({ context: "workspace status, read after its name" })`, waiting`,
  attention: msg({ context: "workspace status, read after its name" })`, needs you`,
  failed: msg({ context: "workspace status, read after its name" })`, failed`,
  unread: msg({ context: "workspace status, read after its name" })`, done`,
  working: msg({ context: "workspace status, read after its name" })`, working`,
} satisfies Record<SidebarStatusDot, unknown>;

/** The workspaces, in place of the project folders while their tab is open. */
export function WorkspaceList({ id, labelledBy }: { id: string; labelledBy: string }) {
  const workspaces = useWorkspaces();
  const [editing, setEditing] = useState<Workspace | null>(null);
  return (
    <div role="tabpanel" id={id} aria-labelledby={labelledBy}>
      {workspaces.length === 0 ? (
        <p className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground">
          <T>No workspaces yet</T>
        </p>
      ) : (
        <ul>
          {workspaces.map((workspace) => (
            <WorkspaceRow
              key={workspace.id}
              workspace={workspace}
              onEdit={() => setEditing(workspace)}
            />
          ))}
        </ul>
      )}
      {editing === null ? null : (
        <WorkspaceDialog workspace={editing} onClose={() => setEditing(null)} />
      )}
    </div>
  );
}

export function NewWorkspaceButton() {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <SidebarHeaderIconButton label={gt`New workspace`} onClick={() => setOpen(true)}>
        <PlusIcon />
      </SidebarHeaderIconButton>
      {open ? (
        <WorkspaceDialog
          workspace={null}
          onClose={() => setOpen(false)}
          onCreated={openWorkspaceWindow}
        />
      ) : null}
    </>
  );
}

/** The most urgent state among all workspaces, for their tab while it is closed. */
export function WorkspacesDot() {
  const m = useMessages();
  const workspaces = useWorkspaces();
  const threads = useQuietThreadShells(false);
  const projects = useProjects();
  const lastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const dot = mostUrgentSidebarDot(
    workspaces.map((workspace) => workspaceDot(workspace, threads, projects, lastVisitedAtById)),
  );
  if (dot === null) return null;
  return (
    <>
      <SidebarDot dot={dot} />
      <span className="sr-only">{m(DOT_LABEL[dot])}</span>
    </>
  );
}

/** Whether a thread is one of the open rows, which a folder's own dot also stands for. */
const isOpenRow = (thread: EnvironmentThreadShell, now: string) =>
  thread.archivedAt === null &&
  thread.settledOverride !== "settled" &&
  isListedThreadLineage(thread.lineage) &&
  !effectiveSnoozed(thread, { now });

function workspaceDot(
  workspace: Workspace,
  threads: ReadonlyArray<EnvironmentThreadShell>,
  projects: ReadonlyArray<EnvironmentProject>,
  lastVisitedAtById: Readonly<Record<string, string>>,
): SidebarStatusDot | null {
  const now = new Date().toISOString();
  return mostUrgentSidebarDot(
    workspaceThreads(workspace, threads, projects)
      .shown.filter((thread) => isOpenRow(thread, now))
      .map((thread) =>
        resolveSidebarStatusDot(
          resolveThreadListRowStatus(thread),
          hasUnseenCompletion({
            ...thread,
            lastVisitedAt: resolveThreadLastVisitedAt(
              thread.lastVisitedAt,
              lastVisitedAtById[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))],
            ),
          }),
        ),
      ),
  );
}

function WorkspaceRow({
  workspace,
  onEdit,
}: {
  readonly workspace: Workspace;
  readonly onEdit: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const dot = workspaceDot(
    workspace,
    useQuietThreadShells(false),
    useProjects(),
    useUiStateStore((state) => state.threadLastVisitedAtById),
  );
  const onContextMenu = async (event: MouseEvent) => {
    event.preventDefault();
    const clicked = await readLocalApi()?.contextMenu.show(
      [
        { id: "open", label: gt({ context: "verb, open the workspace" })`Open` },
        { id: "edit", label: gt`Edit name and projects…` },
        { id: "delete", label: gt`Delete workspace`, separatorBefore: true, destructive: true },
      ],
      { x: event.clientX, y: event.clientY },
      contextMenuSourceOf(event),
    );
    if (clicked === "open") openWorkspaceWindow(workspace.id);
    else if (clicked === "edit") onEdit();
    else if (clicked === "delete") deleteWithUndo(workspace, m);
  };
  return (
    <li>
      <button
        type="button"
        data-workspace={workspace.id}
        data-sidebar-row={`workspace:${workspace.id}`}
        className="flex w-full cursor-pointer items-center gap-2 py-1.25 ps-2 pe-2.5 text-start text-sm leading-4.5 font-medium text-sidebar-foreground outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={() => openWorkspaceWindow(workspace.id)}
        onContextMenu={(event) => void onContextMenu(event)}
      >
        <SidebarDottedIcon dot={dot}>
          <LayoutGridIcon aria-hidden className="size-4" />
        </SidebarDottedIcon>
        <span className="min-w-0 flex-1 truncate" dir="auto">
          {workspace.name}
        </span>
        {dot === null ? null : <span className="sr-only">{m(DOT_LABEL[dot])}</span>}
      </button>
    </li>
  );
}

function deleteWithUndo(workspace: Workspace, m: M): void {
  const { undo } = deleteWorkspace(workspace.id);
  const toastId = toastManager.add({
    type: "success",
    title: m(msg`Deleted ${{ name: workspace.name }}`),
    description: m(msg("Its sessions and projects are still here.")),
    timeout: 10_000,
    actionProps: {
      children: m(msg({ context: "button, takes back the deletion" })`Undo`),
      onClick: () => {
        undo();
        toastManager.close(toastId);
      },
    },
    data: { hideCopyButton: true },
  });
}
