import { resolveEventKeys } from "@t3tools/shared/keybindingMatching";

import { listenInAppWindows } from "./appWindows";
import { isEditableFocused } from "./editableFocus";
import { isMacPlatform } from "./utils";

export function isSelectAllKey(event: KeyboardEvent): boolean {
  if (event.isComposing) return false;
  const mac = isMacPlatform(navigator.platform);
  return (
    (mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) &&
    !event.shiftKey &&
    !event.altKey &&
    resolveEventKeys(event).has("a")
  );
}

/**
 * Cmd/Ctrl+A outside a text field would take the text of the whole window. What selects its own
 * content, such as a file, has handled the key by the time it gets to the window.
 */
export function keepSelectAllInFields(): void {
  listenInAppWindows("keydown", (event) => {
    const key = event as KeyboardEvent;
    if (key.defaultPrevented || !isSelectAllKey(key) || isEditableFocused(key.target)) return;
    key.preventDefault();
  });
}
