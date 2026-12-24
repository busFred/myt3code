import { describe, expect, it } from "vite-plus/test";

import { SETTINGS_SEARCH_ITEMS } from "~/components/settings/settingsSearch";

import { DROPPED_SETTINGS } from "./droppedSettings";
import { resolveOldSettingsLink } from "./oldLinks";
import { SETTING_PLACES, settingPlace } from "./registry";

describe("settings registry", () => {
  it("has a place for every setting of settingsSearch.ts, or drops it on purpose", () => {
    const missing = SETTINGS_SEARCH_ITEMS.map(({ id }): string => id).filter(
      (id) =>
        !/^(keybinding|source-control-host)-/.test(id) &&
        settingPlace(id) === undefined &&
        !Object.hasOwn(DROPPED_SETTINGS, id),
    );
    expect(missing).toEqual([]);
  });

  it("names each setting once", () => {
    const ids = SETTING_PLACES.flatMap(({ setting }) => [setting.id, ...(setting.replaces ?? [])]);
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
    expect(ids.filter((id) => Object.hasOwn(DROPPED_SETTINGS, id))).toEqual([]);
  });

  it.each([
    ["/settings", { page: "look-theme" }],
    [
      "/settings/voice#voice-raw-audio",
      { page: "voice-dictation", screens: [], setting: "voice-raw-audio" },
    ],
    [
      "/settings/providers?environmentId=env-1&instanceId=claude_work",
      { page: "agents-accounts", screens: [{ name: "account", item: "env-1|claude_work" }] },
    ],
    [
      "/settings/keybindings#keybinding-chat.new",
      { page: "keyboard", screens: [{ name: "keys" }], setting: "keybinding-chat.new" },
    ],
  ])("finds the new place of %s", (href, target) => {
    expect(resolveOldSettingsLink(href)).toEqual(target);
  });
});
