import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EverywhereSettings } from "@t3tools/contracts/everywhereSettings";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerSettings } from "@t3tools/contracts/settings";
import {
  ACCOUNT_SETTING_DEFAULTS,
  accountSettingKey,
  type AccountSettingName,
  modelSet,
  parseAccountSetting,
} from "@t3tools/shared/everywhereAccounts";
import {
  EVERYWHERE,
  everywhereKey,
  keepOwnValues,
  readServerSetting,
  sameValue,
  valueOnMachine,
} from "@t3tools/shared/everywhereSettings";

import type { EverywhereChange } from "../everywhere/everywhereStore";
import {
  type ModelList,
  type ModelListMachine,
  modelsOnAnyMachine,
  resolveModelLists,
  sameList,
} from "./modelLists";

type Part = keyof ModelList;

const PARTS: ReadonlyArray<readonly [part: Part, setting: AccountSettingName]> = [
  ["hidden", "accountHiddenModels"],
  ["starred", "accountStarredModels"],
  ["order", "accountModelOrder"],
];

export interface AccountMachine extends ModelListMachine {
  readonly connected: boolean;
  /** Keeps values for everywhere; an older version only has what it is told while connected. */
  readonly keepsEverywhere: boolean;
  /** The entries that hold there. */
  readonly entries: EverywhereSettings;
}

/** `list` null: this app never saw what the machine has. */
export type SavedAccountMachine = Omit<AccountMachine, "list" | "entries"> & {
  readonly list: ModelList | null;
  /** What a machine that is off had saved when this app last saw it. */
  readonly lastSeen?: ServerSettings | undefined;
};

export interface AccountLists {
  readonly machines: ReadonlyArray<AccountMachine>;
  readonly everywhere: ModelList;
  /** The machines with a list of their own. */
  readonly own: ReadonlySet<EnvironmentId>;
}

const partValue = (part: Part, list: ModelList) =>
  part === "order" ? list.order : modelSet(list[part]);
const machineScope = (id: string) => ({ kind: "machine", id }) as const;

/**
 * An account's list everywhere and on each machine. `machines` come with what each has saved; the
 * entries say more: what a machine is about to have, and which one keeps its own. For a part
 * nobody set everywhere yet, "everywhere" is what most machines share.
 */
export function resolveAccountLists(
  accountId: ProviderInstanceId,
  saved: ReadonlyArray<SavedAccountMachine>,
  entries: EverywhereSettings,
  hereId: EnvironmentId | null,
): AccountLists {
  const withEntries = (list: ModelList, valueOf: (setting: string) => unknown): ModelList => {
    const parts: Record<Part, ReadonlyArray<string>> = { ...list };
    for (const [part, name] of PARTS) {
      const value = valueOf(accountSettingKey(name, accountId));
      if (Array.isArray(value)) parts[part] = value as ReadonlyArray<string>;
    }
    return parts;
  };
  const resolved = (machine: SavedAccountMachine, list: ModelList): AccountMachine => {
    const there = entriesOn(machine, accountId, entries);
    return {
      ...machine,
      entries: there,
      list: machine.keepsEverywhere
        ? withEntries(list, (setting) => valueOnMachine(there, setting, machine.environmentId))
        : list,
    };
  };
  const known = saved.flatMap((machine) =>
    machine.list === null ? [] : [resolved(machine, machine.list)],
  );
  const connected = known.filter((machine) => machine.connected);
  const everywhere = withEntries(
    resolveModelLists(connected.length > 0 ? connected : known, hereId).everywhere,
    (setting) => entries[setting]?.value,
  );
  const allModels = modelsOnAnyMachine(known);
  const machines = saved.map(
    (machine) =>
      known.find(({ environmentId }) => environmentId === machine.environmentId) ??
      // Nothing says it differs, or which models it lacks.
      resolved({ ...machine, models: allModels }, everywhere),
  );
  const [only] = machines;
  // With one machine there is nothing to differ from.
  if (only !== undefined && machines.length === 1) {
    return { machines, everywhere: only.list, own: new Set() };
  }
  const own = machines.filter(
    (machine) =>
      (machine.keepsEverywhere &&
        PARTS.some(([, name]) => ownEntry(name, accountId, machine) !== undefined)) ||
      !sameList({ ...machine, list: everywhere }, machine),
  );
  return { machines, everywhere, own: new Set(own.map(({ environmentId }) => environmentId)) };
}

