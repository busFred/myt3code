import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { derivePhysicalProjectKey } from "@t3tools/client-runtime/state/project-grouping";
import { repositoryGroupingDisplayNameOf } from "@t3tools/contracts/environment";
import { everywhereProjectKey } from "@t3tools/shared/everywhereSettings";

import type { WorkspaceProject } from "./types";

export type WorkspaceMemberProject = Pick<
  EnvironmentProject,
  "environmentId" | "id" | "title" | "workspaceRoot" | "repositoryIdentity" | "isScratch"
> & { readonly archivedAt?: EnvironmentProject["archivedAt"] | undefined };

export const projectKeyOf = (
  project: Pick<EnvironmentProject, "id" | "workspaceRoot" | "repositoryIdentity">,
) => everywhereProjectKey({ ...project, projectId: project.id });

const lastSegment = (name: string) => name.slice(name.lastIndexOf("/") + 1);
export const foldName = (name: string) => name.trim().toLowerCase();

/** Something that may be one project: a listed one, or an entry of a workspace. */
interface Candidate {
  readonly id: string;
  /** Null without a repository, also when its folder is gone and nobody can tell any more. */
  readonly repository: string | null;
  readonly names: ReadonlyArray<string>;
  /** Where a listed one is, to see two different folders of one name on one machine. */
  readonly places: ReadonlyArray<{ readonly machine: string; readonly folder: string }>;
}

export const listedId = (project: Pick<EnvironmentProject, "environmentId" | "id">) =>
  `project:${project.environmentId}:${project.id}`;
export const entryId = (entry: Pick<WorkspaceProject, "key">) => `entry:${entry.key}`;

function listedCandidate(project: WorkspaceMemberProject): Candidate {
  const identity = project.repositoryIdentity;
  const key = projectKeyOf(project);
  const places =
    project.archivedAt == null
      ? [{ machine: project.environmentId, folder: derivePhysicalProjectKey(project) }]
      : [];
  if (identity == null) {
    return { id: listedId(project), repository: null, names: [project.title], places };
  }
  // A folder inside a repository doesn't name it.
  const isSubfolder = projectKeyOf({ ...project, workspaceRoot: "" }) !== key;
  const fullName = repositoryGroupingDisplayNameOf(identity);
  return {
    id: listedId(project),
    repository: key,
    names: isSubfolder
      ? []
      : [
          project.title,
          ...(identity.name === undefined ? [] : [identity.name]),
          ...(fullName === undefined ? [] : [lastSegment(fullName)]),
        ],
    places,
  };
}

function entryCandidate(entry: WorkspaceProject): Candidate {
  const isFolder = entry.key.startsWith("folder/");
  return {
    id: entryId(entry),
    repository: isFolder ? null : entry.key,
    names: isFolder ? [entry.name] : entry.key.includes("//") ? [] : [lastSegment(entry.name)],
    places: [],
  };
}

/**
 * Which of these are one project to the user. Copies of a repository share its key. One without a
 * repository, such as a project whose folder is gone, goes by its name: with the only repository
 * of that name, otherwise with the other folders of that name on other machines. Where a name
 * could mean two things, nothing is guessed. The session list groups by its own, stricter rule.
 */
export function sameProjects(
  projects: ReadonlyArray<WorkspaceMemberProject>,
  entries: ReadonlyArray<WorkspaceProject>,
): ReadonlyMap<string, string> {
  const candidates = [
    ...projects.filter((project) => project.isScratch !== true).map(listedCandidate),
    ...entries.map(entryCandidate),
  ];
  const repositoriesByName = new Map<string, Set<string>>();
  const foldersByName = new Map<string, Array<Candidate>>();
  for (const candidate of candidates) {
    for (const name of candidate.names.map(foldName)) {
      if (candidate.repository === null) {
        foldersByName.set(name, [...(foldersByName.get(name) ?? []), candidate]);
      } else {
        const known = repositoriesByName.get(name) ?? new Set();
        repositoriesByName.set(name, known.add(candidate.repository));
      }
    }
  }
  const result = new Map<string, string>();
  for (const { id, repository } of candidates) {
    if (repository !== null) result.set(id, repository);
  }
  for (const [name, folders] of foldersByName) {
    const repositories = repositoriesByName.get(name);
    const folderByMachine = new Map<string, string>();
    const isClear = folders.every(({ places }) =>
      places.every(({ machine, folder }) => {
        const known = folderByMachine.get(machine) ?? folder;
        folderByMachine.set(machine, known);
        return known === folder;
      }),
    );
    for (const { id } of folders) {
      result.set(
        id,
        repositories?.size === 1 ? [...repositories][0]! : isClear ? `name/${name}` : id,
      );
    }
  }
  return result;
}
