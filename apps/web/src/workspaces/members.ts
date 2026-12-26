import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  entryId,
  listedId,
  projectKeyOf,
  sameProjects,
  type WorkspaceMemberProject as Project,
} from "./sameProject";
import type { Workspace, WorkspaceChange, WorkspaceProject } from "./types";

type Thread = Pick<EnvironmentThreadShell, "environmentId" | "id" | "projectId" | "lineage">;

const isSameCopy = (copy: WorkspaceProject["copies"][number], project: Project) =>
  copy.machine === project.environmentId && copy.projectId === project.id;

const isCopy = (entry: WorkspaceProject, project: Project) =>
  entry.copies.some((copy) => isSameCopy(copy, project));

/**
 * A folder that gets a remote, or a renamed repository, changes its key; then the machine and
 * project it was added with still find it.
 */
const isProject = (entry: WorkspaceProject, project: Project) =>
  entry.key === projectKeyOf(project) || isCopy(entry, project);

/**
 * Stands for every session without a project, on every machine. It is saved like a project, which
 * rev.7 keeps and shows in gray; its key has two slashes, so no project of that name is taken for it.
 */
export const NO_PROJECT_ENTRY: WorkspaceProject = {
  key: "no-project//all",
  name: "No project",
  copies: [],
};
const isNoProject = (entry: Pick<WorkspaceProject, "key">) => entry.key === NO_PROJECT_ENTRY.key;

export const holdsNoProject = (workspace: Pick<Workspace, "projects">): boolean =>
  workspace.projects.some(isNoProject);

export const workspaceHasProject = (
  workspace: Pick<Workspace, "projects">,
  project: Project,
): boolean =>
  project.isScratch === true
    ? holdsNoProject(workspace)
    : workspace.projects.some((entry) => isProject(entry, project));

/** The entries of a workspace that stand for any of these projects. */
export const entriesOfProjects = (
  workspace: Pick<Workspace, "projects">,
  projects: ReadonlyArray<Project>,
): ReadonlyArray<WorkspaceProject> =>
  workspace.projects.filter((entry) => projects.some((project) => isProject(entry, project)));

export interface WorkspaceMembership {
  /** Its projects among the listed ones, with the copies nobody ticked one by one. */
  readonly has: (project: Pick<Project, "environmentId" | "id">) => boolean;
  /** Which of the listed projects and of the entries nothing listed stands for are one project. */
  readonly same: ReadonlyMap<string, string>;
  /** Entries no listed project stands for, not even by its name. */
  readonly away: ReadonlyArray<WorkspaceProject>;
}

/**
 * What a workspace holds of the listed projects. A project is one project to the user, so an entry
 * for one copy stands for all of them, also for one that is added later.
 */
export function workspaceMembership(
  workspace: Pick<Workspace, "projects">,
  projects: ReadonlyArray<Project>,
): WorkspaceMembership {
  const listed = projects.filter((project) => project.isScratch !== true);
  const unmatched = workspace.projects.filter(
    (entry) => !isNoProject(entry) && !listed.some((project) => isProject(entry, project)),
  );
  const scratch = holdsNoProject(workspace)
    ? new Set(projects.filter((project) => project.isScratch === true).map(listedId))
    : new Set<string>();
  const same = sameProjects(listed, unmatched);
  const listedSame = new Set(listed.map((project) => same.get(listedId(project))));
  const held = new Set([
    ...listed
      .filter((project) => workspaceHasProject(workspace, project))
      .map((project) => same.get(listedId(project))),
    ...unmatched.map((entry) => same.get(entryId(entry))),
  ]);
  return {
    has: (project) => {
      if (scratch.has(listedId(project))) return true;
      const id = same.get(listedId(project));
      return id !== undefined && held.has(id);
    },
    same,
    away: unmatched.filter((entry) => !listedSame.has(same.get(entryId(entry)))),
  };
}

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
  const { has } = workspaceMembership(workspace, projects);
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
      has({ environmentId: thread.environmentId, id: thread.projectId }) ||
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
  return workspaceMembership(workspace, projects).away.map((project) => {
    const away = project.copies.find(({ machine }) => !connected.has(machine));
    return { project, machine: away ? { id: away.machine, label: away.label } : null };
  });
}

