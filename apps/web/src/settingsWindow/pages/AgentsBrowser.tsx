import {
  DEFAULT_BROWSER_PROFILE_ID,
  findBrowserProfile,
  resolveBrowserProfiles,
} from "@t3tools/contracts/browserProfile";
import { isValidSearchUrlTemplate } from "@t3tools/shared/preview";
import { T, useGT, useMessages } from "gt-react";

import { BrowserProfilesSetting } from "~/components/settings/IntegrationsSettings";
import { useScopedSettings } from "~/components/settings/useScopedSettings";
import { isElectron } from "~/env";
import { updateClientSettings } from "~/hooks/useSettings";

import { EverywhereControl, EverywhereRow } from "../everywhere/EverywhereRow";
import { SEARCH_ADDRESS } from "../everywhere/rowBindings";
import { useSettingsWindowLocation } from "../location";
import { Panel } from "../PanelRows";
import { ButtonControl, SelectControl } from "../ui/controls";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";

function DefaultProfileRow() {
  const m = useMessages();
  const { browserProfiles, browserDefaultProfileId } = useScopedSettings();
  const profiles = resolveBrowserProfiles(browserProfiles);
  return (
    <Row
      id="browser-default-profile"
      control={
        <SelectControl
          value={
            findBrowserProfile(browserProfiles, browserDefaultProfileId)?.id ??
            DEFAULT_BROWSER_PROFILE_ID
          }
          options={profiles.map(({ id, name }) => ({ value: id, label: m(name) }))}
          onChange={(id) => void updateClientSettings({ browserDefaultProfileId: id })}
        />
      }
    />
  );
}

export default function AgentsBrowser() {
  const gt = useGT();
  const { screen, openScreen } = useSettingsWindowLocation();
  const { browserSearchEngine, browserCustomSearchUrl } = useScopedSettings();
  if (screen?.name === "profiles") {
    return (
      <SubScreen
        title={gt`Browser profiles`}
        help={gt`Each keeps its own cookies and sign-ins, on this computer.`}
      >
        <div className="mt-3">
          <Panel untitled>
            <BrowserProfilesSetting disabled={!isElectron} />
          </Panel>
        </div>
      </SubScreen>
    );
  }
  return (
    <Page id="agents-browser">
      <Section id="browser-agents">
        <EverywhereRow id="agent-browser-access" />
        <EverywhereRow id="browser-auto-show-floating-preview" />
      </Section>
      <Section id="browser-browsing">
        <EverywhereRow id="browser-link-target" />
        <EverywhereRow id="browser-search-engine" />
        {browserSearchEngine === "custom" ? (
          <Row
            name={gt`Search address`}
            help={
              isValidSearchUrlTemplate(browserCustomSearchUrl)
                ? gt`%s stands for what you type.`
                : gt`Needs a web address with %s in it. DuckDuckGo is used until then.`
            }
            indent
            binding={SEARCH_ADDRESS}
            control={<EverywhereControl binding={SEARCH_ADDRESS} />}
          />
        ) : null}
        <Row
          id="browser-profiles"
          {...(isElectron ? {} : { help: gt`Only in the desktop app.` })}
          control={
            <ButtonControl disabled={!isElectron} onClick={() => openScreen("profiles")}>
              <T>Manage</T>
            </ButtonControl>
          }
        />
      </Section>
      <Section id="browser-new-tabs">
        <DefaultProfileRow />
        <EverywhereRow id="browser-default-viewport" />
        <EverywhereRow id="browser-default-zoom" />
        <EverywhereRow id="browser-default-appearance" />
      </Section>
      <Section id="browser-recordings">
        <EverywhereRow id="browser-recording-frame-rate" />
        <EverywhereRow id="browser-recording-key-presses" />
        <EverywhereRow id="browser-recording-mouse-presses" />
      </Section>
    </Page>
  );
}
