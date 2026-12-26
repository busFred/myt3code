import { isElectron } from "~/env";

import { SwitchRow } from "../rows";
import {
  EvenLoudnessRow,
  NotificationAlertRow,
  NotificationSoundRow,
  NotificationVolumeRow,
  OwnSoundRow,
} from "../rows/NotificationRows";
import { Page } from "../ui/Page";
import { Section } from "../ui/Section";

export default function SessionsNotifications() {
  return (
    <Page id="sessions-notifications">
      <Section id="notifications-needs-you">
        <NotificationAlertRow kind="input" />
        <NotificationSoundRow kind="input" />
        <NotificationVolumeRow kind="input" />
      </Section>
      <Section id="notifications-finished">
        <NotificationAlertRow kind="completion" />
        <NotificationSoundRow kind="completion" />
        <NotificationVolumeRow kind="completion" />
      </Section>
      <Section id="notifications-sounds">
        <OwnSoundRow />
        <EvenLoudnessRow />
      </Section>
      <Section id="notifications-in-app">
        <SwitchRow id="in-app-notifications" setting="inAppNotificationsEnabled" />
      </Section>
      {isElectron ? (
        <Section id="notifications-machines">
          <SwitchRow id="host-request-notifications" setting="hostRequestNotificationsEnabled" />
        </Section>
      ) : null}
    </Page>
  );
}
