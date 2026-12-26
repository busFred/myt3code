import { useAtomValue } from "@effect/atom-react";
import { canonicalizeJson } from "@t3tools/contracts/canonicalDigest";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { EverywhereSettings } from "@t3tools/contracts/everywhereSettings";
import { PROJECT_FILE_BACKED_SETTINGS, type T3ProjectFile } from "@t3tools/contracts/t3ProjectFile";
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
  readTrustedEntries,
  setDifference,
  setProjectOnOlderMachines,
  standardValue,
  subscribeClientSetting,
} from "./everywhereStore";
import {
  changesForPart,
  type EverywhereMachine,
  type EverywhereProject,
  placesOfPart,
  placesTogether,
  type SettingPart,
  type SettingPlaces,
  settingPlaces,
} from "./scopes";

interface ProjectCopy {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
}

interface ProjectWithCopies {
  readonly key: string;
  readonly label: string;
  readonly copies: ReadonlyArray<ProjectCopy>;
}

/** The user's projects, one for all copies of the same repository folder. */
function useProjectsWithCopies(): ReadonlyArray<ProjectWithCopies> {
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
  /** T3 Code's own value; undefined where it has none. */
  readonly standard: Schema.Json | undefined;
}

/**
 * Where a setting, one part of it, or several that one row shows are the same and where they
 * differ, and how to change that.
 */
export function useEverywhereSetting(
  setting: string | ReadonlyArray<string>,
  part?: SettingPart,
): EverywhereSetting {
  const names = typeof setting === "string" ? [setting] : setting;
  const entries = useAtomValue(everywhereEntriesAtom);
  const machines = useAtomValue(everywhereMachinesAtom);
  const projects = useProjectsWithCopies();
  const fileMembers = names.some(isFileBacked)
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
    return canonicalizeJson(
      names.map((name) => (isClientSetting(name) ? (readClientSetting(name) ?? null) : null)),
    );
  });
  const clientValues = JSON.parse(clientText) as ReadonlyArray<Schema.Json>;
  const placesIn = (entries: EverywhereSettings) =>
    names.map((name, index) =>
      settingPlaces({
        setting: name,
        entries,
        machines,
        projects: canDifferPerProject(name)
          ? projects.map(({ key, label, copies }) => ({
              key,
              label,
              own: ownProjectValue(name, copies, machines, files),
            }))
          : [],
        hereId: machines.find(({ here }) => here)?.id ?? null,
        clientValue: isClientSetting(name) ? clientValues[index] : undefined,
      }),
    );
  const wholeIn = (entries: EverywhereSettings) => {
    const each = placesIn(entries);
    const [first] = each;
    return typeof setting === "string" && first !== undefined ? first : placesTogether(names, each);
  };
  const whole = wholeIn(entries);
  const saveOne = (name: string, scope: EverywhereScope, value: Schema.Json | undefined) => {
    setDifference(name, scope, value);
    if (scope.kind !== "project") return;
    const copies = projects.find(({ key }) => key === scope.key)?.copies ?? [];
    setProjectOnOlderMachines(copies, name, value);
  };
  const save = (scope: EverywhereScope, value: Schema.Json | undefined) => {
    if (typeof setting === "string") return saveOne(setting, scope, value);
    for (const name of names) {
      const values = value as Readonly<Record<string, Schema.Json>> | undefined;
      saveOne(name, scope, values?.[name]);
    }
  };
  const standards = names.map(standardValue);
  const standard =
    typeof setting === "string"
      ? standards[0]
      : standards.includes(undefined)
        ? undefined
        : (Object.fromEntries(names.map((name, index) => [name, standards[index]])) as Schema.Json);
  if (part === undefined) return { places: whole, set: save, standard };
  return {
    places: placesOfPart(whole, part),
    standard: part.read(standard ?? null),
    set: (scope, value) => {
      // The other parts are saved along, so they must not come from just anyone.
      for (const change of changesForPart(wholeIn(readTrustedEntries()), part, scope, value)) {
        save(change.scope, change.value);
      }
    },
  };
}
