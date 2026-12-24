import { type EverywhereScope, sameValue } from "@t3tools/shared/everywhereSettings";
import type * as Schema from "effect/Schema";
import { type Msg, useGT, useMessages } from "gt-react";
import type { ReactNode } from "react";

import { NumberControl, SelectControl, SwitchControl } from "../ui/controls";

type Json = Schema.Json;

export interface SettingChoice {
  readonly value: Json;
  readonly label: string | Msg;
}

/** How a setting's value is shown and changed, in its row and for each project and machine. */
export type SettingKind =
  | { readonly kind: "switch" }
  | {
      readonly kind: "choice";
      readonly options: readonly SettingChoice[];
      /** Names a value that is not one of the options, such as "Custom". */
      readonly other?: string | Msg;
    }
  | {
      readonly kind: "number";
      readonly unit?: string | Msg;
      readonly min?: number;
      readonly max?: number;
      readonly step?: number;
      /** Names the value null. */
      readonly none?: string | Msg;
      /** For a value saved in another unit, such as milliseconds. */
      readonly read?: (value: Json) => number;
      readonly write?: (value: number) => Json;
    }
  | {
      /** A control of its own, such as a model or a text. */
      readonly kind: "own";
      /** Fixed choices besides a value of its own, such as "None". */
      readonly options?: readonly SettingChoice[];
      /** The value its own control starts with when everywhere is one of the options. */
      readonly start?: () => Json | null;
      readonly text: (value: Json) => string | Msg;
      readonly control: (props: {
        readonly value: Json;
        readonly onChange: (value: Json) => void;
        readonly disabled: boolean;
        /** The project or machine; absent on the row itself. */
        readonly place?: EverywhereScope;
      }) => ReactNode;
    };

const numberOf = (kind: Extract<SettingKind, { kind: "number" }>, value: Json) =>
  kind.read ? kind.read(value) : typeof value === "number" ? value : 0;

export function useSettingValueText(kind: SettingKind): (value: Json) => string {
  const gt = useGT();
  const m = useMessages();
  return (value) => {
    if (kind.kind === "switch") {
      return value === true
        ? gt({ context: "setting value" })`On`
        : gt({ context: "setting value" })`Off`;
    }
    if (kind.kind === "choice") {
      const label =
        kind.options.find((option) => sameValue(option.value, value))?.label ?? kind.other;
      return label === undefined ? gt({ context: "setting value" })`Custom` : m(label);
    }
    if (kind.kind === "own") {
      return m(
        kind.options?.find((option) => sameValue(option.value, value))?.label ?? kind.text(value),
      );
    }
    if (value === null && kind.none !== undefined) return m(kind.none);
    const number = String(numberOf(kind, value));
    return kind.unit === undefined ? number : `${number} ${m(kind.unit)}`;
  };
}

