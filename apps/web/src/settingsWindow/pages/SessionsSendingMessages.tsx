import { useGT } from "gt-react";

import { isMacPlatform } from "~/lib/utils";

import { EverywhereRow } from "../everywhere/EverywhereRow";
import { NumberRow, SelectRow, SwitchRow } from "../rows";
import { Page } from "../ui/Page";
import { Section } from "../ui/Section";

export default function SessionsSendingMessages() {
  const gt = useGT();
  const modifier = isMacPlatform(navigator.platform) ? "⌘" : "Ctrl";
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
        <SwitchRow id="hold-agent-messages" setting="holdAgentMessages" />
        <NumberRow
          id="later-message-hold"
          setting="laterMessageHoldMinutes"
          unit={gt`minutes`}
          min={1}
          max={60}
        />
        <NumberRow
          id="subagent-result-hold"
          setting="subagentResultHoldMinutes"
          unit={gt`minutes`}
          min={0}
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
        <EverywhereRow id="resize-image-attachments" />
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
        <SwitchRow id="remind-unasked-questions" setting="remindUnaskedQuestions" />
        <SwitchRow id="prompt-suggestions" setting="promptSuggestionsEnabled" />
      </Section>
    </Page>
  );
}
