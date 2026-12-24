import { T, useGT } from "gt-react";

import { PullRequestRoutingSettings } from "~/components/settings/PullRequestRoutingSettings";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";
import { SourceControlSettingsPanel } from "~/components/settings/SourceControlSettings";
import { useScopedSettings } from "~/components/settings/useScopedSettings";

import { EverywhereControl, EverywhereRow } from "../everywhere/EverywhereRow";
import { WRITING_INSTRUCTIONS } from "../everywhere/rowBindings";
import { useSettingsWindowLocation } from "../location";
import { OneMachine } from "../machineScope";
import { Panel } from "../PanelRows";
import { ButtonControl } from "../ui/controls";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";

export default function GitPullRequests() {
  const gt = useGT();
  const { screen, openScreen } = useSettingsWindowLocation();
  const { environments } = useSettingsScope();
  const { sourceControlWritingStyle, reviewGuidesEnabled } = useScopedSettings();
  if (screen?.name === "accounts") {
    return (
      <OneMachine>
        {(picker) => (
          <SubScreen title={gt`Git accounts`} action={picker}>
            <Panel>
              <SourceControlSettingsPanel />
            </Panel>
          </SubScreen>
        )}
      </OneMachine>
    );
  }
  if (screen?.name === "sharing") {
    return (
      <SubScreen title={gt`Share pull request work`}>
        <Panel untitled>
          <PullRequestRoutingSettings environments={environments} />
        </Panel>
      </SubScreen>
    );
  }
  return (
    <Page id="git-pull-requests">
      <Section id="git-accounts">
        <Row
          id="source-control"
          control={
            <ButtonControl onClick={() => openScreen("accounts")}>
              <T>Manage</T>
            </ButtonControl>
          }
        />
      </Section>
      <Section id="git-up-to-date">
        <EverywhereRow id="automatic-pull" />
        <EverywhereRow id="git-fetch-interval" help={gt`0 turns it off.`} />
      </Section>
      <Section id="git-writing">
        <EverywhereRow id="source-control-writer-model" />
        <EverywhereRow id="source-control-writing-style" />
        {sourceControlWritingStyle.mode === "custom" ? (
          <Row
            name={gt`How to write`}
            indent
            wide
            binding={WRITING_INSTRUCTIONS}
            control={<EverywhereControl binding={WRITING_INSTRUCTIONS} />}
          />
        ) : null}
        <EverywhereRow id="follow-change-request-templates" />
      </Section>
      <Section id="git-merging">
        <EverywhereRow id="pull-request-merge-method" />
        <EverywhereRow id="remove-agent-credits-on-merge" />
      </Section>
      <Section id="git-review-guides">
        <EverywhereRow id="review-guides" />
        {reviewGuidesEnabled ? (
          <>
            <EverywhereRow id="review-guide-model" />
            <EverywhereRow id="review-guide-instructions" wide />
          </>
        ) : null}
      </Section>
      {environments.length < 2 ? null : (
        <Section id="git-sharing">
          <Row
            id="pull-request-routing"
            control={
              <ButtonControl onClick={() => openScreen("sharing")}>
                <T>Choose</T>
              </ButtonControl>
            }
          />
        </Section>
      )}
    </Page>
  );
}
