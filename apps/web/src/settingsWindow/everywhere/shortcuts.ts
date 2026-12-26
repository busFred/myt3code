import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  everywhereKey,
  EVERYWHERE,
  type EverywhereScope,
  sameValue,
  valueOnMachine,
} from "@t3tools/shared/everywhereSettings";
import {
  readShortcutValue,
  shortcutOf,
  shortcutSetting,
  shortcutValue,
  shownShortcuts,
  toShortcut,
} from "@t3tools/shared/everywhereShortcuts";

import type { ShortcutChange } from "~/components/settings/SettingsScopeContext";
import { keybindingBase } from "~/keybindingPreset";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { isOwnMachine } from "~/state/ownMachines";
import { serverEnvironment } from "~/state/server";

import { everywhereEntriesAtom, everywhereMachinesAtom, setDifferences } from "./everywhereStore";

/**
 * Changes a command's keys on every machine with the operating system of `environmentId`, or only
 * there when it has keys of its own. False where an older version has to be asked directly.
 */
export function changeShortcut(
  environmentId: EnvironmentId,
  { command, add, remove, reset = false }: ShortcutChange,
): boolean {
  const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
  if (
    config?.environment.capabilities.everywhereSettings !== true ||
    !isOwnMachine(environmentId)
  ) {
    return false;
  }
  const base = keybindingBase(config);
  const setting = shortcutSetting(config.environment.platform.os, command);
  const entries = appAtomRegistry.get(everywhereEntriesAtom);
  // The entry is ahead of the machine's answer when two changes follow each other quickly.
  const known = readShortcutValue(valueOnMachine(entries, setting, environmentId), command);
  const before =
    known === undefined
      ? shortcutValue(
          config.keybindings.filter((rule) => rule.command === command).map(shortcutOf),
          command,
          base,
        )
      : known;
  const [added, removed] = [add, remove].map((rule) =>
    rule === undefined ? undefined : toShortcut(rule),
  );
  const after = reset
    ? null
    : shortcutValue(
        [
          ...shownShortcuts(before, command, base).filter(
            (shortcut) => !sameValue(shortcut, removed) && !sameValue(shortcut, added),
          ),
          ...(added === undefined ? [] : [added]),
        ],
        command,
        base,
      );
  if (readShortcutValue(after, command) === undefined) return false;
  const machine: EverywhereScope = { kind: "machine", id: environmentId };
  const differs =
    appAtomRegistry.get(everywhereMachinesAtom).length > 1 &&
    entries[everywhereKey(setting, machine)]?.value !== undefined;
  setDifferences([
    differs
      ? {
          setting,
          scope: machine,
          value: sameValue(after, entries[setting]?.value) ? undefined : after,
        }
      : { setting, scope: EVERYWHERE, value: after, base: before },
  ]);
  return true;
}
