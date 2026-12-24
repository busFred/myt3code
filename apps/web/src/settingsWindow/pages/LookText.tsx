import * as Schema from "effect/Schema";
import { useGT } from "gt-react";
import { useEffect } from "react";

import { TYPOGRAPHY_ADVANCED_STORAGE_KEY } from "~/appearanceFonts";
import {
  isAdvancedTypographyTarget,
  revealSettingsSearchTarget,
} from "~/components/settings/settingsSearch";
import {
  CodeFontRow,
  InterfaceFontRow,
  PromptFontRow,
  TerminalFontRow,
} from "~/components/settings/TypographySettings";
import { useLocalStorage } from "~/hooks/useLocalStorage";

import { useSettingsWindowLocation } from "../location";
import { PanelRows } from "../PanelRows";
import { SelectRow, SwitchRow } from "../rows";
import { SwitchControl } from "../ui/controls";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";

const FONT_ROWS = ["interface-font", "prompt-font", "code-font", "terminal-font"];

export default function LookText() {
  const gt = useGT();
  const { setting } = useSettingsWindowLocation();
  const [separate, setSeparate] = useLocalStorage(
    TYPOGRAPHY_ADVANCED_STORAGE_KEY,
    false,
    Schema.Boolean,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a link to a font that only exists with separate fonts turns them on in localStorage, which the terminal reads too
  useEffect(() => {
    if (setting !== null) revealSettingsSearchTarget(setting);
  }, [setting]);
  const shown = separate || (setting !== null && isAdvancedTypographyTarget(setting));
  return (
    <Page id="look-text">
      <Section id="text-fonts">
        <PanelRows ids={FONT_ROWS} bare>
          <InterfaceFontRow />
        </PanelRows>
        <Row
          id="separate-fonts"
          control={<SwitchControl checked={shown} onChange={setSeparate} />}
        />
        <PanelRows ids={FONT_ROWS} bare>
          {shown ? (
            <>
              <PromptFontRow />
              <CodeFontRow />
              <TerminalFontRow />
            </>
          ) : (
            <CodeFontRow />
          )}
        </PanelRows>
      </Section>
      <Section id="text-display">
        <SwitchRow id="word-wrap" setting="wordWrap" />
        <SelectRow
          id="time-format"
          setting="timestampFormat"
          options={[
            { value: "locale", label: gt`System` },
            { value: "12-hour", label: gt`12-hour` },
            { value: "24-hour", label: gt`24-hour` },
          ]}
        />
        <SwitchRow id="font-smoothing" setting="fontSmoothing" />
      </Section>
    </Page>
  );
}
