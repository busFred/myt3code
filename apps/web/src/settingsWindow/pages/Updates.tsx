import { T, useGT } from "gt-react";

import { AboutVersionTitle } from "~/components/settings/AboutVersionTitle";
import { AboutVersionSection } from "~/components/settings/SettingsPanels";
import { UpstreamReleaseNotice } from "~/components/settings/UpstreamReleaseNotice";
import { toastManager } from "~/components/ui/toast";
import { isElectron } from "~/env";

import { askMainWindow } from "../mainWindow";
import { Panel, PanelRows } from "../PanelRows";
import { SwitchRow, useSettingValue } from "../rows";
import { ButtonControl } from "../ui/controls";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";

export default function Updates() {
  const gt = useGT();
  const { value: looksForUpdates } = useSettingValue("enableProviderUpdateChecks");
  const chooseUpdates = async () => {
    if (await askMainWindow({ kind: "choose-updates" })) return;
    toastManager.add({
      type: "info",
      title: gt`Open T3 Code first`,
      description: gt`Updates are chosen in its main window.`,
    });
  };
  return (
    <Page id="updates">
      <Section id="updates-app">
        {isElectron ? (
          <PanelRows
            ids={["app-version", "reinstall"]}
            keepHelp={["app-version", "reinstall"]}
            keepName={["app-version"]}
          >
            <AboutVersionSection />
          </PanelRows>
        ) : (
          <Row id="app-version" name={<AboutVersionTitle />} />
        )}
        {isElectron ? (
          <Panel>
            <UpstreamReleaseNotice />
          </Panel>
        ) : null}
        <Row
          id="update-choices"
          control={
            <ButtonControl onClick={() => void chooseUpdates()}>
              <T context="verb, opens a page">Open</T>
            </ButtonControl>
          }
        />
      </Section>
      <Section id="updates-agents">
        <SwitchRow id="provider-update-checks" setting="enableProviderUpdateChecks" />
        {looksForUpdates ? (
          <SwitchRow id="provider-auto-update" setting="autoUpdateProviders" />
        ) : null}
      </Section>
    </Page>
  );
}
