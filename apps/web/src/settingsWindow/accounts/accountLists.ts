import type { EnvironmentId, EverywhereSettings, ProviderInstanceId } from "@t3tools/contracts";
import {
  accountSettingKey,
  type AccountSettingName,
  modelSet,
} from "@t3tools/shared/everywhereAccounts";
import {
  EVERYWHERE,
  everywhereKey,
  sameValue,
  valueOnMachine,
} from "@t3tools/shared/everywhereSettings";

import type { EverywhereChange } from "../everywhere/everywhereStore";
import { type ModelList, type ModelListMachine, resolveModelLists, sameList } from "./modelLists";

type Part = keyof ModelList;

const PARTS: ReadonlyArray<readonly [part: Part, setting: AccountSettingName]> = [
  ["hidden", "accountHiddenModels"],
  ["starred", "accountStarredModels"],
  ["order", "accountModelOrder"],
];

export interface AccountMachine extends ModelListMachine {
  /** Keeps values for everywhere; an older version only has what it is told while connected. */
  readonly keepsEverywhere: boolean;
}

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
  saved: ReadonlyArray<AccountMachine>,
  entries: EverywhereSettings,
  hereId: EnvironmentId | null,
): AccountLists {
  const machines = saved.map((machine): AccountMachine => {
    if (!machine.keepsEverywhere) return machine;
    const list: Record<Part, ReadonlyArray<string>> = { ...machine.list };
    for (const [part, name] of PARTS) {
      const value = valueOnMachine(
        entries,
        accountSettingKey(name, accountId),
        machine.environmentId,
      );
      if (Array.isArray(value)) list[part] = value as ReadonlyArray<string>;
    }
    return { ...machine, list };
  });
  const [only] = machines;
  // With one machine there is nothing to differ from.
  if (only !== undefined && machines.length === 1) {
    return { machines, everywhere: only.list, own: new Set() };
  }
  const everywhere: Record<Part, ReadonlyArray<string>> = {
    ...resolveModelLists(machines, hereId).everywhere,
  };
  for (const [part, name] of PARTS) {
    const value = entries[accountSettingKey(name, accountId)]?.value;
    if (Array.isArray(value)) everywhere[part] = value as ReadonlyArray<string>;
  }
  const own = machines.filter(
    (machine) =>
      (machine.keepsEverywhere &&
        PARTS.some(([, name]) => ownEntry(entries, name, accountId, machine) !== undefined)) ||
      !sameList({ ...machine, list: everywhere }, machine),
  );
  return { machines, everywhere, own: new Set(own.map(({ environmentId }) => environmentId)) };
}

const ownEntry = (
  entries: EverywhereSettings,
  name: AccountSettingName,
  accountId: ProviderInstanceId,
  { environmentId }: AccountMachine,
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
    const entryOf = (machine: AccountMachine) => ownEntry(entries, name, accountId, machine);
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
          .filter((machine) => machine !== target)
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
