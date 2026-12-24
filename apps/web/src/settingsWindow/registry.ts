import { isElectron } from "~/env";
import { isMacPlatform, isWindowsPlatform } from "~/lib/utils";

import { ABOUT_GROUP } from "./registry/about";
import { ADVANCED_GROUP } from "./registry/advanced";
import { AGENTS_GROUP } from "./registry/agents";
import { GIT_GROUP } from "./registry/git";
import { KEYBOARD_GROUP } from "./registry/keyboard";
import { LOOK_GROUP } from "./registry/look";
import { MACHINES_GROUP } from "./registry/machines";
import { SESSIONS_GROUP } from "./registry/sessions";
import type {
  SettingDefinition,
  SettingsGroupDefinition,
  SettingsPageDefinition,
  SettingsSectionDefinition,
} from "./registry/types";
import { UPDATES_GROUP } from "./registry/updates";
import { VOICE_GROUP } from "./registry/voice";

const GROUPS = [
  LOOK_GROUP,
  KEYBOARD_GROUP,
  SESSIONS_GROUP,
  AGENTS_GROUP,
  GIT_GROUP,
  MACHINES_GROUP,
  VOICE_GROUP,
  ADVANCED_GROUP,
  UPDATES_GROUP,
  ABOUT_GROUP,
] as const;

type Page = (typeof GROUPS)[number]["pages"][number];
type Section = Page["sections"][number];

export type SettingsPageId = Page["id"];
export type SettingsSectionId = Section["id"];
export type SettingId = Section["settings"][number]["id"];

/** Groups, pages, sections and settings of the settings window, in the order they show. */
export const SETTINGS_GROUPS: readonly SettingsGroupDefinition[] = GROUPS;

export const DEFAULT_SETTINGS_PAGE: SettingsPageId = "look-theme";

export interface SettingPlace {
  readonly setting: SettingDefinition;
  readonly section: SettingsSectionDefinition;
  readonly page: SettingsPageDefinition;
  readonly group: SettingsGroupDefinition;
}

export const SETTING_PLACES: readonly SettingPlace[] = SETTINGS_GROUPS.flatMap((group) =>
  group.pages.flatMap((page) =>
    page.sections.flatMap((section) =>
      section.settings.map((setting) => ({ setting, section, page, group })),
    ),
  ),
);

const PLACES_BY_ID: ReadonlyMap<string, SettingPlace> = new Map(
  SETTING_PLACES.flatMap((place) =>
    [place.setting.id, ...(place.setting.replaces ?? [])].map((id) => [id, place] as const),
  ),
);
const PAGES_BY_ID: ReadonlyMap<string, SettingsPageDefinition> = new Map(
  SETTINGS_GROUPS.flatMap((group) => group.pages.map((page) => [page.id, page] as const)),
);
const SECTIONS_BY_ID: ReadonlyMap<string, SettingsSectionDefinition> = new Map(
  SETTINGS_GROUPS.flatMap((group) =>
    group.pages.flatMap((page) => page.sections.map((section) => [section.id, section] as const)),
  ),
);

/** Where a setting is; also finds one by an id from `settingsSearch.ts` it took over. */
export function settingPlace(id: string): SettingPlace | undefined {
  return PLACES_BY_ID.get(id);
}

export function settingDefinition(id: SettingId): SettingDefinition {
  return PLACES_BY_ID.get(id)!.setting;
}

export function isSettingsPageId(id: string): id is SettingsPageId {
  return PAGES_BY_ID.has(id);
}

export function settingsPageDefinition(id: SettingsPageId): SettingsPageDefinition {
  return PAGES_BY_ID.get(id)!;
}

export function settingsSectionDefinition(id: SettingsSectionId): SettingsSectionDefinition {
  return SECTIONS_BY_ID.get(id)!;
}

/** Whether this computer has the setting at all. */
export function settingFitsThisComputer(setting: SettingDefinition): boolean {
  if (setting.only === "desktop") return isElectron;
  if (setting.only === "mac") return isMacPlatform(navigator.platform);
  if (setting.only === "windows") return isWindowsPlatform(navigator.platform);
  return true;
}
