import { useMessages } from "gt-react";

import { SnapShotSettings } from "~/components/settings/SnapShotSettings";

import { PanelRows } from "../PanelRows";
import { settingsSectionDefinition } from "../registry";
import { Page } from "../ui/Page";
import { Section, SectionHeading } from "../ui/Section";

const ROWS = [
  "snap-shot-enabled",
  "snap-shot-accessibility",
  "snap-shot-shortcut",
  "snap-shot-sound",
  "snap-shot-flash",
  "snap-shot-animations",
];

export default function VoiceScreenCapture() {
  const m = useMessages();
  return (
    <Page id="voice-capture">
      <Section id="capture-windows">
        <PanelRows
          ids={ROWS}
          before={{
            "snap-shot-sound": (
              <SectionHeading>
                {m(settingsSectionDefinition("capture-feedback").name)}
              </SectionHeading>
            ),
          }}
        >
          <SnapShotSettings />
        </PanelRows>
      </Section>
    </Page>
  );
}
