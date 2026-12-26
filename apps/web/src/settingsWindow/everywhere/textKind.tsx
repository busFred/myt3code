import type { Msg } from "gt-react";
import { msg, useMessages } from "gt-react";
import { useState } from "react";

import { useSaveWhenRemoved } from "~/hooks/useSaveWhenRemoved";

import { TextAreaControl, TextControl } from "../ui/controls";
import type { SettingKind } from "./settingKinds";

const MAX_SHOWN = 40;

/** A text of its own; `empty` says what no text means. */
export function textKind({
  empty,
  placeholder,
  lines = false,
  maxLength,
}: {
  readonly empty: string | Msg;
  readonly placeholder?: string | Msg;
  readonly lines?: boolean;
  readonly maxLength?: number;
}): SettingKind {
  return {
    kind: "own",
    text: (value) => {
      const text = typeof value === "string" ? value.trim() : "";
      if (text === "") return empty;
      return text.length > MAX_SHOWN ? `${text.slice(0, MAX_SHOWN)}…` : text;
    },
    control: (props) => (
      <OwnText {...props} lines={lines} placeholder={placeholder ?? empty} maxLength={maxLength} />
    ),
  };
}

function OwnText({
  value,
  onChange,
  disabled,
  lines,
  placeholder,
  maxLength,
}: {
  readonly value: unknown;
  readonly onChange: (value: string) => void;
  readonly disabled: boolean;
  readonly lines: boolean;
  readonly placeholder: string | Msg;
  readonly maxLength: number | undefined;
}) {
  const m = useMessages();
  const text = typeof value === "string" ? value : "";
  const label = m(msg({ context: "the value of a setting" })`Value`);
  const [draft, setDraft] = useState<string | null>(null);
  const save = (typed: string) => {
    if (typed.trim() !== text) onChange(typed.trim());
  };
  const noteTyped = useSaveWhenRemoved(save);
  return lines ? (
    <div
      data-saves-when-left
      className="w-full min-w-70"
      onBlur={() => {
        noteTyped(null);
        if (draft !== null) save(draft);
        setDraft(null);
      }}
    >
      <TextAreaControl
        label={label}
        value={draft ?? text}
        placeholder={m(placeholder)}
        disabled={disabled}
        onDraft={(typed) => {
          noteTyped(typed);
          setDraft(typed);
        }}
      />
    </div>
  ) : (
    <TextControl
      label={label}
      value={text}
      placeholder={m(placeholder)}
      disabled={disabled}
      dir="auto"
      {...(maxLength === undefined ? {} : { maxLength })}
      onCommit={(next) => onChange(next.trim())}
    />
  );
}
