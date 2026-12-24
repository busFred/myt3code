import { useGT } from "gt-react";

import { updateClientSettings, useClientSettings } from "~/hooks/useSettings";

import { SelectControl } from "../ui/controls";
import { Row } from "../ui/Row";
import type { RowExtras } from "./rowExtras";

export function ProjectColorRow(extras: RowExtras) {
  const gt = useGT();
  const mode = useClientSettings((settings) => settings.projectColorMode);
  return (
    <Row
      id="project-color"
      {...extras}
      control={
        <SelectControl
          value={mode}
          options={[
            { value: "icon", label: gt`On the icon` },
            { value: "icon-and-row", label: gt`On the icon and the row` },
            { value: "none", label: gt`None` },
          ]}
          onChange={(next) => void updateClientSettings({ projectColorMode: next })}
        />
      }
    />
  );
}
