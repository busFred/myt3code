import type { DesktopBridge } from "@t3tools/contracts/ipc";
import type { DesktopSaveWorkResult } from "@t3tools/contracts/desktopAppUpdate";
import { expect, it, vi } from "vite-plus/test";

import { stubGlobal } from "../test/render";

// A page is the settings window from its first module on, so this file loads the app's own late,
// and before the test, whose time limit is not meant for loading them.
const before = location.href;
history.replaceState(null, "", "/settings-window");
const { setUnsavedEdits } = await import("./settingsWindow/unsavedEdits");
const { startSaveWork } = await import("./saveWork");
history.replaceState(null, "", before);

it("the desktop settings window says that it has unsaved edits", async () => {
  const told = vi.fn(async (_unsaved: boolean) => {});
  let ask: (() => Promise<DesktopSaveWorkResult>) | undefined;
  using _bridge = stubGlobal("desktopBridge", {
    setSettingsWindowUnsaved: told,
    getClientSettings: async () => null,
    getLocalEnvironmentBootstraps: () => [],
    onSaveWork: (listener) => {
      ask = listener;
      return () => {};
    },
  } as Partial<DesktopBridge> as DesktopBridge);
  startSaveWork();
  expect(await ask!()).toBe("saved");
  const save = vi.fn(async () => true);
  setUnsavedEdits("file", save);
  // Here no listener holds the page back: only the app hears of it.
  expect(told).toHaveBeenLastCalledWith(true);
  expect(await ask!()).toBe("unsaved");
  expect(save).not.toHaveBeenCalled();
  setUnsavedEdits("file", null);
  expect(await ask!()).toBe("saved");
});
