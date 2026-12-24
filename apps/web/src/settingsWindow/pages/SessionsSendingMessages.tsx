import { useGT } from "gt-react";

import { useResizeImageAttachments } from "~/hooks/useResizeImageAttachments";
import { isMacPlatform } from "~/lib/utils";

import { NumberRow, SelectRow, SwitchRow } from "../rows";
import { SwitchControl } from "../ui/controls";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";

export default function SessionsSendingMessages() {
  const gt = useGT();
  const modifier = isMacPlatform(navigator.platform) ? "⌘" : "Ctrl";
  const [shrinkImages, setShrinkImages] = useResizeImageAttachments();
  return (
    <Page id="sessions-messages">
      <Section id="messages-while-working">
        <SelectRow
          id="follow-up-behavior"
          setting="followUpBehavior"
          options={[
            { value: "queue", label: gt`Queue` },
            { value: "steer", label: gt`Steer` },
          ]}
        />
        <SwitchRow id="batch-queued-agent-messages" setting="batchQueuedAgentMessages" />
        <NumberRow
          id="later-message-hold"
          setting="laterMessageHoldMinutes"
          unit={gt`minutes`}
          min={1}
          max={60}
        />
      </Section>
      <Section id="messages-box">
        <SelectRow
          id="send-shortcut"
          setting="sendShortcut"
          options={[
            { value: "enter", label: gt`Enter` },
            { value: "mod-enter", label: gt`${{ modifier }}+Enter` },
            {
              value: "mod-enter-multiline",
              label: gt`Enter, or ${{ modifier }}+Enter for several lines`,
            },
          ]}
        />
        <SwitchRow id="composer-rich-text" setting="composerRichTextEnabled" />
        <SwitchRow id="skills-in-slash-menu" setting="showSkillsInSlashMenu" />
        <Row
          id="resize-image-attachments"
          control={<SwitchControl checked={shrinkImages} onChange={setShrinkImages} />}
        />
      </Section>
      <Section id="messages-answers">
        <SelectRow
          id="response-streaming"
          setting="responseStreamingMode"
          options={[
            { value: "paragraph", label: gt`Paragraph` },
            { value: "turn", label: gt`Whole turn` },
          ]}
        />
        <SwitchRow id="prompt-suggestions" setting="promptSuggestionsEnabled" />
      </Section>
    </Page>
  );
}
