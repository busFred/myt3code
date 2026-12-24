import { useGT } from "gt-react";

import { SelectRow, SwitchRow, useSettingValue } from "../rows";
import { SelectControl } from "../ui/controls";
import { Page } from "../ui/Page";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";

export default function LookFilesAndDiffs() {
  const gt = useGT();
  return (
    <Page id="look-files">
      <Section id="files-diffs">
        <SelectRow
          id="diff-layout"
          setting="diffLayout"
          options={[
            { value: "stacked", label: gt({ context: "diff layout" })`Stacked` },
            { value: "split", label: gt`Side by side` },
          ]}
        />
        <FilesStartRow />
        <SwitchRow id="hide-whitespace-changes" setting="diffIgnoreWhitespace" />
      </Section>
      <Section id="files-opening">
        <SwitchRow id="pull-request-links-open-in-app" setting="pullRequestLinksOpenInApp" />
        <SwitchRow id="proactive-panels" setting="proactivePanelsEnabled" />
      </Section>
    </Page>
  );
}

function FilesStartRow() {
  const gt = useGT();
  const { value: folded, set } = useSettingValue("diffFilesCollapsed");
  return (
    <Row
      id="default-diff-file-state"
      control={
        <SelectControl
          value={folded ? "folded" : "open"}
          options={[
            { value: "open", label: gt({ context: "files start expanded" })`Open` },
            { value: "folded", label: gt`Folded` },
          ]}
          onChange={(state) => set(state === "folded")}
        />
      }
    />
  );
}
