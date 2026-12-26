import {
  repositoryGroupingDisplayNameOf,
  repositoryGroupingKeyOf,
} from "@t3tools/contracts/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { msg, mSource } from "gt-react";
import type { SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import {
  unreachableProjects,
  type UnreachableProject,
  workspaceHasProject,
  workspaceMembership,
} from "./members";
import { entryId, foldName, listedId, sameProjects } from "./sameProject";
import type { Workspace, WorkspaceProject } from "./types";
import type { MessageResolver } from "../i18n/messages";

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

/**
 * The groups for a list a person picks a project from: one per project, whatever machines it is
 * on and however the session list groups them. Never save its keys as the list's own.
 */
export function onePerProject(
  groups: ReadonlyArray<SidebarProjectSnapshot>,
  projects: ReadonlyArray<EnvironmentProject>,
  resolve: MessageResolver = mSource,
): ReadonlyArray<SidebarProjectSnapshot> {
  return projectRows(groups, projects, { projects: [] }).map(({ groups, name, difference }) => {
    const [lead, ...others] = groups;
    if (others.length === 0 && difference === null) return { ...lead, displayName: name };
    const memberProjects = groups.flatMap((group) => group.memberProjects);
    return {
      ...lead,
      displayName:
        difference === null
          ? name
          : `${name} · ${difference.kind === "noRepository" ? resolve(msg("no repository")) : difference.text}`,
      groupedProjectCount: memberProjects.length,
      memberProjects,
      memberProjectRefs: groups.flatMap((group) => group.memberProjectRefs),
      remoteEnvironmentLabels: [
        ...new Set(groups.flatMap((group) => group.remoteEnvironmentLabels)),
      ],
      environmentPresence: groups.every(
        (group) => group.environmentPresence === lead.environmentPresence,
      )
        ? lead.environmentPresence
        : "mixed",
      pinned: groups.some((group) => group.pinned),
    };
  });
}

/**
 * One copy of each project for a filter, with all the copies it stands for. `prefer` ranks them,
 * the lowest first. Two folders of one project on one machine stay two, as each can have its own
 * settings there; two repositories of one name are told apart by their owner.
 */
export function filterChoices<P extends EnvironmentProject>(
  projects: ReadonlyArray<P>,
  prefer: (project: P) => number,
): ReadonlyArray<{ readonly project: P; readonly copies: ReadonlyArray<P> }> {
  const same = sameProjects(projects, []);
  const byProject = new Map<string, Array<P>>();
  for (const project of projects) {
    const id = same.get(listedId(project)) ?? listedId(project);
    byProject.set(id, [...(byProject.get(id) ?? []), project]);
  }
  const choices = [...byProject.values()]
    .flatMap((copies) =>
      new Set(copies.map((copy) => copy.environmentId)).size === copies.length
        ? [copies]
        : copies.map((copy) => [copy]),
    )
    .flatMap((copies) => {
      // A copy without a repository, such as one whose folder is gone, has nothing to filter by.
      const [project] = copies.toSorted(
        (left, right) =>
          prefer(left) - prefer(right) ||
          Number(left.repositoryIdentity == null) - Number(right.repositoryIdentity == null),
      );
      return project === undefined ? [] : [{ project, copies }];
    });
  const ownersByTitle = new Map<string, Set<string | undefined>>();
  for (const { project } of choices) {
    const title = foldName(project.title);
    ownersByTitle.set(
      title,
      (ownersByTitle.get(title) ?? new Set()).add(project.repositoryIdentity?.owner),
    );
  }
  return choices.map((choice) => {
    const owner = choice.project.repositoryIdentity?.owner;
    return owner === undefined || ownersByTitle.get(foldName(choice.project.title))?.size === 1
      ? choice
      : { ...choice, project: { ...choice.project, title: `${choice.project.title} · ${owner}` } };
  });
}
