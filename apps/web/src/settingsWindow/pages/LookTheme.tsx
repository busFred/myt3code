import {
  type EnvironmentIdentificationMode,
  MAX_APPEARANCE_CONTRAST,
  MAX_GLASS_OPACITY,
  MIN_APPEARANCE_CONTRAST,
  MIN_GLASS_OPACITY,
} from "@t3tools/contracts/settings";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { ThemeLibrary } from "~/components/settings/ThemeSettings";
import { useTheme } from "~/hooks/useTheme";
import { useCustomThemes } from "~/hooks/useCustomThemes";

import { useSettingsWindowLocation } from "../location";
import { Panel } from "../PanelRows";
import { SelectRow, useSettingValue } from "../rows";
import { ButtonControl, SelectControl, SliderControl } from "../ui/controls";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";

export default function LookTheme() {
  const gt = useGT();
  const { screen, openScreen } = useSettingsWindowLocation();
  const { appearanceMode, setAppearanceMode } = useTheme();
  if (screen?.name === "themes") return <ThemesScreen />;
  return (
    <Page id="look-theme">
      <Section id="theme-colors">
        <Row
          id="color-scheme"
          control={
            <SelectControl
              value={appearanceMode}
              options={[
                { value: "system", label: gt`System` },
                { value: "light", label: gt`Light` },
                { value: "dark", label: gt`Dark` },
              ]}
              onChange={(mode) => void setAppearanceMode(mode)}
            />
          }
        />
        <Row
          id="theme"
          control={
            <ButtonControl onClick={() => openScreen("themes")}>
              <T>Browse themes</T>
            </ButtonControl>
          }
        />
        <SelectRow
          id="diff-color-scheme"
          setting="diffColorScheme"
          options={[
            { value: "red-green", label: gt`Red and green` },
            { value: "blue-orange", label: gt`Blue and orange` },
          ]}
        />
        <ContrastRow />
        <GlassRow />
      </Section>
      <Section id="theme-movement">
        <PanelAnimationsRow />
      </Section>
      <Section id="theme-machines">
        <MarkMachinesRow />
      </Section>
    </Page>
  );
}

function ContrastRow() {
  const { value, set } = useSettingValue("appearanceContrast");
  return (
    <Row
      id="setting-appearance-contrast"
      control={
        <SliderControl
          value={value}
          min={MIN_APPEARANCE_CONTRAST}
          max={MAX_APPEARANCE_CONTRAST}
          step={5}
          onCommit={set}
        />
      }
    />
  );
}

function GlassRow() {
  const { value, set } = useSettingValue("glassOpacity");
  return (
    <Row
      id="setting-glass-opacity"
      control={
        <SliderControl
          value={value}
          min={MIN_GLASS_OPACITY}
          max={MAX_GLASS_OPACITY}
          step={5}
          onCommit={set}
        />
      }
    />
  );
}

const PANEL_SPEEDS = [100, 200, 0] as const;

function PanelAnimationsRow() {
  const gt = useGT();
  const { value, set } = useSettingValue("panelAnimationDurationMs");
  const labels = { 100: gt`Fast`, 200: gt`Normal`, 0: gt`Off` };
  return (
    <Row
      id="panel-animations"
      control={
        <SelectControl
          value={String(value)}
          options={[
            ...PANEL_SPEEDS.map((speed) => ({ value: String(speed), label: labels[speed] })),
            // Set with the slider of an earlier version.
            ...(PANEL_SPEEDS.some((speed) => speed === value)
              ? []
              : [{ value: String(value), label: gt`${{ duration: value }} ms` }]),
          ]}
          onChange={(speed) => set(Number(speed))}
        />
      }
    />
  );
}

function MarkMachinesRow() {
  const gt = useGT();
  const { value, set } = useSettingValue("environmentIdentificationMode");
  const options: readonly { value: EnvironmentIdentificationMode; label: string }[] = [
    // A stable version draws nothing for its own artwork.
    { value: "artwork", label: gt`None` },
    { value: "nightly-artwork", label: gt`Night sky` },
    { value: "dev-artwork", label: gt`Blueprint` },
  ];
  return (
    <Row
      id="environment-identification"
      control={
        <SelectControl
          value={options.some((option) => option.value === value) ? value : "artwork"}
          options={options}
          onChange={set}
        />
      }
    />
  );
}

function ThemesScreen() {
  const gt = useGT();
  const theme = useTheme();
  const customThemes = useCustomThemes();
  const [importing, setImporting] = useState(false);
  return (
    <SubScreen title={gt`Themes`}>
      <div className="mt-4">
        <Panel>
          <ThemeLibrary
            appearanceMode={theme.appearanceMode}
            customThemes={customThemes}
            initialAppearance={theme.resolvedTheme}
            refreshTheme={theme.refreshTheme}
            isImportOpen={importing}
            setAppearanceMode={theme.setAppearanceMode}
            setTheme={theme.setTheme}
            setThemeHalf={theme.setThemeHalf}
            theme={theme.theme}
            themeHalves={theme.themeHalves}
            onImportOpenChange={setImporting}
          />
        </Panel>
      </div>
    </SubScreen>
  );
}
