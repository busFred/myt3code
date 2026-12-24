import { useGT } from "gt-react";

import { SelectRow } from "../rows";

export function ProjectColorRow() {
  const gt = useGT();
  return (
    <SelectRow
      id="project-color"
      setting="projectColorMode"
      options={[
        { value: "icon", label: gt`On the icon` },
        { value: "icon-and-row", label: gt`On the icon and the row` },
        { value: "none", label: gt`None` },
      ]}
    />
  );
}
