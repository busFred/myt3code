import { useEffectEvent, useLayoutEffect, useRef } from "react";

/**
 * For a field that saves when it is left. The page can also take it away while someone types, such
 * as when the server goes, and React tells no field about that. Note each new text, and null once
 * the field saved or dropped it.
 */
export function useSaveWhenRemoved(save: (text: string) => void): (text: string | null) => void {
  const typed = useRef<string | null>(null);
  const saveTyped = useEffectEvent(() => {
    const text = typed.current;
    typed.current = null;
    if (text !== null) save(text);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the last moment of the field; before paint, so nothing finds the text neither shown nor saved
  useLayoutEffect(() => () => saveTyped(), []);
  return (text) => {
    typed.current = text;
  };
}
