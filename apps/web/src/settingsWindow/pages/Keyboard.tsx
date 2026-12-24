import { useAtomValue } from "@effect/atom-react";
import {
  type DesktopCloseWindowBehavior,
  DesktopCloseWindowBehaviorSchema,
  type KeybindingCommand,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { msg, T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { KeybindingsSettingsPanel } from "~/components/settings/KeybindingsSettings";
import { isElectron } from "~/env";
import { shortcutLabelForCommand } from "~/keybindings";
import { isMacPlatform } from "~/lib/utils";
import { primaryServerKeybindingsAtom } from "~/state/server";

import { useSettingsWindowLocation } from "../location";
import { Panel } from "../PanelRows";
import { SelectRow } from "../rows";
import { KeybindingPresetRow, SaveKeybindingProfileRow } from "../rows/KeyboardRows";
import { ButtonControl, SelectControl, ValueText } from "../ui/controls";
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
              <ValueText>{shortcutLabelForCommand(keybindings, command) ?? gt`Not set`}</ValueText>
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
        <CloseWindowRow />
      </Section>
    </Page>
  );
}

const isCloseWindowBehavior = Schema.is(DesktopCloseWindowBehaviorSchema);

function CloseWindowRow() {
  const gt = useGT();
  const bridge = window.desktopBridge;
  const [behavior, setBehavior] = useState(() => bridge?.getCloseWindowBehavior?.() ?? "ask");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!bridge?.setCloseWindowBehavior) return null;
  const options: { value: DesktopCloseWindowBehavior; label: string }[] = [
    ...(bridge.supportsTray === true ? [{ value: "tray" as const, label: gt`Keep running` }] : []),
    { value: "app-only", label: gt`Quit, agents keep working` },
    { value: "app-and-service", label: gt`Quit everything` },
    { value: "ask", label: gt`Ask` },
  ];
  const save = async (value: DesktopCloseWindowBehavior) => {
    if (!isCloseWindowBehavior(value) || !bridge.setCloseWindowBehavior) return;
    setSaving(true);
    setError(null);
    try {
      await bridge.setCloseWindowBehavior(value);
      setBehavior(value);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : gt`Couldn't change this setting.`);
    }
    setSaving(false);
  };
  return (
    <Row
      id="close-window-behavior"
      note={error ? <span className="text-destructive">{error}</span> : null}
      control={
        <SelectControl
          value={behavior}
          options={options}
          disabled={saving}
          onChange={(value) => void save(value)}
        />
      }
    />
  );
}
