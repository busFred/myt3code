import {
  repositoryGroupingDisplayNameOf,
  repositoryGroupingKeyOf,
} from "@t3tools/contracts/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";

import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import {
  unreachableProjects,
  type UnreachableProject,
  workspaceHasProject,
  workspaceMembership,
} from "./members";
import { entryId, foldName, listedId } from "./sameProject";
import type { Workspace, WorkspaceProject } from "./types";

type Group = Pick<
  SidebarProjectSnapshot,
  | "projectKey"
  | "displayName"
  | "archived"
  | "memberProjectRefs"
  | "workspaceRoot"
  | "environmentId"
  | "repositoryIdentity"
>;

/** One project in the workspace dialog, with its copies on every machine. */
export interface ProjectRow<G extends Group> {
  /** The list's groups it is made of, the one that names it first. */
  readonly groups: readonly [G, ...Array<G>];
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly name: string;
  /** What tells it apart from another project of its name. */
  readonly difference: Difference | null;
  /** Whether the workspace has any copy of it. */
  readonly held: boolean;
  /** Entries that are this project too, though no listed copy stands for them. */
  readonly away: ReadonlyArray<WorkspaceProject>;
}

export type Difference =
  | { readonly kind: "owner" | "address" | "folder"; readonly text: string }
  | { readonly kind: "folderOn"; readonly text: string; readonly machine: EnvironmentId }
  | { readonly kind: "noRepository" };

const repositoryOwner = (group: Group): string | undefined => {
  const identity = group.repositoryIdentity;
  if (identity == null) return undefined;
  const fullName = repositoryGroupingDisplayNameOf(identity);
  const slash = fullName?.lastIndexOf("/") ?? -1;
  return fullName !== undefined && slash > 0 ? fullName.slice(0, slash) : identity.owner;
};

// The list names two repositories of one name by their owner as well; here that stands beside it.
const nameOf = (group: Group): string => {
  const owner = repositoryOwner(group);
  return owner !== undefined && foldName(group.displayName).startsWith(`${foldName(owner)}/`)
    ? group.displayName.slice(owner.length + 1)
    : group.displayName;
};

/** What could tell a project from its namesakes, the shortest first. */
function differences(group: Group): ReadonlyArray<Difference> {
  const { repositoryIdentity, workspaceRoot, environmentId } = group;
  if (repositoryIdentity == null) {
    return [
      { kind: "noRepository" },
      { kind: "folder", text: workspaceRoot },
      { kind: "folderOn", text: workspaceRoot, machine: environmentId },
    ];
  }
  const owner = repositoryOwner(group);
  return [
    ...(owner === undefined ? [] : [{ kind: "owner" as const, text: owner }]),
    { kind: "address", text: repositoryGroupingKeyOf(repositoryIdentity) },
    { kind: "folder", text: workspaceRoot },
    { kind: "folderOn", text: workspaceRoot, machine: environmentId },
  ];
}

const differenceKey = (difference: Difference) => foldName(JSON.stringify(difference));

/**
 * The listed groups as one row per project. The list may keep copies apart, by the user's choice
 * or because one has lost its folder; ticking a project never depends on the machine.
 */
export function projectRows<G extends Group>(
  groups: ReadonlyArray<G>,
  projects: ReadonlyArray<EnvironmentProject>,
  workspace: Pick<Workspace, "projects">,
): ReadonlyArray<ProjectRow<G>> {
  const { same, has } = workspaceMembership(workspace, projects);
  const listed = new Map(projects.map((project) => [listedId(project), project] as const));
  const projectsOf = (group: G) =>
    group.memberProjectRefs.flatMap(
      ({ environmentId, projectId }) =>
        listed.get(listedId({ environmentId, id: projectId })) ?? [],
    );
  // A group can hold several folders of one repository, so it can join two projects.
  const joined: Array<{ readonly ids: Set<string>; readonly groups: Array<G> }> = [];
  for (const group of groups) {
    const ids = new Set(projectsOf(group).flatMap((project) => same.get(listedId(project)) ?? []));
    const hits = joined.filter((row) => [...ids].some((id) => row.ids.has(id)));
    const [first, ...others] = hits;
    if (first === undefined) {
      joined.push({ ids, groups: [group] });
      continue;
    }
    for (const other of others) {
      joined.splice(joined.indexOf(other), 1);
      for (const id of other.ids) first.ids.add(id);
      first.groups.push(...other.groups);
    }
    for (const id of ids) first.ids.add(id);
    first.groups.push(group);
  }
  const rows = joined.flatMap(({ ids, groups: members }) => {
    if (members.every((group) => group.archived)) return [];
    // A repository names the row and has its icon; a folder that is gone has neither.
    const [lead, ...rest] = members.toSorted(
      (left, right) =>
        Number(left.archived) - Number(right.archived) ||
        Number(left.repositoryIdentity == null) - Number(right.repositoryIdentity == null),
    );
    if (lead === undefined) return [];
    const copies = members.flatMap(projectsOf);
    return [
      {
        groups: [lead, ...rest] as const,
        projects: copies,
        name: nameOf(lead),
        held: copies.some(has),
        away: workspace.projects.filter(
          (entry) =>
            ids.has(same.get(entryId(entry)) ?? "") &&
            !copies.some((project) => workspaceHasProject({ projects: [entry] }, project)),
        ),
      },
    ];
  });
  return rows.map((row) => {
    const namesakes = rows.filter(
      (other) => other !== row && foldName(other.name) === foldName(row.name),
    );
    const taken = new Set(
      namesakes.flatMap((other) => differences(other.groups[0]).map(differenceKey)),
    );
    return {
      ...row,
      difference:
        namesakes.length === 0
          ? null
          : (differences(row.groups[0]).find(
              (difference) => !taken.has(differenceKey(difference)),
            ) ?? null),
    };
  });
}

export interface AwayRow {
  readonly name: string;
  /** Null when the machines it was on are connected and none has it any more. */
  readonly machine: UnreachableProject["machine"];
  readonly keys: ReadonlyArray<string>;
}

/** The projects of a workspace this computer lists no copy of, also one row each. */
export function awayRows(
  workspace: Pick<Workspace, "projects">,
  projects: ReadonlyArray<EnvironmentProject>,
  connected: ReadonlySet<EnvironmentId>,
): ReadonlyArray<AwayRow> {
  const { same } = workspaceMembership(workspace, projects);
  const rows = new Map<string, AwayRow>();
  for (const { project, machine } of unreachableProjects(workspace, projects, connected)) {
    const id = same.get(entryId(project)) ?? project.key;
    const known = rows.get(id);
    rows.set(id, {
      name: known?.name ?? project.name,
      machine: known?.machine ?? machine,
      keys: [...(known?.keys ?? []), project.key],
    });
  }
  return [...rows.values()];
}
