import { type ChangeEvent, type KeyboardEvent, useRef, useState } from "react";

import { useSaveWhenRemoved } from "./useSaveWhenRemoved";

export function useCommitOnBlur(
  value: string,
  onCommit: (next: string) => void,
  normalizeDraft?: (previous: string, next: string) => string,
) {
  const [draft, setDraft] = useState<string | null>(null);
  const valueOnFocus = useRef(value);
  const commit = (next: string) => {
    if (next !== valueOnFocus.current && next !== value) onCommit(next);
  };
  const noteTyped = useSaveWhenRemoved(commit);

  return {
    value: draft ?? value,
    onChange: (event: ChangeEvent<HTMLInputElement>) => {
      const next = event.target.value;
      const typed = normalizeDraft ? normalizeDraft(draft ?? value, next) : next;
      noteTyped(typed);
      setDraft(typed);
    },
    onFocus: () => {
      valueOnFocus.current = value;
      setDraft(value);
    },
    onBlur: () => {
      const next = draft ?? value;
      noteTyped(null);
      setDraft(null);
      commit(next);
    },
    onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter") {
        event.preventDefault();
        (event.target as HTMLInputElement).blur();
      }
    },
  };
}
