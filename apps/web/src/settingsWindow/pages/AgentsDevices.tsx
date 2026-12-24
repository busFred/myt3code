import { T, useGT } from "gt-react";

import { DevicesSettingsPanel } from "~/components/settings/IntegrationsSettings";
import { useScopedSettings } from "~/components/settings/useScopedSettings";

import { EverywhereRow } from "../everywhere/EverywhereRow";
import { useSettingsWindowLocation } from "../location";
import { OneMachine } from "../machineScope";
import { Panel } from "../PanelRows";
import { ButtonControl } from "../ui/controls";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";

export default function AgentsDevices() {
  const gt = useGT();
  const { screen, openScreen } = useSettingsWindowLocation();
  const { enableDeviceSupport } = useScopedSettings();
  if (screen?.name === "machine") {
    return (
      <OneMachine>
        {(picker) => (
          <SubScreen
            title={gt`Devices on a machine`}
            help={gt`Its own simulators, the tools they need, and the sources it uses.`}
            action={picker}
          >
            <Panel>
              <DevicesSettingsPanel />
            </Panel>
          </SubScreen>
        )}
      </OneMachine>
    );
  }
  return (
    <Page id="agents-devices">
      <Section id="devices-simulators">
        <EverywhereRow id="device-hub" />
        <EverywhereRow id="agent-device-access" disabled={!enableDeviceSupport} />
      </Section>
      <Section id="devices-sources">
        <Row
          id="device-platform-support"
          control={
            <ButtonControl onClick={() => openScreen("machine")}>
              <T>Manage</T>
            </ButtonControl>
          }
        />
        <Row
          id="device-sources"
          control={
            <ButtonControl onClick={() => openScreen("machine")}>
              <T>Add</T>
            </ButtonControl>
          }
        />
        <EverywhereRow id="simlock-hosts" />
      </Section>
    </Page>
  );
}
