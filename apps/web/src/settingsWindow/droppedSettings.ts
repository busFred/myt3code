/**
 * Settings of the former pages that the settings window leaves out, and why. Every other id in
 * `settingsSearch.ts` needs a place in the registry, so an upstream sync shows what it added.
 */
export const DROPPED_SETTINGS: Readonly<Record<string, string>> = {
  "thread-details-items": "The card is off in the VS Code-like layout.",
  "sidebar-row-layout": "T3 Code's own layout only.",
  "boring-sidebar": "T3 Code's own layout only.",
  "boring-sidebar-multiline": "T3 Code's own layout only.",
  "shared-panel-width": "Does nothing in the VS Code-like layout.",
  "composer-context": "The VS Code-like layout always shows it.",
  "thread-popout-windows": "The VS Code-like layout always has it.",
  "update-track": "This version has no nightly track.",
  archive: "Opens in the main window.",
};
