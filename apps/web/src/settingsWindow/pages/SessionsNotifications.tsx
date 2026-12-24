import { NotificationSettings } from "~/components/settings/NotificationSettings";

import { PanelRows } from "../PanelRows";
import { SwitchRow } from "../rows";
import { Page } from "../ui/Page";
import { Section } from "../ui/Section";

export default function SessionsNotifications() {
  return (
    <Page id="sessions-notifications">
      <Section>
        <PanelRows ids={["thread-notifications"]}>
          <NotificationSettings />
        </PanelRows>
      </Section>
      <Section id="notifications-in-app">
        <SwitchRow id="in-app-notifications" setting="inAppNotificationsEnabled" />
      </Section>
    </Page>
  );
}
