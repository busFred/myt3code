import { T, useGT } from "gt-react";

import { DiagnosticsSettingsPanel } from "~/components/settings/DiagnosticsSettings";
import { TelemetryExportSettings } from "~/components/settings/TelemetryExportSettings";
import { TelemetrySettings } from "~/components/settings/TelemetrySettings";

import { useSettingsWindowLocation } from "../location";
import { OneMachine } from "../machineScope";
import { Panel } from "../PanelRows";
import { ButtonControl } from "../ui/controls";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";

export default function AdvancedDiagnostics() {
  const gt = useGT();
  const { screen, openScreen } = useSettingsWindowLocation();
  if (screen?.name === "processes") {
    return (
      <OneMachine>
        {(picker) => (
          <SubScreen title={gt`Processes and logs`} action={picker}>
            <Panel>
              <DiagnosticsSettingsPanel />
            </Panel>
          </SubScreen>
        )}
      </OneMachine>
    );
  }
  if (screen?.name === "telemetry") {
    return (
      <OneMachine>
        {(picker) => (
          <SubScreen title={gt`Send data elsewhere`} action={picker}>
            <Panel untitled>
              <TelemetryExportSettings />
            </Panel>
          </SubScreen>
        )}
      </OneMachine>
    );
  }
  return (
    <Page id="advanced-diagnostics">
      <Section id="diagnostics-inside">
        <Row
          id="diagnostics"
          control={
            <ButtonControl onClick={() => openScreen("processes")}>
              <T context="verb, opens a page">Open</T>
            </ButtonControl>
          }
        />
        <Row
          id="telemetry-export"
          control={
            <ButtonControl onClick={() => openScreen("telemetry")}>
              <T>Set up</T>
            </ButtonControl>
          }
        />
      </Section>
      <Section id="diagnostics-telemetry">
        <Panel untitled>
          <TelemetrySettings />
        </Panel>
      </Section>
    </Page>
  );
}
