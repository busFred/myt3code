import { useAtomValue } from "@effect/atom-react";
import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import { everywhereKey, type EverywhereScope } from "@t3tools/shared/everywhereSettings";
import {
  parseShortcutSetting,
  readShortcutValue,
  shortcutEntries,
  type ShortcutValue,
  shownShortcuts,
} from "@t3tools/shared/everywhereShortcuts";
import { compileResolvedKeybindingRule } from "@t3tools/shared/keybindings";
import { T, useGT, useMessages } from "gt-react";

import { commandLabel } from "~/components/settings/KeybindingsSettings.logic";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
import { InlineButton } from "~/components/ui/button";
import { formatShortcutLabel } from "~/keybindings";
import { keybindingBase } from "~/keybindingPreset";

import { ValueText } from "../ui/controls";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { everywhereEntriesAtom, everywhereMachinesAtom, setDifference } from "./everywhereStore";

/** The shortcuts this machine has of its own, and the way back to those of its system. */
export function OwnShortcuts() {
  const gt = useGT();
  const m = useMessages();
  const { environment } = useSettingsScope();
  const entries = useAtomValue(everywhereEntriesAtom);
  const machines = useAtomValue(everywhereMachinesAtom);
  const config = environment?.serverConfig;
  if (!environment || !config || machines.length < 2) return null;
  const { environmentId } = environment;
  const base = keybindingBase(config);
  const scope: EverywhereScope = { kind: "machine", id: environmentId };
  const keys = (value: ShortcutValue | undefined, command: KeybindingCommand) =>
    shownShortcuts(value ?? null, command, base)
      .flatMap((shortcut) => {
        const rule = compileResolvedKeybindingRule({ ...shortcut, command });
        return rule === null || shortcut.when === "false" ? [] : formatShortcutLabel(rule.shortcut);
      })
      .join(", ") || gt`Not set`;
  const mine = shortcutEntries(entries, config.environment.platform.os, environmentId);
  const own = Object.keys(mine).flatMap((setting) => {
    const command = parseShortcutSetting(setting)?.command;
    if (command === undefined || setting.includes("@")) return [];
    const value = readShortcutValue(mine[everywhereKey(setting, scope)]?.value, command);
    return value === undefined
      ? []
      : [
          {
            setting,
            name: commandLabel(command, m),
            own: keys(value, command),
            shared: keys(readShortcutValue(mine[setting]?.value, command), command),
          },
        ];
  });
  if (own.length === 0) return null;
  return (
    <Section title={gt`Only on ${{ machine: environment.label }}`}>
      {own.map((shortcut) => (
        <Row
          key={shortcut.setting}
          name={shortcut.name}
          help={gt`Everywhere: ${{ keys: shortcut.shared }}`}
          control={<ValueText>{shortcut.own}</ValueText>}
          note={
            <InlineButton
              tone="muted"
              onClick={() => setDifference(shortcut.setting, scope, undefined)}
            >
              <T>Same as everywhere</T>
            </InlineButton>
          }
        />
      ))}
    </Section>
  );
}
