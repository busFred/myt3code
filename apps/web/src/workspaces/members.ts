import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts";
import { everywhereProjectKey } from "@t3tools/shared/everywhereSettings";

import type { Workspace, WorkspaceChange, WorkspaceProject } from "./types";

type Project = Pick<
  EnvironmentProject,
  "environmentId" | "id" | "workspaceRoot" | "repositoryIdentity" | "isScratch"
>;
type Thread = Pick<EnvironmentThreadShell, "environmentId" | "id" | "projectId" | "lineage">;

export const projectKeyOf = (project: Project) =>
  everywhereProjectKey({ ...project, projectId: project.id });

const isCopy = (entry: WorkspaceProject, project: Project) =>
  entry.copies.some(
    ({ machine, projectId }) => machine === project.environmentId && projectId === project.id,
  );

/**
 * A folder that gets a remote, or a renamed repository, changes its key; then the machine and
 * project it was added with still find it.
 */
const isProject = (entry: WorkspaceProject, project: Project) =>
  entry.key === projectKeyOf(project) || isCopy(entry, project);

export const workspaceHasProject = (
  workspace: Pick<Workspace, "projects">,
  project: Project,
): boolean => !project.isScratch && workspace.projects.some((entry) => isProject(entry, project));

/** The entries of a workspace that stand for any of these projects. */
export const entriesOfProjects = (
  workspace: Pick<Workspace, "projects">,
  projects: ReadonlyArray<Project>,
): ReadonlyArray<WorkspaceProject> =>
  workspace.projects.filter((entry) => projects.some((project) => isProject(entry, project)));

/** What to keep of a listed project: one entry per key, since a group can hold several folders. */
export function workspaceProjectsOf(
  name: string,
  projects: ReadonlyArray<Project>,
  machineLabel: (machine: EnvironmentId) => string | null | undefined,
): ReadonlyArray<WorkspaceProject> {
  const byKey = new Map<string, WorkspaceProject>();
  for (const project of projects) {
    if (project.isScratch) continue;
    const key = projectKeyOf(project);
    const copy = {
      machine: project.environmentId,
      label: machineLabel(project.environmentId) ?? project.environmentId,
      projectId: project.id,
    };
    byKey.set(key, { key, name, copies: [...(byKey.get(key)?.copies ?? []), copy] });
  }
  return [...byKey.values()];
}

const threadKeyOf = (thread: Pick<Thread, "environmentId" | "id">) =>
  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));

export interface WorkspaceThreads<T> {
  readonly shown: ReadonlyArray<T>;
  /** Hidden by the user; what a hidden thread started is left out with it. */
  readonly hidden: ReadonlyArray<T>;
}

/** The threads of a workspace: its projects' and the added ones, with what those started. */
export function workspaceThreads<T extends Thread>(
  workspace: Pick<Workspace, "projects" | "threads" | "hidden">,
  threads: ReadonlyArray<T>,
  projects: ReadonlyArray<Project>,
): WorkspaceThreads<T> {
  const projectKeys = new Set(
    projects
      .filter((project) => workspaceHasProject(workspace, project))
      .map((project) => `${project.environmentId}:${project.id}`),
  );
  const byKey = new Map(threads.map((thread) => [threadKeyOf(thread), thread] as const));
  const isUnder = (thread: T, keys: ReadonlySet<string>): boolean => {
    if (keys.size === 0) return false;
    const seen = new Set<string>();
    for (let current: T | undefined = thread; current !== undefined;) {
      const key = threadKeyOf(current);
      if (keys.has(key)) return true;
      if (seen.has(key)) return false;
      seen.add(key);
      const parentId = current.lineage.parentThreadId;
      if (parentId === null) return false;
      const parentKey = threadKeyOf({ environmentId: current.environmentId, id: parentId });
      if (keys.has(parentKey)) return true;
      current = byKey.get(parentKey);
    }
    return false;
  };
  const shown: Array<T> = [];
  const hidden: Array<T> = [];
  for (const thread of threads) {
    const isMember =
      projectKeys.has(`${thread.environmentId}:${thread.projectId}`) ||
      isUnder(thread, workspace.threads);
    if (!isMember) continue;
    if (!isUnder(thread, workspace.hidden)) shown.push(thread);
    else if (workspace.hidden.has(threadKeyOf(thread))) hidden.push(thread);
  }
  return { shown, hidden };
}

export interface UnreachableProject {
  readonly project: WorkspaceProject;
  /** Null when the machines it was on are connected and none has it any more. */
  readonly machine: { readonly id: EnvironmentId; readonly label: string } | null;
}

/**
 * Projects no listed project stands for. A machine that is off still lists its projects, so
 * these are on machines this computer is not connected to.
 */
export function unreachableProjects(
  workspace: Pick<Workspace, "projects">,
  projects: ReadonlyArray<Project>,
  connected: ReadonlySet<EnvironmentId>,
): ReadonlyArray<UnreachableProject> {
  return workspace.projects.flatMap((project) => {
    if (projects.some((listed) => isProject(project, listed))) return [];
    const away = project.copies.find(({ machine }) => !connected.has(machine));
    return [{ project, machine: away ? { id: away.machine, label: away.label } : null }];
  });
}

export interface ListedProjectGroup {
  readonly name: string;
  readonly projects: ReadonlyArray<Project>;
}

/**
 * What saving the edit dialog changes. A project nobody can see here is in no group, so it stays.
 * One that stays ticked is written again only when its key changed or a copy of it is new.
 */
export function projectChanges(
  workspace: Pick<Workspace, "projects">,
  groups: ReadonlyArray<ListedProjectGroup & { readonly ticked: boolean }>,
  machineLabel: (machine: EnvironmentId) => string | null | undefined,
): ReadonlyArray<WorkspaceChange> {
  return groups.flatMap((group): ReadonlyArray<WorkspaceChange> => {
    const held = entriesOfProjects(workspace, group.projects);
    if (!group.ticked) return held.map(({ key }) => ({ kind: "removeProject", key }));
    const now = workspaceProjectsOf(group.name, group.projects, machineLabel);
    const outdated = held.filter(({ key }) => now.every((entry) => entry.key !== key));
    const written = now.flatMap((entry): ReadonlyArray<WorkspaceChange> => {
      const known = held.find(({ key }) => key === entry.key);
      const isKnown = (copy: WorkspaceProject["copies"][number]) =>
        known?.copies.some(
          ({ machine, projectId }) => machine === copy.machine && projectId === copy.projectId,
        ) === true;
      if (known !== undefined && known.name === entry.name && entry.copies.every(isKnown)) {
        return [];
      }
      const others = (known?.copies ?? []).filter((copy) =>
        entry.copies.every(
          ({ machine, projectId }) => machine !== copy.machine || projectId !== copy.projectId,
        ),
      );
      return [{ kind: "addProject", project: { ...entry, copies: [...entry.copies, ...others] } }];
    });
    return [...written, ...outdated.map(({ key }) => ({ kind: "removeProject" as const, key }))];
  });
}
