import { useGT } from "gt-react";

import { useSettingsScope } from "~/components/settings/SettingsScopeContext";

import { Lockable, SelectRow, SwitchRow, useSettingValue } from "../rows";
import { SelectControl } from "../ui/controls";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";

export default function AdvancedExperiments() {
  const gt = useGT();
  return (
    <Page id="advanced-experiments">
      <Section id="experiments-window">
        <SelectRow
          id="layout-mode"
          setting="layoutMode"
          options={[
            { value: "vscode", label: gt`VS Code` },
            { value: "native", label: gt`T3 Code` },
          ]}
        />
        <SelectRow
          id="side-thread-open-target"
          setting="sideThreadOpenTarget"
          options={[
            { value: "panel", label: gt`Side panel` },
            { value: "main", label: gt`Main view` },
          ]}
        />
      </Section>
      <Section id="experiments-early">
        <SwitchRow id="thread-groups" setting="threadGroupsEnabled" />
        <SwitchRow id="thread-group-tint" setting="sidebarThreadGroupTint" />
        <SwitchRow id="broadcast-mode" setting="broadcastMode" />
        <SwitchRow id="background-compaction-beta" setting="backgroundCompactionEnabled" />
      </Section>
      <Section id="experiments-feedback">
        <FeedbackRow label={{ ask: gt`Only when you ask`, auto: gt`Automatic`, off: gt`Off` }} />
      </Section>
    </Page>
  );
}

function FeedbackRow({
  label,
}: {
  readonly label: { readonly ask: string; readonly auto: string; readonly off: string };
}) {
  const { connectedEnvironments } = useSettingsScope();
  const { value, mixed, lockedReason, set } = useSettingValue("agentFeedback");
  // Older machines would drop the setting.
  const supported =
    connectedEnvironments.length > 0 &&
    connectedEnvironments.every(
      ({ serverConfig }) => serverConfig?.environment.capabilities.agentFeedback === true,
    );
  if (!supported) return null;
  return (
    <Row
      id="agent-feedback"
      control={
        <Lockable reason={lockedReason}>
          <SelectControl
            value={mixed ? null : value.mode}
            placeholder="…"
            options={[
              { value: "on-request", label: label.ask },
              { value: "auto", label: label.auto },
              { value: "off", label: label.off },
            ]}
            onChange={(mode) => set({ mode })}
          />
        </Lockable>
      }
    />
  );
}
