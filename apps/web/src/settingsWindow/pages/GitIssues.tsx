import { T } from "gt-react";

import { IssueTrackerSettings } from "~/components/settings/IssueTrackerSettings";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";

import { OneMachine } from "../machineScope";
import { Panel } from "../PanelRows";
import { Page } from "../ui/Page";

export default function GitIssues() {
  return (
    <OneMachine>
      {(picker) => (
        <Page id="git-issues" action={picker}>
          <Trackers />
        </Page>
      )}
    </OneMachine>
  );
}

function Trackers() {
  const { target } = useSettingsScope();
  return target === null ? (
    <p className="mt-4 text-sm text-muted-foreground">
      <T>Not connected to a machine.</T>
    </p>
  ) : (
    <Panel>
      <IssueTrackerSettings environmentId={target.environmentId} />
    </Panel>
  );
}
