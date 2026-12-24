import {
  NAVIGATION_ENTRY_LABELS,
  OPTIONAL_NAVIGATION_ENTRIES,
} from "@t3tools/client-runtime/navigation-entries";
import { T, useGT, useMessages } from "gt-react";

import { useHiddenNavigationEntries } from "~/hooks/useHiddenNavigationEntries";

import { useSettingsWindowLocation } from "../location";
import { SelectRow, SwitchRow } from "../rows";
import { ProjectColorRow } from "../rows/ProjectColorRow";
import { ButtonControl, SwitchControl, ValueText } from "../ui/controls";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";

export default function LookSessionList() {
  const gt = useGT();
  const { screen, openScreen } = useSettingsWindowLocation();
  if (screen?.name === "links") return <LinksScreen />;
  return (
    <Page id="look-session-list">
      <Section id="session-list-projects">
        <SelectRow
          id="project-grouping"
          setting="sidebarProjectGroupingMode"
          options={[
            { value: "repository", label: gt`By repository` },
            { value: "repository_path", label: gt`By folder` },
            { value: "separate", label: gt`Keep separate` },
          ]}
        />
        <SelectRow
          id="project-order"
          setting="sidebarProjectSortOrder"
          options={[
            { value: "updated_at", label: gt`Last used` },
            { value: "created_at", label: gt`Newest` },
            { value: "manual", label: gt`My own order` },
          ]}
        />
        <ProjectColorRow />
      </Section>
      <Section id="session-list-sessions">
        <SwitchRow id="working-shelf" setting="sidebarWorkingShelfEnabled" />
      </Section>
      <Section id="session-list-buttons">
        <Row
          id="navigation-entries"
          control={
            <ButtonControl onClick={() => openScreen("links")}>
              <T>Choose</T>
            </ButtonControl>
          }
        />
      </Section>
    </Page>
  );
}

function LinksScreen() {
  const gt = useGT();
  const m = useMessages();
  const [hidden, setHidden] = useHiddenNavigationEntries();
  return (
    <SubScreen title={gt`Small buttons under the list`}>
      <Section title={gt`Show`}>
        {OPTIONAL_NAVIGATION_ENTRIES.map((entry) => (
          <Row
            key={entry}
            name={m(NAVIGATION_ENTRY_LABELS[entry])}
            control={
              <SwitchControl
                checked={!hidden.includes(entry)}
                onChange={(shown) =>
                  setHidden((current) =>
                    shown ? current.filter((value) => value !== entry) : [...current, entry],
                  )
                }
              />
            }
          />
        ))}
        <Row
          name={gt`Settings`}
          help={gt`Always there.`}
          control={
            <ValueText>
              <T>Always</T>
            </ValueText>
          }
        />
      </Section>
    </SubScreen>
  );
}
