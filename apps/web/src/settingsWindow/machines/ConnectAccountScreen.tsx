import { useClerk, useUser } from "@clerk/react";
import { T, useGT } from "gt-react";

import { MobileClientsUserProfilePage } from "~/components/clerk/MobileClientsUserProfilePage";
import { T3ChatUserProfilePage } from "~/components/clerk/T3ChatUserProfilePage";
import { T3ConnectUserProfilePage } from "~/components/clerk/T3ConnectUserProfilePage";

import { useSettingsWindowLocation } from "../location";
import { Panel } from "../PanelRows";
import { ButtonControl } from "../ui/controls";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { SubScreen } from "../ui/SubScreen";

/** The user's T3 Connect account: who is signed in, its machines and phones, and T3 Chat. */
export function ConnectAccountScreen() {
  const gt = useGT();
  const clerk = useClerk();
  const { user } = useUser();
  const { back } = useSettingsWindowLocation();
  if (!user) {
    return <SubScreen title={gt`T3 Connect account`} help={<T>You are signed out.</T>} />;
  }
  return (
    <SubScreen title={gt`T3 Connect account`}>
      <Section title={gt`You`}>
        <Row
          name={user.primaryEmailAddress?.emailAddress ?? user.fullName ?? gt`Signed in`}
          help={gt`Signed out, this app loses the machines it only reaches through T3 Connect.`}
          control={
            <ButtonControl onClick={() => void clerk.signOut().then(back)}>
              <T>Sign out</T>
            </ButtonControl>
          }
        />
        <Row
          name={gt`Profile and sign-in`}
          help={gt`Email addresses, password and where you are signed in.`}
          control={
            <ButtonControl onClick={() => clerk.openUserProfile()}>
              <T context="verb, opens a page">Open</T>
            </ButtonControl>
          }
        />
      </Section>
      <Panel>
        <T3ConnectUserProfilePage />
        <MobileClientsUserProfilePage />
        <T3ChatUserProfilePage />
      </Panel>
    </SubScreen>
  );
}
