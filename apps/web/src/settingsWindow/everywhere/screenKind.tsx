import { type EverywhereScope, everywhereProjectKey } from "@t3tools/shared/everywhereSettings";
import type * as Schema from "effect/Schema";
import { type Msg, T } from "gt-react";
import type { ReactNode } from "react";

import { useSettingsProjectGroups } from "~/components/settings/useSettingsProjectGroups";

import { useSettingsWindowLocation } from "../location";
import { ButtonControl } from "../ui/controls";
import { PlaceScope } from "./EverywhereScope";
import type { SettingKind } from "./settingKinds";

/** A value too big for a line, such as a list: "Edit" opens `screen` for that place. */
export function screenKind(
  screen: string,
  text: (value: Schema.Json) => string | Msg,
): SettingKind {
  return {
    kind: "own",
    text,
    control: ({ place }) => <EditOnScreen screen={screen} place={place} />,
  };
}

function EditOnScreen({
  screen,
  place,
}: {
  readonly screen: string;
  readonly place: EverywhereScope | undefined;
}) {
  const { openScreen } = useSettingsWindowLocation();
  const groups = useSettingsProjectGroups();
  const item = (() => {
    if (place === undefined || place.kind === "everywhere") return undefined;
    if (place.kind === "machine") return `machine:${place.id}`;
    const group = groups.find(({ memberProjects }) =>
      memberProjects.some(
        (copy) => everywhereProjectKey({ ...copy, projectId: copy.id }) === place.key,
      ),
    );
    return group === undefined ? undefined : `project:${group.projectKey}`;
  })();
  return (
    <ButtonControl
      disabled={place !== undefined && item === undefined}
      onClick={() => openScreen(screen, item)}
    >
      <T context="verb, opens an editor">Edit</T>
    </ButtonControl>
  );
}

/** A screen's content for the place its link names, or for everywhere. */
export function ScreenPlace({
  item,
  children,
}: {
  readonly item: string | undefined;
  readonly children: ReactNode;
}) {
  if (item === undefined) return children;
  const at = item.indexOf(":");
  const rest = item.slice(at + 1);
  return (
    <PlaceScope
      place={
        item.startsWith("machine:")
          ? { kind: "machine", id: rest }
          : { kind: "project", group: rest }
      }
    >
      {children}
    </PlaceScope>
  );
}
