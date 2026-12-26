import { useAtomValue } from "@effect/atom-react";
import type { KeybindingPreset } from "@t3tools/contracts/keybindings";
import { T, useGT } from "gt-react";

import {
  shortcutToKeybindingInput,
  whenAstToExpression,
} from "~/components/settings/KeybindingsSettings.logic";
import { toastManager } from "~/components/ui/toast";
import { keybindingBase } from "~/keybindingPreset";
import { primaryServerConfigAtom, primaryServerKeybindingsAtom } from "~/state/server";

import { Lockable, SelectRow, useSettingValue } from "../rows";
import { ButtonControl, SelectControl, type SelectOption } from "../ui/controls";
import { Row } from "../ui/Row";

/** Null while this machine's server is away or too old to know presets. */
function usePresetConfig() {
  const config = useAtomValue(primaryServerConfigAtom);
  return config?.environment.capabilities.keybindingPresets === true ? config : null;
}

export function KeybindingPresetRow() {
  const gt = useGT();
  const config = usePresetConfig();
  const { preset, profile } = keybindingBase(config ?? {});
  const options: SelectOption<KeybindingPreset>[] = [
    { value: "vscode", label: gt`VS Code` },
    { value: "t3", label: gt`T3 Code` },
    { value: "profile", label: gt`My profile`, disabled: profile === undefined },
  ];
  return config === null ? (
    <Row
      id="keybinding-preset"
      control={<SelectControl value={preset} options={options} disabled onChange={() => {}} />}
    />
  ) : (
    <SelectRow id="keybinding-preset" setting="keybindingPreset" options={options} />
  );
}

export function SaveKeybindingProfileRow() {
  const gt = useGT();
  const config = usePresetConfig();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const { set, lockedReason } = useSettingValue("keybindingProfiles");
  const save = () => {
    if (config === null) return;
    const rules = keybindings.map(({ command, shortcut, whenAst }) => ({
      command,
      key: shortcutToKeybindingInput(shortcut),
      ...(whenAst ? { when: whenAstToExpression(whenAst) } : {}),
    }));
    set({ [config.environment.platform.os]: rules });
    toastManager.add({ type: "success", title: gt`Saving your shortcuts as your profile` });
  };
  return (
    <Row
      id="keybinding-profile-save"
      control={
        <Lockable reason={lockedReason}>
          <ButtonControl disabled={config === null} onClick={save}>
            <T>Save</T>
          </ButtonControl>
        </Lockable>
      }
    />
  );
}
