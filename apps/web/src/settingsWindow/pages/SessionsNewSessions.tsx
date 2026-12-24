import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { ProjectDefaultsSettings } from "~/components/settings/ProjectDefaultsSettings";
import { ThreadsSettingsPanel } from "~/components/settings/SettingsPanels";
import { useSettingsScope } from "~/components/settings/SettingsScopeContext";

import { useSettingsWindowLocation } from "../location";
import { PanelRows } from "../PanelRows";
import { Lockable, SwitchRow, useSettingValue } from "../rows";
import { ButtonControl, SelectControl, TextAreaControl } from "../ui/controls";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";

export default function SessionsNewSessions() {
  const { screen, openScreen } = useSettingsWindowLocation();
  if (screen?.name === "titles") return <TitleInstructionsScreen />;
  return (
    <Page id="sessions-new">
      <Section id="new-sessions-agent">
        <PanelRows ids={["default-model", "fallback-model", "default-permissions"]}>
          <ProjectDefaultsSettings category="general" />
        </PanelRows>
      </Section>
      <Section id="new-sessions-folder">
        <StartInRow />
        <SwitchRow id="start-from-origin" setting="newWorktreesStartFromOrigin" />
      </Section>
      <Section id="new-sessions-titles">
        <PanelRows ids={["text-generation-model"]}>
          <ThreadsSettingsPanel />
        </PanelRows>
        <Row
          id="thread-title-instructions"
          control={
            <ButtonControl onClick={() => openScreen("titles")}>
              <T context="verb, opens an editor">Edit</T>
            </ButtonControl>
          }
        />
      </Section>
    </Page>
  );
}

function StartInRow() {
  const gt = useGT();
  const { target } = useSettingsScope();
  const { mixed, lockedReason, set } = useSettingValue("defaultThreadEnvMode");
  const effective = target
    ? resolveProjectSettings(target.settings, null, null, null).settings.defaultThreadEnvMode
    : null;
  return (
    <Row
      id="new-threads"
      control={
        <Lockable reason={lockedReason}>
          <SelectControl
            value={mixed ? null : effective}
            placeholder="…"
            options={[
              { value: "worktree", label: gt`New worktree` },
              { value: "local", label: gt`Project folder` },
            ]}
            onChange={set}
          />
        </Lockable>
      }
    />
  );
}

function TitleInstructionsScreen() {
  const gt = useGT();
  const { back } = useSettingsWindowLocation();
  const { value, mixed, lockedReason, set } = useSettingValue("threadTitleInstructions");
  const saved = mixed ? "" : value;
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <SubScreen
      title={gt`Title instructions`}
      help={gt`Tells the model how to name sessions.`}
      footer={
        <>
          <Button
            size="sm"
            disabled={lockedReason !== undefined || (!mixed && (draft ?? saved).trim() === saved)}
            onClick={() => {
              set((draft ?? saved).trim());
              back();
            }}
          >
            <T>Save</T>
          </Button>
          <Button size="sm" variant="outline" onClick={back}>
            <T>Cancel</T>
          </Button>
        </>
      }
    >
      <Section>
        <Row
          name={gt`Instructions`}
          help={lockedReason ?? gt`For example: at most 6 words, start with the area.`}
          wide
          control={
            <TextAreaControl
              value={draft ?? saved}
              disabled={lockedReason !== undefined}
              onDraft={setDraft}
            />
          }
        />
      </Section>
    </SubScreen>
  );
}
