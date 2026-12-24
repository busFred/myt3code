import {
  canonicalizeJson,
  type EnvironmentId,
  type EverywhereSettings,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  everywhereKey,
  isClientSetting,
  readServerSetting,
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

const same = (left: Schema.Json | undefined, right: Schema.Json | undefined) =>
  left === undefined || right === undefined
    ? left === right
    : canonicalizeJson(left) === canonicalizeJson(right);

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
    return { ...machine, value: decides && !same(own, everywhere) ? own : undefined };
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
    differentFor: [...projects, ...machines]
      .filter(({ value }) => value !== undefined)
      .map(({ label }) => label),
  };
}

export function differentForText([first, second, ...rest]: ReadonlyArray<string>) {
  if (first === undefined) return null;
  if (second === undefined) return msg`Different for ${{ first }}`;
  return rest.length === 0
    ? msg`Different for ${{ first }} and ${{ second }}`
    : msg`Different for ${{ first }}, ${{ second }} and ${{ more: rest.length }} more`;
}
