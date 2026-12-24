import { type ComponentProps, type ReactNode, useState } from "react";

import { Button } from "~/components/ui/button";
import { DraftInput } from "~/components/ui/draft-input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import { cn } from "~/lib/utils";

import { useRowLabel } from "./rowLabel";

/** Inside a `Row` a control is named by the row; `label` is for a second control beside it. */
interface ControlProps {
  readonly label?: string;
  readonly disabled?: boolean | undefined;
}

export interface SelectOption<Value extends string> {
  readonly value: Value;
  readonly label: ReactNode;
  readonly disabled?: boolean;
}

export function SelectControl<Value extends string>({
  value,
  options,
  onChange,
  placeholder,
  label,
  disabled,
  variant,
  className,
}: ControlProps & {
  readonly variant?: "default" | "ghost";
  /** Null shows `placeholder`. */
  readonly value: Value | null;
  readonly options: readonly SelectOption<Value>[];
  readonly onChange: (value: Value) => void;
  readonly placeholder?: string;
  readonly className?: string;
}) {
  const labelProps = useRowLabel(label);
  return (
    <Select
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null && next !== value) onChange(next);
      }}
    >
      <SelectTrigger
        size="sm"
        {...(variant === undefined ? {} : { variant })}
        className={cn("w-auto max-w-52.5 min-w-0", className)}
        {...labelProps}
      >
        <SelectValue placeholder={placeholder}>
          {value === null ? undefined : options.find((option) => option.value === value)?.label}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false}>
        {options.map((option) => (
          <SelectItem
            key={option.value}
            value={option.value}
            {...(option.disabled ? { disabled: true } : {})}
          >
            {option.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

export function SwitchControl({
  checked,
  onChange,
  mixed,
  label,
  disabled,
}: ControlProps & {
  readonly checked: boolean;
  readonly mixed?: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  const labelProps = useRowLabel(label);
  return (
    <Switch
      checked={checked}
      mixed={mixed === true}
      disabled={disabled === true}
      onCheckedChange={onChange}
      {...labelProps}
    />
  );
}

/** A number and its unit. Saves on Enter or when the field loses focus. */
export function NumberControl({
  value,
  onCommit,
  onClear,
  unit,
  min,
  max,
  step = 1,
  placeholder,
  label,
  disabled,
}: ControlProps & {
  /** Null shows an empty field with `placeholder`. */
  readonly value: number | null;
  readonly onCommit: (value: number) => void;
  /** Emptying the field; without this, an empty field goes back to its value. */
  readonly onClear?: (() => void) | undefined;
  readonly unit?: ReactNode;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
  readonly placeholder?: string;
}) {
  const labelProps = useRowLabel(label);
  return (
    <span className="flex items-center gap-1.5 text-sm">
      <DraftInput
        type="number"
        size="sm"
        className="w-16"
        value={value === null ? "" : String(value)}
        min={min}
        max={max}
        step={step}
        placeholder={placeholder}
        disabled={disabled}
        onCommit={(draft) => {
          if (draft.trim() === "" && onClear) {
            if (value !== null) onClear();
            return;
          }
          const parsed = draft.trim() === "" ? Number.NaN : Number(draft);
          const next = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, parsed));
          if (Number.isFinite(next) && next !== value) onCommit(next);
        }}
        {...labelProps}
      />
      {unit}
    </span>
  );
}

/** One line of text. Saves on Enter or when the field loses focus. */
export function TextControl({
  label,
  className,
  ...props
}: Omit<ComponentProps<typeof DraftInput>, "size" | "aria-label"> & { readonly label?: string }) {
  const labelProps = useRowLabel(label);
  return (
    <DraftInput
      size="sm"
      className={cn("w-47.5 max-w-full", className)}
      {...labelProps}
      {...props}
    />
  );
}

/** Several lines, for a `wide` row of a screen with a Save button. */
export function TextAreaControl({
  value,
  onDraft,
  placeholder,
  label,
  disabled,
}: ControlProps & {
  readonly value: string;
  readonly onDraft: (value: string) => void;
  readonly placeholder?: string;
}) {
  const labelProps = useRowLabel(label);
  return (
    <Textarea
      className="w-full"
      dir="auto"
      rows={4}
      placeholder={placeholder}
      disabled={disabled}
      value={value}
      onChange={(event) => onDraft(event.currentTarget.value)}
      {...labelProps}
    />
  );
}

/** A row's button, such as "Edit" or "Browse themes". Opens a `SubScreen` or does one thing. */
export function ButtonControl(
  props: Omit<ComponentProps<typeof Button>, "size" | "variant"> & {
    readonly variant?: "outline" | "destructive-outline";
  },
) {
  return <Button size="sm" variant="outline" {...props} />;
}

/** A value that is only shown. */
export function ValueText({ children }: { readonly children: ReactNode }) {
  return (
    <span className="min-w-0 text-end text-sm text-muted-foreground [overflow-wrap:anywhere]">
      {children}
    </span>
  );
}

/** A percentage, such as a volume. Saves when the thumb is let go. */
export function SliderControl({
  value,
  onCommit,
  min = 0,
  max = 100,
  step = 1,
  label,
  disabled,
}: ControlProps & {
  readonly value: number;
  readonly onCommit: (value: number) => void;
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
}) {
  const labelProps = useRowLabel(label);
  const [draft, setDraft] = useState<number | null>(null);
  const shown = draft ?? value;
  const commit = () => {
    if (draft !== null && draft !== value) onCommit(draft);
    setDraft(null);
  };
  return (
    <span className="flex items-center gap-2">
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={shown}
        disabled={disabled}
        className="w-32 accent-primary disabled:opacity-64"
        onChange={(event) => setDraft(event.currentTarget.valueAsNumber)}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
        {...labelProps}
      />
      <span className="w-10 text-end text-sm text-muted-foreground tabular-nums">{shown}%</span>
    </span>
  );
}
