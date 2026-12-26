import { canonicalizeJson } from "@t3tools/contracts/canonicalDigest";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EverywhereSettings } from "@t3tools/contracts/everywhereSettings";
import type { ServerSettings } from "@t3tools/contracts/settings";
import {
  type EverywhereScope,
  everywhereKey,
  isClientSetting,
  readServerSetting,
  sameValue,
  valueOnMachine,
} from "@t3tools/shared/everywhereSettings";
import type * as Schema from "effect/Schema";
import { msg } from "gt-react";

export interface EverywhereMachine {
  readonly id: EnvironmentId;
  readonly label: string;
  /** Null while it is not connected. */
  readonly settings: ServerSettings | null;
  /** False on a version that keeps only its own values. */
  readonly keepsEverywhere: boolean;
  /** The computer this app runs on. */
  readonly here?: boolean;
}

export interface EverywhereProject {
  /** From `everywhereProjectKey`. */
  readonly key: string;
  readonly label: string;
  /** What its copies hold today, by the JSON form of the setting; from t3.json when only that has it. */
  readonly own?: { readonly value: Schema.Json; readonly fromFile: boolean } | undefined;
}

/** `value` undefined: the same as everywhere. */
export interface Difference {
  readonly value: Schema.Json | undefined;
}

export interface SettingPlaces {
  readonly everywhere: Schema.Json | undefined;
  readonly machines: ReadonlyArray<EverywhereMachine & Difference>;
  readonly projects: ReadonlyArray<EverywhereProject & Difference & { readonly fromFile: boolean }>;
  /** Names for "Different for …", projects first. */
  readonly differentFor: ReadonlyArray<string>;
}

/**
 * Before anyone sets a setting everywhere, "everywhere" is what most machines hold, and this
 * computer's value when none leads.
 */
export function commonValue(
  setting: string,
  machines: ReadonlyArray<EverywhereMachine>,
  hereId: string | null,
): Schema.Json | undefined {
  const counts = new Map<string, { value: Schema.Json; count: number; here: boolean }>();
  for (const { id, settings } of machines) {
    const value = settings === null ? undefined : readServerSetting(settings, setting);
    if (value === undefined) continue;
    const text = canonicalizeJson(value);
    const seen = counts.get(text) ?? { value, count: 0, here: false };
    counts.set(text, { value, count: seen.count + 1, here: seen.here || id === hereId });
  }
  return [...counts.values()].sort(
    (left, right) => right.count - left.count || Number(right.here) - Number(left.here),
  )[0]?.value;
}

/** Where a setting is the same and where it differs, for its row and its window. */
export function settingPlaces(input: {
  readonly setting: string;
  readonly entries: EverywhereSettings;
  readonly machines: ReadonlyArray<EverywhereMachine>;
  readonly projects: ReadonlyArray<EverywhereProject>;
  readonly hereId: string | null;
  /** This app's own value, for a `client.` setting nobody set everywhere yet. */
  readonly clientValue?: Schema.Json | undefined;
}): SettingPlaces {
  const { setting, entries, hereId } = input;
  const forApps = isClientSetting(setting);
  const live = (machine: EverywhereMachine) =>
    machine.settings === null ? undefined : readServerSetting(machine.settings, setting);
  const only = input.machines.length === 1 ? input.machines[0] : undefined;
  // With one machine there is nothing to differ from.
  const onlyValue =
    only === undefined ? undefined : (valueOnMachine(entries, setting, only.id) ?? live(only));
  const shared = entries[setting]?.value;
  const everywhere =
    onlyValue !== undefined
      ? onlyValue
      : shared !== undefined
        ? shared
        : forApps
          ? input.clientValue
          : commonValue(setting, input.machines, hereId);

  const machines = input.machines.map((machine) => {
    if (only !== undefined) return { ...machine, value: undefined };
    const chosen = entries[everywhereKey(setting, { kind: "machine", id: machine.id })];
    if (chosen?.value !== undefined) return { ...machine, value: chosen.value };
    const own = live(machine);
    // It follows from the first value set everywhere on; until then, and on an older version,
    // what it holds decides.
    const decides = !machine.keepsEverywhere || shared === undefined;
    return { ...machine, value: decides && !sameValue(own, everywhere) ? own : undefined };
  });
  const projects = input.projects.map((project) => {
    const chosen = entries[everywhereKey(setting, { kind: "project", key: project.key })];
    const own = chosen === undefined || project.own?.fromFile ? project.own : undefined;
    return {
      ...project,
      value: chosen?.value === undefined ? own?.value : chosen.value,
      fromFile: chosen?.value === undefined && own?.fromFile === true,
    };
  });
  return {
    everywhere,
    machines,
    projects,
    differentFor: differentFor(projects, machines),
  };
}

