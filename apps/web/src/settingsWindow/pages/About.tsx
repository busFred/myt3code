import { T, useGT, useMessages } from "gt-react";

import { OpenSourceLicensesPanel } from "~/components/settings/OpenSourceLicenses";
import { PRIVACY_POLICY_URL } from "~/legalLinks";
import { usePrimaryEnvironmentId } from "~/state/environments";
import { managedTelemetryOffMessage, usePrimaryManagedPolicy } from "~/state/managedPolicy";

import { useSettingsWindowLocation } from "../location";
import { openInMainWindow } from "../mainWindow";
import { Panel } from "../PanelRows";
import { ButtonControl } from "../ui/controls";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";

export default function About() {
  const gt = useGT();
  const m = useMessages();
  const { screen, openScreen } = useSettingsWindowLocation();
  const policy = usePrimaryManagedPolicy();
  // The welcome page sets up this computer, so it needs a server here.
  const primaryId = usePrimaryEnvironmentId();
  if (screen?.name === "licenses") {
    return (
      <SubScreen title={gt`Licenses`}>
        <Panel>
          <OpenSourceLicensesPanel />
        </Panel>
      </SubScreen>
    );
  }
  const telemetryOff = managedTelemetryOffMessage(policy, m);
  return (
    <Page id="about">
      <Section id="about-app">
        {policy ? (
          <Row
            name={gt`Organization`}
            help={gt`This environment is managed by ${{ organization: policy.organization }}. Some settings and features follow its policy.`}
            control={
              policy.supportUrl ? (
                <ButtonControl
                  render={<a href={policy.supportUrl} target="_blank" rel="noreferrer noopener" />}
                >
                  <T>Get help</T>
                </ButtonControl>
              ) : null
            }
          />
        ) : null}
        {primaryId === null ? null : (
          <Row
            id="welcome-page"
            control={
              <ButtonControl onClick={() => void openInMainWindow(`/welcome#agents:${primaryId}`)}>
                <T context="verb, opens a page">Open</T>
              </ButtonControl>
            }
          />
        )}
        <Row
          id="privacy-policy"
          {...(telemetryOff === undefined ? {} : { help: telemetryOff })}
          control={
            <ButtonControl
              render={<a href={PRIVACY_POLICY_URL} target="_blank" rel="noreferrer noopener" />}
            >
              <T context="verb, opens a text">Read</T>
            </ButtonControl>
          }
        />
        <Row
          id="open-source-licenses"
          control={
            <ButtonControl onClick={() => openScreen("licenses")}>
              <T context="verb, opens a text">Read</T>
            </ButtonControl>
          }
        />
      </Section>
    </Page>
  );
}
