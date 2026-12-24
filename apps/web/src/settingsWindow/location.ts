import { useLocation, useNavigate } from "@tanstack/react-router";

import {
  parseSettingsScreens,
  SETTINGS_WINDOW_PATH,
  settingsWindowLink,
  type SettingsWindowTarget,
  validateSettingsWindowSearch,
} from "./link";
import { useSettingsSearch } from "./searchContext";
import { DEFAULT_SETTINGS_PAGE, isSettingsPageId } from "./registry";

/** What the settings window shows, and moving in it. */
export function useSettingsWindowLocation() {
  const navigate = useNavigate();
  const location = useLocation({
    select: ({ pathname, search, hash }) => ({
      pageParam: pathname.slice(SETTINGS_WINDOW_PATH.length).replaceAll("/", ""),
      screen: validateSettingsWindowSearch(search).screen,
      hash,
    }),
    structuralSharing: true,
  });
  const search = useSettingsSearch();
  const openPage = isSettingsPageId(location.pageParam)
    ? location.pageParam
    : DEFAULT_SETTINGS_PAGE;
  // A page in the search results shows its rows, whichever place was open before the search.
  const page = search?.page ?? openPage;
  const screens = search ? [] : parseSettingsScreens(location.screen);
  const go = (target: SettingsWindowTarget) => {
    search?.leave();
    void navigate(settingsWindowLink(target));
  };
  return {
    page,
    screens,
    /** The sub-screen on show, or null on the page itself. */
    screen: screens.at(-1) ?? null,
    setting: search || location.hash === "" ? null : location.hash,
    go,
    openScreen: (name: string, item?: string) =>
      go({ page, screens: [...screens, item === undefined ? { name } : { name, item }] }),
    back: () => go({ page, screens: screens.slice(0, -1) }),
  };
}
