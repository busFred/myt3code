import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";

import { accountScreen } from "./accounts/accountRef";
import type { SettingsWindowTarget } from "./link";
import {
  DEFAULT_SETTINGS_PAGE,
  isSettingsPageId,
  settingPlace,
  type SettingsPageId,
} from "./registry";

/** Where the contents of each former settings page went, for a link that names no setting. */
const PAGE_OF_OLD_PATH: Readonly<Record<string, SettingsPageId>> = {
  general: "look-session-list",
  appearance: "look-theme",
  chat: "sessions-messages",
  diffs: "look-files",
  keybindings: "keyboard",
  voice: "voice-dictation",
  "snap-shot": "voice-capture",
  providers: "agents-accounts",
  tools: "agents-tools",
  threads: "sessions-new",
  browser: "agents-browser",
  integrations: "agents-browser",
  devices: "agents-devices",
  "scheduled-tasks": "agents-automations",
  projects: "git-projects",
  "source-control": "git-pull-requests",
  worktrees: "git-worktrees",
  connections: "machines-list",
  access: "machines-network",
  secrets: "machines-secrets",
  maintenance: "machines-storage",
  storage: "machines-storage",
  labs: "advanced-experiments",
  beta: "advanced-experiments",
  diagnostics: "advanced-diagnostics",
  about: "about",
  "open-source-licenses": "about",
};

/** Section anchors of the former pages that are no setting themselves. */
const PAGE_OF_OLD_ANCHOR: Readonly<Record<string, SettingsPageId>> = {
  "authorized-clients": "machines-list",
  "all-clients": "machines-list",
  "text-generation": "sessions-new",
  "voice-input": "voice-dictation",
  "voice-dictionary": "voice-dictation",
};

/** The place in the settings window for a link to one of the settings pages it replaced. */
export function resolveOldSettingsLink(href: string): SettingsWindowTarget {
  const url = URL.parse(href, "https://t3code.invalid");
  if (url === null) return { page: DEFAULT_SETTINGS_PAGE };
  const anchor = url.hash.slice(1);
  if (anchor.startsWith("keybinding-")) {
    return { page: "keyboard", screens: [{ name: "keys" }], setting: anchor };
  }
  if (anchor.startsWith("source-control-host-")) return { page: "git-pull-requests" };
  const place = settingPlace(anchor);
  if (place !== undefined && isSettingsPageId(place.page.id)) {
    const { screen } = place.section;
    return {
      page: place.page.id,
      screens: screen === undefined ? [] : [{ name: screen }],
      setting: anchor,
    };
  }
  const name = url.pathname.replace(/^\/settings\/?/, "").replace(/\/$/, "");
  const page = PAGE_OF_OLD_ANCHOR[anchor] ?? PAGE_OF_OLD_PATH[name] ?? DEFAULT_SETTINGS_PAGE;
  const machine = url.searchParams.get("machine") ?? url.searchParams.get("environmentId");
  const instanceId = url.searchParams.get("instanceId");
  if (name === "providers" && machine !== null && instanceId !== null) {
    return {
      page,
      screens: [accountScreen(machine as EnvironmentId, instanceId as ProviderInstanceId)],
    };
  }
  const project = url.searchParams.get("project");
  if (name === "projects" && project !== null) {
    return { page, screens: [{ name: "project", item: project }] };
  }
  if (name === "connections" && machine !== null) {
    return { page, screens: [{ name: "machine", item: machine }] };
  }
  if (name === "diagnostics") return { page, screens: [{ name: "processes" }] };
  if (name === "open-source-licenses") return { page, screens: [{ name: "licenses" }] };
  return { page };
}
