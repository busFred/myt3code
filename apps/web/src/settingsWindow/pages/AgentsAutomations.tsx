import { ScheduledTasksSettings } from "~/components/settings/ScheduledTasksSettings";
import { useScopedSettings } from "~/components/settings/useScopedSettings";

import { EverywhereRow } from "../everywhere/EverywhereRow";
import { Panel } from "../PanelRows";
import { useSettingsSearch } from "../searchContext";
import { Page } from "../ui/Page";
import { Section } from "../ui/Section";

export default function AgentsAutomations() {
  const { workflowsEnabled } = useScopedSettings();
  const searching = useSettingsSearch() !== null;
  return (
    <Page id="agents-automations">
      {searching ? null : (
        <Panel>
          <ScheduledTasksSettings />
        </Panel>
      )}
      <Section id="automations-workflows">
        <EverywhereRow id="workflows-beta" />
        {workflowsEnabled ? <EverywhereRow id="workflow-skipped-runs" /> : null}
      </Section>
    </Page>
  );
}
