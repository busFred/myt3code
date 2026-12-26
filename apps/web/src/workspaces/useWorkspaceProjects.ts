import { useAtomValue } from "@effect/atom-react";
import { pickableProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { useSidebarProjectGroups } from "../hooks/useSidebarProjectGroups";
import { useProjects } from "../state/entities";
import { environmentCatalog } from "../connection/catalog";
import { environmentShell } from "../state/shell";
import { useEnvironmentIdentities } from "../state/environments";

const NO_MACHINES: ReadonlySet<EnvironmentId> = new Set();

/** Machines whose projects are all known: one still loading must not look like it lost some. */
const loadedMachinesAtom = Atom.make(
  (get): ReadonlySet<EnvironmentId> =>
    new Set(
      [...get(environmentCatalog.catalogValueAtom).entries.keys()].filter(
        (environmentId) => get(environmentShell.statusAtom(environmentId)) === "live",
      ),
    ),
).pipe(Atom.withLabel("web-workspace-loaded-machines"));

export const useLoadedMachines = () => useAtomValue(loadedMachinesAtom);

/** The projects as the list shows them, without "No project", and which machines they are from. */
export function useSidebarWorkspaceProjects() {
  const groups = useSidebarProjectGroups(NO_MACHINES);
  const projects = useProjects();
  const labels = new Map(
    useEnvironmentIdentities().map(({ environmentId, label }) => [environmentId, label] as const),
  );
  return {
    // An archived copy still belongs to its project's row.
    groups: [...pickableProjectGroups(groups), ...groups.filter((group) => group.archived)].filter(
      (group) => !group.isScratch,
    ),
    projects,
    loadedMachines: useLoadedMachines(),
    machineLabel: (machine: EnvironmentId) => labels.get(machine),
  };
}
