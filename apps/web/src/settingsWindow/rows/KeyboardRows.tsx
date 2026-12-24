import { useAtomValue } from "@effect/atom-react";
import type { KeybindingPreset } from "@t3tools/contracts";
import { T, useGT } from "gt-react";

import {
  shortcutToKeybindingInput,
  whenAstToExpression,
} from "~/components/settings/KeybindingsSettings.logic";
import { toastManager } from "~/components/ui/toast";
import { useUpdatePrimarySettings } from "~/hooks/useSettings";
import { keybindingBase } from "~/keybindingPreset";
import { primaryServerConfigAtom, primaryServerKeybindingsAtom } from "~/state/server";

import { ButtonControl, SelectControl, type SelectOption } from "../ui/controls";
import { Row } from "../ui/Row";
import type { RowExtras } from "./rowExtras";

/** Null while this machine's server is away or too old to know presets. */
function usePresetConfig() {
  const config = useAtomValue(primaryServerConfigAtom);
  return config?.environment.capabilities.keybindingPresets === true ? config : null;
}

export function KeybindingPresetRow(extras: RowExtras) {
  const gt = useGT();
  const config = usePresetConfig();
  const update = useUpdatePrimarySettings();
  const { preset, profile } = keybindingBase(config ?? {});
  const options: SelectOption<KeybindingPreset>[] = [
    { value: "vscode", label: gt`VS Code` },
    { value: "t3", label: gt`T3 Code` },
    { value: "profile", label: gt`My profile`, disabled: profile === undefined },
  ];
  return (
    <Row
      id="keybinding-preset"
      {...extras}
      control={
        <SelectControl
          value={preset}
          options={options}
          disabled={config === null}
          onChange={(next) => update({ keybindingPreset: next })}
        />
      }
    />
  );
}

export function SaveKeybindingProfileRow(extras: RowExtras) {
  const gt = useGT();
  const config = usePresetConfig();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const update = useUpdatePrimarySettings();
  const save = () => {
    if (config === null) return;
    const rules = keybindings.map(({ command, shortcut, whenAst }) => ({
      command,
      key: shortcutToKeybindingInput(shortcut),
      ...(whenAst ? { when: whenAstToExpression(whenAst) } : {}),
    }));
    update(
      { keybindingProfiles: { [config.environment.platform.os]: rules } },
      {
        onSaved: () =>
          toastManager.add({ type: "success", title: gt`Saved your shortcuts as your profile` }),
      },
    );
  };
  return (
    <Row
      id="keybinding-profile-save"
      {...extras}
      control={
        <ButtonControl disabled={config === null} onClick={save}>
          <T>Save</T>
        </ButtonControl>
      }
    />
  );
}
