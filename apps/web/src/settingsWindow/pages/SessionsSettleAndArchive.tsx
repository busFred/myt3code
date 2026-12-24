import {
  DEFAULT_UNIFIED_SETTINGS,
  MAX_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
  MIN_SIDEBAR_AUTO_SETTLE_AFTER_DAYS,
} from "@t3tools/contracts/settings";
import { T, useGT } from "gt-react";

import { SnoozePresetsRow } from "~/components/settings/SnoozePresetsSettings";

import { useSettingsWindowLocation } from "../location";
import { PanelContent } from "../PanelRows";
import { ScreenPlace } from "../everywhere/screenKind";
import { Lockable, SwitchRow, useSettingValue } from "../rows";
import { ButtonControl, NumberControl, SwitchControl } from "../ui/controls";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";

export default function SessionsSettleAndArchive() {
  const gt = useGT();
  const { screen, openScreen } = useSettingsWindowLocation();
  if (screen?.name === "snooze") {
    return (
      <SubScreen title={gt`Snooze choices`}>
        <ScreenPlace item={screen.item}>
          <PanelContent id="snooze-options">
            <SnoozePresetsRow />
          </PanelContent>
        </ScreenPlace>
      </SubScreen>
    );
  }
  return (
    <Page id="sessions-settle">
      <Section id="settle-automatically">
        <QuietSessionsRows />
        <SwitchRow id="auto-settle-merged-threads" setting="sidebarAutoSettleOnMerge" />
        <KeepWithPullRequestRow />
      </Section>
      <Section id="settle-snooze">
        <Row
          id="snooze-options"
          control={
            <ButtonControl onClick={() => openScreen("snooze")}>
              <T context="verb, opens an editor">Edit</T>
            </ButtonControl>
          }
        />
      </Section>
      <Section id="settle-ask-before">
        <SwitchRow id="unpin-confirmation" setting="confirmThreadUnpin" />
        <SwitchRow id="archive-confirmation" setting="confirmThreadArchive" />
        <SwitchRow id="delete-confirmation" setting="confirmThreadDelete" />
        <SwitchRow id="terminal-close-confirmation" setting="confirmTerminalClose" />
      </Section>
    </Page>
  );
}

function QuietSessionsRows() {
  const gt = useGT();
  const { value, mixed, lockedReason, set } = useSettingValue("sidebarAutoSettleAfterDays");
  return (
    <>
      <Row
        id="auto-settle-inactive-threads"
        control={
          <Lockable reason={lockedReason}>
            <SwitchControl
              checked={mixed ? false : value !== null}
              mixed={mixed}
              onChange={(on) =>
                set(on ? (DEFAULT_UNIFIED_SETTINGS.sidebarAutoSettleAfterDays ?? 7) : null)
              }
            />
          </Lockable>
        }
      />
      {value === null ? null : (
        <Row
          id="days-before-auto-settle"
          control={
            <Lockable reason={lockedReason}>
              <NumberControl
                value={mixed ? null : value}
                unit={gt`days`}
                min={MIN_SIDEBAR_AUTO_SETTLE_AFTER_DAYS}
                max={MAX_SIDEBAR_AUTO_SETTLE_AFTER_DAYS}
                onCommit={set}
              />
            </Lockable>
          }
        />
      )}
    </>
  );
}

function KeepWithPullRequestRow() {
  const { value: days } = useSettingValue("sidebarAutoSettleAfterDays");
  return days === null ? null : (
    <SwitchRow id="keep-threads-with-pull-requests" setting="sidebarAutoSettleKeepPullRequests" />
  );
}
