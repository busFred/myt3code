import type { EverywhereScope } from "@t3tools/shared/everywhereSettings";
import { T, useMessages } from "gt-react";

import { InlineButton } from "~/components/ui/button";

import { type SettingId, settingPlace } from "../registry";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { ROW_BINDINGS, type RowBinding } from "./rowBindings";
import { SettingValueControl } from "./settingKinds";
import { useEverywhereSetting } from "./useSettingPlaces";

const BOUND_ROWS = Object.entries(ROW_BINDINGS) as ReadonlyArray<readonly [SettingId, RowBinding]>;

/** What one project or machine has different from everywhere, on its own screen. */
export function OwnSettings({
  scope,
}: {
  readonly scope: Exclude<EverywhereScope, { readonly kind: "everywhere" }>;
}) {
  return (
    <Section title={<T>Different from everywhere</T>}>
      <p className="mt-0.5 text-xs text-muted-foreground">
        <T>Give it more values of its own with the ⋯ beside a setting.</T>
      </p>
      {BOUND_ROWS.map(([id, binding]) => {
        const differs = settingPlace(id)?.setting.differs;
        return scope.kind === "machine" || differs === "project" ? (
          <OwnSettingRow key={id} id={id} binding={binding} scope={scope} />
        ) : null;
      })}
    </Section>
  );
}

function OwnSettingRow({
  id,
  binding,
  scope,
}: {
  readonly id: SettingId;
  readonly binding: RowBinding;
  readonly scope: Exclude<EverywhereScope, { readonly kind: "everywhere" }>;
}) {
  const m = useMessages();
  const { places, set } = useEverywhereSetting(binding.setting, binding.part);
  const value =
    scope.kind === "machine"
      ? places.machines.find((machine) => machine.id === scope.id)?.value
      : places.projects.find((project) => project.key === scope.key)?.value;
  const place = settingPlace(id);
  if (value === undefined || place === undefined) return null;
  return (
    <Row
      name={m(place.setting.name)}
      help={`${m(place.group.name)} › ${m(place.page.name)}`}
      control={
        <SettingValueControl
          kind={binding.kind}
          value={value}
          onChange={(next) => set(scope, next)}
        />
      }
      note={
        <InlineButton tone="muted" onClick={() => set(scope, undefined)}>
          <T>Same as everywhere</T>
        </InlineButton>
      }
    />
  );
}
