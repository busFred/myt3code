import { useAtomValue } from "@effect/atom-react";
import {
  canonicalizeJson,
  type EnvironmentId,
  PROJECT_FILE_BACKED_SETTINGS,
  type ProjectId,
  type T3ProjectFile,
} from "@t3tools/contracts";
import {
  canDifferPerProject,
  type EverywhereScope,
  everywhereProjectKey,
  isClientSetting,
  readProjectSetting,
} from "@t3tools/shared/everywhereSettings";
import type * as Schema from "effect/Schema";
import { useSyncExternalStore } from "react";

import {
  memberProjectFilesAtom,
  type ProjectFileMember,
} from "~/components/settings/SettingsScopeContext";
import { useProjects } from "~/state/entities";

import {
  everywhereEntriesAtom,
  everywhereMachinesAtom,
  readClientSetting,
  setDifference,
  setProjectOnOlderMachines,
  subscribeClientSetting,
} from "./everywhereStore";
import {
  changesForPart,
  type EverywhereMachine,
  type EverywhereProject,
  placesOfPart,
  type SettingPart,
  type SettingPlaces,
  settingPlaces,
} from "./scopes";

interface ProjectCopy {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
}

export interface ProjectWithCopies {
  readonly key: string;
  readonly label: string;
  readonly copies: ReadonlyArray<ProjectCopy>;
}

/** The user's projects, one for all copies of the same repository folder. */
export function useProjectsWithCopies(): ReadonlyArray<ProjectWithCopies> {
  const projects = useProjects();
  const machines = useAtomValue(everywhereMachinesAtom);
  const own = new Set<string>(machines.map(({ id }) => id));
  const byKey = new Map<string, { key: string; label: string; copies: ProjectCopy[] }>();
  for (const project of projects) {
    if (project.archivedAt != null || !own.has(project.environmentId)) continue;
    const key = everywhereProjectKey({ ...project, projectId: project.id });
    const known = byKey.get(key) ?? { key, label: project.title, copies: [] };
    known.copies.push({
      environmentId: project.environmentId,
      projectId: project.id,
      workspaceRoot: project.workspaceRoot,
    });
    byKey.set(key, known);
  }
  return [...byKey.values()].sort((left, right) => left.label.localeCompare(right.label));
}

const isFileBacked = (setting: string): setting is keyof typeof PROJECT_FILE_BACKED_SETTINGS =>
  Object.hasOwn(PROJECT_FILE_BACKED_SETTINGS, setting);

function ownProjectValue(
  setting: string,
  copies: ReadonlyArray<ProjectCopy>,
  machines: ReadonlyArray<EverywhereMachine>,
  files: ReadonlyMap<string, T3ProjectFile | null>,
): EverywhereProject["own"] {
  for (const { environmentId, projectId } of copies) {
    const settings = machines.find(({ id }) => id === environmentId)?.settings;
    const value = settings ? readProjectSetting(settings, projectId, setting) : undefined;
    if (value !== undefined) return { value, fromFile: false };
  }
  if (!isFileBacked(setting)) return undefined;
  for (const { environmentId, projectId } of copies) {
    const file = files.get(`${environmentId}/${projectId}`);
    const value = file?.[PROJECT_FILE_BACKED_SETTINGS[setting].field];
    if (value !== undefined) return { value, fromFile: true };
  }
  return undefined;
}

export interface EverywhereSetting {
  readonly places: SettingPlaces;
  /** Saves a value for everywhere, a machine or a project; undefined makes it the same again. */
  readonly set: (scope: EverywhereScope, value: Schema.Json | undefined) => void;
}

/** Where a setting, or one part of it, is the same and where it differs, and how to change that. */
export function useEverywhereSetting(setting: string, part?: SettingPart): EverywhereSetting {
  const entries = useAtomValue(everywhereEntriesAtom);
  const machines = useAtomValue(everywhereMachinesAtom);
  const withProjects = canDifferPerProject(setting);
  const projects = useProjectsWithCopies();
  const fileMembers = isFileBacked(setting)
    ? projects.flatMap(({ copies }) =>
        copies.map(({ environmentId, projectId, workspaceRoot }): ProjectFileMember => [
          environmentId,
          workspaceRoot,
          `${environmentId}/${projectId}`,
        ]),
      )
    : [];
  const files = useAtomValue(memberProjectFilesAtom(JSON.stringify(fileMembers)));
  // A string, so that equal values keep the same snapshot.
  const clientText = useSyncExternalStore(subscribeClientSetting, () => {
    const value = isClientSetting(setting) ? readClientSetting(setting) : undefined;
    return value === undefined ? undefined : canonicalizeJson(value);
  });
  const whole = settingPlaces({
    setting,
    entries,
    machines,
    projects: withProjects
      ? projects.map(({ key, label, copies }) => ({
          key,
          label,
          own: ownProjectValue(setting, copies, machines, files),
        }))
      : [],
    hereId: machines.find(({ here }) => here)?.id ?? null,
    clientValue: clientText === undefined ? undefined : (JSON.parse(clientText) as Schema.Json),
  });
  const save = (scope: EverywhereScope, value: Schema.Json | undefined) => {
    setDifference(setting, scope, value);
    if (scope.kind !== "project") return;
    const copies = projects.find(({ key }) => key === scope.key)?.copies ?? [];
    setProjectOnOlderMachines(copies, setting, value);
  };
  if (part === undefined) return { places: whole, set: save };
  return {
    places: placesOfPart(whole, part),
    set: (scope, value) => {
      for (const change of changesForPart(whole, part, scope, value)) {
        save(change.scope, change.value);
      }
    },
  };
}
