import { EVERYWHERE } from "@t3tools/shared/everywhereSettings";
import { useMessages } from "gt-react";
import type { ReactNode } from "react";

import { type SettingId, settingDefinition } from "../registry";
import { Row } from "../ui/Row";
import type { SettingPart } from "./scopes";
import { type SettingKind, SettingValueControl } from "./settingKinds";
import { useDifferences } from "./useDifferences";
import { useEverywhereSetting } from "./useSettingPlaces";

/**
 * A row whose value applies everywhere, with the ⋯ window for projects and machines. `setting` is
 * a server setting's name, or `client.` and an app setting's.
 */
export function EverywhereRow({
  id,
  setting,
  part,
  kind,
  help,
  disabled,
  wide,
}: {
  readonly id: SettingId;
  readonly setting: string;
  /** When the row is only a part of what `setting` saves. */
  readonly part?: SettingPart;
  readonly kind: SettingKind;
  readonly help?: ReactNode;
  readonly disabled?: boolean;
  readonly wide?: boolean;
}) {
  const m = useMessages();
  const { name, differs } = settingDefinition(id);
  const { places, set } = useEverywhereSetting(setting, part);
  const { more, note } = useDifferences({
    name: m(name),
    kind,
    places,
    of: differs === "project" || differs === "computer" ? differs : "machine",
    onChange: set,
  });
  return (
    <Row
      id={id}
      help={help}
      wide={wide === true}
      control={
        <SettingValueControl
          kind={kind}
          value={places.everywhere}
          onChange={(value) => set(EVERYWHERE, value)}
          disabled={disabled === true}
        />
      }
      more={more}
      note={note}
    />
  );
}
