import { T, useGT } from "gt-react";

import { ReadAloudSettingsSection } from "~/components/settings/ReadAloudSettingsSection";

import { useSettingsWindowLocation } from "../location";
import { Panel } from "../PanelRows";
import { ButtonControl } from "../ui/controls";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";

export default function VoiceReadAloud() {
  const gt = useGT();
  const { screen, openScreen } = useSettingsWindowLocation();
  if (screen?.name === "voice") {
    return (
      <SubScreen title={gt`Read aloud`}>
        <Panel untitled>
          <ReadAloudSettingsSection />
        </Panel>
      </SubScreen>
    );
  }
  return (
    <Page id="voice-read-aloud">
      <Section id="read-aloud-voice">
        <Row
          id="read-aloud"
          control={
            <ButtonControl onClick={() => openScreen("voice")}>
              <T>Choose</T>
            </ButtonControl>
          }
        />
      </Section>
    </Page>
  );
}
