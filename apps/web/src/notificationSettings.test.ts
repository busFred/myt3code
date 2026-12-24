import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { expect, it } from "vite-plus/test";

import { notificationChoices } from "./notificationSettings";

it("keeps what users of the old single setting chose, and rings the bus bell for everyone else", () => {
  const summary = (settings: Partial<typeof DEFAULT_CLIENT_SETTINGS>) => {
    const { input, completion } = notificationChoices({ ...DEFAULT_CLIENT_SETTINGS, ...settings });
    return [input.alert, input.sound, completion.alert, completion.sound];
  };
  expect(summary({})).toEqual([false, "bus-bell", false, "none"]);
  expect(summary({ notificationMode: "sound" })).toEqual([false, "bus-bell", false, "t3-done"]);
  expect(summary({ notificationMode: "notifications" })).toEqual([true, "none", true, "none"]);
  expect(
    summary({
      notificationMode: "notifications-and-sound",
      notifyFinishedAlert: false,
      notifyNeedsYouSound: "none",
    }),
  ).toEqual([true, "none", false, "t3-done"]);
});