export interface ListedProjectGroup {
  readonly name: string;
  readonly projects: ReadonlyArray<Project>;
  /** Entries that are this project too, though nothing listed stands for them. */
  readonly away?: ReadonlyArray<WorkspaceProject>;
}

/**
 * What saving the edit dialog changes, at most one change for each key: copies of one entry can
 * stand in two rows, once one of them has a repository of its own. A project nobody can see here is
 * in no group, so it stays.
 */
export function projectChanges(
  workspace: Pick<Workspace, "projects">,
  groups: ReadonlyArray<ListedProjectGroup & { readonly ticked: boolean }>,
  machineLabel: (machine: EnvironmentId) => string | null | undefined,
): ReadonlyArray<WorkspaceChange> {
  const isCopyListed = (copy: WorkspaceProject["copies"][number]) =>
    groups.some(({ projects }) => projects.some((project) => isSameCopy(copy, project)));
  const wanted = groups
    .filter(({ ticked }) => ticked)
    .flatMap(({ name, projects }) => workspaceProjectsOf(name, projects, machineLabel));
  const written = wanted.flatMap((entry): ReadonlyArray<WorkspaceChange> => {
    const known = workspace.projects.find(({ key }) => key === entry.key);
    const isNow = (copy: WorkspaceProject["copies"][number]) =>
      entry.copies.some(
        ({ machine, projectId }) => machine === copy.machine && projectId === copy.projectId,
      );
    // A listed copy under another key now belongs there; one nobody can see stays.
    const others = (known?.copies ?? []).filter((copy) => !isNow(copy) && !isCopyListed(copy));
    const copies = [...entry.copies, ...others];
    const isKnown =
      known !== undefined &&
      known.name === entry.name &&
      known.copies.length === copies.length &&
      entry.copies.every((copy) =>
        known.copies.some(
          ({ machine, projectId }) => machine === copy.machine && projectId === copy.projectId,
        ),
      );
    return isKnown ? [] : [{ kind: "addProject", project: { ...entry, copies } }];
  });
  const outdated = workspace.projects.flatMap((entry): ReadonlyArray<WorkspaceChange> => {
    if (wanted.some(({ key }) => key === entry.key)) return [];
    const touching = groups.filter(
      ({ projects, away, ticked }) =>
        projects.some((project) => isProject(entry, project)) ||
        (!ticked && away?.some(({ key }) => key === entry.key) === true),
    );
    if (touching.length === 0) return [];
    const isDropped = touching.some(
      ({ projects, away, ticked }) =>
        !ticked &&
        (projects.some((project) => projectKeyOf(project) === entry.key) ||
          away?.some(({ key }) => key === entry.key) === true),
    );
    const copies =
      isDropped || touching.every(({ ticked }) => !ticked)
        ? []
        : entry.copies.filter((copy) => !isCopyListed(copy));
    return copies.length === 0
      ? [{ kind: "removeProject", key: entry.key }]
      : [{ kind: "addProject", project: { ...entry, copies } }];
  });
  return [...written, ...outdated];
}

/** What ticking or unticking "No project" changes. */
export const noProjectChanges = (
  workspace: Pick<Workspace, "projects">,
  ticked: boolean,
): ReadonlyArray<WorkspaceChange> =>
  ticked === holdsNoProject(workspace)
    ? []
    : ticked
      ? [{ kind: "addProject", project: NO_PROJECT_ENTRY }]
      : [{ kind: "removeProject", key: NO_PROJECT_ENTRY.key }];

/** Adding a thread that was hidden there shows it again. */
export const addThreadChanges = (
  workspace: Pick<Workspace, "hidden">,
  threadKeys: ReadonlyArray<string>,
): ReadonlyArray<WorkspaceChange> =>
  threadKeys.flatMap((threadKey) => [
    { kind: "addThread" as const, threadKey },
    ...(workspace.hidden.has(threadKey) ? [{ kind: "showThread" as const, threadKey }] : []),
  ]);
