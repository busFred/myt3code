import type { TimestampFormat } from "@t3tools/contracts/settings";
import { useState } from "react";

import { Input, type InputProps } from "./input";

type TimeInputProps = Omit<
  InputProps,
  "type" | "value" | "defaultValue" | "onChange" | "onValueChange" | "nativeInput"
> & {
  /** `HH:MM`, or empty. */
  value: string;
  /** Like the browser's time field, reports an empty string while the time is incomplete. */
  onValueChange: (value: string) => void;
  timestampFormat: TimestampFormat;
};

function parseTime(text: string): string {
  const match = /^(\d{1,2}):?(\d{2})$/.exec(text.trim());
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return "";
  return `${match[1]!.padStart(2, "0")}:${match[2]}`;
}

/** Browsers pick 12- or 24-hour time fields by their own language, so 24-hour needs a text field. */
function TimeInput({ value, onValueChange, timestampFormat, ...props }: TimeInputProps) {
  const [draft, setDraft] = useState<string | null>(null);
  if (timestampFormat !== "24-hour") {
    return (
      <Input
        {...props}
        nativeInput
        type="time"
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
      />
    );
  }
  return (
    <Input
      {...props}
      nativeInput
      type="text"
      inputMode="numeric"
      autoComplete="off"
      maxLength={5}
      value={draft ?? value}
      aria-invalid={draft !== null && parseTime(draft) === "" ? true : undefined}
      onChange={(event) => {
        setDraft(event.target.value);
        onValueChange(parseTime(event.target.value));
      }}
      onBlur={() => setDraft(null)}
    />
  );
}

export { TimeInput };
