import { ToolsSettingsPanel } from "~/components/settings/ToolsSettingsPanel";

import { EverywhereRow } from "../everywhere/EverywhereRow";
import { OneMachine } from "../machineScope";
import { Panel } from "../PanelRows";
import { Page } from "../ui/Page";
import { Section } from "../ui/Section";

export default function AgentsTools() {
  return (
    <>
      <OneMachine>
        {(picker) => (
          <Page id="agents-tools" action={picker}>
            <Panel>
              <ToolsSettingsPanel />
            </Panel>
          </Page>
        )}
      </OneMachine>
      <Section id="tools-sign-in">
        <EverywhereRow id="mcp-gateway-beta" />
      </Section>
    </>
  );
}
