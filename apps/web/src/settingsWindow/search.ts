import { mSource, type Msg } from "gt-react";

import {
  SETTINGS_SEARCH_ITEMS,
  type SettingsSearchItem,
} from "~/components/settings/settingsSearch";
import { normalizeSearchText } from "~/lib/utils";

import { SETTING_PLACES, type SettingPlace, settingFitsThisComputer } from "./registry";

type Translate = (message: string | Msg) => string;

const OLD_ITEMS: ReadonlyMap<string, SettingsSearchItem> = new Map(
  (SETTINGS_SEARCH_ITEMS as readonly SettingsSearchItem[]).map((item) => [item.id, item] as const),
);

/** Group, page and section or sub-screen of a setting, such as "Look › Chat › Columns". */
function settingPlaceLabel({ group, page, section }: SettingPlace, m: Translate): string {
  const parts = [group.name, page.name, section.onScreen ?? "", section.name].map(m);
  return parts.filter((part, index) => part !== "" && part !== parts[index - 1]).join(" › ");
}

// The numbered jumps would fill the results with nine rows of the same.
const SHORTCUT_ITEMS = [...OLD_ITEMS.values()].filter(
  (item) => item.id.startsWith("keybinding-") && !/\d$/.test(item.id),
);

/** Shortcuts whose command matches every word, for "All shortcuts" on the Keyboard page. */
export function searchShortcuts(query: string, m: Translate): readonly SettingsSearchItem[] {
  const words = normalizeSearchText(query).split(" ").filter(Boolean);
  if (words.length === 0) return [];
  return SHORTCUT_ITEMS.filter((item) => {
    const name = normalizeSearchText(m(item.title));
    return words.every((word) => name.includes(word));
  });
}

/** The settings that match every word: a page of that very name first, then the best names. */
export function searchSettingPlaces(query: string, m: Translate): readonly SettingPlace[] {
  const wanted = normalizeSearchText(query);
  if (wanted === "") return [];
  const words = wanted.split(" ");
  return SETTING_PLACES.flatMap((place, index) => {
    const { setting } = place;
    if (!settingFitsThisComputer(setting)) return [];
    const name = normalizeSearchText(m(setting.name));
    // Today's names and search words of a setting keep finding it.
    const oldItems = [setting.id, ...(setting.replaces ?? [])].flatMap(
      (id) => OLD_ITEMS.get(id) ?? [],
    );
    const text = normalizeSearchText(
      [
        m(setting.name),
        setting.help ? m(setting.help) : "",
        settingPlaceLabel(place, m),
        ...(setting.keywords ?? []).map(m),
        ...oldItems.flatMap((item) => [item.title, ...(item.searchTerms ?? [])]).map(m),
        ...oldItems.map((item) => mSource(item.title)),
      ].join(" "),
    );
    if (!words.every((word) => text.includes(word))) return [];
    const rank =
      normalizeSearchText(m(place.page.name)) === wanted
        ? 5
        : name === wanted
          ? 4
          : name.startsWith(wanted)
            ? 3
            : name.includes(wanted)
              ? 2
              : words.every((word) => name.includes(word))
                ? 1
                : 0;
    return [{ place, index, rank }];
  })
    .toSorted((left, right) => right.rank - left.rank || left.index - right.index)
    .map(({ place }) => place);
}