export function differentForText([first, second, third, ...rest]: ReadonlyArray<string>) {
  if (first === undefined) return null;
  if (second === undefined) return msg`Different for ${{ first }}`;
  if (third === undefined) return msg`Different for ${{ first }} and ${{ second }}`;
  return rest.length === 0
    ? msg`Different for ${{ first }}, ${{ second }} and ${{ third }}`
    : msg`Different for ${{ first }}, ${{ second }} and ${{ more: rest.length + 1 }} more`;
}

/** One row's part of a setting that is saved as a whole, such as the style of commit messages. */
export interface SettingPart {
  readonly read: (whole: Schema.Json) => Schema.Json;
  readonly write: (whole: Schema.Json, part: Schema.Json) => Schema.Json;
}

const differentFor = (
  projects: ReadonlyArray<EverywhereProject & Difference>,
  machines: ReadonlyArray<EverywhereMachine & Difference>,
) =>
  [...projects, ...machines].filter(({ value }) => value !== undefined).map(({ label }) => label);

/** The same places, seen from one part: a place that differs only in another part is the same. */
export function placesOfPart(places: SettingPlaces, part: SettingPart): SettingPlaces {
  const { everywhere } = places;
  if (everywhere === undefined) return places;
  const shared = part.read(everywhere);
  const own = <Place extends Difference>(place: Place): Place => {
    const value = place.value === undefined ? undefined : part.read(place.value);
    return { ...place, value: sameValue(value, shared) ? undefined : value };
  };
  const projects = places.projects.map(own);
  const machines = places.machines.map(own);
  return { everywhere: shared, projects, machines, differentFor: differentFor(projects, machines) };
}

/** Several settings that one row shows, as one value: an object by setting name. */
export function placesTogether(
  names: ReadonlyArray<string>,
  each: ReadonlyArray<SettingPlaces>,
): SettingPlaces {
  const [first] = each;
  const everywhere = each.map((places) => places.everywhere);
  if (first === undefined || everywhere.some((value) => value === undefined)) {
    return first === undefined || first.everywhere === undefined
      ? { everywhere: undefined, machines: [], projects: [], differentFor: [] }
      : { ...first, everywhere: undefined };
  }
  const join = (values: ReadonlyArray<Schema.Json | undefined>) =>
    values.every((value) => value === undefined)
      ? undefined
      : Object.fromEntries(
          names.map((name, index) => [name, values[index] ?? everywhere[index] ?? null]),
        );
  const machines = first.machines.map((machine, index) => ({
    ...machine,
    value: join(each.map((places) => places.machines[index]?.value)),
  }));
  const projects = first.projects.map((project, index) => ({
    ...project,
    value: join(each.map((places) => places.projects[index]?.value)),
  }));
  return {
    everywhere: Object.fromEntries(names.map((name, index) => [name, everywhere[index] ?? null])),
    machines,
    projects,
    differentFor: differentFor(projects, machines),
  };
}

export interface PlaceChange {
  readonly scope: EverywhereScope;
  readonly value: Schema.Json | undefined;
}

/** What to save, whole by whole, when one part changes; `value` undefined makes it the same again. */
export function changesForPart(
  places: SettingPlaces,
  part: SettingPart,
  scope: EverywhereScope,
  value: Schema.Json | undefined,
): ReadonlyArray<PlaceChange> {
  const { everywhere } = places;
  if (everywhere === undefined) return [];
  const machineScope = ({ id }: EverywhereMachine): EverywhereScope => ({ kind: "machine", id });
  const projectScope = ({ key }: EverywhereProject): EverywhereScope => ({ kind: "project", key });
  if (scope.kind !== "everywhere") {
    const place =
      scope.kind === "machine"
        ? places.machines.find(({ id }) => id === scope.id)
        : places.projects.find(({ key }) => key === scope.key);
    const whole = part.write(place?.value ?? everywhere, value ?? part.read(everywhere));
    return [{ scope, value: sameValue(whole, everywhere) ? undefined : whole }];
  }
  if (value === undefined) return [];
  // A place that differs only in another part keeps that and follows this one.
  const follow = (place: Difference, own: EverywhereScope): ReadonlyArray<PlaceChange> =>
    place.value !== undefined && sameValue(part.read(place.value), part.read(everywhere))
      ? [{ scope: own, value: part.write(place.value, value) }]
      : [];
  return [
    { scope, value: part.write(everywhere, value) },
    ...places.projects.flatMap((place) => follow(place, projectScope(place))),
    ...places.machines.flatMap((place) => follow(place, machineScope(place))),
  ];
}