/** A row's control. Without a value, no machine that knows it is connected. */
export function SettingValueControl({
  kind,
  value,
  onChange,
  disabled = false,
}: {
  readonly kind: SettingKind;
  readonly value: Json | undefined;
  readonly onChange: (value: Json) => void;
  readonly disabled?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const textOf = useSettingValueText(kind);
  const off = disabled || value === undefined;
  if (kind.kind === "switch") {
    return <SwitchControl checked={value === true} onChange={onChange} disabled={off} />;
  }
  if (kind.kind === "number") {
    return (
      <NumberControl
        value={value === undefined || value === null ? null : numberOf(kind, value)}
        onCommit={(next) => onChange(kind.write ? kind.write(next) : next)}
        unit={kind.unit === undefined ? undefined : m(kind.unit)}
        min={kind.min ?? 0}
        {...(kind.max === undefined ? {} : { max: kind.max })}
        {...(kind.step === undefined ? {} : { step: kind.step })}
        disabled={off}
      />
    );
  }
  if (kind.kind === "own") {
    if (value === undefined) return null;
    const { options = [] } = kind;
    const chosen = options.findIndex((option) => sameValue(option.value, value));
    if (options.length === 0) return kind.control({ value, onChange, disabled: off });
    return (
      <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
        <SelectControl
          value={chosen === -1 ? OWN : String(chosen)}
          options={[
            ...options.map(({ label }, place) => ({ value: String(place), label: m(label) })),
            { value: OWN, label: gt`Its own` },
          ]}
          onChange={(next) =>
            onChange(
              next === OWN ? ownStart(kind, value, value) : (options[Number(next)]?.value ?? null),
            )
          }
          disabled={off}
        />
        {chosen === -1 ? kind.control({ value, onChange, disabled: off }) : null}
      </div>
    );
  }
  const index = kind.options.findIndex((option) => sameValue(option.value, value));
  return (
    <SelectControl
      value={index === -1 ? null : String(index)}
      placeholder={value === undefined ? "" : textOf(value)}
      options={kind.options.map(({ label }, place) => ({ value: String(place), label: m(label) }))}
      onChange={(place) => {
        const option = kind.options[Number(place)];
        if (option) onChange(option.value);
      }}
      disabled={off}
    />
  );
}

const isOption = (kind: SettingKind, value: Json) =>
  kind.kind === "own" && kind.options?.some((option) => sameValue(option.value, value)) === true;

function ownStart(kind: SettingKind, value: Json | undefined, everywhere: Json): Json {
  const current = value ?? everywhere;
  return kind.kind === "own" && isOption(kind, current) ? (kind.start?.() ?? current) : current;
}

/** Whether a difference shows the setting's own control below its line. */
export const showsOwnControl = (kind: SettingKind, value: Json | undefined) =>
  kind.kind === "own" && value !== undefined && !isOption(kind, value);

const SAME = "same";
const OWN = "own";

/** The control of one project or machine: "Same", or a value of its own. */
export function DifferenceControl({
  kind,
  name,
  value,
  everywhere,
  onChange,
}: {
  readonly kind: SettingKind;
  /** The project or machine. */
  readonly name: string;
  /** Undefined: the same as everywhere. */
  readonly value: Json | undefined;
  readonly everywhere: Json;
  readonly onChange: (value: Json | undefined) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const textOf = useSettingValueText(kind);
  const same = gt({ context: "as everywhere" })`Same`;
  if (kind.kind === "number") {
    return (
      <NumberControl
        label={name}
        value={value === undefined ? null : numberOf(kind, value)}
        placeholder={same}
        onCommit={(next) => onChange(kind.write ? kind.write(next) : next)}
        onClear={() => onChange(undefined)}
        unit={kind.unit === undefined ? undefined : m(kind.unit)}
        min={kind.min ?? 0}
        {...(kind.max === undefined ? {} : { max: kind.max })}
        {...(kind.step === undefined ? {} : { step: kind.step })}
      />
    );
  }
  const options: readonly SettingChoice[] =
    kind.kind === "switch"
      ? [false, true].map((option) => ({ value: option, label: textOf(option) }))
      : (kind.options ?? []);
  const place = options.findIndex((option) => sameValue(option.value, value));
  return (
    <SelectControl
      label={name}
      className="w-47.5"
      {...(value === undefined ? { variant: "ghost" as const } : {})}
      placeholder={same}
      value={value === undefined ? null : place === -1 ? OWN : String(place)}
      options={[
        { value: SAME, label: same },
        ...options.map(({ label }, index) => ({ value: String(index), label: m(label) })),
        // A value of its own that no option stands for.
        ...(kind.kind === "own" || (value !== undefined && place === -1)
          ? [{ value: OWN, label: kind.kind === "own" ? gt`Its own` : textOf(value ?? null) }]
          : []),
      ]}
      onChange={(next) => {
        if (next === SAME) onChange(undefined);
        else if (next === OWN) onChange(ownStart(kind, value, everywhere));
        else onChange(options[Number(next)]?.value);
      }}
    />
  );
}
