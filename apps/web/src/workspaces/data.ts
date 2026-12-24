import { create } from "zustand";

import { randomUUID } from "../lib/utils";
import type { Workspace, WorkspaceChange, WorkspaceId, WorkspaceInput } from "./types";

// Stand-in until the shared entries carry workspaces: they live as long as the page.
const useWorkspaceStore = create<{ readonly workspaces: ReadonlyArray<Workspace> }>(() => ({
  workspaces: [],
}));

export const useWorkspaces = () => useWorkspaceStore((state) => state.workspaces);

export const useWorkspace = (id: WorkspaceId | null): Workspace | null =>
  useWorkspaceStore((state) => state.workspaces.find((entry) => entry.id === id) ?? null);

export const readWorkspace = (id: WorkspaceId): Workspace | null =>
  useWorkspaceStore.getState().workspaces.find((entry) => entry.id === id) ?? null;

export const readWorkspaces = (): ReadonlyArray<Workspace> =>
  useWorkspaceStore.getState().workspaces;

/** False until the saved workspaces are read; one that is missing before that is not deleted. */
export const areWorkspacesLoaded = (): boolean => true;

/** Runs `listener` when any workspace changed, appeared or went, and once they are loaded. Returns the stop. */
export const subscribeWorkspaces = (listener: () => void): (() => void) =>
  useWorkspaceStore.subscribe(listener);

export function createWorkspace(input: WorkspaceInput): WorkspaceId {
  const id = randomUUID();
  useWorkspaceStore.setState(({ workspaces }) => ({
    workspaces: [...workspaces, { ...input, id, threads: new Set(), hidden: new Set() }],
  }));
  return id;
}

function changed(workspace: Workspace, change: WorkspaceChange): Workspace {
  const having = (keys: ReadonlySet<string>, key: string) => new Set([...keys, key]);
  const lacking = (keys: ReadonlySet<string>, key: string) =>
    new Set([...keys].filter((entry) => entry !== key));
  switch (change.kind) {
    case "name":
      return { ...workspace, name: change.name };
    case "addProject":
      return { ...workspace, projects: [...workspace.projects, change.project] };
    case "removeProject":
      return {
        ...workspace,
        projects: workspace.projects.filter(({ key }) => key !== change.key),
      };
    case "addThread":
      return { ...workspace, threads: having(workspace.threads, change.threadKey) };
    case "removeThread":
      return { ...workspace, threads: lacking(workspace.threads, change.threadKey) };
    case "hideThread":
      return { ...workspace, hidden: having(workspace.hidden, change.threadKey) };
    case "showThread":
      return { ...workspace, hidden: lacking(workspace.hidden, change.threadKey) };
  }
}

export function editWorkspace(id: WorkspaceId, change: WorkspaceChange): void {
  useWorkspaceStore.setState(({ workspaces }) => ({
    workspaces: workspaces.map((entry) => (entry.id === id ? changed(entry, change) : entry)),
  }));
}

/** Removes the grouping only. `undo` brings it back as it was. */
export function deleteWorkspace(id: WorkspaceId): { readonly undo: () => void } {
  const deleted = readWorkspace(id);
  useWorkspaceStore.setState(({ workspaces }) => ({
    workspaces: workspaces.filter((entry) => entry.id !== id),
  }));
  return {
    undo: () => {
      if (deleted && readWorkspace(id) === null)
        useWorkspaceStore.setState(({ workspaces }) => ({ workspaces: [...workspaces, deleted] }));
    },
  };
}
