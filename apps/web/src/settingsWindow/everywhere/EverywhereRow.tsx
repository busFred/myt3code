import { EVERYWHERE, isClientSetting } from "@t3tools/shared/everywhereSettings";
import type { ServerSettings } from "@t3tools/contracts/settings";
import type { ReactNode } from "react";

import { useSettingsControlLock } from "~/components/settings/settingsLayout";

import type { SettingId } from "../registry";
import { Lockable } from "../rows";
import { Row } from "../ui/Row";
import { ROW_BINDINGS, type RowBinding } from "./rowBindings";
import { SettingValueControl } from "./settingKinds";
import { useEverywhereSetting } from "./useSettingPlaces";

/** A binding's control on its own, for a row that adds something to it. */
export function EverywhereControl({
  binding,
  disabled = false,
}: {
  readonly binding: RowBinding;
  readonly disabled?: boolean | undefined;
}) {
  const names = [binding.setting].flat();
  const serverKeys = names
    .filter((name) => !isClientSetting(name))
    .map((name) => name.split(".")[0] as keyof ServerSettings);
  const { reason } = useSettingsControlLock({
    serverScoped: serverKeys.length > 0,
    settingKeys: serverKeys,
  });
  const { places, set } = useEverywhereSetting(binding.setting, binding.part);
  return (
    <Lockable reason={reason}>
      <SettingValueControl
        kind={binding.kind}
        value={places.everywhere}
        onChange={(value) => set(EVERYWHERE, value)}
        disabled={disabled}
      />
    </Lockable>
  );
}

/** A row drawn from its entry in `ROW_BINDINGS`. */
export function EverywhereRow({
  id,
  help,
  disabled,
  wide = false,
}: {
  readonly id: SettingId;
  readonly help?: ReactNode;
  readonly disabled?: boolean | undefined;
  readonly wide?: boolean;
}) {
  const binding = ROW_BINDINGS[id];
  if (binding === undefined) return null;
  return (
    <Row
      id={id}
      help={help}
      wide={wide}
      control={<EverywhereControl binding={binding} disabled={disabled} />}
    />
  );
}
