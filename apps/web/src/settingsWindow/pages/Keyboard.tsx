import { useAtomValue } from "@effect/atom-react";
import type { KeybindingCommand } from "@t3tools/contracts/keybindings";
import { msg, T, useGT, useMessages } from "gt-react";

import { KeybindingsSettingsPanel } from "~/components/settings/KeybindingsSettings";
import { isElectron } from "~/env";
import { shortcutContextForCommand, shortcutLabelForCommand } from "~/keybindings";
import { isMacPlatform } from "~/lib/utils";
import { primaryServerKeybindingsAtom } from "~/state/server";

import { useSettingsWindowLocation } from "../location";
import { Panel } from "../PanelRows";
import { EverywhereRow } from "../everywhere/EverywhereRow";
import { OwnShortcuts } from "../everywhere/OwnShortcuts";
import { SelectRow } from "../rows";
import { KeybindingPresetRow, SaveKeybindingProfileRow } from "../rows/KeyboardRows";
import { ButtonControl, ValueText } from "../ui/controls";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";

const SHOWN_SHORTCUTS = [
  ["commandPalette.toggle", msg("Command palette")],
  ["filePicker.toggle", msg("Find a file")],
  ["chat.new", msg("New session")],
  ["terminal.toggle", msg("Terminal")],
  ["chatPane.openToSide", msg("Open to the side")],
  ["thread.pin", msg("Pin a session")],
] as const satisfies readonly (readonly [KeybindingCommand, string])[];

export default function Keyboard() {
  const gt = useGT();
  const m = useMessages();
  const { screen, setting, openScreen } = useSettingsWindowLocation();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  if (screen?.name === "keys" || setting?.startsWith("keybinding-") === true) {
    return (
      <SubScreen
        title={gt`All shortcuts`}
        help={gt`Click a shortcut and press the new keys. Windows, Mac and Linux each keep their own set.`}
      >
        <OwnShortcuts />
        <Panel>
          <KeybindingsSettingsPanel />
        </Panel>
      </SubScreen>
    );
  }
  return (
    <Page id="keyboard">
      <Section id="keyboard-shortcuts">
        <KeybindingPresetRow />
        <SaveKeybindingProfileRow />
        {SHOWN_SHORTCUTS.map(([command, name]) => (
          <Row
            key={command}
            name={m(name)}
            control={
              <ValueText>
                {/* Settings has no layout or panel of its own, which some keys ask for. */}
                {shortcutLabelForCommand(keybindings, command, {
                  context: shortcutContextForCommand(keybindings, command),
                }) ?? gt`Not set`}
              </ValueText>
            }
          />
        ))}
        {isElectron ? (
          <Row
            name={gt`Settings`}
            control={<ValueText>{isMacPlatform(navigator.platform) ? "⌘," : "Ctrl+,"}</ValueText>}
          />
        ) : null}
        <Row
          id="keybindings"
          control={
            <ButtonControl onClick={() => openScreen("keys")}>
              <T>Show all</T>
            </ButtonControl>
          }
        />
      </Section>
      <Section id="keyboard-closing">
        <SelectRow
          id="quit-confirmation"
          setting="confirmQuit"
          options={[
            { value: "hold", label: gt`Hold` },
            { value: "double-click", label: gt`Press twice` },
            { value: "direct", label: gt`Right away` },
          ]}
        />
        {window.desktopBridge?.setCloseWindowBehavior ? (
          <EverywhereRow id="close-window-behavior" />
        ) : null}
      </Section>
    </Page>
  );
}
