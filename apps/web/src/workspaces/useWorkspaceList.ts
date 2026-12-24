import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { useState } from "react";

import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { useWorkspace } from "./data";
import {
  unreachableProjects,
  type UnreachableProject,
  workspaceHasProject,
  type WorkspaceThreads,
  workspaceThreads,
} from "./members";
import type { Workspace } from "./types";
import { useLoadedMachines } from "./useWorkspaceProjects";
import { useWorkspaceWindow } from "./windows";

const NOTHING_AWAY: ReadonlyArray<UnreachableProject> = [];

/** What the session list of this window is narrowed to: everything, or one workspace. */
export function useWorkspaceList(
  groups: ReadonlyArray<SidebarProjectSnapshot>,
  projects: ReadonlyArray<EnvironmentProject>,
) {
  const workspaceId = useWorkspaceWindow();
  const found = useWorkspace(workspaceId);
  const loadedMachines = useLoadedMachines();
  const [editing, setEditing] = useState(false);
  // A deleted workspace's window lists nothing until it closes.
  const workspace: Workspace | null =
    workspaceId === null
      ? null
      : (found ?? {
          id: workspaceId,
          name: "",
          projects: [],
          threads: new Set(),
          hidden: new Set(),
        });
  return {
    workspaceId,
    workspace,
    editing,
    setEditing,
    projectGroups:
      workspace === null
        ? groups
        : groups.filter(
            (group) =>
              group.isScratch ||
              group.memberProjects.some((project) => workspaceHasProject(workspace, project)),
          ),
    threadsOf: (
      threads: ReadonlyArray<EnvironmentThreadShell>,
    ): WorkspaceThreads<EnvironmentThreadShell> =>
      workspace === null
        ? { shown: threads, hidden: [] }
        : workspaceThreads(workspace, threads, projects),
    unreachable:
      workspace === null ? NOTHING_AWAY : unreachableProjects(workspace, projects, loadedMachines),
  };
}