/** A machine that was off keeps what it has of its own when it hears of a setting; foresee that. */
function entriesOn(
  { environmentId, lastSeen }: SavedAccountMachine,
  accountId: ProviderInstanceId,
  entries: EverywhereSettings,
): EverywhereSettings {
  if (lastSeen === undefined) return entries;
  const ofAccount = PARTS.flatMap(([, name]) => {
    const setting = accountSettingKey(name, accountId);
    return [setting, everywhereKey(setting, machineScope(environmentId))];
  });
  return keepOwnValues({
    known: lastSeen.everywhere,
    entries: Object.fromEntries(
      ofAccount.flatMap((key) => (entries[key] === undefined ? [] : [[key, entries[key]]])),
    ),
    machineId: environmentId,
    read: (setting) => readServerSetting(lastSeen, setting),
    defaultOf: lastSeen.joinedEverywhereNew
      ? (setting) => {
          const account = parseAccountSetting(setting);
          return account === null ? undefined : ACCOUNT_SETTING_DEFAULTS[account.name];
        }
      : undefined,
  });
}

const ownEntry = (
  name: AccountSettingName,
  accountId: ProviderInstanceId,
  { environmentId, entries }: AccountMachine,
) => entries[everywhereKey(accountSettingKey(name, accountId), machineScope(environmentId))]?.value;

/**
 * What to save so that `next` applies in `scope`, null being everywhere. Only the parts that
 * changed: someone may be changing another one on another computer.
 */
export function modelListChanges(
  accountId: ProviderInstanceId,
  { machines, everywhere, own }: AccountLists,
  entries: EverywhereSettings,
  scope: EnvironmentId | null,
  next: ModelList,
): ReadonlyArray<EverywhereChange> {
  const keepers = machines.filter((machine) => machine.keepsEverywhere);
  const target = keepers.find(({ environmentId }) => environmentId === scope);
  return PARTS.flatMap(([part, name]): ReadonlyArray<EverywhereChange> => {
    const setting = accountSettingKey(name, accountId);
    const value = [...partValue(part, next)];
    const shared = [...partValue(part, everywhere)];
    const isNew = entries[setting] === undefined;
    const entryOf = (machine: AccountMachine) => ownEntry(name, accountId, machine);
    const change = (machine: AccountMachine, own: Array<string> | undefined): EverywhereChange => ({
      setting,
      scope: machineScope(machine.environmentId),
      value: own,
    });
    const keep = (machine: AccountMachine) => change(machine, [...partValue(part, machine.list)]);

    if (scope !== null) {
      if (target === undefined) return [];
      const follows = sameValue(value, shared);
      const has = entryOf(target);
      if (follows ? has === undefined && !isNew : sameValue(value, has)) return [];
      if (!isNew) return [change(target, follows ? undefined : value)];
      // Nobody can follow or differ before there is a value for everywhere.
      if (sameValue(value, partValue(part, target.list))) return [];
      return [
        ...keepers
          .filter((machine) => machine !== target && machine.connected)
          .map((machine) =>
            own.has(machine.environmentId) ? keep(machine) : change(machine, undefined),
          ),
        { setting, scope: EVERYWHERE, value: shared },
        change(target, follows ? undefined : value),
      ];
    }

    if (sameValue(value, shared)) return [];
    return [
      ...keepers.flatMap((machine) => {
        // One that is off settles this itself when it hears of the setting: it knows its own list.
        if (isNew && !machine.connected) return [];
        if (own.has(machine.environmentId)) {
          // Its list is its own as a whole, also where only a part was changed on the phone.
          return entryOf(machine) === undefined ? [keep(machine)] : [];
        }
        // What it has saved can differ in ways the picker does not show; it follows all the same.
        return isNew || entryOf(machine) !== undefined ? [change(machine, undefined)] : [];
      }),
      { setting, scope: EVERYWHERE, value },
    ];
  });
}
