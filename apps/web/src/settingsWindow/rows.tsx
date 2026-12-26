import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts/settings";
import type { UnifiedSettings } from "@t3tools/contracts/settings";
import type { ReactNode } from "react";

import type { ScopedSettingsPatch } from "~/components/settings/scopedSettings";
import { SettingsInertControl, useSettingsControlLock } from "~/components/settings/settingsLayout";
import {
  useScopedSettings,
  useScopedSettingsMixed,
  useUpdateScopedSettings,
} from "~/components/settings/useScopedSettings";

import type { SettingId } from "./registry";
import { NumberControl, SelectControl, type SelectOption, SwitchControl } from "./ui/controls";
import { Row } from "./ui/Row";

type SettingKey = keyof UnifiedSettings;
type KeysWith<Value> = {
  [Key in SettingKey]: UnifiedSettings[Key] extends Value ? Key : never;
}[SettingKey];

const NO_KEYS: readonly (keyof ServerSettings)[] = [];

const isServerSetting = (key: SettingKey): key is SettingKey & keyof ServerSettings =>
  Object.hasOwn(DEFAULT_SERVER_SETTINGS, key);

const settingName = (key: SettingKey) => (isServerSetting(key) ? key : `client.${key}`);

/**
 * One setting as the window shows and saves it: the same everywhere. Every row that only shows
 * and saves a value goes through here.
 */
export function useSettingValue<Key extends SettingKey>(key: Key) {
  const value = useScopedSettings((settings) => settings[key]);
  const update = useUpdateScopedSettings();
  const serverScoped = isServerSetting(key);
  const settingKeys = serverScoped ? [key] : NO_KEYS;
  const mixed = useScopedSettingsMixed(settingKeys);
  const { reason } = useSettingsControlLock({ serverScoped, settingKeys });
  return {
    value,
    /** Machines hold different values. */
    mixed,
    /** Why it can't be changed now. */
    lockedReason: reason,
    set: (next: UnifiedSettings[Key]) => update({ [key]: next } as ScopedSettingsPatch),
  };
}

/** Shows why a control can't act, and keeps it from acting. */
export function Lockable({
  reason,
  children,
}: {
  readonly reason: string | undefined;
  readonly children: ReactNode;
}) {
  return reason === undefined ? (
    children
  ) : (
    <SettingsInertControl reason={reason}>{children}</SettingsInertControl>
  );
}

interface BoundRowProps<Key extends SettingKey> {
  readonly id: SettingId;
  readonly setting: Key;
  readonly help?: ReactNode;
  readonly disabled?: boolean | undefined;
}

export function SwitchRow({ setting, disabled, ...row }: BoundRowProps<KeysWith<boolean>>) {
  const { value, mixed, lockedReason, set } = useSettingValue(setting);
  return (
    <Row
      {...row}
      binding={{ setting: settingName(setting), kind: { kind: "switch" } }}
      control={
        <Lockable reason={lockedReason}>
          <SwitchControl
            checked={mixed ? false : value}
            mixed={mixed}
            disabled={disabled}
            onChange={set}
          />
        </Lockable>
      }
    />
  );
}

export function SelectRow<Key extends KeysWith<string>>({
  setting,
  options,
  disabled,
  ...row
}: BoundRowProps<Key> & {
  readonly options: readonly SelectOption<UnifiedSettings[Key] & string>[];
}) {
  const { value, mixed, lockedReason, set } = useSettingValue(setting);
  return (
    <Row
      {...row}
      binding={{
        setting: settingName(setting),
        kind: {
          kind: "choice",
          options: options.flatMap(({ value: option, label }) =>
            typeof label === "string" ? [{ value: option, label }] : [],
          ),
        },
      }}
      control={
        <Lockable reason={lockedReason}>
          <SelectControl
            value={mixed ? null : (value as UnifiedSettings[Key] & string)}
            options={options}
            placeholder="…"
            disabled={disabled}
            onChange={set}
          />
        </Lockable>
      }
    />
  );
}

export function NumberRow({
  setting,
  disabled,
  unit,
  min,
  max,
  ...row
}: BoundRowProps<KeysWith<number>> & {
  readonly unit?: ReactNode;
  readonly min?: number;
  readonly max?: number;
}) {
  const { value, mixed, lockedReason, set } = useSettingValue(setting);
  return (
    <Row
      {...row}
      binding={{
        setting: settingName(setting),
        kind: {
          kind: "number",
          ...(typeof unit === "string" ? { unit } : {}),
          ...(min === undefined ? {} : { min }),
          ...(max === undefined ? {} : { max }),
        },
      }}
      control={
        <Lockable reason={lockedReason}>
          <NumberControl
            value={mixed ? null : value}
            onCommit={set}
            unit={unit}
            disabled={disabled}
            {...(min === undefined ? {} : { min })}
            {...(max === undefined ? {} : { max })}
          />
        </Lockable>
      }
    />
  );
}
