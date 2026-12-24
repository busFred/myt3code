import { useGT } from "gt-react";

import { SwitchRow, useSettingValue } from "../rows";
import { SelectControl } from "../ui/controls";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";

export default function SessionsLimitsAndRestarts() {
  const gt = useGT();
  const { value: showUsed, set: setShowUsed } = useSettingValue("usageLimitsShowUsed");
  return (
    <Page id="sessions-limits">
      <Section id="limits-usage">
        <SwitchRow id="auto-resume-limited-threads" setting="autoResumeLimitedThreads" />
        <SwitchRow id="snooze-limited-threads" setting="snoozeLimitedThreads" />
        <Row
          id="usage-limits-show-used"
          control={
            <SelectControl
              value={showUsed ? "used" : "left"}
              options={[
                { value: "left", label: gt`What is left` },
                { value: "used", label: gt`What is used` },
              ]}
              onChange={(shown) => setShowUsed(shown === "used")}
            />
          }
        />
      </Section>
      <Section id="limits-restarts">
        <SwitchRow
          id="continue-threads-after-server-update"
          setting="continueThreadsAfterServerUpdate"
        />
      </Section>
    </Page>
  );
}
