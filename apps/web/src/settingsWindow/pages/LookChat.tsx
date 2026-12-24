import {
  HIGHEST_CHAT_MIN_LINE_WIDTH,
  LOWEST_CHAT_MIN_LINE_WIDTH,
  MAX_CHAT_LINE_WIDTH,
  MIN_CHAT_LINE_WIDTH,
} from "@t3tools/contracts/settings";
import { useGT } from "gt-react";

import { useUpdateScopedSettings } from "~/components/settings/useScopedSettings";

import { NumberRow, SelectRow, SwitchRow, useSettingValue } from "../rows";
import { NumberControl, SelectControl } from "../ui/controls";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";

export default function LookChat() {
  const gt = useGT();
  return (
    <Page id="look-chat">
      <Section id="chat-columns-section">
        <ColumnsRow />
        <LineWidthRow />
        <NumberRow
          id="chat-columns-min-width"
          setting="chatMinLineWidth"
          unit={gt`characters`}
          min={LOWEST_CHAT_MIN_LINE_WIDTH}
          max={HIGHEST_CHAT_MIN_LINE_WIDTH}
        />
      </Section>
      <Section id="chat-web-pages">
        <SelectRow
          id="html-preview-width"
          setting="htmlPreviewWidth"
          options={[
            { value: "chat", label: gt`Same as chat` },
            { value: "wide", label: gt`Wide` },
            { value: "full", label: gt({ context: "HTML preview width" })`Full` },
          ]}
        />
      </Section>
      <Section id="chat-messages">
        <SelectRow
          id="tool-call-visibility"
          setting="toolCallVisibility"
          options={[
            { value: "showAll", label: gt`Show all` },
            { value: "hideSuccessful", label: gt`Hide successful` },
            { value: "hideAll", label: gt`Hide all` },
            { value: "zen", label: gt`Final answers only` },
          ]}
        />
        <SwitchRow id="open-threads-at-last-user-message" setting="openThreadsAtLastUserMessage" />
        <SwitchRow id="math-rendering" setting="mathRenderingEnabled" />
      </Section>
      <Section id="chat-message-box">
        <SelectRow
          id="effort-display"
          setting="effortDisplay"
          options={[
            { value: "label", label: gt`Name` },
            { value: "bars", label: gt({ context: "show effort as bars" })`Bars` },
          ]}
        />
      </Section>
      <Section id="chat-screen-reader">
        <SelectRow
          id="screen-reader-announcements"
          setting="screenReaderAnnouncements"
          options={[
            { value: "status", label: gt`Status` },
            { value: "messages", label: gt`Status and messages` },
            { value: "everything", label: gt`Everything` },
          ]}
        />
        <SwitchRow id="screen-reader-window-title" setting="screenReaderWindowTitle" />
      </Section>
    </Page>
  );
}

const COLUMN_CHOICES = [1, 2, 3, 4];

function ColumnsRow() {
  const gt = useGT();
  const { value: count } = useSettingValue("chatColumns");
  const { value: fit } = useSettingValue("chatColumnsFit");
  const update = useUpdateScopedSettings();
  const counts = COLUMN_CHOICES.includes(count) ? COLUMN_CHOICES : [...COLUMN_CHOICES, count];
  return (
    <Row
      id="chat-columns"
      control={
        <SelectControl
          value={fit ? "fit" : String(count)}
          options={[
            ...counts.map((choice) => ({ value: String(choice), label: String(choice) })),
            { value: "fit", label: gt`As many as fit` },
          ]}
          onChange={(choice) =>
            update(
              choice === "fit"
                ? { chatColumnsFit: true }
                : { chatColumns: Number(choice), chatColumnsFit: false },
            )
          }
        />
      }
    />
  );
}

function LineWidthRow() {
  const gt = useGT();
  const { value, set } = useSettingValue("chatLineWidth");
  return (
    <Row
      id="chat-width"
      control={
        <NumberControl
          value={value}
          min={MIN_CHAT_LINE_WIDTH}
          max={MAX_CHAT_LINE_WIDTH}
          unit={gt`characters`}
          onCommit={set}
          onClear={() => set(null)}
        />
      }
    />
  );
}
