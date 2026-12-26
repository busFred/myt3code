import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { resolveEnvironmentMachineKind } from "@t3tools/contracts/server";
import { isPickableProjectMember } from "@t3tools/client-runtime/state/project-grouping";
import { useGT } from "gt-react";

import { abbreviateHomePath } from "../components/files/filePath";
import { isElectron } from "../env";
import type { SidebarProjectGroupMember, SidebarProjectSnapshot } from "../sidebarProjectGrouping";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";

/** One copy of a project, for the step that asks where a thread should run. */
export interface ProjectMachine {
  readonly project: SidebarProjectGroupMember;
  readonly label: string;
  readonly kind: EnvironmentMachineKind;
  readonly folder: string;
  readonly connected: boolean;
}

/** Lists where a project is: `first`, then this computer, then the others, with those off last. */
export function useProjectMachines() {
  const gt = useGT();
  const { environments } = useEnvironments();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const byId = new Map(environments.map((entry) => [entry.environmentId, entry] as const));
  return (
    group: Pick<SidebarProjectSnapshot, "memberProjects">,
    first: EnvironmentId | null,
  ): ReadonlyArray<ProjectMachine> => {
    const rank = ({ project, connected }: ProjectMachine) =>
      !connected
        ? 3
        : project.environmentId === first
          ? 0
          : project.environmentId === primaryEnvironmentId
            ? 1
            : 2;
    return group.memberProjects
      .filter(isPickableProjectMember)
      .map((project): ProjectMachine => {
        const environment = byId.get(project.environmentId);
        return {
          project,
          label:
            isElectron && project.environmentId === primaryEnvironmentId
              ? gt`This computer`
              : (environment?.label ?? project.environmentLabel ?? project.environmentId),
          kind: resolveEnvironmentMachineKind(environment?.serverConfig ?? null),
          folder: abbreviateHomePath(
            project.workspaceRoot,
            environment?.serverConfig?.homeDirectory,
          ),
          connected: environment?.connection.phase === "connected",
        };
      })
      .toSorted(
        (left, right) =>
          rank(left) - rank(right) ||
          left.label.localeCompare(right.label) ||
          left.folder.localeCompare(right.folder),
      );
  };
}
