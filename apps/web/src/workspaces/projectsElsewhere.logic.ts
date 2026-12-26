import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import {
  deriveLogicalProjectKeyFromSettings,
  type ProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { everywhereProjectKey } from "@t3tools/shared/everywhereSettings";

const MOST_PER_MACHINE = 4;
const MOST_IN_ALL = 8;

const elsewhereKeyOf = (project: EnvironmentProject) =>
  everywhereProjectKey({ ...project, projectId: project.id });

export interface ProjectElsewhere {
  readonly key: string;
  readonly project: EnvironmentProject;
  /** Every machine that has it, the one searched first. */
  readonly machines: ReadonlyArray<EnvironmentId>;
}

/**
 * The offered projects without a copy on a machine that could be cloned to it, each from one
 * machine that can be searched. "Add to another machine" goes by the list's grouping when it says
 * what a machine has already, so a project it would refuse is left out as well.
 */
export function projectsElsewhere(input: {
  readonly environmentId: EnvironmentId;
  readonly offered: ReadonlyArray<EnvironmentProject>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly grouping: ProjectGroupingSettings;
  readonly searchable: ReadonlySet<EnvironmentId>;
}): ReadonlyArray<ProjectElsewhere> {
  const { environmentId, grouping, searchable } = input;
  const groupOf = (project: EnvironmentProject) =>
    deriveLogicalProjectKeyFromSettings(project, grouping);
  const here = input.projects.filter((project) => project.environmentId === environmentId);
  const keysHere = new Set(here.map(elsewhereKeyOf));
  const groupsHere = new Set(here.map(groupOf));

  const byKey = new Map<string, EnvironmentProject[]>();
  for (const project of input.offered) {
    if (project.environmentId === environmentId || project.isScratch || project.archivedAt)
      continue;
    if (!project.repositoryIdentity?.locator.remoteUrl) continue;
    const key = elsewhereKeyOf(project);
    if (keysHere.has(key) || groupsHere.has(groupOf(project))) continue;
    byKey.set(key, [...(byKey.get(key) ?? []), project]);
  }

  const perMachine = new Map<EnvironmentId, number>();
  const found: Array<ProjectElsewhere> = [];
  for (const [key, copies] of byKey) {
    if (found.length === MOST_IN_ALL) break;
    const project = copies.find(
      (copy) =>
        searchable.has(copy.environmentId) &&
        (perMachine.get(copy.environmentId) ?? 0) < MOST_PER_MACHINE,
    );
    if (project === undefined) continue;
    perMachine.set(project.environmentId, (perMachine.get(project.environmentId) ?? 0) + 1);
    const others = copies.map((copy) => copy.environmentId);
    found.push({ key, project, machines: [...new Set([project.environmentId, ...others])] });
  }
  return found;
}
