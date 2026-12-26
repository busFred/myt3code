/**
 * Settings of the former pages that the settings window leaves out, and why. Every other id in
 * `settingsSearch.ts` needs a place in the registry, so an upstream sync shows what it added. Keys
 * with "control:" are controls that never had an id.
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
  "all-clients": "My machines lists every device with access.",
  "file-link-open-target": "The VS Code-like layout always opens a tab.",
  "keep-running-in-tray": 'It is "Keep running" of "Closing the main window".',
  "notifications-only-when-needed": "A finished session has an alert and a sound of its own.",
  "control:pairing-link-choices":
    "Rights, name, end date and address of a pairing link, and cancelling one: `t3 pair`. Left out, the owner's decision 2026-12-24.",
  "control:sign-in-renewal":
    "Renewing a sign-in, its rights, and ending it on one machine: `t3 auth session`. Left out, the owner's decision 2026-12-24.",
  "control:machine-link-choices":
    "Links between machines with less access or an end date, ending one, inviting the other app: `t3 environment`. Left out, the owner's decision 2026-12-24.",
  "control:automatic-links":
    "Switches for linking paired machines and for adding linked ones. Left out, the owner's decision 2026-12-24.",
  "control:machines-map":
    "The map, a machine's connection type and rights, and pinning. Left out, the owner's decision 2026-12-24.",
  "control:power-check-interval":
    "How often the power state is checked. Left out, the owner's decision 2026-12-24.",
  "control:captures-and-logs-apart":
    "Separate times for old captures and old logs. Left out, the owner's decision 2026-12-24.",
  "control:free-numbers":
    "Any number of days for worktrees, any tab size, any panel speed, and their previews. Left out, the owner's decision 2026-12-24.",
  "control:folder-grouping":
    "How one folder of a project is grouped, beyond showing it as its own project. Left out, the owner's decision 2026-12-24.",
  "control:tailscale-port":
    "The Tailscale port, and which address is offered first. Left out, the owner's decision 2026-12-24.",
  "control:text-model-list":
    "The model list of a text model. Left out, the owner's decision 2026-12-24.",
  "control:account-everywhere":
    "Saving one account on all machines, and choosing its id. Left out, the owner's decision 2026-12-24.",
  "control:check-all-agents":
    "Checking all agents at once. Left out, the owner's decision 2026-12-24.",
  "control:agent-links":
    "Documentation and source links in the public agent list. Left out, the owner's decision 2026-12-24.",
  "control:tunnel-count":
    "How many T3 Connect places are used, on the Network page itself. Left out, the owner's decision 2026-12-24.",
  "control:secret-uses":
    "What reads from a password manager when it is removed. Left out, the owner's decision 2026-12-24.",
  "control:labs-warning":
    "The question before the first Labs feature. Left out, the owner's decision 2026-12-24.",
};
