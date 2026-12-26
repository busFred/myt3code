import { ToolsSettingsPanel } from "~/components/settings/ToolsSettingsPanel";

import { OneMachine } from "../machineScope";
import { Panel } from "../PanelRows";
import { Page } from "../ui/Page";

export default function AgentsTools() {
  return (
    <OneMachine>
      {(picker) => (
        <Page id="agents-tools" action={picker}>
          <Panel>
            <ToolsSettingsPanel />
          </Panel>
        </Page>
      )}
    </OneMachine>
  );
}
