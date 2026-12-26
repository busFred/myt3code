import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { everywhereProjectKey } from "@t3tools/shared/everywhereSettings";
import {
  matchProjectsByName,
  projectNameCandidate,
  type ProjectNameCandidate,
} from "@t3tools/client-runtime/state/project-grouping";
import type { WorkspaceProject } from "./types";

export type WorkspaceMemberProject = Pick<
  EnvironmentProject,
  "environmentId" | "id" | "title" | "workspaceRoot" | "repositoryIdentity" | "isScratch"
> & { readonly archivedAt?: EnvironmentProject["archivedAt"] | undefined };

export const projectKeyOf = (
  project: Pick<EnvironmentProject, "id" | "workspaceRoot" | "repositoryIdentity">,
) => everywhereProjectKey({ ...project, projectId: project.id });

export const foldName = (name: string) => name.trim().toLowerCase();

export const listedId = (project: Pick<EnvironmentProject, "environmentId" | "id">) =>
  `project:${project.environmentId}:${project.id}`;
export const entryId = (entry: Pick<WorkspaceProject, "key">) => `entry:${entry.key}`;

function entryCandidate(entry: WorkspaceProject): ProjectNameCandidate {
  const isFolder = entry.key.startsWith("folder/");
  return {
    id: entryId(entry),
    repository: isFolder ? null : entry.key,
    names: isFolder
      ? [entry.name]
      : entry.key.includes("//")
        ? []
        : [entry.name.slice(entry.name.lastIndexOf("/") + 1)],
    places: [],
  };
}

/** Which of the listed projects and the entries are one project, by the session list's own rule. */
export const sameProjects = (
  projects: ReadonlyArray<WorkspaceMemberProject>,
  entries: ReadonlyArray<WorkspaceProject>,
): ReadonlyMap<string, string> =>
  matchProjectsByName([
    ...projects
      .filter((project) => project.isScratch !== true)
      .map((project) => projectNameCandidate(listedId(project), project)),
    ...entries.map(entryCandidate),
  ]);
